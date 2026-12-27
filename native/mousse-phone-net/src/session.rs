use crate::{
    direct::{self, LanFinder, LocalNetworkBrowser, MobileDirectKind, MobileDirectProblem},
    pairing::{hello, runtime},
    quic::{DirectQuic, NoQuic, PunchMiss, PUNCH_WITHIN, ROUTE_FAILED},
    routes::{self, RelayPath},
    session_routes::{self, AddRouteKind, AlternateRoute, ConfiguredRoutes, RouteEdit},
    transfers::{self, Busy, Running},
    CallFailureKind, ComputerStatus, ComputerStatusKind, EngineRelayKind, MobileIdentity,
    PairingError,
};
use mousse_net_core::mux::PriorityClass;
use mousse_net_core::route_select::{self, Backoff, Link as RouteLink, Selector, Step, Way};
use mousse_net_core::{
    identity::PublicKey, pairing::RouteHost, relay::msg::Class, relay_endpoint::RelayEndpoint,
    ErrorCode,
};
use mousse_net_io::{
    caller::{route_refused, Caller},
    pipe::{AddrPolicy, LocalRoute, Route},
    relay::{ObserveToken, RelayError},
    store::PeerRecord,
    CloseReason, Connection, Limits, MuxStream, NetError, Reached, SystemClock,
};
use mousse_plus_client::account_client::{ComputerAccess, DialError};
use std::{
    collections::{BTreeMap, BTreeSet},
    future::Future,
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    sync::{broadcast, watch},
    time,
};

/// What the agreed wire hello gives: the minor this connection speaks.
type Hello = u64;

/// One live connection to a computer, shared by every pipe stream on it.
/// Streams that wait for an answer count as busy, so a move to a direct path
/// lets them finish on the old one first. Bulk transfers keep the path until
/// they end, unless the path is slow for them ([`hand_over_wait`]).
pub(crate) struct AppConnection {
    pub transport: Arc<Connection>,
    /// The wire minor the computer agreed.
    #[allow(dead_code)]
    pub minor: Hello,
    /// Its calls and bulk transfers (`mousse.put`, `mousse.blob`).
    busy: watch::Sender<Running>,
    app_ready: watch::Sender<bool>,
    generation: u64,
    bulk: Option<BulkRelay>,
}

struct BulkRelay {
    caller: Arc<Caller>,
    path: RelayPath,
    app: tokio::sync::Mutex<Option<Arc<AppConnection>>>,
}

/// How a stream counts toward its connection being busy.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Counts {
    Not,
    /// A call that waits for an answer.
    Call,
    /// A bulk transfer: the path does not change under it.
    Transfer,
}

impl AppConnection {
    pub(crate) fn new(transport: Connection, minor: Hello) -> Self {
        static NEXT_GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        Self {
            transport: Arc::new(transport),
            minor,
            busy: watch::channel(Running::default()).0,
            app_ready: watch::channel(false).0,
            generation: NEXT_GENERATION.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            bulk: None,
        }
    }

    pub(crate) fn busy(this: &Arc<Self>, transfer: bool) -> Busy {
        Busy::hold(&this.busy, transfer)
    }
}

/// A computer's connection state or path changed: for the pipe's `CONN_STATE`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ConnEvent {
    pub identity: String,
    /// `None` once the computer is no longer paired.
    pub kind: Option<ComputerStatusKind>,
    pub path: Option<MobileConnectionPath>,
    pub connection: Option<u64>,
}

fn event_of(identity: &str, link: &Link) -> ConnEvent {
    ConnEvent {
        identity: identity.to_owned(),
        kind: Some(link.kind),
        path: link.path,
        connection: link.connection.as_ref().map(|app| app.generation),
    }
}

const CONNECT_WAIT: Duration = Duration::from_secs(5);
const RETRY_MAX: Duration = Duration::from_secs(30);
/// How long connections stay open after the app leaves the screen, so a quick
/// switch back needs no new handshake. Then they close cleanly, before Android
/// freezes the app's sockets and paths die by timeout. A send with files in the
/// background keeps the app in the foreground (`MousseNetEngine.holdForeground`).
static BACKGROUND_GRACE_MS: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(20_000);

/// The computers whose link is up, of `(identity, up)` pairs.
fn live_links<'a>(links: impl IntoIterator<Item = (&'a String, bool)>) -> Vec<&'a String> {
    links
        .into_iter()
        .filter_map(|(identity, up)| up.then_some(identity))
        .collect()
}

/// Note on each computer's speed log why its link closed.
fn note_background_close<'a>(identities: impl IntoIterator<Item = &'a String>, grace: Duration) {
    for identity in identities {
        crate::perf::Timer::start_in("background", &crate::perf::short(identity), identity).note(
            &format!(
                "closed cleanly after {} s in the background",
                grace.as_secs()
            ),
        );
    }
}

/// After `grace`, if the app is still away (`still_away`), run `close` once.
/// Returns whether it closed.
async fn after_grace(
    grace: Duration,
    still_away: impl FnOnce() -> bool,
    close: impl FnOnce(),
) -> bool {
    time::sleep(grace).await;
    if !still_away() {
        return false;
    }
    close();
    true
}

/// A connection kept through the background must answer a ping this fast on
/// return, or it is replaced.
const RESUME_PING: Duration = Duration::from_millis(800);
/// A computer that cannot be reached is shown as connecting, and tried again
/// quickly, for this long after the app or the network came back or a connection
/// dropped; only then does it show as offline and back off.
const OFFLINE_AFTER: Duration = Duration::from_secs(5);
const QUIET_RETRY: Duration = Duration::from_millis(500);
/// Why a QUIC path ended, for the speed log. One row per close, never per
/// packet. `conn_id` and `idle` are optional: `conn_id` is the transport's
/// shared connection id (so the phone row lines up with the desktop's close log)
/// and `idle` is how long since the path last carried traffic.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct QuicEnd<'a> {
    /// The path kind that ended, e.g. `direct-quic`.
    path: &'a str,
    lasted: Duration,
    /// `foreground`, `background` or `off`.
    state: &'a str,
    why: &'a str,
    hold: Option<Duration>,
    idle: Option<Duration>,
    conn_id: Option<&'a str>,
}

impl QuicEnd<'_> {
    /// The note: the readable sentence first (the close reason, then any hold),
    /// then `key=value` fields for tools. The whole note fits the speed log's
    /// [`crate::perf::RECORD_NOTE`]: a long reason is cut, never the fields.
    fn note(&self) -> String {
        let mut fields = format!(
            " | path={} lasted_ms={}",
            self.path,
            self.lasted.as_millis()
        );
        if let Some(idle) = self.idle {
            fields.push_str(&format!(" idle_ms={}", idle.as_millis()));
        }
        if let Some(id) = self.conn_id {
            fields.push_str(&format!(" conn_id={id}"));
        }
        let hold = self
            .hold
            .map(|hold| format!("; no punch for {} s", hold.as_secs()))
            .unwrap_or_default();
        let head = format!("after {} s, {}: ", self.lasted.as_secs(), self.state);
        let room = crate::perf::RECORD_NOTE.saturating_sub(head.len() + hold.len() + fields.len());
        format!("{head}{}{hold}{fields}", crate::perf::cut(self.why, room))
    }
}

/// Save the speed log's row for a punched QUIC path the session closed itself
/// (a wake, or a handover to another path), which no `Ended::Closed` notes.
fn record_quic_closed(identity: &str, conn: &Connection, lasted: Duration, state: &str, why: &str) {
    record_quic_end(
        identity,
        &quic_end_note(lasted, state, why, None, Some(conn)),
    );
}

fn quic_end_note(
    lasted: Duration,
    state: &str,
    why: &str,
    hold: Option<Duration>,
    conn: Option<&Connection>,
) -> String {
    let conn_id = conn.map(|conn| conn.conn_id().to_string());
    QuicEnd {
        path: "direct-quic",
        lasted,
        state,
        why,
        hold,
        idle: conn.and_then(Connection::last_rx_age),
        conn_id: conn_id.as_deref(),
    }
    .note()
}

/// Save the speed log's row for a QUIC path that ended, whole (a timer's note
/// keeps only 48 bytes).
fn record_quic_end(identity: &str, note: &str) {
    crate::perf::record(
        "quic end",
        &crate::perf::short(identity),
        identity,
        note,
        None,
    );
}

/// The longest one connect attempt may take to reach the computer before it counts as
/// a miss and is tried again. A socket frozen while the app was away must not hold it
/// for minutes.
const OPEN_WITHIN: Duration = Duration::from_secs(10);

/// How long a computer that was reached may take to let this phone in. One that removed
/// it says so only after ten seconds (it waits that long for a pairing proof): given up
/// sooner, it looked offline. A second more than [`routes::PEER_STEP_WITHIN`], which
/// says what went wrong on a relay.
pub(crate) const ADMIT_WITHIN: Duration = Duration::from_secs(14);

/// When one connect attempt is given up. Getting further with the computer moves it on.
pub(crate) struct GiveUp(pub(crate) watch::Sender<time::Instant>);

impl GiveUp {
    pub(crate) fn after(within: Duration) -> Self {
        Self(watch::Sender::new(time::Instant::now() + within))
    }

    /// Give the attempt at least `within` from now.
    pub(crate) fn allow(&self, within: Duration) {
        let until = time::Instant::now() + within;
        self.0.send_if_modified(|at| {
            let later = until > *at;
            *at = until.max(*at);
            later
        });
    }
}

/// Run one connect attempt until `give_up` says to stop.
async fn within_open<T>(
    give_up: &GiveUp,
    attempt: impl Future<Output = Result<T, CallFailureKind>>,
) -> Result<T, CallFailureKind> {
    let mut attempt = std::pin::pin!(attempt);
    let mut moved = give_up.0.subscribe();
    loop {
        let at = *moved.borrow_and_update();
        tokio::select! {
            result = &mut attempt => return result,
            _ = moved.changed() => {}
            _ = time::sleep_until(at) => return Err(CallFailureKind::Offline),
        }
    }
}

/// Wait while the app is in the background: no connect attempt runs there. Once in
/// the foreground, returns whether the network changed meanwhile; `Err` when the
/// worker stopped.
async fn until_foreground(
    foreground: impl Fn() -> bool,
    kick: &mut watch::Receiver<u64>,
    signal: &mut watch::Receiver<()>,
) -> Result<bool, ()> {
    let mut network_changed = false;
    while !foreground() {
        tokio::select! {
            changed = kick.changed() => if changed.is_err() { return Err(()); },
            changed = signal.changed() => {
                if changed.is_err() { return Err(()); }
                network_changed = true;
            }
        }
    }
    Ok(network_changed)
}

/// One way this phone reaches a computer, as Settings shows it. Only the host: never a relay key or handle.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct MobileReach {
    /// `network` (a direct address, such as the same Wi-Fi), `tunnel` (a `wss` route, such as Cloudflare
    /// Tunnel) or `relay` (a relay, such as Mousse Plus or your own).
    pub kind: String,
    pub host: String,
    /// The route that connected last.
    pub last: bool,
    /// A relay the computer's owner set up: one of the computer's pairing-ticket hints. A ticket names only the
    /// relays the owner added on the computer with a `mousse-relay://` link (`relay.enroll`), which a hosted relay
    /// refuses; hosted relays reach the phone only in signed manifests, never here. False for any other reach, and
    /// for a ticket relay on the same host as a hosted relay in the computer's manifest.
    pub own: bool,
}

fn reach_of(hint: &str) -> Option<(String, String)> {
    let (scheme, rest) = hint.split_once("://")?;
    let host = rest.split('/').next().filter(|host| !host.is_empty())?;
    let kind = match scheme {
        "tcp" => "network",
        "wss" => "tunnel",
        "relay" => "relay",
        _ => return None,
    };
    Some((kind.into(), host.chars().take(253).collect()))
}

/// Each saved route of `peer` once, the one that worked last first, at most eight. `hosted` holds the hosts of the
/// hosted relays in the computer's manifest: a ticket relay on one of those hosts is not marked as the owner's, since
/// its address would show a hosted relay's.
fn reaches_of(peer: &PeerRecord, hosted: &[String]) -> Vec<MobileReach> {
    let last = peer.last_route.as_deref().and_then(reach_of);
    // `routes` holds the pairing ticket's hints and nothing else (`finish_pairing`, `DirectPeerStore::store`).
    let ticket_relays: Vec<(String, String)> = peer
        .routes
        .iter()
        .filter_map(|hint| reach_of(hint))
        .filter(|(kind, _)| kind == "relay")
        .collect();
    let mut found: Vec<MobileReach> = Vec::new();
    for hint in peer
        .last_route
        .iter()
        .chain(&peer.addresses)
        .chain(&peer.routes)
    {
        let Some((kind, host)) = reach_of(hint) else {
            continue;
        };
        if found
            .iter()
            .any(|seen| seen.kind == kind && seen.host == host)
        {
            continue;
        }
        let is_last = last.as_ref() == Some(&(kind.clone(), host.clone()));
        let own = kind == "relay"
            && ticket_relays
                .iter()
                .any(|(_, ticket_host)| *ticket_host == host)
            && RelayEndpoint::parse(&host)
                .is_some_and(|endpoint| !hosted.contains(&endpoint.host_text().to_lowercase()));
        found.push(MobileReach {
            kind,
            host,
            last: is_last,
            own,
        });
    }
    found.truncate(8);
    found
}

#[derive(Clone, Default, uniffi::Record)]
pub struct SessionStatuses {
    pub revision: u64,
    pub computers: Vec<ComputerStatus>,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PeerConnectionState {
    identity: String,
    name: String,
    generation: Option<String>,
    #[serde(skip)]
    kind: ComputerStatusKind,
    state: &'static str,
    reason: Option<&'static str>,
    path: Option<&'static str>,
    routes: Vec<AlternateRoute>,
    app_ready: bool,
    deadline: Option<u64>,
    candidate: Option<String>,
    companion: Option<String>,
}

#[derive(Clone, Default, serde::Serialize)]
pub(crate) struct PeerSnapshot {
    revision: u64,
    computers: Vec<PeerConnectionState>,
}

impl PeerSnapshot {
    pub(crate) fn statuses(&self) -> SessionStatuses {
        SessionStatuses {
            revision: self.revision,
            computers: self
                .computers
                .iter()
                .map(|peer| ComputerStatus {
                    identity: peer.identity.clone(),
                    name: peer.name.clone(),
                    kind: peer.kind,
                })
                .collect(),
        }
    }
}

/// How this phone reached a computer.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum MobileConnectionPath {
    /// A direct route: the same network, a tailnet or a public address.
    Direct,
    /// Through a relay.
    Relay,
}

/// The live connection to one computer, for the connection details and speed log.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct MobileConnectionInfo {
    pub identity: String,
    pub kind: ComputerStatusKind,
    pub path: Option<MobileConnectionPath>,
    /// How long the last connect took, from the first try to the app hello.
    pub connect_ms: Option<u32>,
    /// Whether the last connect tried direct routes and none answered first.
    pub direct_failed: bool,
    /// On a direct path: which kind.
    pub direct_kind: Option<MobileDirectKind>,
    /// When the path last changed (connected, moved to direct or back), in Unix ms.
    pub changed_at_ms: Option<u64>,
    /// Why the path last changed.
    pub change: Option<MobilePathChange>,
    /// Through the relay: why the phone is not on a direct path.
    pub direct_problem: Option<MobileDirectProblem>,
}

/// Why the path to a computer last changed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum MobilePathChange {
    /// Connected.
    Connected,
    /// Connected again after the phone's network changed.
    NetworkChanged,
    /// Moved from the relay to a direct path that answered as this computer.
    FoundDirect,
    /// The direct path ended; back through the relay.
    DirectLost,
}

/// How a way's last try ended.
#[derive(Clone, PartialEq, Eq)]
enum Outcome {
    /// The computer was reached over the route with this id.
    Worked(String),
    /// Why it was not, in words for the person.
    Failed(&'static str),
    /// The computer answered, and does not let this phone in over it.
    NotAllowed,
}

/// Said after "Failed ·" on the row of a route its computer refused.
const ROUTE_NOT_ALLOWED: &str = "The computer does not allow this phone over this route";

/// The ways tried on the network the phone is on. A way not in it was not tried
/// there, or its try has not ended.
type Tried = BTreeMap<Way, Outcome>;

#[derive(Clone)]
struct Link {
    kind: ComputerStatusKind,
    connection: Option<Arc<AppConnection>>,
    candidate: Option<Arc<AppConnection>>,
    companion: Option<Arc<AppConnection>>,
    path: Option<MobileConnectionPath>,
    connect_ms: Option<u32>,
    direct_failed: bool,
    direct_kind: Option<MobileDirectKind>,
    changed_at_ms: Option<u64>,
    change: Option<MobilePathChange>,
    direct_problem: Option<MobileDirectProblem>,
    active_route: Option<String>,
    /// How the last try of each way ended on the network the phone is on.
    tried: Tried,
    deadline: Option<u64>,
}

impl Link {
    fn down(kind: ComputerStatusKind) -> Self {
        Self {
            kind,
            connection: None,
            candidate: None,
            companion: None,
            path: None,
            connect_ms: None,
            direct_failed: false,
            direct_kind: None,
            changed_at_ms: None,
            change: None,
            direct_problem: None,
            active_route: None,
            tried: Tried::default(),
            deadline: None,
        }
    }

    fn info(&self, identity: String) -> MobileConnectionInfo {
        MobileConnectionInfo {
            identity,
            kind: self.kind,
            path: self.path,
            connect_ms: self.connect_ms,
            direct_failed: self.direct_failed,
            direct_kind: self.direct_kind,
            changed_at_ms: self.changed_at_ms,
            change: self.change,
            direct_problem: self.direct_problem,
        }
    }

    fn until(mut self, wait: Duration) -> Self {
        self.deadline = Some((unix_ms() + wait.as_millis() as u64).div_ceil(1000));
        self
    }
}

fn unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_millis() as u64)
}

struct Worker {
    record: PeerRecord,
    routes: ConfiguredRoutes,
    /// An account computer (reached through the Plus account), not a paired one.
    account: bool,
    account_access: Option<AccountAccess>,
    refresh: watch::Sender<()>,
    /// Probe direct paths now: `false` on return to the foreground, `true` when the
    /// person asked (which also lifts a flap hold-off).
    kick: watch::Sender<u64>,
    link: watch::Sender<Link>,
}

struct State {
    foreground: bool,
    /// Counts trips to the background; a pending stop runs only for its own.
    background: u64,
    /// When the app last came to the foreground.
    foreground_since: Option<time::Instant>,
    workers: BTreeMap<String, Worker>,
    /// Account computers to keep a session with, by identity: reached through
    /// the Plus account with no pairing. A paired record for the same computer
    /// takes over from one.
    accounts: BTreeMap<String, AccountComputer>,
}

/// What dialing one account computer takes, fresh each time it is needed:
/// its routes and relay caller key from the account (`AccountClient::computer`).
pub(crate) type AccountAccess = Arc<
    dyn Fn(
            PublicKey,
        )
            -> std::pin::Pin<Box<dyn Future<Output = Result<ComputerAccess, DialError>> + Send>>
        + Send
        + Sync,
>;

/// An account computer the app connected to.
#[derive(Clone)]
pub(crate) struct AccountComputer {
    pub name: String,
    pub access: AccountAccess,
}

impl Worker {
    fn stop(&self) {
        if let Some(connection) = &self.link.borrow().connection {
            connection.transport.close(ErrorCode::Cancelled);
        }
        if let Some(candidate) = &self.link.borrow().candidate {
            candidate.transport.close(ErrorCode::Cancelled);
        }
        self.link
            .send_replace(Link::down(ComputerStatusKind::Offline));
    }
}

impl State {
    fn stop_all(&mut self) {
        for (_, worker) in std::mem::take(&mut self.workers) {
            worker.stop();
        }
    }
}

struct Book {
    state: Mutex<State>,
    statuses: watch::Sender<PeerSnapshot>,
    events: broadcast::Sender<ConnEvent>,
}

/// A computer's listed routes and its link's automatic ones. A saved
/// same-network address is the LAN route, and a listed or removed direct QUIC is
/// the person's: no second, automatic row for either.
fn with_automatic(configured: &ConfiguredRoutes, link: RouteLink) -> Vec<AlternateRoute> {
    let mut routes = configured.listed.clone();
    let listed = |way: Way| routes.iter().any(|route| route.kind == way.name());
    let quic_off = session_routes::blocked(route_select::QUIC_ROUTE, &configured.blocked);
    let automatic: Vec<AlternateRoute> = link
        .automatic()
        .iter()
        .copied()
        .filter(|way| match way {
            Way::Lan => !listed(Way::Lan),
            Way::Quic => !listed(Way::Quic) && !quic_off,
            _ => true,
        })
        .map(AlternateRoute::automatic)
        .collect();
    routes.extend(automatic);
    routes
}

impl Book {
    fn publish(&self, state: &State) {
        let computers = state
            .workers
            .values()
            .map(|worker| {
                let link = worker.link.borrow();
                let (state, reason) = crate::kind_text(link.kind);
                let conn = link.connection.as_ref();
                let route_link = if worker.account_access.is_some() {
                    RouteLink::Plus
                } else {
                    RouteLink::Paired
                };
                let mut routes = with_automatic(&worker.routes, route_link);
                let ids: BTreeSet<String> = routes.iter().map(|route| route.id.clone()).collect();
                // An address the phone found itself is the automatic LAN row's.
                let ran_on = |route: &AlternateRoute, id: &str| {
                    route.id == id || (route.automatic && route.kind == "lan" && !ids.contains(id))
                };
                for route in &mut routes {
                    let active = link.active_route.as_deref();
                    route.active = conn.is_some()
                        && active.is_some_and(|id| ran_on(route, id))
                        && (route.kind != "lan"
                            || link.direct_kind == Some(MobileDirectKind::SameNetwork));
                    if !route.enabled || route.active {
                        continue;
                    }
                    let way = link.tried.iter().find(|(way, _)| way.name() == route.kind);
                    match way.map(|(_, outcome)| outcome) {
                        Some(Outcome::Failed(words)) => route.failure = Some(*words),
                        Some(Outcome::NotAllowed) => route.failure = Some(ROUTE_NOT_ALLOWED),
                        Some(Outcome::Worked(id)) => route.proven = ran_on(route, id),
                        None => {}
                    }
                }
                routes.sort_by_key(|route| (route.cost, !route.automatic));
                PeerConnectionState {
                    identity: worker.record.identity.clone(),
                    name: worker.record.name.clone(),
                    generation: conn.map(|app| app.generation.to_string()),
                    kind: link.kind,
                    state,
                    reason,
                    path: match (link.path, link.direct_kind) {
                        (Some(MobileConnectionPath::Relay), _) => Some("relay"),
                        (_, Some(MobileDirectKind::SameNetwork)) => Some("lan"),
                        (_, Some(MobileDirectKind::Tailnet)) => Some("tailnet"),
                        (_, Some(MobileDirectKind::Internet)) => Some("public"),
                        (_, Some(MobileDirectKind::Tunnel)) => Some("tunnel"),
                        (_, Some(MobileDirectKind::Quic)) => Some("quic"),
                        _ => None,
                    },
                    routes,
                    app_ready: conn.is_some_and(|app| *app.app_ready.borrow()),
                    deadline: conn.map(|app| app.transport.deadline().0).or(link.deadline),
                    candidate: link
                        .candidate
                        .as_ref()
                        .map(|app| app.generation.to_string()),
                    companion: link
                        .companion
                        .as_ref()
                        .map(|app| app.generation.to_string()),
                }
            })
            .collect::<Vec<_>>();
        self.statuses.send_if_modified(|status| {
            if status.computers == computers {
                return false;
            }
            status.revision += 1;
            status.computers = computers;
            true
        });
    }

    fn emit(&self, identity: &str, link: &Link) {
        let _ = self.events.send(event_of(identity, link));
    }
}

/// Foreground-only, caller-only sessions to saved computers.
pub struct MobileSessions {
    pub(crate) identity: Arc<MobileIdentity>,
    caller: Arc<Caller>,
    name: String,
    book: Arc<Book>,
    finder: Arc<LanFinder>,
    quic: Arc<DirectQuic>,
}

impl MobileSessions {
    pub(crate) fn new(
        identity: Arc<MobileIdentity>,
        device_name: String,
        quic: Arc<DirectQuic>,
    ) -> Result<Arc<Self>, PairingError> {
        let mut caller = Caller::new(
            identity.signer(),
            Arc::new(SystemClock::new()),
            Limits::DEFAULT,
        );
        caller.use_addr_policy(AddrPolicy::for_build()?);
        let (statuses, _) = watch::channel(PeerSnapshot::default());
        let (events, _) = broadcast::channel(256);
        let sessions = Arc::new(Self {
            identity: identity.clone(),
            caller: Arc::new(caller),
            name: device_name,
            book: Arc::new(Book {
                state: Mutex::new(State {
                    foreground: false,
                    background: 0,
                    foreground_since: None,
                    workers: BTreeMap::new(),
                    accounts: BTreeMap::new(),
                }),
                statuses,
                events,
            }),
            finder: Arc::new(LanFinder::default()),
            quic,
        });
        identity.remember_sessions(&sessions);
        Ok(sessions)
    }

    pub fn set_foreground(&self, foreground: bool) -> Result<(), PairingError> {
        let mut state = self.book.state.lock().unwrap();
        if state.foreground == foreground {
            return Ok(());
        }
        state.foreground = foreground;
        state.background += 1;
        state.foreground_since = foreground.then(time::Instant::now);
        // Direct QUIC: no new punches in the background; its socket and paths stay
        // for the same grace as the other connections.
        self.quic.set_foreground(foreground);
        if !foreground {
            // Keep connections for a while so a quick return is instant. Stop them
            // after the grace, unless the app came back in the meantime.
            let trip = state.background;
            let book = Arc::downgrade(&self.book);
            let identity = self.identity.clone();
            let caller = self.caller.clone();
            let name = self.name.clone();
            let finder = self.finder.clone();
            let quic = self.quic.clone();
            runtime()?.spawn(async move {
                let grace = BACKGROUND_GRACE_MS.load(std::sync::atomic::Ordering::Relaxed);
                let grace = Duration::from_millis(grace);
                let away = |book: &Arc<Book>| {
                    let state = book.state.lock().unwrap();
                    !state.foreground && state.background == trip
                };
                after_grace(
                    grace,
                    || book.upgrade().is_some_and(|book| away(&book)),
                    || {
                        let Some(book) = book.upgrade() else { return };
                        let mut state = book.state.lock().unwrap();
                        // Checked again under the lock: the app may just have come back.
                        if state.foreground || state.background != trip {
                            return;
                        }
                        // Only links that are up: an offline computer has nothing to close.
                        note_background_close(
                            live_links(state.workers.iter().map(|(identity, worker)| {
                                (identity, worker.link.borrow().connection.is_some())
                            })),
                            grace,
                        );
                        quic.sleep();
                        let _ =
                            reconcile(&identity, &caller, &name, &finder, &quic, &book, &mut state);
                    },
                )
                .await;
            });
            return Ok(());
        }
        if let Err(error) = self.resume(&state) {
            // Not back after all, so the next foreground call tries again; direct
            // QUIC stays in the background too.
            state.foreground = false;
            self.quic.set_foreground(false);
            self.quic.sleep();
            return Err(error);
        }
        // Back on screen: a computer still reached through the relay looks for a
        // direct path again now.
        for worker in state.workers.values() {
            // A notice only: an ask still pending is kept.
            worker.kick.send_modify(|_| ());
        }
        if let Err(error) = self.reconcile(&mut state) {
            state.foreground = false;
            self.quic.set_foreground(false);
            self.quic.sleep();
            state.stop_all();
            self.book.publish(&state);
            return Err(error);
        }
        Ok(())
    }

    pub fn peers_changed(&self) -> Result<(), PairingError> {
        self.reconcile(&mut self.book.state.lock().unwrap())
    }

    /// Keep a session with an account computer: reached through the Plus
    /// account with no pairing, dialled again while its owner has not allowed
    /// this phone yet. Connecting again to one already kept starts it over.
    pub(crate) fn add_account_computer(
        &self,
        identity: String,
        computer: AccountComputer,
    ) -> Result<(), PairingError> {
        let mut state = self.book.state.lock().unwrap();
        let name = computer.name.clone();
        let before = state.accounts.insert(identity.clone(), computer);
        if let Err(e) = self.reconcile(&mut state) {
            // A connect that failed keeps nothing.
            match before {
                Some(before) => state.accounts.insert(identity, before),
                None => state.accounts.remove(&identity),
            };
            return Err(e);
        }
        // A new connect (after a decline, say) starts its worker over, under
        // the name it gives now.
        if let Some(worker) = state.workers.get_mut(&identity).filter(|w| w.account) {
            worker.record.name = name;
            // Asked again: it shows connecting until this try answers.
            let down = Link::down(ComputerStatusKind::Connecting);
            self.book.emit(&identity, &down);
            worker.link.send_replace(down);
            worker.refresh.send_replace(());
        }
        self.book.publish(&state);
        Ok(())
    }

    /// Stop the session with an account computer (the person cancelled).
    pub(crate) fn remove_account_computer(&self, identity: &str) -> Result<(), PairingError> {
        let mut state = self.book.state.lock().unwrap();
        state.accounts.remove(identity);
        self.reconcile(&mut state)
    }

    /// Stop every account computer's session: the Plus account changed.
    pub(crate) fn clear_account_computers(&self) -> Result<(), PairingError> {
        let mut state = self.book.state.lock().unwrap();
        if state.accounts.is_empty() {
            return Ok(());
        }
        state.accounts.clear();
        self.reconcile(&mut state)
    }

    /// Tries the computers that are not connected again now; connected ones are left alone.
    pub fn retry_offline(&self) {
        let state = self.book.state.lock().unwrap();
        if state.foreground {
            for worker in state.workers.values() {
                if worker.link.borrow().kind != ComputerStatusKind::Online {
                    worker.refresh.send_replace(());
                }
            }
        }
    }

    pub(crate) fn retry_peer(&self, identity: &str) {
        let state = self.book.state.lock().unwrap();
        if let Some(worker) = state.workers.get(identity).filter(|_| state.foreground) {
            let kind = worker.link.borrow().kind;
            if !matches!(
                kind,
                ComputerStatusKind::Online | ComputerStatusKind::UpdateNeeded
            ) {
                worker.refresh.send_replace(());
            }
        }
    }

    pub fn network_changed(&self) {
        // What the last browse found was on the old network.
        self.finder.forget();
        // A new UDP socket; punch attempts start over. A fault there must not keep the
        // phone from looking for its computers on the new network.
        let quic = std::panic::AssertUnwindSafe(|| self.quic.network_changed());
        if std::panic::catch_unwind(quic).is_err() {
            crate::perf::log("network change: direct QUIC failed");
        }
        // In the background too: nothing dials there, and on return each computer
        // starts over on the new network ([`until_foreground`]).
        for worker in self.book.state.lock().unwrap().workers.values() {
            worker.refresh.send_replace(());
        }
    }

    /// The app's browse for Mousse computers on the local network (NSD, Bonjour).
    /// Without one, only saved direct addresses are tried.
    pub fn set_local_network_browser(&self, browser: Option<Arc<dyn LocalNetworkBrowser>>) {
        self.finder.set_browser(browser);
    }

    /// Look for a direct path to `computer` now, with a fresh browse: the person asked.
    /// The other computers reached through the relay look too, as on a return to the
    /// app: only an ask offers direct QUIC again to a computer that refused it.
    pub fn look_for_direct(&self, computer: &str) {
        self.finder.forget();
        let state = self.book.state.lock().unwrap();
        for (identity, worker) in &state.workers {
            let asked = u64::from(identity == computer);
            worker.kick.send_modify(|asks| *asks += asked);
        }
    }

    /// Delete what this phone keeps for one computer: its pin and route record,
    /// relay credentials and manifest, and unsent messages. The phone's own key
    /// stays because every pairing shares it. Pairing again starts clean.
    pub fn forget(&self, computer: String) -> Result<(), PairingError> {
        let pin = mousse_net_io::store::identity_from_hex(&computer)
            .ok()
            .filter(|pin| mousse_net_io::store::hex(pin.as_bytes()) == computer)
            .ok_or(PairingError::WrongState)?;
        {
            let mut state = self.book.state.lock().unwrap();
            self.identity
                .peers()
                .update(|peers| peers.retain(|peer| peer.identity != computer))?;
            // Stops the session to that computer before its files go.
            self.reconcile(&mut state)?;
        }
        let gone = |result: std::io::Result<()>| match result {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                Err(PairingError::Storage)
            }
            _ => Ok(()),
        };
        // A later pairing with this computer gets a new enrollment either way.
        let _ = self.identity.enrollments().forget(&computer);
        // App caches and outboxes live in the WebView's storage; the app clears them.
        gone(self.identity.relay().forget(&pin))
    }

    /// How this phone reaches `computer`: each saved route once, the one that worked last first.
    pub fn reach(&self, computer: String) -> Vec<MobileReach> {
        let Ok(peers) = self.identity.peers().load() else {
            return Vec::new();
        };
        let Some(mut peer) = peers.into_iter().find(|peer| peer.identity == computer) else {
            return Vec::new();
        };
        let hosted = mousse_net_io::store::identity_from_hex(&computer)
            .map(|pin| self.identity.relay().manifest_hosts(&pin))
            .unwrap_or_default();
        if session_routes::configured(&self.identity, &mut peer).is_err() {
            return Vec::new();
        }
        reaches_of(&peer, &hosted)
    }

    pub(crate) fn edit_route(
        &self,
        identity: &str,
        route: String,
        edit: RouteEdit,
    ) -> Result<(), PairingError> {
        let mut state = self.book.state.lock().unwrap();
        let account = state
            .workers
            .get(identity)
            .filter(|worker| worker.account)
            .map(|worker| &worker.record);
        session_routes::edit_for(&self.identity, identity, route, edit, account)?;
        self.reconcile(&mut state)
    }

    pub(crate) fn add_route(
        &self,
        identity: &str,
        kind: AddRouteKind,
        address: &str,
    ) -> Result<(), String> {
        let mut state = self.book.state.lock().unwrap();
        let worker = state
            .workers
            .get(identity)
            .ok_or("This computer is no longer saved.")?;
        session_routes::add(
            &self.identity,
            &worker.record,
            worker.account_access.is_some(),
            kind,
            address,
        )?;
        self.reconcile(&mut state)
            .map_err(|error| error.to_string())
    }

    pub(crate) fn app_ready(&self, identity: &str, generation: &str) {
        let state = self.book.state.lock().unwrap();
        if let Some(worker) = state.workers.get(identity) {
            let link = worker.link.borrow();
            for app in link
                .connection
                .iter()
                .chain(&link.candidate)
                .chain(&link.companion)
            {
                if app.generation.to_string() == generation {
                    app.app_ready.send_replace(true);
                }
            }
        }
        self.book.publish(&state);
    }

    pub fn statuses(&self) -> SessionStatuses {
        self.book.statuses.borrow().statuses()
    }

    /// Which path each computer is reached by now, and how long connecting took.
    pub fn connections(&self) -> Vec<MobileConnectionInfo> {
        let state = self.book.state.lock().unwrap();
        state
            .workers
            .iter()
            .map(|(identity, worker)| worker.link.borrow().info(identity.clone()))
            .collect()
    }

    pub(crate) fn connection_details(
        &self,
        identity: String,
    ) -> Option<(MobileConnectionInfo, Option<EngineRelayKind>)> {
        let state = self.book.state.lock().unwrap();
        let link = state.workers.get(&identity)?.link.borrow();
        let relay_kind = link
            .connection
            .as_ref()
            .and_then(|app| app.bulk.as_ref())
            .filter(|_| link.path == Some(MobileConnectionPath::Relay))
            .and_then(|bulk| bulk.path.dial.kind());
        Some((link.info(identity), relay_kind))
    }

    pub async fn next_statuses(&self, after_revision: u64) -> SessionStatuses {
        let mut receiver = self.book.statuses.subscribe();
        receiver
            .wait_for(|status| status.revision > after_revision)
            .await
            .map(|status| status.statuses())
            .unwrap_or_default()
    }
}

impl Drop for MobileSessions {
    fn drop(&mut self) {
        self.book.state.lock().unwrap().stop_all();
    }
}

impl MobileSessions {
    fn reconcile(&self, state: &mut State) -> Result<(), PairingError> {
        reconcile(
            &self.identity,
            &self.caller,
            &self.name,
            &self.finder,
            &self.quic,
            &self.book,
            state,
        )
    }

    /// Measure the return from the background: a kept connection is checked with
    /// a ping and replaced if it does not answer.
    fn resume(&self, state: &State) -> Result<(), PairingError> {
        let timer = crate::perf::Timer::start("resume", "");
        let warm: Vec<_> = state
            .workers
            .values()
            .filter(|worker| !worker.refresh.is_closed())
            .filter_map(|worker| {
                let connection = worker.link.borrow().connection.clone()?;
                Some((connection, worker.refresh.clone(), worker.link.subscribe()))
            })
            .collect();
        let first = state
            .workers
            .values()
            .next()
            .map(|worker| worker.link.subscribe());
        // A connection lost in the background is opened again now, not on a timer.
        for worker in state.workers.values() {
            if !worker.refresh.is_closed() && worker.link.borrow().connection.is_none() {
                worker.refresh.send_replace(());
            }
        }
        runtime()?.spawn(async move {
            let online = |link: &Link| link.kind == ComputerStatusKind::Online;
            if warm.is_empty() {
                timer.note("reconnect");
                if let Some(mut link) = first {
                    let _ = time::timeout(Duration::from_secs(30), link.wait_for(online)).await;
                    timer.mark("online");
                }
                return;
            }
            timer.note("kept from background");
            // Every computer is checked at once, so one asleep does not hold up the rest.
            let timer = Arc::new(timer);
            for (connection, refresh, mut link) in warm {
                let timer = timer.clone();
                tokio::spawn(async move {
                    if connection.transport.ping(RESUME_PING).await {
                        timer.mark("warm");
                        return;
                    }
                    timer.mark("stale");
                    refresh.send_replace(());
                    let fresh = |link: &Link| {
                        online(link)
                            && !link
                                .connection
                                .as_ref()
                                .is_some_and(|now| Arc::ptr_eq(now, &connection))
                    };
                    let _ = time::timeout(Duration::from_secs(30), link.wait_for(fresh)).await;
                    timer.mark("online");
                });
            }
        });
        Ok(())
    }

    pub(crate) fn status_receiver(&self) -> watch::Receiver<PeerSnapshot> {
        self.book.statuses.subscribe()
    }

    pub(crate) fn events(&self) -> broadcast::Receiver<ConnEvent> {
        self.book.events.subscribe()
    }

    /// The live state of every computer now, for a pipe that just opened.
    pub(crate) fn snapshot(&self) -> Vec<ConnEvent> {
        let state = self.book.state.lock().unwrap();
        state
            .workers
            .iter()
            .map(|(identity, worker)| event_of(identity, &worker.link.borrow()))
            .collect()
    }

    /// The connection a new stream to `identity` goes on: waits while it connects,
    /// at most [`CONNECT_WAIT`].
    pub(crate) async fn open_stream(
        self: &Arc<Self>,
        identity: &str,
        generation: Option<&str>,
        class: PriorityClass,
        label: &str,
        counts: Counts,
    ) -> Result<(MuxStream, Option<Busy>), NetError> {
        let app = self
            .connection_for(identity, generation, label == "mousse.hello")
            .await
            .map_err(|kind| NetError::Refused(crate::pipe::failure_text(kind).into()))?;
        let busy =
            (counts != Counts::Not).then(|| AppConnection::busy(&app, counts == Counts::Transfer));
        let stream = if matches!(class, PriorityClass::Bulk) && app.bulk.is_some() {
            let companion = self.bulk_companion(identity, &app).await?;
            companion.transport.open_stream(class, label).await?
        } else {
            app.transport.open_stream(class, label).await?
        };
        Ok((stream, busy))
    }

    async fn bulk_companion(
        self: &Arc<Self>,
        identity: &str,
        main: &Arc<AppConnection>,
    ) -> Result<Arc<AppConnection>, NetError> {
        let bulk = main.bulk.as_ref().expect("a relay path");
        let mut cached = bulk.app.lock().await;
        if let Some(app) = cached.as_ref().filter(|app| !app.transport.is_closing()) {
            return Ok(app.clone());
        }
        let pin = *main.transport.peer();
        let connected = async {
            // The relay the main connection runs through.
            let (conn, _, _) = routes::connect(
                self.identity.relay().dialer(),
                std::slice::from_ref(&bulk.path.dial),
                &bulk.caller,
                pin,
                Class::Bulk,
                &GiveUp::after(ADMIT_WITHIN),
            )
            .await?;
            let minor = conn
                .minor()
                .ok_or(NetError::Refused("no bulk hello".into()))?;
            let app = Arc::new(AppConnection::new(conn, minor));
            let mut ready = app.app_ready.subscribe();
            let link = {
                let state = self.book.state.lock().unwrap();
                state
                    .workers
                    .get(identity)
                    .filter(|worker| {
                        worker
                            .link
                            .borrow()
                            .connection
                            .as_ref()
                            .is_some_and(|current| Arc::ptr_eq(current, main))
                    })
                    .map(|worker| worker.link.clone())
            }
            .ok_or(NetError::Refused("main path changed".into()))?;
            amend(&self.book, &link, |link| {
                link.companion = Some(app.clone());
                true
            });
            let offer = CompanionOffer {
                book: &self.book,
                link,
                id: app.generation,
            };
            time::timeout(CANDIDATE_HELLO_WITHIN, async {
                ready.wait_for(|ready| *ready).await.map(|_| ())
            })
            .await
            .map_err(|_| NetError::Timeout("bulk app hello"))?
            .map_err(|_| NetError::Refused("bulk app hello".into()))?;
            drop(offer);
            Ok::<_, NetError>(app)
        };
        let companion = tokio::select! {
            biased;
            reason = main.transport.closed() => return Err(main.transport.closed_error(reason)),
            companion = connected => companion?,
        };
        let parent = main.transport.clone();
        let conn = companion.transport.clone();
        tokio::spawn(async move {
            tokio::select! {
                _ = parent.closed() => conn.close(ErrorCode::NoError),
                _ = async {
                    while let Some(stream) = conn.accept_stream().await {
                        stream.writer.reset(ErrorCode::RefusedStream);
                    }
                } => {}
            }
        });
        *cached = Some(companion.clone());
        Ok(companion)
    }

    pub(crate) async fn connection_for(
        &self,
        identity: &str,
        generation: Option<&str>,
        allow_candidate: bool,
    ) -> Result<Arc<AppConnection>, CallFailureKind> {
        let mut link = {
            let state = self.book.state.lock().unwrap();
            let worker = state
                .workers
                .get(identity)
                .ok_or(CallFailureKind::Offline)?;
            worker.link.subscribe()
        };
        time::timeout(CONNECT_WAIT, async {
            loop {
                let snapshot = link.borrow_and_update().clone();
                if let Some(generation) = generation {
                    return snapshot
                        .connection
                        .into_iter()
                        .chain(snapshot.candidate.filter(|_| allow_candidate))
                        .chain(snapshot.companion.filter(|_| allow_candidate))
                        .find(|app| app.generation.to_string() == generation)
                        .ok_or(CallFailureKind::Connecting);
                }
                match snapshot.kind {
                    ComputerStatusKind::Online => {
                        return snapshot.connection.ok_or(CallFailureKind::Offline)
                    }
                    ComputerStatusKind::Offline => return Err(CallFailureKind::Offline),
                    ComputerStatusKind::AccessDenied => return Err(CallFailureKind::AccessDenied),
                    ComputerStatusKind::UpdateNeeded => return Err(CallFailureKind::UpdateNeeded),
                    // Not let in yet: nothing goes through until the owner allows this phone.
                    ComputerStatusKind::AwaitingApproval => return Err(CallFailureKind::Offline),
                    ComputerStatusKind::RouteNotAllowed => {
                        return Err(CallFailureKind::RouteNotAllowed)
                    }
                    ComputerStatusKind::Connecting => {}
                }
                link.changed().await.map_err(|_| CallFailureKind::Offline)?;
            }
        })
        .await
        .map_err(|_| CallFailureKind::Connecting)?
    }
}

struct CompanionOffer<'a> {
    book: &'a Book,
    link: watch::Sender<Link>,
    id: u64,
}

impl Drop for CompanionOffer<'_> {
    fn drop(&mut self) {
        amend(self.book, &self.link, |link| {
            if link
                .companion
                .as_ref()
                .is_some_and(|app| app.generation == self.id)
            {
                link.companion = None;
                return true;
            }
            false
        });
    }
}

fn reconcile(
    identity: &Arc<MobileIdentity>,
    caller: &Arc<Caller>,
    name: &str,
    finder: &Arc<LanFinder>,
    quic: &Arc<DirectQuic>,
    book: &Arc<Book>,
    state: &mut State,
) -> Result<(), PairingError> {
    let peers = match identity.peers().load() {
        Ok(peers) => peers
            .into_iter()
            .map(|mut record| {
                let routes = session_routes::configured(identity, &mut record)?;
                Ok((record, routes))
            })
            .collect::<Result<Vec<_>, PairingError>>()?,
        Err(e) => {
            // Account computers no longer wanted stop anyway: their removal
            // does not depend on the paired store.
            let accounts = &state.accounts;
            state.workers.retain(|id, worker| {
                let keep = !worker.account || accounts.contains_key(id);
                if !keep {
                    worker.stop();
                    let _ = book.events.send(ConnEvent {
                        identity: id.clone(),
                        kind: None,
                        path: None,
                        connection: None,
                    });
                }
                keep
            });
            book.publish(state);
            return Err(e.into());
        }
    };
    let paired_ids: std::collections::BTreeSet<String> = peers
        .iter()
        .map(|(peer, _)| peer.identity.clone())
        .collect();
    let rt = runtime()?;
    let accounts = state.accounts.clone();
    let account_routes = accounts
        .iter()
        .filter(|(id, _)| !paired_ids.contains(*id))
        .map(|(id, computer)| {
            let mut record = PeerRecord {
                name: computer.name.clone(),
                identity: id.clone(),
                role: "account".into(),
                routes: Vec::new(),
                last_route: None,
                addresses: Vec::new(),
                offered: Vec::new(),
                paired_at: 0,
            };
            let routes = session_routes::configured(identity, &mut record)?;
            Ok((record, routes, Some(computer.access.clone()), true))
        })
        .collect::<Result<Vec<_>, PairingError>>()?;
    state.workers.retain(|id, worker| {
        let paired = paired_ids.contains(id);
        let wanted = if worker.account {
            account_routes.iter().any(|(peer, routes, _, _)| {
                peer.identity == *id
                    && same_record(peer, &worker.record)
                    && routes == &worker.routes
            })
        } else {
            peers.iter().any(|(peer, routes)| {
                peer.identity == *id
                    && same_record(peer, &worker.record)
                    && routes == &worker.routes
            })
        };
        let access = accounts.get(id).map(|computer| &computer.access);
        let same_access = match (access, worker.account_access.as_ref()) {
            (None, None) => true,
            (Some(a), Some(b)) => Arc::ptr_eq(a, b),
            _ => false,
        };
        let terminal = worker.link.borrow().kind == ComputerStatusKind::UpdateNeeded;
        let keep =
            wanted && same_access && (terminal || state.foreground != worker.refresh.is_closed());
        if !keep {
            worker.stop();
            let _ = book.events.send(ConnEvent {
                identity: id.clone(),
                kind: (paired || accounts.contains_key(id)).then_some(ComputerStatusKind::Offline),
                path: None,
                connection: None,
            });
        }
        keep
    });
    let paired = peers.into_iter().map(|(record, routes)| {
        let access = accounts
            .get(&record.identity)
            .map(|computer| computer.access.clone());
        (record, routes, access, false)
    });
    for (record, routes, access, account) in paired.chain(account_routes) {
        if state.workers.contains_key(&record.identity) {
            continue;
        }
        let (refresh, signal) = watch::channel(());
        let (kick, kicks) = watch::channel(0u64);
        let initial = if state.foreground {
            ComputerStatusKind::Connecting
        } else {
            ComputerStatusKind::Offline
        };
        let (link, _) = watch::channel(Link::down(initial));
        if state.foreground {
            rt.spawn(run_peer(
                Peer {
                    caller: caller.clone(),
                    identity: identity.clone(),
                    finder: finder.clone(),
                    quic: quic.clone(),
                    name: name.to_owned(),
                    record: record.clone(),
                    blocked_routes: routes.blocked.clone(),
                    access: access.clone(),
                    paired: !account,
                    link: link.clone(),
                    book: book.clone(),
                },
                signal,
                kicks,
            ));
        }
        state.workers.insert(
            record.identity.clone(),
            Worker {
                record,
                routes,
                account,
                account_access: access,
                refresh,
                kick,
                link,
            },
        );
    }
    book.publish(state);
    Ok(())
}

/// Whether a saved record still describes the same computer. `last_route` is left
/// out: the session itself notes there the direct route that worked. A new pairing
/// (`paired_at`, `role`) is a new grant: a worker the computer refused before (it
/// removed this phone) starts over instead of staying refused.
pub(crate) fn same_record(a: &PeerRecord, b: &PeerRecord) -> bool {
    a.name == b.name
        && a.routes == b.routes
        && a.addresses == b.addresses
        && a.paired_at == b.paired_at
        && a.role == b.role
}

/// The direct route that worked last in this session, and the network it worked on.
#[derive(Clone)]
struct Learned {
    route: LocalRoute,
    /// [`LanFinder::network`] from before the search that found it.
    network: u64,
    /// The phone's own address towards it.
    source: Option<IpAddr>,
    /// When the first search since then began.
    tried: Option<time::Instant>,
}

/// How long a LAN address that worked is tried again once the link dropped: as long as
/// a browse's answer counts.
const LEARNED_KEEP: Duration = direct::BROWSE_KEEP;

impl Learned {
    /// `route` just worked, in a search begun on `network`. To be made at once: later,
    /// the phone may be on another network.
    fn new(route: &LocalRoute, network: u64) -> Self {
        Self {
            route: route.clone(),
            network,
            source: source_to(route),
            tried: None,
        }
    }

    /// Whether the phone is still on the network it worked on. The app is not told of
    /// every change (one Wi-Fi to another, or a change in the background), so the
    /// phone's own address has to be the same too. Two networks can give it the same
    /// one, so an address that does not answer counts for [`LEARNED_KEEP`] only.
    fn is_here(&self, network: u64) -> bool {
        self.tried.is_none_or(|at| at.elapsed() < LEARNED_KEEP)
            && self.network == network
            && self.source.is_some()
            && self.source == source_to(&self.route)
    }
}

/// The phone's own address towards `route`, an IP address. Connecting a UDP socket
/// only asks the system which way it would send: nothing goes out.
fn source_to(route: &LocalRoute) -> Option<IpAddr> {
    let (ip, any): (IpAddr, IpAddr) = match route {
        LocalRoute::Tcp { host, .. } => match host {
            RouteHost::Ipv4(ip) => ((*ip).into(), Ipv4Addr::UNSPECIFIED.into()),
            RouteHost::Ipv6(ip) => ((*ip).into(), Ipv6Addr::UNSPECIFIED.into()),
            RouteHost::Dns(_) => return None,
        },
        _ => return None,
    };
    let socket = std::net::UdpSocket::bind((any, 0)).ok()?;
    // The port plays no part: nothing is sent.
    socket.connect((ip, 9)).ok()?;
    Some(socket.local_addr().ok()?.ip())
}

/// The computer's saved direct candidates, in order: the direct route that worked
/// last in this session, the last route saved, the owner's addresses, the ticket's.
/// The first two count only while they are still saved. A LAN address needs no adding,
/// and a computer of the Mousse ID has none saved, so the one that worked also counts
/// while the phone is on the network it worked on, unless the person removed it.
fn candidates(
    record: &PeerRecord,
    learned: Option<&Learned>,
    network: u64,
    policy: &AddrPolicy,
    blocked: &BTreeSet<String>,
) -> Vec<LocalRoute> {
    let saved = record
        .addresses
        .iter()
        .chain(&record.routes)
        .filter_map(|hint| LocalRoute::from_route(Route::parse(hint).ok()?))
        .collect::<Vec<_>>();
    let last = record
        .last_route
        .as_deref()
        .and_then(|hint| LocalRoute::from_route(Route::parse(hint).ok()?));
    let learned = learned.filter(|learned| {
        saved.contains(&learned.route)
            || (policy.automatic(&learned.route)
                && learned.is_here(network)
                && !session_routes::blocked(&learned.route.uri(), blocked))
    });
    let mut routes = Vec::new();
    for route in learned
        .map(|learned| &learned.route)
        .into_iter()
        .chain(last.as_ref().filter(|route| saved.contains(route)))
        .chain(&saved)
    {
        if !routes.contains(route) {
            routes.push(route.clone());
        }
    }
    routes
}

fn update(book: &Book, sender: &watch::Sender<Link>, link: Link) {
    let state = book.state.lock().unwrap();
    if let Some((identity, _)) = state
        .workers
        .iter()
        .find(|(_, worker)| worker.link.same_channel(sender))
    {
        book.emit(identity, &link);
        sender.send_replace(link);
        book.publish(&state);
    }
}

/// Change the live link of a worker that still runs, without a status change.
fn amend(book: &Book, sender: &watch::Sender<Link>, change: impl FnOnce(&mut Link) -> bool) {
    let state = book.state.lock().unwrap();
    if let Some((identity, _)) = state
        .workers
        .iter()
        .find(|(_, worker)| worker.link.same_channel(sender))
    {
        if sender.send_if_modified(change) {
            book.emit(identity, &sender.borrow());
            book.publish(&state);
        }
    }
}

/// What one computer's worker needs.
struct Peer {
    caller: Arc<Caller>,
    identity: Arc<MobileIdentity>,
    finder: Arc<LanFinder>,
    quic: Arc<DirectQuic>,
    name: String,
    record: PeerRecord,
    blocked_routes: Arc<BTreeSet<String>>,
    access: Option<AccountAccess>,
    paired: bool,
    link: watch::Sender<Link>,
    book: Arc<Book>,
}

impl Peer {
    async fn dial_relay(
        &self,
        pin: PublicKey,
        access: &mut Option<Arc<ComputerAccess>>,
        give_up: &GiveUp,
    ) -> Result<Opened, NetError> {
        self.dial_relay_on(&self.caller, pin, access, give_up).await
    }

    /// [`Peer::dial_relay`] on `caller`: the session's own, or one apart from it
    /// for a relay leg that only sets up a punch. The paired routes and the
    /// account's routes race together through the shared relay dialer.
    async fn dial_relay_on(
        &self,
        caller: &Arc<Caller>,
        pin: PublicKey,
        access: &mut Option<Arc<ComputerAccess>>,
        give_up: &GiveUp,
    ) -> Result<Opened, NetError> {
        let relay = self.identity.relay();
        let hints = || {
            self.record
                .routes
                .iter()
                .chain(&self.record.addresses)
                .filter_map(|hint| mousse_net_core::relay_endpoint::RelayRoute::parse_hint(hint))
        };
        let paired = self.paired
            || self.record.addresses.iter().any(|hint| {
                mousse_net_core::relay_endpoint::RelayRoute::parse_hint(hint).is_some()
            });
        let mut dials = Vec::new();
        let mut failure = None;
        if paired {
            match relay.dial_routes(&pin, hints(), None, &self.blocked_routes) {
                Ok(found) => dials.extend(found),
                Err(error) => failure = Some(error),
            }
        }
        if let Some(read) = &self.access {
            if access
                .as_ref()
                .is_none_or(|access| access.usable().is_err())
            {
                // With paired routes to race, a slow Plus holds them up only so long.
                let within = if dials.is_empty() {
                    ACCOUNT_DIAL_WITHIN
                } else {
                    ACCOUNT_READ_WITHIN
                };
                match time::timeout(within, read(pin)).await {
                    Ok(Ok(read)) => *access = Some(Arc::new(read)),
                    Ok(Err(error)) => failure = Some(NetError::Refused(error.to_string())),
                    Err(_) => failure = Some(NetError::Timeout("account relay routes")),
                }
            }
            if !self.foreground() {
                return Err(NetError::Refused("phone went to the background".into()));
            }
            if let Some(access) = access.as_ref() {
                match relay.dial_routes(&pin, hints(), Some(access), &self.blocked_routes) {
                    Ok(found) => dials.extend(found),
                    Err(error) => failure = Some(error),
                }
            }
        }
        if dials.is_empty() {
            return Err(failure.unwrap_or(NetError::Relay(RelayError::Unreachable)));
        }
        let (connection, token, path) = routes::connect(
            relay.dialer(),
            &dials,
            caller,
            pin,
            Class::Interactive,
            give_up,
        )
        .await?;
        Ok((connection, None, token, Some(path)))
    }

    fn foreground(&self) -> bool {
        self.book.state.lock().unwrap().foreground
    }

    fn problem(&self, problem: MobileDirectProblem) {
        amend(&self.book, &self.link, |link| {
            if link.path != Some(MobileConnectionPath::Relay)
                || link.direct_problem == Some(problem)
            {
                return false;
            }
            link.direct_problem = Some(problem);
            true
        });
    }

    /// Remember the direct route that reached the computer, so the next start tries
    /// it first. The record is the engine's; only `last_route` changes.
    fn note(&self, pin: &PublicKey, route: &LocalRoute) {
        let (identity, pin, route) = (self.identity.clone(), *pin, route.uri());
        let book = self.book.clone();
        let link = self.link.clone();
        tokio::task::spawn_blocking(move || {
            let state = book.state.lock().unwrap();
            if state
                .workers
                .values()
                .any(|worker| worker.link.same_channel(&link))
            {
                let _ = identity.peers().note_route(&pin, route);
            }
        });
    }
}

/// The connection a worker holds now.
struct Live {
    app: Arc<AppConnection>,
    path: MobileConnectionPath,
    /// The way it is on.
    way: Way,
    may_punch: bool,
    since: time::Instant,
}

/// A cheaper path found while one is up, live and through the app hello, waiting
/// for probation.
type Found = (Connection, Hello, Via);

/// How a direct path that took over was reached.
enum Via {
    /// A TCP route the session searched.
    Route(Reached, Learned),
    /// A punched QUIC path. Its address is never noted as a route.
    Quic,
}

/// How a connection's time online ended.
enum Ended {
    /// The network changed or the worker stopped (`true`).
    Wake(bool),
    /// The connection closed.
    Closed(CloseReason),
}

/// Milliseconds on this process's monotonic clock, for the [`Selector`].
fn now_ms() -> u64 {
    static START: std::sync::OnceLock<time::Instant> = std::sync::OnceLock::new();
    let start = *START.get_or_init(time::Instant::now);
    u64::try_from(start.elapsed().as_millis()).unwrap_or(u64::MAX)
}

/// The ways this phone may reach `peer`, cheapest first
/// ([`mousse_net_core::route_select`], the same code the desktop runs). A Plus
/// computer gets LAN, direct QUIC and its managed relay; any other gets LAN, the
/// routes the person added, and direct QUIC with an added relay. The record holds
/// only routes that are used and not removed
/// ([`crate::session_routes::configured`]). Direct QUIC the person turned off
/// stays off on both.
fn ways_of(peer: &Peer) -> Vec<Way> {
    ways_for(
        peer.access.is_some(),
        &peer.record,
        &peer.blocked_routes,
        peer.caller.addr_policy(),
    )
}

/// [`ways_of`] for a computer on the account (`plus`) with `record` saved and
/// the `blocked` routes off or removed.
pub(crate) fn ways_for(
    plus: bool,
    record: &PeerRecord,
    blocked: &BTreeSet<String>,
    policy: &AddrPolicy,
) -> Vec<Way> {
    let link = if plus {
        RouteLink::Plus
    } else {
        RouteLink::Paired
    };
    let mut added = Vec::new();
    for hint in record.routes.iter().chain(&record.addresses) {
        if hint == route_select::QUIC_ROUTE {
            added.push(Way::Quic);
        } else if mousse_net_core::relay_endpoint::RelayRoute::parse_hint(hint).is_some() {
            added.push(Way::Relay);
        } else if let Ok(route) = LocalRoute::parse(hint) {
            if let Some(way) = mousse_net_io::route_way(policy, &route) {
                added.push(way);
            }
        }
    }
    let removed: &[Way] = if session_routes::blocked(route_select::QUIC_ROUTE, blocked) {
        &[Way::Quic]
    } else {
        &[]
    };
    route_select::allowed(link, &added, removed)
}

// What was tried on the old network, or a dial cancelled there, says nothing about
// the ways on the new one.
fn reset_after_handoff(link: &watch::Sender<Link>, selector: &mut Selector) -> MobilePathChange {
    link.send_if_modified(|link| !std::mem::take(&mut link.tried).is_empty());
    selector.network_changed();
    MobilePathChange::NetworkChanged
}

// A refresh may arrive after the retry timer wins but before the next dial.
fn pending_handoff(
    signal: &mut watch::Receiver<()>,
    link: &watch::Sender<Link>,
    selector: &mut Selector,
) -> Option<MobilePathChange> {
    signal
        .borrow_and_update()
        .has_changed()
        .then(|| reset_after_handoff(link, selector))
}

/// Back off `ways` after a try on them failed and publish their status. One that
/// already says why keeps it.
fn failed(peer: &Peer, selector: &mut Selector, ways: &[Way]) {
    failed_with(peer, selector, ways, None);
}

/// [`failed`] after `error`: a way the computer does not allow this phone says so, also
/// once its relay answers as if the computer were away, for a relay drops a phone the
/// computer does not allow there. Of several `ways` tried at once, `error` does not tell
/// which one was refused.
fn failed_with(peer: &Peer, selector: &mut Selector, ways: &[Way], error: Option<&NetError>) {
    let refused = error.is_some_and(route_refused);
    let unlisted = matches!(error, Some(NetError::Relay(RelayError::Unreachable)));
    let now = now_ms();
    for way in ways {
        selector.failed(*way, now);
    }
    amend(&peer.book, &peer.link, |link| {
        for way in ways {
            let outcome = match link.tried.get(way) {
                _ if refused && ways.len() == 1 => Outcome::NotAllowed,
                Some(Outcome::NotAllowed) if refused || unlisted => continue,
                Some(Outcome::Failed(_)) => continue,
                _ => Outcome::Failed(ROUTE_FAILED),
            };
            link.tried.insert(*way, outcome);
        }
        true
    });
}

/// A punch failed: back direct QUIC off and show `why` on its route.
fn quic_failed(peer: &Peer, selector: &mut Selector, why: &NoQuic) {
    selector.failed(Way::Quic, now_ms());
    amend(&peer.book, &peer.link, |link| {
        link.tried.insert(Way::Quic, Outcome::Failed(why.words()));
        true
    });
}

/// The ways of `ways` this phone dials itself: every one but the relay and QUIC.
fn direct_ways(ways: &[Way]) -> Vec<Way> {
    ways.iter()
        .copied()
        .filter(|way| way.dialled() && *way != Way::Relay)
        .collect()
}

async fn run_peer(peer: Peer, mut signal: watch::Receiver<()>, mut kick: watch::Receiver<u64>) {
    use ComputerStatusKind::*;
    let (book, link) = (&peer.book, &peer.link);
    let Ok(pin) = peer.record.pin() else {
        update(book, link, Link::down(Offline));
        return;
    };
    let mut selector = Selector::new(ways_of(&peer), Backoff::DEFAULT);
    let mut retry = Duration::from_secs(1);
    let mut access: Option<Arc<ComputerAccess>> = None;
    let mut trying_since = time::Instant::now();
    // The direct route that worked last in this session.
    let mut learned: Option<Learned> = None;
    let mut why = MobilePathChange::Connected;
    // A path just ended: try the rest at once.
    let mut at_once = false;
    loop {
        if signal.has_changed().is_err() {
            return;
        }
        if let Some(change) = pending_handoff(&mut signal, link, &mut selector) {
            retry = Duration::from_secs(1);
            trying_since = time::Instant::now();
            why = change;
        }
        // Nothing dials in the background; on return, a fresh attempt.
        if !peer.foreground() {
            match until_foreground(|| peer.foreground(), &mut kick, &mut signal).await {
                Err(()) => return,
                Ok(network_changed) => {
                    retry = Duration::from_secs(1);
                    trying_since = time::Instant::now();
                    if network_changed {
                        why = reset_after_handoff(link, &mut selector);
                    } else {
                        selector.retry_now();
                    }
                }
            }
        }
        let within = if peer.access.is_some() {
            ACCOUNT_DIAL_WITHIN
        } else {
            OPEN_WITHIN
        };
        if !matches!(
            link.borrow().kind,
            AwaitingApproval | AccessDenied | RouteNotAllowed
        ) {
            let mut connecting = Link::down(Connecting).until(within);
            connecting.tried = link.borrow().tried.clone();
            update(book, link, connecting);
        }
        let timer = crate::perf::Timer::start_in(
            "connect",
            &crate::perf::short(&peer.record.identity),
            &peer.record.identity,
        );
        let started = time::Instant::now();
        let opened = tokio::select! {
            biased;
            wake = signal.changed() => {
                if wake.is_err() { return; }
                retry = Duration::from_secs(1);
                trying_since = time::Instant::now();
                why = reset_after_handoff(link, &mut selector);
                continue;
            }
            result = async {
                let give_up = GiveUp::after(within);
                let opening = Box::pin(open(&peer, pin, &mut selector, &mut learned, &timer, &mut access, &give_up));
                within_open(&give_up, opening).await
            } => result,
        };
        let kind = match opened {
            Ok(opened) => {
                retry = Duration::from_secs(1);
                let connect_ms = started.elapsed().as_millis().min(u32::MAX as u128) as u32;
                timer.mark("online");
                drop(timer);
                if let Some(reached) = &opened.direct {
                    peer.note(&pin, &reached.route);
                }
                let relayed = opened.way == Way::Relay;
                let now = time::Instant::now();
                // Wire minor 5: the host names the grant's role in the handshake.
                let may_punch = opened.connection.can_punch().unwrap_or(false);
                let active_route = opened
                    .direct
                    .as_ref()
                    .map(|reached| session_routes::route_id(&reached.route.uri()))
                    .or_else(|| opened.relay.as_ref().map(|relay| relay.dial.row_id()));
                let mut app = AppConnection::new(opened.connection, opened.hello);
                if let Some(relay) = opened.relay {
                    // The companion has its own caller so it cannot replace
                    // the main session's direct-path candidate.
                    let mut caller = Caller::new(
                        peer.identity.signer(),
                        Arc::new(SystemClock::new()),
                        Limits::DEFAULT,
                    );
                    caller.use_addr_policy(peer.caller.addr_policy().clone());
                    app.bulk = Some(BulkRelay {
                        caller: Arc::new(caller),
                        path: relay,
                        app: tokio::sync::Mutex::new(None),
                    });
                }
                let path = if relayed {
                    MobileConnectionPath::Relay
                } else {
                    MobileConnectionPath::Direct
                };
                let mut live = Live {
                    app: Arc::new(app),
                    path,
                    way: opened.way,
                    may_punch,
                    since: now,
                };
                if relayed {
                    // Direct QUIC observes this phone's public address through it.
                    peer.quic.set_token(&live.app.transport, opened.token);
                }
                // Read before the update below, which writes the link.
                let mut tried = link.borrow().tried.clone();
                if let Some(route) = &active_route {
                    tried.insert(opened.way, Outcome::Worked(route.clone()));
                }
                update(
                    book,
                    link,
                    Link {
                        kind: Online,
                        connection: Some(live.app.clone()),
                        candidate: None,
                        companion: None,
                        path: Some(path),
                        connect_ms: Some(connect_ms),
                        direct_failed: opened.direct_failed,
                        direct_kind: opened
                            .direct
                            .as_ref()
                            .map(|reached| MobileDirectKind::of(reached.class)),
                        changed_at_ms: Some(unix_ms()),
                        change: Some(why),
                        deadline: None,
                        direct_problem: relayed.then_some(MobileDirectProblem::Looking),
                        active_route,
                        tried,
                    },
                );
                let ended = online(
                    &peer,
                    pin,
                    &mut live,
                    &mut selector,
                    &mut signal,
                    &mut kick,
                    &mut learned,
                )
                .await;
                trying_since = time::Instant::now();
                match ended {
                    Ended::Wake(stopped) => {
                        if live.way == Way::Quic {
                            record_quic_closed(
                                &peer.record.identity,
                                &live.app.transport,
                                live.since.elapsed(),
                                if peer.foreground() {
                                    "foreground"
                                } else {
                                    "background"
                                },
                                if stopped {
                                    "closed: session stopped"
                                } else {
                                    "closed: network changed"
                                },
                            );
                        }
                        if stopped {
                            return;
                        }
                        why = reset_after_handoff(link, &mut selector);
                        continue;
                    }
                    Ended::Closed(reason) => {
                        why = MobilePathChange::Connected;
                        if let Some(bulk) = &live.app.bulk {
                            bulk.path.leg.closed(&reason);
                        }
                        // Health: the way the path died on backs off, so the rest
                        // are tried in cost order.
                        let error = live.app.transport.closed_error(reason);
                        failed_with(&peer, &mut selector, &[live.way], Some(&error));
                        if live.way == Way::Quic {
                            let state = if peer.foreground() {
                                "foreground"
                            } else {
                                "background"
                            };
                            record_quic_end(
                                &peer.record.identity,
                                &quic_end_note(
                                    live.since.elapsed(),
                                    state,
                                    &error.to_string(),
                                    None,
                                    Some(&live.app.transport),
                                ),
                            );
                        }
                        if live.path == MobileConnectionPath::Direct {
                            why = MobilePathChange::DirectLost;
                            at_once = true;
                        }
                        // Another way may be open: that is tried before it is called refused.
                        match CallFailureKind::from_net(&error).status() {
                            RouteNotAllowed => Offline,
                            kind => kind,
                        }
                    }
                }
            }
            Err(error) => error.status(),
        };
        // An attempt that got no answer says nothing new about a computer that refused this phone.
        let kind = if kind == Offline && link.borrow().kind == AccessDenied {
            AccessDenied
        } else {
            kind
        };
        // In the background, a dropped connection waits for the app to come back
        // (Android cuts the network of apps it has put aside) instead of retrying.
        let foreground = peer.foreground();
        // Just back, or just dropped: keep trying quietly before saying offline.
        let quiet = foreground && kind == Offline && trying_since.elapsed() < OFFLINE_AFTER;
        if kind == UpdateNeeded {
            update(book, link, Link::down(UpdateNeeded));
            // This worker's pinned peer needs an upgrade. A new pairing or
            // engine restart can replace the worker.
            while signal.changed().await.is_ok() {}
            return;
        }
        let wait = match kind {
            AwaitingApproval => Some(AWAITING_RETRY),
            AccessDenied => Some(REFUSED_RETRY),
            Connecting => Some(QUIET_RETRY),
            Offline if quiet => Some(QUIET_RETRY),
            Offline | RouteNotAllowed => Some(retry),
            _ => None,
        };
        let mut down = Link::down(if quiet { Connecting } else { kind });
        down.tried = link.borrow().tried.clone();
        update(
            book,
            link,
            if let Some(wait) = wait.filter(|_| foreground) {
                down.until(wait)
            } else {
                down
            },
        );
        if std::mem::take(&mut at_once) && quiet {
            continue;
        }
        if matches!(kind, Offline | AccessDenied | RouteNotAllowed) {
            access = None;
        }
        tokio::select! {
            wake = signal.changed() => {
                if wake.is_err() { return; }
                retry = Duration::from_secs(1);
                trying_since = time::Instant::now();
                why = reset_after_handoff(link, &mut selector);
            }
            changed = kick.changed() => {
                if changed.is_err() { return; }
                selector.retry_now();
            }
            _ = time::sleep(wait.unwrap_or_default()), if foreground && wait.is_some() => {
                if matches!(kind, Offline | RouteNotAllowed) && !quiet {
                    retry = (retry * 2).min(RETRY_MAX);
                }
            }
        }
    }
}

const AWAITING_RETRY: Duration = Duration::from_secs(4);
const REFUSED_RETRY: Duration = Duration::from_secs(30);
const ACCOUNT_DIAL_WITHIN: Duration = Duration::from_secs(20);
/// How long the account's relay routes may take from Plus while paired relay
/// routes wait to race with them.
const ACCOUNT_READ_WITHIN: Duration = Duration::from_secs(5);

/// Keep `live` until it ends; meanwhile try the cheaper ways as they come due and
/// move to the first proven.
#[allow(clippy::too_many_arguments)]
async fn online(
    peer: &Peer,
    pin: PublicKey,
    live: &mut Live,
    selector: &mut Selector,
    signal: &mut watch::Receiver<()>,
    kick: &mut watch::Receiver<u64>,
    learned: &mut Option<Learned>,
) -> Ended {
    let relay = peer.identity.relay().clone();
    // A kick from before this connection: look at once.
    if kick.has_changed().unwrap_or(false) {
        selector.retry_now();
    }
    // The person's asks so far: kept here, as one can come while a candidate is proven.
    let mut asks = *kick.borrow_and_update();
    selector.proven(live.way);
    loop {
        let connection = live.app.transport.clone();
        let moved = tokio::select! {
            biased;
            wake = signal.changed() => {
                connection.close(ErrorCode::Cancelled);
                update(&peer.book, &peer.link, Link::down(ComputerStatusKind::Connecting));
                return Ended::Wake(wake.is_err());
            }
            reason = connection.closed() => return Ended::Closed(reason),
            _ = async {
                tokio::join!(relay.receive_manifests(&connection), async {
                    if peer.paired { relay.exchange_key(&connection).await; }
                });
                std::future::pending::<()>().await;
            } => unreachable!(),
            moved = climb(peer, pin, live, selector, kick, &mut asks, learned) => moved,
        };
        let (candidate, hello, via) = moved;
        let way = match &via {
            Via::Route(reached, _) => reached.class.way(),
            Via::Quic => Way::Quic,
        };
        let candidate_since = time::Instant::now();
        let app = Arc::new(AppConnection::new(candidate, hello));
        let candidate = &app.transport;
        let mut ready = app.app_ready.subscribe();
        amend(&peer.book, &peer.link, |link| {
            link.candidate = Some(app.clone());
            true
        });
        // The new path is proven before the old one closes.
        let proved = tokio::select! {
            biased;
            wake = signal.changed() => {
                candidate.close(ErrorCode::Cancelled);
                connection.close(ErrorCode::Cancelled);
                update(&peer.book, &peer.link, Link::down(ComputerStatusKind::Connecting));
                return Ended::Wake(wake.is_err());
            }
            reason = connection.closed() => {
                // The live path died while the candidate was being proven: the
                // candidate goes too, and leaves the link.
                drop_candidate(&peer.book, &peer.link, candidate);
                return Ended::Closed(reason);
            }
            _ = candidate.closed() => false,
            proved = async {
                let hello = time::timeout(CANDIDATE_HELLO_WITHIN, async { ready.wait_for(|ready| *ready).await.map(|_| ()) }).await;
                if !matches!(hello, Ok(Ok(_))) {
                    return false;
                }
                hand_over_wait(&live.app.busy, live.way, way).await;
                // The completed authenticated HELLO is the proof: no extra wait or ping.
                !candidate.is_closing()
            } => proved,
        };
        let committed = proved
            && !candidate.is_closing()
            && peer.foreground()
            && selector.takes_over(way)
            && peer.caller.reopened(candidate).is_ok();
        if !committed {
            // A failed candidate never touches the working path.
            candidate.close(ErrorCode::Cancelled);
            amend(&peer.book, &peer.link, |link| {
                link.candidate.take().is_some()
            });
            if way == Way::Quic {
                record_quic_closed(
                    &peer.record.identity,
                    candidate,
                    candidate_since.elapsed(),
                    if peer.foreground() {
                        "foreground"
                    } else {
                        "background"
                    },
                    "closed: candidate did not pass probation",
                );
            }
            failed(peer, selector, &[way]);
            continue;
        }
        selector.proven(way);
        connection.close(ErrorCode::PathReplaced);
        if live.way == Way::Quic {
            record_quic_closed(
                &peer.record.identity,
                &connection,
                live.since.elapsed(),
                "foreground",
                "closed: replaced by a cheaper path",
            );
        }
        live.app = app.clone();
        live.path = MobileConnectionPath::Direct;
        live.way = way;
        live.since = time::Instant::now();
        let direct_kind = match &via {
            Via::Route(reached, worked) => {
                *learned = Some(worked.clone());
                peer.note(&pin, &reached.route);
                MobileDirectKind::of(reached.class)
            }
            // A punched address is never kept as a route.
            Via::Quic => MobileDirectKind::Quic,
        };
        // New calls go to the cheaper path from now on.
        amend(&peer.book, &peer.link, |link| {
            link.connection = Some(app.clone());
            link.candidate = None;
            link.path = Some(MobileConnectionPath::Direct);
            link.direct_kind = Some(direct_kind);
            let route = match &via {
                Via::Route(reached, _) => session_routes::route_id(&reached.route.uri()),
                Via::Quic if peer.access.is_some() => AlternateRoute::automatic(Way::Quic).id,
                Via::Quic => session_routes::route_id(route_select::QUIC_ROUTE),
            };
            link.tried.insert(way, Outcome::Worked(route.clone()));
            link.active_route = Some(route);
            link.direct_failed = false;
            // The connect time shown was the old path's.
            link.connect_ms = None;
            link.changed_at_ms = Some(unix_ms());
            link.change = Some(MobilePathChange::FoundDirect);
            link.direct_problem = None;
            true
        });
    }
}

/// Close a candidate path and take it off the link (its live path died while it
/// was being proven).
fn drop_candidate(book: &Book, link: &watch::Sender<Link>, candidate: &Connection) {
    candidate.close(ErrorCode::Cancelled);
    amend(book, link, |link| link.candidate.take().is_some());
}

/// How long a candidate waits for in-flight calls on the old path to drain.
const CANDIDATE_HELLO_WITHIN: Duration = Duration::from_secs(5);
const HAND_OVER_MAX: Duration = Duration::from_secs(20);

/// Whether a move from a path on `live` to a proven one on `to` waits for the
/// bulk transfers on the live path to end or give way. It does, except off a
/// relay onto a direct path: the relay is the slow one, and a transfer cut there
/// carries on from what the computer last confirmed.
fn waits_for_transfers(live: Way, to: Way) -> bool {
    !(live == Way::Relay && to != Way::Relay)
}

/// Whether climbing waits for the live path's bulk transfers to end or give
/// way. Climbing tries only ways cheaper than the live one, so off a relay every
/// try is direct and may cut in; off any other way a try waits.
fn climb_waits_for_transfers(live: Way) -> bool {
    Way::ALL
        .iter()
        .filter(|to| to.cost() < live.cost())
        .any(|to| waits_for_transfers(live, *to))
}

/// Wait until a live path on `live` may hand over to a proven one on `to`: its
/// bulk transfers end first, with no limit, unless [`waits_for_transfers`] says
/// otherwise or they give way ([`Running::give_way`]: the path is slow for them
/// and they have a long way to go); then its other busy streams, for at most
/// [`HAND_OVER_MAX`]. Transfers that gave way would not end within that, so
/// only the calls are waited for. The live path dying ends the wait from
/// outside (`online`).
async fn hand_over_wait(busy: &watch::Sender<Running>, live: Way, to: Way) {
    let gave_way = waits_for_transfers(live, to) && transfers::settled(busy).await;
    let _ = time::timeout(
        HAND_OVER_MAX,
        busy.subscribe()
            .wait_for(|running| running.calls() == 0 && (gave_way || running.transfers() == 0)),
    )
    .await;
}

#[cfg(test)]
mod hand_over_tests {
    use super::*;

    const MB: u64 = 1_000_000;

    #[test]
    fn only_a_move_off_a_relay_onto_a_direct_path_cuts_in_by_its_way() {
        assert!(!waits_for_transfers(Way::Relay, Way::Quic));
        assert!(!waits_for_transfers(Way::Relay, Way::Lan));
        assert!(!waits_for_transfers(Way::Relay, Way::Tunnel));
        assert!(waits_for_transfers(Way::Relay, Way::Relay));
        assert!(waits_for_transfers(Way::Quic, Way::Lan));
        assert!(waits_for_transfers(Way::Tailscale, Way::Lan));
        assert!(waits_for_transfers(Way::Tunnel, Way::Quic));
        // Before climbing: off a relay it goes ahead, off a direct path it waits.
        assert!(!climb_waits_for_transfers(Way::Relay));
        assert!(climb_waits_for_transfers(Way::Quic));
        assert!(climb_waits_for_transfers(Way::Tunnel));
        assert!(climb_waits_for_transfers(Way::Tailscale));
    }

    fn running() -> watch::Sender<Running> {
        watch::channel(Running::default()).0
    }

    /// How long a hand-over waited.
    async fn waited(busy: &watch::Sender<Running>, live: Way, to: Way) -> Duration {
        let started = time::Instant::now();
        hand_over_wait(busy, live, to).await;
        started.elapsed()
    }

    /// An upload of `size` bytes the computer confirms at `rate` bytes a second,
    /// a quarter second at a time, until it is all held and the stream ends.
    fn upload(busy: &watch::Sender<Running>, size: u64, rate: u64) -> tokio::task::JoinHandle<()> {
        let upload = Busy::hold(busy, true);
        upload.sends(0, size);
        tokio::spawn(async move {
            let mut held = 0;
            while held < size {
                time::sleep(Duration::from_millis(250)).await;
                held = (held + rate / 4).min(size);
                upload.confirmed(held);
            }
        })
    }

    #[tokio::test(start_paused = true)]
    async fn a_move_between_direct_paths_waits_for_a_fast_upload_however_long() {
        let busy = running();
        // 300 MB at 2 MB/s: two and a half minutes, not cut at 20 s.
        let ends = upload(&busy, 300 * MB, 2 * MB);
        let wait = waited(&busy, Way::Quic, Way::Lan).await;
        assert_eq!(wait, Duration::from_secs(150));
        ends.await.unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn a_slow_direct_path_gives_way_once_measured() {
        // A congested tailnet at 300 KB/s with 44 MB to send: the same Wi-Fi
        // takes over once ten seconds show the speed, not after the upload.
        let busy = running();
        let ends = upload(&busy, 44 * MB, 300_000);
        let wait = waited(&busy, Way::Tailscale, Way::Lan).await;
        assert!(wait >= transfers::RATE_WINDOW, "{wait:?}");
        assert!(
            wait <= transfers::RATE_WINDOW + Duration::from_secs(1),
            "{wait:?}"
        );
        ends.abort();

        // A call still gets its usual wait.
        let busy = running();
        let ends = upload(&busy, 44 * MB, 300_000);
        let call = Busy::hold(&busy, false);
        let answered = tokio::spawn(async move {
            time::sleep(Duration::from_secs(15)).await;
            drop(call);
        });
        assert_eq!(
            waited(&busy, Way::Tailscale, Way::Lan).await,
            Duration::from_secs(15)
        );
        answered.await.unwrap();
        ends.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn a_slow_upload_nearly_done_finishes_first() {
        // 6 MB at 300 KB/s: 20 s in all, under the 30 s a move needs left.
        let busy = running();
        let ends = upload(&busy, 6 * MB, 300_000);
        assert_eq!(
            waited(&busy, Way::Quic, Way::Lan).await,
            Duration::from_secs(20)
        );
        ends.await.unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn a_move_off_a_relay_onto_a_direct_path_cuts_in_after_the_usual_wait() {
        let busy = running();
        let ends = upload(&busy, 300 * MB, 2 * MB);
        let wait = waited(&busy, Way::Relay, Way::Quic).await;
        assert_eq!(wait, HAND_OVER_MAX);
        ends.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn calls_still_get_at_most_the_usual_wait() {
        let busy = running();
        let _call = Busy::hold(&busy, false);
        assert_eq!(waited(&busy, Way::Quic, Way::Lan).await, HAND_OVER_MAX);
        let busy = running();
        assert_eq!(
            waited(&busy, Way::Quic, Way::Lan).await,
            Duration::ZERO,
            "nothing running: at once"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn an_upload_that_ends_leaves_only_the_calls_to_wait_for() {
        let busy = running();
        let upload = Busy::hold(&busy, true);
        let call = Busy::hold(&busy, false);
        let ends = tokio::spawn(async move {
            time::sleep(Duration::from_secs(45)).await;
            drop(upload);
            time::sleep(Duration::from_secs(3)).await;
            drop(call);
        });
        assert_eq!(
            waited(&busy, Way::Tailscale, Way::Lan).await,
            Duration::from_secs(48)
        );
        ends.await.unwrap();
        assert_eq!((busy.borrow().calls(), busy.borrow().transfers()), (0, 0));
    }
}
/// After another path change held the turn: look again this soon.
const BUSY_RETRY: Duration = Duration::from_secs(2);

/// The one loop while a path is up: wait for the cheaper ways to come due, try
/// them (the phone's own routes as one search, then direct QUIC through the
/// relayed session), and return the first that came up. A failure backs that way
/// off, and a computer that refuses direct QUIC is not asked again on this connection;
/// nothing runs in the background.
async fn climb(
    peer: &Peer,
    pin: PublicKey,
    live: &Live,
    selector: &mut Selector,
    kick: &mut watch::Receiver<u64>,
    asks: &mut u64,
    learned: &mut Option<Learned>,
) -> Found {
    loop {
        // Off a direct path, nothing cheaper is tried while a bulk transfer
        // runs, unless the path is slow for it: checked before every try, as
        // one may start between tries.
        if climb_waits_for_transfers(live.way) {
            transfers::settled(&live.app.busy).await;
        }
        let tries = match selector.step(now_ms()) {
            Step::Upgrade(tries) if peer.foreground() => tries,
            step => {
                let at = match step {
                    Step::Wait { at } => at,
                    _ => None,
                };
                let sleep = async {
                    match at.filter(|_| peer.foreground()) {
                        Some(at) => {
                            time::sleep(Duration::from_millis(at.saturating_sub(now_ms()))).await
                        }
                        None => std::future::pending().await,
                    }
                };
                tokio::select! {
                    () = sleep => {}
                    changed = kick.changed() => {
                        if changed.is_err() {
                            std::future::pending::<()>().await;
                        }
                        let now = *kick.borrow_and_update();
                        // The person asked: also on a way the computer refused before.
                        // A return to the app alone does not ask again.
                        if now != *asks {
                            *asks = now;
                            selector.set_allowed(ways_of(peer));
                        }
                        selector.retry_now();
                    }
                }
                continue;
            }
        };
        let direct = direct_ways(&tries);
        if !direct.is_empty() {
            let timer = crate::perf::Timer::start_in(
                "direct",
                &crate::perf::short(&peer.record.identity),
                &peer.record.identity,
            );
            match probe(peer, pin, learned, &direct, &timer).await {
                Ok((connection, hello, reached, worked)) => {
                    timer.mark("moving");
                    return (connection, hello, Via::Route(reached, worked));
                }
                Err(Miss::Busy) => {
                    timer.note("busy");
                    time::sleep(BUSY_RETRY).await;
                    continue;
                }
                Err(Miss::Problem(problem, error)) => {
                    timer.note(&format!("{problem:?}"));
                    peer.problem(problem);
                    failed_with(peer, selector, &direct, error.as_ref());
                }
            }
        }
        if tries.contains(&Way::Quic) {
            let timer = crate::perf::Timer::start_in(
                "quic",
                &crate::perf::short(&peer.record.identity),
                &peer.record.identity,
            );
            let tried = punch_once(peer, pin, live, selector).await;
            // The row says why there is no path: a try refused here takes 0 ms and
            // has no `quic report`. The same reason in a row is one row, with a count.
            let outcome = tried.as_ref().map_or_else(PunchMiss::code, |_| "moving");
            timer.note(outcome);
            timer.repeating(outcome);
            match tried {
                Ok(found) => return found,
                Err(PunchMiss::Later(why)) => {
                    crate::perf::log(&format!("quic later: {why}"));
                    time::sleep(BUSY_RETRY).await;
                }
                Err(PunchMiss::Busy(secs)) => {
                    // The computer still holds an earlier attempt: wait as it asks.
                    time::sleep(Duration::from_secs(secs.max(1))).await;
                }
                Err(PunchMiss::Failed(why)) => {
                    crate::perf::log(&format!("quic: {why}"));
                    quic_failed(peer, selector, &why);
                }
                Err(PunchMiss::Stop(why)) => {
                    crate::perf::log(&format!("quic: {why}"));
                    quic_failed(peer, selector, &why);
                    // The computer refused, and each offer carries this phone's
                    // addresses: none again until the next connection, or until the
                    // person asks.
                    let mut ways = selector.allowed().to_vec();
                    ways.retain(|way| *way != Way::Quic);
                    selector.set_allowed(ways);
                }
            }
        }
    }
}

/// Why one probe found nothing to move to.
enum Miss {
    /// A renewal or another candidate path is in progress: next time.
    Busy,
    /// What to show, and how the search ended.
    Problem(MobileDirectProblem, Option<NetError>),
}

/// One probe: search the computer's own routes of `ways`, pinned to its identity,
/// then the app hello on the path found.
async fn probe(
    peer: &Peer,
    pin: PublicKey,
    learned: &mut Option<Learned>,
    ways: &[Way],
    timer: &crate::perf::Timer,
) -> Result<(Connection, Hello, Reached, Learned), Miss> {
    let caller = &peer.caller;
    let Some(_turn) = caller.try_path_turn(&pin) else {
        return Err(Miss::Busy);
    };
    let network = peer.finder.network();
    let (search, seen) = direct_search(peer, learned, ways);
    let saved = !search.candidates.is_empty();
    let searched = time::timeout(direct::PROBE_WITHIN, caller.search(search, pin)).await;
    timer.mark("searched");
    let missed = |error| {
        let problem = direct::problem_of(seen.outcome(), saved || seen.found_lan());
        Miss::Problem(problem, error)
    };
    let (connection, reached) = match searched {
        Ok(Ok(found)) => found,
        Ok(Err(error)) => return Err(missed(Some(error))),
        Err(_) => return Err(missed(None)),
    };
    let worked = Learned::new(&reached.route, network);
    if !ways.contains(&reached.class.way()) {
        // A name that resolved to a dearer way than asked for.
        connection.close(ErrorCode::Cancelled);
        return Err(missed(None));
    }
    match hello::exchange(&connection, &peer.name).await {
        Ok(hello) => Ok((connection, hello, reached, worked)),
        Err(_) => {
            connection.close(ErrorCode::Cancelled);
            Err(Miss::Problem(MobileDirectProblem::NoAnswer, None))
        }
    }
}

/// The search of `peer`'s own routes of `ways`, with the browse when LAN is one.
fn direct_search(
    peer: &Peer,
    learned: &mut Option<Learned>,
    ways: &[Way],
) -> (mousse_net_io::Search, Arc<direct::Seen>) {
    if let Some(learned) = learned {
        learned.tried.get_or_insert_with(time::Instant::now);
    }
    let policy = peer.caller.addr_policy();
    let (mut search, seen) = direct::direct_search(
        candidates(
            &peer.record,
            learned.as_ref(),
            peer.finder.network(),
            policy,
            &peer.blocked_routes,
        ),
        policy,
        &peer.finder,
        peer.blocked_routes.clone(),
    );
    search
        .candidates
        .retain(|route| match mousse_net_io::route_way(policy, route) {
            Some(way) => ways.contains(&way),
            // A name: its way is known once it resolved.
            None => true,
        });
    if !ways.contains(&Way::Lan) {
        search.later = None;
    }
    (search, seen)
}

/// Where a punch is set up from: the live relayed session, or a relay leg opened
/// only for the punch, while a cheaper path (a tunnel) carries the computer or the
/// session came in with the pairing's invitation (`joined`): the relay does not tell
/// such a session this phone's public address.
#[derive(Debug, PartialEq, Eq)]
enum PunchFrom {
    Session,
    SetupLeg,
    NeedsRelay,
}

fn punch_from(live: Way, joined: bool, relay_allowed: bool) -> PunchFrom {
    match (live, relay_allowed) {
        (Way::Relay, _) if !joined => PunchFrom::Session,
        (_, true) => PunchFrom::SetupLeg,
        (_, false) => PunchFrom::NeedsRelay,
    }
}

/// A relay leg that only sets up a punch: closed when the attempt ends.
struct SetupLeg(Arc<Connection>);

impl Drop for SetupLeg {
    fn drop(&mut self) {
        self.0.close(ErrorCode::NoError);
    }
}

/// One punch, then the app hello on the QUIC path. A punch learns public
/// addresses through a relayed session: the live one, or a relay leg opened
/// for the punch alone on a caller apart from the session's, so it is never a
/// path and carries nothing else.
async fn punch_once(
    peer: &Peer,
    pin: PublicKey,
    live: &Live,
    selector: &Selector,
) -> Result<Found, PunchMiss> {
    if !live.may_punch {
        // A computer that names no role is from before direct QUIC.
        return Err(PunchMiss::Failed(match live.app.transport.can_punch() {
            None => NoQuic::ComputerTooOld,
            Some(_) => NoQuic::NotAllowed,
        }));
    }
    if !peer.quic.may_punch() {
        return Err(PunchMiss::Failed(NoQuic::Off));
    }
    let mut leg = None;
    let joined = live.app.bulk.as_ref().is_some_and(|bulk| bulk.path.joined);
    let relayed = match punch_from(live.way, joined, selector.allows(Way::Relay)) {
        PunchFrom::Session => live.app.transport.clone(),
        PunchFrom::NeedsRelay => return Err(PunchMiss::Failed(NoQuic::NeedsRelay)),
        PunchFrom::SetupLeg => {
            let mut side = Caller::new(
                peer.identity.signer(),
                Arc::new(SystemClock::new()),
                Limits::DEFAULT,
            );
            side.use_addr_policy(peer.caller.addr_policy().clone());
            let mut access = None;
            let (connection, _, token, _) = peer
                .dial_relay_on(
                    &Arc::new(side),
                    pin,
                    &mut access,
                    &GiveUp::after(ADMIT_WITHIN),
                )
                .await
                .map_err(|error| PunchMiss::Failed(NoQuic::NoRelay(error.to_string())))?;
            let connection = Arc::new(connection);
            peer.quic.set_token(&connection, token);
            leg = Some(SetupLeg(connection.clone()));
            connection
        }
    };
    let relayed = &*relayed;
    // Live: the computer's `HELLO` came back on the relayed session.
    if relayed.hello_minor().await.is_none() {
        return Err(PunchMiss::Failed(NoQuic::Error(
            "relayed session not live".into(),
        )));
    }
    // One path change at a time: TCP probes and renewals wait for this.
    let Some(_turn) = peer.caller.try_path_turn(&pin) else {
        return Err(PunchMiss::Later(NoQuic::PathTurn));
    };
    // LAN candidates unless a fresh browse found the phone off a local network.
    // Mobile data interfaces are never offered (`quic.rs` `view`).
    peer.quic.set_on_lan(!peer.finder.off_local_network());
    let (connection, _addr) =
        time::timeout(PUNCH_WITHIN, peer.quic.punch(&peer.caller, relayed, pin))
            .await
            .map_err(|_| PunchMiss::Failed(NoQuic::TimedOut))??;
    let hello = match hello::exchange(&connection, &peer.name).await {
        Ok(hello) => hello,
        Err(error) => {
            connection.close(ErrorCode::Cancelled);
            return Err(PunchMiss::Failed(NoQuic::Error(format!(
                "no app hello on QUIC: {error:?}"
            ))));
        }
    };
    drop(leg);
    Ok((connection, hello, Via::Quic))
}

/// A connection up to the app hello, how it was reached, and a relayed one's
/// observe token.
type Opened = (
    Connection,
    Option<Reached>,
    Option<ObserveToken>,
    Option<RelayPath>,
);

struct OpenedPath {
    connection: Connection,
    hello: Hello,
    way: Way,
    /// How a direct path was reached.
    direct: Option<Reached>,
    /// Through the relay: its leg's observe token, for direct QUIC.
    token: Option<ObserveToken>,
    relay: Option<RelayPath>,
    direct_failed: bool,
}

/// Dial `peer` on its ways in cost order: its own routes as one search (which
/// dials them cheapest class first), then the relay, which does not wait for a slow
/// search ([`RELAY_HEAD_START`]). Ways backing off are skipped while another is due. A
/// computer that answered and refused ends it. `give_up` moves on each time the computer
/// is reached, before it has let this phone in.
async fn dial(
    peer: &Peer,
    pin: PublicKey,
    selector: &mut Selector,
    learned: &mut Option<Learned>,
    timer: &crate::perf::Timer,
    access: &mut Option<Arc<ComputerAccess>>,
    give_up: &GiveUp,
) -> Result<(Opened, Way, bool), CallFailureKind> {
    selector.set_allowed(ways_of(peer));
    let order = match selector.step(now_ms()) {
        Step::Dial(order) => order,
        // Nothing due: a connect attempt tries every way.
        _ => selector
            .allowed()
            .iter()
            .copied()
            .filter(|way| way.dialled())
            .collect(),
    };
    let mut last = CallFailureKind::Offline;
    let direct = direct_ways(&order);
    let relay_too = order.contains(&Way::Relay);
    let mut direct_failed = false;
    let mut relayed = None;
    if !direct.is_empty() {
        let network = peer.finder.network();
        let (search, _) = direct_search(peer, learned, &direct);
        let search = Box::pin(peer.caller.search_step1(search, pin));
        let found = if relay_too {
            let access = &mut *access;
            let (found, opened) = with_head_start(
                search,
                || peer.finder.answered(),
                decides,
                move || Box::pin(peer.dial_relay(pin, access, give_up)),
            )
            .await;
            relayed = opened;
            found
        } else {
            Some(search.await)
        };
        // No answer yet: the relay was there first, and the search goes on beside it
        // (`climb`).
        if let Some(found) = found {
            let reached = match found {
                Ok(found) => let_in(peer, pin, learned, &direct, give_up, found).await,
                Err(error) => Err(error),
            };
            match reached {
                Ok((connection, route)) => {
                    *learned = Some(Learned::new(&route.route, network));
                    timer.note("direct");
                    let way = route.class.way();
                    return Ok(((connection, Some(route), None, None), way, false));
                }
                Err(error) => {
                    let kind = CallFailureKind::from_net(&error);
                    crate::perf::log(&format!("direct failed: {error:?}"));
                    if decides(&error) {
                        return Err(kind);
                    }
                    failed_with(peer, selector, &direct, Some(&error));
                    direct_failed = true;
                    last = kind;
                }
            }
        }
    }
    if relay_too {
        let relayed = match relayed {
            Some(relayed) => relayed,
            None => Box::pin(peer.dial_relay(pin, access, give_up)).await,
        };
        match relayed {
            Ok(opened) => {
                timer.note("relay");
                return Ok((opened, Way::Relay, direct_failed));
            }
            Err(error) => {
                crate::perf::log(&format!("relay failed: {error:?}"));
                failed_with(peer, selector, &[Way::Relay], Some(&error));
                if last != CallFailureKind::RouteNotAllowed {
                    last = CallFailureKind::from_net(&error);
                }
            }
        }
    }
    // A way that is backing off was refused before: the computer is there.
    let refused = |link: &Link| link.tried.values().any(|how| *how == Outcome::NotAllowed);
    if last.status() == ComputerStatusKind::Offline && refused(&peer.link.borrow()) {
        last = CallFailureKind::RouteNotAllowed;
    }
    Err(last)
}

/// A computer that answered and refused decides: no other way goes around it.
fn decides(error: &NetError) -> bool {
    routes::peer_refused(error)
        || matches!(
            CallFailureKind::from_net(error),
            CallFailureKind::AccessDenied | CallFailureKind::UpdateNeeded | CallFailureKind::Busy
        )
}

/// How long the search for the computer has before the relay is dialled beside it, and
/// as long again when a computer answered on the network by then. So at home the relay
/// stays unused; on a foreign Wi-Fi nothing answers, and the browse alone takes
/// [`direct::BROWSE_WAIT`].
const RELAY_HEAD_START: Duration = Duration::from_millis(500);

/// Run `search`, and once it is late also `relay`; `near` says that it is about to end.
/// Returns what each said: `None` for the search when the relay was open first, and for
/// the relay when it was not needed. A search that ends without an answer leaves the
/// relay its time, unless what it met `decides`.
async fn with_head_start<F, R, E, Relay>(
    search: impl Future<Output = Result<F, E>>,
    near: impl Fn() -> bool,
    decides: impl Fn(&E) -> bool,
    relay: impl FnOnce() -> Relay,
) -> (Option<Result<F, E>>, Option<Result<R, E>>)
where
    Relay: Future<Output = Result<R, E>>,
{
    let mut search = std::pin::pin!(search);
    let mut found = time::timeout(RELAY_HEAD_START, &mut search).await;
    if found.is_err() && near() {
        found = time::timeout(RELAY_HEAD_START, &mut search).await;
    }
    if let Ok(found) = found {
        return (Some(found), None);
    }
    let mut relay = std::pin::pin!(relay());
    tokio::select! {
        biased;
        found = &mut search => {
            let relayed = match &found {
                Err(error) if !decides(error) => Some(relay.await),
                _ => None,
            };
            (Some(found), relayed)
        }
        opened = &mut relay => match opened {
            Ok(opened) => (None, Some(Ok(opened))),
            Err(error) => (Some(search.await), Some(Err(error))),
        }
    }
}

/// The rest of a search that reached the computer on one of its own routes: it lets
/// this phone in. `give_up` moves on, for that takes a time of its own.
async fn let_in(
    peer: &Peer,
    pin: PublicKey,
    learned: &mut Option<Learned>,
    ways: &[Way],
    give_up: &GiveUp,
    found: mousse_net_io::caller::Found,
) -> Result<(Connection, Reached), NetError> {
    give_up.allow(ADMIT_WITHIN);
    match peer.caller.search_passed(found).await {
        // It refuses this way alone: the full search goes on with the others. That one
        // doesn't say when it reached the computer, so it gets the time for both.
        Err(error) if route_refused(&error) => {
            give_up.allow(OPEN_WITHIN + ADMIT_WITHIN);
            let (search, _) = direct_search(peer, learned, ways);
            peer.caller.search(search, pin).await
        }
        done => done,
    }
}

async fn open(
    peer: &Peer,
    pin: PublicKey,
    selector: &mut Selector,
    learned: &mut Option<Learned>,
    timer: &crate::perf::Timer,
    access: &mut Option<Arc<ComputerAccess>>,
    give_up: &GiveUp,
) -> Result<OpenedPath, CallFailureKind> {
    let ((connection, direct, token, relay), way, direct_failed) =
        dial(peer, pin, selector, learned, timer, access, give_up).await?;
    timer.mark("secure");
    let app_hello =
        hello::exchange(&connection, &peer.name)
            .await
            .map_err(|error| match error {
                PairingError::NeedsUpdate => CallFailureKind::UpdateNeeded,
                PairingError::NotAuthorized => CallFailureKind::AccessDenied,
                PairingError::Busy => CallFailureKind::Busy,
                _ => CallFailureKind::Offline,
            })?;
    let caller = &peer.caller;
    if caller.is_reopening(&connection) {
        caller
            .reopened(&connection)
            .map_err(|error| CallFailureKind::from_net(&error))?;
    }
    Ok(OpenedPath {
        connection,
        hello: app_hello,
        way,
        direct,
        token,
        relay,
        direct_failed,
    })
}

#[cfg(test)]
mod quic_end_tests {
    use super::*;
    #[test]
    fn a_long_close_reason_is_saved_whole_with_its_hold() {
        let identity = "04feedfacecafe01".to_string();
        let why = "connection closed: the peer stopped answering after its last keep-alive";
        let note = quic_end_note(
            Duration::from_secs(12),
            "foreground",
            why,
            Some(Duration::from_secs(60)),
            None,
        );
        assert!(note.len() > 48);
        record_quic_end(&identity, &note);
        let span = crate::perf::perf_spans()
            .into_iter()
            .rev()
            .find(|span| span.action == "quic end" && span.key == crate::perf::short(&identity))
            .expect("a quic end row");
        assert_eq!(span.note.as_deref(), Some(note.as_str()));
        assert!(note.contains("; no punch for 60 s | path=direct-quic"));
    }

    #[test]
    fn a_long_reason_is_cut_before_the_fields() {
        let why = "y".repeat(1_000);
        let end = QuicEnd {
            path: "direct-quic",
            lasted: Duration::from_secs(3),
            state: "foreground",
            why: &why,
            hold: Some(Duration::from_secs(60)),
            idle: Some(Duration::from_millis(9_000)),
            conn_id: Some("c0ffee12"),
        };
        let note = end.note();
        assert_eq!(note.len(), crate::perf::RECORD_NOTE);
        assert!(note.ends_with(
            "; no punch for 60 s | path=direct-quic lasted_ms=3000 idle_ms=9000 conn_id=c0ffee12"
        ));
        let identity = "04feedfacecafe02".to_string();
        record_quic_end(&identity, &note);
        let span = crate::perf::perf_spans()
            .into_iter()
            .rev()
            .find(|span| span.action == "quic end" && span.key == crate::perf::short(&identity))
            .expect("a quic end row");
        assert_eq!(span.note.as_deref(), Some(note.as_str()));
    }

    #[test]
    fn a_quic_end_note_carries_conn_id_and_idle_age_when_known() {
        let end = QuicEnd {
            path: "direct-quic",
            lasted: Duration::from_millis(12_345),
            state: "foreground",
            why: "idle timeout",
            hold: None,
            idle: Some(Duration::from_millis(9_000)),
            conn_id: Some("c0ffee12"),
        };
        assert_eq!(
            end.note(),
            "after 12 s, foreground: idle timeout | path=direct-quic lasted_ms=12345 idle_ms=9000 conn_id=c0ffee12"
        );
    }
}

#[cfg(test)]
mod grace_tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    fn grace() -> Duration {
        Duration::from_millis(BACKGROUND_GRACE_MS.load(Ordering::Relaxed))
    }

    #[tokio::test(start_paused = true)]
    async fn a_quick_switch_back_keeps_the_link() {
        assert_eq!(grace(), Duration::from_secs(20));
        let away = Arc::new(AtomicBool::new(true));
        let closes = Arc::new(AtomicUsize::new(0));
        let (a, c) = (away.clone(), closes.clone());
        let task = tokio::spawn(after_grace(
            grace(),
            move || a.load(Ordering::SeqCst),
            move || {
                c.fetch_add(1, Ordering::SeqCst);
            },
        ));
        time::sleep(Duration::from_secs(19)).await;
        away.store(false, Ordering::SeqCst);
        assert!(!task.await.unwrap());
        assert_eq!(closes.load(Ordering::SeqCst), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn twenty_seconds_away_closes_cleanly_with_its_reason() {
        let started = time::Instant::now();
        let identity = "04c0ffee11223344".to_string();
        let closed = after_grace(
            grace(),
            || true,
            || note_background_close([&identity], grace()),
        )
        .await;
        assert!(closed);
        assert_eq!(started.elapsed(), Duration::from_secs(20));
        let span = crate::perf::perf_spans()
            .into_iter()
            .rev()
            .find(|span| span.action == "background" && span.key == crate::perf::short(&identity))
            .expect("a background row");
        assert_eq!(
            span.note.as_deref(),
            Some("closed cleanly after 20 s in the background")
        );
    }

    #[test]
    fn only_live_links_are_noted_as_closed() {
        let (up, offline) = ("04aa".to_string(), "04bb".to_string());
        assert_eq!(live_links([(&up, true), (&offline, false)]), vec![&up]);
        assert!(live_links([(&offline, false)]).is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn an_upload_in_the_background_keeps_the_link_past_the_grace() {
        // A send with files holds the app in the foreground for the engine.
        let held_foreground = true;
        let closes = AtomicUsize::new(0);
        let closed = after_grace(
            grace(),
            || !held_foreground,
            || {
                closes.fetch_add(1, Ordering::SeqCst);
            },
        )
        .await;
        assert!(!closed);
        time::sleep(Duration::from_secs(600)).await;
        assert_eq!(closes.load(Ordering::SeqCst), 0);
    }

    #[cfg(feature = "quic")]
    #[test]
    fn direct_quic_keeps_alive_every_20_s_within_a_60_s_idle_timeout() {
        use mousse_net_io::quic::outer;
        assert_eq!(outer::QUIC_KEEP_ALIVE_MS, 20_000);
        assert_eq!(outer::QUIC_IDLE_TIMEOUT_MS, 60_000);
        let config = format!("{:?}", outer::transport());
        assert!(config.contains("20s"), "{config}");
        assert!(config.contains("60000"), "{config}");
    }
}

#[cfg(test)]
mod background_tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    #[tokio::test(start_paused = true)]
    async fn nothing_dials_in_the_background_and_return_starts_fresh() {
        let foreground = Arc::new(AtomicBool::new(false));
        let dials = Arc::new(AtomicUsize::new(0));
        let (kick_tx, mut kick) = watch::channel(0u64);
        let (signal_tx, mut signal) = watch::channel(());
        let (fg, count) = (foreground.clone(), dials.clone());
        let worker = tokio::spawn(async move {
            let gate = until_foreground(|| fg.load(Ordering::SeqCst), &mut kick, &mut signal).await;
            count.fetch_add(1, Ordering::SeqCst);
            let started = time::Instant::now();
            // The fresh attempt is bounded by the short timeout.
            let opened: Result<(), _> =
                within_open(&GiveUp::after(OPEN_WITHIN), std::future::pending()).await;
            (gate, opened, started.elapsed())
        });
        // Four minutes away, with a network change and a stray kick on the way.
        time::sleep(Duration::from_secs(60)).await;
        signal_tx.send_replace(());
        kick_tx.send_modify(|_| ());
        time::sleep(Duration::from_secs(180)).await;
        assert_eq!(dials.load(Ordering::SeqCst), 0);
        assert!(!worker.is_finished());
        // Back on screen.
        foreground.store(true, Ordering::SeqCst);
        kick_tx.send_modify(|_| ());
        let (gate, opened, took) = worker.await.unwrap();
        assert_eq!(gate, Ok(true));
        assert_eq!(dials.load(Ordering::SeqCst), 1);
        assert_eq!(opened, Err(CallFailureKind::Offline));
        assert_eq!(took, OPEN_WITHIN);
    }

    #[tokio::test(start_paused = true)]
    async fn an_open_that_cannot_reach_fails_within_the_short_timeout() {
        let started = time::Instant::now();
        let slow = async {
            time::sleep(Duration::from_secs(237)).await;
            Ok::<_, CallFailureKind>(())
        };
        assert_eq!(
            within_open(&GiveUp::after(OPEN_WITHIN), slow).await,
            Err(CallFailureKind::Offline)
        );
        assert_eq!(started.elapsed(), OPEN_WITHIN);
        // One that answers in time is kept.
        assert_eq!(
            within_open(&GiveUp::after(OPEN_WITHIN), async {
                Ok::<_, CallFailureKind>(7)
            })
            .await,
            Ok(7)
        );
    }

    /// A computer that removed this phone refuses it ten seconds after it was reached,
    /// however long reaching it took; one that never answers is given up.
    #[tokio::test(start_paused = true)]
    async fn a_computer_reached_late_still_has_the_time_to_refuse() {
        // What one attempt says of a computer reached after `late` that answers after `secs`.
        let attempt = |within: Duration, late: Duration, secs| async move {
            let (give_up, started) = (GiveUp::after(within), time::Instant::now());
            let said = within_open(&give_up, async {
                time::sleep(late).await;
                give_up.allow(ADMIT_WITHIN);
                time::sleep(Duration::from_secs(secs)).await;
                Err::<(), _>(CallFailureKind::AccessDenied)
            })
            .await;
            (said.unwrap_err(), started.elapsed())
        };
        // Paired only, and paired with a Mousse ID too, which has longer to be reached.
        for within in [OPEN_WITHIN, ACCOUNT_DIAL_WITHIN] {
            let late = within - Duration::from_secs(1);
            let refused = attempt(within, late, 10).await;
            assert_eq!(refused.0, CallFailureKind::AccessDenied);
            let silent = attempt(within, late, 237).await;
            assert_eq!(silent, (CallFailureKind::Offline, late + ADMIT_WITHIN));
        }
        // Reached at once: it keeps the time it had.
        let silent = attempt(ACCOUNT_DIAL_WITHIN, Duration::ZERO, 237).await;
        assert_eq!(silent, (CallFailureKind::Offline, ACCOUNT_DIAL_WITHIN));
    }

    #[tokio::test]
    async fn a_stopped_worker_leaves_the_background_wait() {
        let (kick_tx, mut kick) = watch::channel(0u64);
        let (_signal_tx, mut signal) = watch::channel(());
        drop(kick_tx);
        assert_eq!(
            until_foreground(|| false, &mut kick, &mut signal).await,
            Err(())
        );
    }
}

#[cfg(test)]
mod reach_tests {
    #[test]
    fn routes_read_as_network_tunnel_or_relay_and_show_only_the_host() {
        let cases = [
            (
                "tcp://192.168.1.20:47100",
                Some(("network", "192.168.1.20:47100")),
            ),
            (
                "wss://studio.example.net/mousse",
                Some(("tunnel", "studio.example.net")),
            ),
            (
                "relay://relay.example.net:443/a2V5/aGFuZGxl",
                Some(("relay", "relay.example.net:443")),
            ),
            ("mdns:studio", None),
            ("relay:///nothing", None),
        ];
        for (hint, expected) in cases {
            let got = super::reach_of(hint);
            assert_eq!(
                got.as_ref()
                    .map(|(kind, host)| (kind.as_str(), host.as_str())),
                expected,
                "{hint}"
            );
        }
    }
}

#[cfg(test)]
mod same_record_tests {
    use super::*;

    fn record(paired_at: u64) -> PeerRecord {
        serde_json::from_value(serde_json::json!({
            "name": "Desktop", "identity": "04ab", "role": "owner",
            "routes": ["tcp://10.0.0.2:1"], "last_route": null, "paired_at": paired_at
        }))
        .unwrap()
    }

    /// What `computer` is tried on, on network 1, when `route` worked on `network`.
    fn tried(
        computer: &PeerRecord,
        route: &LocalRoute,
        network: u64,
        removed: &[&LocalRoute],
    ) -> Vec<LocalRoute> {
        let learned = Learned::new(route, network);
        let removed = removed
            .iter()
            .map(|route| session_routes::route_id(&route.uri()))
            .collect();
        candidates(
            computer,
            Some(&learned),
            1,
            &AddrPolicy::release(),
            &removed,
        )
    }

    #[test]
    fn cached_direct_routes_do_not_authorize_dials() {
        let mut peer = record(1);
        peer.last_route = Some("wss://removed.example/mousse-net/1".into());
        let learned = LocalRoute::parse("wss://learned.example/mousse-net/1").unwrap();
        let allowed = LocalRoute::parse(&peer.routes[0]).unwrap();
        assert_eq!(tried(&peer, &learned, 1, &[]), [allowed]);
    }

    /// A computer of the Mousse ID has no saved address: the LAN address a search found
    /// for it, and that reached it, is tried again when the link drops, without waiting
    /// to be found once more. Not one the person removed, and not on another network.
    #[test]
    fn a_lan_address_that_worked_is_tried_again() {
        let mut computer = record(0);
        computer.routes.clear();
        let lan = LocalRoute::parse("tcp://192.168.1.20:47100").unwrap();
        assert_eq!(tried(&computer, &lan, 1, &[]), std::slice::from_ref(&lan));
        assert!(tried(&computer, &lan, 1, &[&lan]).is_empty());
        assert!(tried(&computer, &lan, 0, &[]).is_empty());
    }

    /// The app is not always told that the phone moved to other Wi-Fi or to mobile
    /// data. The phone's own address says so.
    #[test]
    fn a_move_the_app_was_not_told_of_drops_the_address() {
        let lan = LocalRoute::parse("tcp://127.0.0.1:47100").unwrap();
        let mut learned = Learned::new(&lan, 1);
        assert_eq!(learned.source, Some(Ipv4Addr::LOCALHOST.into()));
        assert!(learned.is_here(1));
        learned.source = Some(Ipv4Addr::new(10, 90, 0, 7).into());
        assert!(!learned.is_here(1), "on another network now");
        learned.source = None;
        assert!(!learned.is_here(1), "no way to tell");
    }

    /// An address the person saved is theirs on every network.
    #[test]
    fn a_saved_address_that_worked_stays_after_a_network_change() {
        let computer = record(0);
        let saved = LocalRoute::parse(&computer.routes[0]).unwrap();
        assert_eq!(
            tried(&computer, &saved, 0, &[]),
            std::slice::from_ref(&saved)
        );
    }

    #[test]
    fn a_new_pairing_of_the_same_computer_restarts_its_worker() {
        assert!(same_record(&record(1), &record(1)));
        assert!(!same_record(&record(1), &record(2)));
    }
}

#[cfg(test)]
mod head_start_tests {
    use super::*;

    const LONG: Duration = Duration::from_secs(3);

    /// Runs a search and a relay dial that end after `search` and `relay`, `Err(true)`
    /// being an answer that decides. Returns what [`with_head_start`] said, and when.
    async fn race(
        (search, found): (Duration, Result<(), bool>),
        (relay, opened): (Duration, Result<(), bool>),
    ) -> (Option<Result<(), bool>>, Option<Result<(), bool>>, Duration) {
        let started = time::Instant::now();
        let ends = async |after, said| {
            time::sleep(after).await;
            said
        };
        let (found, opened) = with_head_start(
            ends(search, found),
            || false,
            |decides| *decides,
            || ends(relay, opened),
        )
        .await;
        (found, opened, started.elapsed())
    }

    #[tokio::test(start_paused = true)]
    async fn the_first_way_to_reach_the_computer_wins() {
        let ms = Duration::from_millis;
        // Found within the head start, or before the relay is there.
        for after in [ms(400), ms(600)] {
            let said = race((after, Ok(())), (ms(300), Ok(()))).await;
            assert_eq!(said, (Some(Ok(())), None, after));
        }
        let said = race((LONG, Ok(())), (ms(300), Ok(()))).await;
        assert_eq!(said, (None, Some(Ok(())), ms(800)));
    }

    #[tokio::test(start_paused = true)]
    async fn one_way_that_fails_leaves_the_other_its_time() {
        let ms = Duration::from_millis;
        let said = race((LONG, Ok(())), (ms(300), Err(false))).await;
        assert_eq!(said, (Some(Ok(())), Some(Err(false)), LONG));
        let said = race((ms(600), Err(false)), (LONG, Ok(()))).await;
        assert_eq!(said, (Some(Err(false)), Some(Ok(())), LONG + ms(500)));
        // The computer answered and refused: the relay does not go around it.
        let said = race((ms(600), Err(true)), (LONG, Ok(()))).await;
        assert_eq!(said, (Some(Err(true)), None, ms(600)));
    }
}

#[cfg(all(test, feature = "quic"))]
mod learned_tests {
    use super::*;
    use crate::{
        identity::tests::Sandbox,
        quic::loopback_tests::{computer_with, echo, Computer},
    };
    use mousse_net_core::{grants::Role, identity::SoftwareKey, route_select::WaySet};
    use mousse_net_io::rng::os_rng;
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
    use tokio::net::TcpListener;

    /// A phone's worker for `computer`, which has no saved address, as the Mousse ID
    /// gives it.
    fn worker(computer: &Computer) -> (Peer, Sandbox) {
        let (sandbox, key) = (Sandbox::new(), SoftwareKey::generate(&mut os_rng()));
        let sessions = MobileSessions::new(
            sandbox.open(key.public_key(), key),
            "phone".into(),
            Arc::new(DirectQuic::default()),
        )
        .unwrap();
        let peer = Peer {
            caller: computer.caller.clone(),
            identity: sessions.identity.clone(),
            finder: sessions.finder.clone(),
            quic: sessions.quic.clone(),
            name: "phone".into(),
            record: PeerRecord {
                name: "studio".into(),
                identity: mousse_net_io::store::hex(computer.pin().as_bytes()),
                role: "account".into(),
                routes: Vec::new(),
                last_route: None,
                addresses: Vec::new(),
                offered: Vec::new(),
                paired_at: 0,
            },
            blocked_routes: Arc::default(),
            access: None,
            paired: false,
            link: watch::channel(Link::down(ComputerStatusKind::Connecting)).0,
            book: sessions.book.clone(),
        };
        (peer, sandbox)
    }

    /// Another device that has the computer's old address on another network: counts
    /// who knocks and says nothing the phone trusts.
    async fn stranger() -> (LocalRoute, Arc<AtomicUsize>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let route = LocalRoute::tcp(listener.local_addr().unwrap());
        let knocks = Arc::new(AtomicUsize::new(0));
        let count = knocks.clone();
        tokio::spawn(async move {
            while listener.accept().await.is_ok() {
                count.fetch_add(1, SeqCst);
            }
        });
        (route, knocks)
    }

    /// The direct part of [`dial`], with no relay beside it.
    async fn search_direct(
        peer: &Peer,
        pin: PublicKey,
        learned: &mut Option<Learned>,
        ways: &[Way],
        give_up: &GiveUp,
    ) -> Result<(Connection, Reached), NetError> {
        let (search, _) = direct_search(peer, learned, ways);
        let found = peer.caller.search_step1(search, pin).await?;
        let_in(peer, pin, learned, ways, give_up, found).await
    }

    /// Says after a while that `computer` is on this network.
    struct AnswersAfter(Duration, std::net::SocketAddr);

    impl direct::LocalNetworkBrowser for AnswersAfter {
        fn browse(&self, _wait_ms: u32, results: Arc<direct::LocalNetworkBrowse>) {
            let (after, at) = (self.0, self.1);
            tokio::spawn(async move {
                time::sleep(after).await;
                results.found(vec![at.to_string()]);
            });
        }
    }

    /// Dials `computer`, which answers on the network after `after` and has a relay too.
    /// Returns the way that connected and how often the relay was called.
    async fn dialled(computer: &Computer, after: Duration) -> (Option<Way>, usize) {
        use mousse_net_core::{
            pairing::{InvitationId, InvitationKind, Ticket, TicketSecret, TICKET_VERSION},
            relay::RelayId,
            relay_endpoint::{RelayEndpoint, RelayRoute},
            UnixTime,
        };
        let (mut peer, _sandbox) = worker(computer);
        let pin = computer.pin();
        let (relay, calls) = stranger().await;
        let relay = relay.uri();
        let relay = RelayRoute {
            relay: RelayId([1; 32]),
            endpoint: RelayEndpoint::parse(relay.strip_prefix("tcp://").unwrap()).unwrap(),
            handle: [2; 32],
        };
        peer.paired = true;
        peer.record.routes = vec![relay.to_hint()];
        let ticket = Ticket {
            version: TICKET_VERSION,
            kind: InvitationKind::SendLink,
            host_identity: pin,
            invitation: InvitationId([7; 16]),
            secret: TicketSecret::from_bytes([9; 16]),
            expires_at: UnixTime(u64::MAX / 2),
            routes: Vec::new(),
        };
        peer.identity.relay().remember_tag(pin, &ticket).unwrap();
        peer.finder
            .set_browser(Some(Arc::new(AnswersAfter(after, computer.lan))));
        let mut selector = Selector::new(ways_of(&peer), Backoff::DEFAULT);
        assert!(selector.allows(Way::Lan) && selector.allows(Way::Relay));
        let timer = crate::perf::Timer::start_in("connect", "test", "test");
        let (mut learned, mut access) = (None, None);
        let give_up = GiveUp::after(OPEN_WITHIN);
        let dialling = dial(
            &peer,
            pin,
            &mut selector,
            &mut learned,
            &timer,
            &mut access,
            &give_up,
        );
        let way = match time::timeout(Duration::from_millis(1_500), dialling).await {
            Ok(Ok((_, way, _))) => Some(way),
            _ => None,
        };
        (way, calls.load(SeqCst))
    }

    /// At home the computer answers on the network at once: the relay is never called.
    /// On another network nothing answers, and the relay does not wait for the search.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_relay_is_called_only_when_the_search_is_late() {
        let ways = WaySet::of(&[Way::Lan, Way::Relay]);
        let computer = computer_with(Role::new("work").unwrap(), ways).await;
        for after in [0, 100, 400] {
            let home = dialled(&computer, Duration::from_millis(after)).await;
            assert_eq!(home, (Some(Way::Lan), 0), "answered after {after} ms");
        }
        let (way, calls) = dialled(&computer, Duration::from_secs(60)).await;
        assert_eq!(way, None);
        assert!(calls > 0, "still waiting for the search");
        computer.host.close_all(ErrorCode::NoError);
    }

    async fn search(peer: &Peer, pin: PublicKey, learned: Learned) -> Result<Connection, NetError> {
        let give_up = GiveUp::after(OPEN_WITHIN);
        search_direct(peer, pin, &mut Some(learned), &[Way::Lan], &give_up)
            .await
            .map(|(connection, reached)| {
                assert_eq!(reached.class.way(), Way::Lan);
                connection
            })
    }

    /// After a drop the phone goes back to the address that worked, with no search of
    /// the network. After a move, told or not, it does not knock there at all, and is
    /// free to use the relay, which stays up.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_dropped_lan_link_comes_back_only_on_the_same_network() {
        let role = Role::new("work").unwrap();
        let computer = computer_with(role, WaySet::of(&[Way::Lan, Way::Relay])).await;
        let (peer, _sandbox) = worker(&computer);
        let pin = computer.pin();
        let network = peer.finder.network();

        let home = Learned::new(&LocalRoute::tcp(computer.lan), network);
        let back = search(&peer, pin, home).await.expect("back on the LAN");
        assert!(!back.is_closing());
        back.close(ErrorCode::Cancelled);

        let (route, knocks) = stranger().await;
        let mut away = Learned::new(&route, network);
        away.source = Some(Ipv4Addr::new(10, 90, 0, 7).into());
        let missed = search(&peer, pin, away).await.expect_err("nothing");
        assert!(!routes::peer_refused(&missed), "the relay is tried next");
        assert_eq!(knocks.load(SeqCst), 0, "a move the app was not told of");

        let before = Learned::new(&route, network);
        peer.finder.forget();
        search(&peer, pin, before).await.expect_err("nothing");
        assert_eq!(knocks.load(SeqCst), 0, "a move the app was told of");

        echo(&computer.relayed).await;
        computer.host.close_all(ErrorCode::NoError);
    }

    /// Two networks can give the phone the same address, so nothing shows the move: an
    /// address that does not answer is given up after a while.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_address_that_does_not_answer_is_given_up() {
        let computer = computer_with(Role::new("work").unwrap(), WaySet::of(&[Way::Relay])).await;
        let (peer, _sandbox) = worker(&computer);
        let (route, knocks) = stranger().await;
        let mut learned = Some(Learned::new(&route, peer.finder.network()));
        for _ in 0..2 {
            let give_up = GiveUp::after(OPEN_WITHIN);
            let missed = search_direct(&peer, computer.pin(), &mut learned, &[Way::Lan], &give_up);
            assert!(missed.await.is_err());
        }
        let tried = knocks.load(SeqCst);
        assert!(tried >= 2, "tried again for a while");
        let first = learned.as_ref().unwrap().tried.unwrap();
        learned.as_mut().unwrap().tried = first.checked_sub(LEARNED_KEEP);
        let give_up = GiveUp::after(OPEN_WITHIN);
        let missed = search_direct(&peer, computer.pin(), &mut learned, &[Way::Lan], &give_up);
        assert!(missed.await.is_err());
        assert_eq!(knocks.load(SeqCst), tried);
        computer.host.close_all(ErrorCode::NoError);
    }

    /// The phone moves while the new path is still being proven: the address goes with
    /// the network it was found on, not with the one the phone is on by then.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_network_of_an_address_is_the_one_it_was_found_on() {
        let ways = WaySet::of(&[Way::Lan, Way::Relay]);
        let computer = computer_with(Role::new("work").unwrap(), ways).await;
        let (peer, _sandbox) = worker(&computer);
        let network = peer.finder.network();
        let mut learned = Some(Learned::new(&LocalRoute::tcp(computer.lan), network));
        let timer = crate::perf::Timer::start_in("direct", "test", "test");
        let found = probe(&peer, computer.pin(), &mut learned, &[Way::Lan], &timer).await;
        let Ok((_connection, _, _, worked)) = found else {
            panic!("on the LAN");
        };
        assert!(worked.is_here(network) && worked.tried.is_none());
        peer.finder.forget();
        assert!(!worked.is_here(peer.finder.network()));
        computer.host.close_all(ErrorCode::NoError);
    }

    /// Another computer at the address, even on what looks like the same network, never
    /// passes for the one the phone knows.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn another_computer_at_the_address_is_not_let_in() {
        let ways = WaySet::of(&[Way::Lan, Way::Relay]);
        let role = Role::new("work").unwrap();
        let (known, other) = (
            computer_with(role.clone(), ways).await,
            computer_with(role, ways).await,
        );
        let (peer, _sandbox) = worker(&known);
        let there = Learned::new(&LocalRoute::tcp(other.lan), peer.finder.network());
        let missed = search(&peer, known.pin(), there).await.err();
        assert!(!routes::peer_refused(&missed.expect("not the computer")));
        echo(&known.relayed).await;
        known.host.close_all(ErrorCode::NoError);
        other.host.close_all(ErrorCode::NoError);
    }
}

#[cfg(test)]
mod own_reach_tests {
    use super::*;

    fn reach(kind: &str, host: &str, last: bool, own: bool) -> MobileReach {
        MobileReach {
            kind: kind.into(),
            host: host.into(),
            last,
            own,
        }
    }

    #[test]
    fn only_a_relay_from_the_pairing_ticket_is_the_owners() {
        let peer: PeerRecord = serde_json::from_value(serde_json::json!({
            "name": "Desktop", "identity": "04ab", "role": "owner",
            "routes": ["relay://198.51.100.7:8443/AA/BB", "tcp://192.168.1.20:47100"],
            "last_route": "relay://198.51.100.7:8443/AA/BB",
            "addresses": ["relay://203.0.113.5:443/CC/DD", "wss://studio.example.net:443/mousse-net/1"],
            "paired_at": 1
        }))
        .unwrap();
        assert_eq!(
            reaches_of(&peer, &[]),
            [
                reach("relay", "198.51.100.7:8443", true, true),
                reach("relay", "203.0.113.5:443", false, false),
                reach("tunnel", "studio.example.net:443", false, false),
                reach("network", "192.168.1.20:47100", false, false),
            ]
        );
    }

    #[test]
    fn a_ticket_relay_on_a_hosted_relays_host_is_not_the_owners() {
        let peer: PeerRecord = serde_json::from_value(serde_json::json!({
            "name": "Desktop", "identity": "04ab", "role": "owner",
            "routes": ["relay://203.0.113.5:8443/AA/BB", "relay://198.51.100.7:8443/CC/DD"],
            "last_route": null, "paired_at": 1
        }))
        .unwrap();
        // The manifest's hosted relay listens on 203.0.113.5 (another port): showing the ticket relay would show its IP.
        let own: Vec<bool> = reaches_of(&peer, &["203.0.113.5".into()])
            .iter()
            .map(|reach| reach.own)
            .collect();
        assert_eq!(own, [false, true]);
    }
}

#[cfg(test)]
mod route_select_tests {
    use super::*;

    fn ways(plus: bool, hints: &[&str]) -> Vec<Way> {
        let record: PeerRecord = serde_json::from_value(serde_json::json!({
            "name": "Studio", "identity": "04ab", "role": "work",
            "routes": hints, "last_route": null, "paired_at": 1
        }))
        .unwrap();
        ways_for(plus, &record, &BTreeSet::new(), &AddrPolicy::release())
    }

    /// Each setup's ways on the phone: a paired computer gets LAN and what the
    /// person added, never a relay it did not add; a Plus computer gets LAN, QUIC
    /// and its managed relay.
    #[test]
    fn the_four_setups_get_their_ways() {
        assert_eq!(ways(false, &["tcp://192.168.1.20:47100"]), [Way::Lan]);
        assert_eq!(
            ways(false, &["tcp://100.101.102.103:47100"]),
            [Way::Lan, Way::Tailscale]
        );
        assert_eq!(
            ways(false, &["wss://studio.example.test:443/phone/mousse-net/1"]),
            [Way::Lan, Way::Tunnel]
        );
        assert_eq!(ways(true, &[]), [Way::Lan, Way::Quic, Way::Relay]);
        // QUIC added to a paired computer: it still needs a relay to punch.
        assert_eq!(
            ways(false, &[route_select::QUIC_ROUTE]),
            [Way::Lan, Way::Quic]
        );
    }

    #[test]
    fn handoff_clears_route_backoff_once() {
        let mut selector = Selector::new(ways(true, &[]), Backoff::DEFAULT);
        selector.failed(Way::Lan, 0);
        let (refresh, mut signal) = watch::channel(());
        refresh.send_replace(());
        let link = watch::channel(Link::down(ComputerStatusKind::Connecting)).0;
        let failed = Outcome::Failed(ROUTE_FAILED);
        link.send_modify(|link| drop(link.tried.insert(Way::Lan, failed)));
        assert!(pending_handoff(&mut signal, &link, &mut selector).is_some());
        assert!(link.borrow().tried.is_empty());
        assert!(pending_handoff(&mut signal, &link, &mut selector).is_none());
        assert_eq!(selector.step(1), Step::Dial(vec![Way::Lan, Way::Relay]));
    }

    /// Plus relay only: the session comes up on the relay, then moves to QUIC
    /// once it is proven, and to the LAN once that turns healthy.
    #[test]
    fn plus_relay_upgrades_to_quic_then_lan() {
        let mut s = Selector::new(ways(true, &[]), Backoff::DEFAULT);
        assert_eq!(s.step(0), Step::Dial(vec![Way::Lan, Way::Relay]));
        s.failed(Way::Lan, 0);
        assert_eq!(s.step(1), Step::Dial(vec![Way::Relay]));
        assert!(s.proven(Way::Relay));
        assert_eq!(direct_ways(&[Way::Lan, Way::Quic]), [Way::Lan]);
        assert_eq!(s.step(2), Step::Upgrade(vec![Way::Quic]));
        assert!(s.takes_over(Way::Quic) && s.proven(Way::Quic));
        assert_eq!(s.step(1_000), Step::Upgrade(vec![Way::Lan]));
        assert!(s.proven(Way::Lan));
        assert_eq!(s.current(), Some(Way::Lan));
    }

    /// Tunnel only: no relay and no QUIC are ever tried, and the LAN takes over
    /// when it turns healthy.
    #[test]
    fn a_tunnel_link_never_tries_relay_or_quic() {
        let mut s = Selector::new(
            ways(false, &["wss://studio.example.test:443/phone/mousse-net/1"]),
            Backoff::DEFAULT,
        );
        s.failed(Way::Lan, 0);
        assert_eq!(s.step(0), Step::Dial(vec![Way::Tunnel]));
        assert!(s.proven(Way::Tunnel));
        for now in [0, 500, 1_000, 60_000] {
            match s.step(now) {
                Step::Upgrade(ways) => assert_eq!(ways, [Way::Lan]),
                Step::Wait { .. } => {}
                Step::Dial(ways) => panic!("dial while on the tunnel: {ways:?}"),
            }
        }
        assert!(s.proven(Way::Lan));
        assert_eq!(s.current(), Some(Way::Lan));
    }
}

#[cfg(all(test, feature = "quic"))]
mod network_change_tests {
    use super::*;
    use crate::identity::tests::Sandbox;
    use mousse_net_core::identity::SoftwareKey;

    /// Whatever goes wrong with direct QUIC, a network change makes the phone look for
    /// its computers again.
    #[test]
    fn a_network_change_reaches_every_computer_when_direct_quic_fails() {
        let (sandbox, key) = (
            Sandbox::new(),
            SoftwareKey::generate(&mut mousse_net_io::rng::os_rng()),
        );
        let quic = Arc::new(DirectQuic::default());
        quic.start();
        let identity = sandbox.open(key.public_key(), key);
        let sessions = MobileSessions::new(identity, "phone".into(), quic.clone()).unwrap();
        let (refresh, mut looks) = watch::channel(());
        {
            let mut state = sessions.book.state.lock().unwrap();
            state.foreground = true;
            state.workers.insert(
                "studio".into(),
                Worker {
                    record: serde_json::from_value(serde_json::json!({
                        "name": "Studio", "identity": "studio", "role": "work",
                        "routes": [], "last_route": null, "paired_at": 1
                    }))
                    .unwrap(),
                    routes: ConfiguredRoutes {
                        listed: Vec::new(),
                        blocked: Arc::default(),
                    },
                    account: false,
                    account_access: None,
                    refresh,
                    kick: watch::channel(0).0,
                    link: watch::channel(Link::down(ComputerStatusKind::Offline)).0,
                },
            );
        }
        quic.break_down();
        sessions.network_changed();
        assert!(looks.has_changed().unwrap());
        // One that comes in the background is not lost: the return starts over.
        looks.borrow_and_update();
        sessions.book.state.lock().unwrap().foreground = false;
        sessions.network_changed();
        assert!(looks.has_changed().unwrap());
    }
}

#[cfg(test)]
mod route_fix_tests {
    use super::*;

    #[test]
    fn a_tunnel_sets_up_quic_through_a_relay_leg_when_it_has_one() {
        assert_eq!(punch_from(Way::Relay, false, true), PunchFrom::Session);
        assert_eq!(punch_from(Way::Tunnel, false, true), PunchFrom::SetupLeg);
        assert_eq!(punch_from(Way::Tunnel, false, false), PunchFrom::NeedsRelay);
    }

    /// The session opened with the invitation has no observe token: on mobile data
    /// a punch from it has no address to offer.
    #[test]
    fn the_first_session_after_pairing_sets_up_quic_through_a_leg_of_its_own() {
        assert_eq!(punch_from(Way::Relay, true, true), PunchFrom::SetupLeg);
    }

    #[test]
    fn a_saved_lan_address_is_the_only_lan_row() {
        let saved = AlternateRoute::automatic(Way::Lan);
        let saved = AlternateRoute {
            id: "saved".into(),
            automatic: false,
            ..saved
        };
        let with = |listed, blocked: &[String], link| {
            let blocked = Arc::new(blocked.iter().cloned().collect());
            with_automatic(&ConfiguredRoutes { listed, blocked }, link)
        };
        let routes = with(vec![saved], &[], RouteLink::Plus);
        assert_eq!(routes.iter().filter(|r| r.kind == "lan").count(), 1);
        assert!(routes.iter().any(|r| r.kind == "quic"));
        let routes = with(Vec::new(), &[], RouteLink::Paired);
        assert_eq!(routes.iter().filter(|r| r.kind == "lan").count(), 1);
        // A listed direct QUIC is the only one, and a removed one has no row.
        let listed = AlternateRoute::automatic(Way::Quic);
        let routes = with(vec![listed], &[], RouteLink::Plus);
        assert_eq!(routes.iter().filter(|r| r.kind == "quic").count(), 1);
        let removed = session_routes::route_id(route_select::QUIC_ROUTE);
        let routes = with(Vec::new(), &[removed], RouteLink::Plus);
        assert!(routes.iter().all(|r| r.kind != "quic"));
    }
}

#[cfg(all(test, feature = "quic"))]
mod punch_tests {
    use super::*;
    use crate::{
        identity::tests::Sandbox,
        quic::loopback_tests::{computer_with, echo, loopback_view, Computer},
    };
    use mousse_net_core::{grants::Role, identity::SoftwareKey, route_select::WaySet};
    use mousse_net_io::{rng::os_rng, Host};
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};

    /// A session on a relayed connection, as [`run_peer`] hands it to [`online`].
    struct Session {
        peer: Peer,
        pin: PublicKey,
        live: Live,
        selector: Selector,
        _stop: watch::Sender<()>,
        signal: watch::Receiver<()>,
        kick: watch::Receiver<u64>,
        lan: std::net::SocketAddr,
        offers: Arc<AtomicUsize>,
        sessions: Arc<MobileSessions>,
        computer: Host,
        _sandbox: Sandbox,
    }

    /// A phone in the foreground, on the relay to a computer that lets it in with the
    /// role `work` (as computers let phones in) on `ways`.
    async fn on_the_relay(ways: &[Way]) -> Session {
        let role = Role::new("work").unwrap();
        let computer = computer_with(role, WaySet::of(ways)).await;
        let pin = computer.pin();
        let Computer {
            host,
            caller,
            relayed,
            lan,
            offers,
            ..
        } = computer;
        let (sandbox, key) = (Sandbox::new(), SoftwareKey::generate(&mut os_rng()));
        let quic = Arc::new(DirectQuic::with_view(loopback_view()));
        quic.set_foreground(true);
        quic.start();
        let sessions =
            MobileSessions::new(sandbox.open(key.public_key(), key), "phone".into(), quic).unwrap();
        let record = PeerRecord {
            name: "studio".into(),
            identity: mousse_net_io::store::hex(pin.as_bytes()),
            role: "account".into(),
            routes: Vec::new(),
            last_route: None,
            addresses: Vec::new(),
            offered: Vec::new(),
            paired_at: 0,
        };
        let access: AccountAccess = Arc::new(|_| unreachable!("the relay is up"));
        let live = Live {
            may_punch: relayed.can_punch().unwrap_or(false),
            app: Arc::new(AppConnection::new(relayed, 6)),
            path: MobileConnectionPath::Relay,
            way: Way::Relay,
            since: time::Instant::now(),
        };
        let mut up = Link::down(ComputerStatusKind::Online);
        up.connection = Some(live.app.clone());
        up.path = Some(MobileConnectionPath::Relay);
        let link = watch::channel(up).0;
        let (stop, signal) = watch::channel(());
        let (ask, kick) = watch::channel(0);
        {
            let mut state = sessions.book.state.lock().unwrap();
            state.foreground = true;
            state.workers.insert(
                record.identity.clone(),
                Worker {
                    record: record.clone(),
                    routes: ConfiguredRoutes {
                        listed: Vec::new(),
                        blocked: Arc::default(),
                    },
                    account: true,
                    account_access: Some(access.clone()),
                    refresh: stop.clone(),
                    kick: ask,
                    link: link.clone(),
                },
            );
        }
        let peer = Peer {
            caller,
            identity: sessions.identity.clone(),
            finder: sessions.finder.clone(),
            quic: sessions.quic.clone(),
            name: "phone".into(),
            record,
            blocked_routes: Arc::default(),
            access: Some(access),
            paired: false,
            link,
            book: sessions.book.clone(),
        };
        Session {
            selector: Selector::new(ways_of(&peer), Backoff::DEFAULT),
            peer,
            pin,
            live,
            _stop: stop,
            signal,
            kick,
            lan,
            offers,
            sessions,
            computer: host,
            _sandbox: sandbox,
        }
    }

    impl Session {
        /// The wake-ups of a second computer, named `another`, on the same phone.
        fn another_worker(&self) -> watch::Receiver<u64> {
            let (kick, wakes) = watch::channel(0);
            let mut state = self.sessions.book.state.lock().unwrap();
            state.workers.insert(
                "another".into(),
                Worker {
                    record: self.peer.record.clone(),
                    routes: ConfiguredRoutes {
                        listed: Vec::new(),
                        blocked: Arc::default(),
                    },
                    account: true,
                    account_access: None,
                    refresh: watch::channel(()).0,
                    kick,
                    link: watch::channel(Link::down(ComputerStatusKind::Offline)).0,
                },
            );
            wakes
        }

        /// Run the session's own loop until `done`, which must come within 20 s while it
        /// is up.
        async fn until(&mut self, done: impl Future<Output = ()>) {
            let mut learned = None;
            tokio::select! {
                _ = online(&self.peer, self.pin, &mut self.live, &mut self.selector, &mut self.signal, &mut self.kick, &mut learned) => {
                    panic!("the session ended");
                }
                done = time::timeout(Duration::from_secs(20), done) => done.expect("in time"),
            }
        }
    }

    /// Wait until the link looks as `want` says.
    async fn link_is(link: watch::Sender<Link>, want: impl Fn(&Link) -> bool) {
        link.subscribe().wait_for(|link| want(link)).await.unwrap();
    }

    fn quic_failure(link: &Link) -> Option<&'static str> {
        match link.tried.get(&Way::Quic)? {
            Outcome::Failed(words) => Some(words),
            Outcome::Worked(_) | Outcome::NotAllowed => None,
        }
    }

    const EVERY_WAY: [Way; 3] = [Way::Lan, Way::Quic, Way::Relay];

    /// A route is called proven only once it reached the computer on this network: not
    /// before its first try, not after a failed one, and not on the next network.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_route_is_proven_only_where_it_worked() {
        let mut session = on_the_relay(&EVERY_WAY).await;
        let (peer, book) = (&session.peer, &session.sessions.book);
        // Each row as active, proven and why it failed.
        let shown = |kind: &str| {
            let snapshot = book.statuses.borrow().clone();
            let mut rows = snapshot.computers[0].routes.iter();
            let row = rows.find(|row| row.kind == kind).expect("a row").clone();
            (row.active, row.proven, row.failure)
        };
        let publish = |change: &dyn Fn(&mut Link)| {
            amend(book, &peer.link, |link| {
                change(link);
                true
            })
        };
        let quic = AlternateRoute::automatic(Way::Quic).id;
        publish(&|_| {});
        assert_eq!(shown("quic"), (false, false, None), "never tried");

        publish(&|link| {
            let worked = Outcome::Worked(quic.clone());
            link.tried.insert(Way::Quic, worked);
            link.active_route = Some(quic.clone());
        });
        assert_eq!(shown("quic"), (true, false, None), "in use");
        // The LAN takes over, at an address no row has.
        publish(&|link| {
            let worked = Outcome::Worked("found".into());
            link.tried.insert(Way::Lan, worked);
            link.active_route = Some("found".into());
            link.direct_kind = Some(MobileDirectKind::SameNetwork);
        });
        assert_eq!(shown("lan"), (true, false, None));
        assert_eq!(shown("quic"), (false, true, None), "worked here");
        publish(&|link| {
            link.active_route = Some("relay".into());
            link.direct_kind = None;
        });
        assert_eq!(shown("lan"), (false, true, None));

        quic_failed(peer, &mut session.selector, &NoQuic::NoReply);
        let why = Some(NoQuic::NoReply.words());
        assert_eq!(shown("quic"), (false, false, why));

        reset_after_handoff(&peer.link, &mut session.selector);
        publish(&|_| {});
        for kind in ["lan", "quic"] {
            assert_eq!(shown(kind), (false, false, None), "{kind} on a new network");
        }
        session.computer.close_all(ErrorCode::NoError);
    }

    /// A route the computer refuses says so, also while its relay answers as if the
    /// computer were away: it lets the phone through no more. Any other failure is new.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_route_that_is_not_allowed_says_so() {
        let mut session = on_the_relay(&EVERY_WAY).await;
        let refused = NetError::Closed(CloseReason::Peer(ErrorCode::RouteNotAllowed));
        for (error, says) in [
            (NetError::Timeout("test"), ROUTE_FAILED),
            (refused, ROUTE_NOT_ALLOWED),
            (NetError::Relay(RelayError::Unreachable), ROUTE_NOT_ALLOWED),
            (NetError::Timeout("test"), ROUTE_FAILED),
            (NetError::Relay(RelayError::Unreachable), ROUTE_FAILED),
        ] {
            failed_with(
                &session.peer,
                &mut session.selector,
                &[Way::Relay],
                Some(&error),
            );
            session.peer.link.send_modify(|link| link.connection = None);
            amend(&session.sessions.book, &session.peer.link, |_| true);
            let snapshot = session.sessions.book.statuses.borrow().clone();
            let mut rows = snapshot.computers[0].routes.iter();
            let relay = rows.find(|row| row.kind == "relay").expect("a row");
            assert_eq!(relay.failure, Some(says), "{error:?}");
        }
        session.computer.close_all(ErrorCode::NoError);
    }

    /// Computers let phones in with the role `work`, also with full access: that role
    /// must not keep the phone on the relay beside them on the same Wi-Fi. The relay
    /// goes only once the app has greeted the computer on the new path.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_phone_that_is_not_the_owner_leaves_the_relay() {
        let mut session = on_the_relay(&EVERY_WAY).await;
        let (link, sessions) = (session.peer.link.clone(), session.sessions.clone());
        let identity = session.peer.record.identity.clone();
        let relayed = session.live.app.clone();
        let before = relayed.clone();
        session
            .until(async move {
                link_is(link.clone(), |link| link.candidate.is_some()).await;
                assert!(
                    !before.transport.is_closing(),
                    "left before the new path is proven"
                );
                let app = link.borrow().candidate.clone().unwrap();
                sessions.app_ready(&identity, &app.generation.to_string());
                link_is(link, |link| link.path == Some(MobileConnectionPath::Direct)).await;
            })
            .await;
        assert_eq!(session.live.way, Way::Quic);
        let tried = session.peer.link.borrow().tried.get(&Way::Quic).cloned();
        assert!(matches!(tried, Some(Outcome::Worked(_))));
        assert!(relayed.transport.is_closing());
        echo(&session.live.app.transport).await;
        session.computer.close_all(ErrorCode::NoError);
    }

    /// A new path the app never gets through on leaves the relay as it is, and the way
    /// is tried again later.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_new_path_that_is_not_proven_keeps_the_relay() {
        let mut session = on_the_relay(&EVERY_WAY).await;
        let link = session.peer.link.clone();
        session
            .until(async move {
                link_is(link.clone(), |link| link.candidate.is_some()).await;
                link_is(link.clone(), |link| link.candidate.is_none()).await;
                link_is(link, |link| quic_failure(link).is_some()).await;
            })
            .await;
        assert_eq!(session.live.way, Way::Relay);
        assert!(session.selector.allows(Way::Quic));
        echo(&session.live.app.transport).await;
        session.computer.close_all(ErrorCode::NoError);
    }

    /// Wait until the computer got `count` offers of direct QUIC in all.
    async fn offered(offers: Arc<AtomicUsize>, count: usize) {
        while offers.load(SeqCst) < count {
            time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// A computer that does not let this phone in by direct QUIC keeps it on the relay,
    /// and is not sent this phone's addresses again and again. The LAN is still tried,
    /// and so is direct QUIC once the person asks to look for this computer again.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_computer_that_refuses_direct_quic_is_asked_once() {
        let mut session = on_the_relay(&[Way::Lan, Way::Relay]).await;
        let (offers, sessions) = (session.offers.clone(), session.sessions.clone());
        let identity = session.peer.record.identity.clone();
        let other = session.another_worker();
        let link = session.peer.link.clone();
        session
            .until(async move {
                let refused = |link: &Link| quic_failure(link).is_some();
                link_is(link, refused).await;
                // Past the first tries' backoff, and back on screen: looks again, but
                // not there.
                time::sleep(Duration::from_secs(3)).await;
                sessions.look_for_direct("another");
                time::sleep(Duration::from_secs(1)).await;
                assert_eq!(offers.load(SeqCst), 1, "asked again");
                assert_eq!(*other.borrow(), 1, "the one the person asked about");

                sessions.look_for_direct(&identity);
                offered(offers, 2).await;
                assert_eq!(*other.borrow(), 1, "a refusal elsewhere stands");
            })
            .await;
        assert!(session.selector.health(Way::Lan).fails > 0, "the LAN too");
        assert_eq!(session.live.way, Way::Relay);
        echo(&session.live.app.transport).await;
        session.computer.close_all(ErrorCode::NoError);
    }

    /// A direct QUIC that fails says why, on its route and in the speed log, and the
    /// reason stays while the phone connects again.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_direct_quic_that_fails_says_why() {
        let mut session = on_the_relay(&[Way::Lan, Way::Relay]).await;
        let link = session.peer.link.clone();
        session
            .until(link_is(link.clone(), |link| quic_failure(link).is_some()))
            .await;
        let words = NoQuic::ComputerRefused.words();
        let shown = || {
            let snapshot = session.sessions.book.statuses.borrow().clone();
            let quic = snapshot.computers[0]
                .routes
                .iter()
                .find(|r| r.kind == "quic");
            quic.and_then(|route| route.failure)
        };
        assert_eq!(shown(), Some(words));
        let mut again = Link::down(ComputerStatusKind::Connecting);
        again.tried = link.borrow().tried.clone();
        update(&session.peer.book, &link, again);
        assert_eq!(shown(), Some(words), "while it connects again");

        let row = crate::perf::perf_spans()
            .into_iter()
            .find(|row| {
                row.action == "quic" && row.key == crate::perf::short(&session.peer.record.identity)
            })
            .expect("a quic row");
        assert_eq!(row.note.as_deref(), Some("computer_refused"));
        session.computer.close_all(ErrorCode::NoError);
    }

    /// A try this phone does not even start takes 0 ms and has no report of its own:
    /// the reason it gives is all there is to see.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_try_that_never_starts_gives_its_reason() {
        let mut session = on_the_relay(&EVERY_WAY).await;
        async fn tried(session: &Session) -> &'static str {
            let (peer, live) = (&session.peer, &session.live);
            let tried = punch_once(peer, session.pin, live, &session.selector).await;
            tried.err().expect("no path").code()
        }
        session.peer.quic.set_foreground(false);
        assert_eq!(tried(&session).await, "off");
        session.peer.quic.set_foreground(true);
        session.live.may_punch = false;
        assert_eq!(tried(&session).await, "not_allowed");
        session.live.may_punch = true;
        session.live.way = Way::Tunnel;
        session.selector.set_allowed(vec![Way::Lan, Way::Quic]);
        assert_eq!(tried(&session).await, "needs_relay");
        session.computer.close_all(ErrorCode::NoError);
    }

    /// The computer's address on the LAN, as a browse finds it.
    struct Nearby(std::net::SocketAddr);

    impl LocalNetworkBrowser for Nearby {
        fn browse(&self, _wait_ms: u32, results: Arc<direct::LocalNetworkBrowse>) {
            results.found(vec![self.0.to_string()]);
            results.finish(direct::LocalNetworkOutcome::Done);
        }
    }

    /// At home, but the computer does not allow this phone over the LAN: the phone stays on
    /// the relay, and the LAN's row says why it is not used.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_lan_that_is_not_allowed_says_so_beside_the_relay() {
        let mut session = on_the_relay(&[Way::Relay]).await;
        let nearby = Arc::new(Nearby(session.lan));
        session.peer.finder.set_browser(Some(nearby));
        let refused = |link: &Link| link.tried.get(&Way::Lan) == Some(&Outcome::NotAllowed);
        let link = session.peer.link.clone();
        session.until(link_is(link, refused)).await;
        assert_eq!(session.live.way, Way::Relay);
        echo(&session.live.app.transport).await;
        session.computer.close_all(ErrorCode::NoError);
    }

    /// The person asks while another new path is still being proven: when that one
    /// fails, the ask is not lost.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_ask_while_a_path_is_being_proven_is_kept() {
        let mut session = on_the_relay(&[Way::Lan, Way::Relay]).await;
        let (offers, sessions) = (session.offers.clone(), session.sessions.clone());
        let identity = session.peer.record.identity.clone();
        let nearby = Arc::new(Nearby(session.lan));
        let link = session.peer.link.clone();
        session
            .until(async move {
                let refused = |link: &Link| quic_failure(link).is_some();
                link_is(link.clone(), refused).await;
                sessions.set_local_network_browser(Some(nearby));
                link_is(link.clone(), |link| link.candidate.is_some()).await;
                assert_eq!(offers.load(SeqCst), 1);
                sessions.look_for_direct(&identity);
                link_is(link, |link| link.candidate.is_none()).await;
                offered(offers, 2).await;
            })
            .await;
        assert_eq!(session.live.way, Way::Relay);
        session.computer.close_all(ErrorCode::NoError);
    }
}
