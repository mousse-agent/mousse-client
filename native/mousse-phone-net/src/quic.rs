//! Direct QUIC (mousse-net Phase 7) on the phone: a computer reached through the
//! relay is punched to over UDP, and a QUIC path that comes up takes over.
//!
//! This follows the desktop helper (`mousse-helper` `app/quic.rs`), on the
//! phone's own sessions:
//!
//! - **On.** Not a user setting: the engine starts the [`Puncher`] whenever the
//!   `quic` feature is built in ([`DirectQuic::start`]); leaving the feature out
//!   is the kill switch. One puncher for the app, caller side only (the phone
//!   never serves a host).
//! - **When.** Direct QUIC is one way of the route selector's ranked list
//!   (`mousse_net_core::route_select`, cost 2): automatic for a Plus computer,
//!   otherwise only once the person added it. The session's one loop punches
//!   while the computer is on a dearer way and QUIC is due, only in the
//!   foreground, only through a live relayed session ([`NoQuic::NeedsRelay`]); a failure
//!   backs QUIC off there, as any way.
//! - **Mobile lifecycle.** A network change rebinds the socket and cancels
//!   attempts ([`Puncher::network_changed`]); the background suspends it (QUIC
//!   paths close, sockets drop) and the foreground resumes it.
//! - **Never stored.** A punched address is not noted as a route.

#[cfg(not(feature = "quic"))]
pub(crate) use disabled::DirectQuic;
#[cfg(feature = "quic")]
pub(crate) use enabled::DirectQuic;

/// The longest one attempt may take, round trips included. A blocked UDP path
/// ends the punch itself well inside this; it is only a guard.
pub(crate) const PUNCH_WITHIN: std::time::Duration = std::time::Duration::from_secs(10);

/// Why there is no direct QUIC path: a short code for the speed log's `quic` row
/// ([`NoQuic::code`]) and plain words for the route list ([`NoQuic::words`]).
#[derive(Debug)]
#[cfg_attr(not(feature = "quic"), allow(dead_code))]
pub(crate) enum NoQuic {
    /// The computer does not let this phone use it.
    NotAllowed,
    /// The computer answered that it has direct QUIC off, or refused the offer.
    ComputerRefused,
    /// The computer's Mousse has no direct QUIC.
    ComputerTooOld,
    /// The session is on another way and no relay route is allowed: a punch learns
    /// both public addresses through the relay.
    NeedsRelay,
    /// The relay leg for the punch did not open.
    NoRelay(String),
    /// Neither side has an address to try: the relay did not say this phone's.
    NoAddress,
    /// Pings went out and none came back.
    NoReply,
    /// The deadline passed some other way.
    TimedOut,
    /// It does not run on this phone now: switched off, or the app is in the
    /// background.
    Off,
    /// Another path change holds the computer's path turn.
    PathTurn,
    Error(String),
}

#[cfg_attr(not(feature = "quic"), allow(dead_code))]
impl NoQuic {
    /// Holds no address or other detail: the speed log is copied into reports.
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::NotAllowed => "not_allowed",
            Self::ComputerRefused => "computer_refused",
            Self::ComputerTooOld => "computer_too_old",
            Self::NeedsRelay => "needs_relay",
            Self::NoRelay(_) => "no_relay",
            Self::NoAddress => "no_address",
            Self::NoReply => "no_reply",
            Self::TimedOut => "timed_out",
            Self::Off => "off",
            Self::PathTurn => "path_turn",
            Self::Error(_) => "error",
        }
    }

    /// For the person, after "Failed ·" on the route's row.
    pub(crate) fn words(&self) -> &'static str {
        match self {
            Self::NotAllowed => "The computer does not allow it for this phone",
            Self::ComputerRefused => "The computer has it off, or does not allow it for this phone",
            Self::ComputerTooOld => "Update Mousse on the computer",
            Self::NeedsRelay => "Needs a relay route too",
            Self::NoRelay(_) => "The relay did not answer",
            Self::NoAddress => "The relay could not tell this phone’s public address",
            Self::NoReply => "No reply, so one of the two networks may block it",
            Self::TimedOut => "The computer did not answer in time",
            Self::Off | Self::PathTurn | Self::Error(_) => ROUTE_FAILED,
        }
    }
}

impl std::fmt::Display for NoQuic {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.code())?;
        match self {
            Self::NoRelay(detail) | Self::Error(detail) => write!(f, ": {detail}"),
            _ => Ok(()),
        }
    }
}

/// What a failed route shows when nothing more is known.
pub(crate) const ROUTE_FAILED: &str = "Could not connect";

/// Why one attempt gave no QUIC path.
#[derive(Debug)]
#[cfg_attr(not(feature = "quic"), allow(dead_code))]
pub(crate) enum PunchMiss {
    /// No path this time: try again on the schedule.
    Failed(NoQuic),
    /// The computer is busy with another attempt: retry after this many seconds.
    Busy(u64),
    /// Not now, nothing sent: this phone has direct QUIC off or is in the
    /// background, or another path change holds the computer's path turn.
    Later(NoQuic),
    /// Nothing to punch for on this session: the computer has punch off, or is too
    /// old.
    Stop(NoQuic),
}

impl PunchMiss {
    /// The reason, for the speed log.
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::Failed(why) | Self::Later(why) | Self::Stop(why) => why.code(),
            Self::Busy(_) => "computer_busy",
        }
    }
}

#[cfg(feature = "quic")]
mod enabled {
    use super::{NoQuic, PunchMiss};
    use mousse_net_core::{
        identity::PublicKey,
        punch::{classify, AddrClass, Candidate, LanInterface, LanScope, PunchFailure},
        ConnectionId,
    };
    use mousse_net_io::{
        punch::{Leg, Ports, PunchError, PunchReport, Puncher, ViewFn},
        quic::{Socket, SocketConfig},
        relay::ObserveToken,
        Caller, Connection, SystemClock,
    };
    use std::{
        net::{IpAddr, Ipv6Addr, SocketAddr, UdpSocket},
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

        /// Tests: every later use of the puncher fails.
        #[cfg(test)]
        pub(crate) fn break_down(&self) {
            std::thread::scope(|scope| {
                let broken = scope.spawn(|| {
                    let _held = self.puncher.lock();
                    panic!("broken for a test");
                });
                assert!(broken.join().is_err());
            });
        }

        /// Tests: how many tokens wait for the foreground.
        #[cfg(test)]
        pub(crate) fn pending_tokens(&self) -> usize {
            self.pending.lock().unwrap().len()
        }

        /// Whether the puncher was made.
        fn on(&self) -> bool {
            self.on.load(Ordering::SeqCst)
        }

        /// Make the puncher (its socket binds on first use, in the foreground
        /// only). Which computer may use it is the route selector's: direct QUIC is
        /// a way like any other, not a switch.
        pub fn start(&self) {
            let mut puncher = self.puncher.lock().unwrap();
            self.on.store(true, Ordering::SeqCst);
            if puncher.is_none() {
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
            view(self.lan.clone(), outgoing_v6)
        }

        #[cfg(test)]
        fn view(&self) -> ViewFn {
            let chosen = self.test_view.lock().unwrap().clone();
            chosen.unwrap_or_else(|| view(self.lan.clone(), outgoing_v6))
        }

        /// The puncher, while the switch is on.
        fn puncher(&self) -> Option<Arc<Puncher>> {
            if !self.on() {
                return None;
            }
            self.puncher.lock().unwrap().clone()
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
            if let Some(puncher) = self.puncher() {
                // An open socket is replaced here and now, on the caller's thread.
                let Ok(runtime) = crate::pairing::runtime() else {
                    return;
                };
                let _entered = runtime.enter();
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
                return Err(PunchMiss::Later(NoQuic::Off));
            };
            if !self.foreground.load(Ordering::SeqCst) {
                return Err(PunchMiss::Later(NoQuic::Off));
            }
            // Just back: the socket may not be open again yet. This reopens it now
            // (gated like the puncher's own resume, so never in the background).
            if let Err(error) = puncher.resume().await {
                return Err(PunchMiss::Failed(NoQuic::Error(format!("socket: {error}"))));
            }
            puncher
                .punch(caller, relayed, pin)
                .await
                .map(|(conn, reached)| (conn, reached.addr))
                .map_err(|error| match error {
                    PunchError::Busy(secs) => PunchMiss::Busy(secs),
                    // Switched off here while it ran.
                    PunchError::Disabled => PunchMiss::Later(NoQuic::Off),
                    PunchError::HostDisabled => PunchMiss::Stop(NoQuic::ComputerRefused),
                    PunchError::Unsupported => PunchMiss::Stop(NoQuic::ComputerTooOld),
                    PunchError::Failed(PunchFailure::NoPath) => {
                        PunchMiss::Failed(NoQuic::NoAddress)
                    }
                    PunchError::Unanswered => PunchMiss::Failed(NoQuic::NoReply),
                    PunchError::TimedOut => PunchMiss::Failed(NoQuic::TimedOut),
                    error => PunchMiss::Failed(NoQuic::Error(error.to_string())),
                })
        }
    }

    /// The IPv6 address the system sends from on the network it uses now, if it has
    /// a way out over IPv6. Connecting a UDP socket sends nothing: it only makes the
    /// system pick the route and the address.
    fn outgoing_v6() -> Option<Ipv6Addr> {
        /// Any address on the internet.
        const OUTSIDE: Ipv6Addr = Ipv6Addr::new(0x2000, 0, 0, 0, 0, 0, 0, 1);
        let socket = UdpSocket::bind((Ipv6Addr::UNSPECIFIED, 0)).ok()?;
        socket.connect((OUTSIDE, 9)).ok()?;
        match socket.local_addr().ok()?.ip() {
            IpAddr::V6(ip) => Some(ip),
            IpAddr::V4(_) => None,
        }
    }

    /// This phone's punch view, made anew for each attempt: its local network's
    /// private IPv4 addresses on the bound port, while it is on one, then the IPv6
    /// address it uses on the internet (`outgoing_v6`), on any network. Cellular
    /// IPv4, link-local and down interfaces are left out.
    pub(super) fn view(
        lan: Arc<AtomicBool>,
        outgoing_v6: impl Fn() -> Option<Ipv6Addr> + Send + Sync + 'static,
    ) -> ViewFn {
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
            // The IPv6 address on the IPv6 socket's port. No router changes it, so
            // the relay is not asked for it.
            if let Some((ip, port)) = outgoing_v6().zip(ports.v6) {
                if classify(IpAddr::V6(ip)) == AddrClass::Public {
                    candidates.push(Candidate::new(SocketAddr::from((ip, port))));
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
    use super::{NoQuic, PunchMiss};
    use mousse_net_core::identity::PublicKey;
    use mousse_net_io::{relay::ObserveToken, Caller, Connection};
    use std::{net::SocketAddr, sync::Arc};

    /// Direct QUIC is not built in: always off.
    #[derive(Default)]
    pub(crate) struct DirectQuic;

    impl DirectQuic {
        pub fn start(&self) {}
        pub fn set_token(&self, _conn: &Arc<Connection>, _token: Option<ObserveToken>) {}
        pub fn network_changed(&self) {}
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
            Err(PunchMiss::Later(NoQuic::Off))
        }
    }
}

#[cfg(all(test, feature = "quic"))]
pub(crate) mod loopback_tests {
    use super::*;
    use mousse_net_core::{
        grants::{OwnerRef, Role},
        identity::{PublicKey, SoftwareKey},
        mux::PriorityClass,
        pairing::{Arrival, CpaceExchangeFactory, InvitationKind, Ticket},
        punch::{Candidate, LanScope, PUNCH_LABEL},
        route_select::{Way, WaySet},
        ErrorCode,
    };
    use mousse_net_io::{
        pipe::{connect_tcp, route_from_addr, route_uri},
        punch::{Puncher, ViewFn},
        quic::{Socket, SocketConfig},
        rng::os_rng,
        Caller, Connection, Host, HostConfig, HostEvent, Limits, ManualClock, SharedSigner,
    };
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
    use std::{
        net::{Ipv4Addr, SocketAddr},
        sync::Arc,
    };
    use tokio::net::TcpListener;

    use std::time::Duration;
    const WAIT: Duration = Duration::from_secs(8);

    async fn within<T>(what: &str, fut: impl std::future::Future<Output = T>) -> T {
        tokio::time::timeout(WAIT, fut)
            .await
            .unwrap_or_else(|_| panic!("timed out: {what}"))
    }

    fn signer() -> SharedSigner {
        Arc::new(SoftwareKey::generate(&mut os_rng()))
    }

    pub(crate) fn loopback_view() -> ViewFn {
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

    /// The phone offers the IPv6 address it uses on the internet, with the port its
    /// IPv6 socket has, on mobile data as on Wi-Fi. It is read for each attempt, so
    /// one of a network the phone left is not offered again.
    #[test]
    fn the_phone_offers_the_ipv6_address_it_uses_now() {
        use mousse_net_io::punch::Ports;
        use std::{net::Ipv6Addr, sync::atomic::AtomicBool, sync::Mutex};
        let uses = Arc::new(Mutex::new(None::<Ipv6Addr>));
        let read = uses.clone();
        let mobile_data = Arc::new(AtomicBool::new(false));
        let view = enabled::view(mobile_data, move || *read.lock().unwrap());
        let ports = Ports {
            v4: Some(40_000),
            v6: Some(40_001),
        };
        let offers = |ip: Option<&str>, ports: Ports| -> Vec<SocketAddr> {
            *uses.lock().unwrap() = ip.map(|ip| ip.parse().unwrap());
            view(ports)
                .0
                .iter()
                .map(|offered| SocketAddr::from((offered.ip, offered.port)))
                .collect()
        };
        let wifi = "[2a00:aa:50::5]:40001".parse().unwrap();
        let mobile = "[2a00:aa:70::7]:40001".parse().unwrap();
        assert_eq!(offers(Some("2a00:aa:50::5"), ports), [wifi]);
        assert_eq!(offers(Some("2a00:aa:70::7"), ports), [mobile]);
        assert_eq!(offers(None, ports), []);
        // Not an address of the internet: a home's own, a link's, a tailnet's.
        for ip in ["fd12:3456::9", "fe80::1", "fd7a:115c:a1e0::1"] {
            assert_eq!(offers(Some(ip), ports), [], "{ip}");
        }
        // No IPv6 socket: nothing listens there.
        assert_eq!(
            offers(Some("2a00:aa:70::7"), Ports { v6: None, ..ports }),
            []
        );
    }

    /// No candidates and no LAN: a phone on mobile data whose relay gave no
    /// observe token (or whose UDP is blocked).
    fn nothing_view() -> ViewFn {
        Arc::new(|_| (Vec::new(), LanScope::default()))
    }

    pub(crate) async fn echo(conn: &Connection) {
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

    fn serve(host: Host, puncher: Arc<Puncher>, conn: Connection, offers: Arc<AtomicUsize>) {
        let conn = Arc::new(conn);
        tokio::spawn(async move {
            while let Some(stream) = conn.accept_stream().await {
                if stream.label() == PUNCH_LABEL {
                    offers.fetch_add(1, SeqCst);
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

    pub(crate) struct Computer {
        pub(crate) host: Host,
        /// Where it listens on the LAN.
        pub(crate) lan: SocketAddr,
        /// How many offers of direct QUIC reached it.
        pub(crate) offers: Arc<AtomicUsize>,
        puncher: Arc<Puncher>,
        relay: SocketAddr,
        pub(crate) caller: Arc<Caller>,
        pub(crate) relayed: Connection,
    }

    impl Computer {
        pub(crate) fn pin(&self) -> PublicKey {
            self.host.identity()
        }
    }

    /// A paired computer with direct QUIC on, and a live relayed connection to it.
    async fn computer() -> Computer {
        computer_with(
            Role::owner(),
            WaySet::of(&[Way::Lan, Way::Quic, Way::Relay]),
        )
        .await
    }

    /// [`computer`], with the role and the ways it gives this phone.
    pub(crate) async fn computer_with(role: Role, ways: WaySet) -> Computer {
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
                        if let Ok(conn) = host.accept(tcp, Way::Lan).await {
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
                Way::Lan,
            )
            .unwrap();
        let ticket = Ticket::from_fragment(&created.fragment).unwrap();
        let pipe = connect_tcp(&route_from_addr(addr)).await.unwrap();
        let join = caller.join(pipe, &ticket, Arrival::InAppScan, "phone");
        let approve = async {
            loop {
                match within("approval", events.recv()).await {
                    Some(HostEvent::ApprovalRequested(request)) => {
                        host.approve_as(&request, Some(role.clone())).unwrap();
                        return;
                    }
                    Some(_) => continue,
                    None => panic!("host events ended"),
                }
            }
        };
        let (joined, ()) = tokio::join!(within("join", join), approve);
        drop(joined.unwrap());
        // The pairing granted the LAN only: the phone comes in through the
        // relay and over punched QUIC as well.
        let grant = host.grants().remove(0);
        host.set_ways(grant.id, grant.revision, ways).unwrap();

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
        let offers = Arc::new(AtomicUsize::new(0));
        {
            let (host, puncher, offers) = (host.clone(), puncher.clone(), offers.clone());
            tokio::spawn(async move {
                while let Ok((tcp, _)) = relay_listener.accept().await {
                    if let Ok(conn) = host.accept_relay(tcp).await {
                        serve(host.clone(), puncher.clone(), conn, offers.clone());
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
            lan: addr,
            offers,
            puncher,
            relay,
            caller,
            relayed,
        }
    }

    /// Before the engine starts it, the phone makes no UDP socket at all,
    /// whatever the session does: the lifecycle calls, a relayed connection, a
    /// punch asked for.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn before_start_nothing_touches_udp() {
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

    /// The app calls the engine from threads of its own, outside the runtime. With a
    /// socket open, as after any direct QUIC, each of its lifecycle calls must work
    /// there: one that fails leaves the rest of its work undone.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_apps_calls_work_outside_the_runtime_with_a_socket_open() {
        type Call = (&'static str, fn(&DirectQuic));
        const CALLS: [Call; 5] = [
            ("a network change", |quic| quic.network_changed()),
            ("to the background", |quic| quic.set_foreground(false)),
            ("the grace ends", |quic| quic.sleep()),
            ("back", |quic| quic.set_foreground(true)),
            ("started again", |quic| quic.start()),
        ];
        let c = computer().await;
        let quic = Arc::new(DirectQuic::with_view(loopback_view()));
        quic.set_foreground(true);
        quic.start();
        let punched = within("punch", quic.punch(&c.caller, &c.relayed, c.pin())).await;
        let (_conn, _) = punched.unwrap();
        assert_eq!(quic.socket_state(), (true, true));
        for (name, call) in CALLS {
            let app = quic.clone();
            let done = std::thread::spawn(move || call(&app)).join();
            assert!(done.is_ok(), "{name}");
            if name == "a network change" {
                assert_eq!(quic.socket_state(), (true, true), "no new socket");
            }
        }
        c.host.close_all(ErrorCode::NoError);
    }

    /// Switched on in the foreground, the phone punches to its computer; the QUIC
    /// path is a candidate path that, once reopened, carries the session.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_punch_gives_a_quic_path_that_carries_the_session() {
        let c = computer().await;
        let quic = DirectQuic::with_view(loopback_view());
        quic.set_foreground(true);
        quic.start();
        assert!(quic.may_punch());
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

    /// Starting in the background never binds the socket: the puncher stays disabled until the app is back, so no queued
    /// resume can reopen it. Back, it binds on the next punch.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn starting_in_the_background_keeps_the_socket_closed() {
        let c = computer().await;
        let quic = DirectQuic::with_view(loopback_view());
        quic.set_foreground(false);
        quic.start();
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!quic.socket_state().1, "bound in the background");
        assert!(!quic.may_punch());
        quic.set_foreground(true);
        within(
            "punch on return",
            quic.punch(&c.caller, &c.relayed, c.pin()),
        )
        .await
        .unwrap();
        assert_eq!(quic.socket_state(), (true, true));
        c.host.close_all(ErrorCode::NoError);
    }

    /// A relayed connection's observe token that came in the background is handed
    /// over on return, even when the app's call comes from outside the runtime.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_token_from_the_background_is_handed_over_on_return() {
        let c = computer().await;
        let quic = Arc::new(DirectQuic::with_view(loopback_view()));
        quic.start();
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
        c.host.close_all(ErrorCode::NoError);
    }

    /// Leaving the app keeps the socket and the QUIC path (a quick switch to
    /// another app stays connected) but starts no punch; the end of the background
    /// grace (`sleep`) closes them. Back in the foreground
    /// it punches again.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_background_closes_the_socket() {
        let c = computer().await;
        let quic = DirectQuic::with_view(loopback_view());
        quic.set_foreground(true);
        quic.start();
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
        c.host.close_all(ErrorCode::NoError);
    }

    /// A computer with direct QUIC off refuses; the session stays on the relay.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_computer_with_punch_off_leaves_the_relay_alone() {
        let c = computer().await;
        c.puncher.set_enabled(false);
        let quic = DirectQuic::with_view(loopback_view());
        quic.set_foreground(true);
        quic.start();
        let refused = within("punch", quic.punch(&c.caller, &c.relayed, c.pin())).await;
        assert!(
            matches!(refused, Err(PunchMiss::Stop(NoQuic::ComputerRefused))),
            "{refused:?}"
        );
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
        quic.start();
        let started = tokio::time::Instant::now();
        let failed = within("punch", quic.punch(&c.caller, &c.relayed, c.pin())).await;
        assert!(
            matches!(failed, Err(PunchMiss::Failed(NoQuic::NoAddress))),
            "{failed:?}"
        );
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
        quic.start();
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
