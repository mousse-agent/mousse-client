//! Mousse Plus on the phone engine, against the shared Plus stand-in:
//! sign-in through the browser with the app's return link, the account
//! device list, and unlink.

use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use mousse_net_core::{
    account::{AccountId, AccountKind, AgreementKey, EndpointId, MemberStatement, SignedMember},
    identity::SoftwareKey,
};
use mousse_net_io::{rng::os_rng, store::hex, SystemClock};
use mousse_phone_net::{
    EngineComputersChanged, IdentityError, PairingUpdate, PhoneNetEngine, PhoneNetEvents,
    PlatformIdentitySigner, PlusEvent, PlusEvents,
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
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let identity = SoftwareKey::generate(&mut os_rng());
    let agreement = AgreementKey::generate(&mut os_rng());
    let dir = sandbox("computer");
    rt.block_on(async {
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let plus = Plus::open(
            Some(&standin.url()),
            &dir,
            Arc::new(SystemClock::new()),
            Box::new(MemKeys(Mutex::new(None))),
            Settings::default(),
            no_log(),
            tx,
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
        let signed = SignedMember::sign(statement, &identity).unwrap();
        plus.account_member([1; 16], signed.envelope())
            .await
            .unwrap();
    });
    let _ = std::fs::remove_dir_all(&dir);
    hex(identity.public_key().as_bytes())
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
    let err = engine.plus_link_start().unwrap_err();
    assert!(
        matches!(&err, mousse_phone_net::EngineError::Plus { code, .. } if code == "plus_off"),
        "{err:?}"
    );

    let status = engine.plus_open(standin.url()).unwrap();
    assert_eq!(status.url.as_deref(), Some(standin.url().as_str()));
    assert!(!status.linked);
    wait_for("signed out", || {
        engine.account_status().state == "signed_out"
    });

    let link = engine.plus_link_start().unwrap();
    assert_eq!(
        standin.return_target(&link.user_code).as_deref(),
        Some("com.ryspa.mousse:/plus/return")
    );
    let url = link.browser_url.clone().expect("a return link");
    assert!(url.contains("/link/r/") && url.contains("#v="), "{url}");
    let pending = engine.plus_status().link.expect("pending sign-in");
    assert_eq!(pending.browser_url.as_deref(), Some(url.as_str()));

    // A code that is not one is refused before it goes anywhere.
    let bad = engine.plus_link_code("nope".into()).unwrap_err();
    assert!(
        matches!(&bad, mousse_phone_net::EngineError::Plus { code, .. } if code == "bad_code"),
        "{bad:?}"
    );

    standin.set_account_email("ana@example.com");
    assert!(standin.approve(&url).is_some());
    let code = standin.handoff_code(&link.user_code).unwrap();
    engine.plus_link_code(code).unwrap();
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
    assert!(status.linked);
    assert_eq!(status.linked_account.as_deref(), Some("ana@example.com"));
    assert_eq!(status.link, None);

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

    // Unlink: Plus forgets the phone, and the account view empties.
    engine.plus_unlink().unwrap();
    assert!(!engine.plus_status().linked);
    assert_eq!(engine.account_status().state, "signed_out");
    assert!(engine.account_devices().is_empty());
    wait_for("unlinked event", || {
        seen.plus
            .lock()
            .unwrap()
            .iter()
            .any(|e| e.kind == "link" && e.state.as_deref() == Some("unlinked"))
    });
    drop(engine);
    let _ = std::fs::remove_dir_all(&dir);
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
    let link = first.plus_link_start().unwrap();
    drop(first);

    let second = PhoneNetEngine::new(
        Box::new(Signer(key)),
        dir.to_str().unwrap().into(),
        "phone".into(),
        "http://localhost".into(),
        Box::new(NoEvents),
    )
    .unwrap();
    assert_eq!(
        second.plus_status().url.as_deref(),
        Some(standin.url().as_str())
    );
    let url = link.browser_url.unwrap();
    assert!(standin.approve(&url).is_some());
    let code = standin.handoff_code(&link.user_code).unwrap();
    second.plus_link_code(code).unwrap();
    wait_for("linked", || second.plus_status().linked);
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
    let link = engine.plus_link_start().unwrap();
    assert_eq!(link.browser_url, None);
    assert!(!link.user_code.is_empty());
    assert!(engine.plus_status().link.is_some());
    let none = engine.plus_link_code("BCDF-GHJK".into()).unwrap_err();
    assert!(
        matches!(&none, mousse_phone_net::EngineError::Plus { code, .. } if code == "no_link"),
        "{none:?}"
    );
    engine.plus_link_cancel().unwrap();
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
