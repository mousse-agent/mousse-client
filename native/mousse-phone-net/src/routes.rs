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
                let pipe = dial_relay(
                    caller.addr_policy(),
                    route,
                    None,
                    Some(tag),
                    false,
                    0,
                    DialBudget::PAIRING,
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
                let mut pipe = dial_relay(
                    policy,
                    &route,
                    Some(key),
                    credentials.tag,
                    observe,
                    attempt,
                    DialBudget::SESSION,
                )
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
    budget: DialBudget,
) -> Result<mousse_net_io::relay::WsPipe, NetError> {
    let deadline = tokio::time::Instant::now() + budget.total;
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
    let tried = by_address(
        &allowed,
        attempt,
        deadline,
        budget.per_address,
        |addr, budget| {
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
        },
    )
    .await;
    tried.map_err(NetError::Relay)
}

/// One address: CALL with the caller key, and JOIN with the saved tag when CALL
/// could not get through. With a tag, CALL gets at most half of `budget` so JOIN
/// has the rest; without one, CALL gets all of it.
pub(crate) async fn call_then_join<T, C, CF, J, JF>(
    budget: Duration,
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
    let call_within = if tag.is_some() { budget / 2 } else { budget };
    let failure = match tokio::time::timeout(call_within, call(call_within)).await {
        Ok(Ok(value)) => return Ok(value),
        Ok(Err(error)) => error,
        Err(_) => RelayError::Timeout,
    };
    match tag {
        Some(tag) if matches!(failure, RelayError::Unreachable | RelayError::Timeout) => {
            let left = budget.saturating_sub(started.elapsed());
            if left.is_zero() {
                return Err(RelayError::Timeout);
            }
            tokio::time::timeout(left, join(tag, left))
                .await
                .unwrap_or(Err(RelayError::Timeout))
        }
        _ => Err(failure),
    }
}

/// How long one address of a relay may take in a session connect, at most.
pub(crate) const ADDRESS_WITHIN: Duration = Duration::from_secs(2);

/// How long one relay dial may take, in all and per address.
#[derive(Clone, Copy, Debug)]
pub(crate) struct DialBudget {
    pub total: Duration,
    pub per_address: Duration,
}

impl DialBudget {
    /// A session connect: inside the phone's 5 s attempt.
    pub const SESSION: Self = Self {
        total: WITHIN,
        per_address: ADDRESS_WITHIN,
    };
    /// Pairing: a one-off the person is watching, often on a slow first network.
    pub const PAIRING: Self = Self {
        total: Duration::from_secs(10),
        per_address: WITHIN,
    };
}

/// Try `addresses` one at a time, starting at `attempt` (mod their count), each
/// for `per_address` or the time left before `deadline`, whichever is less.
pub(crate) async fn by_address<A, T, F, Fut>(
    addresses: &[A],
    attempt: usize,
    deadline: tokio::time::Instant,
    per_address: Duration,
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
        let budget = left.min(per_address);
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
    use tokio::time::{sleep, timeout, Instant};

    #[tokio::test(start_paused = true)]
    async fn a_dead_first_address_leaves_time_for_the_second() {
        let started = Instant::now();
        let deadline = started + WITHIN;
        let got = timeout(
            WITHIN,
            by_address(&["dead", "live"], 0, deadline, ADDRESS_WITHIN, |addr, _| {
                let addr = *addr;
                async move {
                    if addr == "dead" {
                        std::future::pending::<()>().await;
                    }
                    sleep(Duration::from_millis(300)).await;
                    Ok::<_, RelayError>(addr)
                }
            }),
        )
        .await;
        assert_eq!(got.ok().map(|r| r.ok()), Some(Some("live")));
        assert_eq!(
            started.elapsed(),
            ADDRESS_WITHIN + Duration::from_millis(300)
        );
        // The next attempt starts at the second address.
        let started = Instant::now();
        let got = by_address(
            &["dead", "live"],
            1,
            started + WITHIN,
            ADDRESS_WITHIN,
            |addr, _| {
                let addr = *addr;
                async move {
                    if addr == "dead" {
                        std::future::pending::<()>().await;
                    }
                    Ok::<_, RelayError>(addr)
                }
            },
        )
        .await;
        assert_eq!(got.ok(), Some("live"));
        assert_eq!(started.elapsed(), Duration::ZERO);
    }

    async fn with(budget: DialBudget, first_needs: Duration) -> Result<&'static str, RelayError> {
        let started = Instant::now();
        by_address(
            &["slow", "other"],
            0,
            started + budget.total,
            budget.per_address,
            |addr, _| {
                let addr = *addr;
                async move {
                    if addr == "slow" {
                        sleep(first_needs).await;
                        return Ok(addr);
                    }
                    std::future::pending().await
                }
            },
        )
        .await
    }

    #[tokio::test(start_paused = true)]
    async fn pairing_keeps_its_old_budget_and_a_session_its_caps() {
        // Pairing: a first address that needs 3 s still connects.
        assert_eq!(
            with(DialBudget::PAIRING, Duration::from_secs(3)).await.ok(),
            Some("slow")
        );
        assert_eq!(DialBudget::PAIRING.total, Duration::from_secs(10));
        assert_eq!(DialBudget::PAIRING.per_address, Duration::from_secs(5));
        // A session attempt: 2 s per address within 5 s, unchanged, so the slow
        // address is cut at 2 s and the other at 2 s more.
        let started = Instant::now();
        assert!(with(DialBudget::SESSION, Duration::from_secs(3))
            .await
            .is_err());
        assert_eq!(started.elapsed(), 2 * ADDRESS_WITHIN);
        assert_eq!(DialBudget::SESSION.total, WITHIN);
        assert_eq!(DialBudget::SESSION.per_address, ADDRESS_WITHIN);
    }

    #[tokio::test(start_paused = true)]
    async fn every_address_dead_ends_at_the_deadline() {
        let started = Instant::now();
        let got = by_address(
            &[1, 2, 3, 4],
            0,
            started + WITHIN,
            ADDRESS_WITHIN,
            |_, budget| async move {
                assert!(budget <= ADDRESS_WITHIN);
                std::future::pending::<Result<(), RelayError>>().await
            },
        )
        .await;
        assert!(got.is_err());
        // 2 s, 2 s, then the 1 s left; the fourth never starts.
        assert_eq!(started.elapsed(), WITHIN);
    }
}

#[cfg(test)]
mod call_then_join_tests {
    use super::*;
    use tokio::time::{sleep, Instant};

    #[tokio::test(start_paused = true)]
    async fn a_hanging_call_leaves_time_for_join() {
        let started = Instant::now();
        let got = call_then_join(
            ADDRESS_WITHIN,
            Some([7; 32]),
            |_| std::future::pending::<Result<&str, RelayError>>(),
            |_, left| async move {
                assert_eq!(left, ADDRESS_WITHIN / 2);
                sleep(Duration::from_millis(300)).await;
                Ok("join")
            },
        )
        .await;
        assert_eq!(got.ok(), Some("join"));
        assert_eq!(
            started.elapsed(),
            ADDRESS_WITHIN / 2 + Duration::from_millis(300)
        );
        assert!(started.elapsed() <= ADDRESS_WITHIN);
    }

    #[tokio::test(start_paused = true)]
    async fn without_a_tag_call_keeps_the_whole_budget() {
        let started = Instant::now();
        let got = call_then_join(
            ADDRESS_WITHIN,
            None,
            |within| async move {
                assert_eq!(within, ADDRESS_WITHIN);
                sleep(ADDRESS_WITHIN - Duration::from_millis(100)).await;
                Ok("call")
            },
            |_, _| async { Err::<&str, _>(RelayError::Unreachable) },
        )
        .await;
        assert_eq!(got.ok(), Some("call"));
        assert_eq!(
            started.elapsed(),
            ADDRESS_WITHIN - Duration::from_millis(100)
        );
        // A call that hangs ends with the budget, and no JOIN runs.
        let started = Instant::now();
        let got = call_then_join(
            ADDRESS_WITHIN,
            None,
            |_| std::future::pending::<Result<&str, RelayError>>(),
            |_, _| async { panic!("no JOIN without a tag") },
        )
        .await;
        assert!(got.is_err());
        assert_eq!(started.elapsed(), ADDRESS_WITHIN);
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
    const ATTEMPT: Duration = Duration::from_secs(5);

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
