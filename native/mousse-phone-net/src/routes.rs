use crate::{
    session::{GiveUp, ADMIT_WITHIN},
    session_routes::automatic_id,
    EngineRelayKind,
};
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
        decode_keys_answer, derive_key, encode_keys_request, RelayRoute, CALLER_KEY_INFO,
    },
    ErrorCode,
};
use mousse_net_io::{
    pipe::{route_uri, AddrPolicy, BoxPipe, LocalRoute},
    pool::{Ended, RaceError},
    relay::{
        dial_call, dial_join, relay_failure, ObserveToken, RelayDialer, RelayError, RelayScope,
        RelayTarget, WsPipe,
    },
    rng::random_bytes,
    store::{hex, write_atomic},
    Caller, CloseReason, Connection, MuxStream, NetError, StreamReader,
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
use tokio::time::Instant;
use zeroize::Zeroizing;

const WITHIN: Duration = Duration::from_secs(5);
/// How long one relay race may take, name lookups included.
pub(crate) const RELAY_WITHIN: Duration = Duration::from_secs(10);
/// How long each step with the computer may take through a spliced relay connection: its
/// TLS, then its answer. A computer that removed this phone refuses it after ten seconds.
pub(crate) const PEER_STEP_WITHIN: Duration = Duration::from_secs(13);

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

    pub(crate) async fn open(
        &self,
        caller: &Caller,
        dialer: &RelayDialer,
        ticket: &Ticket,
    ) -> Result<BoxPipe, NetError> {
        match self {
            Self::Direct(route) => caller.open_route(route).await.map(|(pipe, _)| pipe),
            Self::Relay(route) => {
                let tag = invitation_tag(&ticket.invitation, &ticket.secret);
                let won = dialer
                    .race(
                        std::slice::from_ref(route),
                        RelayScope::Peer,
                        RELAY_WITHIN,
                        |t, deadline| async move {
                            let left = deadline.saturating_duration_since(Instant::now());
                            dial_join(&t.addr, t.route.relay, t.route.handle, tag, left)
                                .await
                                .map_err(relay_failure)
                        },
                    )
                    .await
                    .map_err(race_error)?;
                Ok(Box::new(won.conn))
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
    /// This process's one way to reach relays: it remembers how each relay
    /// address did and races them.
    dialer: RelayDialer,
}

impl RelayState {
    pub(crate) fn new(root: &Path, policy: AddrPolicy) -> Self {
        Self {
            root: root.join("caller-relay"),
            files: Mutex::new(()),
            dialer: RelayDialer::new(policy),
        }
    }

    pub(crate) fn dialer(&self) -> &RelayDialer {
        &self.dialer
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

    /// This phone's key for the relays of `pin`, as connecting to it makes one.
    #[cfg(test)]
    pub(crate) fn make_key(&self, pin: &PublicKey) {
        self.credentials(pin, true).unwrap();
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
    /// A newer slot is signed by the same host and may add an endpoint.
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

    /// Serve the streams the computer opens on `connection`: its manifests,
    /// and its word that the pairing ended, which goes to `ended`.
    pub(crate) async fn receive(&self, connection: &Connection, ended: impl Fn(MuxStream)) {
        while let Some(stream) = connection.accept_stream().await {
            if stream.label() == crate::ending::LABEL {
                ended(stream);
                continue;
            }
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

/// Whose relay `route` is, by the manifest its computer signed: a computer
/// lists a Mousse relay with the region Plus gives every relay it runs, and a
/// relay its owner added with none.
fn relay_kind(manifest: &Manifest, route: &RelayRoute) -> Option<EngineRelayKind> {
    manifest
        .routes
        .iter()
        .any(|entry| !entry.region.is_empty() && entry.routes().contains(route))
        .then_some(EngineRelayKind::Mousse)
}

/// One relay route with the credentials it is dialled with.
#[derive(Clone)]
pub(crate) struct RelayDial {
    route: RelayRoute,
    auth: RelayAuth,
}

impl RelayDial {
    /// Whose relay this is. A paired route comes from the pairing ticket, which
    /// names only relays the computer's owner added.
    pub(crate) fn kind(&self) -> Option<EngineRelayKind> {
        match &self.auth {
            RelayAuth::Account(access) => relay_kind(access.manifest(), &self.route),
            RelayAuth::Paired(..) => None,
        }
    }

    pub(crate) fn row_id(&self) -> String {
        match self.auth {
            RelayAuth::Account(_) => automatic_id(Way::Relay),
            RelayAuth::Paired(..) => crate::session_routes::route_id(&self.route.to_hint()),
        }
    }

    /// The saved route this is; `None`: the account's.
    pub(crate) fn saved_hint(&self) -> Option<String> {
        matches!(self.auth, RelayAuth::Paired(..)).then(|| self.route.to_hint())
    }

    fn usable(&self) -> Result<(), NetError> {
        match &self.auth {
            RelayAuth::Account(access) => access
                .usable()
                .map_err(|e| NetError::Refused(e.to_string())),
            RelayAuth::Paired(..) => Ok(()),
        }
    }

    /// `CALL` on `target` with this route's key; with a saved invitation tag,
    /// a `JOIN` when the relay does not know the key yet.
    async fn splice(
        &self,
        target: &RelayTarget,
        class: Class,
        deadline: Instant,
    ) -> Result<WsPipe, RelayError> {
        let left = || deadline.saturating_duration_since(Instant::now());
        let (relay, handle) = (target.route.relay, target.route.handle);
        let (key, tag) = match &self.auth {
            RelayAuth::Paired(key, tag) => (key, *tag),
            RelayAuth::Account(access) => (access.caller_key(), None),
        };
        match dial_call(&target.addr, relay, handle, key, class, left()).await {
            Err(RelayError::Unreachable) if class == Class::Interactive && tag.is_some() => {
                let tag = tag.expect("checked");
                dial_join(&target.addr, relay, handle, tag, left()).await
            }
            called => called,
        }
    }
}

/// A relay connection's place in the dialer's pool: told how it ended.
pub(crate) struct RelayLeg {
    dialer: RelayDialer,
    target: RelayTarget,
    established: Instant,
}

impl RelayLeg {
    fn end(&self, how: Ended) {
        self.dialer.ended(&self.target, self.established, how);
    }

    /// The connection on this leg closed for `reason`: a relay that broke or
    /// dropped it early cools off, so the next dial starts on another.
    pub(crate) fn closed(&self, reason: &CloseReason) {
        self.end(match reason {
            // The computer's own word, not the relay's doing.
            CloseReason::Local(_) | CloseReason::Peer(_) => Ended::Closed,
            CloseReason::PipeClosed => Ended::Dropped,
            CloseReason::Io(_) | CloseReason::Unresponsive => Ended::Failed,
        });
    }
}

/// The relay a connection was opened through.
pub(crate) struct RelayPath {
    /// The route and credentials that won, for a companion on the same relay.
    pub dial: RelayDial,
    pub leg: RelayLeg,
}

/// A connection through a relay, its leg's observe token for direct QUIC,
/// and the relay it runs through.
pub(crate) type RelayOpened = (Connection, Option<ObserveToken>, RelayPath);

/// Race every route of `dials` (each with its own credentials) through the
/// shared dialer up to `SPLICED`, then run the peer TLS on the winner. `give_up` moves on
/// with each of the two steps with the computer.
pub(crate) async fn connect(
    dialer: &RelayDialer,
    dials: &[RelayDial],
    caller: &Caller,
    pin: PublicKey,
    class: Class,
    give_up: &GiveUp,
) -> Result<RelayOpened, NetError> {
    let mut usable = Vec::new();
    let mut refused = None;
    for dial in dials {
        match dial.usable() {
            Ok(()) => usable.push(dial),
            Err(error) => refused = Some(error),
        }
    }
    let routes: Vec<_> = usable.iter().map(|dial| dial.route.clone()).collect();
    let of = |route: &RelayRoute| usable.iter().find(|dial| &dial.route == route).copied();
    let won = dialer
        .race(
            &routes,
            RelayScope::Peer,
            RELAY_WITHIN,
            |target, deadline| {
                let dial = of(&target.route);
                async move {
                    let dial = dial.ok_or(relay_failure(RelayError::Unreachable))?;
                    dial.splice(&target, class, deadline)
                        .await
                        .map_err(relay_failure)
                }
            },
        )
        .await
        .map_err(|error| match (&error, refused) {
            (RaceError::NoTargets, Some(refused)) => refused,
            _ => race_error(error),
        })?;
    let dial = of(&won.target.route).expect("a raced route").clone();
    let leg = RelayLeg {
        dialer: dialer.clone(),
        target: won.target,
        established: won.established,
    };
    let mut pipe = won.conn;
    let token = pipe.take_observe_token();
    // Bound only the steps with the computer: the relay already spliced.
    let met = async {
        give_up.allow(ADMIT_WITHIN);
        let passed = tokio::time::timeout(PEER_STEP_WITHIN, caller.step1(pipe, pin))
            .await
            .unwrap_or(Err(NetError::Timeout("peer TLS through relay")))?;
        give_up.allow(ADMIT_WITHIN);
        tokio::time::timeout(PEER_STEP_WITHIN, caller.dial_passed(passed))
            .await
            .unwrap_or(Err(NetError::Timeout(
                "the computer's answer through relay",
            )))
    };
    let conn = match met.await {
        Ok(conn) => conn,
        Err(error) => {
            leg.end(if peer_refused(&error) || way_refused(&error) {
                Ended::Closed
            } else {
                Ended::Failed
            });
            return Err(error);
        }
    };
    if let Err(error) = dial.usable() {
        conn.close(ErrorCode::GrantRevoked);
        return Err(error);
    }
    Ok((conn, token, RelayPath { dial, leg }))
}

/// The error a relay race that found no winner reports.
fn race_error(error: RaceError<RelayTarget, RelayError>) -> NetError {
    NetError::Relay(match error {
        RaceError::NoTargets => RelayError::Unreachable,
        RaceError::Stopped { error, .. } => error,
        RaceError::Failed { mut errors, .. } => {
            errors.pop().map_or(RelayError::Timeout, |(_, error)| error)
        }
    })
}

pub(crate) fn peer_refused(error: &NetError) -> bool {
    matches!(
        error,
        NetError::Version { .. }
            | NetError::Closed(mousse_net_io::CloseReason::Peer(
                ErrorCode::AwaitingApproval
                    | ErrorCode::NotAuthorized
                    | ErrorCode::GrantRevoked
                    | ErrorCode::NotPaired
                    | ErrorCode::SignedOut
                    | ErrorCode::UnsupportedVersion
            ))
    )
}

/// The computer let the call in and said no to this one way: the others may
/// still work.
pub(crate) fn way_refused(error: &NetError) -> bool {
    matches!(
        error,
        NetError::Closed(CloseReason::Peer(ErrorCode::RouteNotAllowed))
    )
}

fn open_manifest(pin: &PublicKey, bytes: &[u8]) -> Option<Manifest> {
    if bytes.len() > RELAY_MESSAGE_MAX {
        return None;
    }
    Manifest::open(&Envelope::decode(bytes).ok()?, pin).ok()
}

pub(crate) async fn read_frame(mut reader: StreamReader, limit: usize) -> Option<Vec<u8>> {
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

#[cfg(test)]
mod tests {
    use super::*;
    use mousse_net_core::{
        identity::{IdentityRecord, IdentitySigner, SoftwareKey},
        manifest::ManifestRoute,
        relay_endpoint::RelayEndpoint,
    };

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
        let state = RelayState::new(&root, AddrPolicy::debug());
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

        let reopened = RelayState::new(&root, AddrPolicy::debug());
        // A newer signed slot can add an endpoint the cached manifest lacks.
        let mut added = managed.clone();
        added.endpoint = RelayEndpoint::parse("added.example:443").unwrap();
        let mixed = vec![managed.clone(), added];
        assert_eq!(
            reopened.account_routes(&pin, 0, mixed.clone()),
            [managed.clone()]
        );
        assert_eq!(reopened.account_routes(&pin, 2, mixed.clone()), mixed);
        let routes = reopened.account_routes(&pin, 1, account_routes);
        assert_eq!(routes, [managed]);
        let sent = reopened.dialer().race(
            &routes,
            RelayScope::Peer,
            WITHIN,
            |t, deadline| async move {
                let left = deadline.saturating_duration_since(Instant::now());
                dial_join(&t.addr, t.route.relay, t.route.handle, [5; 32], left)
                    .await
                    .map_err(relay_failure)
            },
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
        let state = RelayState::new(&root, AddrPolicy::debug());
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
        let state = RelayState::new(&root, AddrPolicy::debug());
        assert_eq!(state.manifest(&pin).unwrap().sequence, 2);
        // Only the kept manifest's hosts, without ports; none for a computer with no manifest.
        assert_eq!(state.manifest_hosts(&pin), ["second.example"]);
        assert!(state.manifest_hosts(&other.public_key()).is_empty());
        fs::remove_dir_all(root).unwrap();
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
        // A way that is off says nothing of the others, nor of the relay.
        assert!(!peer_refused(&closed(ErrorCode::RouteNotAllowed)));
        assert!(way_refused(&closed(ErrorCode::RouteNotAllowed)));
    }
}

#[cfg(test)]
mod dial_tests;
