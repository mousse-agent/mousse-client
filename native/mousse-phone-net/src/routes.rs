use mousse_net_core::{
    identity::PublicKey,
    manifest::{Envelope, Manifest},
    mux::PriorityClass,
    pairing::Ticket,
    relay::{
        close,
        msg::{Class, RefuseReason, RELAY_MESSAGE_MAX},
        proof::{invitation_tag, RelayClientKey},
    },
    relay_endpoint::{
        decode_keys_answer, derive_key, encode_keys_request, EndpointHost, RelayRoute,
        CALLER_KEY_INFO,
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
use mousse_plus_client::account_client::{ComputerAccess, DialError};
use serde::{Deserialize, Serialize};
use std::{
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
                let pipe =
                    dial_relay(caller.addr_policy(), route, None, Some(tag), false, 0).await?;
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
}

impl RelayState {
    pub(crate) fn new(root: &Path) -> Self {
        Self {
            root: root.join("caller-relay"),
            files: Mutex::new(()),
        }
    }

    fn file(&self, pin: &PublicKey, name: &str) -> PathBuf {
        self.root.join(hex(pin.as_bytes())).join(name)
    }

    /// Delete the relay credentials and manifest kept for one computer.
    pub(crate) fn forget(&self, pin: &PublicKey) -> std::io::Result<()> {
        let _files = self.files.lock().unwrap();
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

    fn keep_manifest(&self, pin: &PublicKey, bytes: &[u8]) {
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

    /// The hosts (lower case, no port) of every relay in the manifest kept for `pin`, fresh or stale: the hosted
    /// relays Plus gave that computer. None when no manifest is kept.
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

    fn routes(&self, pin: &PublicKey, hints: &[String], now: u64) -> Vec<RelayRoute> {
        let manifest = self.manifest(pin);
        let (mut fresh, stale) = match manifest {
            Some(manifest) => {
                let is_stale = manifest.is_stale(now);
                let routes: Vec<_> = manifest
                    .routes
                    .iter()
                    .flat_map(|route| route.routes())
                    .collect();
                if is_stale {
                    (Vec::new(), routes)
                } else {
                    (routes, Vec::new())
                }
            }
            None => (Vec::new(), Vec::new()),
        };
        for route in Self::ticket_routes(hints).chain(stale) {
            if !fresh.contains(&route) {
                fresh.push(route);
            }
        }
        fresh
    }

    /// Dial `pin` through its relays. With `observe` (direct QUIC on) each call leg
    /// offers relay version 2, and the connection comes with the leg's observe
    /// token when the relay gave one.
    pub(crate) async fn reconnect(
        &self,
        caller: &Caller,
        pin: PublicKey,
        hints: &[String],
        observe: bool,
        attempt: usize,
    ) -> Result<(Connection, Option<ObserveToken>), NetError> {
        let routes = self.routes(&pin, hints, caller.now().0);
        if routes.is_empty() {
            return Err(NetError::Relay(RelayError::Unreachable));
        }
        let credentials = {
            let _files = self.files.lock().unwrap();
            self.credentials(&pin, false)?
        };
        let key = Self::key(&credentials)?;
        // One dial at a time. Attempt n starts at relay n (mod their count), so a
        // relay that hangs holds back the others for one attempt at most.
        let tries = routes.into_iter().map(|route| {
            let key = &key;
            let credentials = &credentials;
            async move {
                let policy = caller.addr_policy();
                let mut pipe =
                    dial_relay(policy, &route, Some(key), credentials.tag, observe, attempt)
                        .await?;
                let token = pipe.take_observe_token();
                match tokio::time::timeout(WITHIN, caller.dial(pipe, pin)).await {
                    Ok(Ok(connection)) => Ok((connection, token)),
                    Ok(Err(error)) => Err(error),
                    Err(_) => Err(NetError::Timeout("peer TLS through relay")),
                }
            }
        });
        in_turn(tries.collect(), attempt, |error| {
            matches!(error, NetError::Version { .. })
        })
        .await
        .unwrap_or(Err(NetError::Relay(RelayError::Unreachable)))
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

/// What dialing an account computer through its relays takes from the account
/// (`ComputerAccess`, or a stand-in in tests), besides the caller key its legs use.
pub(crate) trait AccountRoutes: Sync {
    /// The computer's identity key, the pin for its TLS.
    fn pin(&self) -> PublicKey;
    /// The computer's relay routes, from its manifest.
    fn routes(&self) -> Vec<RelayRoute>;
    /// Whether it may still be used.
    fn usable(&self) -> Result<(), DialError>;
}

impl AccountRoutes for ComputerAccess {
    fn pin(&self) -> PublicKey {
        ComputerAccess::pin(self)
    }

    fn routes(&self) -> Vec<RelayRoute> {
        ComputerAccess::routes(self)
    }

    fn usable(&self) -> Result<(), DialError> {
        ComputerAccess::usable(self)
    }
}

/// One call leg through a relay: a pipe, with the leg's observe token when the
/// relay gave one.
pub(crate) trait RelayLeg: pipe::Pipe {
    fn take_observe_token(&mut self) -> Option<ObserveToken>;
}

impl RelayLeg for mousse_net_io::relay::WsPipe {
    fn take_observe_token(&mut self) -> Option<ObserveToken> {
        mousse_net_io::relay::WsPipe::take_observe_token(self)
    }
}

/// Dial an account computer through the relay routes its account gives, with the
/// per-pair caller key, as `ComputerAccess::dial` does, one route at a time
/// starting at route `attempt`. With `observe` (direct QUIC on) each call leg offers
/// relay version 2, and the connection comes with the leg's observe token, so the
/// session can move to a punched path as a paired computer's does. Nothing is
/// dialled once the access no longer holds, and a connection made as it stopped
/// holding is closed.
pub(crate) async fn dial_account(
    access: &ComputerAccess,
    caller: &Caller,
    within: Duration,
    observe: bool,
    attempt: usize,
) -> Result<(Connection, Option<ObserveToken>), DialError> {
    let key = access.caller_key();
    dial_account_over(access, caller, within, attempt, |route| async move {
        dial_relay(
            caller.addr_policy(),
            &route,
            Some(key),
            None,
            observe,
            attempt,
        )
        .await
        .map_err(|error| account_dial_error(&error))
    })
    .await
}

/// [`dial_account`] with each route's call leg from `leg`.
pub(crate) async fn dial_account_over<L, F>(
    access: &(impl AccountRoutes + ?Sized),
    caller: &Caller,
    within: Duration,
    attempt: usize,
    leg: impl Fn(RelayRoute) -> F,
) -> Result<(Connection, Option<ObserveToken>), DialError>
where
    L: RelayLeg,
    F: std::future::Future<Output = Result<L, DialError>>,
{
    access.usable()?;
    let pin = access.pin();
    let leg = &leg;
    let tries = access.routes().into_iter().map(|route| async move {
        access.usable()?;
        let mut pipe = leg(route).await?;
        let token = pipe.take_observe_token();
        // No timeout of its own: the computer's join-proof wait (up to 10 s) comes
        // before a "waiting for Allow".
        let connection = caller
            .dial(pipe, pin)
            .await
            .map_err(|error| DialError::from_net(&error))?;
        Ok((connection, token))
    });
    let (connection, token) = match tokio::time::timeout(
        within,
        in_turn(tries.collect(), attempt, computer_answer),
    )
    .await
    {
        Ok(Some(dialed)) => dialed?,
        Ok(None) => return Err(DialError::Unreachable("no relay route".into())),
        Err(_) => return Err(DialError::Timeout),
    };
    if let Err(error) = access.usable() {
        connection.close(ErrorCode::GrantRevoked);
        return Err(error);
    }
    Ok((connection, token))
}

/// The computer's own answer, the same on every route: no other route is tried.
fn computer_answer(error: &DialError) -> bool {
    matches!(
        error,
        DialError::AwaitingApproval
            | DialError::NotAuthorized
            | DialError::Cancelled
            | DialError::Refused(_)
            | DialError::UpdateNeeded
    )
}

/// What a failed relay dial of an account computer says, as `ComputerAccess::dial`
/// words it.
pub(crate) fn account_dial_error(error: &NetError) -> DialError {
    let NetError::Relay(relay) = error else {
        return DialError::from_net(error);
    };
    match relay {
        RelayError::Unreachable => DialError::RelayRefused,
        RelayError::Refused(RefuseReason::Limit) => DialError::RelayLimit,
        RelayError::Refused(_) => DialError::RelayRefused,
        RelayError::Closed(Some(close::REMOVED)) => DialError::RelayRemoved,
        RelayError::Closed(Some(close::LIMIT)) => DialError::RelayLimit,
        RelayError::Closed(_) | RelayError::Io(_) | RelayError::Timeout => {
            DialError::Unreachable(relay.word().into())
        }
        RelayError::WrongRelay
        | RelayError::Tls(_)
        | RelayError::Upgrade(_)
        | RelayError::Protocol(_) => DialError::Failed(relay.word().into()),
    }
}

fn open_manifest(pin: &PublicKey, bytes: &[u8]) -> Option<Manifest> {
    if bytes.len() > RELAY_MESSAGE_MAX {
        return None;
    }
    Manifest::open(&Envelope::decode(bytes).ok()?, pin).ok()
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
) -> Result<mousse_net_io::relay::WsPipe, NetError> {
    let deadline = tokio::time::Instant::now() + RELAY_DIAL_WITHIN;
    let endpoint = &route.endpoint;
    let name = match &endpoint.host {
        EndpointHost::Dns(name) => Some(name.clone()),
        _ => None,
    };
    let direct = LocalRoute::parse(&format!("tcp://{endpoint}"))?;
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
        .map(|(addr, _)| RelayAddr {
            addr,
            name: name.clone(),
        })
        .collect();
    let tried = by_address(&allowed, attempt, deadline, |addr, budget| {
        let addr = addr.clone();
        async move {
            let addr = &addr;
            call_then_join(
                budget,
                tag,
                |within| async move {
                    match key {
                        Some(key) => {
                            dial_call_as(
                                addr,
                                route.relay,
                                route.handle,
                                key,
                                Class::Interactive,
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
        relay_endpoint::RelayEndpoint,
    };

    #[test]
    fn reconnect_uses_only_newer_manifests_signed_by_the_paired_host() {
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
        let ticket = route("ticket.example:443").routes().remove(0);
        let hints = [ticket.to_hint()];
        let fresh = state.routes(&pin, &hints, 20);
        assert_eq!(fresh[0].endpoint.host_text(), "second.example");
        assert_eq!(fresh[1], ticket);
        let stale = state.routes(&pin, &hints, 21);
        assert_eq!(stale[0], ticket);
        assert_eq!(stale[1], fresh[0]);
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
mod account_dial_tests {
    use super::*;

    /// A relay dial of an account computer that failed reads as the account
    /// client's own dial words it, so waiting, refusal and offline stay as they were.
    #[test]
    fn a_failed_account_relay_dial_reads_as_the_account_client_says() {
        let relay = |error| account_dial_error(&NetError::Relay(error));
        assert_eq!(relay(RelayError::Unreachable), DialError::RelayRefused);
        assert_eq!(
            relay(RelayError::Refused(RefuseReason::Limit)),
            DialError::RelayLimit
        );
        assert_eq!(
            relay(RelayError::Closed(Some(close::REMOVED))),
            DialError::RelayRemoved
        );
        assert_eq!(
            relay(RelayError::Closed(Some(close::LIMIT))),
            DialError::RelayLimit
        );
        assert!(matches!(
            relay(RelayError::Timeout),
            DialError::Unreachable(_)
        ));
        assert!(matches!(
            relay(RelayError::WrongRelay),
            DialError::Failed(_)
        ));
        assert_eq!(
            account_dial_error(&NetError::Timeout("peer TLS")),
            DialError::Timeout
        );
        // Only the computer's own answer stops trying the other relays.
        assert!(computer_answer(&DialError::AwaitingApproval));
        assert!(computer_answer(&DialError::NotAuthorized));
        assert!(!computer_answer(&DialError::RelayRefused));
        assert!(!computer_answer(&DialError::Timeout));
    }
}

/// The account computer's relay dial against a real mousse-net host on loopback.
/// Each call leg stands in for a relay's: a TCP connection to the host's relay
/// listener, with an observe token as a version 2 relay gives one. A real relay
/// here would need `mousse-relay` as a dev-dependency, whose `clap` pin conflicts
/// with the one `uniffi` locks.
#[cfg(all(test, feature = "quic"))]
mod account_relay_dial_tests {
    use super::*;
    use crate::quic::loopback_tests::{computer, within};
    use mousse_net_core::{
        relay::{ObserveSecret, RelayId},
        relay_endpoint::RelayEndpoint,
    };
    use std::{
        net::SocketAddr,
        pin::Pin,
        sync::atomic::{AtomicUsize, Ordering},
        task::{Context, Poll},
    };
    use tokio::{
        io::{AsyncRead, AsyncWrite, ReadBuf},
        net::TcpStream,
    };

    const WAIT: Duration = Duration::from_secs(8);

    /// A call leg to the loopback host, with the token its relay gave.
    struct Leg {
        tcp: TcpStream,
        token: Option<ObserveToken>,
    }

    impl AsyncRead for Leg {
        fn poll_read(
            self: Pin<&mut Self>,
            cx: &mut Context<'_>,
            buf: &mut ReadBuf<'_>,
        ) -> Poll<std::io::Result<()>> {
            Pin::new(&mut self.get_mut().tcp).poll_read(cx, buf)
        }
    }

    impl AsyncWrite for Leg {
        fn poll_write(
            self: Pin<&mut Self>,
            cx: &mut Context<'_>,
            buf: &[u8],
        ) -> Poll<std::io::Result<usize>> {
            Pin::new(&mut self.get_mut().tcp).poll_write(cx, buf)
        }

        fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
            Pin::new(&mut self.get_mut().tcp).poll_flush(cx)
        }

        fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
            Pin::new(&mut self.get_mut().tcp).poll_shutdown(cx)
        }
    }

    impl RelayLeg for Leg {
        fn take_observe_token(&mut self) -> Option<ObserveToken> {
            self.token.take()
        }
    }

    /// The account's access to the host: two relay routes, usable for its first
    /// `holds_for` checks.
    struct Access {
        pin: PublicKey,
        checks: AtomicUsize,
        holds_for: usize,
    }

    impl AccountRoutes for Access {
        fn pin(&self) -> PublicKey {
            self.pin
        }

        fn routes(&self) -> Vec<RelayRoute> {
            [0u8, 1]
                .map(|handle| RelayRoute {
                    endpoint: RelayEndpoint::parse("relay.example:443").unwrap(),
                    relay: RelayId([9; 32]),
                    handle: [handle; 32],
                })
                .to_vec()
        }

        fn usable(&self) -> Result<(), DialError> {
            if self.checks.fetch_add(1, Ordering::SeqCst) < self.holds_for {
                Ok(())
            } else {
                Err(DialError::Expired)
            }
        }
    }

    fn access(pin: PublicKey, holds_for: usize) -> Access {
        Access {
            pin,
            checks: AtomicUsize::new(0),
            holds_for,
        }
    }

    fn relay_udp() -> SocketAddr {
        "127.0.0.1:3478".parse().unwrap()
    }

    type LegDial<'a> =
        Pin<Box<dyn std::future::Future<Output = Result<Leg, DialError>> + Send + 'a>>;

    /// The legs dialled, by route handle. The first route's relay does not put the
    /// call through; the second's does, with an observe token.
    fn legs<'a>(
        relay: SocketAddr,
        tried: &'a Mutex<Vec<u8>>,
    ) -> impl Fn(RelayRoute) -> LegDial<'a> + 'a {
        move |route| {
            Box::pin(async move {
                tried.lock().unwrap().push(route.handle[0]);
                if route.handle[0] == 0 {
                    return Err(DialError::RelayRefused);
                }
                let tcp = TcpStream::connect(relay)
                    .await
                    .map_err(|e| DialError::Unreachable(e.to_string()))?;
                let secret = ObserveSecret::from_bytes([7; 32]);
                Ok(Leg {
                    tcp,
                    token: Some(ObserveToken::new(secret, relay_udp())),
                })
            })
        }
    }

    /// The leg's observe token comes back with the connection, and each attempt
    /// starts at the next relay route.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_legs_observe_token_comes_with_the_connection_and_attempts_rotate() {
        let c = computer().await;
        let access = access(c.pin(), usize::MAX);
        let tried = Mutex::new(Vec::new());
        let leg = legs(c.relay, &tried);
        // Attempt 0 starts at the first route, which refuses; the second gets through.
        let (connection, token) = within(
            "attempt 0",
            dial_account_over(&access, &c.caller, WAIT, 0, &leg),
        )
        .await
        .unwrap();
        assert_eq!(token.map(|token| token.relay_udp()), Some(relay_udp()));
        assert_eq!(*tried.lock().unwrap(), [0, 1]);
        assert!(!connection.is_closing());
        connection.close(ErrorCode::NoError);
        // Attempt 1 starts at the second route.
        tried.lock().unwrap().clear();
        let (connection, token) = within(
            "attempt 1",
            dial_account_over(&access, &c.caller, WAIT, 1, &leg),
        )
        .await
        .unwrap();
        assert!(token.is_some());
        assert_eq!(*tried.lock().unwrap(), [1]);
        connection.close(ErrorCode::NoError);
        c.host.close_all(ErrorCode::NoError);
    }

    /// Access that stops holding while the dial runs: the connection made is closed
    /// with `GRANT_REVOKED` and the dial fails; access that no longer holds dials
    /// nothing at all.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn access_that_stops_holding_ends_the_dial() {
        let c = computer().await;
        let tried = Mutex::new(Vec::new());
        let leg = legs(c.relay, &tried);
        // Holds for the check before the dial and before each route, not after.
        let lapsing = access(c.pin(), 3);
        assert_eq!(
            within(
                "lapsing",
                dial_account_over(&lapsing, &c.caller, WAIT, 0, &leg)
            )
            .await
            .unwrap_err(),
            DialError::Expired
        );
        assert_eq!(*tried.lock().unwrap(), [0, 1], "the dial did not run");
        tried.lock().unwrap().clear();
        let gone = access(c.pin(), 0);
        assert_eq!(
            dial_account_over(&gone, &c.caller, WAIT, 0, &leg)
                .await
                .unwrap_err(),
            DialError::Expired
        );
        assert!(tried.lock().unwrap().is_empty());
        c.host.close_all(ErrorCode::NoError);
    }
}
