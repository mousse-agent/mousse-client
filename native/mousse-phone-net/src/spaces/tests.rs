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
            servers: vec![],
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

/// The profile-scoped ID the client gives the enrolled Group.
fn handle(config: &SpacesProfileConfig, key: &Key) -> String {
    let hash = Sha256::new()
        .chain_update(b"spaces-profile-group-v1")
        .chain_update(PROFILE)
        .chain_update(&config.server_public_key_sec1)
        .chain_update(GROUP)
        .chain_update(key.enrolled.as_bytes())
        .finalize();
    hex(&hash[..16])
}

#[test]
fn enrolled_profile_dispatches_all_five_operations_without_a_webview() {
    let root = Root::new();
    let key = Key::new();
    let config = root.config(&key);
    // A cursor at the last enrolled Group returns an empty page locally.
    let cursor = serde_json::json!({"cursor": handle(&config, &key)}).to_string();
    let profile = PhoneSpacesProfile::new(config, Box::new(key)).unwrap();
    assert_eq!(
        profile.request("groups.list".into(), cursor, 0).unwrap(),
        r#"{"groups":[]}"#
    );
    // A server that fails the pin marks its Group. The list still answers.
    let page = profile
        .request("groups.list".into(), "{}".into(), 0)
        .unwrap();
    let page: serde_json::Value = serde_json::from_str(&page).unwrap();
    assert_eq!(page["groups"][0]["unreachable"], "trust_failed");
    let channel = "01010101010101010101010101010101";
    let check = |operation, input: serde_json::Value, code| {
        assert_eq!(
            profile.request(operation, input.to_string(), 0),
            Err(failure(code)),
            "{input}"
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
    // Older messages reach the client, which wants a canonical sequence
    // and no other fields, before any network call.
    for input in [
        serde_json::json!({"groupId":"unknown","channelId":channel,"before":"00"}),
        serde_json::json!({
            "groupId": "unknown", "channelId": channel, "before": "1", "unexpected": true
        }),
    ] {
        check("groups.history".into(), input, "invalid_request");
    }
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
            " ".repeat(mousse_spaces_client::LIMIT),
            0
        ),
        Err(failure("limit"))
    );
}

#[test]
fn history_is_refused_and_closed_exactly_like_open() {
    let root = Root::new();
    let key = Key::new();
    let config = root.config(&key);
    let group = handle(&config, &key);
    let profile = PhoneSpacesProfile::new(config, Box::new(key)).unwrap();
    let channel = "01010101010101010101010101010101";
    let ask = |group: &str| {
        let open = profile.request(
            "groups.open".into(),
            serde_json::json!({"groupId":group,"channelId":channel}).to_string(),
            0,
        );
        let history = profile.request(
            "groups.history".into(),
            serde_json::json!({"groupId":group,"channelId":channel,"before":"1"}).to_string(),
            0,
        );
        (open, history)
    };
    // A Group this phone is not in, and the enrolled one, whose server
    // fails the pin.
    for (group, code) in [
        ("unknown", "access_denied"),
        (group.as_str(), "trust_failed"),
    ] {
        assert_eq!(ask(group), (Err(failure(code)), Err(failure(code))));
    }
    {
        // Older pages have a worker of their own, next to one other request.
        let _held = super::acquire(&profile.busy).unwrap();
        assert_eq!(
            ask(&group),
            (Err(failure("busy")), Err(failure("trust_failed")))
        );
    }
    profile.shutdown().unwrap();
    assert_eq!(
        ask(&group),
        (Err(failure("closed")), Err(failure("closed")))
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
        let _held = super::acquire(&profile.busy).unwrap();
        assert_eq!(
            profile.request("groups.list".into(), "{}".into(), 0),
            Err(failure("busy"))
        );
        assert_eq!(profile.shutdown(), Err(failure("busy")));
    }
    profile.shutdown().unwrap();
    profile.shutdown().unwrap();
    assert_eq!(
        profile.request("groups.list".into(), "{}".into(), 0),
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
            r#"{"operationId":"never-started"}"#.into(),
            0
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
    assert_eq!(
        store.deleted.lock().unwrap().as_slice(),
        std::slice::from_ref(&alias)
    );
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

    // A cursor given before ends the list too, also when its page brought a new Group.
    let again = encode(&Value::Map(vec![
        (
            1,
            Value::Array(vec![Value::Map(vec![
                (1, Value::Bytes(s2.to_vec())),
                (2, Value::Text("active".into())),
            ])]),
        ),
        (2, Value::Bytes(s1.to_vec())),
    ]));
    let calls = std::cell::Cell::new(0usize);
    let (rows, cursor_complete) = rt
        .block_on(fetch_discovered_spaces(
            |_| {
                let n = calls.get();
                calls.set(n + 1);
                let reply = if n == 0 { page1.clone() } else { again.clone() };
                async move { Some((200, reply)) }
            },
            || true,
        ))
        .unwrap();
    assert!(!cursor_complete);
    assert_eq!((calls.get(), rows.len()), (2, 2));

    // Link change cancels discovery immediately.
    let aborted = rt.block_on(fetch_discovered_spaces(
        |_| async { Some((200, page1.clone())) },
        || false,
    ));
    assert!(aborted.is_none());
}

/// Plus's list as `pages` full pages of new Groups, each but the last naming the next. `same`: every page lists the
/// same Groups. `empty`: pages list none.
fn discovery_server(page: usize, pages: usize, same: bool, empty: bool) -> Vec<u8> {
    use mousse_net_core::cbor::{encode, Value};
    let id = |n: usize| -> Id {
        let mut id = [0u8; 16];
        id[..8].copy_from_slice(&(n as u64).to_be_bytes());
        id
    };
    let first = if same {
        0
    } else {
        page * DISCOVERY_PAGE_LIMIT as usize
    };
    let rows = if empty {
        0
    } else {
        DISCOVERY_PAGE_LIMIT as usize
    };
    let mut fields = vec![(
        1,
        Value::Array(
            (first..first + rows)
                .map(|n| {
                    Value::Map(vec![
                        (1, Value::Bytes(id(n).to_vec())),
                        (2, Value::Text("active".into())),
                    ])
                })
                .collect(),
        ),
    )];
    if page + 1 < pages {
        // The cursor is new each page, whatever the rows.
        fields.push((2, Value::Bytes(id(1 << 40 | page).to_vec())));
    }
    fields.push((3, Value::Uint(1)));
    encode(&Value::Map(fields))
}

#[test]
fn discovery_reads_every_page_past_the_old_cap_and_stops_a_server_that_goes_round() {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let list = |pages: usize, same: bool, empty: bool| {
        let calls = std::cell::Cell::new(0usize);
        let (rows, complete) = rt
            .block_on(fetch_discovered_spaces(
                |_| {
                    let n = calls.get();
                    calls.set(n + 1);
                    let reply = discovery_server(n, pages, same, empty);
                    async move { Some((200, reply)) }
                },
                || true,
            ))
            .unwrap();
        (rows, complete, calls.get())
    };

    // The phone stopped after 32 pages of 64 (2048 Groups) before, and called the list not whole.
    let (rows, complete, calls) = list(100, false, false);
    assert!(complete);
    assert_eq!(calls, 100);
    assert_eq!(rows.len(), 100 * DISCOVERY_PAGE_LIMIT as usize);
    let unique: std::collections::HashSet<_> = rows.iter().map(|r| r.space_id).collect();
    assert_eq!(unique.len(), rows.len());
    let sync: serde_json::Value =
        serde_json::from_str(&discovery_sync_payload(&rows, complete)).unwrap();
    assert_eq!(sync["spaces"].as_array().unwrap().len(), 6400);

    // New cursors that bring nothing new end the list at once, as not whole.
    let (_, complete, calls) = list(usize::MAX, true, false);
    assert!(!complete);
    assert_eq!(calls, 2);
    let (_, complete, calls) = list(usize::MAX, false, true);
    assert!(!complete);
    assert_eq!(calls, 1);

    // A sign-in that changes midway ends the read, past where the cap was too.
    let calls = std::cell::Cell::new(0usize);
    let aborted = rt.block_on(fetch_discovered_spaces(
        |_| {
            let n = calls.get();
            calls.set(n + 1);
            let reply = discovery_server(n, usize::MAX, false, false);
            async move { Some((200, reply)) }
        },
        || calls.get() < 40,
    ));
    assert!(aborted.is_none());
    assert_eq!(calls.get(), 40);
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
    for flag in [
        None,
        Some(Value::Uint(0)),
        Some(Value::Uint(2)),
        Some(Value::Text("1".into())),
    ] {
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
    let listed = rt.block_on(profile.request(Operation::List, "{}")).unwrap();
    let entries = listed["groups"].as_array().unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["discovered"], true);
    assert_eq!(entries[0]["name"], format!("Group {}", &space_hex[..6]));

    rt.block_on(profile.request(Operation::HostedClear, "{}"))
        .unwrap();
    let after = rt.block_on(profile.request(Operation::List, "{}")).unwrap();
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

async fn listed(profile: &Turns<Profile>) -> usize {
    let mut profile = profile.lock().await;
    let page = profile.request(Operation::List, "{}").await.unwrap();
    page["groups"].as_array().unwrap().len()
}

#[tokio::test]
async fn discovery_tells_of_a_group_made_elsewhere_once() {
    let root = Root::new();
    let profile = Turns::new(Profile::open_hosted(&root.0, PROFILE).unwrap());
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
        let profile = Turns::new(Profile::open_hosted(&root.0, PROFILE).unwrap());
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

/// The account's Groups as Plus has them, and the loop that follows them.
struct Followed {
    open: tokio::sync::watch::Sender<bool>,
    network: tokio::sync::watch::Sender<()>,
    session: Option<tokio::sync::watch::Sender<()>>,
    /// The streams the loop started, and how many of them are up now.
    streams:
        Arc<Mutex<Vec<tokio::sync::mpsc::UnboundedSender<mousse_plus_client::GroupsStreamEvent>>>>,
    up: Arc<std::sync::atomic::AtomicUsize>,
    plus: Arc<Plus>,
    discovery: Arc<Discovery>,
    profile: Arc<Turns<Profile>>,
    connected: Arc<std::sync::atomic::AtomicUsize>,
    task: tokio::task::JoinHandle<()>,
    _root: Root,
}

#[derive(Default)]
struct Plus {
    answer: Mutex<Option<(u16, Vec<u8>)>>,
    /// Requests to `/v1/spaces/list`.
    asked: std::sync::atomic::AtomicUsize,
    /// How long an answer takes.
    takes: Mutex<tokio::time::Duration>,
}

impl Plus {
    fn has(&self, spaces: &[Id]) {
        *self.answer.lock().unwrap() = spaces_page(spaces, true);
    }

    fn list(
        self: &Arc<Self>,
    ) -> impl FnMut(Vec<u8>) -> futures_util::future::BoxFuture<'static, Option<(u16, Vec<u8>)>>
    {
        let plus = self.clone();
        move |_| {
            let plus = plus.clone();
            Box::pin(async move {
                plus.asked.fetch_add(1, SeqCst);
                let (answer, takes) = (
                    plus.answer.lock().unwrap().clone(),
                    *plus.takes.lock().unwrap(),
                );
                tokio::time::sleep(takes).await;
                answer
            })
        }
    }

    fn asked(&self) -> usize {
        self.asked.load(SeqCst)
    }
}

use std::sync::atomic::Ordering::SeqCst;

/// A stream counts as up until it is dropped.
struct Up(Arc<std::sync::atomic::AtomicUsize>);
impl Drop for Up {
    fn drop(&mut self) {
        self.0.fetch_sub(1, SeqCst);
    }
}

impl Followed {
    fn start(spaces: &[Id]) -> Self {
        let root = Root::new();
        let profile = Arc::new(Turns::new(Profile::open_hosted(&root.0, PROFILE).unwrap()));
        let plus = Arc::new(Plus::default());
        plus.has(spaces);
        let discovery = Arc::new(Discovery::default());
        let open = tokio::sync::watch::Sender::new(true);
        let network = tokio::sync::watch::Sender::new(());
        let session = tokio::sync::watch::Sender::new(());
        let streams = Arc::new(Mutex::new(Vec::new()));
        let up = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let connected = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let signals = follow::Signals {
            open: open.subscribe(),
            network: network.subscribe(),
            session: session.subscribe(),
        };
        let connect = {
            let (streams, up) = (streams.clone(), up.clone());
            move |events| {
                streams.lock().unwrap().push(events);
                up.fetch_add(1, SeqCst);
                Some(Up(up.clone()))
            }
        };
        let list = {
            let (plus, discovery, profile) = (plus.clone(), discovery.clone(), profile.clone());
            let open = open.subscribe();
            move || {
                let (post, discovery, profile) = (plus.list(), discovery.clone(), profile.clone());
                let open = open.clone();
                async move {
                    discovery
                        .sync(&profile, post, || *open.borrow(), false)
                        .await
                }
            }
        };
        let task = {
            let (marks, connected) = (discovery.marks.clone(), connected.clone());
            tokio::spawn(async move {
                let told = || {
                    connected.fetch_add(1, SeqCst);
                };
                follow::follow(signals, &marks, connect, list, told).await;
            })
        };
        let session = Some(session);
        Self {
            open,
            network,
            session,
            streams,
            up,
            plus,
            discovery,
            profile,
            connected,
            task,
            _root: root,
        }
    }

    async fn says(&self, state: mousse_plus_client::GroupsStreamState, seq: Option<u64>) {
        settle().await;
        let _ = self
            .streams
            .lock()
            .unwrap()
            .last()
            .unwrap()
            .send(mousse_plus_client::GroupsStreamEvent { state, seq });
        settle().await;
    }

    /// Plus says that the account's Groups are at `seq`.
    async fn at(&self, seq: u64) {
        self.says(mousse_plus_client::GroupsStreamState::Connected, Some(seq))
            .await;
    }

    fn streams(&self) -> (usize, usize) {
        (self.streams.lock().unwrap().len(), self.up.load(SeqCst))
    }
}

async fn settle() {
    tokio::time::sleep(tokio::time::Duration::from_millis(1)).await;
}

const LONG: tokio::time::Duration = tokio::time::Duration::from_secs(600);

#[tokio::test(start_paused = true)]
async fn an_open_app_asks_for_groups_only_when_plus_tells_of_a_change() {
    let phone = Followed::start(&[GROUP]);
    phone.at(5).await;
    assert_eq!((phone.plus.asked(), listed(&phone.profile).await), (1, 1));
    tokio::time::sleep(LONG).await;
    assert_eq!((phone.plus.asked(), phone.streams()), (1, (1, 1)));

    // Made on another device: one read, and it is there.
    phone.plus.has(&[GROUP, [7; 16]]);
    // Whoever tells the app of it also wakes a watch that waits.
    let mut word = phone.discovery.word.subscribe();
    assert!(phone.discovery.take_untold());
    assert!(word.has_changed().unwrap());
    word.mark_unchanged();
    assert!(!phone.discovery.take_untold());
    assert!(!word.has_changed().unwrap());
    phone.at(6).await;
    assert_eq!((phone.plus.asked(), listed(&phone.profile).await), (2, 2));
    assert!(phone.discovery.take_untold());
    // A list of the app needs no other read while nothing was told since.
    assert!(phone.discovery.marks.current());
    tokio::time::sleep(LONG).await;
    assert_eq!(phone.plus.asked(), 2);
}

#[tokio::test(start_paused = true)]
async fn changes_told_during_a_read_lead_to_one_more() {
    let phone = Followed::start(&[GROUP]);
    *phone.plus.takes.lock().unwrap() = tokio::time::Duration::from_secs(2);
    phone.at(5).await;
    phone.plus.has(&[GROUP, [7; 16]]);
    for seq in 6..=9 {
        phone.at(seq).await;
    }
    assert_eq!(phone.plus.asked(), 1);
    assert!(!phone.discovery.marks.current());
    tokio::time::sleep(LONG).await;
    assert_eq!((phone.plus.asked(), listed(&phone.profile).await), (2, 2));
}

#[tokio::test(start_paused = true)]
async fn the_background_has_no_stream_and_the_return_reads_only_what_was_missed() {
    let mut phone = Followed::start(&[GROUP]);
    phone.at(5).await;
    phone.open.send_replace(false);
    tokio::time::sleep(LONG).await;
    assert_eq!((phone.plus.asked(), phone.streams()), (1, (1, 0)));
    assert!(!phone.discovery.marks.current());

    // Nothing changed meanwhile: a new stream, and no read.
    phone.open.send_replace(true);
    phone.at(5).await;
    assert_eq!((phone.plus.asked(), phone.streams()), (1, (2, 1)));

    phone.open.send_replace(false);
    settle().await;
    phone.plus.has(&[GROUP, [7; 16]]);
    phone.open.send_replace(true);
    phone.at(8).await;
    assert_eq!((phone.plus.asked(), listed(&phone.profile).await), (2, 2));

    // Left during a read: the stream ends at once, and its answer is not
    // taken, so the return owes it.
    *phone.plus.takes.lock().unwrap() = tokio::time::Duration::from_secs(2);
    phone.plus.has(&[]);
    phone.at(9).await;
    phone.open.send_replace(false);
    settle().await;
    assert_eq!(phone.streams(), (3, 0));
    tokio::time::sleep(LONG).await;
    assert_eq!(listed(&phone.profile).await, 2);
    phone.open.send_replace(true);
    phone.at(9).await;
    tokio::time::sleep(LONG).await;
    assert_eq!((phone.plus.asked(), listed(&phone.profile).await), (4, 0));

    // Another network: the old stream may be dead without a word.
    phone.network.send_modify(|_| {});
    phone.at(9).await;
    assert_eq!((phone.plus.asked(), phone.streams()), (4, (5, 1)));
    assert_eq!(phone.connected.load(SeqCst), 5);

    // The session ended: so does its stream, with nothing to wait for.
    drop(phone.session.take());
    settle().await;
    assert!(phone.task.is_finished());
    assert_eq!(phone.streams(), (5, 0));
}

#[tokio::test(start_paused = true)]
async fn a_failed_read_stays_owed_and_no_timer_tries_it() {
    use mousse_plus_client::GroupsStreamState::{Connecting, Disconnected};
    let phone = Followed::start(&[GROUP]);
    *phone.plus.answer.lock().unwrap() = None;
    phone.at(5).await;
    tokio::time::sleep(LONG).await;
    assert_eq!((phone.plus.asked(), listed(&phone.profile).await), (1, 0));
    assert!(!phone.discovery.marks.current());

    // While it is down nothing asks. Up again with the same number, it does.
    phone.says(Disconnected, None).await;
    phone.says(Connecting, None).await;
    phone.plus.has(&[GROUP]);
    tokio::time::sleep(LONG).await;
    assert_eq!(phone.plus.asked(), 1);
    phone.at(5).await;
    assert_eq!((phone.plus.asked(), listed(&phone.profile).await), (2, 1));
    // Down, the app's own lists ask Plus again.
    phone.says(Disconnected, None).await;
    assert!(!phone.discovery.marks.current());
}

#[tokio::test(start_paused = true)]
async fn without_a_stream_plus_is_asked_once_each_time_the_app_opens() {
    use mousse_plus_client::GroupsStreamState::{Connecting, Disconnected, Unsupported};
    // An older Plus, and a network that lets no stream through.
    for none in [Unsupported, Disconnected] {
        let phone = Followed::start(&[GROUP]);
        phone.says(Connecting, None).await;
        phone.says(none, None).await;
        phone.says(Connecting, None).await;
        phone.says(none, None).await;
        tokio::time::sleep(LONG).await;
        assert_eq!((phone.plus.asked(), listed(&phone.profile).await), (1, 1));
        // Never sure to have the newest: the app's own lists ask too.
        assert!(!phone.discovery.marks.current());
        phone.open.send_replace(false);
        settle().await;
        phone.open.send_replace(true);
        phone.says(none, None).await;
        tokio::time::sleep(LONG).await;
        assert_eq!(phone.plus.asked(), 2);
    }
}

#[tokio::test(start_paused = true)]
async fn a_return_too_quick_to_notice_starts_a_new_stream() {
    let phone = Followed::start(&[GROUP]);
    phone.at(5).await;
    // Both before the loop runs again: it only ever sees "in front".
    phone.open.send_replace(false);
    phone.open.send_replace(true);
    settle().await;
    assert_eq!(phone.streams(), (2, 1));
    // The app lists on its return. The stream is about to say what it missed.
    assert!(phone.discovery.marks.current());
    phone.at(5).await;
    assert_eq!(phone.plus.asked(), 1);
    // The same during a read.
    *phone.plus.takes.lock().unwrap() = tokio::time::Duration::from_secs(2);
    phone.at(6).await;
    phone.open.send_replace(false);
    phone.open.send_replace(true);
    settle().await;
    assert_eq!(phone.streams(), (2, 0));
    tokio::time::sleep(tokio::time::Duration::from_secs(3)).await;
    assert_eq!((phone.streams(), phone.plus.asked()), ((3, 1), 2));
}

#[tokio::test(start_paused = true)]
async fn a_change_told_of_right_before_the_stream_breaks_is_read() {
    use mousse_plus_client::{
        GroupsStreamEvent,
        GroupsStreamState::{Connected, Disconnected},
    };
    let phone = Followed::start(&[GROUP]);
    *phone.plus.takes.lock().unwrap() = tokio::time::Duration::from_secs(2);
    phone.at(5).await;
    phone.plus.has(&[GROUP, [7; 16]]);
    for event in [
        GroupsStreamEvent {
            state: Connected,
            seq: Some(6),
        },
        GroupsStreamEvent {
            state: Disconnected,
            seq: None,
        },
    ] {
        phone
            .streams
            .lock()
            .unwrap()
            .last()
            .unwrap()
            .send(event)
            .unwrap();
    }
    tokio::time::sleep(LONG).await;
    assert_eq!((phone.plus.asked(), listed(&phone.profile).await), (2, 2));
    assert!(!phone.discovery.marks.current());
}

#[tokio::test(start_paused = true)]
async fn a_list_that_stopped_early_is_not_taken_for_all() {
    use mousse_net_core::cbor::{encode, Value};
    let phone = Followed::start(&[GROUP]);
    // Each page names the same next one.
    let page = Value::Map(vec![
        (1, Value::Array(vec![])),
        (2, Value::Bytes(GROUP.to_vec())),
        (3, Value::Uint(1)),
    ]);
    *phone.plus.answer.lock().unwrap() = Some((200, encode(&page)));
    phone.at(5).await;
    assert!(!phone.discovery.marks.current());
    let asked = phone.plus.asked();
    phone.plus.has(&[GROUP]);
    phone.network.send_modify(|_| {});
    phone.at(5).await;
    assert_eq!(
        (phone.plus.asked(), listed(&phone.profile).await),
        (asked + 1, 1)
    );
    assert!(phone.discovery.marks.current());
}

#[tokio::test(start_paused = true)]
async fn group_sync_turned_off_during_a_read_wins_over_its_answer() {
    let phone = Followed::start(&[GROUP]);
    phone.at(5).await;
    // A list of the app is on its way with the answer from before.
    *phone.plus.takes.lock().unwrap() = tokio::time::Duration::from_secs(9);
    let app = {
        let (discovery, profile, post) = (
            phone.discovery.clone(),
            phone.profile.clone(),
            phone.plus.list(),
        );
        tokio::spawn(async move { discovery.sync(&profile, post, || true, true).await })
    };
    settle().await;
    *phone.plus.takes.lock().unwrap() = tokio::time::Duration::ZERO;
    *phone.plus.answer.lock().unwrap() = spaces_page(&[GROUP], false);
    phone.at(6).await;
    assert_eq!(listed(&phone.profile).await, 0);
    app.await.unwrap();
    assert_eq!(listed(&phone.profile).await, 0);
    assert!(phone.discovery.marks.current());
}

#[tokio::test]
async fn a_read_stops_when_the_app_closes_under_it() {
    let root = Root::new();
    let profile = Turns::new(Profile::open_hosted(&root.0, PROFILE).unwrap());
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
        }
    };
    step().await;
    assert_eq!(listed(&profile).await, 0);
}

/// A read that waits for another request must not mark as read what comes
/// after the person left.
#[tokio::test]
async fn a_channel_is_not_opened_once_the_app_left_the_front() {
    let front = tokio::sync::watch::Sender::new(true);
    let (profile, read) = (tokio::sync::Mutex::new(()), std::cell::Cell::new(0));
    let open = || {
        while_in_front(front.subscribe(), async {
            let _profile = profile.lock().await;
            read.set(read.get() + 1);
            Ok(())
        })
    };
    open().await.unwrap();
    assert_eq!(read.get(), 1);

    let busy = profile.lock().await;
    let mut waits = std::pin::pin!(open());
    assert!(one_step(waits.as_mut()).await.is_none());
    // Both at once: the app leaves, and the request before is done.
    front.send_replace(false);
    drop(busy);
    assert!(waits.await.is_err());
    assert!(open().await.is_err());
    assert_eq!(read.get(), 1);

    front.send_replace(true);
    open().await.unwrap();
    assert_eq!(read.get(), 2);
}

/// One step of `work`: its answer, or none yet.
async fn one_step<F: std::future::Future>(mut work: std::pin::Pin<&mut F>) -> Option<F::Output> {
    std::future::poll_fn(|cx| {
        std::task::Poll::Ready(match work.as_mut().poll(cx) {
            std::task::Poll::Ready(answer) => Some(answer),
            std::task::Poll::Pending => None,
        })
    })
    .await
}

// Groups deleted on another device, or left, must not stay listed as Groups of the account this phone
// has not opened. Plus's whole list says which Groups are the account's; nothing else drops one.

fn plus_page(rows: &[([u8; 16], &str)], next: Option<[u8; 16]>, enrollment: bool) -> Vec<u8> {
    use mousse_net_core::cbor::{encode, Value};
    let rows = rows
        .iter()
        .map(|(space, state)| {
            Value::Map(vec![
                (1, Value::Bytes(space.to_vec())),
                (2, Value::Text((*state).into())),
                (3, Value::Text("member".into())),
            ])
        })
        .collect();
    let mut map = vec![(1, Value::Array(rows))];
    if let Some(next) = next {
        map.push((2, Value::Bytes(next.to_vec())));
    }
    if enrollment {
        map.push((3, Value::Uint(1)));
    }
    encode(&Value::Map(map))
}

/// Plus answers each read with these pages in turn; `None` is a read that fails.
fn read_with(discovery: &Discovery, profile: &Turns<Profile>, pages: Vec<Option<Vec<u8>>>) {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let pages = std::cell::RefCell::new(pages.into_iter());
    rt.block_on(discovery.sync(
        profile,
        |_body| {
            let next = pages.borrow_mut().next().flatten();
            async move { next.map(|reply| (200, reply)) }
        },
        || true,
        true,
    ));
}

fn listed_ids(discovery: &Discovery) -> Option<Vec<String>> {
    let listed = discovery.listed.lock().unwrap();
    listed.ids.as_ref().map(|ids| {
        let mut ids: Vec<String> = ids.iter().cloned().collect();
        ids.sort();
        ids
    })
}

fn discovered(space: [u8; 16]) -> serde_json::Value {
    serde_json::json!({ "groupId": hex(&space), "spaceId": hex(&space), "name": "Unnamed", "discovered": true, "channels": [] })
}

fn shown(discovery: &Discovery, groups: Vec<serde_json::Value>) -> Vec<serde_json::Value> {
    let mut page = serde_json::json!({ "groups": groups });
    discovery.drop_gone(&mut page);
    page["groups"].as_array().unwrap().clone()
}

const KEPT: [u8; 16] = [0x41; 16];
const DELETED: [u8; 16] = [0x42; 16];

#[test]
fn a_group_plus_no_longer_lists_whole_leaves_the_list_and_nothing_else_does() {
    let root = Root::new();
    let profile = Turns::new(Profile::open_hosted(&root.0, PROFILE).unwrap());
    let discovery = Discovery::at(&root.0);
    // No whole list yet (first start, offline): nothing is dropped.
    assert_eq!(listed_ids(&discovery), None);
    assert_eq!(
        shown(&discovery, vec![discovered(KEPT), discovered(DELETED)]).len(),
        2
    );

    read_with(
        &discovery,
        &profile,
        vec![Some(plus_page(
            &[(KEPT, "active"), (DELETED, "deleted")],
            None,
            true,
        ))],
    );
    assert_eq!(listed_ids(&discovery), Some(vec![hex(&KEPT)]));
    let enrolled =
        serde_json::json!({ "groupId": "g", "name": "Atlas", "revision": "3", "channels": [] });
    // Not opened here and not reachable right now: no `discovered`, so never dropped.
    let unreachable = serde_json::json!({ "groupId": "u", "spaceId": hex(&DELETED), "name": "Beta", "unreachable": "unavailable", "channels": [] });
    let left = shown(
        &discovery,
        vec![
            enrolled.clone(),
            unreachable.clone(),
            discovered(KEPT),
            discovered(DELETED),
        ],
    );
    assert_eq!(left, vec![enrolled, unreachable, discovered(KEPT)]);
    // Upper-case IDs compare the same.
    let mut upper = discovered(KEPT);
    upper["spaceId"] = serde_json::json!(hex(&KEPT).to_uppercase());
    assert_eq!(shown(&discovery, vec![upper]).len(), 1);
}

#[test]
fn a_list_that_is_not_whole_or_failed_or_says_nothing_drops_nothing() {
    let root = Root::new();
    let profile = Turns::new(Profile::open_hosted(&root.0, PROFILE).unwrap());
    let discovery = Discovery::at(&root.0);
    read_with(
        &discovery,
        &profile,
        vec![Some(plus_page(
            &[(KEPT, "active"), (DELETED, "active")],
            None,
            true,
        ))],
    );
    let both = Some({
        let mut ids = vec![hex(&KEPT), hex(&DELETED)];
        ids.sort();
        ids
    });
    assert_eq!(listed_ids(&discovery), both);
    // The second page fails: the read changes nothing.
    read_with(
        &discovery,
        &profile,
        vec![Some(plus_page(&[(KEPT, "active")], Some(KEPT), true)), None],
    );
    assert_eq!(listed_ids(&discovery), both);
    // Plus repeats a cursor: the list stops early and is not whole.
    let looping = plus_page(&[(KEPT, "active")], Some(KEPT), true);
    read_with(
        &discovery,
        &profile,
        vec![Some(looping.clone()), Some(looping.clone()), Some(looping)],
    );
    assert_eq!(listed_ids(&discovery), both);
    // Offline: the first page fails.
    read_with(&discovery, &profile, vec![None]);
    assert_eq!(listed_ids(&discovery), both);
    // New-device enrollment off: Plus lists nothing, which says nothing of the Groups opened here.
    read_with(
        &discovery,
        &profile,
        vec![Some(plus_page(&[], None, false))],
    );
    assert_eq!(listed_ids(&discovery), both);
    assert_eq!(
        shown(&discovery, vec![discovered(KEPT), discovered(DELETED)]).len(),
        2
    );
}

#[test]
fn what_plus_listed_whole_outlives_a_relaunch_but_not_the_sign_in() {
    let root = Root::new();
    let profile = Turns::new(Profile::open_hosted(&root.0, PROFILE).unwrap());
    let discovery = Discovery::at(&root.0);
    read_with(
        &discovery,
        &profile,
        vec![Some(plus_page(&[(KEPT, "active")], None, true))],
    );
    assert!(root.0.join(LISTED_FILE).exists());
    // Relaunched, offline: the deletion seen before still applies, with no read.
    let relaunched = Discovery::at(&root.0);
    assert_eq!(listed_ids(&relaunched), Some(vec![hex(&KEPT)]));
    assert_eq!(
        shown(&relaunched, vec![discovered(KEPT), discovered(DELETED)]),
        vec![discovered(KEPT)]
    );
    // Another sign-in has its own folder, and starts with nothing.
    let other = Root::new();
    assert_eq!(listed_ids(&Discovery::at(&other.0)), None);
    // Sign-out closes the profile and removes the folder, and what was listed goes with it.
    drop(profile);
    std::fs::remove_dir_all(&root.0).unwrap();
    std::fs::create_dir(&root.0).unwrap();
    assert_eq!(listed_ids(&Discovery::at(&root.0)), None);
    // A damaged file counts as nothing listed.
    std::fs::write(root.0.join(LISTED_FILE), b"not json").unwrap();
    assert_eq!(listed_ids(&Discovery::at(&root.0)), None);
}

#[test]
fn a_group_joined_again_or_made_anew_shows_again() {
    let root = Root::new();
    let profile = Turns::new(Profile::open_hosted(&root.0, PROFILE).unwrap());
    let discovery = Discovery::at(&root.0);
    read_with(
        &discovery,
        &profile,
        vec![Some(plus_page(&[(KEPT, "active")], None, true))],
    );
    assert!(shown(&discovery, vec![discovered(DELETED)]).is_empty());
    // Joined again (Plus lists it again), and one made anew with the same name (a new Space).
    let anew = [0x43; 16];
    read_with(
        &discovery,
        &profile,
        vec![
            Some(plus_page(
                &[(KEPT, "active"), (DELETED, "active")],
                Some(DELETED),
                true,
            )),
            Some(plus_page(&[(anew, "active")], None, true)),
        ],
    );
    assert_eq!(
        shown(&discovery, vec![discovered(DELETED), discovered(anew)]).len(),
        2
    );
    assert_eq!(listed_ids(&Discovery::at(&root.0)).unwrap().len(), 3);
}

#[test]
fn the_first_whole_list_that_drops_a_group_tells_the_open_list() {
    let root = Root::new();
    let profile = Turns::new(Profile::open_hosted(&root.0, PROFILE).unwrap());
    // Started offline: nothing is left out, and nothing told.
    let discovery = Discovery::at(&root.0);
    // Back online, the account left its only Group: Plus lists none. The core keeps the row of a Group
    // opened here and saves nothing new, but the list must still be told.
    read_with(&discovery, &profile, vec![Some(plus_page(&[], None, true))]);
    assert_eq!(listed_ids(&discovery), Some(vec![]));
    assert!(discovery.take_untold());
    assert!(shown(&discovery, vec![discovered(DELETED)]).is_empty());
    // The same answer again tells nothing more.
    read_with(&discovery, &profile, vec![Some(plus_page(&[], None, true))]);
    assert!(!discovery.take_untold());
}

#[test]
fn a_partial_list_adds_the_groups_it_has_and_takes_none_away() {
    let root = Root::new();
    let profile = Turns::new(Profile::open_hosted(&root.0, PROFILE).unwrap());
    let discovery = Discovery::at(&root.0);
    read_with(
        &discovery,
        &profile,
        vec![Some(plus_page(&[(KEPT, "active")], None, true))],
    );
    let _ = discovery.take_untold();
    // A Group joined since shows up in a read that stops early: it is the account's, so it shows.
    let joined = [0x44; 16];
    let looping = plus_page(&[(joined, "active")], Some(joined), true);
    read_with(
        &discovery,
        &profile,
        vec![Some(looping.clone()), Some(looping)],
    );
    assert_eq!(
        shown(&discovery, vec![discovered(KEPT), discovered(joined)]).len(),
        2
    );
    assert!(discovery.take_untold());
    // Only a whole list takes one away.
    read_with(
        &discovery,
        &profile,
        vec![Some(plus_page(&[(KEPT, "active")], None, true))],
    );
    assert_eq!(
        shown(&discovery, vec![discovered(KEPT), discovered(joined)]),
        vec![discovered(KEPT)]
    );
}

#[test]
fn a_list_that_could_not_be_kept_on_disk_is_kept_with_the_next_read() {
    let root = Root::new();
    let profile = Turns::new(Profile::open_hosted(&root.0, PROFILE).unwrap());
    let discovery = Discovery::at(&root.0);
    // Something in the way of the file: the list holds in memory but not on disk.
    std::fs::create_dir(root.0.join(LISTED_FILE)).unwrap();
    read_with(
        &discovery,
        &profile,
        vec![Some(plus_page(&[(KEPT, "active")], None, true))],
    );
    assert_eq!(
        shown(&discovery, vec![discovered(KEPT), discovered(DELETED)]).len(),
        1
    );
    assert_eq!(listed_ids(&Discovery::at(&root.0)), None);
    // Storage is back: the same answer is written this time, so an offline relaunch has it.
    std::fs::remove_dir(root.0.join(LISTED_FILE)).unwrap();
    read_with(
        &discovery,
        &profile,
        vec![Some(plus_page(&[(KEPT, "active")], None, true))],
    );
    assert_eq!(listed_ids(&Discovery::at(&root.0)), Some(vec![hex(&KEPT)]));
}

/// A phone adds itself to its member and manages that member's devices. A
/// device change is a write, so the app waits for its outcome.
#[test]
fn a_profile_offers_its_member_devices_and_waits_for_their_changes() {
    assert!(offered(Operation::Devices));
    assert!(!bounded(Operation::Devices));
}

/// To read messages, and to say how far one read, is a read. What a person does with a message is a write, so the app
/// waits for its outcome.
#[test]
fn a_profile_offers_what_people_do_with_a_message_and_waits_for_each_change() {
    assert!(offered(Operation::MessagesGet) && bounded(Operation::MessagesGet) && is_hosted_read("groups.messages.get"));
    assert!(offered(Operation::MessagesRead) && bounded(Operation::MessagesRead) && hosted_offered("groups.messages.read"));
    for (op, name) in [
        (Operation::React, "groups.react"),
        (Operation::MessagesEdit, "groups.messages.edit"),
        (Operation::MessagesRemove, "groups.messages.remove"),
        (Operation::MessagesAnswer, "groups.messages.answer"),
    ] {
        assert!(offered(op) && hosted_offered(name));
        assert!(!bounded(op) && !is_hosted_read(name));
    }
}

/// People send and open files from the phone. A piece read is a read; an upload is a write, a piece at a time.
#[test]
fn a_profile_offers_files_and_waits_for_each_piece_sent() {
    assert!(offered(Operation::FilesRead) && bounded(Operation::FilesRead) && is_hosted_read("groups.files.read"));
    for (op, name) in [(Operation::FilesBegin, "groups.files.begin"), (Operation::FilesPart, "groups.files.part")] {
        assert!(offered(op) && hosted_offered(name));
        assert!(!bounded(op) && !is_hosted_read(name));
    }
}

/// People have pictures. One's own is a write, so the app waits for its outcome.
#[test]
fn a_profile_offers_pictures_and_waits_for_a_change_of_ones_own() {
    for (op, name) in [(Operation::PictureRead, "groups.picture.read"), (Operation::PictureSet, "groups.picture.set")] {
        assert!(offered(op) && hosted_offered(name));
    }
    assert!(!bounded(Operation::PictureSet) && !is_hosted_read("groups.picture.set"));
}

/// The app offers what one does with a message only with a client that has it.
#[test]
fn the_app_is_told_what_the_embedded_client_does_with_a_message() {
    assert_eq!(built_names(&["groups.features"], &["groups.list", LIMITS], false), ["groups.features", LIMITS]);
    let built = permission_methods();
    assert!(MESSAGE_METHODS.iter().all(|name| built.iter().any(|built| built == name)));
}

/// A clean phone adds the private servers it uses, each confirmed by the person.
#[test]
fn a_profile_offers_adding_a_confirmed_server() {
    for op in [Operation::ServerReview, Operation::ServerTrust] {
        assert!(offered(op), "{op:?}");
        assert!(!bounded(op), "{op:?}");
    }
}

/// A clean phone opens with no server, from its root and profile ID alone,
/// and opens again from the same two; any other ID length is refused.
#[test]
fn a_local_profile_opens_with_no_server_and_reopens() {
    let root = Root::new();
    let path = root.0.to_string_lossy().into_owned();
    for bad in [vec![7; 15], vec![7; 17], Vec::new()] {
        assert!(matches!(
            PhoneSpacesProfile::local(path.clone(), bad, Box::new(Key::new())),
            Err(e) if e == failure("invalid_request")
        ));
    }
    let open = || PhoneSpacesProfile::local(path.clone(), vec![7; 16], Box::new(Key::new()));
    let profile = open().unwrap();
    assert!(profile
        .request("groups.list".into(), "{}".into(), 0)
        .is_ok());
    profile.shutdown().unwrap();
    let again = open().unwrap();
    assert!(again.request("groups.list".into(), "{}".into(), 0).is_ok());
    again.shutdown().unwrap();
}

#[test]
fn the_app_is_told_of_lifted_caps_only_when_the_embedded_client_says_so() {
    let permission = ["groups.features", "groups.audience"];
    assert_eq!(
        built_names(&permission, &["groups.list", "groups.reply.parts"], false),
        ["groups.features", "groups.audience"]
    );
    assert_eq!(
        built_names(&permission, &["groups.list", LIMITS], false),
        ["groups.features", "groups.audience", "groups.limits"]
    );
    // Names of an earlier draft count for nothing.
    assert_eq!(
        built_names(&permission, &["groups.unbounded", "groups.long-body"], false),
        ["groups.features", "groups.audience"]
    );
    // The client pinned now lifts its caps toward a server that echoes them: the app is told, once.
    assert_eq!(permission_methods().iter().filter(|name| *name == LIMITS).count(), 1);
}

/// Every open declares all three abilities, and the pinned client knows all three: one it dropped would hold its caps
/// for good. The declaration lives in memory only, so a profile opened again declares it again.
#[test]
fn every_open_declares_what_this_build_takes_past_the_old_caps() {
    let root = Root::new();
    for _ in 0..2 {
        let mut profile = Profile::open_hosted(&root.0, PROFILE).unwrap();
        assert_eq!(declare_abilities(&mut profile), ["approvals-uncapped", "bot-text-uncapped", "receipts-uncapped"]);
        drop(profile);
    }
}

/// Only a client that lists `groups.abilities` is declared to, and only one that lists `groups.uncapped` is asked for
/// `uncapped` in a watch: an older one refuses the field. The pinned client lists both. No sealed ability, ever.
#[test]
fn abilities_and_the_uncapped_watch_go_only_to_a_client_that_takes_them() {
    assert!(abilities_for(&["groups.limits", "groups.names"]).is_empty());
    assert_eq!(abilities_for(&["groups.limits", DECLARES]), ABILITIES);
    assert!(!opts_uncapped(&["groups.limits", DECLARES]));
    assert!(opts_uncapped(&[UNCAPPED]));
    assert_eq!(abilities_for(&mousse_spaces_client::CAPABILITIES), ABILITIES);
    assert!(opts_uncapped(&mousse_spaces_client::CAPABILITIES));
    assert!(ABILITIES.iter().all(|name| !name.starts_with("sealed-")));
}

#[test]
fn the_app_is_told_of_long_names_only_once_this_process_holds_them() {
    let permission = ["groups.features"];
    let built = [LIMITS, LONG_NAMES];
    assert_eq!(built_names(&permission, &built, false), ["groups.features", LIMITS]);
    assert_eq!(built_names(&permission, &built, true), ["groups.features", LIMITS, LONG_NAMES]);
    // A client that cannot declare them is never said to.
    assert_eq!(built_names(&permission, &[LIMITS], true), ["groups.features", LIMITS]);
}

fn sent_long_names(
    held: &AtomicBool,
    count: &std::sync::atomic::AtomicUsize,
    answer: Result<serde_json::Value, SpacesError>,
) {
    let runtime = crate::pairing::runtime().unwrap();
    runtime.block_on(opt_in_long_names(held, || async {
        count.fetch_add(1, Ordering::SeqCst);
        answer
    }));
}

#[test]
fn long_names_are_asked_for_once_answered_and_again_after_a_failure() {
    let held = AtomicBool::new(false);
    let count = std::sync::atomic::AtomicUsize::new(0);
    // Refused, or an answer that is not the opt-in: not held, so the next open asks again.
    sent_long_names(&held, &count, Err(failure("unavailable")));
    assert!(!held.load(Ordering::SeqCst));
    sent_long_names(&held, &count, Ok(serde_json::json!({"long": false})));
    assert!(!held.load(Ordering::SeqCst));
    sent_long_names(&held, &count, Ok(serde_json::json!({"long": true})));
    assert!(held.load(Ordering::SeqCst));
    assert_eq!(count.load(Ordering::SeqCst), 3);
    // Held: never sent again.
    sent_long_names(&held, &count, Ok(serde_json::json!({"long": true})));
    sent_long_names(&held, &count, Err(failure("unavailable")));
    assert!(held.load(Ordering::SeqCst));
    assert_eq!(count.load(Ordering::SeqCst), 3);
}

#[test]
fn a_profile_opts_this_process_in_to_long_names_and_opening_again_changes_nothing() {
    let root = Root::new();
    let path = root.0.to_string_lossy().into_owned();
    let open = || PhoneSpacesProfile::local(path.clone(), vec![9; 16], Box::new(Key::new()));
    for _ in 0..2 {
        let profile = open().unwrap();
        let methods = profile.permission_methods();
        assert_eq!(methods.iter().filter(|name| *name == LONG_NAMES).count(), 1);
        assert!(LONG_NAMES_HELD.load(Ordering::SeqCst));
        // Still offered nothing new, and the profile works on.
        assert_eq!(
            profile.request(LONG_NAMES.into(), r#"{"long":true}"#.into(), 0),
            Err(failure("unsupported"))
        );
        assert!(profile.request("groups.list".into(), "{}".into(), 0).is_ok());
        profile.shutdown().unwrap();
    }
}
