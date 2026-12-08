//! Direct QUIC (mousse-net Phase 7) on the phone: a computer reached through the
//! relay is punched to over UDP, and a QUIC path that comes up takes over.
//!
//! This follows the desktop helper (`mousse-helper` `app/quic.rs`), on the
//! phone's own sessions:
//!
//! - **Switch.** Off by default, set by the app ([`DirectQuic::set_on`]). Off:
//!   no [`Puncher`], no UDP socket, relay dials offer relay version 1 only, no
//!   attempts. On: one [`Puncher`] for the app, caller side only (the phone never
//!   serves a host). Turning it off closes the socket and with it any QUIC path;
//!   the session goes back through the relay.
//! - **When.** Only on a live relayed session to a computer where this phone has
//!   an owner grant, only in the foreground. The first attempt goes at once, then
//!   after waits that double from [`PUNCH_RETRY_FIRST`] to [`PUNCH_RETRY_MAX`],
//!   each within a fifth either way, at most [`PUNCH_ATTEMPTS_PER_NETWORK`] per
//!   network. A network change or a return to the foreground starts them over.
//! - **Which path.** A path on the same network (found by the session's TCP
//!   probes) wins outright, also over a QUIC path. A QUIC path takes over from
//!   the relay unless the relay answers faster by more than
//!   [`PUNCH_SWITCH_MARGIN`].
//! - **Flaps.** A QUIC path that ends by itself within the session's stable
//!   window holds attempts off, doubling, apart from the TCP direct paths
//!   ([`PathKind::Quic`]).
//! - **Mobile lifecycle.** A network change rebinds the socket and cancels
//!   attempts ([`Puncher::network_changed`]); the background suspends it (QUIC
//!   paths close, sockets drop) and the foreground resumes it.
//! - **Never stored.** A punched address is not noted as a route.

use mousse_net_io::upgrade::{self, FlapLimits, PathFlaps, PathKind};
use std::time::Duration;
use tokio::time::Instant;

#[cfg(not(feature = "quic"))]
pub(crate) use disabled::DirectQuic;
#[cfg(feature = "quic")]
pub(crate) use enabled::DirectQuic;

/// The first wait after an attempt found no path.
pub(crate) const PUNCH_RETRY_FIRST: Duration = Duration::from_secs(30);
/// The longest wait between attempts.
pub(crate) const PUNCH_RETRY_MAX: Duration = Duration::from_secs(300);
/// Attempts per network (a network change or the foreground starts over).
pub(crate) const PUNCH_ATTEMPTS_PER_NETWORK: u32 = 5;
/// A QUIC path must not be slower than the relay by more than this.
pub(crate) const PUNCH_SWITCH_MARGIN: Duration = Duration::from_millis(30);
/// The longest one attempt may take, round trips included. A blocked UDP path
/// ends the punch itself well inside this; it is only a guard.
pub(crate) const PUNCH_WITHIN: Duration = Duration::from_secs(10);
/// The longest a host's busy answer holds the next attempt off.
pub(crate) const BUSY_WAIT_MAX: Duration = Duration::from_secs(300);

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

/// When the next attempt for one computer may go.
#[derive(Clone, Debug)]
pub(crate) struct PunchSchedule {
    wait: Duration,
    /// No attempt before this; `None`: at once.
    next: Option<Instant>,
    tries: u32,
}

impl Default for PunchSchedule {
    fn default() -> Self {
        Self {
            wait: PUNCH_RETRY_FIRST,
            next: None,
            tries: 0,
        }
    }
}

impl PunchSchedule {
    /// When the next attempt may go, or `None` once this network's attempts are
    /// used up.
    pub fn due(&self, now: Instant) -> Option<Instant> {
        (self.tries < PUNCH_ATTEMPTS_PER_NETWORK).then(|| self.next.unwrap_or(now))
    }

    /// An attempt ended without a path at `now`. `random` picks the spread.
    pub fn failed(&mut self, now: Instant, random: u64) {
        self.tries += 1;
        self.next = Some(now + upgrade::jitter_with(self.wait, random));
        self.wait = upgrade::next_wait(self.wait, PUNCH_RETRY_MAX);
    }

    /// Something else held the computer's path turn: no offer went, so this is
    /// not counted; look again after `wait`.
    pub fn later(&mut self, now: Instant, wait: Duration) {
        self.next = Some(now + wait);
    }

    /// The computer answered busy, asking for `retry_after` seconds (from the
    /// wire, so capped). The offer went, so it counts.
    pub fn busy(&mut self, now: Instant, retry_after: u64) {
        self.tries += 1;
        self.next = Some(now + Duration::from_secs(retry_after.clamp(1, BUSY_WAIT_MAX.as_secs())));
    }

    /// A network change or the foreground: start over.
    pub fn rearm(&mut self) {
        *self = Self::default();
    }
}

/// Each computer's QUIC flaps, with the session's direct-path limits.
#[derive(Default)]
pub(crate) struct QuicFlaps(PathFlaps);

impl QuicFlaps {
    fn limits() -> FlapLimits {
        FlapLimits {
            stable: crate::direct::DIRECT_STABLE,
            first: crate::direct::FLAP_HOLD_FIRST,
            longest: crate::direct::FLAP_HOLD_MAX,
        }
    }

    /// A QUIC path to `pin` ended by itself after `lasted`: the hold-off it set.
    pub fn down(
        &self,
        pin: mousse_net_core::identity::PublicKey,
        lasted: Duration,
    ) -> Option<Duration> {
        self.0
            .down(pin, PathKind::Quic, lasted, Self::limits(), Instant::now)
    }

    /// Until when attempts to `pin` are held off, if they are at `now`.
    pub fn held_off(
        &self,
        pin: &mousse_net_core::identity::PublicKey,
        now: Instant,
    ) -> Option<Instant> {
        self.0.held_off(pin, PathKind::Quic, now)
    }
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
        punch::{Candidate, LanInterface, LanScope},
        ConnectionId,
    };
    use mousse_net_io::{
        punch::{Leg, PunchError, Puncher, ViewFn},
        quic::{Socket, SocketConfig},
        relay::ObserveToken,
        Caller, Connection, SystemClock,
    };
    use std::{
        net::{IpAddr, SocketAddr},
        sync::{
            atomic::{AtomicBool, Ordering},
            Arc, Mutex,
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
        /// The app is in the foreground: punching and the socket only then.
        foreground: Arc<AtomicBool>,
        /// Whether this phone is on a local network now; `false` once a browse
        /// said it is not (mobile data only).
        lan: Arc<AtomicBool>,
        puncher: Mutex<Option<Arc<Puncher>>>,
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
                *puncher = Some(made);
            }
            let Some(puncher) = puncher.as_ref() else {
                return;
            };
            puncher.set_enabled(on);
            if on && !self.foreground.load(Ordering::SeqCst) {
                // The switch's own resume reopens the socket; in the background
                // it stays closed until the app comes back.
                puncher.suspend();
            }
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
        pub fn set_token(&self, conn: &Arc<Connection>, token: Option<ObserveToken>) {
            let (Some(puncher), Some(token)) = (self.puncher(), token) else {
                return;
            };
            if !self.foreground.load(Ordering::SeqCst) {
                return;
            }
            let id: ConnectionId = conn.id();
            puncher.set_token(Leg::Caller, id, token);
            let (conn, puncher) = (conn.clone(), Arc::downgrade(&puncher));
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
            if let Some(puncher) = self.puncher() {
                if self.foreground.load(Ordering::SeqCst) {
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
            // Stored before a suspend, and read by the resume under the socket's
            // own lock: an older resume never reopens it in the background.
            self.foreground.store(foreground, Ordering::SeqCst);
            // Whatever the switch says: off already suspended it, and the resume
            // keeps it closed while off.
            let Some(puncher) = self.puncher.lock().unwrap().clone() else {
                return;
            };
            if !foreground {
                puncher.suspend();
                return;
            }
            let Ok(runtime) = crate::pairing::runtime() else {
                return;
            };
            let flag = self.foreground.clone();
            runtime.spawn(async move {
                let allowed = || puncher.enabled() && flag.load(Ordering::SeqCst);
                if let Err(error) = puncher.socket().resume_if(allowed).await {
                    crate::perf::log(&format!("direct QUIC on return: {error}"));
                }
            });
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

    /// This phone's punch view: its local network's IPv4 addresses on the bound
    /// port, while it is on one. Cellular interfaces are left out.
    fn view(lan: Arc<AtomicBool>) -> ViewFn {
        Arc::new(move |port| {
            let on_lan = lan.load(Ordering::SeqCst);
            let mut candidates = Vec::new();
            let mut interfaces = Vec::new();
            if on_lan {
                for interface in if_addrs::get_if_addrs().unwrap_or_default() {
                    if CELLULAR
                        .iter()
                        .any(|prefix| interface.name.starts_with(prefix))
                    {
                        continue;
                    }
                    if let if_addrs::IfAddr::V4(v4) = &interface.addr {
                        if v4.ip.is_loopback() {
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
        pub fn network_changed(&self) {}
        pub fn set_on_lan(&self, _lan: bool) {}
        pub fn set_foreground(&self, _foreground: bool) {}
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

    #[tokio::test(start_paused = true)]
    async fn attempts_go_at_once_then_back_off_and_stop_per_network() {
        let now = Instant::now();
        let mut s = PunchSchedule::default();
        assert_eq!(s.due(now), Some(now));
        // 20 of 0..=40 picks the middle of the spread: the wait itself.
        s.failed(now, 20);
        assert_eq!(s.due(now), Some(now + PUNCH_RETRY_FIRST));
        s.failed(now, 0);
        assert_eq!(s.due(now), Some(now + PUNCH_RETRY_FIRST * 2 * 4 / 5));
        s.failed(now, 40);
        assert_eq!(s.due(now), Some(now + PUNCH_RETRY_FIRST * 4 * 6 / 5));
        s.failed(now, 20);
        s.failed(now, 20);
        assert_eq!(s.due(now), None, "more than the network's attempts");
        s.rearm();
        assert_eq!(s.due(now), Some(now));
    }

    #[tokio::test(start_paused = true)]
    async fn waits_stop_doubling_at_the_longest() {
        let now = Instant::now();
        let mut s = PunchSchedule::default();
        for _ in 0..10 {
            s.failed(now, 20);
            s.tries = 0;
        }
        assert_eq!(s.due(now), Some(now + PUNCH_RETRY_MAX));
    }

    #[tokio::test(start_paused = true)]
    async fn busy_answers_are_capped_and_counted_and_a_lost_turn_is_not() {
        let now = Instant::now();
        let mut s = PunchSchedule::default();
        s.busy(now, u64::MAX);
        assert_eq!(s.due(now), Some(now + BUSY_WAIT_MAX));
        s.busy(now, 0);
        assert_eq!(s.due(now), Some(now + Duration::from_secs(1)));
        for _ in 0..10 {
            s.later(now, Duration::from_millis(500));
        }
        assert_eq!(s.due(now), Some(now + Duration::from_millis(500)));
        for _ in 2..PUNCH_ATTEMPTS_PER_NETWORK {
            s.busy(now, 1);
        }
        assert_eq!(s.due(now), None, "busy answers were not counted");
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
            flaps.0.held_off(&pin, PathKind::Lan, now),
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
        Arc::new(|port| {
            (
                vec![Candidate::new(SocketAddr::from((
                    Ipv4Addr::LOCALHOST,
                    port,
                )))],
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

    /// With the switch off (the default) the phone makes no UDP socket at all,
    /// whatever the session does: the lifecycle calls, a relayed connection, a
    /// punch asked for.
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

    /// The background and the switch going off close the socket and the QUIC
    /// path; no punch runs then. Back in the foreground it punches again.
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
        assert_eq!(
            quic.socket_state(),
            (true, false),
            "bound in the background"
        );
        within("QUIC path closed", conn.closed()).await;
        let refused = quic.punch(&c.caller, &c.relayed, c.pin()).await;
        assert!(matches!(refused, Err(PunchMiss::Later(_))), "{refused:?}");
        // The relayed session is untouched.
        echo(&c.relayed).await;

        // Back in the foreground it punches again: the computer, which allows one
        // attempt per grant every 10 s, answers busy, so the attempt went out.
        quic.set_foreground(true);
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
        assert!(matches!(again, Err(PunchMiss::Busy(_))), "{again:?}");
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
}
