//! The phone's relay dial path against two real relays on loopback, one of
//! them behind a proxy that accepts connections and forwards nothing (a grey
//! failure), with a paired computer registered on both.

#[path = "../../tests/common/relay.rs"]
mod relay_fixture;

use super::*;
use mousse_net_core::{identity::SoftwareKey, relay::RelayId, relay_endpoint::RelayEndpoint};
use mousse_net_io::{
    pool::{TargetHealth, COOL_OFF, STAGGER},
    rng::os_rng,
    Limits, ManualClock, SharedSigner,
};
use relay_fixture::{paired_host, relay_key, TestRelay};
use std::{
    net::SocketAddr,
    sync::atomic::{AtomicUsize, Ordering},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    task::JoinHandle,
};

fn signer() -> SharedSigner {
    Arc::new(SoftwareKey::generate(&mut os_rng()))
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

/// Forwards to `to`, but holds the next thing the caller sends for as long as `hold` says.
async fn slow_proxy(to: SocketAddr, hold: Arc<Mutex<Duration>>) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        while let Ok((inbound, _)) = listener.accept().await {
            let hold = hold.clone();
            let (mut from_caller, mut to_caller) = inbound.into_split();
            let (mut from_relay, mut to_relay) = TcpStream::connect(to).await.unwrap().into_split();
            tokio::spawn(async move { tokio::io::copy(&mut from_relay, &mut to_caller).await });
            tokio::spawn(async move {
                let mut bytes = vec![0; 16 * 1024];
                while let Ok(n @ 1..) = from_caller.read(&mut bytes).await {
                    let held = std::mem::take(&mut *hold.lock().unwrap());
                    tokio::time::sleep(held).await;
                    if to_relay.write_all(&bytes[..n]).await.is_err() {
                        break;
                    }
                }
            });
        }
    });
    addr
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
    let host = paired_host(signer(), &caller).await;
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
    let give_up = GiveUp::after(ADMIT_WITHIN);
    let (conn, token, path) = connect(&dialer, &dials, &caller, pin, Class::Interactive, &give_up)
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
    let (again, _, _) = connect(&dialer, &dials, &caller, pin, Class::Interactive, &give_up)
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

/// A computer that removed this phone refuses it ten seconds after it was reached. Behind
/// a slow relay, reaching it takes seconds too: the refusal still arrives, and the attempt
/// is not given up before it.
#[tokio::test(flavor = "current_thread")]
async fn a_refusal_arrives_through_a_slow_relay() {
    let caller = Caller::new(signer(), Arc::new(ManualClock::new()), Limits::DEFAULT);
    let host = paired_host(signer(), &caller).await;
    let pin = host.identity();
    let relay = TestRelay::start().await;
    let key = relay_key();
    let on_relay = relay.register(&host, &key).await;
    let hold = Arc::new(Mutex::new(Duration::ZERO));
    let proxy = slow_proxy(relay.running().local_addr, hold.clone()).await;
    let dials = [dial(proxy, relay.id(), on_relay.handle, &key)];
    assert!(host.remove_grant(host.grants()[0].id).unwrap());
    let dialer = RelayDialer::new(AddrPolicy::debug());

    let give_up = GiveUp::after(Duration::ZERO);
    let mut moved = give_up.0.subscribe();
    let slow_down = async {
        // The relay leads to the computer now: its TLS takes four seconds.
        moved.changed().await.unwrap();
        *hold.lock().unwrap() = Duration::from_secs(4);
        std::future::pending::<()>().await
    };
    let connecting = connect(&dialer, &dials, &caller, pin, Class::Interactive, &give_up);
    let said = tokio::select! {
        said = connecting => said.map(|_| ()),
        () = slow_down => unreachable!(),
    };
    let error = said.unwrap_err();
    assert!(peer_refused(&error), "{error:?}");
    assert!(*give_up.0.borrow() > Instant::now(), "given up before it");
}

/// Right after a pairing the relay knows only the invitation. A session opened with it is
/// told apart, for it can never learn the phone's public address; one opened with the key can.
#[tokio::test(flavor = "current_thread")]
async fn a_session_opened_with_the_invitation_has_no_observe_token() {
    let caller = Caller::new(signer(), Arc::new(ManualClock::new()), Limits::DEFAULT);
    let host = paired_host(signer(), &caller).await;
    let relay = TestRelay::start().await;
    let (key, tag) = (relay_key(), [7; 32]);
    let registered = relay.register(&host, &key).await;
    let mut dial = dial(
        relay.running().local_addr,
        relay.id(),
        registered.handle,
        &key,
    );
    dial.auth = RelayAuth::Paired((*key).clone(), Some(tag));
    let dialer = RelayDialer::new(AddrPolicy::debug());
    let open = async || {
        let (_conn, token, path) = connect(
            &dialer,
            std::slice::from_ref(&dial),
            &caller,
            host.identity(),
            Class::Interactive,
            &GiveUp::after(ADMIT_WITHIN),
        )
        .await
        .expect("a session through the relay");
        (path.joined, token.is_some())
    };

    registered.let_in(None, Some(tag)).await;
    assert_eq!(open().await, (true, false));
    registered.let_in(Some(&key), None).await;
    assert_eq!(open().await, (false, true));
}

/// A relay on its owner's home network is never used through another device's invitation.
/// The person learns that, not only that pairing did not finish.
#[tokio::test]
async fn an_invitation_through_a_home_relay_says_so() {
    use crate::pairing::{open_failure, PairingError};
    use mousse_net_core::pairing::{InvitationId, InvitationKind, TicketSecret, TICKET_VERSION};

    let caller = Caller::new(signer(), Arc::new(ManualClock::new()), Limits::DEFAULT);
    let ticket = Ticket {
        version: TICKET_VERSION,
        kind: InvitationKind::SendLink,
        host_identity: SoftwareKey::generate(&mut os_rng()).public_key(),
        invitation: InvitationId([7; 16]),
        secret: TicketSecret::from_bytes([9; 16]),
        expires_at: mousse_net_core::UnixTime(u64::MAX / 2),
        routes: Vec::new(),
    };
    let why = async |endpoint: &str| {
        let way = InvitationRoute::Relay(RelayRoute {
            relay: RelayId([1; 32]),
            endpoint: RelayEndpoint::parse(endpoint).unwrap(),
            handle: [2; 32],
        });
        let dialer = RelayDialer::new(AddrPolicy::debug());
        match way.open(&caller, &dialer, &ticket).await {
            Ok(_) => panic!("{endpoint} opened"),
            Err(error) => open_failure(&way, error),
        }
    };
    for home in ["192.168.1.9:443", "10.0.0.4:443", "[fd12:3456::9]:443"] {
        assert_eq!(why(home).await, PairingError::RelayNotPublic, "{home}");
    }
    // Allowed, but nothing answers there.
    let gone = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = gone.local_addr().unwrap().to_string();
    drop(gone);
    assert_eq!(why(&addr).await, PairingError::Unreachable);
}
