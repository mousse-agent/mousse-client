use crate::{
    direct::{
        self, direct_search, LanFinder, LocalNetworkBrowser, LocalNetworkOutcome, MobileDirectKind,
        MobileDirectProblem, Probes, RELAY_SWITCH_MARGIN,
    },
    pairing::{hello, runtime},
    quic::{
        after_miss, punch_schedule, punches_for, DirectQuic, PunchMiss, PunchSchedule,
        PUNCH_SWITCH_MARGIN, PUNCH_WITHIN,
    },
    CallFailureKind, ComputerStatus, ComputerStatusKind, MobileIdentity, PairingError,
};
use mousse_net_core::ConnectionId;
use mousse_net_core::{identity::PublicKey, relay_endpoint::RelayEndpoint, ErrorCode};
use mousse_net_io::{
    caller::Caller,
    pipe::{AddrPolicy, LocalRoute, Route, RouteKind},
    relay::ObserveToken,
    store::PeerRecord,
    upgrade::{direct_wins, round_trip},
    CloseReason, Connection, Limits, NetError, Reached, RouteClass, SystemClock,
};
use mousse_plus_client::account_client::{ComputerAccess, DialError};
use std::{
    collections::BTreeMap,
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
        Self {
            transport: Arc::new(transport),
            minor,
            busy: watch::channel(0).0,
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

    pub(crate) fn id(&self) -> ConnectionId {
        self.transport.id()
    }
}

/// A computer's connection state or path changed: for the pipe's `CONN_STATE`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ConnEvent {
    pub identity: String,
    /// `None` once the computer is no longer paired.
    pub kind: Option<ComputerStatusKind>,
    pub path: Option<MobileConnectionPath>,
    pub connection: Option<ConnectionId>,
}

fn event_of(identity: &str, link: &Link) -> ConnEvent {
    ConnEvent {
        identity: identity.to_owned(),
        kind: Some(link.kind),
        path: link.path,
        connection: link.connection.as_ref().map(|app| app.id()),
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

/// The speed log's note for a QUIC path that ended: the full close reason, then
/// any hold it earned.
fn quic_end_note(lasted: Duration, state: &str, why: &str, hold: Option<Duration>) -> String {
    let mut note = format!("after {} s, {state}: {why}", lasted.as_secs());
    if let Some(hold) = hold {
        note.push_str(&format!("; no punch for {} s", hold.as_secs()));
    }
    note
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
    path: Option<MobileConnectionPath>,
    connect_ms: Option<u32>,
    direct_failed: bool,
    direct_kind: Option<MobileDirectKind>,
    changed_at_ms: Option<u64>,
    change: Option<MobilePathChange>,
    direct_problem: Option<MobileDirectProblem>,
}

impl Link {
    fn down(kind: ComputerStatusKind) -> Self {
        Self {
            kind,
            connection: None,
            path: None,
            connect_ms: None,
            direct_failed: false,
            direct_kind: None,
            changed_at_ms: None,
            change: None,
            direct_problem: None,
        }
    }
}

fn unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_millis() as u64)
}

struct Worker {
    record: PeerRecord,
    /// An account computer (reached through the Plus account), not a paired one.
    account: bool,
    /// An account computer's: the role it gave this phone, as its app hello said it.
    said: Option<watch::Sender<Option<SaidRole>>>,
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
            Box<dyn Future<Output = Result<Arc<dyn AccountReach>, DialError>> + Send>,
        > + Send
        + Sync,
>;

/// A relay dial of an account computer: its connection, and the leg's observe token.
type AccountDialed = Result<(Connection, Option<ObserveToken>), DialError>;

/// How an account computer is reached through its relay: what its account gives
/// (`ComputerAccess`), or a stand-in in tests.
pub(crate) trait AccountReach: Send + Sync {
    /// Whether it may still be used: the account still names the computer and its
    /// list has not run out.
    fn usable(&self) -> Result<(), DialError>;
    /// Dial the computer through its relay as `caller`, within `within`, starting
    /// at relay `attempt`; with `observe`, the leg's observe token for direct QUIC.
    fn dial<'a>(
        &'a self,
        caller: &'a Caller,
        within: Duration,
        observe: bool,
        attempt: usize,
    ) -> std::pin::Pin<Box<dyn Future<Output = AccountDialed> + Send + 'a>>;
}

impl AccountReach for ComputerAccess {
    fn usable(&self) -> Result<(), DialError> {
        ComputerAccess::usable(self)
    }

    fn dial<'a>(
        &'a self,
        caller: &'a Caller,
        within: Duration,
        observe: bool,
        attempt: usize,
    ) -> std::pin::Pin<Box<dyn Future<Output = AccountDialed> + Send + 'a>> {
        Box::pin(crate::routes::dial_account(
            self, caller, within, observe, attempt,
        ))
    }
}

/// The role an account computer gives this phone, as the app hello on one of its
/// connections said it. The engine learns no role for an account grant (only a
/// pairing names one), so it holds for that connection only.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SaidRole {
    /// The connection the app hello ran on.
    connection: ConnectionId,
    role: String,
}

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
    statuses: watch::Sender<SessionStatuses>,
    events: broadcast::Sender<ConnEvent>,
}

impl Book {
    fn publish(&self, state: &State) {
        let computers = state
            .workers
            .values()
            .map(|worker| ComputerStatus {
                identity: worker.record.identity.clone(),
                name: worker.record.name.clone(),
                kind: worker.link.borrow().kind,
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

    /// The same statuses under a new revision: a path moved, so readers whose
    /// streams ended with the old path open them again now.
    fn nudge(&self) {
        self.statuses.send_modify(|status| status.revision += 1);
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
        let (statuses, _) = watch::channel(SessionStatuses::default());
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

    /// The app hello on an account computer's connection said the role that computer
    /// gives this phone. It holds for the connection the worker has now: direct
    /// QUIC offers go over that connection only once it says `owner`.
    pub(crate) fn account_role(&self, identity: &str, role: String) {
        say_role(&self.book, identity, role);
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
        let Some(peer) = peers.iter().find(|peer| peer.identity == computer) else {
            return Vec::new();
        };
        let hosted = mousse_net_io::store::identity_from_hex(&computer)
            .map(|pin| self.identity.relay().manifest_hosts(&pin))
            .unwrap_or_default();
        reaches_of(peer, &hosted)
    }

    pub fn statuses(&self) -> SessionStatuses {
        self.book.statuses.borrow().clone()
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
            .map(|status| status.clone())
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

    pub(crate) fn status_receiver(&self) -> watch::Receiver<SessionStatuses> {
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
    pub(crate) async fn connection_for(
        &self,
        identity: &str,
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
        Ok(peers) => peers,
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
    let paired_ids: std::collections::BTreeSet<String> =
        peers.iter().map(|peer| peer.identity.clone()).collect();
    let rt = runtime()?;
    let accounts = state.accounts.clone();
    state.workers.retain(|id, worker| {
        let paired = peers.iter().any(|peer| peer.identity == *id);
        let wanted = if worker.account {
            !paired && accounts.contains_key(id)
        } else {
            peers
                .iter()
                .any(|peer| peer.identity == *id && same_record(peer, &worker.record))
        };
        let keep = wanted && state.foreground != worker.refresh.is_closed();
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
    for record in peers {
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
                    link: link.clone(),
                    book: book.clone(),
                    account: None,
                },
                signal,
                kicks,
            ));
        }
        state.workers.insert(
            record.identity.clone(),
            Worker {
                record,
                account: false,
                said: None,
                refresh,
                kick,
                link,
            },
        );
    }
    for (id, computer) in accounts {
        if state.workers.contains_key(&id) || paired_ids.contains(&id) {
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
        let record = account_record(&id, &computer.name);
        let (said, roles) = watch::channel(None);
        if state.foreground {
            rt.spawn(run_account_peer(
                AccountPeer {
                    peer: Peer {
                        caller: caller.clone(),
                        identity: identity.clone(),
                        finder: finder.clone(),
                        quic: quic.clone(),
                        name: name.to_owned(),
                        record: record.clone(),
                        link: link.clone(),
                        book: book.clone(),
                        account: Some(roles),
                    },
                    access: computer.access.clone(),
                },
                signal,
                kicks,
            ));
        }
        state.workers.insert(
            id,
            Worker {
                record,
                account: true,
                said: Some(said),
                refresh,
                kick,
                link,
            },
        );
    }
    book.publish(state);
    Ok(())
}

/// The role shown in an account computer's record, which is never saved. The
/// worker goes by [`Peer::account`], never by this: a pairing may name any role.
const ACCOUNT_ROLE: &str = "account";

/// An account computer's record, for its worker: no saved routes or addresses
/// (the account gives its relay routes; a LAN browse and direct QUIC find the rest).
fn account_record(identity: &str, name: &str) -> PeerRecord {
    PeerRecord {
        name: name.to_owned(),
        identity: identity.to_owned(),
        role: ACCOUNT_ROLE.into(),
        routes: Vec::new(),
        last_route: None,
        addresses: Vec::new(),
        offered: Vec::new(),
        paired_at: 0,
    }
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
    let mut routes: Vec<LocalRoute> = learned.into_iter().cloned().collect();
    for hint in record
        .last_route
        .iter()
        .chain(&record.addresses)
        .chain(&record.routes)
    {
        if let Ok(route) = Route::parse(hint) {
            if let Some(route) = LocalRoute::from_route(route) {
                if !routes.contains(&route) {
                    routes.push(route);
                }
            }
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
    link: watch::Sender<Link>,
    book: Arc<Book>,
    /// Set for an account computer (reached through the Plus account, no pairing):
    /// the role it gave this phone, once the app hello on a connection said it.
    account: Option<watch::Receiver<Option<SaidRole>>>,
}

impl Peer {
    fn foreground(&self) -> bool {
        self.book.state.lock().unwrap().foreground
    }

    /// Reached through the Plus account, with no pairing: nothing of it is saved
    /// here, and its relay routes and caller key come from the account.
    fn is_account(&self) -> bool {
        self.account.is_some()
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
        // An account computer has no saved record: the route is kept for this session.
        if self.is_account() {
            return;
        }
        let (identity, pin, route) = (self.identity.clone(), *pin, route.uri());
        // Written under the peers file's lock, off the runtime's threads.
        tokio::task::spawn_blocking(move || {
            let _ = identity.peers().note_route(&pin, route);
        });
    }
}

/// The connection a worker holds now.
struct Live {
    app: Arc<AppConnection>,
    path: MobileConnectionPath,
    /// A direct path that is a punched QUIC path.
    quic: bool,
    since: time::Instant,
}

/// A direct path found from the relay (or from a QUIC path), live and through the
/// app hello, waiting for [`hand_over`].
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
    // The path that worked last, until the network changes.
    let mut last_path = None;
    let mut trying_since = time::Instant::now();
    // The direct route that worked last in this session.
    let mut learned: Option<LocalRoute> = None;
    let mut ahead = ahead_for(&peer, &pin);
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
            network_changed(&mut ahead);
        }
        // Nothing dials in the background; on return, a fresh attempt.
        if !peer.foreground() {
            match until_foreground(|| peer.foreground(), &mut kick, &mut signal).await {
                Err(()) => return,
                Ok(changed) => {
                    retry = Duration::from_secs(1);
                    trying_since = time::Instant::now();
                    back_in_foreground(&peer, &pin, &mut ahead, changed);
                    if changed {
                        last_path = None;
                        why = MobilePathChange::NetworkChanged;
                    }
                }
            }
        }
        update(book, link, Link::down(Connecting));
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
            result = within_open(open(&peer, pin, last_path, held, learned.as_ref(), &timer, {
                attempts += 1;
                attempts - 1
            })) => result,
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
                let mut live = Live {
                    app: Arc::new(AppConnection::new(opened.connection, opened.hello)),
                    path: opened.path,
                    quic: false,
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
                        path: Some(opened.path),
                        connect_ms: Some(connect_ms),
                        direct_failed: opened.direct_failed,
                        direct_kind: opened
                            .direct
                            .as_ref()
                            .map(|reached| MobileDirectKind::of(reached.class)),
                        changed_at_ms: Some(unix_ms()),
                        change: Some(why),
                        direct_problem: relayed.then(|| looking(&ahead, now)),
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
                            direct_ended(&peer, pin, &live, &reason, &mut ahead);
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
        update(
            book,
            link,
            Link::down(if quiet { Connecting } else { kind }),
        );
        if std::mem::take(&mut at_once) && quiet {
            continue;
        }
        tokio::select! {
            wake = signal.changed() => {
                if wake.is_err() { return; }
                retry = Duration::from_secs(1);
                last_path = None;
                trying_since = time::Instant::now();
                why = MobilePathChange::NetworkChanged;
            }
            _ = time::sleep(if quiet { QUIET_RETRY } else { retry }), if kind == Offline && foreground => {
                if !quiet {
                    retry = (retry * 2).min(RETRY_MAX);
                }
            }
        }
    }
}

/// A direct path ended: back through the relay at once, and do not come straight
/// back to a direct path that keeps dropping.
fn direct_ended(peer: &Peer, pin: PublicKey, live: &Live, reason: &CloseReason, ahead: &mut Ahead) {
    let lasted = live.since.elapsed();
    if !live.quic {
        ahead.probes.direct_ended(time::Instant::now(), lasted);
        return;
    }
    // Diagnostics: why a QUIC path ended, how long it lasted, and whether the app
    // was on screen.
    let state = if !peer.quic.on() {
        "off"
    } else if peer.foreground() {
        "foreground"
    } else {
        "background"
    };
    let why = live.app.transport.closed_error(reason.clone());
    // Not when the background or the switch closed it, nor just after coming back
    // (a socket frozen while away).
    let hold = if state == "foreground" && counts_as_flap(peer.foreground_for()) {
        peer.quic.flaps.down(pin, lasted)
    } else {
        None
    };
    record_quic_end(
        &peer.record.identity,
        &quic_end_note(lasted, state, &why.to_string(), hold),
    );
    // Back on the relay, the same network: punch again at once.
    if state == "foreground" && hold.is_none() {
        punches_now(ahead, peer.quic.flaps.has_worked(&pin));
    }
}

/// What looking for a better path starts with, for a computer whose worker starts.
fn ahead_for(peer: &Peer, pin: &PublicKey) -> Ahead {
    Ahead {
        probes: Probes::new(time::Instant::now()),
        punches: punch_schedule(),
        // A worker started on return to a network where QUIC worked.
        fast: FastReturn {
            armed: peer.quic.flaps.has_worked(pin),
            quiet: false,
        },
    }
}

/// The network changed: a hold earned on the last network does not carry over, and
/// probes and punches start over.
fn network_changed(ahead: &mut Ahead) {
    ahead.probes.clear_hold();
    ahead.probes.network_changed(time::Instant::now());
    ahead.punches.rearm(0);
    ahead.fast.network_changed();
}

/// Back in the foreground after a wait there: punches start over, fast again where
/// QUIC worked on this network.
fn back_in_foreground(peer: &Peer, pin: &PublicKey, ahead: &mut Ahead, network_changed: bool) {
    ahead.punches.rearm(0);
    if network_changed {
        ahead.probes.clear_hold();
        ahead.fast.network_changed();
    } else {
        ahead.fast.arm(peer.quic.flaps.has_worked(pin));
    }
}

/// What a relayed path shows while a direct one is looked for.
fn looking(ahead: &Ahead, now: time::Instant) -> MobileDirectProblem {
    if ahead.probes.holding(now) {
        MobileDirectProblem::Unstable
    } else {
        MobileDirectProblem::Looking
    }
}

/// An account computer's session: what its worker needs. It runs on a [`Peer`]
/// like a paired computer's, so it moves off the relay the same way.
struct AccountPeer {
    peer: Peer,
    access: AccountAccess,
}

/// How long one dial of an account computer may take: its join-proof wait (up
/// to 10 s) comes before an `AWAITING_APPROVAL`, so more than a paired dial.
const ACCOUNT_DIAL_WITHIN: Duration = Duration::from_secs(20);
/// While the owner has not allowed this phone yet: dial again this often.
pub(crate) const AWAITING_RETRY: Duration = Duration::from_secs(4);
/// Refused (blocked, or no longer allowed): dial again this seldom, so an
/// owner who changes their mind is noticed.
const REFUSED_RETRY: Duration = Duration::from_secs(30);
/// Offline or unreachable: the first wait, doubled up to [`OFFLINE_RETRY_MAX`].
const OFFLINE_RETRY_FIRST: Duration = Duration::from_secs(2);
/// A blocked phone looks offline at the relay, by design: past a few tries
/// the dials thin out to one every two minutes (a retry ask still comes at once).
const OFFLINE_RETRY_MAX: Duration = Duration::from_secs(120);

/// What a failed dial of an account computer shows, how long to wait before the
/// next one, and whether to read its access again first.
pub(crate) fn after_account_dial(
    error: &DialError,
    offline_wait: Duration,
) -> (ComputerStatusKind, Duration, bool) {
    use ComputerStatusKind::*;
    match error {
        DialError::AwaitingApproval => (AwaitingApproval, AWAITING_RETRY, false),
        // The owner answered while this dial waited: the next one gets it.
        DialError::Cancelled => (Connecting, Duration::from_millis(500), false),
        DialError::NotAuthorized | DialError::RelayRemoved => (AccessDenied, REFUSED_RETRY, true),
        DialError::UpdateNeeded => (UpdateNeeded, REFUSED_RETRY, false),
        // Offline, not listed at its relay, no relay, a limit: what the routes
        // say may change, so they are read again.
        _ => (Offline, offline_wait, true),
    }
}

/// Whether a new try at an account computer shows `connecting`: only before
/// its first answer and after a connection ended. Waiting for Allow, offline
/// and refused stay as they are while it is dialled again.
pub(crate) fn shows_connecting_on_retry(kind: ComputerStatusKind) -> bool {
    matches!(
        kind,
        ComputerStatusKind::Connecting | ComputerStatusKind::Online
    )
}

/// Keep a session with one account computer: dial it through its relay with
/// what the account gives, and dial again while its owner has not allowed this
/// phone, after a refusal (seldom) or while it is offline (backing off). Once
/// through, it looks for a direct path as a paired computer's session does (a
/// punched QUIC path through the relay's observe token, or a LAN or direct route)
/// and moves to it, and goes back through the relay at once when that path ends.
/// Nothing dials in the background.
async fn run_account_peer(
    account: AccountPeer,
    mut signal: watch::Receiver<()>,
    mut kick: watch::Receiver<u64>,
) {
    use ComputerStatusKind::*;
    let peer = &account.peer;
    let (book, link) = (&peer.book, &peer.link);
    let Ok(pin) = mousse_net_io::store::identity_from_hex(&peer.record.identity) else {
        update(book, link, Link::down(Offline));
        return;
    };
    let mut access: Option<Arc<dyn AccountReach>> = None;
    let mut offline_wait = OFFLINE_RETRY_FIRST;
    // The direct route that worked last in this session.
    let mut learned: Option<LocalRoute> = None;
    let mut ahead = ahead_for(peer, &pin);
    let mut why = MobilePathChange::Connected;
    // Connect attempts so far: each starts at the next relay.
    let mut attempts: usize = 0;
    loop {
        if signal.has_changed().is_err() {
            return;
        }
        signal.borrow_and_update();
        if why == MobilePathChange::NetworkChanged {
            network_changed(&mut ahead);
        }
        if !peer.foreground() {
            match until_foreground(|| peer.foreground(), &mut kick, &mut signal).await {
                Err(()) => return,
                Ok(changed) => {
                    back_in_foreground(peer, &pin, &mut ahead, changed);
                    if changed {
                        why = MobilePathChange::NetworkChanged;
                    }
                }
            }
        }
        // A computer that already answered (waiting for Allow, offline, refused)
        // keeps saying so while it is dialled again, instead of flickering back
        // to connecting on every try.
        if shows_connecting_on_retry(link.borrow().kind) {
            update(book, link, Link::down(Connecting));
        }
        let started = time::Instant::now();
        let attempt = attempts;
        attempts += 1;
        let dialed = async {
            if access.as_ref().is_none_or(|a| a.usable().is_err()) {
                access = Some((account.access)(pin).await?);
                // The app may have gone away while the account was read: no
                // dial starts in the background.
                if !peer.foreground() {
                    return Ok(None);
                }
            }
            let reach = access.as_ref().expect("read just above");
            // With direct QUIC on, the relay leg's observe token comes too.
            let (connection, token) = reach
                .dial(
                    &peer.caller,
                    ACCOUNT_DIAL_WITHIN,
                    peer.quic.observe(),
                    attempt,
                )
                .await?;
            let minor = hello::exchange(&connection, &peer.name)
                .await
                .map_err(|e| DialError::Failed(format!("hello: {e:?}")))?;
            if peer.caller.is_reopening(&connection) {
                peer.caller
                    .reopened(&connection)
                    .map_err(|e| DialError::Failed(format!("reopen: {e}")))?;
            }
            Ok::<_, DialError>(Some((connection, minor, token)))
        };
        let dialed = tokio::select! {
            biased;
            wake = signal.changed() => {
                if wake.is_err() { return; }
                why = MobilePathChange::NetworkChanged;
                continue;
            }
            dialed = dialed => dialed,
        };
        match dialed {
            // Back to the top: it waits for the foreground.
            Ok(None) => continue,
            Ok(Some((connection, minor, token))) => {
                offline_wait = OFFLINE_RETRY_FIRST;
                let connect_ms = started.elapsed().as_millis().min(u32::MAX as u128) as u32;
                crate::perf::record(
                    "account connect",
                    &crate::perf::short(&peer.record.identity),
                    &peer.record.identity,
                    "online",
                    None,
                );
                let now = time::Instant::now();
                ahead.probes.start(now);
                let mut live = Live {
                    app: Arc::new(AppConnection::new(connection, minor)),
                    path: MobileConnectionPath::Relay,
                    quic: false,
                    since: now,
                };
                // Direct QUIC observes this phone's public address through it.
                peer.quic.set_token(&live.app.transport, token);
                update(
                    book,
                    link,
                    Link {
                        kind: Online,
                        connection: Some(live.app.clone()),
                        path: Some(MobileConnectionPath::Relay),
                        connect_ms: Some(connect_ms),
                        direct_failed: false,
                        direct_kind: None,
                        changed_at_ms: Some(unix_ms()),
                        change: Some(why),
                        direct_problem: Some(looking(&ahead, now)),
                    },
                );
                let ended = online(
                    peer,
                    pin,
                    &mut live,
                    &mut signal,
                    &mut kick,
                    &mut ahead,
                    &mut learned,
                )
                .await;
                match ended {
                    Ended::Wake(true) => return,
                    // `online` already shows it connecting.
                    Ended::Wake(false) => why = MobilePathChange::NetworkChanged,
                    Ended::Closed(reason) => {
                        why = MobilePathChange::Connected;
                        if live.path == MobileConnectionPath::Direct {
                            direct_ended(peer, pin, &live, &reason, &mut ahead);
                            why = MobilePathChange::DirectLost;
                        }
                        // Through the relay again at once.
                        update(book, link, Link::down(Connecting));
                    }
                }
            }
            Err(error) => {
                let (kind, wait, read_again) = after_account_dial(&error, offline_wait);
                if read_again {
                    access = None;
                }
                if kind == Offline {
                    offline_wait = (offline_wait * 2).min(OFFLINE_RETRY_MAX);
                }
                crate::perf::record(
                    "account dial",
                    &crate::perf::short(&peer.record.identity),
                    &peer.record.identity,
                    &error.to_string(),
                    None,
                );
                update(book, link, Link::down(kind));
                // A retry ask (network change, back on screen, Try again) ends the wait.
                tokio::select! {
                    _ = time::sleep(wait) => {}
                    changed = signal.changed() => {
                        if changed.is_err() { return; }
                        why = MobilePathChange::NetworkChanged;
                    }
                    changed = kick.changed() => if changed.is_err() { return; },
                }
            }
        }
    }
}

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
        // On a QUIC path, only a path on the same network takes over.
        let on_quic = live.path == MobileConnectionPath::Direct && live.quic;
        let moved = tokio::select! {
            biased;
            wake = signal.changed() => {
                connection.close(ErrorCode::Cancelled);
                update(&peer.book, &peer.link, Link::down(ComputerStatusKind::Connecting));
                return Ended::Wake(wake.is_err());
            }
            reason = connection.closed() => return Ended::Closed(reason),
            _ = async {
                // A pairing's: an account computer's manifest and caller key come from
                // the account, and it refuses `mousse-keys`.
                if !peer.is_account() {
                    tokio::join!(relay.receive_manifests(&connection), relay.exchange_key(&connection));
                }
                std::future::pending::<()>().await;
            } => unreachable!(),
            moved = async {
                if !relayed && !on_quic {
                    return std::future::pending().await;
                }
                upgrade(peer, pin, &connection, kick, probes, learned.as_ref(), on_quic).await
            } => moved,
            moved = async {
                if !relayed {
                    return std::future::pending().await;
                }
                punch(peer, pin, &connection, &mut punch_kick, punches, fast).await
            } => moved,
        };
        let (connection, hello, via) = moved;
        let app = Arc::new(AppConnection::new(connection, hello));
        let old = std::mem::replace(&mut live.app, app.clone());
        live.path = MobileConnectionPath::Direct;
        live.since = time::Instant::now();
        let direct_kind = match &via {
            Via::Route(reached) => {
                live.quic = false;
                *learned = Some(reached.route.clone());
                peer.note(&pin, &reached.route);
                MobileDirectKind::of(reached.class)
            }
            // A punched address is never kept as a route.
            Via::Quic => {
                live.quic = true;
                peer.quic.flaps.worked_now(pin);
                probes.on_quic();
                MobileDirectKind::Quic
            }
        };
        // New calls go to the direct path from now on.
        amend(&peer.book, &peer.link, |link| {
            link.connection = Some(app.clone());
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
        tokio::spawn(hand_over(peer.caller.clone(), old, app, peer.book.clone()));
    }
}

/// Calls that took the old path just before the move are counted after this.
const HAND_OVER_SETTLE: Duration = Duration::from_millis(200);
/// The longest a move waits for calls on the old path to finish. Calls still
/// running then end with it: a read is read again, a write reports that it may
/// have happened and is never sent twice.
const HAND_OVER_MAX: Duration = Duration::from_secs(20);

/// Finish a move from `old` to `new`: let the calls on `old` finish, then make `new`
/// the computer's path; `old` closes with `PATH_REPLACED`, and readers whose streams
/// ran on it open them again on `new` from their cursors.
async fn hand_over(
    caller: Arc<Caller>,
    old: Arc<AppConnection>,
    new: Arc<AppConnection>,
    book: Arc<Book>,
) {
    let new_ended = tokio::select! {
        _ = async {
            time::sleep(HAND_OVER_SETTLE).await;
            old.idle(HAND_OVER_MAX).await;
        } => false,
        _ = new.transport.closed() => true,
    };
    if new_ended || new.transport.is_closing() {
        // The direct path ended during the move (it dropped, the network changed or
        // the worker stopped): the worker connects again, and the relayed path,
        // which no link holds any more, ends now rather than linger.
        old.transport.close(ErrorCode::Cancelled);
    } else if caller.is_reopening(&new.transport) {
        let _ = caller.reopened(&new.transport);
    } else {
        old.transport.close(ErrorCode::PathReplaced);
    }
    book.nudge();
}

/// Probe the computer's direct paths on [`Probes`]' schedule until one can take
/// over from `current` (the relayed path, or with `lan_only` a QUIC path): live,
/// authorized, the app hello done, a candidate path waiting for [`hand_over`].
async fn upgrade(
    peer: &Peer,
    pin: PublicKey,
    current: &Connection,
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
            _ = async {
                match probes.due() {
                    Some(due) => time::sleep_until(due).await,
                    None => std::future::pending().await,
                }
            } => {}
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
        match probe(peer, pin, current, learned, lan_only, &timer).await {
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
    current: &Connection,
    learned: Option<&LocalRoute>,
    lan_only: bool,
    timer: &crate::perf::Timer,
) -> Result<(Connection, Hello, Reached), Miss> {
    let caller = &peer.caller;
    let Some(_turn) = caller.try_path_turn(&pin) else {
        return Err(Miss::Busy);
    };
    let policy = caller.addr_policy();
    let (mut search, seen) = direct_search(candidates(&peer.record, learned), policy, &peer.finder);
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
    if reached.class != RouteClass::Lan {
        if lan_only {
            connection.close(ErrorCode::NoError);
            return Err(Miss::Problem(MobileDirectProblem::NoAnswer, false));
        }
        let direct = round_trip(&connection, COMPARE_PING).await;
        let through = round_trip(current, COMPARE_PING).await;
        if !direct_wins(direct, through, RELAY_SWITCH_MARGIN) {
            connection.close(ErrorCode::NoError);
            return Err(Miss::Problem(MobileDirectProblem::RelayFaster, false));
        }
    }
    Ok((connection, hello, reached))
}

/// Punch to the computer on the [`PunchSchedule`] while `relayed` carries it, until
/// a QUIC path can take over: live, authorized, the app hello done, not slower
/// than the relay by more than [`PUNCH_SWITCH_MARGIN`]. Only with direct QUIC on,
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
    // An offer carries this phone's addresses: it goes only to a computer where this
    // phone's grant is `owner` (mousse-net spec/privacy.md). A paired computer named
    // the role at pairing; an account computer says it in the app hello on this
    // connection, and nothing is offered until it has.
    if peer.account.is_none() && !punches_for(&peer.record.role) {
        return std::future::pending().await;
    }
    let mut said = peer.account.clone();
    // Live: the computer's `HELLO` came back on the relayed session.
    if relayed.hello_minor().await.is_none() {
        return std::future::pending().await;
    }
    loop {
        let now = time::Instant::now();
        let may = peer.quic.may_punch() && peer.foreground() && offers_to(said.as_ref(), relayed);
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
                // An account computer said this phone's role: look again.
                _ = role_said(&mut said) => {}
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
            fast_punch(punch_once(peer, pin, relayed, true)).await
        } else {
            punch_once(peer, pin, relayed, false).await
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
                fast.landed();
                // Once it falls back, the next attempt may go at once, within this
                // network's attempts (as on the desktop).
                schedule.moved();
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

/// An account computer's app hello said `role`: it holds for the connection its
/// worker has now.
fn say_role(book: &Book, identity: &str, role: String) {
    let state = book.state.lock().unwrap();
    let Some(worker) = state.workers.get(identity) else {
        return;
    };
    let connection = worker.link.borrow().connection.as_ref().map(|app| app.id());
    if let (Some(said), Some(connection)) = (&worker.said, connection) {
        said.send_replace(Some(SaidRole { connection, role }));
    }
}

/// Whether a punch over `relayed` may offer this phone's addresses: always for a
/// paired computer that got this far (its pairing named `owner`); for an account
/// computer, once the app hello on `relayed` said `owner`.
fn offers_to(said: Option<&watch::Receiver<Option<SaidRole>>>, relayed: &Connection) -> bool {
    said.is_none_or(|said| {
        said.borrow()
            .as_ref()
            .is_some_and(|said| said.connection == relayed.id() && punches_for(&said.role))
    })
}

/// Until an account computer says a role again; never for a paired computer.
async fn role_said(said: &mut Option<watch::Receiver<Option<SaidRole>>>) {
    let said_again = match said {
        Some(said) => said.changed().await.is_ok(),
        None => false,
    };
    if !said_again {
        std::future::pending::<()>().await;
    }
}

/// One punch over `relayed`, then the app hello and the round-trip comparison on
/// the QUIC path. UDP that is blocked ends inside the punch's own deadline; the
/// relayed session is not touched meanwhile.
async fn punch_once(
    peer: &Peer,
    pin: PublicKey,
    relayed: &Connection,
    fast: bool,
) -> Result<Found, PunchMiss> {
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
    if fast {
        // QUIC already worked on this network: no ping race on return.
        return Ok((connection, hello, Via::Quic));
    }
    let direct = round_trip(&connection, COMPARE_PING).await;
    let through = round_trip(relayed, COMPARE_PING).await;
    if !direct_wins(direct, through, PUNCH_SWITCH_MARGIN) {
        connection.close(ErrorCode::NoError);
        return Err(PunchMiss::Failed(format!(
            "relay faster: QUIC {direct:?}, relay {through:?}"
        )));
    }
    Ok((connection, hello, Via::Quic))
}

/// Search the computer's direct routes and, after a short head start, its relay
/// at the same time; the first to connect is used. A direct route on the same
/// network wins its head start; on mobile data, where saved LAN addresses never
/// answer, the relay no longer waits for every direct try to time out. When the
/// relay worked last and the network has not changed, it starts at once.
async fn race(
    peer: &Peer,
    pin: PublicKey,
    last: Option<MobileConnectionPath>,
    held: bool,
    learned: Option<&LocalRoute>,
    timer: &crate::perf::Timer,
    // Which relay this attempt starts at.
    attempt: usize,
) -> Result<(Opened, MobileConnectionPath, bool), CallFailureKind> {
    let caller = &peer.caller;
    let observe = peer.quic.observe();
    if held {
        // The direct path kept dropping: the relay alone first, leaving time in
        // the attempt for the direct search if it does not answer.
        if let Some((connection, token)) = relay_first(peer.identity.relay().reconnect(
            caller,
            pin,
            &peer.record.routes,
            observe,
            attempt,
        ))
        .await
        {
            timer.note("relay, direct held");
            return Ok((
                (connection, None, token),
                MobileConnectionPath::Relay,
                false,
            ));
        }
    }
    let head_start = if last == Some(MobileConnectionPath::Relay) {
        Duration::ZERO
    } else {
        DIRECT_HEAD_START
    };
    let (search, _) = direct_search(
        candidates(&peer.record, learned),
        caller.addr_policy(),
        &peer.finder,
    );
    first_path(
        async {
            caller
                .search(search, pin)
                .await
                .map(|(connection, reached)| (connection, Some(reached), None))
        },
        async {
            peer.identity
                .relay()
                .reconnect(caller, pin, &peer.record.routes, observe, attempt)
                .await
                .map(|(connection, token)| (connection, None, token))
        },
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
                    if matches!(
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
                    // Both failed: the relay's reason, as before.
                    if direct_failed.is_some() {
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
type Opened = (Connection, Option<Reached>, Option<ObserveToken>);

struct OpenedPath {
    connection: Connection,
    hello: Hello,
    path: MobileConnectionPath,
    /// How a direct path was reached.
    direct: Option<Reached>,
    /// Through the relay: its leg's observe token, for direct QUIC.
    token: Option<ObserveToken>,
    direct_failed: bool,
}

async fn open(
    peer: &Peer,
    pin: PublicKey,
    last: Option<MobileConnectionPath>,
    held: bool,
    learned: Option<&LocalRoute>,
    timer: &crate::perf::Timer,
    // Which relay this attempt starts at.
    attempt: usize,
) -> Result<OpenedPath, CallFailureKind> {
    let ((connection, direct, token), path, direct_failed) =
        race(peer, pin, last, held, learned, timer, attempt).await?;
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
        );
        assert!(note.len() > 48);
        record_quic_end(&identity, &note);
        let span = crate::perf::perf_spans()
            .into_iter()
            .rev()
            .find(|span| span.action == "quic end" && span.key == crate::perf::short(&identity))
            .expect("a quic end row");
        assert_eq!(span.note.as_deref(), Some(note.as_str()));
        assert!(note.ends_with("; no punch for 60 s"));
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
        let note = quic_end_note(Duration::from_secs(84), "background", why, None);
        assert_eq!(note, format!("after 84 s, background: {why}"));
        // A real flap appends its hold; the reason stays whole.
        let note = quic_end_note(
            Duration::from_secs(12),
            "foreground",
            why,
            Some(Duration::from_secs(60)),
        );
        assert_eq!(
            note,
            format!("after 12 s, foreground: {why}; no punch for 60 s")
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
        flaps.clear();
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

#[cfg(test)]
mod account_dial_tests {
    use super::*;

    #[test]
    fn each_dial_failure_shows_its_state_and_waits_its_time() {
        let wait = Duration::from_secs(8);
        let cases = [
            (
                DialError::AwaitingApproval,
                ComputerStatusKind::AwaitingApproval,
                AWAITING_RETRY,
                false,
            ),
            (
                DialError::Cancelled,
                ComputerStatusKind::Connecting,
                Duration::from_millis(500),
                false,
            ),
            (
                DialError::NotAuthorized,
                ComputerStatusKind::AccessDenied,
                REFUSED_RETRY,
                true,
            ),
            (
                DialError::RelayRemoved,
                ComputerStatusKind::AccessDenied,
                REFUSED_RETRY,
                true,
            ),
            (
                DialError::UpdateNeeded,
                ComputerStatusKind::UpdateNeeded,
                REFUSED_RETRY,
                false,
            ),
            (
                DialError::RelayRefused,
                ComputerStatusKind::Offline,
                wait,
                true,
            ),
            (
                DialError::RelayLimit,
                ComputerStatusKind::Offline,
                wait,
                true,
            ),
            (
                DialError::NotListed,
                ComputerStatusKind::Offline,
                wait,
                true,
            ),
            (
                DialError::Unreachable("down".into()),
                ComputerStatusKind::Offline,
                wait,
                true,
            ),
            (DialError::Timeout, ComputerStatusKind::Offline, wait, true),
        ];
        for (error, kind, after, read_again) in cases {
            assert_eq!(
                after_account_dial(&error, wait),
                (kind, after, read_again),
                "{error:?}"
            );
        }
        // A computer that answered keeps its answer on screen while it is tried again.
        for kind in [
            ComputerStatusKind::AwaitingApproval,
            ComputerStatusKind::Offline,
            ComputerStatusKind::AccessDenied,
            ComputerStatusKind::UpdateNeeded,
        ] {
            assert!(!shows_connecting_on_retry(kind), "{kind:?}");
        }
        assert!(shows_connecting_on_retry(ComputerStatusKind::Connecting));
        assert!(shows_connecting_on_retry(ComputerStatusKind::Online));
        // Offline tries thin out to one every two minutes.
        assert_eq!(OFFLINE_RETRY_MAX, Duration::from_secs(120));
        // Waiting for Allow asks again within seconds, well inside a dial.
        assert!(AWAITING_RETRY <= Duration::from_secs(5));
        assert!(OFFLINE_RETRY_FIRST < OFFLINE_RETRY_MAX);
    }
}

/// An account computer's worker against a real mousse-net host on loopback: the
/// account's relay stands in as the host's relay listener. The host knows this
/// phone under a grant whose role a test sets, as an account phone's grant has the
/// role its Allow gave it (`owner` for Full control).
#[cfg(all(test, feature = "quic"))]
mod account_path_tests {
    use super::*;
    use crate::identity::tests::Sandbox;
    use crate::quic::loopback_tests::{computer, loopback_view, within, Computer};
    use mousse_net_core::{grants::Role, identity::SoftwareKey};
    use mousse_net_io::rng::os_rng;
    use std::{
        net::SocketAddr,
        sync::atomic::{AtomicUsize, Ordering},
    };

    /// The account's relay route, standing in: the loopback computer's relay.
    struct LoopbackReach {
        relay: SocketAddr,
        pin: PublicKey,
        observed: Arc<AtomicUsize>,
    }

    impl AccountReach for LoopbackReach {
        fn usable(&self) -> Result<(), DialError> {
            Ok(())
        }

        fn dial<'a>(
            &'a self,
            caller: &'a Caller,
            _within: Duration,
            observe: bool,
            _attempt: usize,
        ) -> std::pin::Pin<Box<dyn Future<Output = AccountDialed> + Send + 'a>> {
            Box::pin(async move {
                if observe {
                    self.observed.fetch_add(1, Ordering::SeqCst);
                }
                let pipe = tokio::net::TcpStream::connect(self.relay)
                    .await
                    .map_err(|e| DialError::Unreachable(e.to_string()))?;
                let connection = caller
                    .dial(pipe, self.pin)
                    .await
                    .map_err(|e| DialError::from_net(&e))?;
                Ok((connection, None))
            })
        }
    }

    struct Running {
        id: String,
        book: Arc<Book>,
        link: watch::Receiver<Link>,
        /// Kept so the worker keeps running.
        _refresh: watch::Sender<()>,
        _kick: watch::Sender<u64>,
        sandbox: Sandbox,
        observed: Arc<AtomicUsize>,
    }

    impl Running {
        /// The app hello on the worker's connection said `role`.
        fn says(&self, role: &str) {
            say_role(&self.book, &self.id, role.into());
        }
    }

    /// Start an account computer's worker for `c`, in the foreground for a while
    /// already, with direct QUIC on.
    fn start(c: &Computer) -> Running {
        let id = mousse_net_io::store::hex(c.pin().as_bytes());
        let record = account_record(&id, "Studio");
        let (refresh, signal) = watch::channel(());
        let (kick, kicks) = watch::channel(0u64);
        let (link, receiver) = watch::channel(Link::down(ComputerStatusKind::Connecting));
        let (said, roles) = watch::channel(None);
        let book = Arc::new(Book {
            state: Mutex::new(State {
                foreground: true,
                background: 0,
                foreground_since: time::Instant::now().checked_sub(Duration::from_secs(600)),
                workers: BTreeMap::from([(
                    id.clone(),
                    Worker {
                        record: record.clone(),
                        account: true,
                        said: Some(said),
                        refresh: refresh.clone(),
                        kick: kick.clone(),
                        link: link.clone(),
                    },
                )]),
                accounts: BTreeMap::new(),
            }),
            statuses: watch::channel(SessionStatuses::default()).0,
            events: broadcast::channel(64).0,
        });
        let quic = Arc::new(DirectQuic::with_view(loopback_view()));
        quic.set_foreground(true);
        quic.set_on(true);
        let sandbox = Sandbox::new();
        let key = SoftwareKey::generate(&mut os_rng());
        let identity = sandbox.open(key.public_key(), key);
        let observed = Arc::new(AtomicUsize::new(0));
        let reach: Arc<dyn AccountReach> = Arc::new(LoopbackReach {
            relay: c.relay,
            pin: c.pin(),
            observed: observed.clone(),
        });
        let access: AccountAccess = Arc::new(move |_| {
            let reach = reach.clone();
            Box::pin(async move { Ok(reach) })
        });
        tokio::spawn(run_account_peer(
            AccountPeer {
                peer: Peer {
                    caller: c.caller.clone(),
                    identity,
                    finder: Arc::new(LanFinder::default()),
                    quic,
                    name: "phone".into(),
                    record,
                    link,
                    book: book.clone(),
                    account: Some(roles),
                },
                access,
            },
            signal,
            kicks,
        ));
        Running {
            id,
            book,
            link: receiver,
            _refresh: refresh,
            _kick: kick,
            sandbox,
            observed,
        }
    }

    fn on(link: &Link, path: MobileConnectionPath) -> bool {
        link.kind == ComputerStatusKind::Online && link.path == Some(path)
    }

    async fn through_the_relay(running: &mut Running) {
        within(
            "through the relay",
            running
                .link
                .wait_for(|link| on(link, MobileConnectionPath::Relay)),
        )
        .await
        .unwrap();
    }

    /// The host's grant for this phone takes `role`, as an Allow at that level gives.
    async fn grant_role(c: &Computer, role: &str) {
        // The phone's pairing is the host's only grant.
        let grants = c.host.grants();
        assert_eq!(grants.len(), 1);
        let grant = grants.into_iter().next().unwrap();
        c.host
            .set_role(grant.id, grant.revision, Role::new(role).unwrap())
            .await
            .unwrap();
    }

    /// Reached through its relay, an account computer is offered nothing until the
    /// app hello on that connection says this phone is its owner; then the session
    /// moves to a punched QUIC path, as a paired one's does, and when that path ends
    /// it is back through the relay at once. Nothing of the computer is saved: no
    /// relay credentials (no `mousse-keys` exchange).
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn an_account_computer_that_says_owner_leaves_the_relay_for_quic_and_back() {
        let c = computer().await;
        let mut running = start(&c);
        through_the_relay(&mut running).await;
        assert!(
            running.observed.load(Ordering::SeqCst) > 0,
            "the relay dial asked for no observe token"
        );
        tokio::time::sleep(Duration::from_millis(1500)).await;
        assert_eq!(c.offers.load(Ordering::SeqCst), 0, "offered before a role");
        assert!(on(&running.link.borrow(), MobileConnectionPath::Relay));
        let credentials = running
            .sandbox
            .path()
            .join("caller-relay")
            .join(&running.id)
            .join("credentials");
        assert!(!credentials.exists(), "relay credentials were saved");

        running.says("owner");
        let direct = within(
            "onto QUIC",
            running
                .link
                .wait_for(|link| on(link, MobileConnectionPath::Direct)),
        )
        .await
        .unwrap()
        .clone();
        assert!(c.offers.load(Ordering::SeqCst) > 0);
        assert_eq!(direct.direct_kind, Some(MobileDirectKind::Quic));
        assert_eq!(direct.change, Some(MobilePathChange::FoundDirect));
        let quic = direct.connection.expect("a live QUIC path");
        // The QUIC path ends (the network under it went away, say).
        quic.transport.close(ErrorCode::Cancelled);
        let back = within(
            "back through the relay",
            running.link.wait_for(|link| {
                on(link, MobileConnectionPath::Relay)
                    && link.change == Some(MobilePathChange::DirectLost)
            }),
        )
        .await
        .unwrap()
        .clone();
        assert!(back
            .connection
            .is_some_and(|app| !app.transport.is_closing()));
        c.host.close_all(ErrorCode::NoError);
    }

    /// A computer that allowed this phone below Full control (its grant is not
    /// `owner`) gets no offer at all, so none of this phone's addresses; the session
    /// stays live on the relay.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn an_account_computer_that_allowed_less_than_full_control_gets_no_offer() {
        let c = computer().await;
        grant_role(&c, "view").await;
        let mut running = start(&c);
        through_the_relay(&mut running).await;
        running.says("view");
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert_eq!(c.offers.load(Ordering::SeqCst), 0, "an offer went out");
        let link = running.link.borrow().clone();
        assert!(on(&link, MobileConnectionPath::Relay), "{:?}", link.path);
        assert!(link
            .connection
            .is_some_and(|app| !app.transport.is_closing()));
        c.host.close_all(ErrorCode::NoError);
    }

    /// A role said on an earlier connection does not carry over to the next one.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_role_holds_for_the_connection_it_was_said_on() {
        let c = computer().await;
        let mut running = start(&c);
        through_the_relay(&mut running).await;
        let first = running.link.borrow().connection.clone().expect("live");
        // Said for a connection the worker no longer has.
        running.book.state.lock().unwrap().workers[&running.id]
            .said
            .as_ref()
            .unwrap()
            .send_replace(Some(SaidRole {
                connection: ConnectionId(first.id().0 + 1000),
                role: "owner".into(),
            }));
        tokio::time::sleep(Duration::from_millis(1500)).await;
        assert_eq!(c.offers.load(Ordering::SeqCst), 0, "an offer went out");
        assert!(on(&running.link.borrow(), MobileConnectionPath::Relay));
        c.host.close_all(ErrorCode::NoError);
    }

    /// A route that reached an account computer is kept for the session only: the
    /// peer store is never written for it, not even a record of the same computer
    /// (one paired meanwhile). A paired computer's route is saved.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_account_computers_route_is_never_saved() {
        let sandbox = Sandbox::new();
        let key = SoftwareKey::generate(&mut os_rng());
        let identity = sandbox.open(key.public_key(), key);
        let computer = SoftwareKey::generate(&mut os_rng()).public_key();
        let id = mousse_net_io::store::hex(computer.as_bytes());
        let mut record = account_record(&id, "Studio");
        record.role = "owner".into();
        identity.peers().upsert(record.clone()).unwrap();
        let route = LocalRoute::tcp("192.168.1.20:7777".parse().unwrap());
        let peer = |account| Peer {
            caller: Arc::new(Caller::new(
                identity.signer(),
                Arc::new(SystemClock::new()),
                Limits::DEFAULT,
            )),
            identity: identity.clone(),
            finder: Arc::new(LanFinder::default()),
            quic: Arc::new(DirectQuic::default()),
            name: "phone".into(),
            record: record.clone(),
            link: watch::channel(Link::down(ComputerStatusKind::Online)).0,
            book: Arc::new(Book {
                state: Mutex::new(State {
                    foreground: true,
                    background: 0,
                    foreground_since: None,
                    workers: BTreeMap::new(),
                    accounts: BTreeMap::new(),
                }),
                statuses: watch::channel(SessionStatuses::default()).0,
                events: broadcast::channel(4).0,
            }),
            account,
        };
        let saved = || identity.peers().load().unwrap()[0].last_route.clone();
        peer(Some(watch::channel(None).1)).note(&computer, &route);
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(saved(), None);
        // The same record under a paired worker: the route is saved (the write the
        // account worker skips).
        peer(None).note(&computer, &route);
        within("saved", async {
            while saved().is_none() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await;
        assert_eq!(saved(), Some(route.uri()));
    }
}
