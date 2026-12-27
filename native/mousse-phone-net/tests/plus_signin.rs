//! Mousse Plus on the phone engine, against the shared Plus stand-in:
//! sign-in through the browser with the app's return link, the account
//! device list, and unlink.

#[path = "common/relay.rs"]
mod relay_fixture;

use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use mousse_net_core::{
    account::{AccountId, AccountKind, AgreementKey, EndpointId, MemberStatement, SignedMember},
    identity::SoftwareKey,
    pairmail::PairSecret,
};
use mousse_net_io::{rng::os_rng, store::hex, SystemClock};
use mousse_phone_net::{
    EngineComputersChanged, EngineRelayKind, IdentityError, PairingUpdate, PhoneNetEngine,
    PhoneNetEvents, PlatformIdentitySigner, PlusEvent, PlusEvents, SpacesError,
};
use mousse_plus_client::{
    no_log,
    standin::{PlusStandIn, ReturnLinks},
    KeyLoad, Plus, PlusKeyStore, PlusSigner, Settings,
};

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

#[derive(Default, Clone)]
struct Seen {
    plus: Arc<Mutex<Vec<PlusEvent>>>,
    account: Arc<Mutex<u32>>,
}

impl PlusEvents for Seen {
    fn plus_changed(&self, event: PlusEvent) {
        self.plus.lock().unwrap().push(event);
    }
    fn account_changed(&self) {
        *self.account.lock().unwrap() += 1;
    }
}

fn wait_for(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(15);
    while !done() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn sandbox(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "mousse-phone-plus-{tag}-{}",
        hex(&mousse_net_io::rng::random_bytes::<6>())
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn engine(dir: &std::path::Path) -> (Arc<PhoneNetEngine>, SoftwareKey) {
    let key = SoftwareKey::generate(&mut os_rng());
    let engine = PhoneNetEngine::new(
        Box::new(Signer(key.clone())),
        dir.to_str().unwrap().into(),
        "phone".into(),
        "http://localhost".into(),
        Box::new(NoEvents),
    )
    .unwrap();
    (engine, key)
}

/// A Plus key kept in memory, for the simulated computer.
struct MemKeys(Mutex<Option<SoftwareKey>>);

impl PlusKeyStore for MemKeys {
    fn load(&self) -> KeyLoad {
        match &*self.0.lock().unwrap() {
            Some(k) => KeyLoad::Key(Arc::new(k.clone())),
            None => KeyLoad::None,
        }
    }
    fn has_set_aside(&self) -> bool {
        false
    }
    fn create(&self, _fresh: bool) -> Result<Arc<dyn PlusSigner>, String> {
        let k = SoftwareKey::generate(&mut os_rng());
        *self.0.lock().unwrap() = Some(k.clone());
        Ok(Arc::new(k))
    }
    fn set_aside(&self, _now: u64) -> Result<(), String> {
        Ok(())
    }
}

/// A computer on the stand-in's account with its member statement posted.
/// Returns its identity key (hex).
fn link_computer(standin: &PlusStandIn) -> String {
    let (identity, _, _) = link_computer_keys(standin);
    hex(identity.public_key().as_bytes())
}

/// [`link_computer`], keeping the computer's identity and agreement keys and
/// its member statement, so a test can write its directory slot as it would.
fn link_computer_keys(standin: &PlusStandIn) -> (SoftwareKey, AgreementKey, MemberStatement) {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let identity = SoftwareKey::generate(&mut os_rng());
    let agreement = AgreementKey::generate(&mut os_rng());
    let dir = sandbox("computer");
    let statement = rt.block_on(async {
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let plus = Plus::open(
            Some(&standin.url()),
            &dir,
            Arc::new(SystemClock::new()),
            Box::new(MemKeys(Mutex::new(None))),
            Settings::default(),
            no_log(),
            tx,
            mousse_plus_client::system_resolver(),
        )
        .unwrap()
        .unwrap();
        plus.set_link_kind(AccountKind::Computer.code());
        let link = plus.link_start().await.unwrap();
        let approval = link.browser_url.clone().unwrap_or(link.user_code.clone());
        let endpoint = standin.approve(&approval).unwrap();
        if link.browser_url.is_some() {
            // Browser returns are off in these tests: the code is pasted.
            let code = standin.handoff_code(&link.user_code).unwrap();
            plus.link_code(&code).unwrap();
        }
        let deadline = Instant::now() + Duration::from_secs(15);
        while !plus.is_linked() {
            assert!(Instant::now() < deadline, "computer link");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let (account, _) = plus.account_ids().await.unwrap();
        let statement = MemberStatement {
            account: AccountId(account),
            endpoint: EndpointId(endpoint),
            plus_key: plus.key().unwrap().public_key(),
            identity: identity.public_key(),
            agreement: agreement.public_key(),
            kind: AccountKind::Computer,
            issued_at: mousse_net_core::time::UnixTime(
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_secs(),
            ),
        };
        let signed = SignedMember::sign(statement.clone(), &identity).unwrap();
        plus.account_member([1; 16], signed.envelope())
            .await
            .unwrap();
        statement
    });
    let _ = std::fs::remove_dir_all(&dir);
    (identity, agreement, statement)
}

/// The whole phone flow: open Plus, sign in through the browser with the
/// app link, hand the code in, see the account's computer, unlink.
#[test]
fn a_phone_signs_in_through_the_browser_and_finds_the_account_computer() {
    let standin = PlusStandIn::start();
    // The browser can't follow an app link here: the code is read as the
    // app link would carry it.
    standin.set_browser_returns(false);
    let computer = link_computer(&standin);
    let dir = sandbox("signin");
    let (engine, _) = engine(&dir);
    let seen = Seen::default();
    engine.set_plus_listener(Box::new(seen.clone()));

    assert_eq!(engine.plus_status().url, None, "not opened yet");
    assert_eq!(engine.account_status().state, "off");
    let err = engine.plus_link_start(None).unwrap_err();
    assert!(
        matches!(&err, mousse_phone_net::EngineError::Plus { code, .. } if code == "plus_off"),
        "{err:?}"
    );

    let status = engine.plus_open(standin.url()).unwrap();
    assert_eq!(status.url.as_deref(), Some(standin.url().as_str()));
    assert!(!status.linked());
    wait_for("signed out", || {
        engine.account_status().state == "signed_out"
    });

    let link = engine.plus_link_start(None).unwrap();
    assert_eq!(
        standin.return_target(&link.user_code).as_deref(),
        Some("com.ryspa.mousse:/plus/return")
    );
    let url = link.browser_url.clone().expect("a return link");
    assert!(url.contains("/link/r/") && url.contains("#v="), "{url}");
    let pending = engine.plus_status().link.expect("pending sign-in");
    assert_eq!(pending.browser_url.as_deref(), Some(url.as_str()));

    // A code that is not one is refused before it goes anywhere.
    let bad = engine.plus_link_code("nope".into(), None).unwrap_err();
    assert!(
        matches!(&bad, mousse_phone_net::EngineError::Plus { code, .. } if code == "bad_code"),
        "{bad:?}"
    );

    standin.set_account_email("ana@example.com");
    assert!(standin.approve(&url).is_some());
    let code = standin.handoff_code(&link.user_code).unwrap();
    engine.plus_link_code(code, None).unwrap();
    wait_for("approved event", || {
        seen.plus
            .lock()
            .unwrap()
            .iter()
            .any(|e| e.kind == "link" && e.state.as_deref() == Some("approved"))
    });
    let approved = seen
        .plus
        .lock()
        .unwrap()
        .iter()
        .find(|e| e.state.as_deref() == Some("approved"))
        .cloned()
        .unwrap();
    assert_eq!(approved.linked_account.as_deref(), Some("ana@example.com"));
    let status = engine.plus_status();
    assert!(status.linked());
    assert_eq!(status.linked_account.as_deref(), Some("ana@example.com"));
    assert_eq!(status.link, None);

    let groups: serde_json::Value =
        serde_json::from_str(&engine.hosted_session().unwrap()).unwrap();
    let session = groups["sessionId"].as_str().unwrap().to_string();
    // Whose Groups these are, without a name in it.
    let owner = groups["owner"].as_str().unwrap().to_string();
    assert_eq!(owner.len(), 32);
    {
        let rt = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        let _inside = rt.enter();
        assert!(engine
            .hosted_request(session.clone(), "groups.list".into(), "{}".into())
            .is_err());
    }
    let list = engine
        .hosted_request(session.clone(), "groups.list".into(), "{}".into())
        .unwrap();
    assert_eq!(list, r#"{"groups":[]}"#);
    assert!(engine
        .hosted_request(session.clone(), "groups.pass.supply".into(), "{}".into())
        .is_err());
    // The app sends Group requests at once (creation checks `groups.info` and
    // `groups.channels.info` together): each waits its turn, none is `busy`.
    let together = std::sync::Barrier::new(4);
    std::thread::scope(|scope| {
        let calls: Vec<_> = (0..4)
            .map(|_| {
                scope.spawn(|| {
                    together.wait();
                    engine.hosted_request(session.clone(), "groups.list".into(), "{}".into())
                })
            })
            .collect();
        for call in calls {
            assert_eq!(call.join().unwrap().as_deref(), Ok(r#"{"groups":[]}"#));
        }
    });

    // The account: the phone posts its statement and lists the computer.
    wait_for("account active", || {
        engine.account_status().state == "active"
    });
    let devices = engine.account_devices();
    assert_eq!(devices.len(), 1, "{devices:?}");
    assert_eq!(devices[0].identity, computer);
    assert_eq!(devices[0].kind, "computer");
    assert!(*seen.account.lock().unwrap() > 0, "told the app");
    let account_hex = engine.account_status().account.unwrap();
    let account: [u8; 16] = mousse_net_io::store::unhex(&account_hex)
        .unwrap()
        .try_into()
        .unwrap();
    let members = standin.account_members(account);
    assert!(
        members.iter().any(|(_, kind)| *kind == 0),
        "the phone's statement is on the account as a client app"
    );

    // Refresh changes nothing when nothing changed.
    engine.account_refresh().unwrap();

    // Connect to the account's computer with no pairing: it is listed at
    // once, by the name the app gave, and dialled; the stand-in computer
    // keeps no relay slot, so it never comes online.
    let short = engine.account_short_id();
    assert_eq!(short.len(), 6, "{short}");
    assert!(short.chars().all(|c| c.is_ascii_hexdigit()), "{short}");
    assert!(matches!(
        engine.account_connect("not hex".into(), "Desk".into()),
        Err(mousse_phone_net::EngineError::NotFound)
    ));
    engine.start().unwrap();
    engine.on_foreground().unwrap();
    engine
        .account_connect(computer.clone(), "Desk".into())
        .unwrap();
    let listed = |engine: &PhoneNetEngine| {
        engine
            .list_computers()
            .unwrap()
            .computers
            .into_iter()
            .find(|c| c.identity == computer)
    };
    let shown = listed(&engine).expect("the account computer is listed");
    assert_eq!(shown.name, "Desk");
    assert_ne!(shown.kind, "connected");
    wait_for("the dial to fail as offline", || {
        listed(&engine).is_some_and(|c| c.kind == "offline")
    });
    // The same computer in uppercase hex is the same computer, and a new
    // connect gives it the new name.
    engine
        .account_connect(computer.to_uppercase(), "Office".into())
        .unwrap();
    let named: Vec<_> = engine
        .list_computers()
        .unwrap()
        .computers
        .into_iter()
        .filter(|c| c.identity.eq_ignore_ascii_case(&computer))
        .collect();
    assert_eq!(named.len(), 1, "{named:?}");
    assert_eq!(named[0].name, "Office");
    // Cancel: no longer listed.
    engine.account_disconnect(computer.to_uppercase()).unwrap();
    assert!(listed(&engine).is_none());
    // Signing out stops reaching the account's computers.
    engine
        .account_connect(computer.clone(), "Desk".into())
        .unwrap();
    assert!(listed(&engine).is_some());

    // Unlink: Plus forgets the phone, and the account view empties. Group
    // requests sent meanwhile finish or end `closed`, never `busy`, and none
    // holds the unlink up.
    let together = std::sync::Barrier::new(4);
    std::thread::scope(|scope| {
        let calls: Vec<_> = (0..3)
            .map(|_| {
                scope.spawn(|| {
                    together.wait();
                    engine.hosted_request(session.clone(), "groups.list".into(), "{}".into())
                })
            })
            .collect();
        together.wait();
        engine.plus_unlink(None).unwrap();
        for call in calls {
            let result = call.join().unwrap();
            assert!(
                result.as_deref() == Ok(r#"{"groups":[]}"#)
                    || result
                        == Err(SpacesError::Failed {
                            code: "closed".into()
                        }),
                "{result:?}"
            );
        }
    });
    assert!(engine
        .hosted_request(session, "groups.list".into(), "{}".into())
        .is_err());
    assert!(!engine.plus_status().linked());
    assert_eq!(engine.account_status().state, "signed_out");
    assert!(engine.account_devices().is_empty());
    assert!(
        listed(&engine).is_none(),
        "account computers go with the account"
    );
    assert!(matches!(
        engine.account_connect(computer.clone(), "Desk".into()),
        Err(mousse_phone_net::EngineError::Plus { .. })
    ));
    wait_for("unlinked event", || {
        seen.plus
            .lock()
            .unwrap()
            .iter()
            .any(|e| e.kind == "link" && e.state.as_deref() == Some("unlinked"))
    });

    // The next sign-in is a new endpoint. The owner says whether it is the
    // same person.
    for (email, same) in [("ana@example.com", true), ("bo@example.com", false)] {
        standin.set_account_email(email);
        let link = engine.plus_link_start(None).unwrap();
        standin.approve(&link.browser_url.unwrap()).unwrap();
        let code = standin.handoff_code(&link.user_code).unwrap();
        engine.plus_link_code(code, None).unwrap();
        wait_for("signed in again", || engine.plus_status().linked());
        let next: serde_json::Value =
            serde_json::from_str(&engine.hosted_session().unwrap()).unwrap();
        assert_ne!(next["profileId"], groups["profileId"], "{email}");
        assert_eq!(next["owner"] == groups["owner"], same, "{email}");
        engine.plus_unlink(None).unwrap();
    }
    drop(engine);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A computer on an older desktop signs its manifest with a `wss://` front
/// next to its relay's own address (mousse-net before 1c1c7b2). The phone
/// skips the front and still dials the relay through the other address,
/// instead of refusing the whole manifest and never trying the relay.
#[test]
fn an_account_computer_whose_manifest_lists_a_front_is_still_dialled() {
    use mousse_net_core::{
        cbor::{self, Value},
        manifest::{Envelope, MANIFEST_DOMAIN},
    };
    use std::sync::atomic::{AtomicUsize, Ordering};

    let standin = PlusStandIn::start();
    standin.set_browser_returns(false);
    let (identity, agreement, desk) = link_computer_keys(&standin);
    let computer = hex(identity.public_key().as_bytes());
    // The relay address in the manifest: a listener that counts the dials.
    let relay = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let relay_addr = relay.local_addr().unwrap();
    let dials = Arc::new(AtomicUsize::new(0));
    {
        let dials = dials.clone();
        std::thread::spawn(move || {
            for stream in relay.incoming() {
                dials.fetch_add(1, Ordering::SeqCst);
                drop(stream);
            }
        });
    }

    let dir = sandbox("front");
    let (engine, _) = engine(&dir);
    engine.plus_open(standin.url()).unwrap();
    sign_in(&engine, &standin);
    wait_for("account active", || {
        engine.account_status().state == "active"
    });

    // The computer writes its slot for this phone: its manifest, signed by
    // it, as a helper that still listed fronts wrote it.
    let secret = phone_secret(&standin, &engine, &agreement, &desk);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let relay_key = SoftwareKey::generate(&mut os_rng());
    let record = cbor::encode(&Value::Map(vec![
        (1, Value::Text(MANIFEST_DOMAIN.into())),
        (2, Value::Bytes(identity.public_key().as_bytes().to_vec())),
        (3, Value::Uint(1)),
        (4, Value::Uint(now)),
        (5, Value::Uint(now + 3600)),
        (
            6,
            Value::Array(vec![Value::Map(vec![
                (1, Value::Bytes(relay_key.public_key().as_bytes().to_vec())),
                (
                    2,
                    Value::Array(vec![
                        Value::Text(relay_addr.to_string()),
                        Value::Text("wss://front.example:443/relay-a".into()),
                    ]),
                ),
                (3, Value::Bytes(vec![7; 32])),
                (4, Value::Text("us".into())),
            ])]),
        ),
    ]));
    let envelope = Envelope {
        signature: identity.sign_raw(&record),
        record,
    };
    put_slot(&standin, &secret, &envelope.encode());

    engine.start().unwrap();
    engine.on_foreground().unwrap();
    engine.account_connect(computer, "Desk".into()).unwrap();
    wait_for("the phone to dial the relay in the manifest", || {
        dials.load(Ordering::SeqCst) > 0
    });
    drop(engine);
    let _ = std::fs::remove_dir_all(&dir);
}

/// The secret the computer `desk` shares with the signed-in phone.
fn phone_secret(
    standin: &PlusStandIn,
    engine: &PhoneNetEngine,
    agreement: &AgreementKey,
    desk: &MemberStatement,
) -> PairSecret {
    let phone = standin
        .account_statements(account_of(engine))
        .into_iter()
        .filter_map(|env| SignedMember::decode(&env).ok())
        .map(|m| m.statement().clone())
        .find(|m| m.identity != desk.identity)
        .expect("the phone's statement");
    mousse_net_core::account::pair_secret(agreement, &phone, desk).unwrap()
}

/// Write the computer's directory slot for the phone: its signed manifest.
fn put_slot(standin: &PlusStandIn, secret: &PairSecret, manifest: &[u8]) {
    use mousse_net_core::pairmail;

    let sealed = pairmail::seal(
        &secret.slot_key(),
        mousse_net_io::rng::random_bytes::<24>(),
        &pairmail::slot_plaintext(manifest, &[0; pairmail::INBOX_ID_LEN]),
    );
    standin.overwrite_slot(secret.slot_id(), 1, sealed);
}

/// The relay kind the app is given once a signed-in phone is connected to an
/// account computer through a relay the computer's manifest lists in `region`.
/// Plus refuses its relay list to the phone, as it does to every client app.
fn relay_kind_through(region: &str) -> Option<EngineRelayKind> {
    use mousse_net_core::{
        account::caller_key,
        manifest::{Envelope, Manifest, ManifestRoute},
        relay::proof::RelayClientKey,
        relay_endpoint::RelayEndpoint,
    };
    use mousse_net_io::{Caller, Limits, ManualClock};

    let standin = PlusStandIn::start();
    standin.set_browser_returns(false);
    standin.refuse_path("/v1/relays", Some("forbidden"));
    let (identity, agreement, desk) = link_computer_keys(&standin);
    let computer = hex(identity.public_key().as_bytes());
    let dir = sandbox("relay-kind");
    let (engine, phone_key) = engine(&dir);
    engine.plus_open(standin.url()).unwrap();
    sign_in(&engine, &standin);
    wait_for("account active", || {
        engine.account_status().state == "active"
    });
    let secret = phone_secret(&standin, &engine, &agreement, &desk);

    // The computer lets this phone in and is registered on a real relay.
    let rt = tokio::runtime::Runtime::new().unwrap();
    let (relay, relay_key, registered) = rt.block_on(async {
        let caller = Caller::new(
            Arc::new(phone_key),
            Arc::new(ManualClock::new()),
            Limits::DEFAULT,
        );
        let host = relay_fixture::paired_host(Arc::new(identity.clone()), &caller).await;
        let relay = relay_fixture::TestRelay::start().await;
        let key = relay.identity_key();
        let registered = relay
            .register(&host, &RelayClientKey::new(caller_key(&secret)))
            .await;
        (relay, key, registered)
    });

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let record = Manifest {
        host: identity.public_key(),
        sequence: 1,
        issued_at: now,
        expires_at: now + 3600,
        routes: vec![ManifestRoute {
            relay_key,
            endpoints: vec![RelayEndpoint::parse(&relay.running().local_addr.to_string()).unwrap()],
            handle: registered.handle,
            region: region.into(),
        }],
    }
    .encode()
    .unwrap();
    let envelope = Envelope {
        signature: identity.sign_raw(&record),
        record,
    };
    put_slot(&standin, &secret, &envelope.encode());

    engine.start().unwrap();
    engine.on_foreground().unwrap();
    engine
        .account_connect(computer.clone(), "Desk".into())
        .unwrap();
    let mut info = None;
    wait_for("a session through the relay", || {
        info = engine
            .connection_info(computer.clone())
            .ok()
            .filter(|info| info.kind == "connected");
        info.is_some()
    });
    let info = info.unwrap();
    assert_eq!(info.path.as_deref(), Some("relay"));
    assert_eq!(standin.request_count("/v1/relays"), 0);
    drop(engine);
    drop((registered, relay));
    let _ = std::fs::remove_dir_all(&dir);
    info.relay_kind
}

/// Plus answers `forbidden` when a phone asks for its relays, so the phone
/// tells a Mousse relay by the manifest its computer signed: Mousse relays
/// are listed with their region, the owner's own relays with none.
#[test]
fn a_phone_plus_refuses_its_relays_to_still_names_a_mousse_relay() {
    assert_eq!(relay_kind_through("us"), Some(EngineRelayKind::Mousse));
    assert_eq!(relay_kind_through(""), None);
}

/// A killed app that the browser brings back still finds its sign-in: the
/// Plus URL is remembered, so a fresh engine takes the code.
#[test]
fn a_fresh_engine_reopens_the_saved_plus_for_the_returned_code() {
    let standin = PlusStandIn::start();
    standin.set_browser_returns(false);
    let dir = sandbox("cold");
    let (first, key) = engine(&dir);
    first.plus_open(standin.url()).unwrap();
    let link = first.plus_link_start(None).unwrap();
    drop(first);
    let url = link.browser_url.unwrap();
    assert!(standin.approve(&url).is_some());
    let code = standin.handoff_code(&link.user_code).unwrap();

    let second = PhoneNetEngine::new(
        Box::new(Signer(key)),
        dir.to_str().unwrap().into(),
        "phone".into(),
        "http://localhost".into(),
        Box::new(NoEvents),
    )
    .unwrap();
    // The first call, as Android makes it on a cold return: the returned
    // code reopens the saved Plus itself.
    second.plus_link_returned(code).unwrap();
    wait_for("linked", || second.plus_status().linked());
    assert_eq!(
        second.plus_status().url.as_deref(),
        Some(standin.url().as_str())
    );
    drop(second);
    let _ = std::fs::remove_dir_all(&dir);
}

/// An older Plus that takes no return link: the start falls back to the
/// typed code, with no browser URL, and cancel forgets it.
#[test]
fn an_older_plus_gives_a_typed_code_and_cancel_forgets_it() {
    let standin = PlusStandIn::start();
    standin.set_return_links(ReturnLinks::Refused);
    let dir = sandbox("typed");
    let (engine, _) = engine(&dir);
    engine.plus_open(standin.url()).unwrap();
    let link = engine.plus_link_start(None).unwrap();
    assert_eq!(link.browser_url, None);
    assert!(!link.user_code.is_empty());
    assert!(engine.plus_status().link.is_some());
    let none = engine.plus_link_code("BCDF-GHJK".into(), None).unwrap_err();
    assert!(
        matches!(&none, mousse_phone_net::EngineError::Plus { code, .. } if code == "no_link"),
        "{none:?}"
    );
    engine.plus_link_cancel(None).unwrap();
    assert_eq!(engine.plus_status().link, None);
    drop(engine);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Only an https origin opens (http only to loopback, in debug builds).
#[test]
fn only_a_plus_origin_opens() {
    let dir = sandbox("url");
    let (engine, _) = engine(&dir);
    for bad in [
        "api.mousse.work",
        "http://api.mousse.work",
        "https://api.mousse.work/v1",
    ] {
        let err = engine.plus_open(bad.into()).unwrap_err();
        assert!(
            matches!(&err, mousse_phone_net::EngineError::Plus { code, .. } if code == "bad_url"),
            "{bad}: {err:?}"
        );
    }
    let status = engine.plus_open("https://api.mousse.work/".into()).unwrap();
    assert_eq!(status.url.as_deref(), Some("https://api.mousse.work"));
    drop(engine);
    let _ = std::fs::remove_dir_all(&dir);
}

fn engine_with(dir: &std::path::Path, key: SoftwareKey) -> Arc<PhoneNetEngine> {
    PhoneNetEngine::new(
        Box::new(Signer(key)),
        dir.to_str().unwrap().into(),
        "phone".into(),
        "http://localhost".into(),
        Box::new(NoEvents),
    )
    .unwrap()
}

/// Sign in through the browser, pasting the code, and wait for the link.
fn sign_in(engine: &PhoneNetEngine, standin: &PlusStandIn) {
    let link = engine.plus_link_start(None).unwrap();
    assert!(standin
        .approve(link.browser_url.as_deref().unwrap())
        .is_some());
    let code = standin.handoff_code(&link.user_code).unwrap();
    engine.plus_link_code(code, None).unwrap();
    wait_for("linked", || engine.plus_status().linked());
}

fn account_of(engine: &PhoneNetEngine) -> [u8; 16] {
    let account = engine.account_status().account.unwrap();
    mousse_net_io::store::unhex(&account)
        .unwrap()
        .try_into()
        .unwrap()
}

/// The folders of the Plus URLs opened in `dir`.
fn url_folders(dir: &std::path::Path) -> Vec<std::path::PathBuf> {
    let mut folders: Vec<_> = std::fs::read_dir(dir.join("plus"))
        .unwrap()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    folders.sort();
    folders
}

fn plus_error(err: &mousse_phone_net::EngineError) -> &str {
    match err {
        mousse_phone_net::EngineError::Plus { code, .. } => code,
        other => panic!("not a Plus failure: {other:?}"),
    }
}

/// Any app can fire the return link. Codes it brings are capped per
/// sign-in, so five wrong ones can't deny it (Plus denies at five), and an
/// old code replayed after the sign-in does nothing.
#[test]
fn injected_and_replayed_return_codes_cannot_spoil_a_sign_in() {
    let standin = PlusStandIn::start();
    standin.set_browser_returns(false);
    let dir = sandbox("injected");
    let (engine, _) = engine(&dir);
    let seen = Seen::default();
    engine.set_plus_listener(Box::new(seen.clone()));
    engine.plus_open(standin.url()).unwrap();
    let link = engine.plus_link_start(None).unwrap();
    // A returned code travels exactly as Plus writes it.
    let bad = engine.plus_link_returned("bcdf-ghjk".into()).unwrap_err();
    assert_eq!(plus_error(&bad), "bad_code");

    assert!(standin
        .approve(link.browser_url.as_deref().unwrap())
        .is_some());
    let right = standin.handoff_code(&link.user_code).unwrap();
    let wrong: Vec<&str> = [
        "BCDFGHJK", "CDFGHJKL", "DFGHJKLM", "FGHJKLMN", "GHJKLMNP", "HJKLMNPQ",
    ]
    .into_iter()
    .filter(|c| *c != right)
    .take(5)
    .collect();
    // Two count; the next ones are dropped, and say so.
    for code in &wrong[..2] {
        engine.plus_link_returned((*code).into()).unwrap();
    }
    for code in &wrong[2..] {
        let dropped = engine.plus_link_returned((*code).into()).unwrap_err();
        assert_eq!(plus_error(&dropped), "code_dropped");
    }
    let rejected = || {
        seen.plus
            .lock()
            .unwrap()
            .iter()
            .filter(|e| e.state.as_deref() == Some("code_rejected"))
            .count()
    };
    wait_for("the two codes taken refused", || rejected() == 2);
    std::thread::sleep(Duration::from_millis(300));
    // Not denied (2): pending, with the two wrong codes counted.
    assert_eq!(standin.link_state(&link.user_code), Some((0, 2)));
    assert!(engine.plus_status().link.is_some(), "still waiting");
    // A code Plus refused comes back again: refused at once.
    let again = engine.plus_link_returned(wrong[0].into()).unwrap_err();
    assert_eq!(plus_error(&again), "code_rejected");

    // Over the cap even the right code counts only when pasted.
    let over = engine.plus_link_returned(right.clone()).unwrap_err();
    assert_eq!(plus_error(&over), "code_dropped");
    engine.plus_link_code(right.clone(), None).unwrap();
    wait_for("linked", || engine.plus_status().linked());

    // Replayed after the sign-in: nothing is pending, nothing changes.
    let replayed = engine.plus_link_returned(right).unwrap_err();
    assert_eq!(plus_error(&replayed), "no_link");
    assert!(engine.plus_status().linked());
    drop(engine);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Each Plus URL has its own folder: its own Plus key and account state.
/// Opening another URL leaves the first one's pin and checkpoint alone, and
/// going back finds it linked. Key files are owner-only, and the account
/// file holds no key.
#[test]
fn each_plus_url_keeps_its_own_key_and_account_state() {
    let a = PlusStandIn::start();
    a.set_browser_returns(false);
    let b = PlusStandIn::start();
    b.set_browser_returns(false);
    let computer = link_computer(&a);
    let dir = sandbox("urls");
    let (engine, _) = engine(&dir);
    engine.plus_open(a.url()).unwrap();
    sign_in(&engine, &a);
    wait_for("account active", || {
        engine.account_status().state == "active"
    });
    let folders = url_folders(&dir);
    assert_eq!(folders.len(), 1);
    let a_dir = folders[0].clone();
    let a_account = std::fs::read(a_dir.join("account.json")).unwrap();
    let state: serde_json::Value = serde_json::from_slice(&a_account).unwrap();
    assert!(state["pin"].is_string() && state["checkpoint"].is_object());
    assert!(state.get("agreement").is_none(), "{state}");

    #[cfg(unix)]
    for file in ["plus-key.json", "account-key.json", "account.json"] {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(a_dir.join(file))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600, "{file}");
    }

    let status = engine.plus_open(b.url()).unwrap();
    assert!(!status.linked());
    engine.plus_link_start(None).unwrap();
    let folders = url_folders(&dir);
    assert_eq!(folders.len(), 2);
    let b_dir = folders.iter().find(|f| **f != a_dir).unwrap();
    assert_ne!(
        std::fs::read(a_dir.join("plus-key.json")).unwrap(),
        std::fs::read(b_dir.join("plus-key.json")).unwrap(),
        "another Plus key per URL"
    );
    assert_eq!(
        std::fs::read(a_dir.join("account.json")).unwrap(),
        a_account,
        "the first URL's account state is untouched"
    );

    let status = engine.plus_open(a.url()).unwrap();
    assert!(status.linked(), "the first URL is still linked");
    wait_for("account active again", || {
        engine.account_status().state == "active"
    });
    assert_eq!(engine.account_devices()[0].identity, computer);
    drop(engine);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Plus starts a new account key chain (a lost key): the phone stops
/// showing the account until it signs in again.
#[test]
fn a_new_account_key_chain_shows_key_changed() {
    let standin = PlusStandIn::start();
    standin.set_browser_returns(false);
    link_computer(&standin);
    let dir = sandbox("keychanged");
    let (engine, _) = engine(&dir);
    engine.plus_open(standin.url()).unwrap();
    sign_in(&engine, &standin);
    wait_for("account active", || {
        engine.account_status().state == "active"
    });
    standin.new_account_chain();
    standin.expire_account_cache();
    engine.account_refresh().unwrap();
    wait_for("key changed", || {
        engine.account_status().state == "key_changed"
    });
    assert!(engine.account_devices().is_empty());
    drop(engine);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A list older than the newest one the phone accepted never counts: the
/// phone reports the error and keeps the last list.
#[test]
fn an_older_list_is_refused_and_the_last_one_stays() {
    let standin = PlusStandIn::start();
    standin.set_browser_returns(false);
    let computer = link_computer(&standin);
    let dir = sandbox("older");
    let (engine, key) = engine(&dir);
    engine.plus_open(standin.url()).unwrap();
    sign_in(&engine, &standin);
    wait_for("account active", || {
        engine.account_status().state == "active"
    });
    drop(engine);

    // The phone has seen a newer list than Plus serves now.
    let file = url_folders(&dir)[0].join("account.json");
    let mut state: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    let sequence = state["checkpoint"]["sequence"].as_u64().unwrap();
    state["checkpoint"]["sequence"] = (sequence + 1000).into();
    std::fs::write(&file, serde_json::to_vec(&state).unwrap()).unwrap();

    let engine = engine_with(&dir, key);
    wait_for("the older list refused", || {
        engine.account_status().state == "error"
    });
    let status = engine.account_status();
    assert!(
        status.why.as_deref().unwrap_or("").contains("older"),
        "{status:?}"
    );
    let devices = engine.account_devices();
    assert_eq!(devices.len(), 1);
    assert_eq!(devices[0].identity, computer);
    drop(engine);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Plus lost the phone's statement (a restore): the list no longer names
/// the phone, so it posts its statement again and the next list counts.
#[test]
fn a_phone_plus_no_longer_lists_posts_its_statement_again() {
    let standin = PlusStandIn::start();
    standin.set_browser_returns(false);
    link_computer(&standin);
    let dir = sandbox("notmember");
    let (engine, _) = engine(&dir);
    engine.plus_open(standin.url()).unwrap();
    sign_in(&engine, &standin);
    wait_for("account active", || {
        engine.account_status().state == "active"
    });
    let account = account_of(&engine);
    let epoch = engine.account_status().epoch.unwrap();
    let statements = standin.account_statements(account).len();

    standin.restore_account_lists();
    standin.expire_account_cache();
    assert!(
        standin.account_members(account).is_empty(),
        "statements lost"
    );
    engine.account_refresh().unwrap();
    wait_for("statement posted again", || {
        standin
            .account_members(account)
            .iter()
            .any(|(_, kind)| *kind == 0)
    });
    wait_for("active on the new epoch", || {
        let status = engine.account_status();
        status.state == "active" && status.epoch > Some(epoch)
    });
    assert_eq!(
        standin.account_statements(account).len(),
        1,
        "only the phone posted again"
    );
    assert!(statements >= 2);
    drop(engine);
    let _ = std::fs::remove_dir_all(&dir);
}

/// An account file that can't be read is kept as it is (its pin and
/// checkpoint are not replaced by a first use) and shows an error.
#[test]
fn an_unreadable_account_file_is_kept_and_shows_an_error() {
    let standin = PlusStandIn::start();
    standin.set_browser_returns(false);
    link_computer(&standin);
    let dir = sandbox("broken");
    let (engine, key) = engine(&dir);
    engine.plus_open(standin.url()).unwrap();
    sign_in(&engine, &standin);
    wait_for("account active", || {
        engine.account_status().state == "active"
    });
    drop(engine);
    let file = url_folders(&dir)[0].join("account.json");
    let saved: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    let mut bad_checkpoint = saved.clone();
    bad_checkpoint["checkpoint"]["digest"] = "00".into();
    let truncated = b"{\"version\":1,\"pin\":".to_vec();
    for broken in [truncated, serde_json::to_vec(&bad_checkpoint).unwrap()] {
        std::fs::write(&file, &broken).unwrap();
        let engine = engine_with(&dir, key.clone());
        let status = engine.account_status();
        assert_eq!(status.state, "error", "{status:?}");
        assert!(status.why.unwrap().contains("account.json"));
        engine.account_refresh().unwrap();
        std::thread::sleep(Duration::from_millis(500));
        assert_eq!(engine.account_status().state, "error");
        assert!(engine.account_devices().is_empty());
        assert_eq!(std::fs::read(&file).unwrap(), broken, "the file is kept");
        drop(engine);
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// Opening another Plus URL tells the app to read the account again;
/// opening the one already open does not.
#[test]
fn opening_another_plus_url_announces_the_account_change() {
    let a = PlusStandIn::start();
    let b = PlusStandIn::start();
    let dir = sandbox("announce");
    let (engine, _) = engine(&dir);
    let seen = Seen::default();
    engine.set_plus_listener(Box::new(seen.clone()));
    let count = || *seen.account.lock().unwrap();
    engine.plus_open(a.url()).unwrap();
    let first = count();
    assert!(first >= 1);
    engine.plus_open(a.url()).unwrap();
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(count(), first, "the same URL changes nothing");
    engine.plus_open(b.url()).unwrap();
    assert!(count() > first);
    assert_eq!(engine.plus_status().url.as_deref(), Some(b.url().as_str()));
    drop(engine);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Opening another Plus URL closes the first one's client: its sign-in no
/// longer polls. A code the browser brings back for that sign-in finds its
/// URL (the link names none), opens it again and finishes the sign-in.
#[test]
fn a_returned_code_finds_the_plus_url_whose_sign_in_waits() {
    let a = PlusStandIn::start();
    a.set_browser_returns(false);
    let b = PlusStandIn::start();
    b.set_browser_returns(false);
    let dir = sandbox("route");
    let (engine, _) = engine(&dir);
    let seen = Seen::default();
    engine.set_plus_listener(Box::new(seen.clone()));
    engine.plus_open(a.url()).unwrap();
    let link = engine.plus_link_start(None).unwrap();
    engine.plus_open(b.url()).unwrap();
    assert_eq!(engine.plus_status().url.as_deref(), Some(b.url().as_str()));

    // Approved at A while B is open: A's closed client doesn't take it.
    assert!(a.approve(link.browser_url.as_deref().unwrap()).is_some());
    let code = a.handoff_code(&link.user_code).unwrap();
    std::thread::sleep(Duration::from_millis(1500));
    let approved = || {
        seen.plus
            .lock()
            .unwrap()
            .iter()
            .filter(|e| e.state.as_deref() == Some("approved"))
            .count()
    };
    assert_eq!(approved(), 0, "the closed client stopped polling");
    assert!(!engine.plus_status().linked());

    // The browser brings A's code back: A opens again and links, and the app
    // hears that the Plus status changed (it reads the new URL's).
    let statuses = || {
        seen.plus
            .lock()
            .unwrap()
            .iter()
            .filter(|e| e.kind == "status")
            .count()
    };
    let before = statuses();
    engine.plus_link_returned(code).unwrap();
    assert_eq!(engine.plus_status().url.as_deref(), Some(a.url().as_str()));
    assert!(statuses() > before, "a status notice for the switch");
    wait_for("linked at A", || engine.plus_status().linked());
    // The event follows the status; it comes once (from the client opened
    // again, never from the closed one too).
    wait_for("approved event", || approved() >= 1);
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(approved(), 1);
    // A call that still means B (read before the switch) fails instead of
    // acting on A.
    let start = engine.plus_link_start(Some(b.url())).unwrap_err();
    assert_eq!(plus_error(&start), "plus_switched");
    let unlink = engine.plus_unlink(Some(b.url())).unwrap_err();
    assert_eq!(plus_error(&unlink), "plus_switched");
    assert!(engine.plus_status().linked(), "A stays linked");
    // Every URL's folder names its URL.
    for folder in url_folders(&dir) {
        assert!(folder.join("url").is_file(), "{folder:?}");
    }
    drop(engine);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A sign-in that expired waits for nothing: a code the browser brings back
/// later doesn't switch to its Plus URL.
#[test]
fn an_expired_sign_in_does_not_take_a_returned_code() {
    let a = PlusStandIn::start();
    a.set_browser_returns(false);
    let b = PlusStandIn::start();
    let dir = sandbox("expired");
    let (engine, _) = engine(&dir);
    engine.plus_open(a.url()).unwrap();
    let link = engine.plus_link_start(None).unwrap();
    engine.plus_open(b.url()).unwrap();
    assert!(a.approve(link.browser_url.as_deref().unwrap()).is_some());
    let code = a.handoff_code(&link.user_code).unwrap();
    // A's sign-in runs out (its folder's state says so).
    let folder = url_folders(&dir)
        .into_iter()
        .find(|f| std::fs::read_to_string(f.join("url")).ok().as_deref() == Some(a.url().as_str()))
        .unwrap();
    let path = folder.join("plus.json");
    let mut state: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    state["link"]["expires_at"] = 1.into();
    std::fs::write(&path, serde_json::to_vec(&state).unwrap()).unwrap();

    let err = engine.plus_link_returned(code).unwrap_err();
    assert_eq!(plus_error(&err), "no_link");
    assert_eq!(engine.plus_status().url.as_deref(), Some(b.url().as_str()));
    drop(engine);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A sign-in going on at the open URL (an older Plus: the typed code, no
/// return link) isn't closed by a code the browser brings back for another
/// URL's sign-in.
#[test]
fn a_returned_code_does_not_close_a_sign_in_going_on_at_the_open_url() {
    let a = PlusStandIn::start();
    a.set_browser_returns(false);
    let b = PlusStandIn::start();
    b.set_return_links(ReturnLinks::Refused);
    let dir = sandbox("busy");
    let (engine, _) = engine(&dir);
    engine.plus_open(a.url()).unwrap();
    let link_a = engine.plus_link_start(None).unwrap();
    engine.plus_open(b.url()).unwrap();
    let link_b = engine.plus_link_start(None).unwrap();
    assert!(
        link_b.browser_url.is_none(),
        "B's sign-in is the typed code"
    );
    assert!(a.approve(link_a.browser_url.as_deref().unwrap()).is_some());
    let code = a.handoff_code(&link_a.user_code).unwrap();

    let err = engine.plus_link_returned(code).unwrap_err();
    assert_eq!(plus_error(&err), "no_link");
    let status = engine.plus_status();
    assert_eq!(status.url.as_deref(), Some(b.url().as_str()));
    assert_eq!(status.link.map(|l| l.user_code), Some(link_b.user_code));
    drop(engine);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Unlinked in the dashboard: Plus refuses the phone (401). Sign out still
/// works here, the link stays gone after a restart, and the app hears it.
#[test]
fn sign_out_works_here_when_plus_already_unlinked_the_phone() {
    let standin = PlusStandIn::start();
    standin.set_browser_returns(false);
    let dir = sandbox("signout401");
    let (engine, key) = engine(&dir);
    let seen = Seen::default();
    engine.set_plus_listener(Box::new(seen.clone()));
    engine.plus_open(standin.url()).unwrap();
    let link = engine.plus_link_start(None).unwrap();
    let endpoint = standin
        .approve(link.browser_url.as_deref().unwrap())
        .unwrap();
    let code = standin.handoff_code(&link.user_code).unwrap();
    engine.plus_link_code(code, None).unwrap();
    wait_for("linked", || engine.plus_status().linked());
    wait_for("account active", || {
        engine.account_status().state == "active"
    });

    standin.unlink_endpoint(endpoint);
    engine.account_refresh().unwrap();
    wait_for("the account refused", || {
        engine.account_status().state == "signed_out"
    });
    wait_for("the Plus link cleared locally", || {
        !engine.plus_status().linked()
    });

    // Sign out is idempotent after the Stage 1 link coordinator cleared the link.
    engine.plus_unlink(None).unwrap();
    assert!(!engine.plus_status().linked());
    assert_eq!(
        engine.plus_status().url.as_deref(),
        Some(standin.url().as_str())
    );
    assert_eq!(engine.account_status().state, "signed_out");
    assert!(engine.account_devices().is_empty());
    // The event comes through the client's event pump.
    wait_for("the unlinked event", || {
        seen.plus.lock().unwrap().iter().any(|e| {
            e.kind == "link"
                && e.state.as_deref() == Some("unlinked")
                && e.already_unlinked == Some(true)
        })
    });

    // A restart finds it signed out, and a new sign-in works.
    drop(engine);
    let engine = engine_with(&dir, key);
    engine.plus_open(standin.url()).unwrap();
    assert!(!engine.plus_status().linked());
    sign_in(&engine, &standin);
    drop(engine);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Plus can't take the unlink (a server error): the phone signs out here
/// anyway, and stays signed out after a restart.
#[test]
fn sign_out_works_here_when_plus_fails_the_unlink() {
    let standin = PlusStandIn::start();
    standin.set_browser_returns(false);
    let dir = sandbox("signout500");
    let (engine, key) = engine(&dir);
    let seen = Seen::default();
    engine.set_plus_listener(Box::new(seen.clone()));
    engine.plus_open(standin.url()).unwrap();
    sign_in(&engine, &standin);
    standin.fail_next("/v1/endpoint/unlink", "internal", 500, None);
    engine.plus_unlink(None).unwrap();
    assert!(!engine.plus_status().linked());
    assert_eq!(engine.account_status().state, "signed_out");
    assert!(seen.plus.lock().unwrap().iter().any(|e| e.kind == "link"
        && e.state.as_deref() == Some("unlinked")
        && e.already_unlinked.is_none()));
    drop(engine);
    let engine = engine_with(&dir, key);
    engine.plus_open(standin.url()).unwrap();
    assert!(!engine.plus_status().linked());
    drop(engine);
    let _ = std::fs::remove_dir_all(&dir);
}

/// The Mousse ID profile through the engine: read, the live name check,
/// Plus's refusals, a save of a name and a default picture in one write, an
/// upload, the default pictures, a write meant for another Plus URL, and a
/// Plus with no profiles yet (404), which reads as `profile_unavailable`.
#[test]
fn the_profile_calls_reach_plus_and_name_their_plus_url() {
    use mousse_plus_client::proto;
    let standin = PlusStandIn::start();
    standin.set_browser_returns(false);
    let dir = sandbox("profile");
    let (engine, _key) = engine(&dir);
    engine.plus_open(standin.url()).unwrap();
    // Not signed in yet.
    assert_eq!(
        plus_error(&engine.plus_profile(None).unwrap_err()),
        "not_linked"
    );
    sign_in(&engine, &standin);

    let first = engine.plus_profile(None).unwrap();
    assert_eq!(first.username, None);

    // The live check: free, taken with a suggestion, reserved, and outside
    // the rule (not asked).
    assert!(engine.plus_check_username("ada".into()).unwrap().available);
    standin.take_username("grace");
    let taken = engine.plus_check_username("grace".into()).unwrap();
    assert!(!taken.available);
    assert_eq!(taken.reason.as_deref(), Some("taken"));
    assert_eq!(taken.suggestion.as_deref(), Some("grace1"));
    let reserved = engine.plus_check_username("admin".into()).unwrap();
    assert_eq!(reserved.reason.as_deref(), Some("reserved"));
    assert_eq!(
        engine
            .plus_check_username("Bob".into())
            .unwrap()
            .reason
            .as_deref(),
        Some("invalid")
    );

    // Refusals keep Plus's words; a name outside the rule isn't sent.
    let taken = engine
        .plus_set_profile(Some("grace".into()), None, None)
        .unwrap_err();
    assert_eq!(plus_error(&taken), "taken");
    let bad = engine
        .plus_set_profile(Some("Bob".into()), None, None)
        .unwrap_err();
    assert_eq!(plus_error(&bad), "username_invalid");

    // A write naming another Plus URL changes nothing.
    let elsewhere = engine
        .plus_set_profile(
            Some("ada".into()),
            None,
            Some("https://plus.example.test".into()),
        )
        .unwrap_err();
    assert_eq!(plus_error(&elsewhere), "plus_switched");
    assert_eq!(engine.plus_profile(None).unwrap().username, None);
    // So does an upload, and a read for another Plus URL fails instead of
    // answering this one's profile; a read naming this one answers it.
    let png = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];
    let elsewhere = engine
        .plus_upload_avatar(png.to_vec(), Some("https://plus.example.test".into()))
        .unwrap_err();
    assert_eq!(plus_error(&elsewhere), "plus_switched");
    assert!(standin.last_avatar().is_none());
    let elsewhere = engine
        .plus_profile(Some("https://plus.example.test".into()))
        .unwrap_err();
    assert_eq!(plus_error(&elsewhere), "plus_switched");
    assert_eq!(
        engine.plus_profile(Some(standin.url())).unwrap().username,
        None
    );

    // The name and a default picture in one write, on this URL.
    let defaults = engine.plus_avatar_defaults().unwrap();
    let ids: Vec<&str> = defaults.iter().map(|d| d.id.as_str()).collect();
    assert_eq!(ids, mousse_plus_client::standin::STANDIN_AVATARS);
    let pick = defaults[0].clone();
    let saved = engine
        .plus_set_profile(
            Some("ada".into()),
            Some(pick.id.clone()),
            Some(standin.url()),
        )
        .unwrap();
    assert_eq!(saved.username.as_deref(), Some("ada"));
    assert_eq!(saved.avatar_url.as_deref(), Some(pick.url.as_str()));
    assert!(saved.revision > first.revision);

    // An upload: a PNG by its first bytes; anything else is refused here.
    let url = engine
        .plus_upload_avatar(png.to_vec(), Some(standin.url()))
        .unwrap();
    assert!(!url.is_empty());
    assert_eq!(standin.last_avatar().unwrap().1, png.to_vec());
    assert_eq!(
        engine.plus_profile(None).unwrap().avatar_url.as_deref(),
        Some(url.as_str())
    );
    let gif = engine
        .plus_upload_avatar(b"GIF89a".to_vec(), None)
        .unwrap_err();
    assert_eq!(plus_error(&gif), "avatar_type");

    // A Plus with no profiles yet answers 404: `profile_unavailable`.
    standin.fail_next(proto::PROFILE_PATH, "not_found", 404, None);
    assert_eq!(
        plus_error(&engine.plus_profile(None).unwrap_err()),
        "profile_unavailable"
    );
    drop(engine);
    let _ = std::fs::remove_dir_all(&dir);
}

/// An upload Plus turns away while it is busy decoding others (503
/// `unavailable`) carries the wait Plus asked for, so the app can say it.
#[test]
fn a_busy_upload_says_how_long_to_wait() {
    use mousse_plus_client::proto;
    let standin = PlusStandIn::start();
    standin.set_browser_returns(false);
    let dir = sandbox("profile-busy");
    let (engine, _key) = engine(&dir);
    engine.plus_open(standin.url()).unwrap();
    sign_in(&engine, &standin);
    standin.fail_next(proto::AVATAR_PATH, "unavailable", 503, Some(5));
    let png = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];
    let busy = engine.plus_upload_avatar(png.to_vec(), None).unwrap_err();
    assert!(
        matches!(&busy, mousse_phone_net::EngineError::Plus { code, retry_after, .. }
            if code == "unavailable" && *retry_after == Some(5)),
        "{busy:?}"
    );
    drop(engine);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A phone signed in with an older version stays signed in once the app is updated: what
/// that version saved is all there is to go on.
#[test]
fn a_sign_in_saved_by_an_older_version_survives_the_update() {
    let standin = PlusStandIn::start();
    standin.set_browser_returns(false);
    link_computer(&standin);
    let dir = sandbox("update");
    let (engine, key) = engine(&dir);
    engine.plus_open(standin.url()).unwrap();
    sign_in(&engine, &standin);
    engine.stop();
    drop(engine);

    // As 0.5.2-rc.9 saves it: only the fields its engine knows.
    let file = url_folders(&dir)[0].join("plus.json");
    let mut saved: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    assert!(saved["endpoint_id"].is_string(), "{saved}");
    saved.as_object_mut().unwrap().remove("link_id");
    std::fs::write(&file, serde_json::to_vec(&saved).unwrap()).unwrap();

    let updated = engine_with(&dir, key);
    let status = updated.plus_open(standin.url()).unwrap();
    assert!(status.linked(), "signed out by the update: {status:?}");
    wait_for("the account's computers", || {
        !updated.account_devices().is_empty()
    });
    updated.stop();
    drop(updated);
    let _ = std::fs::remove_dir_all(&dir);
}
