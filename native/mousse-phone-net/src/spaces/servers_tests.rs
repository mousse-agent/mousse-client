//! One phone profile with Groups on several private servers, each a real one on loopback.
use super::{
    failure, GroupsEvents, PhoneSpacesProfile, PlatformSpacesSigner, SpacesEnrollment, SpacesError,
    SpacesProfileConfig, SpacesPurpose, SpacesServer,
};
use mousse_net_core::identity::SoftwareKey;
use mousse_net_io::{rng::random_bytes, store::hex};
use mousse_spaces::Server;
use rcgen::{BasicConstraints, CertificateParams, IsCa, Issuer, KeyPair, KeyUsagePurpose};
use serde_json::{json, Value};
use spaces_client::{Kept, SignIn, SigningIn};
use spaces_store::Service;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst},
        Arc, Mutex,
    },
    thread::JoinHandle,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    runtime::Runtime,
    sync::oneshot,
};

struct Folder(PathBuf);

impl Folder {
    fn new() -> Self {
        let path = std::env::temp_dir().join(hex(&random_bytes::<16>()));
        std::fs::create_dir(&path).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        Self(path)
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The phone's keys by the number they are made from. Like the platform signers it signs only for the enrolled pair of
/// Group and public key.
struct Keys(Vec<(Vec<u8>, u8)>);

impl PlatformSpacesSigner for Keys {
    fn sign_der(
        &self,
        group_id: Vec<u8>,
        device_public_key_sec1: Vec<u8>,
        _: SpacesPurpose,
        record: Vec<u8>,
    ) -> Result<Vec<u8>, SpacesError> {
        self.0
            .iter()
            .find(|(group, n)| *group == group_id && public(*n) == device_public_key_sec1)
            .map(|(_, n)| secret(*n).sign_raw(&record).to_der())
            .ok_or_else(|| failure("signer_unavailable"))
    }
}

fn secret(n: u8) -> SoftwareKey {
    SoftwareKey::from_secret_bytes(&[n; 32]).unwrap()
}

fn public(n: u8) -> Vec<u8> {
    secret(n).public_key().as_bytes().to_vec()
}

/// A running private server with one Group, whose owner is this phone's key `device`.
struct Private {
    address: String,
    ca: Vec<u8>,
    spki: Vec<u8>,
    identity: u8,
    device: u8,
    group: Vec<u8>,
    general: String,
    stop: Option<oneshot::Sender<()>>,
    _data: Folder,
}

impl Private {
    fn start(runtime: &Runtime, identity: u8, device: u8, name: &str) -> Self {
        Self::start_for(runtime, identity, device, name, "127.0.0.1")
    }

    /// One that phones reach at `host`, at the same port: it listens there, or on loopback when that is no plain address.
    fn start_for(runtime: &Runtime, identity: u8, device: u8, name: &str, host: &str) -> Self {
        let mut ca = CertificateParams::new(Vec::<String>::new()).unwrap();
        ca.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        ca.key_usages.push(KeyUsagePurpose::KeyCertSign);
        let issuer = KeyPair::generate().unwrap();
        let root = ca.self_signed(&issuer).unwrap();
        let tls = KeyPair::generate().unwrap();
        let cert = CertificateParams::new(vec![host.trim_matches(['[', ']']).to_owned()])
            .unwrap()
            .signed_by(&tls, &Issuer::new(ca, issuer))
            .unwrap();
        let key = |n: u8| spaces_store::SoftwareKey::from_secret_bytes(&[n; 32]).unwrap();
        let data = Folder::new();
        let mut store = Service::open(&data.0).unwrap();
        let made = store.create(&key(device), [1; 16], name, "Mina").unwrap();
        let server = runtime
            .block_on(Server::bind_public(
                std::net::SocketAddr::new(host.parse().unwrap_or([127, 0, 0, 1].into()), 0),
                host,
                store,
                cert.der().to_vec(),
                tls.serialize_der(),
                key(identity),
                Some(key(99).public_key()),
            ))
            .unwrap();
        let address = server.address().unwrap().to_string();
        let (stop, stopped) = oneshot::channel::<()>();
        runtime.spawn(server.run(async move {
            let _ = stopped.await;
        }));
        Self {
            address,
            ca: root.der().to_vec(),
            spki: spaces_client::pin(cert.der()).unwrap().to_vec(),
            identity,
            device,
            group: made.group.to_vec(),
            general: hex(&made.general),
            stop: Some(stop),
            _data: data,
        }
    }

    fn server(&self) -> SpacesServer {
        SpacesServer {
            address: self.address.clone(),
            ca_der: self.ca.clone(),
            spki_sha256: self.spki.clone(),
            server_public_key_sec1: public(self.identity),
            enrollments: vec![SpacesEnrollment {
                group_id: self.group.clone(),
                device_public_key_sec1: public(self.device),
            }],
        }
    }
}

fn open(
    root: &Folder,
    first: SpacesServer,
    servers: Vec<SpacesServer>,
    keys: &[&Private],
) -> Result<Arc<PhoneSpacesProfile>, SpacesError> {
    let config = SpacesProfileConfig {
        private_root: root.0.to_str().unwrap().into(),
        profile_id: vec![2; 16],
        address: first.address,
        ca_der: first.ca_der,
        spki_sha256: first.spki_sha256,
        server_public_key_sec1: first.server_public_key_sec1,
        enrollments: first.enrollments,
        servers,
    };
    let keys = keys.iter().map(|p| (p.group.clone(), p.device)).collect();
    PhoneSpacesProfile::new(config, Box::new(Keys(keys)))
}

fn ask(profile: &PhoneSpacesProfile, operation: &str, input: Value) -> Result<Value, SpacesError> {
    profile
        .request(operation.into(), input.to_string(), 0)
        .map(|answer| serde_json::from_str(&answer).unwrap())
}

/// Every Group of the list, whatever its page.
fn listed(profile: &PhoneSpacesProfile) -> Vec<Value> {
    let (mut rows, mut input) = (Vec::new(), json!({}));
    loop {
        let page = ask(profile, "groups.list", input).unwrap();
        rows.extend(page["groups"].as_array().unwrap().iter().cloned());
        let Some(next) = page.get("next") else {
            return rows;
        };
        input = json!({ "cursor": next });
    }
}

fn named(rows: &[Value], name: &str) -> String {
    let row = rows.iter().find(|r| r["name"] == name).unwrap();
    row["groupId"].as_str().unwrap().to_owned()
}

fn send(
    profile: &PhoneSpacesProfile,
    to: (&str, &Private),
    token: &str,
    text: &str,
) -> Result<Value, SpacesError> {
    ask(
        profile,
        "groups.send",
        json!({"groupId": to.0, "channelId": to.1.general, "clientMessageId": token, "text": text, "mentions": []}),
    )
}

fn texts(profile: &PhoneSpacesProfile, of: (&str, &Private)) -> Vec<String> {
    let page = ask(
        profile,
        "groups.open",
        json!({"groupId": of.0, "channelId": of.1.general}),
    )
    .unwrap();
    let rows = page["messages"].as_array().unwrap().iter();
    rows.map(|m| m["text"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn a_profile_with_one_server_takes_a_second_and_keeps_each_group_on_its_own() {
    let runtime = Runtime::new().unwrap();
    let a = Private::start(&runtime, 11, 21, "Atlas");
    let mut b = Private::start(&runtime, 12, 22, "Borealis");
    let root = Folder::new();

    // A profile from before, with only the one server.
    let one = open(&root, a.server(), vec![], &[&a]).unwrap();
    let atlas = named(&listed(&one), "Atlas");
    let receipt = send(&one, (&atlas, &a), "t-1", "for Atlas").unwrap();
    one.shutdown().unwrap();

    let two = || open(&root, a.server(), vec![b.server()], &[&a, &b]).unwrap();
    let both = two();
    let rows = listed(&both);
    assert_eq!(rows.len(), 2);
    assert_eq!(named(&rows, "Atlas"), atlas);
    let borealis = named(&rows, "Borealis");
    // The send of the older profile keeps its receipt, and each server gets only its own Group's messages.
    assert_eq!(
        send(&both, (&atlas, &a), "t-1", "for Atlas").unwrap(),
        receipt
    );
    send(&both, (&borealis, &b), "t-1", "for Borealis").unwrap();
    assert_eq!(texts(&both, (&atlas, &a)), ["for Atlas"]);
    assert_eq!(texts(&both, (&borealis, &b)), ["for Borealis"]);
    both.shutdown().unwrap();

    let again = two();
    let rows = listed(&again);
    assert_eq!(named(&rows, "Atlas"), atlas);
    assert_eq!(named(&rows, "Borealis"), borealis);
    again.shutdown().unwrap();

    // Without the second server its Group is out of the list, not lost.
    let one = open(&root, a.server(), vec![], &[&a]).unwrap();
    let rows = listed(&one);
    assert_eq!(rows.len(), 1);
    assert_eq!(named(&rows, "Atlas"), atlas);
    one.shutdown().unwrap();

    // A server that is down takes only its own Group with it.
    let again = two();
    drop(b.stop.take());
    runtime.block_on(async {
        while tokio::net::TcpStream::connect(&b.address).await.is_ok() {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    });
    let rows = listed(&again);
    let down = rows.iter().find(|r| r["groupId"] == borealis).unwrap();
    assert!(down["unreachable"].is_string());
    assert_eq!(named(&rows, "Atlas"), atlas);
    send(&again, (&atlas, &a), "t-2", "still here").unwrap();
    assert_eq!(texts(&again, (&atlas, &a)), ["for Atlas", "still here"]);
    again.shutdown().unwrap();
}

#[test]
fn a_page_names_the_send_it_was_asked_about_and_no_other_with_the_same_words() {
    let runtime = Runtime::new().unwrap();
    let a = Private::start(&runtime, 11, 21, "Atlas");
    let root = Folder::new();
    let phone = open(&root, a.server(), vec![], &[&a]).unwrap();
    let atlas = named(&listed(&phone), "Atlas");
    let receipt = send(&phone, (&atlas, &a), "t-1", "On my way").unwrap();
    send(&phone, (&atlas, &a), "t-2", "On my way").unwrap();
    phone.shutdown().unwrap();

    // By the record on the phone, so also once the app has ended.
    let phone = open(&root, a.server(), vec![], &[&a]).unwrap();
    listed(&phone);
    let read = |method: &str, ids: Value| {
        let mut input = json!({"groupId": atlas, "channelId": a.general, "clientMessageIds": ids});
        if method == "groups.history" {
            input["before"] = json!("3");
        }
        ask(&phone, method, input)
    };
    for method in ["groups.open", "groups.history"] {
        let page = read(method, json!(["t-1", "never-sent"])).unwrap();
        let rows = page["messages"].as_array().unwrap();
        assert_eq!(rows.len(), 2, "{method}");
        assert_eq!(rows[0]["clientMessageId"], "t-1", "{method}");
        assert_eq!(rows[0]["messageId"], receipt["messageId"], "{method}");
        assert!(rows[1].get("clientMessageId").is_none(), "{method}");
        let ids: Vec<_> = (0..65).map(|n| format!("t-{n}")).collect();
        assert_eq!(
            read(method, json!(ids[..64])).unwrap()["messages"][1]["clientMessageId"],
            "t-2"
        );
        assert_eq!(
            read(method, json!(ids)),
            Err(failure("invalid_request")),
            "{method}"
        );
    }
    phone.shutdown().unwrap();
}

#[test]
fn a_send_with_its_time_arrives_once_also_after_the_phone_lost_its_record() {
    let runtime = Runtime::new().unwrap();
    let a = Private::start(&runtime, 11, 21, "Atlas");
    let (first, second) = (Folder::new(), Folder::new());
    let phone = open(&first, a.server(), vec![], &[&a]).unwrap();
    let atlas = named(&listed(&phone), "Atlas");
    let kept = |text: &str| {
        json!({
            "groupId": atlas, "channelId": a.general, "clientMessageId": "0a".repeat(16),
            "createdAt": 1_766_000_000_000_u64, "text": text, "mentions": [],
        })
    };
    let receipt = ask(&phone, "groups.send", kept("On my way")).unwrap();
    phone.shutdown().unwrap();

    // The same enrollment with a new database, as after an older copy of it came back.
    let phone = open(&second, a.server(), vec![], &[&a]).unwrap();
    assert_eq!(named(&listed(&phone), "Atlas"), atlas);
    assert_eq!(
        ask(&phone, "groups.send", kept("On my way")),
        Ok(receipt)
    );
    assert_eq!(
        ask(&phone, "groups.send", kept("Not on my way")),
        Err(failure("id_conflict"))
    );
    assert_eq!(texts(&phone, (&atlas, &a)), ["On my way"]);
    phone.shutdown().unwrap();
}

#[test]
fn a_wrong_further_server_opens_nothing_or_fails_only_its_own_group() {
    let runtime = Runtime::new().unwrap();
    let a = Private::start(&runtime, 11, 21, "Atlas");
    let b = Private::start(&runtime, 12, 22, "Borealis");
    let root = Folder::new();
    type Change = fn(&mut SpacesServer, &Private);
    let invalid: [(Change, &str); 7] = [
        (
            |s, _| s.address = "example.com:443".into(),
            "invalid_request",
        ),
        (
            |s, _| s.address = "127.0.0.1:0".into(),
            "storage_unavailable",
        ),
        (|s, _| s.ca_der.clear(), "storage_unavailable"),
        (|s, _| s.spki_sha256.truncate(31), "invalid_request"),
        (|s, _| s.server_public_key_sec1.clear(), "invalid_request"),
        // The first server named twice.
        (
            |s, a| s.server_public_key_sec1 = public(a.identity),
            "storage_unavailable",
        ),
        // The key of the first server's Group.
        (
            |s, a| s.enrollments[0].device_public_key_sec1 = public(a.device),
            "invalid_request",
        ),
    ];
    for (n, (change, code)) in invalid.into_iter().enumerate() {
        let mut second = b.server();
        change(&mut second, &a);
        let opened = open(&root, a.server(), vec![second], &[&a, &b]);
        assert_eq!(opened.err(), Some(failure(code)), "case {n}");
        assert!(!root.0.join("client.sqlite").exists(), "case {n}");
    }

    // Trust is per server: the pin of one does nothing for the other.
    let mut second = b.server();
    second.spki_sha256 = a.spki.clone();
    let profile = open(&root, a.server(), vec![second], &[&a, &b]).unwrap();
    let rows = listed(&profile);
    assert_eq!(rows.len(), 2);
    named(&rows, "Atlas");
    assert!(rows.iter().any(|r| r["unreachable"] == "trust_failed"));
    profile.shutdown().unwrap();
}

/// A clean phone opens with no provisioned server. Reviewing and trusting a
/// server need no Group, so they are there from the start.
#[test]
fn a_clean_phone_opens_without_a_server_and_can_trust_one() {
    let none = |ca_der: Vec<u8>| SpacesServer {
        address: String::new(),
        ca_der,
        spki_sha256: vec![],
        server_public_key_sec1: vec![],
        enrollments: vec![],
    };
    let root = Folder::new();
    let profile = open(&root, none(vec![]), vec![], &[]).unwrap();
    let methods = profile.permission_methods();
    for m in ["groups.server.review", "groups.server.trust"] {
        assert!(methods.contains(&m.to_owned()), "{m}");
    }
    // Each reaches its handler without a groupId: refused for what it was
    // given, never as unsupported.
    assert_eq!(
        ask(&profile, "groups.server.review", json!({ "locator": "x" })),
        Err(failure("invalid_request"))
    );
    assert_eq!(
        ask(
            &profile,
            "groups.server.trust",
            json!({"operationId":"trust-1","candidateId":"00".repeat(16),
                "fingerprint":"ab".repeat(32)}),
        ),
        Err(failure("invalid_request"))
    );
    profile.shutdown().unwrap();
    // Half a server is not a clean phone.
    let other = Folder::new();
    assert_eq!(
        open(&other, none(vec![0]), vec![], &[]).err(),
        Some(failure("invalid_request"))
    );
}

#[test]
fn a_profile_holds_more_than_16_groups() {
    let root = Folder::new();
    let server = |identity: u8, devices: std::ops::Range<u8>| SpacesServer {
        address: "127.0.0.1:443".into(),
        // Fails before any connection.
        ca_der: vec![0],
        spki_sha256: vec![1; 32],
        server_public_key_sec1: public(identity),
        enrollments: devices
            .map(|n| SpacesEnrollment {
                group_id: vec![n; 16],
                device_public_key_sec1: public(n),
            })
            .collect(),
    };
    let profile = open(&root, server(1, 10..30), vec![server(2, 30..50)], &[]).unwrap();
    assert_eq!(listed(&profile).len(), 40);
    profile.shutdown().unwrap();
}

/// Stands between the phone and a server. A connection taken while it holds never gets a byte back.
struct Relay {
    address: String,
    holds: Arc<AtomicBool>,
    taken: Arc<AtomicUsize>,
    /// How many are open now.
    open: Arc<AtomicUsize>,
    /// While true, what comes waits here; `waits` counts it.
    pauses: tokio::sync::watch::Sender<bool>,
    waits: Arc<AtomicUsize>,
}

async fn pass_on(
    mut from: impl AsyncRead + Unpin,
    mut to: impl AsyncWrite + Unpin,
    mut pauses: tokio::sync::watch::Receiver<bool>,
    waits: &AtomicUsize,
) {
    let mut piece = [0; 4096];
    while let Ok(n @ 1..) = from.read(&mut piece).await {
        waits.fetch_add(usize::from(*pauses.borrow()), SeqCst);
        let _ = pauses.wait_for(|pauses| !pauses).await;
        if to.write_all(&piece[..n]).await.is_err() {
            return;
        }
    }
}

impl Relay {
    /// On the other loopback address, as a server wants to be reached at its own port.
    fn start(runtime: &Runtime, to: &str) -> Self {
        let port = to.rsplit_once(':').unwrap().1;
        let listener = runtime
            .block_on(tokio::net::TcpListener::bind(format!("[::1]:{port}")))
            .unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let holds = Arc::new(AtomicBool::new(false));
        let [taken, open, waits] = [0; 3].map(|n| Arc::new(AtomicUsize::new(n)));
        let pauses = tokio::sync::watch::Sender::new(false);
        let (to, hold, count) = (to.to_owned(), holds.clone(), taken.clone());
        let (now, pause, wait) = (open.clone(), pauses.clone(), waits.clone());
        runtime.spawn(async move {
            while let Ok((mut phone, _)) = listener.accept().await {
                count.fetch_add(1, SeqCst);
                let (to, held) = (to.clone(), hold.load(SeqCst));
                let (now, pause, wait) = (now.clone(), pause.clone(), wait.clone());
                now.fetch_add(1, SeqCst);
                tokio::spawn(async move {
                    if held {
                        // Until the phone lets go of it.
                        let _ = tokio::io::copy(&mut phone, &mut tokio::io::sink()).await;
                    } else {
                        let mut server = tokio::net::TcpStream::connect(to).await.unwrap();
                        let ((from_phone, to_phone), (from_server, to_server)) = (phone.split(), server.split());
                        tokio::select! {
                            () = pass_on(from_phone, to_server, pause.subscribe(), &wait) => {}
                            () = pass_on(from_server, to_phone, pause.subscribe(), &wait) => {}
                        }
                    }
                    now.fetch_sub(1, SeqCst);
                });
            }
        });
        Self {
            address,
            holds,
            taken,
            open,
            pauses,
            waits,
        }
    }

    fn open(&self) -> usize {
        self.open.load(SeqCst)
    }

    /// How many connections `ask` needs.
    fn made(&self, ask: impl Fn()) -> usize {
        let before = self.taken();
        ask();
        self.taken() - before
    }

    fn taken(&self) -> usize {
        self.taken.load(SeqCst)
    }

    /// Runs `ask` on a thread of its own, and returns once its connection is held.
    fn held<T: Send + 'static>(&self, ask: impl FnOnce() -> T + Send + 'static) -> JoinHandle<T> {
        let before = self.taken();
        self.holds.store(true, SeqCst);
        let asked = std::thread::spawn(ask);
        until(|| self.taken() > before);
        self.holds.store(false, SeqCst);
        asked
    }
}

fn until(done: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !done() {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// Fails when `work` had to wait for the call that is held.
fn soon<T>(work: impl FnOnce() -> T) -> T {
    let started = Instant::now();
    let done = work();
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "waited {:?}",
        started.elapsed()
    );
    done
}

/// A phone with one Group behind a relay, with three messages in it.
struct Chat {
    relay: Relay,
    phone: Arc<PhoneSpacesProfile>,
    root: Folder,
    server: Private,
    group: String,
    _runtime: Runtime,
}

impl Chat {
    fn start() -> Self {
        let runtime = Runtime::new().unwrap();
        let server = Private::start_for(&runtime, 11, 21, "Atlas", "[::1]");
        let relay = Relay::start(&runtime, &server.address);
        let root = Folder::new();
        let phone = open(
            &root,
            SpacesServer {
                address: relay.address.clone(),
                ..server.server()
            },
            vec![],
            &[&server],
        )
        .unwrap();
        let group = named(&listed(&phone), "Atlas");
        let chat = Self {
            relay,
            phone,
            root,
            server,
            group,
            _runtime: runtime,
        };
        for n in 1..=3 {
            chat.send(n).unwrap();
        }
        chat
    }

    fn send(&self, n: usize) -> Result<Value, SpacesError> {
        send(
            &self.phone,
            (&self.group, &self.server),
            &format!("t-{n}"),
            &format!("m{n}"),
        )
    }

    fn texts(&self) -> Vec<String> {
        texts(&self.phone, (&self.group, &self.server))
    }

    /// Asks for the messages before the third.
    fn older(&self) -> impl FnOnce() -> Result<Value, SpacesError> + Send + 'static {
        let input = json!({"groupId": self.group, "channelId": self.server.general, "before": "3"});
        let phone = self.phone.clone();
        move || ask(&phone, "groups.history", input)
    }
}

fn older_texts(answer: Result<Value, SpacesError>) -> Vec<Value> {
    let rows = answer.unwrap()["messages"].as_array().unwrap().clone();
    rows.into_iter().map(|m| m["text"].clone()).collect()
}

#[test]
fn a_chat_opens_and_sends_at_once_while_older_pages_get_no_answer() {
    let chat = Chat::start();
    let older = chat.relay.held(chat.older());
    assert_eq!(soon(|| chat.texts()), ["m1", "m2", "m3"]);
    // It is asked for again by itself after that, and answered now that nothing is held.
    assert_eq!(older_texts(older.join().unwrap()), ["m1", "m2"]);

    let older = chat.relay.held(chat.older());
    soon(|| chat.send(4)).unwrap();
    assert_eq!(older_texts(older.join().unwrap()), ["m1", "m2"]);
    assert_eq!(chat.texts(), ["m1", "m2", "m3", "m4"]);
}

#[test]
fn a_newer_read_of_older_pages_ends_one_that_gets_no_answer() {
    let chat = Chat::start();
    let older = chat.relay.held(chat.older());
    assert_eq!(older_texts(soon(chat.older())), ["m1", "m2"]);
    assert_eq!(older.join().unwrap(), Err(failure("cancelled")));
}

#[test]
fn shutdown_ends_a_read_of_older_pages_and_frees_the_database() {
    let chat = Chat::start();
    let older = chat.relay.held(chat.older());
    soon(|| chat.phone.shutdown()).unwrap();
    assert_eq!(older.join().unwrap(), Err(failure("closed")));
    let server = SpacesServer {
        address: chat.relay.address.clone(),
        ..chat.server.server()
    };
    let again = open(&chat.root, server, vec![], &[&chat.server]).unwrap();
    assert_eq!(
        texts(&again, (&chat.group, &chat.server)),
        ["m1", "m2", "m3"]
    );
    again.shutdown().unwrap();
}

/// The app gives up on a request 30 seconds after it asked, and asks again. What it gave up on must not run on, or
/// each new read would wait for the ones before it.
#[test]
fn a_read_ends_when_the_app_gives_up_on_it_and_a_send_does_not() {
    let chat = Chat::start();
    let input = json!({"groupId": chat.group, "channelId": chat.server.general}).to_string();
    let read = move |phone: &PhoneSpacesProfile, waited| {
        phone.request("groups.open".into(), input.clone(), waited)
    };
    let before = chat.relay.taken();
    for waited in [30_000, 90_000] {
        assert_eq!(read(&chat.phone, waited), Err(failure("timeout")));
    }
    assert_eq!(chat.relay.taken(), before);
    // Held once it runs: it ends with what is left of its time, and the next one is answered.
    let phone = chat.phone.clone();
    let stalled = chat.relay.held(move || soon(|| read(&phone, 29_000)));
    assert_eq!(
        chat.phone.request("groups.list".into(), "{}".into(), 0),
        Err(failure("busy"))
    );
    assert_eq!(stalled.join().unwrap(), Err(failure("timeout")));
    assert_eq!(soon(|| chat.texts()), ["m1", "m2", "m3"]);
    // A send always goes: the person's words are not dropped for a wait.
    let send = json!({"groupId": chat.group, "channelId": chat.server.general, "clientMessageId": "late", "text": "m4", "mentions": []});
    chat.phone
        .request("groups.send".into(), send.to_string(), 90_000)
        .unwrap();
    assert_eq!(chat.texts(), ["m1", "m2", "m3", "m4"]);
}

/// The app's Groups listener: the reason of each event, for one Group.
struct Heard(Arc<Mutex<Vec<String>>>);

impl GroupsEvents for Heard {
    fn groups_changed(&self, event_json: String) {
        let event: Value = serde_json::from_str(&event_json).unwrap();
        assert_eq!(event["ev"], "groups.changed");
        self.0.lock().unwrap().push(event["reason"].as_str().unwrap().to_owned());
    }
}

/// Gives what the listener of `phone` was told since the last look, and starts again.
fn listen(phone: &PhoneSpacesProfile) -> impl Fn(bool) -> Vec<String> {
    let log = Arc::new(Mutex::new(Vec::new()));
    phone.set_groups_listener(Box::new(Heard(log.clone())));
    move |forget| {
        let mut log = log.lock().unwrap();
        if forget {
            std::mem::take(&mut *log)
        } else {
            log.clone()
        }
    }
}

#[test]
fn a_private_chat_works_only_while_the_watch_of_its_group_is_up() {
    let runtime = Runtime::new().unwrap();
    let a = Private::start(&runtime, 11, 21, "Atlas");
    let root = Folder::new();
    let phone = open(&root, a.server(), vec![], &[&a]).unwrap();
    let atlas = named(&listed(&phone), "Atlas");
    let told = listen(&phone);
    let no_watch = Err(failure("no_watch"));
    let private = |method: &str| ask(&phone, method, json!({"groupId": atlas}));

    // Without a watch, every private operation is refused, the channels too.
    for method in [
        "groups.private.channels",
        "groups.private.list",
        "groups.private.people",
    ] {
        assert_eq!(private(method), no_watch, "{method}");
    }
    // Other reads of the Group are not.
    texts(&phone, (&atlas, &a));

    // The app is not in front yet: no watch starts.
    phone.watch(atlas.clone(), vec![a.general.clone()], HashMap::new()).unwrap();
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(told(false), Vec::<String>::new());
    assert_eq!(private("groups.private.channels"), no_watch);

    // Up once the server answered the watch, before the app hears `coverage`.
    phone.set_foreground(true);
    until(|| told(false) == ["coverage"]);
    assert_ne!(private("groups.private.channels"), no_watch);

    // The app goes away and comes back: the watch begins again. Refused
    // until it is up again. Told so only in a Group with private chat, which
    // this server turns on from mousse-spaces 4ada148 on.
    told(true);
    phone.set_foreground(false);
    until(|| private("groups.private.channels") == no_watch);
    std::thread::sleep(Duration::from_millis(300));
    let gaps_told = told(false) == ["ended"];
    assert!(gaps_told || told(false).is_empty(), "{:?}", told(false));
    phone.set_foreground(true);
    until(|| private("groups.private.channels") != no_watch);
    std::thread::sleep(Duration::from_millis(300));
    let gap: Vec<String> = if gaps_told {
        vec!["ended".into(), "resumed".into()]
    } else {
        vec!["coverage".into()]
    };
    assert_eq!(told(true), gap);

    // Another network: the same, even though it starts again at once.
    phone.network_changed();
    std::thread::sleep(Duration::from_millis(300));
    until(|| private("groups.private.channels") != no_watch);
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(told(true), gap);

    // Not after the app stops watching it.
    phone.unwatch(atlas.clone());
    assert_eq!(private("groups.private.channels"), no_watch);
    // Watched again: a fresh watch, which tells `coverage` again.
    told(true);
    phone.watch(atlas.clone(), vec![a.general.clone()], HashMap::new()).unwrap();
    until(|| told(false) == ["coverage"]);
    assert_ne!(private("groups.private.channels"), no_watch);
    phone.shutdown().unwrap();
}

#[test]
fn a_watch_never_waits_for_a_request_and_tells_nothing_after_shutdown() {
    let chat = Chat::start();
    let log = Arc::new(Mutex::new(Vec::new()));
    let told = || log.lock().unwrap().clone();
    let input = json!({"groupId": chat.group, "channelId": chat.server.general}).to_string();
    let phone = chat.phone.clone();
    let stalled = chat
        .relay
        .held(move || phone.request("groups.open".into(), input, 29_000));
    // While a request holds the profile.
    soon(|| {
        chat.phone.set_groups_listener(Box::new(Heard(log.clone())));
        chat.phone.set_foreground(true);
        let general = || vec![chat.server.general.clone()];
        chat.phone.watch(chat.group.clone(), general(), HashMap::new()).unwrap();
        chat.phone.watch(chat.group.clone(), general(), HashMap::new()).unwrap();
        chat.phone.network_changed();
    });
    assert_eq!(stalled.join().unwrap(), Err(failure("timeout")));
    until(|| told().contains(&"coverage".to_owned()));

    // A message, a gap, anything: told no more once shutdown returned.
    soon(|| chat.phone.shutdown()).unwrap();
    let before = told();
    let after = Arc::new(Mutex::new(Vec::new()));
    chat.phone
        .set_groups_listener(Box::new(Heard(after.clone())));
    chat.phone.set_foreground(false);
    chat.phone.set_foreground(true);
    chat.phone.network_changed();
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!((told(), after.lock().unwrap().len()), (before, 0));
    let general = vec![chat.server.general.clone()];
    assert_eq!(
        chat.phone.watch(chat.group.clone(), general, HashMap::new()),
        Err(failure("closed"))
    );
}

/// The app's Groups listener: what each event said in `uncapped`.
struct Uncapped(Arc<Mutex<Vec<Value>>>);

impl GroupsEvents for Uncapped {
    fn groups_changed(&self, event_json: String) {
        let event: Value = serde_json::from_str(&event_json).unwrap();
        if let Some(uncapped) = event.get("uncapped") {
            self.0.lock().unwrap().push(json!([event["reason"], uncapped]));
        }
    }
}

/// A phone that opens its profile declares what it takes past the old caps before it watches, so its own Group's
/// watch says every device of the owner (this one) takes it. The declaration is in memory only: a profile opened
/// again declares it again.
#[test]
fn every_open_declares_before_the_watch_so_the_owners_only_device_lifts_both() {
    let runtime = Runtime::new().unwrap();
    let a = Private::start(&runtime, 12, 22, "Atlas");
    let root = Folder::new();
    for _ in 0..2 {
        let phone = open(&root, a.server(), vec![], &[&a]).unwrap();
        let atlas = named(&listed(&phone), "Atlas");
        let said = Arc::new(Mutex::new(Vec::new()));
        phone.set_groups_listener(Box::new(Uncapped(said.clone())));
        phone.set_foreground(true);
        phone.watch(atlas, vec![a.general.clone()], HashMap::new()).unwrap();
        until(|| !said.lock().unwrap().is_empty());
        let first = said.lock().unwrap()[0].clone();
        // Read once the watch is up: its first word is no "they do not".
        assert_eq!(first, json!(["uncapped", {"approvals": true, "botText": true}]));
        phone.shutdown().unwrap();
    }
}

/// This computer's own address on its network, if it is on one: no link leads to a server on loopback.
fn own_address() -> Option<String> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    // Nothing is sent: it only says which address would be used.
    socket.connect("192.0.2.1:9").ok()?;
    let ip = socket.local_addr().ok()?.ip();
    (!ip.is_loopback() && !ip.is_unspecified()).then(|| ip.to_string())
}

/// A second person's phone in the Group of `a`, whose owner lets them in: their profile and the Group's ID there.
fn joined(owner: &Arc<PhoneSpacesProfile>, a: &Private, root: &Folder, name: &str) -> (Arc<PhoneSpacesProfile>, String) {
    let group = named(&listed(owner), "Atlas");
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64;
    // The owner's computer makes the link: a phone is not offered that.
    let issue = json!({"groupId": group, "opId": "invite", "action": "invite.issue", "purpose": "member", "expires": now + 3_600_000}).to_string();
    let link = Runtime::new().unwrap().block_on(async {
        super::ask(&mut *owner.profile.lock().await, super::Operation::Invite, &issue).await
    });
    let link = link.unwrap()["locator"].clone();
    let server = SpacesServer { enrollments: vec![], ..a.server() };
    let phone = open(root, server, vec![], &[]).unwrap();
    let asked = ask(&phone, "groups.join", json!({"operationId": "join", "locator": link, "displayName": name})).unwrap();
    assert_eq!(asked["state"], "pending");
    let request = ask(owner, "groups.pending.list", json!({"groupId": group})).unwrap()["requests"][0]["requestId"].clone();
    let revision = ask(owner, "groups.info", json!({"groupId": group})).unwrap()["revision"].clone();
    let yes = json!({"groupId": group, "opId": "decide", "expectedRevision": revision, "requestId": request, "approve": true});
    ask(owner, "groups.pending.decide", yes).unwrap();
    let status = ask(&phone, "groups.join.status", json!({"operationId": "join"})).unwrap();
    assert_eq!(status["state"], "joined");
    (phone, status["groupId"].as_str().unwrap().to_owned())
}

/// The app's Groups listener: every event of `messages`, as it came.
struct Messages(Arc<Mutex<Vec<Value>>>);

impl GroupsEvents for Messages {
    fn groups_changed(&self, event_json: String) {
        let event: Value = serde_json::from_str(&event_json).unwrap();
        if event["reason"] == "messages" {
            self.0.lock().unwrap().push(event);
        }
    }
}

/// Two people's phones and a real server: what one does with a message reaches the other's phone with the message
/// whole, and what was missed comes once the app is back.
#[test]
fn what_happens_to_a_message_goes_whole_from_one_person_to_another() {
    let Some(host) = own_address() else {
        eprintln!("skipped: this computer is on no network");
        return;
    };
    let runtime = Runtime::new().unwrap();
    let a = Private::start_for(&runtime, 13, 23, "Atlas", &host);
    let (home, away) = (Folder::new(), Folder::new());
    let mina = open(&home, a.server(), vec![], &[&a]).unwrap();
    let atlas = named(&listed(&mina), "Atlas");
    let (jo, there) = joined(&mina, &a, &away, "Jo");
    let first = send(&mina, (&atlas, &a), "one", "Ship it?").unwrap()["messageId"].clone();
    let page = |phone: &PhoneSpacesProfile, group: &str| {
        ask(phone, "groups.open", json!({"groupId": group, "channelId": a.general})).unwrap()
    };
    let place = page(&mina, &atlas)["clock"].as_str().unwrap().to_owned();
    assert!(!place.is_empty());

    let told = Arc::new(Mutex::new(Vec::new()));
    // The message as it was told last, once `is` holds of it.
    let last = |is: &dyn Fn(&Value) -> bool| -> Value {
        let find = || told.lock().unwrap().last().map(|event: &Value| event["messages"].as_array().unwrap().last().unwrap().clone());
        until(|| find().is_some_and(|message| is(&message)));
        find().unwrap()
    };
    mina.set_groups_listener(Box::new(Messages(told.clone())));
    mina.set_foreground(true);
    mina.watch(atlas.clone(), vec![a.general.clone()], HashMap::from([(a.general.clone(), String::new())])).unwrap();
    until(|| mina.watches.lock().unwrap().values().any(|watch| watch.up.is_up()));

    let does = |phone: &PhoneSpacesProfile, group: &str, method: &str, more: Value| {
        let mut input = json!({"groupId": group, "channelId": a.general});
        input.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        ask(phone, method, input).unwrap()
    };
    let members = ask(&mina, "groups.info", json!({"groupId": atlas})).unwrap()["members"].clone();
    let id = |name: &str| members.as_array().unwrap().iter().find(|m| m["name"] == name).unwrap()["memberId"].clone();
    for emoji in ["🎉", "👍"] {
        let done = does(&jo, &there, "groups.react", json!({"messageId": first, "emoji": emoji, "on": true}));
        assert_eq!(done["message"]["messageId"], first);
    }
    let seen = last(&|message| message["reactions"].as_array().is_some_and(|all| all.len() == 2));
    assert_eq!((&seen["text"], &seen["reactions"][1]["memberIds"]), (&json!("Ship it?"), &json!([id("Jo")])));

    // A reply is a message of its own, and the one it answers says so.
    let reply = does(&jo, &there, "groups.send", json!({"clientMessageId": "two", "text": "Yes", "mentions": [], "parentId": first}));
    let seen = last(&|message| message["messageId"] == first && message["replies"]["count"] == json!(1));
    assert_eq!(seen["replies"]["writers"], json!([{"memberId": id("Jo")}]));

    // Away. Jo chooses other words, and then takes the reply back.
    mina.set_foreground(false);
    until(|| mina.watches.lock().unwrap().values().all(|watch| !watch.up.is_up()));
    told.lock().unwrap().clear();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64;
    let edit = json!({"messageId": reply["messageId"], "opId": "e1".repeat(16), "createdAt": now, "text": "No", "mentions": [], "seen": "0"});
    does(&jo, &there, "groups.messages.edit", edit);
    let at = |phone: &PhoneSpacesProfile, group: &str| does(phone, group, "groups.messages.get", json!({"messageIds": [reply["messageId"]]}));
    assert_eq!((&at(&mina, &atlas)["messages"][0]["text"], at(&mina, &atlas)["messages"][0]["edited"].is_null()), (&json!("No"), false));
    does(&jo, &there, "groups.messages.remove", json!({"messageId": reply["messageId"], "opId": "e2".repeat(16), "createdAt": now}));
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(told.lock().unwrap().len(), 0);
    mina.set_foreground(true);
    let gone = |event: &Value| {
        let messages = event["messages"].as_array().unwrap();
        messages.iter().any(|message| message["messageId"] == reply["messageId"] && !message["removed"].is_null() && message["text"] == json!(""))
    };
    until(|| told.lock().unwrap().iter().any(gone));
    jo.shutdown().unwrap();
    mina.shutdown().unwrap();
}

fn base64(bytes: &[u8]) -> String {
    const SET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for three in bytes.chunks(3) {
        let n = three.iter().chain([0; 2].iter()).take(3).fold(0u32, |n, byte| (n << 8) | u32::from(*byte));
        for at in 0..4 {
            out.push(if at > three.len() { '=' } else { SET[(n >> (18 - 6 * at) & 63) as usize] as char });
        }
    }
    out
}

/// Two people's phones and a real server: one puts in the picture of their Mousse ID, and the other sees it. Only they
/// themselves are told whose it is, and it is gone once they take it away.
#[test]
fn a_picture_goes_from_one_person_to_another() {
    let Some(host) = own_address() else {
        eprintln!("skipped: this computer is on no network");
        return;
    };
    let runtime = Runtime::new().unwrap();
    let a = Private::start_for(&runtime, 15, 25, "Atlas", &host);
    let (home, away) = (Folder::new(), Folder::new());
    let mina = open(&home, a.server(), vec![], &[&a]).unwrap();
    let atlas = named(&listed(&mina), "Atlas");
    let (jo, there) = joined(&mina, &a, &away, "Jo");
    let row = |phone: &PhoneSpacesProfile, group: &str| {
        let info = ask(phone, "groups.info", json!({"groupId": group})).unwrap();
        let row = info["members"].as_array().unwrap().iter().find(|m| m["name"] == "Jo").unwrap().clone();
        (row, info["revision"].clone())
    };
    // One pixel, still and square.
    let data = "UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==";
    let set = |id: &str, revision: &Value, picture: Value| {
        ask(&jo, "groups.picture.set", json!({"groupId": there, "opId": id.repeat(16), "expectedRevision": revision, "picture": picture}))
    };
    let (_, before) = row(&jo, &there);
    let mark = "0f".repeat(32);
    let done = set("a1", &before, json!({"data": data, "follows": mark})).unwrap();
    let (own, now) = row(&jo, &there);
    assert_eq!((&own["picture"], &own["follows"], &now), (&done["picture"], &json!(mark), &done["revision"]));
    let (seen, _) = row(&mina, &atlas);
    assert_eq!((&seen["picture"], seen["follows"].is_null()), (&done["picture"], true));
    let read = || ask(&mina, "groups.picture.read", json!({"groupId": atlas, "memberId": seen["memberId"], "picture": seen["picture"]}));
    assert_eq!(read().unwrap()["data"], data);

    // Decided on what the Group was before: another device may have been faster.
    let SpacesError::Failed { code } = set("a2", &before, Value::Null).unwrap_err();
    assert_eq!(code, "stale_revision");
    set("a3", &now, Value::Null).unwrap();
    assert!(row(&mina, &atlas).0["picture"].is_null());
    let SpacesError::Failed { code } = read().unwrap_err();
    assert_eq!(code, "gone");
}

/// Two people's phones and a real server: one sends a file with no words, which goes up in pieces and goes on where it
/// stopped, and the other reads the same bytes.
#[test]
fn a_file_goes_from_one_person_to_another() {
    use sha2::{Digest, Sha256};
    const PIECE: usize = 128 * 1024;
    let Some(host) = own_address() else {
        eprintln!("skipped: this computer is on no network");
        return;
    };
    let runtime = Runtime::new().unwrap();
    let a = Private::start_for(&runtime, 14, 24, "Atlas", &host);
    let (home, away) = (Folder::new(), Folder::new());
    let mina = open(&home, a.server(), vec![], &[&a]).unwrap();
    let atlas = named(&listed(&mina), "Atlas");
    let (jo, there) = joined(&mina, &a, &away, "Jo");
    let features = ask(&jo, "groups.features", json!({"groupId": there})).unwrap();
    for name in ["groups.files.begin", "groups.files.part", "groups.files.read"] {
        assert!(features["methods"].as_array().unwrap().iter().any(|method| method == name));
    }

    let photo: Vec<u8> = (0..300_000u32).map(|n| (n * 31 % 251) as u8).collect();
    let sha256 = hex(&Sha256::digest(&photo));
    let about = json!({"groupId": there, "channelId": a.general, "name": "boats.jpg", "type": "image/jpeg", "size": "300000", "sha256": sha256});
    let part = |upload: &Value, at: usize| {
        let data = base64(&photo[at..photo.len().min(at + PIECE)]);
        ask(&jo, "groups.files.part", json!({"uploadId": upload, "offset": at.to_string(), "data": data})).unwrap()
    };
    let begun = ask(&jo, "groups.files.begin", about.clone()).unwrap();
    assert_eq!((&begun["offset"], &begun["complete"]), (&json!("0"), &json!(false)));
    part(&begun["uploadId"], 0);
    // Begun again, as after a lost connection: what the server has is not sent twice.
    let again = ask(&jo, "groups.files.begin", about).unwrap();
    assert_eq!((&again["uploadId"], &again["offset"]), (&begun["uploadId"], &json!(PIECE.to_string())));
    part(&again["uploadId"], PIECE);
    assert_eq!(part(&again["uploadId"], 2 * PIECE)["complete"], true);
    let message = json!({"groupId": there, "channelId": a.general, "clientMessageId": "f1", "text": "", "mentions": [], "files": [again["uploadId"]]});
    let sent = ask(&jo, "groups.send", message.clone()).unwrap();
    assert_eq!(ask(&jo, "groups.send", message).unwrap()["messageId"], sent["messageId"]);

    let page = ask(&mina, "groups.open", json!({"groupId": atlas, "channelId": a.general})).unwrap();
    let last = page["messages"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(last["fallback"], true);
    assert_eq!(last["files"], json!([{"index": 0, "name": "boats.jpg", "type": "image/jpeg", "size": "300000", "sha256": sha256}]));
    let read = |at: usize| {
        let input = json!({"groupId": atlas, "channelId": a.general, "messageId": last["messageId"], "index": 0, "offset": at.to_string()});
        ask(&mina, "groups.files.read", input).unwrap()
    };
    for at in [0, PIECE, 2 * PIECE] {
        let piece = read(at);
        let end = photo.len().min(at + PIECE);
        assert_eq!(piece["data"], base64(&photo[at..end]));
        assert_eq!((&piece["more"], &piece["sha256"]), (&json!(end < photo.len()), &json!(sha256)));
    }
    jo.shutdown().unwrap();
    mina.shutdown().unwrap();
}

#[test]
fn a_message_says_when_the_server_took_it() {
    let now = || std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64;
    let chat = Chat::start();
    let before = now();
    let taken = chat.send(4).unwrap()["committed"].as_u64().unwrap();
    assert!((before..=now()).contains(&taken));
    let input = json!({"groupId": chat.group, "channelId": chat.server.general});
    let page = ask(&chat.phone, "groups.open", input).unwrap();
    assert_eq!(page["messages"][3]["committed"], taken);
}

/// A connection is kept from one request to the next only in front, and none over a change of network. `ask` is one
/// request.
fn is_kept_only_in_front(relay: &Relay, ask: impl Fn() + Sync, front: impl Fn(bool), network: impl Fn()) {
    let nothing_open = || until(|| relay.open() == 0);
    front(false);
    for _ in 0..2 {
        assert!(relay.made(&ask) > 0);
        nothing_open();
    }
    // The first in front connects, and what follows goes the same way.
    front(true);
    soon(&ask);
    assert_eq!((relay.made(&ask), relay.open()), (0, 1));
    network();
    nothing_open();
    soon(&ask);
    assert_eq!((relay.made(&ask), relay.open()), (0, 1));
    front(false);
    nothing_open();
    // Also when a request runs as the app leaves the front. It gets its answer.
    front(true);
    ask();
    std::thread::scope(|scope| {
        let waited = relay.waits.load(SeqCst);
        relay.pauses.send_replace(true);
        let asked = scope.spawn(&ask);
        until(|| relay.waits.load(SeqCst) > waited);
        front(false);
        relay.pauses.send_replace(false);
        asked.join().unwrap();
    });
    nothing_open();
    front(true);
    soon(&ask);
}

#[test]
fn a_private_group_keeps_its_connection_only_in_front() {
    let chat = Chat::start();
    // Nobody said yet that the app is in front.
    until(|| chat.relay.open() == 0);
    is_kept_only_in_front(
        &chat.relay,
        || assert_eq!(chat.texts(), ["m1", "m2", "m3"]),
        |front| chat.phone.set_foreground(front),
        || chat.phone.network_changed(),
    );
    chat.phone.shutdown().unwrap();
    until(|| chat.relay.open() == 0);
}

/// The owner's way into the Group of a server, kept among the connections of a session.
struct Place {
    endpoint: spaces_client::Endpoint,
    key: spaces_store::SoftwareKey,
    group: [u8; 16],
    kept: Kept,
}

impl SignIn<spaces_store::SoftwareKey> for Place {
    fn sign_in(&self) -> SigningIn<'_, spaces_store::SoftwareKey> {
        Box::pin(async {
            let opened = self.endpoint.open_with_signer(&self.key, self.group).await;
            opened.map(|client| client.keep(&self.kept, &self.endpoint, self))
        })
    }
}

#[test]
fn a_hosted_group_keeps_its_connection_only_in_front() {
    let runtime = Runtime::new().unwrap();
    let server = Private::start_for(&runtime, 11, 21, "Atlas", "[::1]");
    let relay = Relay::start(&runtime, &server.address);
    let phone = super::hosted_tests::Phone::start();
    let hosted = phone.engine.hosted_snapshot(&phone.session).unwrap();
    // The stand-in for Plus has no Group that answers, so a real one is asked by hand.
    let place = Place {
        endpoint: spaces_client::Endpoint::pinned(
            relay.address.parse::<std::net::SocketAddr>().unwrap(),
            server.ca.clone(),
            server.spki.clone().try_into().unwrap(),
            spaces_store::SoftwareKey::from_secret_bytes(&[server.identity; 32]).unwrap().public_key(),
        ),
        key: spaces_store::SoftwareKey::from_secret_bytes(&[server.device; 32]).unwrap(),
        group: server.group.clone().try_into().unwrap(),
        kept: Kept::among(&hosted.connections),
    };
    is_kept_only_in_front(
        &relay,
        || {
            runtime.block_on(async {
                let kept = place.kept.take(&place.endpoint, &place.key, place.group, &place).await;
                let mut client = match kept {
                    Some(client) => client,
                    None => place.sign_in().await.unwrap(),
                };
                client.group_info().await.unwrap();
            });
        },
        |front| {
            // The engine itself does not run here, which is all they say.
            let _ = if front { phone.engine.on_foreground() } else { phone.engine.on_background() };
        },
        || phone.engine.on_network_change(),
    );
}
