use super::*;
use mousse_net_core::identity::SoftwareKey;
use mousse_net_io::{
    rng::{os_rng, random_bytes},
    store::hex,
};
use sha2::{Digest, Sha256};
use spaces_core::wire::{Challenge, Login, Message};
use std::path::PathBuf;

const GROUP: Id = [1; 16];
const PROFILE: Id = [2; 16];

// Exercise the platform ABI with a real P-256 signer from the phone's other
// Net revision. Only the SEC1 public key and DER signature cross the boundary.
struct Key {
    signing: SoftwareKey,
    enrolled: PublicKey,
    calls: Mutex<Vec<SpacesPurpose>>,
}

impl Key {
    fn new() -> Self {
        let signing = SoftwareKey::generate(&mut os_rng());
        let enrolled = PublicKey::from_sec1(signing.public_key().as_bytes()).unwrap();
        Self {
            signing,
            enrolled,
            calls: Mutex::default(),
        }
    }
}

impl PlatformSpacesSigner for Key {
    fn sign_der(
        &self,
        group_id: Vec<u8>,
        device_public_key_sec1: Vec<u8>,
        purpose: SpacesPurpose,
        record: Vec<u8>,
    ) -> Result<Vec<u8>, SpacesError> {
        assert_eq!(group_id, GROUP);
        assert_eq!(device_public_key_sec1.as_slice(), self.enrolled.as_bytes());
        self.calls.lock().unwrap().push(purpose);
        Ok(self.signing.sign_raw(&record).to_der())
    }
}

#[test]
fn only_canonical_records_for_the_bound_group_reach_the_signer() {
    let key = Arc::new(Key::new());
    let device = Device {
        group: GROUP,
        public: key.enrolled,
        platform: key.clone(),
    };
    let challenge = Challenge {
        client: [3; 32],
        nonce: [4; 32],
        expires: 10,
    };
    assert!(Login::open_body(&challenge, [9; 16], [5; 16], &device).is_err());
    assert!(Login::open_body(&challenge, GROUP, [5; 16], &device).is_ok());
    let message = Message {
        group: GROUP,
        channel: [6; 16],
        id: [7; 16],
        member: [8; 16],
        author: device.public,
        created: 1,
        text: "Hello".into(),
    };
    let envelope = message.signed_with(&device).unwrap();
    assert_eq!(Message::verify(&envelope).unwrap().0.text, "Hello");
    assert_eq!(
        key.calls.lock().unwrap().as_slice(),
        &[SpacesPurpose::Open, SpacesPurpose::Message]
    );

    let rotated = Key {
        enrolled: key.enrolled,
        ..Key::new()
    };
    let changed = Device {
        platform: Arc::new(rotated),
        ..device
    };
    assert!(message.signed_with(&changed).is_err());
}

struct Root(PathBuf);

impl Root {
    fn new() -> Self {
        let path = std::env::temp_dir().join(hex(&random_bytes::<16>()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            std::fs::DirBuilder::new()
                .mode(0o700)
                .create(&path)
                .unwrap();
        }
        #[cfg(not(unix))]
        std::fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn config(&self, key: &Key) -> SpacesProfileConfig {
        SpacesProfileConfig {
            private_root: self.0.to_str().unwrap().into(),
            profile_id: PROFILE.to_vec(),
            address: "127.0.0.1:443".into(),
            // Invalid DER must fail before any connection or device proof.
            ca_der: vec![0],
            spki_sha256: vec![1; 32],
            server_public_key_sec1: Key::new().enrolled.as_bytes().to_vec(),
            enrollments: vec![SpacesEnrollment {
                group_id: GROUP.to_vec(),
                device_public_key_sec1: key.enrolled.as_bytes().to_vec(),
            }],
        }
    }

    fn open(&self) -> Result<Arc<PhoneSpacesProfile>, SpacesError> {
        let key = Key::new();
        PhoneSpacesProfile::new(self.config(&key), Box::new(key))
    }
}

impl Drop for Root {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn enrolled_profile_dispatches_all_five_operations_without_a_webview() {
    let root = Root::new();
    let key = Key::new();
    let config = root.config(&key);
    // A cursor at the last enrolled Group returns an empty page locally.
    let hash = Sha256::new()
        .chain_update(b"spaces-profile-group-v1")
        .chain_update(PROFILE)
        .chain_update(&config.server_public_key_sec1)
        .chain_update(GROUP)
        .chain_update(key.enrolled.as_bytes())
        .finalize();
    let cursor = serde_json::json!({"cursor": hex(&hash[..16])}).to_string();
    let profile = PhoneSpacesProfile::new(config, Box::new(key)).unwrap();
    assert_eq!(
        profile.request("groups.list".into(), cursor).unwrap(),
        r#"{"groups":[]}"#
    );
    // A server that fails the pin marks its Group. The list still answers.
    let page = profile.request("groups.list".into(), "{}".into()).unwrap();
    let page: serde_json::Value = serde_json::from_str(&page).unwrap();
    assert_eq!(page["groups"][0]["unreachable"], "trust_failed");
    let channel = "01010101010101010101010101010101";
    let check = |operation, input: serde_json::Value, code| {
        assert_eq!(
            profile.request(operation, input.to_string()),
            Err(failure(code))
        );
    };
    check(
        "groups.info".into(),
        serde_json::json!({"groupId":"unknown"}),
        "access_denied",
    );
    check(
        "groups.channels.info".into(),
        serde_json::json!({"groupId":"unknown","channelId":channel}),
        "access_denied",
    );
    check(
        "groups.open".into(),
        serde_json::json!({"groupId":"unknown","channelId":channel,"after":"00"}),
        "invalid_request",
    );
    check(
        "groups.send".into(),
        serde_json::json!({
            "groupId": "unknown", "channelId": channel, "clientMessageId": "local-1",
            "text": "Hello", "mentions": ["invalid"]
        }),
        "invalid_request",
    );
    // Join, approvals, leave, delete and recovery reach the client and
    // reject malformed input before any network call.
    for operation in [
        "groups.join.preview".into(),
        "groups.join".into(),
        "groups.join.status".into(),
        "groups.pending.list".into(),
        "groups.pending.decide".into(),
        "groups.leave".into(),
        "groups.delete".into(),
        "groups.commands.status".into(),
    ] {
        check(
            operation,
            serde_json::json!({"unexpected": true}),
            "invalid_request",
        );
    }
    check(
        "groups.join.status".into(),
        serde_json::json!({"operationId":"never-started"}),
        "unknown_operation",
    );
    assert_eq!(
        profile.request(
            "groups.list".into(),
            " ".repeat(mousse_spaces_client::LIMIT)
        ),
        Err(failure("limit"))
    );
}

#[test]
fn invalid_bindings_are_rejected_and_shutdown_releases_the_database() {
    let root = Root::new();
    let key = Key::new();
    let mut config = root.config(&key);
    config.enrollments[0].device_public_key_sec1.clear();
    assert!(
        matches!(PhoneSpacesProfile::new(config, Box::new(key)), Err(e) if e == failure("invalid_request"))
    );
    let key = Key::new();
    let mut config = root.config(&key);
    config.address = "not an address".into();
    assert!(PhoneSpacesProfile::new(config, Box::new(key)).is_err());
    assert!(!root.0.join("client.sqlite").exists());
    let profile = root.open().unwrap();
    assert!(root.open().is_err());
    {
        let _held = super::acquire(&profile.profile).unwrap();
        assert_eq!(
            profile.request("groups.list".into(), "{}".into()),
            Err(failure("busy"))
        );
        assert_eq!(profile.shutdown(), Err(failure("busy")));
    }
    profile.shutdown().unwrap();
    profile.shutdown().unwrap();
    assert_eq!(
        profile.request("groups.list".into(), "{}".into()),
        Err(failure("closed"))
    );
    root.open().unwrap().shutdown().unwrap();
}

#[test]
fn a_fresh_phone_opens_without_any_group_to_join_its_first() {
    let root = Root::new();
    let key = Key::new();
    let mut config = root.config(&key);
    config.enrollments.clear();
    let profile = PhoneSpacesProfile::new(config, Box::new(key)).unwrap();
    assert_eq!(
        profile.request(
            "groups.join.status".into(),
            r#"{"operationId":"never-started"}"#.into()
        ),
        Err(failure("unknown_operation"))
    );
    profile.shutdown().unwrap();
}

struct FakeHostedKeyStore {
    keys: Mutex<std::collections::HashMap<String, SoftwareKey>>,
    deleted: Mutex<Vec<String>>,
    bad_public: bool,
}

impl FakeHostedKeyStore {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            keys: Mutex::default(),
            deleted: Mutex::default(),
            bad_public: false,
        })
    }
}

impl PlatformHostedKeyStore for FakeHostedKeyStore {
    fn create_key(&self, space_id: Vec<u8>) -> Result<HostedKeyCreated, SpacesError> {
        assert_eq!(space_id.len(), 16);
        let key = SoftwareKey::generate(&mut os_rng());
        let alias = format!("fake-{}", hex(&random_bytes::<8>()));
        let sec1 = if self.bad_public {
            vec![0; 3]
        } else {
            key.public_key().as_bytes().to_vec()
        };
        self.keys.lock().unwrap().insert(alias.clone(), key);
        Ok(HostedKeyCreated {
            alias,
            public_key_sec1: sec1,
        })
    }

    fn public_key_sec1(&self, alias: String) -> Result<Vec<u8>, SpacesError> {
        self.keys
            .lock()
            .unwrap()
            .get(&alias)
            .map(|k| k.public_key().as_bytes().to_vec())
            .ok_or_else(|| failure("signer_unavailable"))
    }

    fn sign_der(&self, alias: String, record: Vec<u8>) -> Result<Vec<u8>, SpacesError> {
        self.keys
            .lock()
            .unwrap()
            .get(&alias)
            .map(|k| k.sign_raw(&record).to_der())
            .ok_or_else(|| failure("signer_unavailable"))
    }

    fn delete_key(&self, alias: String) {
        self.keys.lock().unwrap().remove(&alias);
        self.deleted.lock().unwrap().push(alias);
    }
}

#[test]
fn hosted_key_adapter_creates_reopens_signs_and_cleans_up_invalid_keys() {
    let store = FakeHostedKeyStore::new();
    let adapter = HostedKeyAdapter(store.clone());
    let (alias, signer) = mousse_spaces_client::HostedKeyStore::create(&adapter, GROUP).unwrap();
    let reopened = mousse_spaces_client::HostedKeyStore::open(&adapter, &alias).unwrap();
    assert_eq!(signer.public_key(), reopened.public_key());
    let challenge = Challenge {
        client: [3; 32],
        nonce: [4; 32],
        expires: 10,
    };
    assert!(Login::open_body(&challenge, GROUP, [5; 16], reopened.as_ref()).is_ok());
    mousse_spaces_client::HostedKeyStore::delete(&adapter, &alias);
    assert_eq!(store.deleted.lock().unwrap().as_slice(), std::slice::from_ref(&alias));
    assert!(mousse_spaces_client::HostedKeyStore::open(&adapter, &alias).is_err());

    let bad = Arc::new(FakeHostedKeyStore {
        keys: Mutex::default(),
        deleted: Mutex::default(),
        bad_public: true,
    });
    let bad_adapter = HostedKeyAdapter(bad.clone());
    assert!(mousse_spaces_client::HostedKeyStore::create(&bad_adapter, GROUP).is_err());
    assert_eq!(bad.deleted.lock().unwrap().len(), 1);
}

#[test]
fn spaces_list_paging_handles_multiple_pages_cycles_and_errors() {
    use mousse_net_core::cbor::{encode, Value};
    let s1 = [0x11; 16];
    let s2 = [0x22; 16];
    let page1 = encode(&Value::Map(vec![
        (
            1,
            Value::Array(vec![Value::Map(vec![
                (1, Value::Bytes(s1.to_vec())),
                (2, Value::Text("active".into())),
                (3, Value::Text("owner".into())),
            ])]),
        ),
        (2, Value::Bytes(s1.to_vec())),
        (3, Value::Uint(1)),
    ]));
    let page2 = encode(&Value::Map(vec![(
        1,
        Value::Array(vec![
            Value::Map(vec![
                (1, Value::Bytes(s2.to_vec())),
                (2, Value::Text("active".into())),
                (3, Value::Text("member".into())),
            ]),
            Value::Map(vec![
                (1, Value::Bytes([0x33; 16].to_vec())),
                (2, Value::Text("reserved".into())),
            ]),
        ]),
    )]));

    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let calls = std::cell::Cell::new(0usize);
    let (rows, complete) = rt
        .block_on(fetch_discovered_spaces(
            |_body| {
                let n = calls.get();
                calls.set(n + 1);
                let reply = if n == 0 { page1.clone() } else { page2.clone() };
                async move { Some((200, reply)) }
            },
            || true,
        ))
        .unwrap();
    assert!(complete);
    assert_eq!(rows.len(), 3);
    assert!(rows[0].owned);
    assert!(!rows[1].owned);
    let sync: serde_json::Value =
        serde_json::from_str(&discovery_sync_payload(&rows, complete)).unwrap();
    assert_eq!(sync["complete"], true);
    assert_eq!(sync["spaces"].as_array().unwrap().len(), 2);

    // Cycle in next cursor terminates with complete=false.
    let (_rows, cycle_complete) = rt
        .block_on(fetch_discovered_spaces(
            |_| {
                let reply = page1.clone();
                async move { Some((200, reply)) }
            },
            || true,
        ))
        .unwrap();
    assert!(!cycle_complete);

    // Link change cancels discovery immediately.
    let aborted = rt.block_on(fetch_discovered_spaces(
        |_| async { Some((200, page1.clone())) },
        || false,
    ));
    assert!(aborted.is_none());
}

#[test]
fn discovery_requires_enrollment_flag_uint_one_on_first_page() {
    use mousse_net_core::cbor::{encode, Value};
    let s1 = [0x11; 16];
    let make_page = |flag: Option<Value>, next: Option<Id>| {
        let mut fields = vec![(
            1,
            Value::Array(vec![Value::Map(vec![
                (1, Value::Bytes(s1.to_vec())),
                (2, Value::Text("active".into())),
                (3, Value::Text("owner".into())),
            ])]),
        )];
        if let Some(cursor) = next {
            fields.push((2, Value::Bytes(cursor.to_vec())));
        }
        if let Some(value) = flag {
            fields.push((3, value));
        }
        encode(&Value::Map(fields))
    };

    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();

    // Absent, uint 0, uint 2, and text "1" all return empty complete sync without fetching page 2.
    for flag in [None, Some(Value::Uint(0)), Some(Value::Uint(2)), Some(Value::Text("1".into()))] {
        let reply = make_page(flag, Some(s1));
        let calls = std::cell::Cell::new(0usize);
        let (rows, complete) = rt
            .block_on(fetch_discovered_spaces(
                |_| {
                    calls.set(calls.get() + 1);
                    let reply = reply.clone();
                    async move { Some((200, reply)) }
                },
                || true,
            ))
            .unwrap();
        assert_eq!(calls.get(), 1);
        assert!(rows.is_empty());
        assert!(complete);
        let sync: serde_json::Value =
            serde_json::from_str(&discovery_sync_payload(&rows, complete)).unwrap();
        assert_eq!(sync, serde_json::json!({ "spaces": [], "complete": true }));
    }

    // Key 3 = uint 1 on page 1 keeps discovery active even when page 2 omits key 3.
    let page1 = make_page(Some(Value::Uint(1)), Some(s1));
    let page2 = make_page(None, None);
    let calls = std::cell::Cell::new(0usize);
    let (rows, complete) = rt
        .block_on(fetch_discovered_spaces(
            |_| {
                let n = calls.get();
                calls.set(n + 1);
                let reply = if n == 0 { page1.clone() } else { page2.clone() };
                async move { Some((200, reply)) }
            },
            || true,
        ))
        .unwrap();
    assert_eq!(calls.get(), 2);
    assert!(complete);
    assert_eq!(rows.len(), 2);
}

#[test]
fn hosted_sync_and_clear_persist_discovered_and_delete_keystore_aliases() {
    let root = Root::new();
    let store = FakeHostedKeyStore::new();
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let mut profile = Profile::open_hosted(&root.0, PROFILE).unwrap();
    profile
        .set_hosted_key_store(Some(Arc::new(HostedKeyAdapter(store.clone()))))
        .unwrap();
    let space_hex = hex(&GROUP);
    let payload = serde_json::json!({
        "spaces": [{ "spaceId": space_hex, "state": "active", "epoch": 1, "owned": true }],
        "complete": true
    })
    .to_string();
    rt.block_on(profile.request(Operation::HostedSync, &payload))
        .unwrap();
    let listed = rt
        .block_on(profile.request(Operation::List, "{}"))
        .unwrap();
    let entries = listed["groups"].as_array().unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["discovered"], true);
    assert_eq!(entries[0]["name"], format!("Group {}", &space_hex[..6]));

    rt.block_on(profile.request(Operation::HostedClear, "{}"))
        .unwrap();
    let after = rt
        .block_on(profile.request(Operation::List, "{}"))
        .unwrap();
    assert!(after["groups"].as_array().unwrap().is_empty());
}

#[test]
fn access_denied_stays_distinct_from_pass_required() {
    assert_ne!(failure("access_denied"), failure("pass_required"));
}

/// A `/v1/spaces/list` answer naming `spaces`, from a Plus with enrollment on or off.
fn spaces_page(spaces: &[Id], enrollment: bool) -> Option<(u16, Vec<u8>)> {
    use mousse_net_core::cbor::{encode, Value};
    let rows = spaces
        .iter()
        .map(|id| {
            Value::Map(vec![
                (1, Value::Bytes(id.to_vec())),
                (2, Value::Text("active".into())),
                (3, Value::Text("owner".into())),
            ])
        })
        .collect();
    let mut fields = vec![(1, Value::Array(rows))];
    if enrollment {
        fields.push((3, Value::Uint(1)));
    }
    Some((200, encode(&Value::Map(fields))))
}

async fn listed(profile: &tokio::sync::Mutex<Profile>) -> usize {
    let mut profile = profile.lock().await;
    let page = profile.request(Operation::List, "{}").await.unwrap();
    page["groups"].as_array().unwrap().len()
}

#[tokio::test]
async fn discovery_tells_of_a_group_made_elsewhere_once() {
    let root = Root::new();
    let profile = tokio::sync::Mutex::new(Profile::open_hosted(&root.0, PROFILE).unwrap());
    let discovery = Discovery::default();
    let told = |answer: Option<(u16, Vec<u8>)>, current: bool| {
        let post = move |_| std::future::ready(answer.clone());
        let read = discovery.sync(&profile, post, move || current, false);
        let discovery = &discovery;
        async move {
            read.await;
            discovery.take_untold()
        }
    };

    // Nothing to tell while enrollment is off, however often it asks.
    assert!(!told(spaces_page(&[GROUP], false), true).await);
    assert!(!told(spaces_page(&[GROUP], false), true).await);
    assert_eq!(listed(&profile).await, 0);

    // Found once enrollment is on, and told once.
    assert!(told(spaces_page(&[GROUP], true), true).await);
    assert_eq!(listed(&profile).await, 1);
    assert!(!told(spaces_page(&[GROUP], true), true).await);

    // No answer, a refusal or another account's session changes nothing.
    let more = [GROUP, [7; 16]];
    assert!(!told(None, true).await);
    assert!(!told(Some((401, Vec::new())), true).await);
    assert!(!told(spaces_page(&more, true), false).await);
    assert_eq!(listed(&profile).await, 1);

    // The next answer after a failure is told, and so is a Group that is gone.
    assert!(told(spaces_page(&more, true), true).await);
    assert!(told(spaces_page(&[], true), true).await);
    assert_eq!(listed(&profile).await, 0);

    // The app's own list saved this one, and may have been dropped for a newer
    // list that did not see it. The next read tells of it, though it is the same.
    let own = |_| std::future::ready(spaces_page(&[GROUP], true));
    discovery.sync(&profile, own, || true, true).await;
    assert!(told(spaces_page(&[GROUP], true), true).await);
    assert!(!told(spaces_page(&[GROUP], true), true).await);

    // Enrollment turned off hides what was only found.
    assert!(told(spaces_page(&more, true), true).await);
    assert!(told(spaces_page(&more, false), true).await);
    assert_eq!(listed(&profile).await, 0);
}

#[tokio::test]
async fn a_slow_old_answer_never_replaces_a_newer_one() {
    // The newer answer brings a Group, or is the one saved already, as when
    // enrollment was turned off in between.
    for (old_page, new_page, left) in [
        (spaces_page(&[], true), spaces_page(&[GROUP], true), 1),
        (spaces_page(&[GROUP], true), spaces_page(&[GROUP], false), 0),
    ] {
        let root = Root::new();
        let profile = tokio::sync::Mutex::new(Profile::open_hosted(&root.0, PROFILE).unwrap());
        let discovery = Discovery::default();
        let empty = |_| std::future::ready(spaces_page(&[], false));
        discovery.sync(&profile, empty, || true, false).await;
        let (answer, slow) = tokio::sync::oneshot::channel();
        let mut slow = Some(slow);
        let old = discovery.sync(
            &profile,
            |_| {
                let slow = slow.take().unwrap();
                async move { slow.await.unwrap() }
            },
            || true,
            true,
        );
        let newer = async {
            let post = |_| std::future::ready(new_page.clone());
            discovery.sync(&profile, post, || true, false).await;
            answer.send(old_page).unwrap();
        };
        tokio::join!(old, newer);
        assert_eq!(listed(&profile).await, left);
    }
}

#[tokio::test(start_paused = true)]
async fn discovery_repeats_only_while_the_app_is_open() {
    let open = tokio::sync::watch::Sender::new(true);
    let asked = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let count = || asked.load(std::sync::atomic::Ordering::SeqCst);
    let going = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let step = {
        let (asked, going) = (asked.clone(), going.clone());
        move || {
            asked.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            std::future::ready(going.load(std::sync::atomic::Ordering::SeqCst))
        }
    };
    let heard = tokio::sync::watch::Sender::new(None);
    let task = tokio::spawn(while_open(
        open.subscribe(),
        DISCOVERY_INTERVAL,
        heard.subscribe(),
        step,
    ));
    let after = |intervals: u32| {
        tokio::time::sleep(DISCOVERY_INTERVAL * intervals + std::time::Duration::from_secs(1))
    };

    after(2).await;
    assert_eq!(count(), 3);
    open.send_replace(false);
    after(20).await;
    assert_eq!(count(), 3);
    // Back in the app: at once, without waiting for the interval.
    open.send_replace(true);
    tokio::time::sleep(std::time::Duration::from_millis(1)).await;
    assert_eq!(count(), 4);
    // The session ended.
    going.store(false, std::sync::atomic::Ordering::SeqCst);
    after(1).await;
    assert!(task.is_finished());
}

#[tokio::test]
async fn a_read_stops_when_the_app_closes_under_it() {
    let root = Root::new();
    let profile = tokio::sync::Mutex::new(Profile::open_hosted(&root.0, PROFILE).unwrap());
    let discovery = Discovery::default();
    let open = tokio::sync::watch::Sender::new(true);
    let step = || {
        let wanted = open.subscribe();
        // The app closes while Plus answers.
        let post = |_| {
            open.send_replace(false);
            std::future::ready(spaces_page(&[GROUP], true))
        };
        let (discovery, profile) = (&discovery, &profile);
        async move {
            let read = discovery.sync(profile, post, || *wanted.borrow(), false);
            read.await;
            assert!(!discovery.take_untold());
            false
        }
    };
    let never = tokio::sync::watch::Sender::new(None);
    while_open(open.subscribe(), DISCOVERY_INTERVAL, never.subscribe(), step).await;
    assert_eq!(listed(&profile).await, 0);
}

#[tokio::test(start_paused = true)]
async fn a_change_heard_from_a_computer_is_looked_for_soon_and_a_few_times() {
    use tokio::time::{sleep, Duration, Instant};
    let start = Instant::now();
    let open = tokio::sync::watch::Sender::new(true);
    let heard = tokio::sync::watch::Sender::new(None);
    let looks = Arc::new(Mutex::new(Vec::new()));
    let step = {
        let looks = looks.clone();
        move || {
            looks.lock().unwrap().push(start.elapsed().as_millis());
            std::future::ready(true)
        }
    };
    tokio::spawn(while_open(
        open.subscribe(),
        DISCOVERY_INTERVAL,
        heard.subscribe(),
        step,
    ));
    let taken = || std::mem::take(&mut *looks.lock().unwrap());
    let near = |looks: Vec<u128>, times: &[u128]| {
        assert_eq!(looks.len(), times.len(), "{looks:?}");
        for (look, time) in looks.iter().zip(times) {
            assert!(look.abs_diff(*time) < 50, "{looks:?}");
        }
    };

    sleep(Duration::from_secs(3)).await;
    near(taken(), &[0]);
    heard.send_replace(Some(Instant::now()));
    sleep(Duration::from_secs(41)).await;
    // Then the usual times again.
    near(taken(), &[3_500, 7_000, 12_000, 17_000, 23_000, 33_000, 43_000]);

    // Many at once are one, and a stream of them never stops the usual look.
    for _ in 0..200 {
        heard.send_replace(Some(Instant::now()));
        sleep(Duration::from_millis(100)).await;
    }
    near(taken(), &[53_000, 63_000]);

    // Heard in the background: nothing until the return, then at once and as before.
    open.send_replace(false);
    sleep(Duration::from_millis(100)).await;
    taken();
    heard.send_replace(Some(Instant::now()));
    let at = start.elapsed().as_millis();
    sleep(Duration::from_secs(5)).await;
    near(taken(), &[]);
    open.send_replace(true);
    sleep(Duration::from_secs(5)).await;
    near(taken(), &[at + 5_000, at + 9_000]);
}

#[tokio::test(start_paused = true)]
async fn a_slow_look_and_a_late_session_keep_the_rest_of_the_times() {
    use tokio::time::{sleep, Duration, Instant};
    let start = Instant::now();
    let open = tokio::sync::watch::Sender::new(true);
    // Heard 6 seconds before the session opens.
    let heard = tokio::sync::watch::Sender::new(Some(start));
    sleep(Duration::from_secs(6)).await;
    let looks = Arc::new(Mutex::new(Vec::new()));
    let step = {
        let looks = looks.clone();
        move || {
            looks.lock().unwrap().push(start.elapsed().as_secs());
            // Plus takes 7 seconds to answer.
            async {
                sleep(Duration::from_secs(7)).await;
                true
            }
        }
    };
    tokio::spawn(while_open(
        open.subscribe(),
        DISCOVERY_INTERVAL,
        heard.subscribe(),
        step,
    ));
    sleep(Duration::from_secs(70)).await;
    // One time missed is made up for once, and each look waits for the last.
    let looks = looks.lock().unwrap().clone();
    assert_eq!(looks, [6, 13, 20, 30, 47, 64]);
}
