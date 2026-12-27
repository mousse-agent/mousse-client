//! A computer that removed this phone while its app was closed: once opened, the app
//! says that computer doesn't let this phone in, not that it is offline, and pairing
//! again works. It also comes back by itself when that computer lets it in again. A way
//! that alone is turned off does not keep it out: it comes by another, and with no other
//! the app says that this route is not allowed.

use std::{
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};

use mousse_net_core::{
    grants::OwnerRef,
    identity::{PublicKey, SoftwareKey},
    pairing::{CpaceExchangeFactory, InvitationKind},
    route_select::{Way, WaySet},
};
use mousse_net_io::{
    pipe::{route_from_addr, route_uri, TEST_CLASS_MAP_VAR},
    rng::{os_rng, random_bytes},
    store::hex,
    Host, HostConfig, HostEvent, Limits, SystemClock,
};
use mousse_phone_net::{
    EngineComputersChanged, IdentityError, PairingUpdate, PhoneNetEngine, PhoneNetEvents,
    PlatformIdentitySigner,
};
use tokio::{net::TcpListener, runtime::Runtime, task::JoinHandle};

struct Signer(SoftwareKey);

impl PlatformIdentitySigner for Signer {
    fn public_key_sec1(&self) -> Result<Vec<u8>, IdentityError> {
        Ok(self.0.public_key().as_bytes().to_vec())
    }
    fn sign_der(&self, record: Vec<u8>) -> Result<Vec<u8>, IdentityError> {
        Ok(self.0.sign_raw(&record).to_der())
    }
}

struct NoEvents;

impl PhoneNetEvents for NoEvents {
    fn computers_changed(&self, _event: EngineComputersChanged) {}
    fn pairing_update(&self, _event: PairingUpdate) {}
}

/// Where one app keeps its state.
fn new_dir() -> PathBuf {
    let name = format!("mousse-phone-removed-{}", hex(&random_bytes::<6>()));
    let dir = std::env::temp_dir().join(name);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// The app opened: its engine on the saved state in `dir`.
fn open_app(dir: &Path, key: &SoftwareKey) -> Arc<PhoneNetEngine> {
    let engine = PhoneNetEngine::new(
        Box::new(Signer(key.clone())),
        dir.to_str().unwrap().into(),
        "phone".into(),
        "http://localhost".into(),
        Box::new(NoEvents),
    )
    .unwrap();
    engine.start().unwrap();
    engine.on_foreground().unwrap();
    engine
}

/// The only computer's state, as the app reads it.
fn state(engine: &PhoneNetEngine) -> Option<(String, Option<String>)> {
    let list = engine.list_computers().unwrap().computers;
    list.into_iter().next().map(|c| (c.kind, c.reason))
}

/// Wait until the only computer is `kind`, and return every other state it had before.
fn wait_for(
    engine: &PhoneNetEngine,
    kind: &str,
    reason: Option<&str>,
) -> Vec<(String, Option<String>)> {
    let want = Some((kind.to_owned(), reason.map(str::to_owned)));
    // A refused phone asks again every 30 seconds.
    let deadline = Instant::now() + Duration::from_secs(50);
    let mut seen = Vec::new();
    loop {
        let now = state(engine);
        if now == want {
            return seen;
        }
        if let Some(now) = now.filter(|now| seen.last() != Some(now)) {
            seen.push(now);
        }
        assert!(Instant::now() < deadline, "never {want:?}, only {seen:?}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Take phones on a new loopback port, as if they came by `way`.
async fn listen(host: &Host, way: Way) -> (SocketAddr, JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let accepting = host.clone();
    let listening = tokio::spawn(async move {
        while let Ok((tcp, _)) = listener.accept().await {
            let host = accepting.clone();
            tokio::spawn(async move {
                // Kept until it ends: dropping it would close it.
                if let Ok(conn) = host.accept(tcp, way).await {
                    while conn.accept_stream().await.is_some() {}
                }
            });
        }
    });
    (address, listening)
}

/// A computer on loopback that lets in every phone that asks to pair.
fn computer(rt: &Runtime) -> (Host, String, JoinHandle<()>) {
    rt.block_on(async {
        let config = HostConfig {
            name: "studio".into(),
            state_dir: None,
            owner: OwnerRef::from_bytes([0x5a; 16]),
            limits: Limits::DEFAULT,
            clock: Arc::new(SystemClock::new()),
            ticket_identity: None,
            streams: None,
        };
        let key = Arc::new(SoftwareKey::generate(&mut os_rng()));
        let (host, mut events) = Host::new(key, config, CpaceExchangeFactory).unwrap();
        let (address, listening) = listen(&host, Way::Lan).await;
        let route = route_uri(&route_from_addr(address));
        let approving = host.clone();
        tokio::spawn(async move {
            while let Some(event) = events.recv().await {
                if let HostEvent::ApprovalRequested(request) = event {
                    approving.approve(&request).unwrap();
                }
            }
        });
        (host, route, listening)
    })
}

/// Scan the computer's code.
fn pair(engine: &PhoneNetEngine, host: &Host, route: &str) {
    let invitation = host
        .invite(InvitationKind::InPerson, vec![route.to_owned()], Way::Lan)
        .unwrap();
    let link = format!("mousse://pair?n=studio#{}", invitation.fragment);
    engine.start_pairing(link, None, None, true, None).unwrap();
}

/// A phone that paired, was removed on the computer while its app was closed, and is
/// open again: the app knows it isn't let in.
struct Removed {
    listening: JoinHandle<()>,
    _rt: Runtime,
    host: Host,
    route: String,
    phone: PublicKey,
    app: Arc<PhoneNetEngine>,
    dir: PathBuf,
}

fn removed_while_closed() -> Removed {
    let rt = Runtime::new().unwrap();
    let (host, route, listening) = computer(&rt);
    let key = SoftwareKey::generate(&mut os_rng());
    let dir = new_dir();

    let app = open_app(&dir, &key);
    pair(&app, &host, &route);
    wait_for(&app, "connected", None);
    app.stop();
    drop(app);

    let grant = host.grants().remove(0).id;
    assert!(host.remove_grant(grant).unwrap());

    let app = open_app(&dir, &key);
    let before = wait_for(&app, "offline", Some("access_denied"));
    assert!(
        before.iter().all(|(kind, _)| kind == "connecting"),
        "said something else first: {before:?}"
    );
    Removed {
        listening,
        _rt: rt,
        host,
        route,
        phone: key.public_key(),
        app,
        dir,
    }
}

impl Drop for Removed {
    fn drop(&mut self) {
        self.app.stop();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[test]
fn a_phone_removed_while_its_app_was_closed_is_told_so_and_can_pair_again() {
    let phone = removed_while_closed();
    pair(&phone.app, &phone.host, &phone.route);
    wait_for(&phone.app, "connected", None);
}

#[test]
fn a_refused_phone_comes_back_by_itself_when_it_is_let_in_again() {
    let phone = removed_while_closed();
    phone
        .host
        .add_grant(phone.phone, "phone".into(), None, WaySet::of(&[Way::Lan]))
        .unwrap();
    let before = wait_for(&phone.app, "connected", None);
    assert_eq!(
        before,
        [("offline".to_owned(), Some("access_denied".to_owned()))],
        "it keeps saying it isn't let in until it is"
    );
}

#[test]
fn a_refused_phone_still_says_so_when_the_computer_is_switched_off_after() {
    let phone = removed_while_closed();
    phone.listening.abort();
    // Past the next time it asks (30 seconds), which nobody answers.
    let until = Instant::now() + Duration::from_secs(34);
    while Instant::now() < until {
        assert_eq!(
            state(&phone.app),
            Some(("offline".to_owned(), Some("access_denied".to_owned())))
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// While the app was closed, the computer turned off the way the phone came by, and only
/// that one.
#[test]
fn a_phone_refused_on_one_way_comes_in_by_another() {
    let rt = Runtime::new().unwrap();
    let (host, lan, _lan) = computer(&rt);
    let (tailnet, _tailnet) = rt.block_on(listen(&host, Way::Tailscale));
    // The phone takes this loopback port for a tailnet address.
    std::env::set_var(TEST_CLASS_MAP_VAR, format!("{}=tailnet", tailnet.port()));
    let dir = new_dir();
    // The person added the tailnet address on the phone.
    let choices = dir
        .join("caller-relay")
        .join(hex(host.identity().as_bytes()));
    std::fs::create_dir_all(&choices).unwrap();
    let added = format!(r#"{{"manual":["tcp://{tailnet}"]}}"#);
    std::fs::write(choices.join("routes.json"), added).unwrap();
    let key = SoftwareKey::generate(&mut os_rng());
    let app = open_app(&dir, &key);
    pair(&app, &host, &lan);
    wait_for(&app, "connected", None);
    app.stop();
    drop(app);

    let grant = host.grants().remove(0);
    host.set_ways(grant.id, grant.revision, WaySet::of(&[Way::Tailscale]))
        .unwrap();
    let app = open_app(&dir, &key);
    let before = wait_for(&app, "connected", None);
    app.stop();
    let _ = std::fs::remove_dir_all(&dir);
    let connecting = ("connecting".to_owned(), None);
    assert_eq!(before, [connecting], "it took more than one attempt");
}

/// The computer turned off the only way the phone has while it is connected: the app says
/// the route is not allowed, says offline once the computer no longer answers, and is back
/// by itself when the way is on again.
#[test]
fn a_phone_with_no_other_way_is_told_the_route_is_not_allowed() {
    let rt = Runtime::new().unwrap();
    let (host, route, listening) = computer(&rt);
    let dir = new_dir();
    let app = open_app(&dir, &SoftwareKey::generate(&mut os_rng()));
    pair(&app, &host, &route);
    wait_for(&app, "connected", None);
    let allow = |ways: &[Way]| {
        let grant = host.grants().remove(0);
        host.set_ways(grant.id, grant.revision, WaySet::of(ways))
            .unwrap();
    };

    allow(&[Way::Relay]);
    let before = wait_for(&app, "offline", Some("route_not_allowed"));
    let offline = ("offline".to_owned(), None);
    assert!(!before.contains(&offline), "called offline: {before:?}");
    allow(&[Way::Lan, Way::Relay]);
    wait_for(&app, "connected", None);

    allow(&[Way::Relay]);
    wait_for(&app, "offline", Some("route_not_allowed"));
    listening.abort();
    wait_for(&app, "offline", None);
    app.stop();
    let _ = std::fs::remove_dir_all(&dir);
}
