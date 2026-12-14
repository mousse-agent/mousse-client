//! Moving a computer reached through a relay onto a direct path, and back.
//!
//! This follows what the desktop helper does for a relayed host
//! (`mousse-helper` `app/paths.rs` `upgrade` and `app/lan.rs`), on the phone's own
//! sessions:
//!
//! - **Where direct addresses come from.** The saved record (the last direct route
//!   that worked, the owner's addresses, the ticket's routes) and a browse of the
//!   local network for Mousse computers (`_mousse._tcp`), run by the app through
//!   [`LocalNetworkBrowser`] (NSD on Android, Bonjour on iOS). A browse answer is
//!   only an address: the computer must still pass the TLS handshake pinned to its
//!   paired identity, be allowed by it and answer the app hello, exactly as through
//!   the relay. A desktop never sends its direct addresses inside the session: the
//!   protocol has no message for it (the signed manifest carries relay routes only).
//! - **When.** Once a computer is reached through the relay, the first probe comes
//!   [`PROBE_FIRST`] later, then after waits that double up to [`PROBE_MAX`], each
//!   within a fifth either way. Coming back to the foreground, a network change and
//!   the person asking start the waits over. Nothing probes while the app is in the
//!   background.
//! - **Which path wins.** A path to the same network (a LAN address) that passed
//!   all of that replaces the relay at once, and a punched QUIC path too
//!   (`crate::quic`). Any other direct path (a tailnet, a public address, a tunnel)
//!   replaces the relay unless the relay answers pings faster by more than
//!   [`RELAY_SWITCH_MARGIN`] (best of three each). The rule and the backoff are
//!   mousse-net's shared upgrade policy (`mousse_net_io::upgrade`).
//! - **No flapping.** A direct path that ends by itself within [`DIRECT_STABLE`] of
//!   coming up holds probes off for [`FLAP_HOLD_FIRST`], doubling with each such end
//!   up to [`FLAP_HOLD_MAX`]; one that lasts resets it. A network change is not a
//!   flap.
//! - **Battery and data.** A browse listens for [`BROWSE_WAIT`] at most and its
//!   answer is reused for [`BROWSE_KEEP`]. Off Wi-Fi nothing is browsed and saved LAN
//!   addresses are not dialled.

use mousse_net_io::{
    pipe::{AddrPolicy, LocalRoute},
    upgrade, LaterCandidates, RouteClass, Search,
};
use std::{
    net::SocketAddr,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{sync::watch, time::Instant};

/// The first probe after a computer is reached through the relay.
pub(crate) const PROBE_FIRST: Duration = Duration::from_secs(1);
/// The longest wait between probes.
pub(crate) const PROBE_MAX: Duration = Duration::from_secs(300);
/// A direct path that ends sooner than this after coming up counts as a flap.
pub(crate) const DIRECT_STABLE: Duration = Duration::from_secs(60);
pub(crate) const FLAP_HOLD_FIRST: Duration = Duration::from_secs(60);
pub(crate) const FLAP_HOLD_MAX: Duration = Duration::from_secs(30 * 60);
/// A direct path that is not on the same network must not be slower than the relay
/// by more than this.
pub(crate) const RELAY_SWITCH_MARGIN: Duration = Duration::from_millis(20);
/// The shortest wait after a probe that had no address to try at all.
pub(crate) const NO_ADDRESS_WAIT: Duration = Duration::from_secs(60);
/// The retry after a probe found another path change in progress.
pub(crate) const BUSY_RETRY: Duration = Duration::from_secs(2);
/// How long one probe may search.
pub(crate) const PROBE_WITHIN: Duration = Duration::from_secs(10);
/// How long a browse listens.
pub(crate) const BROWSE_WAIT: Duration = Duration::from_secs(3);
/// How long a browse's answer is reused.
pub(crate) const BROWSE_KEEP: Duration = Duration::from_secs(60);
/// Once a browse found something, how long it waits for more before answering.
const BROWSE_SETTLE: Duration = Duration::from_millis(250);
/// Most addresses one browse keeps.
const BROWSE_MAX: usize = 16;

/// How a browse of the local network ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum LocalNetworkOutcome {
    /// It listened for the whole wait; the addresses found were reported.
    Done,
    /// The phone is not on Wi-Fi or a wired network: nothing to browse.
    NoLocalNetwork,
    /// The person has not been asked for local network access yet (iOS).
    NotAsked,
    /// Local network access is off for the app.
    Denied,
    /// The browse could not start.
    Failed,
}

/// The app's browse for Mousse computers on the local network.
#[uniffi::export(callback_interface)]
pub trait LocalNetworkBrowser: Send + Sync {
    /// Look for `_mousse._tcp` services for up to `wait_ms`, report each resolved
    /// address with [`LocalNetworkBrowse::found`], then call
    /// [`LocalNetworkBrowse::finish`]. Must return at once; the browse runs on.
    fn browse(&self, wait_ms: u32, results: Arc<LocalNetworkBrowse>);
}

#[derive(Clone, Debug, Default)]
struct BrowseState {
    found: Vec<SocketAddr>,
    first_at: Option<Instant>,
    outcome: Option<LocalNetworkOutcome>,
}

/// One browse in progress, for the app to report into.
#[derive(uniffi::Object)]
pub struct LocalNetworkBrowse {
    state: watch::Sender<BrowseState>,
}

#[uniffi::export]
impl LocalNetworkBrowse {
    /// Addresses (`ip:port` or `[ipv6]:port`) where a Mousse computer may listen.
    pub fn found(&self, addresses: Vec<String>) {
        self.state.send_if_modified(|state| {
            if state.outcome.is_some() {
                return false;
            }
            let before = state.found.len();
            for address in addresses {
                let Ok(address) = address.parse::<SocketAddr>() else {
                    continue;
                };
                if state.found.len() < BROWSE_MAX && !state.found.contains(&address) {
                    state.found.push(address);
                }
            }
            if state.found.len() == before {
                return false;
            }
            state.first_at.get_or_insert_with(Instant::now);
            true
        });
    }

    /// The browse ended. Only the first call counts.
    pub fn finish(&self, outcome: LocalNetworkOutcome) {
        self.state.send_if_modified(|state| {
            if state.outcome.is_some() {
                return false;
            }
            state.outcome = Some(outcome);
            true
        });
    }
}

/// What the last browse found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Found {
    pub addresses: Vec<SocketAddr>,
    pub outcome: LocalNetworkOutcome,
}

struct Kept {
    at: Instant,
    generation: u64,
    found: Found,
}

#[derive(Default)]
struct FinderState {
    browser: Option<Arc<dyn LocalNetworkBrowser>>,
    /// Bumped by a network change: an older answer no longer counts.
    generation: u64,
    last: Option<Kept>,
    running: Option<(u64, watch::Receiver<BrowseState>)>,
}

/// The phone's browses, shared by every computer: one at a time, the answer
/// reused for [`BROWSE_KEEP`] on the same network.
#[derive(Default)]
pub(crate) struct LanFinder {
    state: Mutex<FinderState>,
}

impl LanFinder {
    pub fn set_browser(&self, browser: Option<Arc<dyn LocalNetworkBrowser>>) {
        let mut state = self.state.lock().unwrap();
        state.browser = browser;
        state.generation += 1;
        state.last = None;
        state.running = None;
    }

    /// The network changed, or the person asked to look again.
    pub fn forget(&self) {
        let mut state = self.state.lock().unwrap();
        state.generation += 1;
        state.last = None;
        state.running = None;
    }

    /// The last answer on this network, while it is fresh.
    pub fn cached(&self) -> Option<Found> {
        let state = self.state.lock().unwrap();
        state
            .last
            .as_ref()
            .filter(|kept| kept.generation == state.generation && kept.at.elapsed() < BROWSE_KEEP)
            .map(|kept| kept.found.clone())
    }

    /// The last answer on this network, however old: why direct is unavailable.
    pub fn last_outcome(&self) -> Option<LocalNetworkOutcome> {
        let state = self.state.lock().unwrap();
        state
            .last
            .as_ref()
            .filter(|kept| kept.generation == state.generation)
            .map(|kept| kept.found.outcome)
    }

    /// The fresh answer, or a browse now (sharing one already running). `None` when
    /// the app has no browser.
    pub async fn find(self: &Arc<Self>) -> Option<Found> {
        if let Some(found) = self.cached() {
            return Some(found);
        }
        let (mut receiver, started) = {
            let mut state = self.state.lock().unwrap();
            let generation = state.generation;
            match &state.running {
                Some((running, receiver)) if *running == generation => (receiver.clone(), None),
                _ => {
                    let browser = state.browser.clone()?;
                    let (sender, receiver) = watch::channel(BrowseState::default());
                    state.running = Some((generation, receiver.clone()));
                    let results = Arc::new(LocalNetworkBrowse { state: sender });
                    (receiver, Some((browser, results, generation)))
                }
            }
        };
        if let Some((browser, results, generation)) = started {
            let wait = BROWSE_WAIT.as_millis() as u32;
            browser.browse(wait, results.clone());
            // The answer is kept even if whoever asked stops waiting.
            let finder = self.clone();
            tokio::spawn(async move {
                let mut receiver = results.state.subscribe();
                let _ = tokio::time::timeout(
                    BROWSE_WAIT + Duration::from_secs(1),
                    receiver.wait_for(|state| state.outcome.is_some()),
                )
                .await;
                results.finish(LocalNetworkOutcome::Done);
                let done = results.state.borrow().clone();
                let mut state = finder.state.lock().unwrap();
                if state.generation == generation {
                    state.last = Some(Kept {
                        at: Instant::now(),
                        generation,
                        found: Found {
                            addresses: done.found,
                            outcome: done.outcome.unwrap_or(LocalNetworkOutcome::Done),
                        },
                    });
                    state.running = None;
                }
            });
        }
        let deadline = Instant::now() + BROWSE_WAIT + Duration::from_secs(1);
        loop {
            let snapshot = receiver.borrow_and_update().clone();
            if let Some(outcome) = snapshot.outcome {
                return Some(Found {
                    addresses: snapshot.found,
                    outcome,
                });
            }
            // Something answered: wait a moment for the rest, not the whole browse.
            let until = snapshot
                .first_at
                .map_or(deadline, |first| (first + BROWSE_SETTLE).min(deadline));
            if Instant::now() >= until {
                return Some(Found {
                    addresses: snapshot.found,
                    outcome: LocalNetworkOutcome::Done,
                });
            }
            if tokio::time::timeout_at(until, receiver.changed())
                .await
                .is_ok_and(|changed| changed.is_err())
            {
                return Some(Found {
                    addresses: snapshot.found,
                    outcome: LocalNetworkOutcome::Done,
                });
            }
        }
    }
}

/// LAN routes from a browse: only `tcp` to a LAN IP literal (the automatic rule).
pub(crate) fn lan_routes(policy: &AddrPolicy, found: &[SocketAddr]) -> Vec<LocalRoute> {
    found
        .iter()
        .map(|address| LocalRoute::tcp(*address))
        .filter(|route| policy.automatic(route))
        .collect()
}

/// What the browse behind one search found, as soon as the search had it: why
/// direct is not used is said from this, not from a browse still listening.
#[derive(Default)]
pub(crate) struct Seen {
    lan: std::sync::atomic::AtomicBool,
    outcome: Mutex<Option<LocalNetworkOutcome>>,
}

impl Seen {
    fn note(&self, found: &Found, lan: bool) {
        self.lan.fetch_or(lan, std::sync::atomic::Ordering::Relaxed);
        *self.outcome.lock().unwrap() = Some(found.outcome);
    }

    /// Whether the browse found a LAN address to dial.
    pub fn found_lan(&self) -> bool {
        self.lan.load(std::sync::atomic::Ordering::Relaxed)
    }

    pub fn outcome(&self) -> Option<LocalNetworkOutcome> {
        *self.outcome.lock().unwrap()
    }
}

/// The search for a computer's direct paths: its saved candidates, the last
/// browse's LAN addresses, and a browse's as they arrive. Off Wi-Fi, LAN candidates
/// are left out; nothing is browsed then either.
pub(crate) fn direct_search(
    saved: Vec<LocalRoute>,
    policy: &AddrPolicy,
    finder: &Arc<LanFinder>,
) -> (Search, Arc<Seen>) {
    let seen = Arc::new(Seen::default());
    let off_lan = finder.last_outcome() == Some(LocalNetworkOutcome::NoLocalNetwork);
    let mut candidates: Vec<LocalRoute> = saved
        .into_iter()
        .filter(|route| !(off_lan && mousse_net_io::is_lan_route(policy, route)))
        .collect();
    if let Some(found) = finder.cached() {
        let routes = lan_routes(policy, &found.addresses);
        seen.note(&found, !routes.is_empty());
        for route in routes {
            if !candidates.contains(&route) {
                candidates.push(route);
            }
        }
        return (Search::of(candidates), seen);
    }
    let (finder, policy, noted) = (finder.clone(), policy.clone(), seen.clone());
    let later: LaterCandidates = Box::pin(async move {
        match finder.find().await {
            Some(found) => {
                let routes = lan_routes(&policy, &found.addresses);
                noted.note(&found, !routes.is_empty());
                routes
            }
            None => Vec::new(),
        }
    });
    let search = Search {
        candidates,
        later: Some(later),
        lan_demoted: false,
    };
    (search, seen)
}

/// How a direct path reached the computer, as the connection screen says it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum MobileDirectKind {
    /// The same Wi-Fi or wired network.
    SameNetwork,
    /// A tailnet such as Tailscale.
    Tailnet,
    /// A public address (a port forward).
    Internet,
    /// The owner's tunnel (`wss`) or SSH.
    Tunnel,
    /// A punched UDP path (direct QUIC), from the relay.
    Quic,
}

impl MobileDirectKind {
    pub(crate) fn of(class: RouteClass) -> Self {
        match class {
            RouteClass::Lan => Self::SameNetwork,
            RouteClass::Tailnet => Self::Tailnet,
            RouteClass::Public => Self::Internet,
            RouteClass::Tunnel | RouteClass::Ssh => Self::Tunnel,
        }
    }
}

/// Why a computer reached through the relay is not on a direct path.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum MobileDirectProblem {
    /// Still looking.
    Looking,
    /// No direct address is saved and no Mousse computer was found on this network.
    NoAddress,
    /// The phone is not on Wi-Fi or a wired network.
    NoLocalNetwork,
    /// The app has not asked for local network access yet (iOS).
    PermissionNeeded,
    /// Local network access is off for the app.
    PermissionDenied,
    /// Addresses were tried and none answered as this computer: a firewall, a Wi-Fi
    /// that keeps devices apart, or the computer is elsewhere.
    NoAnswer,
    /// A direct path answered, but the relay is faster.
    RelayFaster,
    /// The direct path kept dropping; it is tried again later.
    Unstable,
}

/// What a failed probe says about the direct path.
/// What an empty search shows the person, and whether nothing was tried at all
/// (then probes back off as for no address, whatever the reason shown).
pub(crate) fn search_miss(
    browse: Option<LocalNetworkOutcome>,
    had_candidates: bool,
) -> (MobileDirectProblem, bool) {
    (problem_of(browse, had_candidates), !had_candidates)
}

pub(crate) fn problem_of(
    browse: Option<LocalNetworkOutcome>,
    had_candidates: bool,
) -> MobileDirectProblem {
    if had_candidates {
        return MobileDirectProblem::NoAnswer;
    }
    match browse {
        Some(LocalNetworkOutcome::NoLocalNetwork) => MobileDirectProblem::NoLocalNetwork,
        Some(LocalNetworkOutcome::NotAsked) => MobileDirectProblem::PermissionNeeded,
        Some(LocalNetworkOutcome::Denied) => MobileDirectProblem::PermissionDenied,
        _ => MobileDirectProblem::NoAddress,
    }
}

/// When the next probe of one computer's direct paths is due, and the hold-off
/// after a direct path that kept dropping.
#[derive(Clone, Debug)]
pub(crate) struct Probes {
    wait: Duration,
    due: Instant,
    hold_until: Option<Instant>,
    hold_next: Duration,
    /// On direct QUIC: no probe runs unless one is asked for (`once`).
    quiet: bool,
    once: bool,
    /// The last probe found nothing to try: a foreground return keeps its wait.
    empty: bool,
    /// How many times the person asked, as last seen.
    asks: u64,
}

impl Probes {
    pub fn new(now: Instant) -> Self {
        Self {
            wait: PROBE_FIRST,
            due: now + PROBE_FIRST,
            hold_until: None,
            hold_next: FLAP_HOLD_FIRST,
            quiet: false,
            once: false,
            empty: false,
            asks: 0,
        }
    }

    /// Reached through the relay (again): the first probe comes soon.
    pub fn start(&mut self, now: Instant) {
        self.quiet = false;
        self.once = false;
        self.wait = PROBE_FIRST;
        self.due = now + PROBE_FIRST;
    }

    /// Moved to direct QUIC: probes stop, as the desktop helper stops upgrading
    /// once QUIC replaces the relay. Only a network change or the person asking
    /// starts one search.
    pub fn on_quic(&mut self) {
        self.quiet = true;
        self.once = false;
    }

    /// The network changed: probe now, once if on direct QUIC.
    pub fn network_changed(&mut self, now: Instant) {
        self.kick(now, true);
    }

    /// Foreground (`asked` false), or the person asking (`asked`): probe now. On
    /// direct QUIC, only an ask starts a search, and only one.
    pub fn kick(&mut self, now: Instant, asked: bool) {
        if self.quiet {
            if !asked {
                return;
            }
            self.once = true;
        }
        // A foreground return does not cut short the wait after an empty search.
        if !asked && self.empty {
            return;
        }
        self.wait = PROBE_FIRST;
        self.due = now;
    }

    /// A probe found nothing to move to: wait longer, within a fifth either way
    /// (`random` picks where). With no address to try at all (`no_address`), the
    /// wait is at least [`NO_ADDRESS_WAIT`]. On direct QUIC, probes stop again.
    pub fn failed(&mut self, now: Instant, random: u64, no_address: bool) {
        self.once = false;
        self.empty = no_address;
        if no_address {
            self.wait = self.wait.max(NO_ADDRESS_WAIT);
        }
        let mut delay = upgrade::jitter_with(self.wait, random);
        if no_address {
            delay = delay.max(NO_ADDRESS_WAIT);
        }
        self.due = now + delay;
        self.wait = upgrade::next_wait(self.wait, PROBE_MAX);
    }

    /// A kick arrived with the person's ask count at `asks`: an ask not seen yet
    /// is served (and clears a flap hold), even when foreground notices came after
    /// it; otherwise it is a foreground notice. Returns whether it was an ask.
    pub fn notice(&mut self, now: Instant, asks: u64) -> bool {
        let asked = asks != self.asks;
        self.asks = asks;
        if asked {
            self.clear_hold();
        }
        self.kick(now, asked);
        asked
    }

    /// A probe could not run (another path change holds the turn): try again
    /// shortly, keeping a search the person asked for.
    pub fn busy(&mut self, now: Instant) {
        self.due = now + BUSY_RETRY;
    }

    /// When the next probe may run; `None` on direct QUIC with none asked for.
    pub fn due(&self) -> Option<Instant> {
        if self.quiet && !self.once {
            return None;
        }
        Some(match self.hold_until {
            Some(hold) => hold.max(self.due),
            None => self.due,
        })
    }

    /// The person asked, or the network changed: a hold earned on a direct path
    /// that kept dropping no longer stops probes. The next one still doubles it.
    pub fn clear_hold(&mut self) {
        self.hold_until = None;
    }

    /// Whether a flap hold-off is running at `now`.
    pub fn holding(&self, now: Instant) -> bool {
        self.hold_until.is_some_and(|hold| now < hold)
    }

    /// A direct path ended by itself after `lasted`.
    pub fn direct_ended(&mut self, now: Instant, lasted: Duration) {
        if lasted < DIRECT_STABLE {
            self.hold_until = Some(now + self.hold_next);
            self.hold_next = upgrade::next_wait(self.hold_next, FLAP_HOLD_MAX);
        } else {
            self.hold_until = None;
            self.hold_next = FLAP_HOLD_FIRST;
        }
    }
}

/// A random number for a backoff's spread.
pub(crate) fn random() -> u64 {
    let mut bytes = [0u8; 8];
    let _ = getrandom::fill(&mut bytes);
    u64::from_le_bytes(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn probes_back_off_to_five_minutes_and_a_kick_starts_over() {
        let start = Instant::now();
        let mut probes = Probes::new(start);
        assert_eq!(probes.due().unwrap(), start + PROBE_FIRST);
        let mut now = start;
        let mut waits = Vec::new();
        for _ in 0..12 {
            // 20 of 0..=40 picks the middle of the spread.
            probes.failed(now, 20, false);
            waits.push((probes.due().unwrap() - now).as_secs());
            now = probes.due().unwrap();
        }
        assert_eq!(waits[..10], [1, 2, 4, 8, 16, 32, 64, 128, 256, 300]);
        assert_eq!(waits[11], 300);
        // Within a fifth either way.
        probes.failed(now, 0, false);
        assert_eq!(probes.due().unwrap() - now, PROBE_MAX * 4 / 5);
        probes.failed(now, 40, false);
        assert_eq!(probes.due().unwrap() - now, PROBE_MAX * 6 / 5);
        probes.kick(now, false);
        assert_eq!(probes.due().unwrap(), now);
        probes.failed(now, 20, false);
        assert_eq!(probes.due().unwrap() - now, PROBE_FIRST);
    }

    #[tokio::test(start_paused = true)]
    async fn on_direct_quic_no_probe_runs_until_the_network_changes() {
        let start = Instant::now();
        let mut probes = Probes::new(start);
        probes.on_quic();
        // A long window, with the app coming back to the foreground now and then.
        for minute in 0..120u64 {
            let now = start + Duration::from_secs(60 * minute);
            probes.kick(now, false);
            assert_eq!(probes.due(), None);
        }
        // A network change starts one search, then probes stop again.
        let now = start + Duration::from_secs(7200);
        probes.network_changed(now);
        assert_eq!(probes.due(), Some(now));
        probes.failed(now, 20, false);
        assert_eq!(probes.due(), None);
        // The person asking also starts one.
        probes.kick(now, true);
        assert_eq!(probes.due(), Some(now));
        probes.failed(now, 20, true);
        assert_eq!(probes.due(), None);
    }

    #[tokio::test(start_paused = true)]
    async fn no_address_never_waits_under_the_minimum_at_the_low_jitter_end() {
        let now = Instant::now();
        let mut probes = Probes::new(now);
        probes.failed(now, 0, true);
        assert_eq!(probes.due().unwrap() - now, NO_ADDRESS_WAIT);
        // The base still doubles from the minimum.
        probes.failed(now, 0, true);
        assert_eq!(probes.due().unwrap() - now, Duration::from_secs(96));
    }

    #[test]
    fn any_empty_search_backs_off_but_shows_its_own_reason() {
        use LocalNetworkOutcome::*;
        use MobileDirectProblem as P;
        assert_eq!(
            search_miss(Some(NoLocalNetwork), false),
            (P::NoLocalNetwork, true)
        );
        assert_eq!(
            search_miss(Some(Denied), false),
            (P::PermissionDenied, true)
        );
        assert_eq!(
            search_miss(Some(NotAsked), false),
            (P::PermissionNeeded, true)
        );
        assert_eq!(search_miss(None, false), (P::NoAddress, true));
        assert_eq!(search_miss(Some(Done), true), (P::NoAnswer, false));
        assert!(!search_miss(Some(NoLocalNetwork), true).1);
    }

    #[tokio::test(start_paused = true)]
    async fn an_ask_on_quic_survives_a_busy_turn() {
        let now = Instant::now();
        let mut probes = Probes::new(now);
        probes.on_quic();
        probes.kick(now, true);
        probes.busy(now);
        assert_eq!(probes.due(), Some(now + BUSY_RETRY));
        probes.busy(now + BUSY_RETRY);
        assert_eq!(probes.due(), Some(now + 2 * BUSY_RETRY));
        // Once it runs and misses, probes stop again.
        probes.failed(now + 2 * BUSY_RETRY, 20, false);
        assert_eq!(probes.due(), None);
    }

    #[tokio::test(start_paused = true)]
    async fn an_ask_survives_a_foreground_notice_that_came_after_it() {
        let now = Instant::now();
        let mut probes = Probes::new(now);
        probes.on_quic();
        // Asked once, then the app came back before the kick was read: one read,
        // the count still says asked.
        assert!(probes.notice(now, 1));
        assert_eq!(probes.due(), Some(now));
        // A later foreground notice with the same count is not an ask.
        probes.failed(now, 20, false);
        assert!(!probes.notice(now, 1));
        assert_eq!(probes.due(), None);
    }

    #[tokio::test(start_paused = true)]
    async fn a_foreground_return_keeps_the_empty_search_minimum() {
        let now = Instant::now();
        let mut probes = Probes::new(now);
        probes.failed(now, 0, true);
        let due = probes.due().unwrap();
        assert_eq!(due - now, NO_ADDRESS_WAIT);
        // Back on screen 5 s later: still waits.
        let later = now + Duration::from_secs(5);
        assert!(!probes.notice(later, 0));
        assert_eq!(probes.due(), Some(due));
        // The person asking searches at once, and so does a network change.
        assert!(probes.notice(later, 1));
        assert_eq!(probes.due(), Some(later));
        probes.failed(later, 0, true);
        probes.network_changed(later);
        assert_eq!(probes.due(), Some(later));
        // After a search that had something to try, a return probes now.
        probes.failed(later, 20, false);
        probes.kick(later, false);
        assert_eq!(probes.due(), Some(later));
    }

    #[tokio::test(start_paused = true)]
    async fn when_quic_drops_probes_go_on_with_their_backoff() {
        let now = Instant::now();
        let mut probes = Probes::new(now);
        probes.on_quic();
        assert_eq!(probes.due(), None);
        // Back through the relay.
        probes.start(now);
        assert_eq!(probes.due(), Some(now + PROBE_FIRST));
        probes.failed(now, 20, false);
        assert_eq!(probes.due(), Some(now + PROBE_FIRST));
        probes.failed(now, 20, false);
        assert_eq!(probes.due(), Some(now + 2 * PROBE_FIRST));
    }

    #[tokio::test(start_paused = true)]
    async fn no_address_backs_off() {
        let start = Instant::now();
        let mut probes = Probes::new(start);
        let mut now = start;
        let mut waits = Vec::new();
        for _ in 0..4 {
            probes.failed(now, 20, true);
            let due = probes.due().unwrap();
            waits.push((due - now).as_secs());
            now = due;
        }
        assert_eq!(waits, [60, 120, 240, 300]);
        // The app coming back keeps the backoff: the next one still waits as long.
        probes.kick(now, false);
        probes.failed(now, 20, true);
        assert_eq!(probes.due().unwrap() - now, PROBE_MAX);
        // 300 s in an hour's window at most: well under one a minute.
        let mut count = 0;
        let end = now + Duration::from_secs(3600);
        while now < end {
            now = probes.due().unwrap();
            probes.failed(now, 20, true);
            count += 1;
        }
        assert!(count <= 15, "{count} probes in an hour");
    }

    #[tokio::test(start_paused = true)]
    async fn a_direct_path_that_keeps_dropping_holds_probes_off_longer_each_time() {
        let now = Instant::now();
        let mut probes = Probes::new(now);
        probes.direct_ended(now, Duration::from_secs(5));
        assert!(probes.holding(now));
        assert_eq!(probes.due().unwrap(), now + FLAP_HOLD_FIRST);
        // A kick (foreground, network change) does not cut the hold short.
        probes.kick(now, false);
        assert_eq!(probes.due().unwrap(), now + FLAP_HOLD_FIRST);
        let mut holds = Vec::new();
        for _ in 0..7 {
            probes.direct_ended(now, Duration::from_secs(5));
            holds.push((probes.due().unwrap() - now).as_secs() / 60);
        }
        assert_eq!(holds, [2, 4, 8, 16, 30, 30, 30]);
        // The person asking clears it, but the next flap still holds longer.
        probes.clear_hold();
        assert!(!probes.holding(now));
        probes.direct_ended(now, Duration::from_secs(5));
        assert_eq!(probes.due().unwrap() - now, FLAP_HOLD_MAX);
        // One that lasts clears it.
        probes.direct_ended(now, DIRECT_STABLE);
        assert!(!probes.holding(now));
        assert_eq!(probes.due().unwrap(), now);
        probes.direct_ended(now, Duration::from_secs(1));
        assert_eq!(probes.due().unwrap(), now + FLAP_HOLD_FIRST);
    }

    #[test]
    fn the_relay_keeps_its_lead_only_past_the_margin() {
        use mousse_net_io::upgrade::direct_wins;
        let ms = Duration::from_millis;
        assert!(direct_wins(Some(ms(80)), Some(ms(70)), RELAY_SWITCH_MARGIN));
        assert!(direct_wins(Some(ms(90)), Some(ms(70)), RELAY_SWITCH_MARGIN));
        assert!(!direct_wins(
            Some(ms(91)),
            Some(ms(70)),
            RELAY_SWITCH_MARGIN
        ));
        assert!(direct_wins(Some(ms(500)), None, RELAY_SWITCH_MARGIN));
        assert!(!direct_wins(None, Some(ms(70)), RELAY_SWITCH_MARGIN));
        // A QUIC path gets the wider margin.
        let quic = crate::quic::PUNCH_SWITCH_MARGIN;
        assert!(direct_wins(Some(ms(100)), Some(ms(70)), quic));
        assert!(!direct_wins(Some(ms(101)), Some(ms(70)), quic));
    }

    #[test]
    fn a_problem_says_why_direct_is_not_used() {
        use LocalNetworkOutcome::*;
        use MobileDirectProblem as P;
        assert_eq!(problem_of(Some(Done), true), P::NoAnswer);
        assert_eq!(problem_of(Some(Done), false), P::NoAddress);
        assert_eq!(problem_of(None, false), P::NoAddress);
        assert_eq!(problem_of(Some(Denied), false), P::PermissionDenied);
        assert_eq!(problem_of(Some(NotAsked), false), P::PermissionNeeded);
        assert_eq!(problem_of(Some(NoLocalNetwork), false), P::NoLocalNetwork);
    }

    #[test]
    fn only_lan_ip_literals_from_a_browse_are_candidates() {
        let policy = AddrPolicy::release();
        let found: Vec<SocketAddr> = [
            "192.168.1.20:47100",
            "10.0.0.5:47100",
            "100.101.102.103:47100",
            "8.8.8.8:47100",
            "127.0.0.1:47100",
        ]
        .iter()
        .map(|text| text.parse().unwrap())
        .collect();
        let routes = lan_routes(&policy, &found);
        assert_eq!(
            routes,
            vec![LocalRoute::tcp(found[0]), LocalRoute::tcp(found[1]),]
        );
    }

    struct Answering(
        Vec<String>,
        Option<LocalNetworkOutcome>,
        std::sync::atomic::AtomicUsize,
    );

    impl LocalNetworkBrowser for Answering {
        fn browse(&self, _wait_ms: u32, results: Arc<LocalNetworkBrowse>) {
            self.2.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            results.found(self.0.clone());
            if let Some(outcome) = self.1 {
                results.finish(outcome);
            }
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_browse_answers_early_is_reused_and_a_network_change_forgets_it() {
        let finder = Arc::new(LanFinder::default());
        assert_eq!(finder.find().await, None, "no browser, no browse");
        let browser = Arc::new(Answering(
            vec!["192.168.1.20:47100".into(), "nonsense".into()],
            None,
            Default::default(),
        ));
        finder.set_browser(Some(browser.clone()));
        let started = Instant::now();
        let found = finder.find().await.unwrap();
        assert_eq!(found.addresses, vec!["192.168.1.20:47100".parse().unwrap()]);
        // Answers a moment after the first address, not after the whole browse.
        assert_eq!(started.elapsed(), BROWSE_SETTLE);
        tokio::time::sleep(BROWSE_WAIT + Duration::from_secs(2)).await;
        assert_eq!(finder.cached().unwrap().addresses.len(), 1);
        finder.find().await.unwrap();
        assert_eq!(browser.2.load(std::sync::atomic::Ordering::SeqCst), 1);
        finder.forget();
        assert_eq!(finder.cached(), None);
        finder.find().await.unwrap();
        assert_eq!(browser.2.load(std::sync::atomic::Ordering::SeqCst), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn off_wifi_saved_lan_addresses_are_not_dialled() {
        let finder = Arc::new(LanFinder::default());
        finder.set_browser(Some(Arc::new(Answering(
            Vec::new(),
            Some(LocalNetworkOutcome::NoLocalNetwork),
            Default::default(),
        ))));
        let found = finder.find().await.unwrap();
        assert_eq!(found.outcome, LocalNetworkOutcome::NoLocalNetwork);
        tokio::task::yield_now().await;
        tokio::time::sleep(Duration::from_millis(10)).await;
        let policy = AddrPolicy::release();
        let lan = LocalRoute::tcp("192.168.1.20:47100".parse().unwrap());
        let tailnet = LocalRoute::tcp("100.101.102.103:47100".parse().unwrap());
        let (search, _) = direct_search(vec![lan, tailnet.clone()], &policy, &finder);
        assert_eq!(search.candidates, vec![tailnet]);
    }
}
