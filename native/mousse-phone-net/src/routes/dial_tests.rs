//! The phone's relay dial path against two real relays on loopback, one of
//! them behind a proxy that accepts connections and forwards nothing (a grey
//! failure), with a paired computer registered on both.

use super::*;
use mousse_net_core::{
    grants::OwnerRef,
    identity::SoftwareKey,
    pairing::{Arrival, CpaceExchangeFactory, InvitationKind},
    relay::{machine::AuthorizedKey, RelayId, RelayLimits},
    relay_endpoint::RelayEndpoint,
    route_select::WaySet,
    time::UnixTime,
};
use mousse_net_io::{
    pipe::{connect_tcp, route_from_addr, route_uri},
    pool::{TargetHealth, COOL_OFF, STAGGER},
    relay::{AllowSet, Proof, RelayAddr, TargetEvent, TargetLink},
    rng::os_rng,
    Host, HostConfig, HostEvent, Limits, ManualClock, SharedSigner,
};
use mousse_relay::{
    server::{self, Running, ServerConfig},
    state::StateDir,
};
use std::{
    net::SocketAddr,
    sync::atomic::{AtomicUsize, Ordering},
};
use tokio::{net::TcpListener, sync::watch, task::JoinHandle};

const WAIT: Duration = Duration::from_secs(8);

async fn within<T>(what: &str, fut: impl std::future::Future<Output = T>) -> T {
    tokio::time::timeout(WAIT, fut)
        .await
        .unwrap_or_else(|_| panic!("timed out: {what}"))
}

fn signer() -> SharedSigner {
    Arc::new(SoftwareKey::generate(&mut os_rng()))
}

fn relay_key() -> Arc<RelayClientKey> {
    Arc::new(RelayClientKey::new(SoftwareKey::generate(&mut os_rng())))
}

/// A `mousse-relay` on 127.0.0.1 with observation on.
struct TestRelay {
    dir: StateDir,
    path: PathBuf,
    running: Option<Running>,
}

impl TestRelay {
    async fn start() -> Self {
        let path =
            std::env::temp_dir().join(format!("mousse-phone-relay-{}", hex(&random_bytes::<8>())));
        let dir = StateDir::init(&path, "127.0.0.1:443", &mut mousse_relay::os_rng()).unwrap();
        let limits = RelayLimits::DEFAULT
            .with_overrides(&[("RELAY_STATE_POLL_MS", 100)])
            .unwrap();
        // A free UDP port for observation (0 would turn it off).
        let udp = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let udp_port = udp.local_addr().unwrap().port();
        drop(udp);
        let running = server::start(ServerConfig {
            state: dir.clone(),
            listen: "127.0.0.1:0".parse().unwrap(),
            limits,
            hosted: None,
            udp_port: Some(udp_port),
        })
        .await
        .unwrap();
        Self {
            dir,
            path,
            running: Some(running),
        }
    }

    fn running(&self) -> &Running {
        self.running.as_ref().unwrap()
    }

    fn id(&self) -> RelayId {
        self.running().relay_id
    }

    /// Register `host` here, letting `caller` in; its accept legs become
    /// host connections.
    async fn register(&self, host: &Host, caller: &RelayClientKey) -> Registered {
        let reg = relay_key();
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        self.dir
            .update(UnixTime(now), |list| {
                list.authorized
                    .push(AuthorizedKey::listed(reg.fingerprint()))
            })
            .unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        let addr = RelayAddr {
            addr: self.running().local_addr,
            name: None,
        };
        let link = within(
            "register",
            TargetLink::register(&addr, self.id(), reg, Proof::Register, WAIT),
        )
        .await
        .expect("registered");
        let handle = link.handle();
        let (allow, allow_rx) = watch::channel(AllowSet {
            callers: vec![caller.fingerprint()],
            invitations: Vec::new(),
        });
        let (commands, commands_rx) = tokio::sync::mpsc::unbounded_channel();
        let (events_tx, mut events) = tokio::sync::mpsc::unbounded_channel();
        let task = tokio::spawn(link.with_observe(true).run(
            allow_rx,
            commands_rx,
            events_tx,
            Duration::from_secs(10),
            Duration::from_secs(600),
            8,
        ));
        within("first allow-set", async {
            while !matches!(events.recv().await, Some(TargetEvent::AllowSetOk { .. })) {}
        })
        .await;
        let host = host.clone();
        let serve = tokio::spawn(async move {
            while let Some(event) = events.recv().await {
                if let TargetEvent::Incoming { pipe, .. } = event {
                    let host = host.clone();
                    tokio::spawn(async move {
                        // Kept and served until it ends: dropping it would close it.
                        if let Ok(conn) = host.accept_relay(*pipe).await {
                            while conn.accept_stream().await.is_some() {}
                        }
                    });
                }
            }
        });
        Registered {
            handle,
            _task: task,
            _serve: serve,
            _commands: commands,
            _allow: allow,
        }
    }
}

impl Drop for TestRelay {
    fn drop(&mut self) {
        drop(self.running.take());
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

/// A registration; dropping it ends it.
struct Registered {
    handle: [u8; 32],
    _task: JoinHandle<RelayError>,
    _serve: JoinHandle<()>,
    _commands: tokio::sync::mpsc::UnboundedSender<mousse_net_io::relay::TargetCommand>,
    _allow: watch::Sender<AllowSet>,
}

/// Takes every connection and forwards nothing; counts them.
struct StallProxy {
    addr: SocketAddr,
    taken: Arc<AtomicUsize>,
    _task: JoinHandle<()>,
}

impl StallProxy {
    async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let taken = Arc::new(AtomicUsize::new(0));
        let task = tokio::spawn({
            let taken = taken.clone();
            async move {
                let mut parked = Vec::new();
                while let Ok((inbound, _)) = listener.accept().await {
                    taken.fetch_add(1, Ordering::SeqCst);
                    parked.push(inbound);
                }
            }
        });
        Self {
            addr,
            taken,
            _task: task,
        }
    }
}

/// A computer the phone's `caller` is paired with.
async fn paired_host(caller: &Caller) -> Host {
    let config = HostConfig {
        name: "studio".into(),
        state_dir: None,
        owner: OwnerRef::from_bytes([0x5a; 16]),
        limits: Limits::DEFAULT,
        clock: Arc::new(ManualClock::new()),
        ticket_identity: None,
        streams: None,
    };
    let (host, mut events) = Host::new(signer(), config, CpaceExchangeFactory).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let pairing = {
        let host = host.clone();
        tokio::spawn(async move {
            if let Ok((tcp, _)) = listener.accept().await {
                if let Ok(conn) = host.accept(tcp, Way::Lan).await {
                    while conn.accept_stream().await.is_some() {}
                }
            }
        })
    };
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
    pairing.abort();
    // The pairing granted the LAN only: the phone comes in through a relay too.
    let grant = host.grants().remove(0);
    host.set_ways(
        grant.id,
        grant.revision,
        WaySet::of(&[Way::Lan, Way::Relay]),
    )
    .unwrap();
    host
}

fn dial(addr: SocketAddr, relay: RelayId, handle: [u8; 32], key: &RelayClientKey) -> RelayDial {
    RelayDial {
        route: RelayRoute {
            endpoint: RelayEndpoint::parse(&addr.to_string()).unwrap(),
            relay,
            handle,
        },
        auth: RelayAuth::Paired(key.clone(), None),
    }
}

#[tokio::test(flavor = "current_thread")]
async fn a_grey_relay_loses_the_phone_dial_and_cools_off() {
    let caller = Caller::new(signer(), Arc::new(ManualClock::new()), Limits::DEFAULT);
    let host = paired_host(&caller).await;
    let pin = host.identity();
    let stalled = TestRelay::start().await;
    let clean = TestRelay::start().await;
    let proxy = StallProxy::start().await;
    let key = relay_key();
    let on_stalled = stalled.register(&host, &key).await;
    let on_clean = clean.register(&host, &key).await;
    // The stalled relay is reached through the proxy only, and comes first.
    let dials = [
        dial(proxy.addr, stalled.id(), on_stalled.handle, &key),
        dial(
            clean.running().local_addr,
            clean.id(),
            on_clean.handle,
            &key,
        ),
    ];
    let dialer = RelayDialer::new(AddrPolicy::debug());

    let t0 = Instant::now();
    let (conn, token, path) = connect(&dialer, &dials, &caller, pin, Class::Interactive)
        .await
        .expect("a session through the clean relay");
    let took = t0.elapsed();
    assert_eq!(conn.peer(), &pin);
    assert_eq!(path.leg.target.route.relay, clean.id());
    assert_eq!(path.dial.route.relay, clean.id());
    // Won one stagger after the stalled relay started, peer TLS included.
    assert!(took >= STAGGER, "{took:?}");
    assert!(took < STAGGER + Duration::from_secs(1), "{took:?}");
    assert_eq!(proxy.taken.load(Ordering::SeqCst), 1);
    // Direct QUIC still observes through the clean relay's UDP address.
    let token = token.expect("observe token");
    assert_eq!(Some(token.relay_udp()), clean.running().udp_addr);
    let clean_key = path.leg.target.key();
    let stalled_key = (stalled.id(), proxy.addr);
    assert!(matches!(
        dialer.pool().health(&clean_key),
        TargetHealth::Healthy { .. }
    ));
    match dialer.pool().health(&stalled_key) {
        TargetHealth::Degraded { until } => {
            let left = until - Instant::now();
            assert!(left > COOL_OFF - Duration::from_secs(1), "{left:?}");
        }
        other => panic!("{other:?}"),
    }

    // The next dial goes straight to the clean relay.
    let t1 = Instant::now();
    let (again, _, _) = connect(&dialer, &dials, &caller, pin, Class::Interactive)
        .await
        .expect("a second session");
    assert!(t1.elapsed() < STAGGER, "{:?}", t1.elapsed());
    assert_eq!(
        proxy.taken.load(Ordering::SeqCst),
        1,
        "the grey relay was tried"
    );

    // A session this phone closed keeps the relay healthy; one the far end
    // dropped soon after it was made cools the relay off.
    path.leg.closed(&CloseReason::Local(ErrorCode::NoError));
    assert!(matches!(
        dialer.pool().health(&clean_key),
        TargetHealth::Healthy { .. }
    ));
    path.leg.closed(&CloseReason::PipeClosed);
    assert!(matches!(
        dialer.pool().health(&clean_key),
        TargetHealth::Degraded { .. }
    ));
    drop((conn, again));
}
