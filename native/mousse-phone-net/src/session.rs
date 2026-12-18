use crate::{
    direct::{
        self, direct_search, LanFinder, LocalNetworkBrowser, LocalNetworkOutcome, MobileDirectKind,
        MobileDirectProblem, Probes,
    },
    pairing::{hello, runtime},
    quic::{
        after_miss, punch_schedule, punches_for, DirectQuic, PunchMiss, PunchSchedule, PUNCH_WITHIN,
    },
    routes::{self, RelayDial},
    session_routes::{self, AlternateRoute, ConfiguredRoutes, RouteEdit},
    CallFailureKind, ComputerStatus, ComputerStatusKind, MobileIdentity, PairingError,
};
use mousse_net_core::mux::PriorityClass;
use mousse_net_core::{
    identity::PublicKey, relay::msg::Class, relay_endpoint::RelayEndpoint, ErrorCode,
};
use mousse_net_io::{
    caller::Caller,
    pipe::{AddrPolicy, LocalRoute, Route, RouteKind},
    relay::ObserveToken,
    store::PeerRecord,
    upgrade::round_trip,
    CloseReason, Connection, Limits, MuxStream, NetError, Reached, RouteClass, SystemClock,
};
use mousse_plus_client::account_client::DialError;
use std::{
    collections::{BTreeMap, BTreeSet},
    future::Future,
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
/// lets them finish on the old one first.
pub(crate) struct AppConnection {
    pub transport: Arc<Connection>,
    /// The wire minor the computer agreed.
    #[allow(dead_code)]
    pub minor: Hello,
    busy: watch::Sender<usize>,
    app_ready: watch::Sender<bool>,
    generation: u64,
    bulk: Option<BulkRelay>,
}

struct BulkRelay {
    caller: Arc<Caller>,
    route: RelayDial,
    app: tokio::sync::Mutex<Option<Arc<AppConnection>>>,
}

/// Holds a connection busy until dropped.
pub(crate) struct Busy(watch::Sender<usize>);

impl Drop for Busy {
    fn drop(&mut self) {
        self.0.send_modify(|count| *count = count.saturating_sub(1));
    }
}

impl AppConnection {
    pub(crate) fn new(transport: Connection, minor: Hello) -> Self {
        static NEXT_GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        Self {
            transport: Arc::new(transport),
            minor,
            busy: watch::channel(0).0,
            app_ready: watch::channel(false).0,
            generation: NEXT_GENERATION.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            bulk: None,
        }
    }

    pub(crate) fn busy(this: &Arc<Self>) -> Busy {
        this.busy.send_modify(|count| *count += 1);
        Busy(this.busy.clone())
    }

    /// Wait until nothing is busy on this connection, at most `max`.
    pub(crate) async fn idle(&self, max: Duration) {
        let mut receiver = self.busy.subscribe();
        let _ = time::timeout(max, receiver.wait_for(|count| *count == 0)).await;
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
/// How long a direct search runs alone before the relay is tried beside it. A
/// direct route on the same network answers well within this.
const DIRECT_HEAD_START: Duration = Duration::from_millis(300);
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
/// How long each ping of a path comparison may take.
const COMPARE_PING: Duration = Duration::from_secs(1);
/// A computer that cannot be reached is shown as connecting, and tried again
/// quickly, for this long after the app or the network came back or a connection
/// dropped; only then does it show as offline and back off.
const OFFLINE_AFTER: Duration = Duration::from_secs(5);
const QUIET_RETRY: Duration = Duration::from_millis(500);
/// On return to a network where direct QUIC worked, how long QUIC has to land
/// before the session stays on the relay.
const FAST_QUIC: Duration = Duration::from_millis(1500);
/// After a fast return missed, QUIC is tried again quietly after this, within a
/// fifth either way (36 to 54 s).
const FAST_MISS_RETRY: Duration = Duration::from_secs(45);
/// A QUIC drop this soon after coming back is the socket frozen while away, not
/// a flap.
const RETURN_SETTLE: Duration = Duration::from_secs(5);

/// Whether a QUIC drop in the foreground counts as a flap: only once the app has
/// been back for [`RETURN_SETTLE`].
fn counts_as_flap(foreground_for: Option<Duration>) -> bool {
    foreground_for.is_some_and(|back| back >= RETURN_SETTLE)
}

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

/// A fast return to QUIC: armed for one punch (no ping race, [`FAST_QUIC`] to
/// land) on a return to the network where QUIC worked; once one missed, quiet
/// retries every 36 to 54 s until QUIC lands or the network changes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct FastReturn {
    armed: bool,
    quiet: bool,
}

impl FastReturn {
    /// Back on screen, or back on the relay after a drop: arm when QUIC worked
    /// on this network.
    fn arm(&mut self, quic_worked: bool) {
        self.armed = quic_worked;
    }

    /// A new network is unproven: no fast punch and no quiet mode.
    fn network_changed(&mut self) {
        *self = Self::default();
    }

    /// Whether this punch is the fast one; it is used up.
    fn take(&mut self) -> bool {
        std::mem::take(&mut self.armed)
    }

    /// QUIC landed: back to the usual schedule.
    fn landed(&mut self) {
        self.quiet = false;
    }

    /// A punch missed: a fast miss starts quiet mode; in quiet mode a failure
    /// waits 36 to 54 s again; otherwise the usual rules.
    fn missed(
        &mut self,
        fast: bool,
        schedule: &mut PunchSchedule,
        miss: &PunchMiss,
        now: time::Instant,
        random: u64,
    ) {
        if fast {
            self.quiet = true;
        }
        if self.quiet && matches!(miss, PunchMiss::Failed(_)) {
            after_fast_miss(schedule, now, random);
        } else {
            after_miss(schedule, miss, now);
        }
    }
}

/// The next punch goes at once, as a fast return.
fn punches_now(ahead: &mut Ahead, quic_worked: bool) {
    ahead.punches.rearm(0);
    ahead.fast.arm(quic_worked);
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

/// A fast-return punch: [`FAST_QUIC`] to land, or it missed.
async fn fast_punch<T>(
    attempt: impl Future<Output = Result<T, PunchMiss>>,
) -> Result<T, PunchMiss> {
    time::timeout(FAST_QUIC, attempt)
        .await
        .unwrap_or_else(|_| Err(PunchMiss::Failed("no QUIC within 1.5 s".into())))
}

/// After a fast return missed: the next punch in 36 to 54 s.
fn after_fast_miss(schedule: &mut PunchSchedule, now: time::Instant, random: u64) {
    schedule.later(
        now,
        mousse_net_io::upgrade::jitter_with(FAST_MISS_RETRY, random),
    );
}
/// The longest one connect attempt may take before it counts as a miss and is
/// tried again. A socket frozen while the app was away must not hold it for minutes.
const OPEN_WITHIN: Duration = Duration::from_secs(10);

/// With direct held: how long the relay alone may take, so the direct search
/// still has [`OPEN_WITHIN`] minus this in the same attempt.
const HELD_RELAY_WITHIN: Duration = Duration::from_secs(8);

/// The relay alone, for at most [`HELD_RELAY_WITHIN`]; `None` if it failed or
/// took longer.
#[cfg(test)]
async fn relay_first<T, E>(relay: impl Future<Output = Result<T, E>>) -> Option<T> {
    time::timeout(HELD_RELAY_WITHIN, relay).await.ok()?.ok()
}

/// Bound one connect attempt by [`OPEN_WITHIN`].
async fn within_open<T>(
    attempt: impl Future<Output = Result<T, CallFailureKind>>,
) -> Result<T, CallFailureKind> {
    time::timeout(OPEN_WITHIN, attempt)
        .await
        .unwrap_or(Err(CallFailureKind::Offline))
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
            deadline: None,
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
        ) -> std::pin::Pin<
            Box<dyn Future<Output = Result<routes::AccountRelayAccess, DialError>> + Send>,
        > + Send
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

impl Book {
    fn publish(&self, state: &State) {
        let computers = state
            .workers
            .values()
            .map(|worker| {
                let link = worker.link.borrow();
                let (state, reason) = crate::kind_text(link.kind);
                let conn = link.connection.as_ref();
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
                    routes: worker.routes.listed.clone(),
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
        // A new UDP socket; punch attempts start over.
        self.quic.network_changed();
        let state = self.book.state.lock().unwrap();
        if state.foreground {
            for worker in state.workers.values() {
                worker.refresh.send_replace(());
            }
        }
    }

    /// The app's browse for Mousse computers on the local network (NSD, Bonjour).
    /// Without one, only saved direct addresses are tried.
    pub fn set_local_network_browser(&self, browser: Option<Arc<dyn LocalNetworkBrowser>>) {
        self.finder.set_browser(browser);
    }

    /// Look for direct paths to every computer reached through the relay now, with
    /// a fresh browse: the person asked, or allowed local network access.
    pub fn look_for_direct(&self) {
        self.finder.forget();
        let state = self.book.state.lock().unwrap();
        for worker in state.workers.values() {
            worker.kick.send_modify(|asks| *asks += 1);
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
        session_routes::edit(&self.identity, identity, route, edit)?;
        self.reconcile(&mut state)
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
            .map(|(identity, worker)| {
                let link = worker.link.borrow();
                MobileConnectionInfo {
                    identity: identity.clone(),
                    kind: link.kind,
                    path: link.path,
                    connect_ms: link.connect_ms,
                    direct_failed: link.direct_failed,
                    direct_kind: link.direct_kind,
                    changed_at_ms: link.changed_at_ms,
                    change: link.change,
                    direct_problem: link.direct_problem,
                }
            })
            .collect()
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
        count_busy: bool,
    ) -> Result<(MuxStream, Option<Busy>), NetError> {
        let app = self
            .connection_for(identity, generation, label == "mousse.hello")
            .await
            .map_err(|kind| NetError::Refused(crate::pipe::failure_text(kind).into()))?;
        let busy = count_busy.then(|| AppConnection::busy(&app));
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
            let (conn, _) = bulk
                .route
                .connect(&bulk.caller, pin, false, 0, Class::Bulk)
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
    state.workers.retain(|id, worker| {
        let paired = paired_ids.contains(id);
        let wanted = if worker.account {
            !paired && accounts.contains_key(id)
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
    let account = accounts
        .iter()
        .filter(|(id, _)| !paired_ids.contains(*id))
        .map(|(id, computer)| {
            (
                PeerRecord {
                    name: computer.name.clone(),
                    identity: id.clone(),
                    role: "account".into(),
                    routes: Vec::new(),
                    last_route: None,
                    addresses: Vec::new(),
                    offered: Vec::new(),
                    paired_at: 0,
                },
                ConfiguredRoutes::default(),
                Some(computer.access.clone()),
                true,
            )
        });
    for (record, routes, access, account) in paired.chain(account) {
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

/// The computer's saved direct candidates, in order: the direct route that worked
/// last in this session, the last route saved, the owner's addresses, the ticket's.
fn candidates(record: &PeerRecord, learned: Option<&LocalRoute>) -> Vec<LocalRoute> {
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
    let mut routes = Vec::new();
    for route in learned
        .into_iter()
        .chain(last.as_ref())
        .filter(|route| saved.contains(route))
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
        attempt: usize,
        access: &mut Option<Arc<routes::AccountRelayAccess>>,
    ) -> Result<Opened, NetError> {
        let try_routes = |account: Option<&Arc<routes::AccountRelayAccess>>| {
            self.identity.relay().dial_routes(
                &pin,
                self.record
                    .routes
                    .iter()
                    .chain(&self.record.addresses)
                    .filter_map(|hint| {
                        mousse_net_core::relay_endpoint::RelayRoute::parse_hint(hint)
                    }),
                account,
                &self.blocked_routes,
            )
        };
        let dial = |routes: Vec<RelayDial>| async move {
            let tries = routes.into_iter().map(|route| async move {
                let (connection, token) = route
                    .connect(
                        &self.caller,
                        pin,
                        self.quic.observe(),
                        attempt,
                        Class::Interactive,
                    )
                    .await?;
                Ok::<_, NetError>((connection, None, token, Some(route)))
            });
            routes::in_turn(tries.collect(), attempt, routes::peer_refused)
                .await
                .unwrap_or(Err(NetError::Relay(
                    mousse_net_io::relay::RelayError::Unreachable,
                )))
        };
        if self.paired {
            let result = match try_routes(None) {
                Ok(routes) => dial(routes).await,
                Err(error) => Err(error),
            };
            if result.is_ok()
                || result.as_ref().is_err_and(routes::peer_refused)
                || self.access.is_none()
            {
                return result;
            }
        }
        let read = self.access.as_ref().ok_or(NetError::Relay(
            mousse_net_io::relay::RelayError::Unreachable,
        ))?;
        if access
            .as_ref()
            .is_none_or(|access| access.access.usable().is_err())
        {
            *access = Some(Arc::new(
                read(pin)
                    .await
                    .map_err(|error| NetError::Refused(error.to_string()))?,
            ));
        }
        if !self.foreground() {
            return Err(NetError::Refused("phone went to the background".into()));
        }
        dial(try_routes(access.as_ref())?).await
    }

    fn foreground(&self) -> bool {
        self.book.state.lock().unwrap().foreground
    }

    /// How long the app has been in the foreground; `None` in the background.
    fn foreground_for(&self) -> Option<Duration> {
        let state = self.book.state.lock().unwrap();
        state.foreground.then(|| {
            state
                .foreground_since
                .map_or(Duration::MAX, |since| since.elapsed())
        })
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
    /// A direct path that is a punched QUIC path.
    quic: bool,
    lan: bool,
    may_punch: bool,
    since: time::Instant,
}

/// A direct path found from the relay (or from a QUIC path), live and through the
/// app hello, waiting for probation.
type Found = (Connection, Hello, Via);

/// How a direct path that took over was reached.
enum Via {
    /// A TCP route the session searched.
    Route(Reached),
    /// A punched QUIC path. Its address is never noted as a route.
    Quic,
}

/// When a worker next looks for a better path: TCP direct probes and QUIC punches.
struct Ahead {
    probes: Probes,
    punches: PunchSchedule,
    /// A fast return to QUIC, and its quiet retries.
    fast: FastReturn,
}

/// How a connection's time online ended.
enum Ended {
    /// The network changed or the worker stopped (`true`).
    Wake(bool),
    /// The connection closed.
    Closed(CloseReason),
}

async fn run_peer(peer: Peer, mut signal: watch::Receiver<()>, mut kick: watch::Receiver<u64>) {
    use ComputerStatusKind::*;
    let (book, link) = (&peer.book, &peer.link);
    let Ok(pin) = peer.record.pin() else {
        update(book, link, Link::down(Offline));
        return;
    };
    let mut retry = Duration::from_secs(1);
    let mut access: Option<Arc<routes::AccountRelayAccess>> = None;
    // The path that worked last, until the network changes.
    let mut last_path = None;
    let mut trying_since = time::Instant::now();
    // The direct route that worked last in this session.
    let mut learned: Option<LocalRoute> = None;
    let mut ahead = Ahead {
        probes: Probes::new(time::Instant::now()),
        punches: punch_schedule(),
        // A worker started on return to a network where QUIC worked.
        fast: FastReturn {
            armed: peer.quic.flaps.has_worked(&pin),
            quiet: false,
        },
    };
    let mut why = MobilePathChange::Connected;
    // A direct path just ended: go back through the relay without the usual pause.
    let mut at_once = false;
    // Connect attempts so far: each starts at the next relay.
    let mut attempts: usize = 0;
    loop {
        if signal.has_changed().is_err() {
            return;
        }
        signal.borrow_and_update();
        if why == MobilePathChange::NetworkChanged {
            // A hold earned on the last network does not carry over.
            ahead.probes.clear_hold();
            ahead.probes.network_changed(time::Instant::now());
            ahead.punches.rearm(0);
            ahead.fast.network_changed();
            ahead.fast.arm(peer.quic.flaps.has_worked(&pin));
        }
        // Nothing dials in the background; on return, a fresh attempt.
        if !peer.foreground() {
            match until_foreground(|| peer.foreground(), &mut kick, &mut signal).await {
                Err(()) => return,
                Ok(network_changed) => {
                    retry = Duration::from_secs(1);
                    trying_since = time::Instant::now();
                    ahead.punches.rearm(0);
                    if network_changed {
                        last_path = None;
                        why = MobilePathChange::NetworkChanged;
                        ahead.probes.clear_hold();
                        ahead.fast.network_changed();
                    } else {
                        ahead.fast.arm(peer.quic.flaps.has_worked(&pin));
                    }
                }
            }
        }
        if !matches!(link.borrow().kind, AwaitingApproval | AccessDenied) {
            let within = if peer.access.is_some() {
                ACCOUNT_DIAL_WITHIN
            } else {
                OPEN_WITHIN
            };
            update(book, link, Link::down(Connecting).until(within));
        }
        let timer = crate::perf::Timer::start_in(
            "connect",
            &crate::perf::short(&peer.record.identity),
            &peer.record.identity,
        );
        let started = time::Instant::now();
        // A direct path that keeps dropping is not dialled again before its hold
        // ends, as long as the relay answers.
        let held = ahead.probes.holding(started);
        let opened = tokio::select! {
            biased;
            wake = signal.changed() => {
                if wake.is_err() { return; }
                retry = Duration::from_secs(1);
                last_path = None;
                trying_since = time::Instant::now();
                why = MobilePathChange::NetworkChanged;
                continue;
            }
            result = async {
                let opening = async {
                    attempts += 1;
                    let search = RouteSearch { last: last_path, held, learned: learned.as_ref() };
                    Box::pin(open(&peer, pin, search, &timer, attempts - 1, &mut access)).await
                };
                if peer.access.is_some() {
                    time::timeout(ACCOUNT_DIAL_WITHIN, opening).await.unwrap_or(Err(CallFailureKind::Offline))
                } else {
                    within_open(opening).await
                }
            } => result,
        };
        let kind = match opened {
            Ok(opened) => {
                retry = Duration::from_secs(1);
                last_path = Some(opened.path);
                let connect_ms = started.elapsed().as_millis().min(u32::MAX as u128) as u32;
                timer.mark("online");
                drop(timer);
                if let Some(reached) = &opened.direct {
                    learned = Some(reached.route.clone());
                    peer.note(&pin, &reached.route);
                }
                let relayed = opened.path == MobileConnectionPath::Relay;
                let now = time::Instant::now();
                if relayed {
                    ahead.probes.start(now);
                }
                let may_punch = opened.connection.can_punch().unwrap_or_else(|| {
                    peer.paired
                        && opened
                            .relay
                            .as_ref()
                            .is_some_and(|relay| !relay.is_account())
                        && punches_for(&peer.record.role)
                });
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
                        route: relay,
                        app: tokio::sync::Mutex::new(None),
                    });
                }
                let mut live = Live {
                    app: Arc::new(app),
                    path: opened.path,
                    quic: false,
                    lan: opened
                        .direct
                        .as_ref()
                        .is_some_and(|route| route.class == RouteClass::Lan),
                    may_punch,
                    since: now,
                };
                if relayed {
                    // Direct QUIC observes this phone's public address through it.
                    peer.quic.set_token(&live.app.transport, opened.token);
                }
                update(
                    book,
                    link,
                    Link {
                        kind: Online,
                        connection: Some(live.app.clone()),
                        candidate: None,
                        companion: None,
                        path: Some(opened.path),
                        connect_ms: Some(connect_ms),
                        direct_failed: opened.direct_failed,
                        direct_kind: opened
                            .direct
                            .as_ref()
                            .map(|reached| MobileDirectKind::of(reached.class)),
                        changed_at_ms: Some(unix_ms()),
                        change: Some(why),
                        deadline: None,
                        direct_problem: relayed.then(|| {
                            if ahead.probes.holding(now) {
                                MobileDirectProblem::Unstable
                            } else {
                                MobileDirectProblem::Looking
                            }
                        }),
                    },
                );
                let ended = online(
                    &peer,
                    pin,
                    &mut live,
                    &mut signal,
                    &mut kick,
                    &mut ahead,
                    &mut learned,
                )
                .await;
                trying_since = time::Instant::now();
                match ended {
                    Ended::Wake(stopped) => {
                        if live.path == MobileConnectionPath::Direct && live.quic {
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
                        last_path = None;
                        why = MobilePathChange::NetworkChanged;
                        continue;
                    }
                    Ended::Closed(reason) => {
                        why = MobilePathChange::Connected;
                        if live.path == MobileConnectionPath::Direct {
                            // Back through the relay at once, and do not come straight
                            // back to a direct path that keeps dropping.
                            let lasted = live.since.elapsed();
                            if !live.quic {
                                ahead.probes.direct_ended(time::Instant::now(), lasted);
                            } else {
                                // Diagnostics: why a QUIC path ended, how long it lasted,
                                // and whether the app was on screen.
                                let state = if !peer.quic.on() {
                                    "off"
                                } else if peer.foreground() {
                                    "foreground"
                                } else {
                                    "background"
                                };
                                let why = live.app.transport.closed_error(reason.clone());
                                // Not when the background or the switch closed it, nor
                                // just after coming back (a socket frozen while away).
                                let hold = if state == "foreground"
                                    && counts_as_flap(peer.foreground_for())
                                {
                                    peer.quic.flaps.down(pin, lasted)
                                } else {
                                    None
                                };
                                record_quic_end(
                                    &peer.record.identity,
                                    &quic_end_note(
                                        lasted,
                                        state,
                                        &why.to_string(),
                                        hold,
                                        Some(&live.app.transport),
                                    ),
                                );
                                // Back on the relay, the same network: punch again at once.
                                if state == "foreground" && hold.is_none() {
                                    punches_now(&mut ahead, peer.quic.flaps.has_worked(&pin));
                                }
                            }
                            last_path = Some(MobileConnectionPath::Relay);
                            why = MobilePathChange::DirectLost;
                            at_once = true;
                        }
                        CallFailureKind::from_net(&live.app.transport.closed_error(reason)).status()
                    }
                }
            }
            Err(error) => error.status(),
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
            AccessDenied if peer.access.is_some() => Some(REFUSED_RETRY),
            Connecting => Some(QUIET_RETRY),
            Offline if quiet => Some(QUIET_RETRY),
            Offline => Some(retry),
            _ => None,
        };
        let down = Link::down(if quiet { Connecting } else { kind });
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
        if matches!(kind, Offline | AccessDenied) {
            access = None;
        }
        tokio::select! {
            wake = signal.changed() => {
                if wake.is_err() { return; }
                retry = Duration::from_secs(1);
                last_path = None;
                trying_since = time::Instant::now();
                why = MobilePathChange::NetworkChanged;
            }
            changed = kick.changed() => {
                if changed.is_err() { return; }
            }
            _ = time::sleep(wait.unwrap_or_default()), if foreground && wait.is_some() => {
                if kind == Offline && !quiet {
                    retry = (retry * 2).min(RETRY_MAX);
                }
            }
        }
    }
}

const AWAITING_RETRY: Duration = Duration::from_secs(4);
const REFUSED_RETRY: Duration = Duration::from_secs(30);
const ACCOUNT_DIAL_WITHIN: Duration = Duration::from_secs(20);

/// Keep `live` until it ends; meanwhile, through the relay, look for a direct path
/// and move to it.
async fn online(
    peer: &Peer,
    pin: PublicKey,
    live: &mut Live,
    signal: &mut watch::Receiver<()>,
    kick: &mut watch::Receiver<u64>,
    ahead: &mut Ahead,
    learned: &mut Option<LocalRoute>,
) -> Ended {
    let Ahead {
        probes,
        punches,
        fast,
    } = ahead;
    let relay = peer.identity.relay().clone();
    // A kick from before this connection is served by the first probe, and starts
    // the punches over, as a kick does while the connection is up.
    if kick.has_changed().unwrap_or(false) {
        punches.rearm(0);
    }
    kick.borrow_and_update();
    let mut punch_kick = kick.clone();
    loop {
        let connection = live.app.transport.clone();
        let relayed = live.path == MobileConnectionPath::Relay;
        // A LAN path already has the highest priority.
        let lan_only = !relayed && !live.quic;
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
            moved = async {
                if live.lan {
                    return std::future::pending().await;
                }
                upgrade(peer, pin, kick, probes, learned.as_ref(), lan_only).await
            } => moved,
            moved = async {
                if !relayed || !live.may_punch {
                    return std::future::pending().await;
                }
                punch(peer, pin, &connection, &mut punch_kick, punches, fast).await
            } => moved,
        };
        let (candidate, hello, via) = moved;
        let candidate_since = time::Instant::now();
        let app = Arc::new(AppConnection::new(candidate, hello));
        let candidate = &app.transport;
        let mut ready = app.app_ready.subscribe();
        amend(&peer.book, &peer.link, |link| {
            link.candidate = Some(app.clone());
            true
        });
        let proved = tokio::select! {
            biased;
            wake = signal.changed() => {
                candidate.close(ErrorCode::Cancelled);
                connection.close(ErrorCode::Cancelled);
                update(&peer.book, &peer.link, Link::down(ComputerStatusKind::Connecting));
                return Ended::Wake(wake.is_err());
            }
            reason = connection.closed() => return Ended::Closed(reason),
            _ = candidate.closed() => false,
            proved = async {
                let hello = time::timeout(CANDIDATE_HELLO_WITHIN, async { ready.wait_for(|ready| *ready).await.map(|_| ()) }).await;
                if !matches!(hello, Ok(Ok(_))) {
                    return false;
                }
                live.app.idle(HAND_OVER_MAX).await;
                probation(candidate).await
            } => proved,
        };
        let committed = proved
            && !candidate.is_closing()
            && peer.foreground()
            && peer.caller.reopened(candidate).is_ok();
        if !committed {
            candidate.close(ErrorCode::Cancelled);
            amend(&peer.book, &peer.link, |link| {
                link.candidate.take().is_some()
            });
            if matches!(via, Via::Quic) {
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
                fast.missed(
                    false,
                    punches,
                    &PunchMiss::Failed("candidate closed".into()),
                    time::Instant::now(),
                    direct::random(),
                );
            } else {
                probes.failed(time::Instant::now(), direct::random(), false);
            }
            continue;
        }
        connection.close(ErrorCode::PathReplaced);
        if live.quic {
            record_quic_closed(
                &peer.record.identity,
                &connection,
                live.since.elapsed(),
                "foreground",
                "closed: replaced by a higher priority path",
            );
        }
        live.app = app.clone();
        live.path = MobileConnectionPath::Direct;
        live.since = time::Instant::now();
        let direct_kind = match &via {
            Via::Route(reached) => {
                live.quic = false;
                live.lan = reached.class == RouteClass::Lan;
                *learned = Some(reached.route.clone());
                peer.note(&pin, &reached.route);
                MobileDirectKind::of(reached.class)
            }
            // A punched address is never kept as a route.
            Via::Quic => {
                live.quic = true;
                live.lan = false;
                fast.landed();
                punches.moved();
                peer.quic.flaps.worked_now(pin);
                probes.start(time::Instant::now());
                MobileDirectKind::Quic
            }
        };
        // New calls go to the direct path from now on.
        amend(&peer.book, &peer.link, |link| {
            link.connection = Some(app.clone());
            link.candidate = None;
            link.path = Some(MobileConnectionPath::Direct);
            link.direct_kind = Some(direct_kind);
            link.direct_failed = false;
            // The connect time shown was the relay's.
            link.connect_ms = None;
            link.changed_at_ms = Some(unix_ms());
            link.change = Some(MobilePathChange::FoundDirect);
            link.direct_problem = None;
            true
        });
    }
}

/// Keep the current path published until the candidate survives a brief
/// probation and answers again after its authenticated application hello.
async fn probation(candidate: &Connection) -> bool {
    tokio::select! {
        biased;
        _ = candidate.closed() => false,
        _ = time::sleep(Duration::from_millis(200)) => {
            round_trip(candidate, COMPARE_PING).await.is_some()
        }
    }
}

/// How long a candidate waits for in-flight calls on the old path to drain.
const CANDIDATE_HELLO_WITHIN: Duration = Duration::from_secs(5);
const HAND_OVER_MAX: Duration = Duration::from_secs(20);

/// Probe the computer's direct paths on [`Probes`]' schedule until one can take
/// over from `current` (the relayed path, or with `lan_only` a QUIC path): live,
/// authorized, the app hello done, a candidate path waiting for probation.
async fn upgrade(
    peer: &Peer,
    pin: PublicKey,
    kick: &mut watch::Receiver<u64>,
    probes: &mut Probes,
    learned: Option<&LocalRoute>,
    lan_only: bool,
) -> Found {
    let kicked = |kick: &mut watch::Receiver<u64>, probes: &mut Probes| {
        let asks = *kick.borrow_and_update();
        probes.notice(time::Instant::now(), asks);
    };
    loop {
        tokio::select! {
            _ = time::sleep_until(probes.due()) => {}
            changed = kick.changed() => {
                if changed.is_err() {
                    std::future::pending::<()>().await;
                }
                kicked(kick, probes);
                continue;
            }
        }
        if !peer.foreground() {
            // Nothing runs in the background: wait for the app to come back.
            if kick.changed().await.is_err() {
                std::future::pending::<()>().await;
            }
            kicked(kick, probes);
            continue;
        }
        let timer = crate::perf::Timer::start_in(
            "direct",
            &crate::perf::short(&peer.record.identity),
            &peer.record.identity,
        );
        let no_address;
        match probe(peer, pin, learned, lan_only, &timer).await {
            Ok(found) => {
                timer.note(match found.2.class {
                    RouteClass::Lan => "same network",
                    RouteClass::Tailnet => "tailnet",
                    _ => "internet",
                });
                if !peer.foreground() {
                    // The app left while this probe ran: nothing moves in the background.
                    found.0.close(ErrorCode::Cancelled);
                    timer.note("in the background");
                    continue;
                }
                timer.mark("moving");
                let (connection, hello, reached) = found;
                return (connection, hello, Via::Route(reached));
            }
            Err(Miss::Busy) => {
                // Another path change holds the turn: a pending ask stays pending.
                timer.note("busy");
                probes.busy(time::Instant::now());
                continue;
            }
            Err(Miss::Problem(problem, empty)) => {
                no_address = empty;
                timer.note(match problem {
                    MobileDirectProblem::NoAnswer => "no answer",
                    MobileDirectProblem::RelayFaster => "relay faster",
                    MobileDirectProblem::NoLocalNetwork => "not on wi-fi",
                    MobileDirectProblem::PermissionNeeded => "not asked",
                    MobileDirectProblem::PermissionDenied => "permission denied",
                    _ => "no address",
                });
                peer.problem(problem);
            }
        }
        probes.failed(time::Instant::now(), direct::random(), no_address);
        if probes.holding(time::Instant::now()) {
            peer.problem(MobileDirectProblem::Unstable);
        }
    }
}

/// Why one probe found nothing to move to.
enum Miss {
    /// A renewal or another candidate path is in progress: next time.
    Busy,
    /// What to show, and whether the search had nothing to try at all.
    Problem(MobileDirectProblem, bool),
}

/// One probe: search the computer's direct paths, pinned to its identity, then the
/// app hello on the path found. A path not on the same network must also not be
/// slower than `current`; with `lan_only` (`current` is a QUIC path) only a path on
/// the same network counts.
async fn probe(
    peer: &Peer,
    pin: PublicKey,
    learned: Option<&LocalRoute>,
    lan_only: bool,
    timer: &crate::perf::Timer,
) -> Result<(Connection, Hello, Reached), Miss> {
    let caller = &peer.caller;
    let Some(_turn) = caller.try_path_turn(&pin) else {
        return Err(Miss::Busy);
    };
    let policy = caller.addr_policy();
    let (mut search, seen) = direct_search(
        candidates(&peer.record, learned),
        policy,
        &peer.finder,
        peer.blocked_routes.clone(),
    );
    if lan_only {
        search
            .candidates
            // A name is kept: the search resolves it, and the check below still
            // turns down a result that is not on the same network.
            .retain(|route| {
                mousse_net_io::is_lan_route(policy, route)
                    || (route.kind() == RouteKind::Tcp && route.ip().is_none())
            });
    }
    let saved = !search.candidates.is_empty();
    let searched = time::timeout(direct::PROBE_WITHIN, caller.search(search, pin)).await;
    timer.mark("searched");
    // A refusal from the computer reads as no answer too: the relayed path decides
    // what this phone may do, and probes go on at their pace.
    let missed = || {
        let (problem, empty) = direct::search_miss(seen.outcome(), saved || seen.found_lan());
        Miss::Problem(problem, empty)
    };
    let (connection, reached) = match searched {
        Ok(Ok(found)) => found,
        Ok(Err(_)) | Err(_) => return Err(missed()),
    };
    let hello = match hello::exchange(&connection, &peer.name).await {
        Ok(hello) => hello,
        Err(_) => {
            connection.close(ErrorCode::Cancelled);
            return Err(Miss::Problem(MobileDirectProblem::NoAnswer, false));
        }
    };
    if lan_only && reached.class != RouteClass::Lan {
        connection.close(ErrorCode::Cancelled);
        return Err(missed());
    }
    Ok((connection, hello, reached))
}

/// Punch to the computer on the [`PunchSchedule`] while `relayed` carries it, until
/// a QUIC path is live, authorized and through the app hello. Only with direct QUIC on,
/// in the foreground, for an owner grant, once the relayed session is live; a
/// computer that has punch off or is too old is left alone on this connection.
async fn punch(
    peer: &Peer,
    pin: PublicKey,
    relayed: &Connection,
    kick: &mut watch::Receiver<u64>,
    schedule: &mut PunchSchedule,
    fast: &mut FastReturn,
) -> Found {
    // Live: the computer's `HELLO` came back on the relayed session.
    if relayed.hello_minor().await.is_none() {
        return std::future::pending().await;
    }
    loop {
        let now = time::Instant::now();
        let may = peer.quic.may_punch() && peer.foreground();
        let at = match (schedule.due(now), peer.quic.flaps.held_off(&pin, now)) {
            (Some(due), Some(held)) => Some(due.max(held)),
            (due, _) => due,
        };
        if !may || at.is_none_or(|at| at > now) {
            // Off, in the background or not due: a kick (the switch, the
            // foreground, the person asking) looks again and starts over.
            tokio::select! {
                changed = kick.changed() => {
                    if changed.is_err() {
                        return std::future::pending().await;
                    }
                    kick.borrow_and_update();
                    schedule.rearm(0);
                    // Back on screen (a worker kept through the background):
                    // fast again where QUIC worked on this network.
                    fast.arm(peer.quic.flaps.has_worked(&pin));
                }
                _ = time::sleep_until(at.unwrap_or(now)), if may && at.is_some() => {}
            }
            continue;
        }
        let timer = crate::perf::Timer::start_in(
            "quic",
            &crate::perf::short(&peer.record.identity),
            &peer.record.identity,
        );
        let quick = fast.take();
        let tried = if quick {
            fast_punch(punch_once(peer, pin, relayed)).await
        } else {
            punch_once(peer, pin, relayed).await
        };
        if let (true, Err(miss)) = (quick, &tried) {
            // Missed its window: the relay carries on, QUIC retries quietly.
            fast.missed(true, schedule, miss, time::Instant::now(), direct::random());
            timer.note(&format!("fast return missed, on the relay: {miss:?}"));
            continue;
        }
        match tried {
            Ok(found) => {
                if !peer.foreground() || !peer.quic.on() {
                    // The app left, or the switch went off, while this ran.
                    found.0.close(ErrorCode::Cancelled);
                    timer.note("dropped: background or off");
                    continue;
                }
                timer.mark("moving");
                return found;
            }
            Err(miss) => {
                // Busy: the computer still holds an earlier attempt; wait as it asks,
                // uncounted. Later: nothing went out; look again soon (off or in the
                // background, the loop then waits for a kick). Failed: counted, the
                // next wait doubles up to a minute.
                match &miss {
                    PunchMiss::Busy(secs) => timer.note(&format!("busy {secs} s")),
                    PunchMiss::Later(why) | PunchMiss::Failed(why) | PunchMiss::Stop(why) => {
                        timer.note(why)
                    }
                }
                // Misses of one kind in a row are one row of the speed log, with a
                // count: a failure's reason is never hidden behind waits.
                let kind = match &miss {
                    PunchMiss::Failed(_) => "failed",
                    PunchMiss::Busy(_) => "busy",
                    PunchMiss::Later(_) => "later",
                    PunchMiss::Stop(_) => "stop",
                };
                timer.repeating(kind);
                fast.missed(
                    false,
                    schedule,
                    &miss,
                    time::Instant::now(),
                    direct::random(),
                );
                if matches!(miss, PunchMiss::Stop(_)) {
                    // Nothing to punch for on this connection: end the row now, it
                    // would otherwise stay open (and kept) while the relay session
                    // lasts.
                    drop(timer);
                    return std::future::pending().await;
                }
            }
        }
    }
}

/// One punch over `relayed`, then the app hello on
/// the QUIC path. UDP that is blocked ends inside the punch's own deadline; the
/// relayed session is not touched meanwhile.
async fn punch_once(peer: &Peer, pin: PublicKey, relayed: &Connection) -> Result<Found, PunchMiss> {
    // One path change at a time: TCP probes and renewals wait for this.
    let Some(_turn) = peer.caller.try_path_turn(&pin) else {
        return Err(PunchMiss::Later("path turn taken".into()));
    };
    // LAN candidates only while the phone is on a local network.
    peer.quic
        .set_on_lan(peer.finder.last_outcome() != Some(LocalNetworkOutcome::NoLocalNetwork));
    let (connection, _addr) =
        time::timeout(PUNCH_WITHIN, peer.quic.punch(&peer.caller, relayed, pin))
            .await
            .map_err(|_| PunchMiss::Failed("the punch took too long".into()))??;
    let hello = match hello::exchange(&connection, &peer.name).await {
        Ok(hello) => hello,
        Err(error) => {
            connection.close(ErrorCode::Cancelled);
            return Err(PunchMiss::Failed(format!(
                "no app hello on QUIC: {error:?}"
            )));
        }
    };
    Ok((connection, hello, Via::Quic))
}

struct RouteSearch<'a> {
    last: Option<MobileConnectionPath>,
    held: bool,
    learned: Option<&'a LocalRoute>,
}

/// Search the computer's direct routes and, after a short head start, its relay
/// at the same time; the first to connect is used. A direct route on the same
/// network wins its head start; on mobile data, where saved LAN addresses never
/// answer, the relay no longer waits for every direct try to time out. When the
/// relay worked last and the network has not changed, it starts at once.
async fn race(
    peer: &Peer,
    pin: PublicKey,
    search: RouteSearch<'_>,
    timer: &crate::perf::Timer,
    // Which relay this attempt starts at.
    attempt: usize,
    access: &mut Option<Arc<routes::AccountRelayAccess>>,
) -> Result<(Opened, MobileConnectionPath, bool), CallFailureKind> {
    let caller = &peer.caller;
    if search.held {
        let tried = time::timeout(
            HELD_RELAY_WITHIN,
            Box::pin(peer.dial_relay(pin, attempt, access)),
        )
        .await;
        match tried {
            Ok(Ok(opened)) => {
                timer.note("relay, direct held");
                return Ok((opened, MobileConnectionPath::Relay, false));
            }
            Ok(Err(error)) if routes::peer_refused(&error) => {
                return Err(CallFailureKind::from_net(&error))
            }
            _ => {}
        }
    }
    let head_start = if search.last == Some(MobileConnectionPath::Relay) {
        Duration::ZERO
    } else {
        DIRECT_HEAD_START
    };
    let (search, _) = direct_search(
        candidates(&peer.record, search.learned),
        caller.addr_policy(),
        &peer.finder,
        peer.blocked_routes.clone(),
    );
    first_path(
        async {
            caller
                .search(search, pin)
                .await
                .map(|(connection, reached)| (connection, Some(reached), None, None))
        },
        Box::pin(peer.dial_relay(pin, attempt, access)),
        head_start,
        timer,
    )
    .await
}

/// The first of a direct try and a relay try (started `head_start` later) to
/// connect. Only a computer that answered and refused ends it early; a direct route
/// that timed out leaves the relay to finish.
async fn first_path<C>(
    direct: impl Future<Output = Result<C, NetError>>,
    relayed: impl Future<Output = Result<C, NetError>>,
    head_start: Duration,
    timer: &crate::perf::Timer,
) -> Result<(C, MobileConnectionPath, bool), CallFailureKind> {
    // The relay starts after the head start, or as soon as the direct search fails.
    let direct_done = tokio::sync::Notify::new();
    let relayed = async {
        tokio::select! {
            _ = time::sleep(head_start) => {}
            _ = direct_done.notified() => {}
        }
        relayed.await
    };
    tokio::pin!(direct, relayed);
    let mut direct_failed: Option<CallFailureKind> = None;
    let mut relay_failed: Option<CallFailureKind> = None;
    loop {
        tokio::select! {
            result = &mut direct, if direct_failed.is_none() => match result {
                Ok(connection) => {
                    timer.note("direct");
                    return Ok((connection, MobileConnectionPath::Direct, false));
                }
                Err(error) => {
                    let kind = CallFailureKind::from_net(&error);
                    timer.mark("direct failed");
                    crate::perf::log(&format!("direct failed: {error:?}"));
                    // A computer that answered and refused decides; do not go around it.
                    // A route that did not answer in time (a saved LAN address on mobile
                    // data) is only unreachable: the relay may still work.
                    if routes::peer_refused(&error) || matches!(
                        kind,
                        CallFailureKind::AccessDenied
                            | CallFailureKind::UpdateNeeded
                            | CallFailureKind::Busy
                    ) {
                        return Err(kind);
                    }
                    direct_failed = Some(kind);
                    direct_done.notify_one();
                    if let Some(kind) = relay_failed {
                        return Err(kind);
                    }
                }
            },
            result = &mut relayed, if relay_failed.is_none() => match result {
                Ok(connection) => {
                    timer.note("relay");
                    return Ok((connection, MobileConnectionPath::Relay, direct_failed.is_some()));
                }
                Err(error) => {
                    let kind = CallFailureKind::from_net(&error);
                    timer.mark("relay failed");
                    crate::perf::log(&format!("relay failed: {error:?}"));
                    if direct_failed.is_some() || routes::peer_refused(&error) {
                        return Err(kind);
                    }
                    relay_failed = Some(kind);
                }
            },
        }
    }
}

/// A connection up to the app hello, how it was reached, and a relayed one's
/// observe token.
type Opened = (
    Connection,
    Option<Reached>,
    Option<ObserveToken>,
    Option<RelayDial>,
);

struct OpenedPath {
    connection: Connection,
    hello: Hello,
    path: MobileConnectionPath,
    /// How a direct path was reached.
    direct: Option<Reached>,
    /// Through the relay: its leg's observe token, for direct QUIC.
    token: Option<ObserveToken>,
    relay: Option<RelayDial>,
    direct_failed: bool,
}

async fn open(
    peer: &Peer,
    pin: PublicKey,
    search: RouteSearch<'_>,
    timer: &crate::perf::Timer,
    // Which relay this attempt starts at.
    attempt: usize,
    access: &mut Option<Arc<routes::AccountRelayAccess>>,
) -> Result<OpenedPath, CallFailureKind> {
    let ((connection, direct, token, relay), path, direct_failed) =
        race(peer, pin, search, timer, attempt, access).await?;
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
        path,
        direct,
        token,
        relay,
        direct_failed,
    })
}

#[cfg(test)]
mod race_tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    async fn after<T>(at: u64, value: Result<T, NetError>) -> Result<T, NetError> {
        time::sleep(Duration::from_millis(at)).await;
        value
    }

    async fn pick(
        direct: impl Future<Output = Result<&'static str, NetError>>,
        relay: impl Future<Output = Result<&'static str, NetError>>,
        head_start: u64,
    ) -> Result<(&'static str, MobileConnectionPath, bool), CallFailureKind> {
        let timer = crate::perf::Timer::start("connect test", "");
        first_path(direct, relay, Duration::from_millis(head_start), &timer).await
    }

    #[tokio::test(start_paused = true)]
    async fn a_direct_route_that_times_out_leaves_the_relay_to_connect() {
        let picked = pick(
            after(2000, Err(NetError::Timeout("TCP connect"))),
            after(900, Ok("relay")),
            300,
        )
        .await;
        assert_eq!(picked, Ok(("relay", MobileConnectionPath::Relay, false)));
        // The relay is slower than the direct timeout (a slow link): still the relay.
        let picked = pick(
            after(500, Err(NetError::Timeout("TCP connect"))),
            after(2500, Ok("relay")),
            300,
        )
        .await;
        assert_eq!(picked, Ok(("relay", MobileConnectionPath::Relay, true)));
    }

    #[tokio::test(start_paused = true)]
    async fn a_direct_route_wins_its_head_start_and_the_relay_is_never_dialled() {
        let dialled = AtomicBool::new(false);
        let relay = async {
            dialled.store(true, Ordering::SeqCst);
            Ok("relay")
        };
        let picked = pick(after(40, Ok("direct")), relay, 300).await;
        assert_eq!(picked, Ok(("direct", MobileConnectionPath::Direct, false)));
        assert!(!dialled.load(Ordering::SeqCst));
    }

    #[tokio::test(start_paused = true)]
    async fn a_direct_search_that_fails_fast_starts_the_relay_at_once() {
        let started = time::Instant::now();
        let picked = pick(
            after(20, Err(NetError::Timeout("TCP connect"))),
            after(100, Ok("relay")),
            300,
        )
        .await;
        assert_eq!(picked, Ok(("relay", MobileConnectionPath::Relay, true)));
        assert_eq!(started.elapsed(), Duration::from_millis(120));
    }

    #[tokio::test(start_paused = true)]
    async fn a_refusal_from_the_computer_is_not_routed_around() {
        // The computer answered and said it is busy.
        let picked = pick(
            after(100, Err(NetError::StreamLimit)),
            after(400, Ok("relay")),
            300,
        )
        .await;
        assert_eq!(picked, Err(CallFailureKind::Busy));
    }
}

#[cfg(test)]
mod fast_return_tests {
    use super::*;

    #[test]
    fn a_network_change_ends_fast_eligibility() {
        let mut fast = FastReturn::default();
        fast.arm(true);
        fast.network_changed();
        assert!(!fast.take(), "a fast punch on an unproven network");
        // On the same network, a return arms it again.
        fast.arm(true);
        assert!(fast.take());
        assert!(!fast.take(), "one fast punch per return");
    }

    #[test]
    fn a_return_re_arms_fast_for_a_kept_worker() {
        let mut fast = FastReturn::default();
        fast.arm(true);
        assert!(fast.take());
        // Away and back within the grace: the same worker, armed again.
        fast.arm(true);
        assert!(fast.take());
    }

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

    #[tokio::test(start_paused = true)]
    async fn blocked_udp_keeps_retrying_every_36_to_54_s() {
        let mut fast = FastReturn::default();
        fast.arm(true);
        let mut schedule = punch_schedule();
        let mut now = time::Instant::now();
        let quick = fast.take();
        let miss = PunchMiss::Failed("no QUIC within 1.5 s".into());
        fast.missed(quick, &mut schedule, &miss, now, 20);
        for round in 0..6 {
            let wait = schedule.due(now).expect("a next try") - now;
            assert!(
                (Duration::from_secs(36)..=Duration::from_secs(54)).contains(&wait),
                "round {round}: {wait:?}"
            );
            now += wait;
            let quick = fast.take();
            assert!(!quick);
            fast.missed(quick, &mut schedule, &miss, now, 20);
        }
        // Once QUIC lands, the usual schedule is back.
        fast.landed();
        let mut schedule = punch_schedule();
        fast.missed(false, &mut schedule, &miss, now, 20);
        assert!(schedule.due(now).unwrap() - now < Duration::from_secs(36));
    }

    #[test]
    fn a_drop_in_the_background_or_just_back_is_no_flap_and_keeps_its_reason() {
        // In the background, and 1 s after coming back.
        assert!(!counts_as_flap(None));
        assert!(!counts_as_flap(Some(Duration::from_secs(1))));
        assert!(counts_as_flap(Some(RETURN_SETTLE)));
        let why = "connection closed: the peer stopped answering";
        let note = quic_end_note(Duration::from_secs(84), "background", why, None, None);
        assert_eq!(
            note,
            format!("after 84 s, background: {why} | path=direct-quic lasted_ms=84000")
        );
        // A real flap appends its hold; the reason stays whole.
        let note = quic_end_note(
            Duration::from_secs(12),
            "foreground",
            why,
            Some(Duration::from_secs(60)),
            None,
        );
        assert_eq!(
            note,
            format!(
                "after 12 s, foreground: {why}; no punch for 60 s | path=direct-quic lasted_ms=12000"
            )
        );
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

    #[cfg(feature = "quic")]
    #[test]
    fn a_return_is_fast_only_where_quic_worked_on_this_network() {
        let flaps = crate::quic::QuicFlaps::default();
        let pin =
            mousse_net_core::identity::SoftwareKey::generate(&mut mousse_net_io::rng::os_rng())
                .public_key();
        assert!(!flaps.has_worked(&pin));
        flaps.worked_now(pin);
        assert!(flaps.has_worked(&pin));
        // A background drop sets no hold, so the next punch goes at once.
        assert!(flaps.held_off(&pin, time::Instant::now()).is_none());
        flaps.test_network(2);
        assert!(!flaps.has_worked(&pin));
    }

    #[tokio::test(start_paused = true)]
    async fn udp_answering_lands_on_quic_within_the_window() {
        let started = time::Instant::now();
        let got = fast_punch(async {
            time::sleep(Duration::from_millis(400)).await;
            Ok::<_, PunchMiss>("quic")
        })
        .await;
        assert_eq!(got.ok(), Some("quic"));
        assert!(started.elapsed() <= FAST_QUIC);
    }

    #[tokio::test(start_paused = true)]
    async fn udp_blocked_stays_on_the_relay_at_1_5_s_and_retries_quietly() {
        let started = time::Instant::now();
        let got: Result<(), _> = fast_punch(std::future::pending()).await;
        assert!(matches!(got, Err(PunchMiss::Failed(_))));
        assert_eq!(started.elapsed(), FAST_QUIC);
        // The next tries come 30 to 60 s apart, whatever the spread.
        for random in [0, 20, 40, u64::MAX] {
            let now = time::Instant::now();
            let mut schedule = punch_schedule();
            after_fast_miss(&mut schedule, now, random);
            let wait = schedule.due(now).expect("a next try") - now;
            assert!(
                (Duration::from_secs(30)..=Duration::from_secs(60)).contains(&wait),
                "{wait:?}"
            );
        }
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
            let opened: Result<(), _> = within_open(std::future::pending()).await;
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
        assert_eq!(within_open(slow).await, Err(CallFailureKind::Offline));
        assert_eq!(started.elapsed(), OPEN_WITHIN);
        // One that answers in time is kept.
        assert_eq!(
            within_open(async { Ok::<_, CallFailureKind>(7) }).await,
            Ok(7)
        );
    }

    #[tokio::test(start_paused = true)]
    async fn with_direct_held_a_silent_relay_leaves_time_for_direct() {
        let started = time::Instant::now();
        let opened = within_open(async {
            let relay = relay_first(std::future::pending::<Result<&str, ()>>()).await;
            assert!(relay.is_none());
            time::sleep(Duration::from_millis(500)).await;
            Ok::<_, CallFailureKind>("direct")
        })
        .await;
        assert_eq!(opened, Ok("direct"));
        assert!(started.elapsed() < OPEN_WITHIN);
        assert!(OPEN_WITHIN - HELD_RELAY_WITHIN >= Duration::from_secs(2));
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

    #[test]
    fn cached_direct_routes_do_not_authorize_dials() {
        let mut peer = record(1);
        peer.last_route = Some("wss://removed.example/mousse-net/1".into());
        let learned = LocalRoute::parse("wss://learned.example/mousse-net/1").unwrap();
        let allowed = LocalRoute::parse(&peer.routes[0]).unwrap();
        assert_eq!(candidates(&peer, Some(&learned)), [allowed]);
    }

    #[test]
    fn a_new_pairing_of_the_same_computer_restarts_its_worker() {
        assert!(same_record(&record(1), &record(1)));
        assert!(!same_record(&record(1), &record(2)));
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
