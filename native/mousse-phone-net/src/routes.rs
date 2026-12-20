use crate::session_routes::AlternateRoute;
use mousse_net_core::route_select::Way;
use mousse_net_core::{
    identity::PublicKey,
    manifest::{Envelope, Manifest},
    mux::PriorityClass,
    pairing::Ticket,
    relay::{
        msg::{Class, RELAY_MESSAGE_MAX},
        proof::{invitation_tag, RelayClientKey},
    },
    relay_endpoint::{
        decode_keys_answer, derive_key, encode_keys_request, EndpointHost, RelayEndpoint,
        RelayRoute, CALLER_KEY_INFO,
    },
    ErrorCode,
};
use mousse_net_io::{
    pipe::{self, route_uri, AddrClass, AddrPolicy, BoxPipe, LocalRoute, Resolver, SystemResolver},
    relay::{dial_call_as, dial_join, ObserveToken, RelayAddr, RelayError},
    rng::random_bytes,
    store::{hex, write_atomic},
    Caller, Connection, NetError, StreamReader,
};
use mousse_plus_client::account_client::ComputerAccess;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeSet,
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use zeroize::Zeroizing;

const WITHIN: Duration = Duration::from_secs(5);
/// Try `tries` one at a time, starting at `first` (mod their count) and going
/// round: never two at once, since a caller keeps one pending connection per
/// computer and a second dial would close the first. The first success wins; an
/// error that `fatal` picks ends it at once. `None` when there was nothing to try;
/// otherwise the last error. The caller bounds the whole by its attempt time.
pub(crate) async fn in_turn<T, E, F>(
    tries: Vec<F>,
    first: usize,
    fatal: impl Fn(&E) -> bool,
) -> Option<Result<T, E>>
where
    F: std::future::Future<Output = Result<T, E>>,
{
    let count = tries.len();
    if count == 0 {
        return None;
    }
    let mut tries: Vec<Option<F>> = tries.into_iter().map(Some).collect();
    let mut last = None;
    for step in 0..count {
        let Some(attempt) = tries[(first + step) % count].take() else {
            continue;
        };
        match attempt.await {
            Ok(value) => return Some(Ok(value)),
            Err(error) if fatal(&error) => return Some(Err(error)),
            Err(error) => last = Some(error),
        }
    }
    last.map(Err)
}

pub(crate) enum InvitationRoute {
    Direct(LocalRoute),
    Relay(RelayRoute),
}

impl InvitationRoute {
    pub(crate) fn hint(&self) -> String {
        match self {
            Self::Direct(route) => route_uri(&route.to_route().expect("invitation wire route")),
            Self::Relay(route) => route.to_hint(),
        }
    }

    pub(crate) fn is_relay(&self) -> bool {
        matches!(self, Self::Relay(_))
    }

    pub(crate) async fn open(&self, caller: &Caller, ticket: &Ticket) -> Result<BoxPipe, NetError> {
        match self {
            Self::Direct(route) => caller.open_route(route).await.map(|(pipe, _)| pipe),
            Self::Relay(route) => {
                let tag = invitation_tag(&ticket.invitation, &ticket.secret);
                let pipe = dial_relay(
                    caller.addr_policy(),
                    route,
                    None,
                    Some(tag),
                    false,
                    0,
                    Class::Interactive,
                )
                .await?;
                Ok(Box::new(pipe))
            }
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Credentials {
    seed: [u8; 32],
    tag: Option<[u8; 32]>,
}

impl Drop for Credentials {
    fn drop(&mut self) {
        use zeroize::Zeroize;
        self.seed.zeroize();
        self.tag.zeroize();
    }
}

pub(crate) struct RelayState {
    root: PathBuf,
    files: Mutex<()>,
    winners: Mutex<std::collections::BTreeMap<String, (RelayRoute, bool)>>,
}

impl RelayState {
    pub(crate) fn new(root: &Path) -> Self {
        Self {
            root: root.join("caller-relay"),
            files: Mutex::new(()),
            winners: Mutex::default(),
        }
    }

    pub(crate) fn connected(&self, pin: &PublicKey, dial: &RelayDial) {
        self.winners.lock().unwrap().insert(
            hex(pin.as_bytes()),
            (
                dial.route.clone(),
                matches!(&dial.auth, RelayAuth::Account(_)),
            ),
        );
    }

    pub(crate) fn won(&self, pin: &PublicKey, dial: &RelayDial) -> bool {
        self.winners
            .lock()
            .unwrap()
            .get(&hex(pin.as_bytes()))
            .is_some_and(|(route, account)| {
                route == &dial.route && *account == matches!(&dial.auth, RelayAuth::Account(_))
            })
    }

    pub(crate) fn account_first(&self, pin: &PublicKey) -> bool {
        self.winners
            .lock()
            .unwrap()
            .get(&hex(pin.as_bytes()))
            .is_some_and(|(_, account)| *account)
    }

    // Only reorder current candidates. A cached route cannot restore an expired or blocked slot.
    fn prefer_winner(&self, pin: &PublicKey, routes: &mut [RelayRoute]) {
        if let Some((winner, _)) = self.winners.lock().unwrap().get(&hex(pin.as_bytes())) {
            if let Some(index) = routes.iter().position(|route| route == winner) {
                routes[..=index].rotate_right(1);
            }
        }
    }

    fn file(&self, pin: &PublicKey, name: &str) -> PathBuf {
        self.root.join(hex(pin.as_bytes())).join(name)
    }

    /// Delete the relay credentials and manifest kept for one computer.
    pub(crate) fn forget(&self, pin: &PublicKey) -> std::io::Result<()> {
        let _files = self.files.lock().unwrap();
        self.winners.lock().unwrap().remove(&hex(pin.as_bytes()));
        match fs::remove_dir_all(self.root.join(hex(pin.as_bytes()))) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }

    pub(crate) fn ticket_routes(hints: &[String]) -> impl Iterator<Item = RelayRoute> + '_ {
        hints.iter().filter_map(|hint| RelayRoute::parse_hint(hint))
    }

    fn credentials(&self, pin: &PublicKey, create: bool) -> Result<Credentials, NetError> {
        let file = self.file(pin, "credentials");
        match fs::File::open(&file) {
            Ok(file) => serde_json::from_reader(file.take(1024))
                .map_err(|_| NetError::Store("invalid relay credentials".into())),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound && create => {
                let credentials = Credentials {
                    seed: random_bytes(),
                    tag: None,
                };
                self.save_credentials(pin, &credentials)?;
                Ok(credentials)
            }
            Err(_) => Err(NetError::Store("relay credentials unavailable".into())),
        }
    }

    fn save_credentials(&self, pin: &PublicKey, credentials: &Credentials) -> Result<(), NetError> {
        let bytes = Zeroizing::new(
            serde_json::to_vec(credentials)
                .map_err(|_| NetError::Store("could not encode relay credentials".into()))?,
        );
        write_atomic(&self.file(pin, "credentials"), &bytes)
    }

    pub(crate) fn remember_tag(&self, pin: PublicKey, ticket: &Ticket) -> Result<(), NetError> {
        let _files = self.files.lock().unwrap();
        let mut credentials = self.credentials(&pin, true)?;
        credentials.tag = Some(invitation_tag(&ticket.invitation, &ticket.secret));
        self.save_credentials(&pin, &credentials)
    }

    fn key(credentials: &Credentials) -> Result<RelayClientKey, NetError> {
        derive_key(&credentials.seed, CALLER_KEY_INFO, b"")
            .map(RelayClientKey::new)
            .map_err(|_| NetError::Store("relay caller key unavailable".into()))
    }

    fn manifest(&self, pin: &PublicKey) -> Option<Manifest> {
        let mut bytes = Vec::new();
        fs::File::open(self.file(pin, "manifest"))
            .ok()?
            .take(RELAY_MESSAGE_MAX as u64 + 1)
            .read_to_end(&mut bytes)
            .ok()?;
        open_manifest(pin, &bytes)
    }

    pub(crate) fn keep_manifest(&self, pin: &PublicKey, bytes: &[u8]) {
        let Some(manifest) = open_manifest(pin, bytes) else {
            return;
        };
        let _files = self.files.lock().unwrap();
        if self
            .manifest(pin)
            .is_none_or(|old| manifest.sequence > old.sequence)
        {
            let _ = write_atomic(&self.file(pin, "manifest"), bytes);
        }
    }

    /// Hosts (lower case, without ports) from the computer's last signed manifest.
    /// Used for diagnostics.
    pub(crate) fn manifest_hosts(&self, pin: &PublicKey) -> Vec<String> {
        self.manifest(pin)
            .map(|manifest| {
                manifest
                    .routes
                    .iter()
                    .flat_map(|route| route.endpoints.iter())
                    .map(|endpoint| endpoint.host_text().to_lowercase())
                    .collect()
            })
            .unwrap_or_default()
    }

    /// Match account routes against the desktop's cached signed manifest.
    /// A newer slot is signed by the same host and may add a Worker endpoint.
    fn account_routes(
        &self,
        pin: &PublicKey,
        slot_sequence: u64,
        mut routes: Vec<RelayRoute>,
    ) -> Vec<RelayRoute> {
        if let Some(manifest) = self.manifest(pin).filter(|m| m.sequence >= slot_sequence) {
            routes.retain(|route| {
                manifest.routes.iter().any(|entry| {
                    entry.relay() == route.relay && entry.endpoints.contains(&route.endpoint)
                })
            });
        }
        routes
    }

    /// Reconnect using saved routes or the account's managed relay routes.
    pub(crate) fn dial_routes(
        &self,
        pin: &PublicKey,
        hints: impl Iterator<Item = RelayRoute>,
        account: Option<&Arc<ComputerAccess>>,
        blocked: &BTreeSet<String>,
    ) -> Result<Vec<RelayDial>, NetError> {
        let (routes, auth) = match account {
            Some(access) => {
                access
                    .usable()
                    .map_err(|e| NetError::Refused(e.to_string()))?;
                (
                    self.account_routes(pin, access.manifest().sequence, access.routes()),
                    RelayAuth::Account(access.clone()),
                )
            }
            None => {
                let mut routes = Vec::new();
                for route in hints {
                    if !routes.contains(&route) {
                        routes.push(route);
                    }
                }
                if routes.is_empty() {
                    return Ok(Vec::new());
                }
                let _files = self.files.lock().unwrap();
                let credentials = self.credentials(pin, false)?;
                (
                    routes,
                    RelayAuth::Paired(Self::key(&credentials)?, credentials.tag),
                )
            }
        };
        let mut routes = routes;
        self.prefer_winner(pin, &mut routes);
        Ok(routes
            .into_iter()
            .filter(|route| !crate::session_routes::blocked(&route.to_hint(), blocked))
            .map(|route| RelayDial {
                route,
                auth: auth.clone(),
            })
            .collect())
    }

    pub(crate) async fn exchange_key(&self, connection: &Connection) {
        let pin = *connection.peer();
        let Ok((key, tag)) = (|| {
            let _files = self.files.lock().unwrap();
            let credentials = self.credentials(&pin, true)?;
            Ok::<_, NetError>((Self::key(&credentials)?, credentials.tag))
        })() else {
            return;
        };
        let exchange = async {
            if connection.hello_minor().await.unwrap_or(0) < 1 {
                return None;
            }
            let stream = connection
                .open_stream(PriorityClass::Interactive, "mousse-keys")
                .await
                .ok()?;
            let (reader, writer) = stream.split();
            let message = encode_keys_request(&key.public_key());
            let mut frame = (message.len() as u32).to_be_bytes().to_vec();
            frame.extend_from_slice(&message);
            writer.write(&frame).await.ok()?;
            writer.finish();
            let answer = Zeroizing::new(read_frame(reader, 256).await?);
            // The answer confirms enrollment with the host. Directory-slot access
            // uses the pair secret separately and is outside the caller transport.
            Some(Zeroizing::new(decode_keys_answer(&answer).ok()?))
        };
        if matches!(tokio::time::timeout(WITHIN, exchange).await, Ok(Some(_))) && tag.is_some() {
            let _files = self.files.lock().unwrap();
            if let Ok(mut current) = self.credentials(&pin, false) {
                if current.tag == tag {
                    current.tag = None;
                    let _ = self.save_credentials(&pin, &current);
                }
            }
        }
    }

    pub(crate) async fn receive_manifests(&self, connection: &Connection) {
        while let Some(stream) = connection.accept_stream().await {
            let is_manifest = stream.label() == "mousse-manifest";
            let (reader, writer) = stream.split();
            if is_manifest {
                if let Ok(Some(bytes)) =
                    tokio::time::timeout(WITHIN, read_frame(reader, RELAY_MESSAGE_MAX)).await
                {
                    self.keep_manifest(connection.peer(), &bytes);
                    writer.finish();
                    continue;
                }
            }
            writer.reset(ErrorCode::ProtocolError);
        }
    }
}

#[derive(Clone)]
enum RelayAuth {
    Paired(RelayClientKey, Option<[u8; 32]>),
    Account(Arc<ComputerAccess>),
}

pub(crate) struct RelayDial {
    route: RelayRoute,
    auth: RelayAuth,
}

impl RelayDial {
    pub(crate) fn row_id(&self) -> String {
        match self.auth {
            RelayAuth::Account(_) => AlternateRoute::automatic(Way::Relay).id,
            RelayAuth::Paired(..) => crate::session_routes::route_id(&self.route.to_hint()),
        }
    }

    pub(crate) async fn connect(
        &self,
        caller: &Caller,
        pin: PublicKey,
        observe: bool,
        attempt: usize,
        class: Class,
        fast_fallback: bool,
    ) -> Result<(Connection, Option<ObserveToken>), NetError> {
        let usable = || {
            if let RelayAuth::Account(access) = &self.auth {
                access
                    .usable()
                    .map_err(|e| NetError::Refused(e.to_string()))?;
            }
            Ok(())
        };
        usable()?;
        let (key, tag) = match &self.auth {
            RelayAuth::Paired(key, tag) => (key, *tag),
            RelayAuth::Account(access) => (access.caller_key(), None),
        };
        let opening = dial_relay(
            caller.addr_policy(),
            &self.route,
            Some(key),
            tag,
            observe,
            attempt,
            class,
        );
        // Bound only relay setup. Never interrupt a peer handshake to try another front.
        let mut pipe = relay_setup(opening, fast_fallback).await?;
        let token = pipe.take_observe_token();
        let conn = tokio::time::timeout(Duration::from_secs(13), caller.dial(pipe, pin))
            .await
            .map_err(|_| NetError::Timeout("peer TLS through relay"))??;
        if let Err(e) = usable() {
            conn.close(ErrorCode::GrantRevoked);
            return Err(e);
        }
        Ok((conn, token))
    }
}

pub(crate) fn fast_setup(attempt: usize, index: usize, count: usize) -> bool {
    attempt == 0 && index + 1 < count
}

async fn relay_setup<T>(
    opening: impl std::future::Future<Output = Result<T, NetError>>,
    fast: bool,
) -> Result<T, NetError> {
    if fast {
        tokio::time::timeout(Duration::from_secs(2), opening)
            .await
            .map_err(|_| NetError::Relay(RelayError::Timeout))?
    } else {
        opening.await
    }
}

pub(crate) fn peer_refused(error: &NetError) -> bool {
    matches!(
        error,
        NetError::Version { .. }
            | NetError::Closed(mousse_net_io::CloseReason::Peer(
                ErrorCode::AwaitingApproval
                    | ErrorCode::NotAuthorized
                    | ErrorCode::GrantRevoked
                    | ErrorCode::UnsupportedVersion
            ))
    )
}

fn open_manifest(pin: &PublicKey, bytes: &[u8]) -> Option<Manifest> {
    if bytes.len() > RELAY_MESSAGE_MAX {
        return None;
    }
    Manifest::open(&Envelope::decode(bytes).ok()?, pin).ok()
}

// Resolve only the authority. The outer WebSocket consumes the front path.
fn relay_target(endpoint: &RelayEndpoint) -> Result<LocalRoute, NetError> {
    LocalRoute::parse(&format!("tcp://{}", endpoint.authority()))
}

fn relay_address(endpoint: &RelayEndpoint, addr: std::net::SocketAddr) -> RelayAddr {
    RelayAddr {
        addr,
        name: match &endpoint.host {
            EndpointHost::Dns(name) => Some(name.clone()),
            _ => None,
        },
        front: endpoint.front.clone(),
        // A Worker's address is not the relay's UDP observation address.
        udp_ip: None,
    }
}

async fn read_frame(mut reader: StreamReader, limit: usize) -> Option<Vec<u8>> {
    let mut frame = Vec::new();
    while let Some(chunk) = reader.read().await.ok()? {
        if chunk.len() > limit + 4 - frame.len() {
            return None;
        }
        frame.extend_from_slice(&chunk);
        if let Some(header) = frame.get(..4) {
            let len = u32::from_be_bytes(header.try_into().ok()?) as usize;
            if len > limit || frame.len() > len + 4 {
                return None;
            }
            if frame.len() == len + 4 {
                return Some(frame.split_off(4));
            }
        }
    }
    None
}

async fn dial_relay(
    policy: &AddrPolicy,
    route: &RelayRoute,
    key: Option<&RelayClientKey>,
    tag: Option<[u8; 32]>,
    observe: bool,
    attempt: usize,
    class: Class,
) -> Result<mousse_net_io::relay::WsPipe, NetError> {
    let deadline = tokio::time::Instant::now() + RELAY_DIAL_WITHIN;
    let endpoint = &route.endpoint;
    let direct = relay_target(endpoint)?;
    let resolver: Arc<dyn Resolver> = Arc::new(SystemResolver);
    let addresses = tokio::time::timeout_at(deadline, pipe::resolve(&direct, policy, &resolver))
        .await
        .map_err(|_| NetError::Relay(RelayError::Timeout))??;
    let allowed: Vec<_> = addresses
        .into_iter()
        .take(16)
        .filter(|(addr, class)| match class {
            AddrClass::Public | AddrClass::Tailnet => true,
            AddrClass::Lan => cfg!(debug_assertions) && addr.ip().is_loopback(),
            AddrClass::Forbidden => false,
        })
        .map(|(addr, _)| relay_address(endpoint, addr))
        .collect();
    let tried = by_address(&allowed, attempt, deadline, |addr, budget| {
        let addr = addr.clone();
        async move {
            let addr = &addr;
            call_then_join(
                budget,
                tag.filter(|_| class == Class::Interactive),
                |within| async move {
                    match key {
                        Some(key) => {
                            dial_call_as(
                                addr,
                                route.relay,
                                route.handle,
                                key,
                                class,
                                within,
                                observe,
                            )
                            .await
                        }
                        None => Err(RelayError::Unreachable),
                    }
                },
                |tag, within| async move {
                    dial_join(addr, route.relay, route.handle, tag, within).await
                },
            )
            .await
        }
    })
    .await;
    tried.map_err(NetError::Relay)
}

/// One address: CALL with the caller key for up to [`WITHIN`], then, when CALL
/// could not get through and a saved tag exists, JOIN for up to [`WITHIN`] of its
/// own; both within `left`, the time the whole dial has left.
pub(crate) async fn call_then_join<T, C, CF, J, JF>(
    left: Duration,
    tag: Option<[u8; 32]>,
    call: C,
    join: J,
) -> Result<T, RelayError>
where
    C: FnOnce(Duration) -> CF,
    CF: std::future::Future<Output = Result<T, RelayError>>,
    J: FnOnce([u8; 32], Duration) -> JF,
    JF: std::future::Future<Output = Result<T, RelayError>>,
{
    let started = tokio::time::Instant::now();
    let call_within = left.min(WITHIN);
    let failure = match tokio::time::timeout(call_within, call(call_within)).await {
        Ok(Ok(value)) => return Ok(value),
        Ok(Err(error)) => error,
        Err(_) => RelayError::Timeout,
    };
    match tag {
        Some(tag) if matches!(failure, RelayError::Unreachable | RelayError::Timeout) => {
            let join_within = left.saturating_sub(started.elapsed()).min(WITHIN);
            if join_within.is_zero() {
                return Err(RelayError::Timeout);
            }
            tokio::time::timeout(join_within, join(tag, join_within))
                .await
                .unwrap_or(Err(RelayError::Timeout))
        }
        _ => Err(failure),
    }
}

/// How long one relay dial (all its addresses) may take: a CALL and a JOIN.
pub(crate) const RELAY_DIAL_WITHIN: Duration = Duration::from_secs(10);

/// Try `addresses` one at a time, starting at `attempt` (mod their count), each
/// with the time left before `deadline`.
pub(crate) async fn by_address<A, T, F, Fut>(
    addresses: &[A],
    attempt: usize,
    deadline: tokio::time::Instant,
    mut dial: F,
) -> Result<T, RelayError>
where
    F: FnMut(&A, Duration) -> Fut,
    Fut: std::future::Future<Output = Result<T, RelayError>>,
{
    let count = addresses.len();
    let mut last = RelayError::Unreachable;
    for step in 0..count {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        if left.is_zero() {
            return Err(RelayError::Timeout);
        }
        let budget = left;
        let addr = &addresses[(attempt + step) % count];
        match tokio::time::timeout(budget, dial(addr, budget)).await {
            Ok(Ok(value)) => return Ok(value),
            Ok(Err(error)) => last = error,
            Err(_) => last = RelayError::Timeout,
        }
    }
    Err(last)
}

#[cfg(test)]
mod tests {
    use super::*;
    use mousse_net_core::{
        identity::{IdentityRecord, IdentitySigner, SoftwareKey},
        manifest::ManifestRoute,
    };

    #[tokio::test]
    async fn direct_timeout_falls_through_to_worker_with_its_path_and_tls_name() {
        let id = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
        let hints = [
            format!("relay://direct.example:443/{id}/{id}"),
            format!("relay+wss://worker.example:443/relay-a/{id}/{id}"),
        ];
        let routes = RelayState::ticket_routes(&hints).collect::<Vec<_>>();
        assert_eq!(routes.len(), 2);
        assert_eq!(routes[1].to_hint(), hints[1]);
        let tries = routes.into_iter().enumerate().map(|(i, route)| async move {
            let endpoint = &route.endpoint;
            relay_target(endpoint).unwrap();
            let address = relay_address(endpoint, "203.0.113.7:443".parse().unwrap());
            if i == 0 {
                assert!(address.front.is_none());
                return Err(NetError::Relay(RelayError::Timeout));
            }
            Ok(address)
        });
        let front = in_turn(tries.collect(), 0, peer_refused)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(front.name.as_deref(), Some("worker.example"));
        assert_eq!(front.front.as_deref(), Some("relay-a"));
        assert!(front.udp_ip.is_none());
    }

    #[tokio::test]
    async fn phone_dial_reaches_worker_after_direct_socket_closes() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let id = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
        let hints = [
            format!("relay://127.0.0.1:{port}/{id}/{id}"),
            format!("relay+wss://localhost:{port}/relay-a/{id}/{id}"),
        ];
        let policy = AddrPolicy::debug().with_class_map("*=public").unwrap();
        let tries = RelayState::ticket_routes(&hints).map(|route| {
            let policy = &policy;
            async move {
                dial_relay(
                    policy,
                    &route,
                    None,
                    Some([5; 32]),
                    false,
                    0,
                    Class::Interactive,
                )
                .await
            }
        });
        let observed = async {
            use tokio::io::AsyncReadExt;
            let (direct, _) = listener.accept().await.unwrap();
            drop(direct);
            let (mut worker, _) = listener.accept().await.unwrap();
            let mut record = [0; 5];
            worker.read_exact(&mut record).await.unwrap();
            assert_eq!(record[0], 22); // TLS handshake
        };
        let (_, result) = tokio::join!(
            in_turn(tries.collect(), 0, peer_refused),
            tokio::time::timeout(RELAY_DIAL_WITHIN, observed)
        );
        result.unwrap();
    }

    #[tokio::test]
    async fn a_cached_account_manifest_supplies_the_relay_when_plus_is_down() {
        use mousse_plus_client::standin::PlusStandIn;

        let plus = PlusStandIn::start();
        let plus_addr = plus.url().strip_prefix("http://").unwrap().to_owned();
        let relay_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let root = std::env::temp_dir().join(format!(
            "mousse-mobile-relay-{}",
            hex(&random_bytes::<16>())
        ));
        let host = SoftwareKey::from_secret_bytes(&[1; 32]).unwrap();
        let pin = host.public_key();
        let relay_key = SoftwareKey::from_secret_bytes(&[2; 32]).unwrap();
        let advertised = ManifestRoute {
            relay_key: relay_key.public_key(),
            endpoints: vec![RelayEndpoint::parse(
                &relay_listener.local_addr().unwrap().to_string(),
            )
            .unwrap()],
            handle: [3; 32],
            region: "eu".into(),
        };
        // Model the routes from a still-usable account slot. Its handle can
        // rotate while the cached manifest still names the same endpoint.
        let mut managed = advertised.routes().remove(0);
        managed.handle = [4; 32];
        let mut other = managed.clone();
        other.endpoint = RelayEndpoint::parse("other.example:443").unwrap();
        let account_routes = vec![other, managed.clone()];
        let state = RelayState::new(&root);
        assert_eq!(
            state.account_routes(&pin, 1, account_routes.clone()),
            account_routes
        );

        let record = IdentityRecord::manifest(&Manifest {
            host: pin,
            sequence: 1,
            issued_at: 10,
            expires_at: 20,
            routes: vec![advertised],
        })
        .unwrap();
        state.keep_manifest(
            &pin,
            &Manifest::seal(&record, host.sign(&record).unwrap()).encode(),
        );
        drop(plus);
        assert!(tokio::net::TcpStream::connect(plus_addr).await.is_err());

        let reopened = RelayState::new(&root);
        // A newer signed slot can add a front even if only the old direct
        // route has reached the phone over a live session.
        let mut worker = managed.clone();
        worker.endpoint = RelayEndpoint::parse("wss://worker.example:443/relay-a").unwrap();
        let mixed = vec![managed.clone(), worker.clone()];
        reopened
            .winners
            .lock()
            .unwrap()
            .insert(hex(pin.as_bytes()), (worker.clone(), true));
        assert!(reopened.account_first(&pin));
        let mut ordered = mixed.clone();
        reopened.prefer_winner(&pin, &mut ordered);
        assert_eq!(ordered, [worker, managed.clone()]);
        let mut current = vec![managed.clone()];
        reopened.prefer_winner(&pin, &mut current);
        assert_eq!(current, [managed.clone()]);
        assert_eq!(
            reopened.account_routes(&pin, 0, mixed.clone()),
            [managed.clone()]
        );
        assert_eq!(reopened.account_routes(&pin, 2, mixed.clone()), mixed);
        let routes = reopened.account_routes(&pin, 1, account_routes);
        assert_eq!(routes, [managed]);
        let policy = AddrPolicy::debug().with_class_map("*=public").unwrap();
        let sent = dial_relay(
            &policy,
            &routes[0],
            None,
            Some([5; 32]),
            false,
            0,
            Class::Interactive,
        );
        let observed = async {
            let (socket, _) = tokio::time::timeout(WITHIN, relay_listener.accept())
                .await
                .unwrap()
                .unwrap();
            drop(socket);
        };
        let (_, ()) = tokio::join!(sent, observed);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn only_newer_manifests_signed_by_the_paired_host_are_kept() {
        let root = std::env::temp_dir().join(format!(
            "mousse-mobile-relay-{}",
            hex(&random_bytes::<16>())
        ));
        let state = RelayState::new(&root);
        let host = SoftwareKey::from_secret_bytes(&[1; 32]).unwrap();
        let other = SoftwareKey::from_secret_bytes(&[2; 32]).unwrap();
        let pin = host.public_key();
        let route = |destination| ManifestRoute {
            relay_key: other.public_key(),
            endpoints: vec![RelayEndpoint::parse(destination).unwrap()],
            handle: [3; 32],
            region: String::new(),
        };
        let mut manifest = Manifest {
            host: pin,
            sequence: 1,
            issued_at: 10,
            expires_at: 20,
            routes: vec![route("first.example:443")],
        };
        let seal = |manifest: &Manifest, signer: &SoftwareKey| {
            let record = IdentityRecord::manifest(manifest).unwrap();
            Manifest::seal(&record, signer.sign(&record).unwrap()).encode()
        };
        let first = seal(&manifest, &host);
        state.keep_manifest(&pin, &first);
        manifest.sequence = 2;
        manifest.routes = vec![route("second.example:443")];
        state.keep_manifest(&pin, &seal(&manifest, &host));
        // A replay and a higher sequence signed by another key must both fail.
        state.keep_manifest(&pin, &first);
        manifest.sequence = 3;
        manifest.routes = vec![route("untrusted.example:443")];
        state.keep_manifest(&pin, &seal(&manifest, &other));
        let state = RelayState::new(&root);
        assert_eq!(state.manifest(&pin).unwrap().sequence, 2);
        // Only the kept manifest's hosts, without ports; none for a computer with no manifest.
        assert_eq!(state.manifest_hosts(&pin), ["second.example"]);
        assert!(state.manifest_hosts(&other.public_key()).is_empty());
        fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(test)]
mod by_address_tests {
    use super::*;
    use tokio::time::{sleep, Instant};

    fn dead_or_live(
        addr: &&'static str,
    ) -> impl std::future::Future<Output = Result<&'static str, RelayError>> {
        let addr = *addr;
        async move {
            if addr == "dead" {
                std::future::pending::<()>().await;
            }
            sleep(Duration::from_millis(300)).await;
            Ok(addr)
        }
    }

    #[tokio::test(start_paused = true)]
    async fn the_next_attempt_starts_at_the_next_address() {
        let started = Instant::now();
        let got = by_address(&["dead", "live"], 1, started + RELAY_DIAL_WITHIN, |a, _| {
            dead_or_live(a)
        })
        .await;
        assert_eq!(got.ok(), Some("live"));
        assert_eq!(started.elapsed(), Duration::from_millis(300));
    }

    #[tokio::test(start_paused = true)]
    async fn every_address_dead_ends_at_the_bound() {
        let started = Instant::now();
        let got = by_address(&[1, 2, 3], 0, started + RELAY_DIAL_WITHIN, |_, _| {
            std::future::pending::<Result<(), RelayError>>()
        })
        .await;
        assert!(got.is_err());
        assert_eq!(started.elapsed(), RELAY_DIAL_WITHIN);
    }
}

#[cfg(test)]
mod call_then_join_tests {
    use super::*;
    use tokio::time::{sleep, Instant};

    #[tokio::test(start_paused = true)]
    async fn a_tagged_call_that_needs_3_s_connects() {
        let started = Instant::now();
        let got = call_then_join(
            RELAY_DIAL_WITHIN,
            Some([7; 32]),
            |within| async move {
                assert_eq!(within, WITHIN);
                sleep(Duration::from_secs(3)).await;
                Ok("call")
            },
            |_, _| async { panic!("no JOIN after a CALL that worked") },
        )
        .await;
        assert_eq!(got.ok(), Some("call"));
        assert_eq!(started.elapsed(), Duration::from_secs(3));
    }

    #[tokio::test(start_paused = true)]
    async fn a_call_refused_fast_goes_on_to_join() {
        let got = call_then_join(
            RELAY_DIAL_WITHIN,
            Some([7; 32]),
            |_| async {
                sleep(Duration::from_millis(50)).await;
                Err::<&str, _>(RelayError::Unreachable)
            },
            |_, within| async move {
                assert_eq!(within, WITHIN);
                Ok("join")
            },
        )
        .await;
        assert_eq!(got.ok(), Some("join"));
    }

    #[tokio::test(start_paused = true)]
    async fn a_hanging_call_then_join_get_their_own_limits() {
        let started = Instant::now();
        let got = call_then_join(
            RELAY_DIAL_WITHIN,
            Some([7; 32]),
            |_| std::future::pending::<Result<&str, RelayError>>(),
            |_, _| async {
                sleep(Duration::from_millis(300)).await;
                Ok("join")
            },
        )
        .await;
        assert_eq!(got.ok(), Some("join"));
        assert_eq!(started.elapsed(), WITHIN + Duration::from_millis(300));
        // Without a tag, a hanging CALL ends at its limit and no JOIN runs.
        let started = Instant::now();
        let got = call_then_join(
            RELAY_DIAL_WITHIN,
            None,
            |_| std::future::pending::<Result<&str, RelayError>>(),
            |_, _| async { panic!("no JOIN without a tag") },
        )
        .await;
        assert!(got.is_err());
        assert_eq!(started.elapsed(), WITHIN);
    }
}

#[cfg(test)]
mod in_turn_tests {
    #[tokio::test(start_paused = true)]
    async fn slow_call_gets_a_full_turn_after_the_other_peer_tls_stalls() {
        for attempt in 0..3 {
            let tries = (0..2).map(|index| async move {
                super::relay_setup(
                    async {
                        if index == 0 {
                            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                        }
                        Ok(())
                    },
                    super::fast_setup(attempt, index, 2),
                )
                .await?;
                if index == 1 {
                    std::future::pending::<()>().await;
                }
                Ok::<_, super::NetError>(index)
            });
            let result = timeout(
                std::time::Duration::from_secs(10),
                in_turn(tries.collect(), attempt, super::peer_refused),
            )
            .await;
            if attempt < 2 {
                assert!(result.is_err());
            } else {
                assert!(matches!(result, Ok(Some(Ok(0)))));
            }
        }
    }

    use super::*;
    use std::{
        future::Future,
        pin::Pin,
        sync::atomic::{AtomicUsize, Ordering},
    };
    use tokio::time::{sleep, timeout, Instant};

    type Try<'a> = Pin<Box<dyn Future<Output = Result<&'static str, &'static str>> + 'a>>;
    /// The phone's bound on one connect attempt.
    const ATTEMPT: Duration = Duration::from_secs(10);

    /// One relay: counts its dials, then hangs or answers after `ms`.
    fn relay<'a>(
        dials: &'a AtomicUsize,
        ms: Option<u64>,
        out: Result<&'static str, &'static str>,
    ) -> Try<'a> {
        Box::pin(async move {
            dials.fetch_add(1, Ordering::SeqCst);
            match ms {
                Some(ms) => sleep(Duration::from_millis(ms)).await,
                None => std::future::pending().await,
            }
            out
        })
    }

    #[tokio::test(start_paused = true)]
    async fn a_hanging_first_relay_holds_back_the_second_for_one_attempt_only() {
        let (one, two) = (AtomicUsize::new(0), AtomicUsize::new(0));
        let mut connected = None;
        for attempt in 0..2 {
            let started = Instant::now();
            let tries = vec![
                relay(&one, None, Ok("one")),
                relay(&two, Some(300), Ok("two")),
            ];
            match timeout(ATTEMPT, in_turn(tries, attempt, |_| false)).await {
                Ok(Some(Ok(got))) => {
                    connected = Some((attempt, got));
                    break;
                }
                _ => assert_eq!(started.elapsed(), ATTEMPT),
            }
        }
        assert_eq!(connected, Some((1, "two")));
        // Never both at once: relay two was not dialled during the first attempt.
        assert_eq!(
            (one.load(Ordering::SeqCst), two.load(Ordering::SeqCst)),
            (1, 1)
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_slow_first_relay_connects_with_no_second_dial_while_it_is_pending() {
        let (one, two) = (AtomicUsize::new(0), AtomicUsize::new(0));
        let started = Instant::now();
        let tries = vec![
            relay(&one, Some(1500), Ok("one")),
            relay(&two, Some(10), Ok("two")),
        ];
        let got = timeout(ATTEMPT, in_turn(tries, 0, |_| false)).await;
        assert_eq!(got, Ok(Some(Ok("one"))));
        assert_eq!(started.elapsed(), Duration::from_millis(1500));
        assert_eq!(two.load(Ordering::SeqCst), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn a_failed_relay_moves_on_within_the_attempt() {
        let (one, two) = (AtomicUsize::new(0), AtomicUsize::new(0));
        let tries = vec![
            relay(&one, Some(100), Err("down")),
            relay(&two, Some(100), Ok("two")),
        ];
        assert_eq!(in_turn(tries, 0, |_| false).await, Some(Ok("two")));
        let fatal = vec![
            relay(&one, Some(10), Err("version")),
            relay(&two, Some(10), Ok("two")),
        ];
        assert_eq!(
            in_turn(fatal, 0, |e| *e == "version").await,
            Some(Err("version"))
        );
        assert_eq!(in_turn(Vec::<Try>::new(), 3, |_| false).await, None);
    }

    #[tokio::test(start_paused = true)]
    async fn with_every_relay_dead_each_attempt_ends_at_its_bound() {
        let dials = AtomicUsize::new(0);
        for attempt in 0..3 {
            let started = Instant::now();
            let tries = vec![relay(&dials, None, Ok("a")), relay(&dials, None, Ok("b"))];
            assert!(timeout(ATTEMPT, in_turn(tries, attempt, |_| false))
                .await
                .is_err());
            assert_eq!(started.elapsed(), ATTEMPT);
        }
        // One dial per attempt: a hanging dial is never doubled up.
        assert_eq!(dials.load(Ordering::SeqCst), 3);
    }
}

#[cfg(test)]
mod refusal_tests {
    use super::*;

    /// A `GOAWAY(Cancelled)` (a host restarting or rebinding) is no refusal of
    /// this phone: the next route or relay is tried.
    #[test]
    fn cancelled_is_not_a_refusal() {
        let closed = |code| NetError::Closed(mousse_net_io::CloseReason::Peer(code));
        assert!(!peer_refused(&closed(ErrorCode::Cancelled)));
        assert!(peer_refused(&closed(ErrorCode::NotAuthorized)));
    }
}
