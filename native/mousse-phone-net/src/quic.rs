//! Direct QUIC (mousse-net Phase 7) on the phone: a computer reached through the
//! relay is punched to over UDP, and a QUIC path that comes up takes over.
//!
//! This follows the desktop helper (`mousse-helper` `app/quic.rs`), on the
//! phone's own sessions:
//!
//! - **On.** Not a user setting: the engine turns it on at start whenever the
//!   `quic` feature is built in ([`DirectQuic::set_on`]); leaving the feature out
//!   is the kill switch. On: one [`Puncher`] for the app, caller side only (the
//!   phone never serves a host). Off: no [`Puncher`], no UDP socket, relay dials
//!   offer relay version 1 only, no attempts; turning it off closes the socket
//!   and with it any QUIC path, and the session goes back through the relay.
//! - **When.** Only on a live relayed session to a computer where this phone has
//!   an owner grant, only in the foreground, on mousse-net's [`PunchSchedule`]
//!   with [`PUNCH_LIMITS`]: the first attempt goes at once, then after waits
//!   that double from 10 s to 60 s, each within a fifth either way, for as long
//!   as the app stays in the foreground on the relay, with no cap. A busy answer
//!   waits as the computer asks and is not counted ([`after_miss`]). A network
//!   change or a return to the foreground starts them over at once.
//! - **Which path.** LAN and explicit direct paths take priority. A punched
//!   path takes over from the relay after its app hello and probation.
//! - **Flaps.** A QUIC path that ends by itself within the session's stable
//!   window holds attempts off, doubling, apart from the TCP direct paths
//!   ([`PathKind::Quic`]).
//! - **Mobile lifecycle.** A network change rebinds the socket and cancels
//!   attempts ([`Puncher::network_changed`]); the background suspends it (QUIC
//!   paths close, sockets drop) and the foreground resumes it.
//! - **Never stored.** A punched address is not noted as a route.

pub(crate) use mousse_net_io::upgrade::PunchSchedule;
use mousse_net_io::upgrade::{FlapLimits, PathFlaps, PathKind, PunchLimits};
use std::time::Duration;
use tokio::time::Instant;

#[cfg(not(feature = "quic"))]
pub(crate) use disabled::DirectQuic;
#[cfg(feature = "quic")]
pub(crate) use enabled::DirectQuic;

/// How attempts to one computer are spaced: waits double from 10 s to 60 s and
/// never run out while the app is in the foreground. The relay carries the
/// session meanwhile, and an attempt is at most 70 small datagrams and one relay
/// observation. The first wait stays above the computer's own 10 s between
/// attempts for one grant (an attempt ends 4 s after its offer).
pub(crate) const PUNCH_LIMITS: PunchLimits = PunchLimits {
    first: Duration::from_secs(10),
    longest: Duration::from_secs(60),
    per_network: u64::MAX,
};

/// How long a punch that could not go waits before looking again.
pub(crate) const LATER: Duration = Duration::from_millis(500);

/// What an attempt that gave no path does to the computer's schedule, at `now`.
/// Failed: counted, and the next wait doubles up to the longest. Busy: the
/// computer still holds an earlier attempt, so this one never ran; wait as it
/// asks, not counted and with the backoff where it was. Later: nothing went
/// out; look again shortly. Stop: the schedule is not used again on this
/// session.
pub(crate) fn after_miss(schedule: &mut PunchSchedule, miss: &PunchMiss, now: Instant) {
    match miss {
        PunchMiss::Failed(_) => schedule.failed(now),
        PunchMiss::Busy(secs) => schedule.later(now, mousse_net_io::upgrade::busy_wait(*secs)),
        PunchMiss::Later(_) => schedule.later(now, mousse_net_io::upgrade::jitter(LATER)),
        PunchMiss::Stop(_) => {}
    }
}
/// The longest one attempt may take, round trips included. A blocked UDP path
/// ends the punch itself well inside this; it is only a guard.
pub(crate) const PUNCH_WITHIN: Duration = Duration::from_secs(10);
/// Whether this phone punches to a computer where its grant has `role` (as
/// stored). Until a per-computer "connect directly" setting exists, only the
/// owner's own computers: addresses go to no one else.
pub(crate) fn punches_for(role: &str) -> bool {
    let role = role
        .strip_prefix("Role(\"")
        .and_then(|role| role.strip_suffix("\")"))
        .unwrap_or(role);
    role == "owner"
}

/// A fresh schedule for one computer's worker. The worker keeps it across relay
/// reconnects and starts it over itself (`rearm`), so the network generation
/// (which only [`mousse_net_io::upgrade::PunchBudgets`] reads) stays 0.
pub(crate) fn punch_schedule() -> PunchSchedule {
    PunchSchedule::new(PUNCH_LIMITS, 0)
}

type NetworkFingerprint = u64;
type PeerPin = mousse_net_core::identity::PublicKey;

#[derive(Default)]
struct NetworkFlaps {
    holds: PathFlaps,
    worked: std::collections::HashSet<PeerPin>,
}

/// Hold-offs and proven peers are scoped to the local network and kept when
/// moving between networks.
#[derive(Default)]
pub(crate) struct QuicFlaps(std::sync::Mutex<FlapMemory>);

#[derive(Default)]
struct FlapMemory {
    network: Option<NetworkFingerprint>,
    recent: std::collections::VecDeque<(NetworkFingerprint, NetworkFlaps)>,
}

impl QuicFlaps {
    fn on_network<T>(&self, f: impl FnOnce(&mut NetworkFlaps) -> T) -> T {
        let mut memory = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let network = *memory.network.get_or_insert_with(network_fingerprint);
        let entry = memory.recent.iter().position(|(key, _)| *key == network);
        let (_, mut flaps) = entry
            .and_then(|index| memory.recent.remove(index))
            .unwrap_or_default();
        let result = f(&mut flaps);
        memory.recent.push_front((network, flaps));
        memory.recent.truncate(8);
        result
    }

    pub fn down(&self, pin: PeerPin, lasted: Duration) -> Option<Duration> {
        let limits = FlapLimits {
            stable: crate::direct::DIRECT_STABLE,
            first: crate::direct::FLAP_HOLD_FIRST,
            longest: crate::direct::FLAP_HOLD_MAX,
        };
        self.on_network(|flaps| {
            flaps
                .holds
                .down(pin, PathKind::Quic, lasted, limits, Instant::now)
        })
    }

    pub fn held_off(&self, pin: &PeerPin, now: Instant) -> Option<Instant> {
        self.on_network(|flaps| flaps.holds.held_off(pin, PathKind::Quic, now))
    }

    pub fn network_changed(&self) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).network = None;
    }

    pub fn worked_now(&self, pin: PeerPin) {
        self.on_network(|flaps| flaps.worked.insert(pin));
    }

    pub fn has_worked(&self, pin: &PeerPin) -> bool {
        self.on_network(|flaps| flaps.worked.contains(pin))
    }

    #[cfg(test)]
    pub fn test_network(&self, fingerprint: NetworkFingerprint) {
        self.0.lock().unwrap().network = Some(fingerprint);
    }
}

#[cfg(feature = "quic")]
fn network_fingerprint() -> NetworkFingerprint {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut interfaces = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter(|interface| interface.is_oper_up() && !interface.is_loopback())
        .map(|interface| (interface.ip(), interface.name))
        .collect::<Vec<_>>();
    interfaces.sort_unstable();
    let mut hash = DefaultHasher::new();
    interfaces.hash(&mut hash);
    hash.finish()
}

#[cfg(not(feature = "quic"))]
fn network_fingerprint() -> NetworkFingerprint {
    0
}

/// Why one attempt gave no QUIC path.
#[derive(Debug)]
#[cfg_attr(not(feature = "quic"), allow(dead_code))]
pub(crate) enum PunchMiss {
    /// No path this time: try again on the schedule.
    Failed(String),
    /// The computer is busy with another attempt: retry after this many seconds.
    Busy(u64),
    /// Not now, nothing sent: this phone has direct QUIC off or is in the
    /// background, or another path change holds the computer's path turn.
    Later(String),
    /// Nothing to punch for on this session: the computer has punch off, or is too
    /// old.
    Stop(String),
}

#[cfg(feature = "quic")]
mod enabled {
    use super::{PunchMiss, QuicFlaps};
    use mousse_net_core::{
        identity::PublicKey,
        punch::{classify, AddrClass, Candidate, LanInterface, LanScope},
        ConnectionId,
    };
    use mousse_net_io::{
        punch::{Leg, Ports, PunchError, PunchReport, Puncher, ViewFn},
        quic::{Socket, SocketConfig},
        relay::ObserveToken,
        Caller, Connection, SystemClock,
    };
    use std::{
        net::{IpAddr, SocketAddr},
        sync::{
            atomic::{AtomicBool, Ordering},
            Arc, Mutex, Weak,
        },
    };

    /// Interface name prefixes of cellular links (Android, iOS): their private
    /// addresses are the carrier's, not a local network's.
    const CELLULAR: [&str; 5] = ["rmnet", "ccmni", "pdp_ip", "v4-", "clat"];

    /// The app's direct QUIC state: the switch and, once it was first on, the
    /// [`Puncher`] with its UDP socket.
    #[derive(Default)]
    pub(crate) struct DirectQuic {
        on: AtomicBool,
        /// The app is in the foreground: new punches only then.
        foreground: Arc<AtomicBool>,
        /// The socket may be open: from a return to the foreground until the
        /// background grace ends ([`DirectQuic::sleep`]), so a quick app switch keeps
        /// its QUIC path.
        awake: AtomicBool,
        /// Whether this phone is on a local network now; `false` once a browse
        /// said it is not (mobile data only).
        lan: Arc<AtomicBool>,
        /// Serializes the switch, the foreground and sleep: the puncher is enabled
        /// exactly while the switch is on and the app is awake, so no queued resume
        /// reopens the socket after the background grace.
        puncher: Mutex<Option<Arc<Puncher>>>,
        /// Observe tokens of relayed connections that came up in the background,
        /// handed to the puncher on return (observing sends over UDP).
        pending: Mutex<Vec<(Weak<Connection>, ObserveToken)>>,
        pub(crate) flaps: QuicFlaps,
        /// Tests: the punch view to use instead of this device's interfaces.
        #[cfg(test)]
        test_view: Mutex<Option<ViewFn>>,
    }

    impl DirectQuic {
        /// Tests: direct QUIC with its own punch view.
        #[cfg(test)]
        pub(crate) fn with_view(view: ViewFn) -> Self {
            let quic = Self::default();
            *quic.test_view.lock().unwrap() = Some(view);
            quic
        }

        /// Tests: whether a UDP socket exists at all (the puncher owns the only one),
        /// and whether it is bound now.
        #[cfg(test)]
        pub(crate) fn socket_state(&self) -> (bool, bool) {
            match self.puncher.lock().unwrap().as_ref() {
                None => (false, false),
                Some(p) => (
                    true,
                    p.socket().is_bound(false) || p.socket().is_bound(true),
                ),
            }
        }

        /// Tests: how many tokens wait for the foreground.
        #[cfg(test)]
        pub(crate) fn pending_tokens(&self) -> usize {
            self.pending.lock().unwrap().len()
        }

        /// Whether direct QUIC is on.
        pub fn on(&self) -> bool {
            self.on.load(Ordering::SeqCst)
        }

        /// Whether direct QUIC is built in.
        pub fn built() -> bool {
            true
        }

        /// Turn direct QUIC on or off. The first "on" makes the puncher (its socket
        /// binds on first use, in the foreground only); "off" cancels attempts,
        /// closes QUIC paths and drops the socket.
        pub fn set_on(&self, on: bool) {
            let mut puncher = self.puncher.lock().unwrap();
            self.on.store(on, Ordering::SeqCst);
            if on && puncher.is_none() {
                let Ok(runtime) = crate::pairing::runtime() else {
                    self.on.store(false, Ordering::SeqCst);
                    return;
                };
                let _entered = runtime.enter();
                let (socket, inbound) = Socket::new(SocketConfig::default());
                let made = Puncher::start(
                    socket,
                    inbound.punch,
                    Arc::new(SystemClock::new()),
                    self.view(),
                );
                made.attach_observe(inbound.observe);
                // Each attempt's counts and reasons, as a `quic report` row
                // of the speed log (Connection and speed), keyed like the
                // computer's other rows (`connect`, `direct`, `quic`) so
                // each computer's results read apart. The report's own
                // text holds no address, identity, token or attempt id.
                made.set_report_sink(Some(Arc::new(|r: PunchReport| {
                    let peer = mousse_net_io::store::hex(r.peer.as_bytes());
                    // Failed attempts in a row with the same outcome are one
                    // row with a count, as the computer's `quic` rows.
                    let repeat = (r.outcome != "won").then_some(r.outcome);
                    crate::perf::record(
                        "quic report",
                        &crate::perf::short(&peer),
                        &peer,
                        &format!("{}; {r}", r.outcome),
                        repeat,
                    );
                })));
                *puncher = Some(made);
            }
            if !on {
                self.pending.lock().unwrap().clear();
            }
            if let Some(puncher) = puncher.as_ref() {
                self.apply(puncher);
            }
        }

        /// Enable the puncher exactly while the switch is on and the app is in the
        /// foreground. Called with `self.puncher` locked. Enabling queues the
        /// puncher's own resume (gated on enabled); disabling cancels attempts,
        /// closes QUIC paths and the socket.
        fn apply(&self, puncher: &Puncher) {
            puncher.set_enabled(self.on() && self.awake.load(Ordering::SeqCst));
        }

        /// This phone's punch view.
        #[cfg(not(test))]
        fn view(&self) -> ViewFn {
            view(self.lan.clone())
        }

        #[cfg(test)]
        fn view(&self) -> ViewFn {
            let chosen = self.test_view.lock().unwrap().clone();
            chosen.unwrap_or_else(|| view(self.lan.clone()))
        }

        /// The puncher, while the switch is on.
        fn puncher(&self) -> Option<Arc<Puncher>> {
            if !self.on() {
                return None;
            }
            self.puncher.lock().unwrap().clone()
        }

        /// Whether relay dials should ask for an observe token (relay version 2).
        pub fn observe(&self) -> bool {
            self.on()
        }

        /// The relayed connection `conn` came with `token`: the puncher observes
        /// this phone's public address through it, and forgets it when `conn`
        /// closes.
        /// In the background it is kept, and handed over on return.
        pub fn set_token(&self, conn: &Arc<Connection>, token: Option<ObserveToken>) {
            // Under the lifecycle lock: a return to the foreground either sees this
            // token queued or comes before it, which then registers it here.
            let puncher = self.puncher.lock().unwrap();
            let (Some(puncher), Some(token)) = (puncher.as_ref().filter(|_| self.on()), token)
            else {
                return;
            };
            if !self.foreground.load(Ordering::SeqCst) {
                let mut pending = self.pending.lock().unwrap();
                pending.retain(|(conn, _)| conn.strong_count() > 0);
                pending.push((Arc::downgrade(conn), token));
                return;
            }
            Self::register(puncher, conn, token);
        }

        /// Give `token` of the relayed `conn` to the puncher, until `conn` closes.
        /// Runs inside the engine's runtime: the puncher and this spawn tasks, and
        /// the app's lifecycle calls come from outside it.
        fn register(puncher: &Arc<Puncher>, conn: &Arc<Connection>, token: ObserveToken) {
            let Ok(runtime) = crate::pairing::runtime() else {
                return;
            };
            let _entered = runtime.enter();
            let id: ConnectionId = conn.id();
            puncher.set_token(Leg::Caller, id, token);
            let (conn, puncher) = (conn.clone(), Arc::downgrade(puncher));
            tokio::spawn(async move {
                conn.closed().await;
                if let Some(puncher) = puncher.upgrade() {
                    puncher.forget_token(Leg::Caller, id);
                }
            });
        }

        /// The phone's network changed: new socket, attempts cancelled. Whether the
        /// phone is on a local network is learned again from the next browse.
        pub fn network_changed(&self) {
            self.lan.store(true, Ordering::SeqCst);
            self.flaps.network_changed();
            if let Some(puncher) = self.puncher() {
                if self.awake.load(Ordering::SeqCst) {
                    puncher.network_changed();
                }
            }
        }

        /// What the last browse found: off a local network, no LAN candidates.
        pub fn set_on_lan(&self, lan: bool) {
            self.lan.store(lan, Ordering::SeqCst);
        }

        /// The app went to the background (`false`) or came back (`true`). In the
        /// background attempts stop, QUIC paths close and the socket is dropped;
        /// back, it binds again on first use. Never blocks.
        pub fn set_foreground(&self, foreground: bool) {
            let puncher = self.puncher.lock().unwrap();
            self.foreground.store(foreground, Ordering::SeqCst);
            // Leaving only stops new punches: the socket and its QUIC paths stay
            // until the background grace ends (`sleep`), so a quick switch to
            // another app keeps the connection.
            if foreground {
                self.awake.store(true, Ordering::SeqCst);
            }
            let Some(puncher) = puncher.as_ref() else {
                return;
            };
            // Back: enabled, and the puncher's own resume reopens the socket.
            self.apply(puncher);
            if foreground && self.on() {
                let pending = std::mem::take(&mut *self.pending.lock().unwrap());
                for (conn, token) in pending {
                    if let Some(conn) = conn.upgrade() {
                        Self::register(puncher, &conn, token);
                    }
                }
            }
        }

        /// The background grace ended (or the engine stopped): attempts stop, QUIC
        /// paths close and the socket closes until the app is back. Never blocks.
        pub fn sleep(&self) {
            let puncher = self.puncher.lock().unwrap();
            if self.foreground.load(Ordering::SeqCst) {
                // Back before the grace ended: nothing to do.
                return;
            }
            self.awake.store(false, Ordering::SeqCst);
            if let Some(puncher) = puncher.as_ref() {
                self.apply(puncher);
            }
        }

        /// Whether punching may run now: on, and in the foreground.
        pub fn may_punch(&self) -> bool {
            self.on() && self.foreground.load(Ordering::SeqCst)
        }

        /// One attempt over the live relayed `relayed` to the computer pinned as
        /// `pin`: a candidate path (authenticated, not yet current) and the address
        /// it runs to.
        pub async fn punch(
            &self,
            caller: &Arc<Caller>,
            relayed: &Connection,
            pin: PublicKey,
        ) -> Result<(Connection, SocketAddr), PunchMiss> {
            let Some(puncher) = self.puncher() else {
                return Err(PunchMiss::Later("direct QUIC is off".into()));
            };
            if !self.foreground.load(Ordering::SeqCst) {
                return Err(PunchMiss::Later("in the background".into()));
            }
            // Just back: the socket may not be open again yet. This reopens it now
            // (gated like the puncher's own resume, so never in the background).
            if let Err(error) = puncher.resume().await {
                return Err(PunchMiss::Failed(format!("socket: {error}")));
            }
            match puncher.punch(caller, relayed, pin).await {
                Ok((conn, reached)) => Ok((conn, reached.addr)),
                Err(PunchError::Busy(secs)) => Err(PunchMiss::Busy(secs)),
                // Switched off here while it ran.
                Err(error @ PunchError::Disabled) => Err(PunchMiss::Later(error.to_string())),
                Err(error @ (PunchError::HostDisabled | PunchError::Unsupported)) => {
                    Err(PunchMiss::Stop(error.to_string()))
                }
                Err(error) => Err(PunchMiss::Failed(error.to_string())),
            }
        }
    }

    /// This phone's punch view: its local network's private IPv4 addresses on the
    /// bound port, while it is on one. Cellular, link-local and down interfaces
    /// are left out.
    fn view(lan: Arc<AtomicBool>) -> ViewFn {
        Arc::new(move |ports: Ports| {
            let on_lan = lan.load(Ordering::SeqCst);
            let mut candidates = Vec::new();
            let mut interfaces = Vec::new();
            // IPv4 LAN candidates on the IPv4 socket's port, when it is bound.
            if let (true, Some(port)) = (on_lan, ports.v4) {
                for interface in if_addrs::get_if_addrs().unwrap_or_default() {
                    if CELLULAR
                        .iter()
                        .any(|prefix| interface.name.starts_with(prefix))
                    {
                        continue;
                    }
                    if let if_addrs::IfAddr::V4(v4) = &interface.addr {
                        // As the desktop: only up, private, not link-local.
                        if !interface.is_oper_up()
                            || v4.ip.is_link_local()
                            || classify(IpAddr::V4(v4.ip)) != AddrClass::Lan
                        {
                            continue;
                        }
                        interfaces.push(LanInterface {
                            addr: IpAddr::V4(v4.ip),
                            prefix: v4.prefixlen,
                        });
                        candidates.push(Candidate::new(SocketAddr::from((v4.ip, port))));
                    }
                }
            }
            (
                candidates,
                LanScope {
                    lan_way: on_lan,
                    interfaces,
                    loopback: false,
                },
            )
        })
    }
}

#[cfg(not(feature = "quic"))]
mod disabled {
    use super::{PunchMiss, QuicFlaps};
    use mousse_net_core::identity::PublicKey;
    use mousse_net_io::{relay::ObserveToken, Caller, Connection};
    use std::{net::SocketAddr, sync::Arc};

    /// Direct QUIC is not built in: always off.
    #[derive(Default)]
    pub(crate) struct DirectQuic {
        pub(crate) flaps: QuicFlaps,
    }

    impl DirectQuic {
        pub fn on(&self) -> bool {
            false
        }
        pub fn built() -> bool {
            false
        }
        pub fn set_on(&self, _on: bool) {}
        pub fn observe(&self) -> bool {
            false
        }
        pub fn set_token(&self, _conn: &Arc<Connection>, _token: Option<ObserveToken>) {}
        pub fn network_changed(&self) {
            self.flaps.network_changed();
        }
        pub fn set_on_lan(&self, _lan: bool) {}
        pub fn set_foreground(&self, _foreground: bool) {}
        pub fn sleep(&self) {}
        pub fn may_punch(&self) -> bool {
            false
        }
        pub async fn punch(
            &self,
            _caller: &Arc<Caller>,
            _relayed: &Connection,
            _pin: PublicKey,
        ) -> Result<(Connection, SocketAddr), PunchMiss> {
            Err(PunchMiss::Later("direct QUIC is not built in".into()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use mousse_net_core::identity::SoftwareKey;

    fn pin() -> mousse_net_core::identity::PublicKey {
        SoftwareKey::generate(&mut mousse_net_io::rng::os_rng()).public_key()
    }

    #[test]
    fn only_owner_grants_punch() {
        assert!(punches_for("owner"));
        assert!(punches_for("Role(\"owner\")"));
        assert!(!punches_for("member"));
        assert!(!punches_for("viewer"));
        assert!(!punches_for(""));
    }

    fn wait(s: &PunchSchedule, now: Instant) -> Duration {
        s.due(now).expect("attempts never run out") - now
    }

    fn between(d: Duration, lo: u64, hi: u64) -> bool {
        d >= Duration::from_secs(lo) && d <= Duration::from_secs(hi)
    }

    /// The phone's limits on mousse-net's schedule: at once, then 10 s within a
    /// fifth, doubling to 60 s, and on at 60 s with no cap; `rearm` (a network
    /// change, the foreground) starts over at once.
    #[tokio::test(start_paused = true)]
    async fn attempts_go_at_once_then_back_off_to_a_minute_and_keep_going() {
        let now = Instant::now();
        let mut s = punch_schedule();
        assert_eq!(s.due(now), Some(now));
        let mut waits = Vec::new();
        for _ in 0..40 {
            after_miss(&mut s, &PunchMiss::Failed("unanswered".into()), now);
            waits.push(wait(&s, now));
        }
        assert!(between(waits[0], 8, 12), "{waits:?}");
        assert!(between(waits[1], 16, 24), "{waits:?}");
        assert!(between(waits[2], 32, 48), "{waits:?}");
        assert!(waits[3..].iter().all(|w| between(*w, 48, 72)), "{waits:?}");
        assert_eq!(s.tries(), 40);
        s.rearm(0);
        assert_eq!(s.due(now), Some(now));
    }

    /// A busy answer waits as the computer asks and is not an attempt: the count
    /// and the backoff stay where they were. A turn held by another path change
    /// looks again within a second, also uncounted.
    #[tokio::test(start_paused = true)]
    async fn busy_and_later_are_not_counted() {
        let now = Instant::now();
        let mut s = punch_schedule();
        after_miss(&mut s, &PunchMiss::Failed("unanswered".into()), now);
        assert_eq!(s.tries(), 1);
        after_miss(&mut s, &PunchMiss::Busy(7), now);
        assert_eq!(wait(&s, now), Duration::from_secs(7));
        after_miss(&mut s, &PunchMiss::Busy(0), now);
        assert_eq!(wait(&s, now), Duration::from_secs(1), "at least a second");
        after_miss(&mut s, &PunchMiss::Later("turn".into()), now);
        assert!(wait(&s, now) <= Duration::from_millis(600));
        assert_eq!(s.tries(), 1, "busy or later counted as an attempt");
        // The next failure takes the second wait (16-24 s), as if busy never came.
        after_miss(&mut s, &PunchMiss::Failed("unanswered".into()), now);
        assert!(between(wait(&s, now), 16, 24), "{:?}", wait(&s, now));
        assert_eq!(s.tries(), 2);
        after_miss(&mut s, &PunchMiss::Stop("off".into()), now);
        assert_eq!(s.tries(), 2);
    }

    /// A QUIC path that flaps holds attempts off, doubling, apart from the LAN;
    /// one that lasts clears it.
    #[tokio::test(start_paused = true)]
    async fn a_flapping_quic_path_is_held_off() {
        let flaps = QuicFlaps::default();
        let pin = pin();
        let now = Instant::now();
        assert_eq!(flaps.held_off(&pin, now), None);
        assert_eq!(
            flaps.down(pin, Duration::from_secs(5)),
            Some(crate::direct::FLAP_HOLD_FIRST)
        );
        assert_eq!(
            flaps.held_off(&pin, now),
            Some(now + crate::direct::FLAP_HOLD_FIRST)
        );
        assert_eq!(
            flaps.on_network(|network| network.holds.held_off(&pin, PathKind::Lan, now)),
            None,
            "a QUIC flap held the LAN off"
        );
        assert_eq!(
            flaps.down(pin, Duration::from_secs(5)),
            Some(crate::direct::FLAP_HOLD_FIRST * 2)
        );
        assert_eq!(flaps.down(pin, crate::direct::DIRECT_STABLE), None);
        assert_eq!(flaps.held_off(&pin, now), None);
    }

    #[test]
    fn flap_memory_is_scoped_to_the_peer_and_survives_return_to_the_network() {
        let flaps = QuicFlaps::default();
        let pin = pin();
        let now = Instant::now();
        flaps.test_network(1);
        flaps.worked_now(pin);
        assert!(flaps.down(pin, Duration::from_secs(5)).is_some());
        flaps.test_network(2);
        assert!(!flaps.has_worked(&pin));
        assert_eq!(flaps.held_off(&pin, now), None);
        flaps.test_network(1);
        assert!(flaps.has_worked(&pin));
        assert!(flaps.held_off(&pin, now).is_some());
    }

    #[test]
    fn off_by_default() {
        assert!(!DirectQuic::default().on());
        assert!(!DirectQuic::default().observe());
        assert!(!DirectQuic::default().may_punch());
    }
}

/// The phone's direct QUIC against a real mousse-net host on loopback: a live
/// "relayed" connection (accepted as a relay leg) to a paired computer, and the
/// host's own puncher. Loopback stands in for the LAN on both sides.
#[cfg(all(test, feature = "quic"))]
mod loopback_tests {
    use super::*;
    use mousse_net_core::{
        grants::OwnerRef,
        identity::{PublicKey, SoftwareKey},
        mux::PriorityClass,
        pairing::{Arrival, CpaceExchangeFactory, InvitationKind, Ticket},
        punch::{Candidate, LanScope, PUNCH_LABEL},
        ErrorCode,
    };
    use mousse_net_io::{
        pipe::{connect_tcp, route_from_addr, route_uri},
        punch::{Puncher, ViewFn},
        quic::{Socket, SocketConfig},
        rng::os_rng,
        Caller, Connection, Host, HostConfig, HostEvent, Limits, ManualClock, SharedSigner,
    };
    use std::{
        net::{Ipv4Addr, SocketAddr},
        sync::Arc,
    };
    use tokio::net::TcpListener;

    const WAIT: Duration = Duration::from_secs(8);

    async fn within<T>(what: &str, fut: impl std::future::Future<Output = T>) -> T {
        tokio::time::timeout(WAIT, fut)
            .await
            .unwrap_or_else(|_| panic!("timed out: {what}"))
    }

    fn signer() -> SharedSigner {
        Arc::new(SoftwareKey::generate(&mut os_rng()))
    }

    fn loopback_view() -> ViewFn {
        Arc::new(|ports: mousse_net_io::punch::Ports| {
            (
                ports
                    .v4
                    .map(|port| Candidate::new(SocketAddr::from((Ipv4Addr::LOCALHOST, port))))
                    .into_iter()
                    .collect(),
                LanScope {
                    lan_way: true,
                    interfaces: vec![],
                    loopback: true,
                },
            )
        })
    }

    /// No candidates and no LAN: a phone on mobile data whose relay gave no
    /// observe token (or whose UDP is blocked).
    fn nothing_view() -> ViewFn {
        Arc::new(|_| (Vec::new(), LanScope::default()))
    }

    async fn echo(conn: &Connection) {
        let mut stream = within(
            "open",
            conn.open_stream(PriorityClass::Interactive, "terminal"),
        )
        .await
        .unwrap();
        stream.writer.write(b"hello").await.unwrap();
        let mut got = Vec::new();
        while got.len() < 5 {
            got.extend(within("echo", stream.reader.read()).await.unwrap().unwrap());
        }
        assert_eq!(got, b"hello");
    }

    fn serve(host: Host, puncher: Arc<Puncher>, conn: Connection) {
        let conn = Arc::new(conn);
        tokio::spawn(async move {
            while let Some(stream) = conn.accept_stream().await {
                if stream.label() == PUNCH_LABEL {
                    let (host, puncher, conn) = (host.clone(), puncher.clone(), conn.clone());
                    tokio::spawn(async move { puncher.serve_punch(&host, &conn, stream).await });
                    continue;
                }
                tokio::spawn(async move {
                    let (mut rd, wr) = stream.split();
                    while let Ok(Some(bytes)) = rd.read().await {
                        if wr.write(&bytes).await.is_err() {
                            return;
                        }
                    }
                    wr.finish();
                });
            }
        });
    }

    struct Computer {
        host: Host,
        puncher: Arc<Puncher>,
        relay: SocketAddr,
        caller: Arc<Caller>,
        relayed: Connection,
    }

    impl Computer {
        fn pin(&self) -> PublicKey {
            self.host.identity()
        }
    }

    /// A paired computer with direct QUIC on, and a live relayed connection to it.
    async fn computer() -> Computer {
        let clock = Arc::new(ManualClock::new());
        let config = HostConfig {
            name: "studio".into(),
            state_dir: None,
            owner: OwnerRef::from_bytes([0x5a; 16]),
            limits: Limits::DEFAULT,
            clock: clock.clone(),
            ticket_identity: None,
            streams: None,
        };
        let (host, mut events) = Host::new(signer(), config, CpaceExchangeFactory).unwrap();
        // Pairing listener.
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();
        {
            let host = host.clone();
            tokio::spawn(async move {
                while let Ok((tcp, _)) = listener.accept().await {
                    let host = host.clone();
                    tokio::spawn(async move {
                        // Kept and served until it ends: dropping it would close it.
                        if let Ok(conn) = host.accept(tcp).await {
                            while conn.accept_stream().await.is_some() {}
                        }
                    });
                }
            });
        }
        let caller = Arc::new(Caller::new(
            signer(),
            Arc::new(ManualClock::new()),
            Limits::DEFAULT,
        ));
        let created = host
            .invite(
                InvitationKind::InPerson,
                vec![route_uri(&route_from_addr(addr))],
            )
            .unwrap();
        let ticket = Ticket::from_fragment(&created.fragment).unwrap();
        let pipe = connect_tcp(&route_from_addr(addr)).await.unwrap();
        let join = caller.join(pipe, &ticket, Arrival::InAppScan, "phone");
        let approve = async {
            loop {
                match within("approval", events.recv()).await {
                    Some(HostEvent::ApprovalRequested(request)) => {
                        host.approve(&request).unwrap();
                        return;
                    }
                    Some(_) => continue,
                    None => panic!("host events ended"),
                }
            }
        };
        let (joined, ()) = tokio::join!(within("join", join), approve);
        drop(joined.unwrap());

        let (socket, inbound) = Socket::new(SocketConfig {
            v4: (Ipv4Addr::LOCALHOST, 0).into(),
            ..SocketConfig::default()
        });
        let puncher = Puncher::start(socket, inbound.punch, clock, loopback_view());
        puncher.serve_host(
            host.clone(),
            Arc::new(|conn: Connection| {
                tokio::spawn(async move {
                    while let Some(stream) = conn.accept_stream().await {
                        tokio::spawn(async move {
                            let (mut rd, wr) = stream.split();
                            while let Ok(Some(bytes)) = rd.read().await {
                                if wr.write(&bytes).await.is_err() {
                                    return;
                                }
                            }
                            wr.finish();
                        });
                    }
                });
            }),
        );
        // The "relay": any live connection the host accepts as a relay leg.
        let relay_listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let relay = relay_listener.local_addr().unwrap();
        {
            let (host, puncher) = (host.clone(), puncher.clone());
            tokio::spawn(async move {
                while let Ok((tcp, _)) = relay_listener.accept().await {
                    if let Ok(conn) = host.accept_relay(tcp).await {
                        serve(host.clone(), puncher.clone(), conn);
                    }
                }
            });
        }
        let pipe = tokio::net::TcpStream::connect(relay).await.unwrap();
        let relayed = within("relayed dial", caller.dial(pipe, host.identity()))
            .await
            .unwrap();
        relayed.hello_minor().await;
        Computer {
            host,
            puncher,
            relay,
            caller,
            relayed,
        }
    }

    /// Off (the feature left out, or turned off inside) the phone makes no UDP
    /// socket at all, whatever the session does: the lifecycle calls, a relayed
    /// connection, a punch asked for.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn with_the_switch_off_nothing_touches_udp() {
        let c = computer().await;
        let quic = DirectQuic::with_view(loopback_view());
        quic.set_foreground(true);
        quic.network_changed();
        quic.set_on_lan(true);
        quic.set_token(
            &Arc::new(
                c.caller
                    .dial(
                        tokio::net::TcpStream::connect(c.relay).await.unwrap(),
                        c.pin(),
                    )
                    .await
                    .unwrap(),
            ),
            None,
        );
        assert!(!quic.observe(), "relay dials would offer version 2");
        assert!(!quic.may_punch());
        let refused = quic.punch(&c.caller, &c.relayed, c.pin()).await;
        assert!(matches!(refused, Err(PunchMiss::Later(_))), "{refused:?}");
        quic.set_foreground(false);
        quic.set_foreground(true);
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(quic.socket_state(), (false, false), "a UDP socket was made");
        echo(&c.relayed).await;
        c.host.close_all(ErrorCode::NoError);
    }

    /// Switched on in the foreground, the phone punches to its computer; the QUIC
    /// path is a candidate path that, once reopened, carries the session.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_punch_gives_a_quic_path_that_carries_the_session() {
        let c = computer().await;
        let quic = DirectQuic::with_view(loopback_view());
        quic.set_foreground(true);
        quic.set_on(true);
        assert!(quic.observe() && quic.may_punch());
        let (conn, addr) = within("punch", quic.punch(&c.caller, &c.relayed, c.pin()))
            .await
            .unwrap();
        assert_eq!(addr.ip(), Ipv4Addr::LOCALHOST);
        assert_eq!(quic.socket_state(), (true, true));
        assert!(c.caller.is_reopening(&conn), "not a candidate path");
        c.caller.reopened(&conn).unwrap();
        echo(&conn).await;
        c.host.close_all(ErrorCode::NoError);
    }

    /// Turning the switch on, or off and on again, in the background never binds
    /// the socket: the puncher stays disabled until the app is back, so no queued
    /// resume can reopen it. Back, it binds on the next punch.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_switch_in_the_background_keeps_the_socket_closed() {
        let c = computer().await;
        let quic = DirectQuic::with_view(loopback_view());
        quic.set_foreground(false);
        for on in [true, false, true] {
            quic.set_on(on);
            tokio::time::sleep(Duration::from_millis(50)).await;
            assert!(!quic.socket_state().1, "bound in the background");
        }
        assert!(!quic.may_punch());
        quic.set_foreground(true);
        within(
            "punch on return",
            quic.punch(&c.caller, &c.relayed, c.pin()),
        )
        .await
        .unwrap();
        assert_eq!(quic.socket_state(), (true, true));
        quic.set_on(false);
        c.host.close_all(ErrorCode::NoError);
    }

    /// A relayed connection's observe token that came in the background is handed
    /// over on return, even when the app's call comes from outside the runtime.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_token_from_the_background_is_handed_over_on_return() {
        let c = computer().await;
        let quic = Arc::new(DirectQuic::with_view(loopback_view()));
        quic.set_on(true);
        quic.set_foreground(false);
        let token = mousse_net_io::relay::ObserveToken::new(
            mousse_net_core::relay::ObserveSecret::from_bytes([7; 32]),
            "127.0.0.1:9".parse().unwrap(),
        );
        let relayed = Arc::new(
            c.caller
                .dial(
                    tokio::net::TcpStream::connect(c.relay).await.unwrap(),
                    c.pin(),
                )
                .await
                .unwrap(),
        );
        quic.set_token(&relayed, Some(token));
        assert_eq!(quic.pending_tokens(), 1);
        let back = quic.clone();
        std::thread::spawn(move || back.set_foreground(true))
            .join()
            .expect("the return panicked outside the runtime");
        assert_eq!(quic.pending_tokens(), 0);
        quic.set_on(false);
        c.host.close_all(ErrorCode::NoError);
    }

    /// Leaving the app keeps the socket and the QUIC path (a quick switch to
    /// another app stays connected) but starts no punch; the end of the background
    /// grace (`sleep`) and the switch going off close them. Back in the foreground
    /// it punches again.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_background_and_the_switch_close_the_socket() {
        let c = computer().await;
        let quic = DirectQuic::with_view(loopback_view());
        quic.set_foreground(true);
        quic.set_on(true);
        let (conn, _) = within("punch", quic.punch(&c.caller, &c.relayed, c.pin()))
            .await
            .unwrap();
        quic.set_foreground(false);
        assert_eq!(quic.socket_state(), (true, true), "closed on leaving");
        assert!(!quic.may_punch(), "punching in the background");
        echo(&conn).await;
        let early = quic.punch(&c.caller, &c.relayed, c.pin()).await;
        assert!(matches!(early, Err(PunchMiss::Later(_))), "{early:?}");
        // Back within the grace: still the same path, nothing to redo.
        quic.set_foreground(true);
        quic.sleep();
        assert_eq!(quic.socket_state(), (true, true), "a late sleep closed it");
        echo(&conn).await;
        // Away past the grace: the socket and the path close.
        quic.set_foreground(false);
        quic.sleep();
        assert_eq!(quic.socket_state(), (true, false), "bound after the grace");
        within("QUIC path closed", conn.closed()).await;
        let refused = quic.punch(&c.caller, &c.relayed, c.pin()).await;
        assert!(matches!(refused, Err(PunchMiss::Later(_))), "{refused:?}");
        // The relayed session is untouched.
        echo(&c.relayed).await;

        // Back in the foreground it punches again over a new relayed session, and
        // lands at once: a won punch clears the computer's 10 s wait for its
        // grant. The old relayed session ends first, as a worker's does when it
        // reconnects; with two relayed sessions to one computer from one caller
        // the new QUIC path never authorizes.
        quic.set_foreground(true);
        c.relayed.close(ErrorCode::NoError);
        within("old relayed closed", c.relayed.closed()).await;
        let relayed = c
            .caller
            .dial(
                tokio::net::TcpStream::connect(c.relay).await.unwrap(),
                c.pin(),
            )
            .await
            .unwrap();
        relayed.hello_minor().await;
        let again = within("punch on return", quic.punch(&c.caller, &relayed, c.pin())).await;
        // A busy or held-back answer fails here: the punch must land, and carry.
        let (again, _) = again.unwrap_or_else(|miss| panic!("no QUIC path on return: {miss:?}"));
        echo(&again).await;
        assert_eq!(quic.socket_state(), (true, true));
        quic.set_on(false);
        assert_eq!(quic.socket_state(), (true, false), "bound while off");
        assert!(!quic.observe());
        c.host.close_all(ErrorCode::NoError);
    }

    /// A computer with direct QUIC off refuses; the session stays on the relay.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_computer_with_punch_off_leaves_the_relay_alone() {
        let c = computer().await;
        c.puncher.set_enabled(false);
        let quic = DirectQuic::with_view(loopback_view());
        quic.set_foreground(true);
        quic.set_on(true);
        let refused = within("punch", quic.punch(&c.caller, &c.relayed, c.pin())).await;
        assert!(matches!(refused, Err(PunchMiss::Stop(_))), "{refused:?}");
        echo(&c.relayed).await;
        c.host.close_all(ErrorCode::NoError);
    }

    /// On mobile data with no observed address and no LAN candidate (UDP blocked,
    /// or a relay without observation) the attempt ends at once, well inside the
    /// probe budget, and the relayed session carries on.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn no_udp_path_ends_quickly_and_costs_the_relay_nothing() {
        let c = computer().await;
        let quic = DirectQuic::with_view(nothing_view());
        quic.set_foreground(true);
        quic.set_on(true);
        let started = tokio::time::Instant::now();
        let failed = within("punch", quic.punch(&c.caller, &c.relayed, c.pin())).await;
        assert!(matches!(failed, Err(PunchMiss::Failed(_))), "{failed:?}");
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "{:?}",
            started.elapsed()
        );
        echo(&c.relayed).await;
        c.host.close_all(ErrorCode::NoError);
    }

    /// Two computers punched at once, one refusing at first and reached on
    /// the retry: each attempt leaves a `quic report` row in the speed log,
    /// under that computer's own key, saying how it ended and which try it
    /// was, with no address in its text.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn each_attempt_leaves_a_report_row_per_computer() {
        let a = computer().await;
        let b = computer().await;
        let quic = DirectQuic::with_view(loopback_view());
        quic.set_foreground(true);
        quic.set_on(true);
        b.puncher.set_enabled(false);
        let (ra, rb) = tokio::join!(
            within("a", quic.punch(&a.caller, &a.relayed, a.pin())),
            within("b", quic.punch(&b.caller, &b.relayed, b.pin())),
        );
        let (conn, _) = ra.unwrap();
        a.caller.reopened(&conn).unwrap();
        assert!(matches!(rb, Err(PunchMiss::Stop(_))), "{rb:?}");
        b.puncher.set_enabled(true);
        let (conn, _) = within("b again", quic.punch(&b.caller, &b.relayed, b.pin()))
            .await
            .unwrap();
        b.caller.reopened(&conn).unwrap();
        let key = |pin: PublicKey| crate::perf::short(&mousse_net_io::store::hex(pin.as_bytes()));
        let rows = |pin: PublicKey| -> Vec<String> {
            crate::perf::perf_spans()
                .into_iter()
                .filter(|s| s.action == "quic report" && s.key == key(pin))
                .filter_map(|s| s.note)
                .collect()
        };
        let a_rows = rows(a.pin());
        let b_rows = rows(b.pin());
        assert_eq!(a_rows.len(), 1, "{a_rows:?}");
        assert!(a_rows[0].starts_with("won; try 1;"), "{a_rows:?}");
        assert_eq!(b_rows.len(), 2, "{b_rows:?}");
        assert!(b_rows[0].starts_with("host_off; try 1;"), "{b_rows:?}");
        assert!(b_rows[1].starts_with("won; try 2;"), "{b_rows:?}");
        for row in a_rows.iter().chain(&b_rows) {
            assert!(!row.contains("127.0.0.1"), "an address in {row}");
            assert!(
                !row.contains(&key(a.pin())) && !row.contains(&key(b.pin())),
                "an id in {row}"
            );
        }
        a.host.close_all(ErrorCode::NoError);
        b.host.close_all(ErrorCode::NoError);
    }
}
