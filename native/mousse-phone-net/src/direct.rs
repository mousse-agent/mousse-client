//! Moving a computer reached through a relay onto a direct path, and back.
//!
//! This follows what the desktop helper does for a relayed host
//! (`mousse-helper` `app/select.rs`), on the phone's own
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
//! - **When and which.** The route selector decides
//!   (`mousse_net_core::route_select`, shared with the desktop): while a computer
//!   is on a dearer way, its cheaper ways are tried as their backoff ends, and the
//!   first proven takes over. Nothing probes while the app is in the background.
//! - **Battery and data.** A browse listens for [`BROWSE_WAIT`] at most and its
//!   answer is reused for [`BROWSE_KEEP`], one that found nothing for a few seconds. Off Wi-Fi nothing is browsed and saved LAN
//!   addresses are not dialled.

use mousse_net_io::{
    pipe::{AddrPolicy, LocalRoute},
    LaterCandidates, RouteClass, Search,
};
use std::{
    collections::BTreeSet,
    net::SocketAddr,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{sync::watch, time::Instant};

/// How long one probe may search.
pub(crate) const PROBE_WITHIN: Duration = Duration::from_secs(10);
/// How long a browse listens.
pub(crate) const BROWSE_WAIT: Duration = Duration::from_secs(3);
/// How long a browse's answer is reused.
pub(crate) const BROWSE_KEEP: Duration = Duration::from_secs(60);
/// How long an answer that found no computer is reused: one browse can miss a computer
/// that is there. The probes' own backoff bounds how often this browses again.
const BROWSE_KEEP_EMPTY: Duration = Duration::from_secs(5);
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

impl Kept {
    fn fresh(&self) -> bool {
        use LocalNetworkOutcome::{Done, Failed};
        let missed = self.found.addresses.is_empty() && matches!(self.found.outcome, Done | Failed);
        let keep = if missed {
            BROWSE_KEEP_EMPTY
        } else {
            BROWSE_KEEP
        };
        self.at.elapsed() < keep
    }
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

    /// Which network the phone is on: another number after every network change.
    pub fn network(&self) -> u64 {
        self.state.lock().unwrap().generation
    }

    /// The last answer on this network, while it is fresh.
    pub fn cached(&self) -> Option<Found> {
        let state = self.state.lock().unwrap();
        state
            .last
            .as_ref()
            .filter(|kept| kept.generation == state.generation && kept.fresh())
            .map(|kept| kept.found.clone())
    }

    /// Whether the browse running now has found a computer already.
    pub fn answered(&self) -> bool {
        let state = self.state.lock().unwrap();
        state.running.as_ref().is_some_and(|(running, browse)| {
            *running == state.generation && browse.borrow().first_at.is_some()
        })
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

    /// Whether a fresh answer on this network (at most [`BROWSE_KEEP`] old) says
    /// the phone is off a local network. No answer yet, or only an older one,
    /// does not: one answer from a moment the app could not see its network
    /// (just back from the background) must not keep LAN paths off until the
    /// network changes.
    pub fn off_local_network(&self) -> bool {
        self.cached()
            .is_some_and(|found| found.outcome == LocalNetworkOutcome::NoLocalNetwork)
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
/// browse's LAN addresses, and a browse's as they arrive. While a fresh browse
/// says the phone is off Wi-Fi, saved LAN candidates are left out. When only an
/// older browse said so, they wait for the new browse and are dialled if it finds
/// the phone on a local network.
pub(crate) fn direct_search(
    saved: Vec<LocalRoute>,
    policy: &AddrPolicy,
    finder: &Arc<LanFinder>,
    blocked: Arc<BTreeSet<String>>,
) -> (Search, Arc<Seen>) {
    let seen = Arc::new(Seen::default());
    let fresh = finder.cached();
    let off_lan = fresh
        .as_ref()
        .is_some_and(|found| found.outcome == LocalNetworkOutcome::NoLocalNetwork);
    let held_back =
        fresh.is_none() && finder.last_outcome() == Some(LocalNetworkOutcome::NoLocalNetwork);
    let mut candidates = Vec::new();
    let mut held = Vec::new();
    for route in saved {
        if mousse_net_io::is_lan_route(policy, &route) {
            if off_lan {
                continue;
            }
            if held_back {
                held.push(route);
                continue;
            }
        }
        candidates.push(route);
    }
    let discovered = move |policy: &AddrPolicy, found: &Found| {
        let mut routes = lan_routes(policy, &found.addresses);
        routes.retain(|route| !crate::session_routes::blocked(&route.uri(), &blocked));
        routes
    };
    if let Some(found) = fresh {
        let routes = discovered(policy, &found);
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
                let routes = discovered(&policy, &found);
                noted.note(&found, !routes.is_empty());
                // Saved LAN addresses held back by an older "off Wi-Fi" answer,
                // now that this browse says where the phone is.
                let mut later = if found.outcome == LocalNetworkOutcome::NoLocalNetwork {
                    Vec::new()
                } else {
                    held
                };
                for route in routes {
                    if !later.contains(&route) {
                        later.push(route);
                    }
                }
                later
            }
            // No browser: nothing says the phone is off Wi-Fi now.
            None => held,
        }
    });
    let search = Search {
        candidates,
        later: Some(later),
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

/// What a failed probe shows the person.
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

#[cfg(test)]
mod tests {
    use super::*;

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
        let network = finder.network();
        finder.forget();
        assert_ne!(finder.network(), network);
        assert_eq!(finder.cached(), None);
        finder.find().await.unwrap();
        assert_eq!(browser.2.load(std::sync::atomic::Ordering::SeqCst), 2);
    }

    /// Finds nothing at first, then the computer.
    struct SecondTime(std::sync::atomic::AtomicUsize);

    impl LocalNetworkBrowser for SecondTime {
        fn browse(&self, _wait_ms: u32, results: Arc<LocalNetworkBrowse>) {
            if self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst) > 0 {
                results.found(vec!["192.168.1.20:47100".into()]);
            }
            results.finish(LocalNetworkOutcome::Done);
        }
    }

    /// One browse can miss a computer that is there. The next probes look again soon,
    /// not a minute later.
    #[tokio::test(start_paused = true)]
    async fn a_browse_that_found_nothing_is_soon_repeated() {
        let finder = Arc::new(LanFinder::default());
        let browser = Arc::new(SecondTime(Default::default()));
        finder.set_browser(Some(browser.clone()));
        // Several computers that ask at once share one browse, and then its answer.
        let (one, other) = tokio::join!(finder.find(), finder.find());
        assert!(one.unwrap().addresses.is_empty() && other.unwrap().addresses.is_empty());
        tokio::time::sleep(Duration::from_millis(1)).await;
        finder.find().await.unwrap();
        assert_eq!(browser.0.load(std::sync::atomic::Ordering::SeqCst), 1);
        tokio::time::sleep(Duration::from_secs(8)).await;
        assert_eq!(finder.find().await.unwrap().addresses.len(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_blocked_lan_route_cannot_return_through_discovery() {
        let finder = Arc::new(LanFinder::default());
        let blocked_lan = LocalRoute::tcp("192.168.1.20:47100".parse().unwrap());
        let allowed_lan = LocalRoute::tcp("192.168.1.21:47100".parse().unwrap());
        finder.set_browser(Some(Arc::new(Answering(
            vec!["192.168.1.20:47100".into(), "192.168.1.21:47100".into()],
            Some(LocalNetworkOutcome::Done),
            Default::default(),
        ))));
        let policy = AddrPolicy::release();
        let blocked = Arc::new(BTreeSet::from([crate::session_routes::route_id(
            &blocked_lan.uri(),
        )]));
        let (fresh, _) = direct_search(Vec::new(), &policy, &finder, blocked.clone());
        assert!(fresh.candidates.is_empty());
        assert_eq!(
            fresh.later.unwrap().await,
            std::slice::from_ref(&allowed_lan)
        );
        tokio::time::sleep(Duration::from_millis(1)).await;

        let (cached, _) = direct_search(Vec::new(), &policy, &finder, blocked);
        assert_eq!(cached.candidates, [allowed_lan]);
        assert!(cached.later.is_none());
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
        let (search, _) =
            direct_search(vec![lan, tailnet.clone()], &policy, &finder, Arc::default());
        assert_eq!(search.candidates, vec![tailnet]);
    }

    /// Answers each browse with the outcome set now.
    struct Switching(Mutex<LocalNetworkOutcome>);

    impl LocalNetworkBrowser for Switching {
        fn browse(&self, _wait_ms: u32, results: Arc<LocalNetworkBrowse>) {
            results.finish(*self.0.lock().unwrap());
        }
    }

    #[tokio::test(start_paused = true)]
    async fn no_answer_yet_keeps_lan_on() {
        let finder = Arc::new(LanFinder::default());
        assert!(!finder.off_local_network(), "no browser");
        finder.set_browser(Some(Arc::new(Switching(Mutex::new(
            LocalNetworkOutcome::NoLocalNetwork,
        )))));
        assert!(!finder.off_local_network(), "not browsed yet");
        finder.find().await.unwrap();
        tokio::time::sleep(Duration::from_millis(1)).await;
        assert!(finder.off_local_network());
        finder.forget();
        assert!(!finder.off_local_network(), "the network changed");
    }

    #[tokio::test(start_paused = true)]
    async fn an_old_off_wifi_answer_no_longer_keeps_lan_off() {
        let finder = Arc::new(LanFinder::default());
        let browser = Arc::new(Switching(Mutex::new(LocalNetworkOutcome::NoLocalNetwork)));
        finder.set_browser(Some(browser.clone()));
        let policy = AddrPolicy::release();
        let lan = LocalRoute::tcp("192.168.1.20:47100".parse().unwrap());
        let tailnet = LocalRoute::tcp("100.101.102.103:47100".parse().unwrap());
        let saved = vec![lan.clone(), tailnet.clone()];

        // A browse just after the app came back could not see the Wi-Fi.
        finder.find().await.unwrap();
        tokio::time::sleep(Duration::from_millis(1)).await;
        assert!(finder.off_local_network());

        // A minute later that answer no longer counts: LAN candidates go into
        // the QUIC offer again.
        tokio::time::sleep(BROWSE_KEEP).await;
        assert!(!finder.off_local_network());
        assert_eq!(
            finder.last_outcome(),
            Some(LocalNetworkOutcome::NoLocalNetwork),
            "still the reason shown"
        );

        // Saved LAN addresses wait for the new browse; it finds the phone on
        // Wi-Fi, so they are dialled.
        *browser.0.lock().unwrap() = LocalNetworkOutcome::Done;
        let (search, _) = direct_search(saved.clone(), &policy, &finder, Arc::default());
        assert_eq!(search.candidates, std::slice::from_ref(&tailnet));
        assert_eq!(search.later.unwrap().await, std::slice::from_ref(&lan));
        tokio::time::sleep(Duration::from_millis(1)).await;
        assert!(!finder.off_local_network());
        let (search, _) = direct_search(saved.clone(), &policy, &finder, Arc::default());
        assert_eq!(search.candidates, [lan.clone(), tailnet.clone()]);

        // Really off Wi-Fi: once that answer is old, the new browse keeps them out.
        *browser.0.lock().unwrap() = LocalNetworkOutcome::NoLocalNetwork;
        finder.forget();
        finder.find().await.unwrap();
        tokio::time::sleep(BROWSE_KEEP + Duration::from_millis(1)).await;
        let (search, _) = direct_search(saved, &policy, &finder, Arc::default());
        assert_eq!(search.candidates, [tailnet]);
        assert!(search.later.unwrap().await.is_empty());
    }
}
