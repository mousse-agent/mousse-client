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
/// How long one relay has alone before the next is tried beside it.
pub(crate) const RELAY_STAGGER: Duration = Duration::from_secs(1);

/// Run `tries` in order, starting the next when the running ones have not
/// succeeded within `stagger` or one just failed. The first success wins and the
/// rest are dropped; an error that `fatal` picks ends it at once. `None` when
/// there was nothing to try; otherwise the last error.
pub(crate) async fn staggered<T, E, F>(
    tries: impl IntoIterator<Item = F>,
    stagger: Duration,
    fatal: impl Fn(&E) -> bool,
) -> Option<Result<T, E>>
where
    F: std::future::Future<Output = Result<T, E>>,
{
    use futures_util::stream::{FuturesUnordered, StreamExt};
    let mut pending = tries.into_iter().peekable();
    let mut running = FuturesUnordered::new();
    running.push(pending.next()?);
    let mut last = None;
    loop {
        let more = pending.peek().is_some();
        tokio::select! {
            done = running.next(), if !running.is_empty() => match done {
                Some(Ok(value)) => return Some(Ok(value)),
                Some(Err(error)) => {
                    if fatal(&error) {
                        return Some(Err(error));
                    }
                    last = Some(error);
                    match pending.next() {
                        Some(next) => running.push(next),
                        None if running.is_empty() => return last.map(Err),
                        None => {}
                    }
                }
                None => return last.map(Err),
            },
            _ = tokio::time::sleep(stagger), if more => {
                if let Some(next) = pending.next() {
                    running.push(next);
                }
            }
        }
    }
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
                let pipe = dial_relay(caller.addr_policy(), route, None, Some(tag), false).await?;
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
        // Each relay gets a real chance within one bounded attempt: the next starts
        // when the one before has not answered within RELAY_STAGGER (or failed),
        // the first through wins and the rest are dropped.
        let tries = routes.into_iter().map(|route| {
            let key = &key;
            let credentials = &credentials;
            async move {
                let policy = caller.addr_policy();
                let mut pipe =
                    dial_relay(policy, &route, Some(key), credentials.tag, observe).await?;
                let token = pipe.take_observe_token();
                match tokio::time::timeout(WITHIN, caller.dial(pipe, pin)).await {
                    Ok(Ok(connection)) => Ok((connection, token)),
                    Ok(Err(error)) => Err(error),
                    Err(_) => Err(NetError::Timeout("peer TLS through relay")),
                }
            }
        });
        staggered(tries, RELAY_STAGGER, |error| {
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
) -> Result<mousse_net_io::relay::WsPipe, NetError> {
    let attempt = async {
        let endpoint = &route.endpoint;
        let name = match &endpoint.host {
            EndpointHost::Dns(name) => Some(name.clone()),
            _ => None,
        };
        let direct = LocalRoute::parse(&format!("tcp://{endpoint}"))?;
        let resolver: Arc<dyn Resolver> = Arc::new(SystemResolver);
        let addresses = pipe::resolve(&direct, policy, &resolver).await?;
        let mut last = RelayError::Unreachable;
        for (addr, class) in addresses.into_iter().take(16) {
            let allowed = match class {
                AddrClass::Public | AddrClass::Tailnet => true,
                AddrClass::Lan => cfg!(debug_assertions) && addr.ip().is_loopback(),
                AddrClass::Forbidden => false,
            };
            if !allowed {
                continue;
            }
            let addr = RelayAddr {
                addr,
                name: name.clone(),
            };
            let failure = match key {
                Some(key) => match dial_call_as(
                    &addr,
                    route.relay,
                    route.handle,
                    key,
                    Class::Interactive,
                    WITHIN,
                    observe,
                )
                .await
                {
                    Ok(pipe) => return Ok(pipe),
                    Err(error) => error,
                },
                None => RelayError::Unreachable,
            };
            last = match tag {
                Some(tag) if matches!(failure, RelayError::Unreachable | RelayError::Timeout) => {
                    match dial_join(&addr, route.relay, route.handle, tag, WITHIN).await {
                        Ok(pipe) => return Ok(pipe),
                        Err(error) => error,
                    }
                }
                _ => failure,
            };
        }
        Err(NetError::Relay(last))
    };
    tokio::time::timeout(WITHIN * 2, attempt)
        .await
        .unwrap_or(Err(NetError::Relay(RelayError::Timeout)))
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
mod staggered_tests {
    use super::*;
    use std::future::Future;
    use std::pin::Pin;
    use tokio::time::{sleep, Instant};

    type Try = Pin<Box<dyn Future<Output = Result<&'static str, &'static str>>>>;

    fn hang() -> Try {
        Box::pin(std::future::pending())
    }
    fn after(ms: u64, out: Result<&'static str, &'static str>) -> Try {
        Box::pin(async move {
            sleep(Duration::from_millis(ms)).await;
            out
        })
    }

    #[tokio::test(start_paused = true)]
    async fn a_hanging_first_relay_does_not_keep_the_second_from_connecting() {
        let started = Instant::now();
        let got = tokio::time::timeout(
            Duration::from_secs(5),
            staggered([hang(), after(300, Ok("second"))], RELAY_STAGGER, |_| false),
        )
        .await;
        assert_eq!(got, Ok(Some(Ok("second"))));
        assert_eq!(
            started.elapsed(),
            RELAY_STAGGER + Duration::from_millis(300)
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_failed_relay_starts_the_next_at_once() {
        let started = Instant::now();
        let got = staggered(
            [after(100, Err("down")), after(100, Ok("b"))],
            RELAY_STAGGER,
            |_| false,
        )
        .await;
        assert_eq!(got, Some(Ok("b")));
        assert_eq!(started.elapsed(), Duration::from_millis(200));
    }

    #[tokio::test(start_paused = true)]
    async fn with_every_route_dead_the_attempt_still_ends_at_its_bound() {
        let started = Instant::now();
        let got = tokio::time::timeout(
            Duration::from_secs(5),
            staggered([hang(), hang(), hang()], RELAY_STAGGER, |_| false),
        )
        .await;
        assert!(got.is_err());
        assert_eq!(started.elapsed(), Duration::from_secs(5));
        // All failing: the last error, and nothing to try is `None`.
        let got = staggered(
            [after(10, Err("a")), after(10, Err("b"))],
            RELAY_STAGGER,
            |_| false,
        )
        .await;
        assert_eq!(got, Some(Err("b")));
        assert_eq!(
            staggered(Vec::<Try>::new(), RELAY_STAGGER, |_| false).await,
            None
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_fatal_error_ends_it_at_once() {
        let got = staggered(
            [after(10, Err("version")), after(100, Ok("b"))],
            RELAY_STAGGER,
            |e| *e == "version",
        )
        .await;
        assert_eq!(got, Some(Err("version")));
    }
}
