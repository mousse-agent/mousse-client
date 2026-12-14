//! The phone's Plus client against mousse-net's Plus stand-in: link start,
//! poll to approved, denied or expired, cancel, unlink and the account.

use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use mousse_net_core::identity::SoftwareKey;
use mousse_net_io::rng::os_rng;
use mousse_plus_client::standin::PlusStandIn;

use super::*;

/// A software key standing in for the platform keystore.
#[derive(Default)]
struct FakeKey {
    key: Mutex<Option<SoftwareKey>>,
    created: AtomicUsize,
}

impl PlatformPlusKey for Arc<FakeKey> {
    fn public_key_sec1(&self) -> Result<Option<Vec<u8>>, IdentityError> {
        Ok(self
            .key
            .lock()
            .unwrap()
            .as_ref()
            .map(|k| k.public_key().as_bytes().to_vec()))
    }

    fn create(&self) -> Result<Vec<u8>, IdentityError> {
        let key = SoftwareKey::generate(&mut os_rng());
        let public = key.public_key().as_bytes().to_vec();
        *self.key.lock().unwrap() = Some(key);
        self.created.fetch_add(1, Ordering::SeqCst);
        Ok(public)
    }

    fn sign_der(&self, message: Vec<u8>) -> Result<Vec<u8>, IdentityError> {
        let key = self.key.lock().unwrap();
        let key = key.as_ref().ok_or(IdentityError::PlatformKey)?;
        Ok(key.sign_raw(&message).to_der())
    }
}

fn sandbox(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "mousse-phone-plus-{tag}-{}-{}",
        std::process::id(),
        mousse_net_io::store::hex(&mousse_net_io::rng::random_bytes::<4>())
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn standin() -> PlusStandIn {
    let standin = PlusStandIn::start();
    standin.set_link_poll_ms(20);
    standin
}

fn open(standin: &PlusStandIn, dir: &std::path::Path, key: &Arc<FakeKey>) -> Arc<PhonePlus> {
    PhonePlus::open(
        &standin.url(),
        dir,
        Arc::new(key.clone()),
        crate::pairing::runtime().unwrap(),
    )
    .unwrap()
}

/// Waits until the link has a result, as the app's poll does.
fn result_of(plus: &PhonePlus) -> PlusLinkState {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let state = plus.link_status();
        if state.link_result.is_some() {
            return state;
        }
        assert!(Instant::now() < deadline, "no link result in time");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_link_approved_in_the_browser_links_the_phone_and_reads_the_account() {
    let standin = standin();
    let dir = sandbox("approved");
    let key = Arc::new(FakeKey::default());
    let plus = open(&standin, &dir, &key);
    assert_eq!(
        plus.link_status(),
        PlusLinkState {
            linked: false,
            pending: false,
            link_result: None
        }
    );
    // The key is made on the first link, not before.
    assert_eq!(key.created.load(Ordering::SeqCst), 0);
    let link = plus.link_start().unwrap();
    assert_eq!(link.verify_url, format!("{}/link", standin.url()));
    assert_eq!(link.poll_ms, 20);
    assert_eq!(key.created.load(Ordering::SeqCst), 1);
    assert!(plus.link_status().pending);
    assert!(standin.approve(&link.user_code).is_some());
    let state = result_of(&plus);
    assert_eq!(
        state,
        PlusLinkState {
            linked: true,
            pending: false,
            link_result: Some("approved".into())
        }
    );
    let account: serde_json::Value = serde_json::from_str(&plus.account().unwrap()).unwrap();
    assert_eq!(account["linked"], true);
    assert!(account["account"].is_object());

    // Another start of the app: still linked, with the same key.
    drop(plus);
    let again = open(&standin, &dir, &key);
    assert!(again.link_status().linked);
    assert_eq!(key.created.load(Ordering::SeqCst), 1);

    again.unlink().unwrap();
    assert!(!again.link_status().linked);
    assert!(matches!(again.account(), Err(PlusError::NotLinked)));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_link_denied_in_the_browser_leaves_the_phone_unlinked() {
    let standin = standin();
    let dir = sandbox("denied");
    let plus = open(&standin, &dir, &Arc::new(FakeKey::default()));
    let link = plus.link_start().unwrap();
    standin.deny(&link.user_code);
    assert_eq!(
        result_of(&plus),
        PlusLinkState {
            linked: false,
            pending: false,
            link_result: Some("denied".into())
        }
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn an_expired_link_reads_as_expired() {
    let standin = standin();
    let dir = sandbox("expired");
    let plus = open(&standin, &dir, &Arc::new(FakeKey::default()));
    let link = plus.link_start().unwrap();
    standin.expire(&link.user_code);
    assert_eq!(
        result_of(&plus),
        PlusLinkState {
            linked: false,
            pending: false,
            link_result: Some("expired".into())
        }
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_cancelled_link_stops_waiting_and_a_new_start_clears_the_last_result() {
    let standin = standin();
    let dir = sandbox("cancel");
    let plus = open(&standin, &dir, &Arc::new(FakeKey::default()));
    let first = plus.link_start().unwrap();
    standin.deny(&first.user_code);
    assert_eq!(result_of(&plus).link_result.as_deref(), Some("denied"));
    plus.link_start().unwrap();
    assert_eq!(
        plus.link_status(),
        PlusLinkState {
            linked: false,
            pending: true,
            link_result: None
        }
    );
    plus.link_cancel().unwrap();
    assert!(!plus.link_status().pending);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn only_an_https_origin_is_a_plus_url() {
    let dir = sandbox("url");
    let runtime = crate::pairing::runtime().unwrap();
    let key: Arc<dyn PlatformPlusKey> = Arc::new(Arc::new(FakeKey::default()));
    for bad in [
        "http://plus.example",
        "https://plus.example/v1",
        "plus.example",
    ] {
        assert!(matches!(
            PhonePlus::open(bad, &dir, key.clone(), runtime),
            Err(PlusError::NotConfigured { .. })
        ));
    }
    // Empty is the default origin; nothing is fetched before a call.
    assert!(PhonePlus::open("", &dir, key, runtime).is_ok());
    let _ = std::fs::remove_dir_all(&dir);
}
