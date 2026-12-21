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
    assert_eq!(
        profile.request("groups.list".into(), "{}".into()),
        Err(failure("trust_failed"))
    );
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
            "text": "Hello", "mentions": ["unsupported"]
        }),
        "unsupported",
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
