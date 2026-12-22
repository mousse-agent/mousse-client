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
use tokio::{net::TcpListener, task::JoinHandle};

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
    let reached = Notify::new();
    let (conn, token, path) = connect(&dialer, &dials, &caller, pin, Class::Interactive, &reached)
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
    let (again, _, _) = connect(&dialer, &dials, &caller, pin, Class::Interactive, &reached)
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

/// The computer is reached as soon as the relay leads to it, not once it has let the
/// phone in: one that removed the phone keeps it waiting for ten seconds first.
#[tokio::test(flavor = "current_thread")]
async fn a_computer_that_refuses_the_phone_counts_as_reached_at_once() {
    let caller = Caller::new(signer(), Arc::new(ManualClock::new()), Limits::DEFAULT);
    let host = paired_host(signer(), &caller).await;
    let pin = host.identity();
    let relay = TestRelay::start().await;
    let key = relay_key();
    let on_relay = relay.register(&host, &key).await;
    let dials = [dial(
        relay.running().local_addr,
        relay.id(),
        on_relay.handle,
        &key,
    )];
    assert!(host.remove_grant(host.grants()[0].id).unwrap());
    let dialer = RelayDialer::new(AddrPolicy::debug());
    let reached = Notify::new();
    let connecting = connect(&dialer, &dials, &caller, pin, Class::Interactive, &reached);
    tokio::select! {
        done = connecting => panic!("answered at once: {:?}", done.err()),
        _ = reached.notified() => {}
        _ = tokio::time::sleep(Duration::from_secs(5)) => panic!("not reached"),
    }
}
