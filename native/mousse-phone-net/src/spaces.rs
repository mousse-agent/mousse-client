//! Native-only access to an already enrolled Spaces profile. These records
//! come from trusted platform storage, never a WebView request.
use crate::PhoneNetEngine;
use mousse_spaces_client::{
    Endpoint, Enrollment, Id, Operation, Profile, PublicKey, Purpose, RawSignature, SignerError,
    SpaceRecord, SpaceSigner,
};
use std::{
    path::Path,
    sync::{Arc, Mutex, MutexGuard, TryLockError},
};

#[derive(uniffi::Record)]
pub struct SpacesEnrollment {
    pub group_id: Vec<u8>,
    pub device_public_key_sec1: Vec<u8>,
}

#[derive(uniffi::Record)]
pub struct SpacesProfileConfig {
    pub private_root: String,
    pub profile_id: Vec<u8>,
    pub address: String,
    pub ca_der: Vec<u8>,
    pub spki_sha256: Vec<u8>,
    pub server_public_key_sec1: Vec<u8>,
    pub enrollments: Vec<SpacesEnrollment>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, uniffi::Enum)]
pub enum SpacesPurpose {
    Open,
    Message,
    Command,
}

/// Resolve the enrolled key for this Group and verify its public key before
/// signing once with ECDSA-P256/SHA-256. Never log or persist the record.
#[uniffi::export(callback_interface)]
pub trait PlatformSpacesSigner: Send + Sync {
    fn sign_der(
        &self,
        group_id: Vec<u8>,
        device_public_key_sec1: Vec<u8>,
        purpose: SpacesPurpose,
        record: Vec<u8>,
    ) -> Result<Vec<u8>, SpacesError>;
}

struct Device {
    group: Id,
    public: PublicKey,
    platform: Arc<dyn PlatformSpacesSigner>,
}

// Use the embedded client's signature types throughout. The computer
// transport has a different Net core and a separate identity callback.
impl SpaceSigner for Device {
    fn public_key(&self) -> PublicKey {
        self.public
    }

    fn sign(&self, record: &SpaceRecord) -> Result<RawSignature, SignerError> {
        if record.group() != self.group {
            return Err(SignerError("wrong group".into()));
        }
        let purpose = match record.purpose() {
            Purpose::Open => SpacesPurpose::Open,
            Purpose::Message => SpacesPurpose::Message,
            Purpose::Command => SpacesPurpose::Command,
        };
        let der = self
            .platform
            .sign_der(
                self.group.to_vec(),
                self.public.as_bytes().to_vec(),
                purpose,
                record.as_bytes().to_vec(),
            )
            .map_err(|_| SignerError("signing failed".into()))?;
        // The wire encoder verifies the result against the enrolled public key.
        RawSignature::from_der(&der).map_err(|_| SignerError("invalid signature".into()))
    }
}

#[derive(Debug, PartialEq, Eq, uniffi::Error)]
pub enum SpacesError {
    Failed { code: String },
}

impl std::fmt::Display for SpacesError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Failed { code } => f.write_str(code),
        }
    }
}

impl std::error::Error for SpacesError {}

fn failure(code: &'static str) -> SpacesError {
    SpacesError::Failed { code: code.into() }
}

impl From<mousse_spaces_client::Failure> for SpacesError {
    fn from(error: mousse_spaces_client::Failure) -> Self {
        failure(error.code())
    }
}

#[derive(uniffi::Object)]
pub struct PhoneSpacesProfile {
    profile: Mutex<Option<Profile>>,
}

fn acquire<T>(slot: &Mutex<T>) -> Result<MutexGuard<'_, T>, SpacesError> {
    slot.try_lock().map_err(|error| match error {
        TryLockError::WouldBlock => failure("busy"),
        TryLockError::Poisoned(_) => failure("unavailable"),
    })
}

#[uniffi::export]
impl PhoneSpacesProfile {
    #[uniffi::constructor]
    pub fn new(
        config: SpacesProfileConfig,
        signer: Box<dyn PlatformSpacesSigner>,
    ) -> Result<Arc<Self>, SpacesError> {
        let invalid = || failure("invalid_request");
        // A fresh phone has no Group yet and joins its first one.
        if config.enrollments.len() > 16 {
            return Err(invalid());
        }
        let endpoint = Endpoint::pinned(
            config
                .address
                .parse::<std::net::SocketAddr>()
                .map_err(|_| invalid())?,
            config.ca_der,
            config.spki_sha256.try_into().map_err(|_| invalid())?,
            PublicKey::from_sec1(&config.server_public_key_sec1).map_err(|_| invalid())?,
        );
        let platform: Arc<dyn PlatformSpacesSigner> = Arc::from(signer);
        let mut bindings = Vec::with_capacity(config.enrollments.len());
        for entry in config.enrollments {
            let group = entry.group_id.try_into().map_err(|_| invalid())?;
            let public =
                PublicKey::from_sec1(&entry.device_public_key_sec1).map_err(|_| invalid())?;
            bindings.push(Enrollment {
                group,
                signer: Box::new(Device {
                    group,
                    public,
                    platform: platform.clone(),
                }),
            });
        }
        let profile = Profile::open(
            Path::new(&config.private_root),
            config.profile_id.try_into().map_err(|_| invalid())?,
            endpoint,
            bindings,
        )?;
        Ok(Arc::new(Self {
            profile: Mutex::new(Some(profile)),
        }))
    }

    /// Call from a native worker. A concurrent or reentrant call fails fast.
    /// Only the embedded library parses the original JSON object.
    pub fn request(&self, operation: String, input_json: String) -> Result<String, SpacesError> {
        let mut guard = acquire(&self.profile)?;
        let profile = guard.as_mut().ok_or_else(|| failure("closed"))?;
        if tokio::runtime::Handle::try_current().is_ok() {
            return Err(failure("busy"));
        }
        let runtime = crate::pairing::runtime().map_err(|_| failure("unavailable"))?;
        let op: Operation = serde_json::from_value(serde_json::Value::String(operation))
            .map_err(|_| failure("unsupported"))?;
        if !matches!(
            op,
            Operation::List
                | Operation::Info
                | Operation::ChannelInfo
                | Operation::Open
                | Operation::Send
                | Operation::JoinPreview
                | Operation::Join
                | Operation::JoinStatus
                | Operation::PendingList
                | Operation::PendingDecide
                | Operation::Leave
                | Operation::Delete
                | Operation::CommandStatus
                | Operation::Protect
                | Operation::Connect
                | Operation::Confirm
                | Operation::Create
                | Operation::Status
        ) {
            return Err(failure("unsupported"));
        }
        let result = runtime.block_on(profile.request(op, &input_json))?;
        serde_json::to_string(&result).map_err(|_| failure("unavailable"))
    }

    /// Release the exclusive database and callback. Retry after any active call.
    pub fn shutdown(&self) -> Result<(), SpacesError> {
        let profile = acquire(&self.profile)?.take();
        drop(profile);
        Ok(())
    }
}

#[cfg(test)]
mod tests;

pub(crate) struct Hosted {
    link: Arc<mousse_plus_client::Plus>,
    endpoint: Id,
    root: std::path::PathBuf,
    session: String,
    generation: u64,
    profile: Arc<tokio::sync::Mutex<Profile>>,
    watches: Mutex<std::collections::HashMap<String, tokio::task::JoinHandle<()>>>,
    discovery: Discovery,
}

impl Drop for Hosted {
    fn drop(&mut self) {
        self.abort_watches();
    }
}

impl Hosted {
    fn abort_watches(&self) {
        if let Ok(mut map) = self.watches.lock() {
            for (_, task) in map.drain() {
                task.abort();
            }
        }
    }

    fn is_current(&self, engine: &PhoneNetEngine) -> bool {
        engine.hosted_generation.load(std::sync::atomic::Ordering::SeqCst) == self.generation
            && engine
                .plus
                .group_link()
                .is_some_and(|(link, id, _)| id == self.endpoint && Arc::ptr_eq(&link, &self.link))
    }
}

#[derive(uniffi::Record)]
pub struct HostedKeyCreated {
    pub alias: String,
    pub public_key_sec1: Vec<u8>,
}

/// Platform keystore for NEW hosted Group device keys only. Existing software
/// keys in `discovered_hosted.secret` and private-server keys stay untouched.
#[uniffi::export(callback_interface)]
pub trait PlatformHostedKeyStore: Send + Sync {
    fn create_key(&self, space_id: Vec<u8>) -> Result<HostedKeyCreated, SpacesError>;
    fn public_key_sec1(&self, alias: String) -> Result<Vec<u8>, SpacesError>;
    fn sign_der(&self, alias: String, record: Vec<u8>) -> Result<Vec<u8>, SpacesError>;
    fn delete_key(&self, alias: String);
}

#[uniffi::export(callback_interface)]
pub trait GroupsEvents: Send + Sync {
    fn groups_changed(&self, event_json: String);
}

struct HostedKeySigner {
    alias: String,
    public: PublicKey,
    store: Arc<dyn PlatformHostedKeyStore>,
}

impl SpaceSigner for HostedKeySigner {
    fn public_key(&self) -> PublicKey {
        self.public
    }

    fn sign(&self, record: &SpaceRecord) -> Result<RawSignature, SignerError> {
        let der = self
            .store
            .sign_der(self.alias.clone(), record.as_bytes().to_vec())
            .map_err(|_| SignerError("signing failed".into()))?;
        RawSignature::from_der(&der).map_err(|_| SignerError("invalid signature".into()))
    }
}

struct HostedKeyAdapter(Arc<dyn PlatformHostedKeyStore>);

impl mousse_spaces_client::HostedKeyStore for HostedKeyAdapter {
    fn create(
        &self,
        space: Id,
    ) -> Result<(String, Box<dyn SpaceSigner>), SignerError> {
        let created = self
            .0
            .create_key(space.to_vec())
            .map_err(|_| SignerError("create failed".into()))?;
        let public = match PublicKey::from_sec1(&created.public_key_sec1) {
            Ok(key) => key,
            Err(_) => {
                self.0.delete_key(created.alias);
                return Err(SignerError("invalid public key".into()));
            }
        };
        Ok((
            created.alias.clone(),
            Box::new(HostedKeySigner {
                alias: created.alias,
                public,
                store: self.0.clone(),
            }),
        ))
    }

    fn open(&self, alias: &str) -> Result<Box<dyn SpaceSigner>, SignerError> {
        let sec1 = self
            .0
            .public_key_sec1(alias.to_owned())
            .map_err(|_| SignerError("open failed".into()))?;
        let public =
            PublicKey::from_sec1(&sec1).map_err(|_| SignerError("invalid public key".into()))?;
        Ok(Box::new(HostedKeySigner {
            alias: alias.to_owned(),
            public,
            store: self.0.clone(),
        }))
    }

    fn delete(&self, alias: &str) {
        self.0.delete_key(alias.to_owned());
    }
}

const DISCOVERY_PAGE_LIMIT: u64 = 64;
const MAX_DISCOVERY_PAGES: usize = 32;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct DiscoveredSpaceRow {
    pub(crate) space_id: Id,
    pub(crate) state: String,
    pub(crate) owned: bool,
}

fn encode_spaces_list_request(after: Option<Id>) -> Vec<u8> {
    use mousse_net_core::cbor::{encode, Value};
    let mut fields = Vec::with_capacity(2);
    if let Some(cursor) = after {
        fields.push((1, Value::Bytes(cursor.to_vec())));
    }
    fields.push((2, Value::Uint(DISCOVERY_PAGE_LIMIT)));
    encode(&Value::Map(fields))
}

fn decode_spaces_list_page(
    body: &[u8],
) -> Result<(Vec<DiscoveredSpaceRow>, Option<Id>, bool), SpacesError> {
    use mousse_net_core::cbor::{Fields, Value};
    let mut f = Fields::decode(body).map_err(|_| failure("unavailable"))?;
    let mut rows = Vec::new();
    for entry in f.array(1).map_err(|_| failure("unavailable"))? {
        let mut item = Fields::from_value(entry).map_err(|_| failure("unavailable"))?;
        let space_id: Id = item.fixed(1).map_err(|_| failure("unavailable"))?;
        let state = item.text(2).map_err(|_| failure("unavailable"))?;
        let owned = match item.optional(3) {
            Some(Value::Text(role)) => role == "owner",
            _ => false,
        };
        rows.push(DiscoveredSpaceRow {
            space_id,
            state,
            owned,
        });
    }
    let next = match f.optional(2) {
        None => None,
        Some(Value::Bytes(bytes)) => {
            Some(bytes.try_into().map_err(|_| failure("unavailable"))?)
        }
        Some(_) => return Err(failure("unavailable")),
    };
    // Plus sets top-level key 3 to uint 1 only when new-device enrollment is on.
    let enrollment_enabled = matches!(f.optional(3), Some(Value::Uint(1)));
    Ok((rows, next, enrollment_enabled))
}

async fn fetch_discovered_spaces<F, Fut>(
    mut post: F,
    mut still_current: impl FnMut() -> bool,
) -> Option<(Vec<DiscoveredSpaceRow>, bool)>
where
    F: FnMut(Vec<u8>) -> Fut,
    Fut: std::future::Future<Output = Option<(u16, Vec<u8>)>>,
{
    let mut after: Option<Id> = None;
    let mut seen_cursors = std::collections::HashSet::<Id>::new();
    let mut collected = Vec::new();
    let mut complete = false;
    let mut first_page = true;
    for _ in 0..MAX_DISCOVERY_PAGES {
        if !still_current() {
            return None;
        }
        let body = encode_spaces_list_request(after);
        let (status, reply) = post(body).await?;
        if !still_current() {
            return None;
        }
        if status != 200 {
            return None;
        }
        let (page, next, enrollment_enabled) = decode_spaces_list_page(&reply).ok()?;
        if first_page {
            if !enrollment_enabled {
                return Some((Vec::new(), true));
            }
            first_page = false;
        }
        collected.extend(page);
        match next {
            None => {
                complete = true;
                break;
            }
            Some(cursor) => {
                if !seen_cursors.insert(cursor) {
                    complete = false;
                    break;
                }
                after = Some(cursor);
            }
        }
    }
    Some((collected, complete))
}

fn discovery_sync_payload(spaces: &[DiscoveredSpaceRow], complete: bool) -> String {
    let entries: Vec<serde_json::Value> = spaces
        .iter()
        .filter(|s| s.state == "active")
        .map(|s| {
            serde_json::json!({
                "spaceId": mousse_net_io::store::hex(&s.space_id),
                "state": s.state,
                "epoch": 0u64,
                "owned": s.owned,
            })
        })
        .collect();
    serde_json::json!({ "spaces": entries, "complete": complete }).to_string()
}

/// Plus sends nothing when another device of the account makes or joins a
/// Group, so the phone asks this often while the app is open.
const DISCOVERY_INTERVAL: std::time::Duration = std::time::Duration::from_secs(10);

/// What Plus last said the account's Groups are.
#[derive(Default)]
struct Discovery {
    started: std::sync::atomic::AtomicU64,
    /// The newest read that was answered, and the answer saved in the profile.
    saved: Mutex<(u64, Option<String>)>,
    /// A change was saved that the app was not told of yet. A list of the app
    /// may save one too, and then be dropped for a newer list that missed it.
    untold: std::sync::atomic::AtomicBool,
}

impl Discovery {
    /// Read the account's Groups and save them. `always` saves an unchanged
    /// answer too. A failed read changes nothing.
    async fn sync<F, Fut>(
        &self,
        profile: &tokio::sync::Mutex<Profile>,
        post: F,
        still_current: impl Fn() -> bool,
        always: bool,
    ) where
        F: FnMut(Vec<u8>) -> Fut,
        Fut: std::future::Future<Output = Option<(u16, Vec<u8>)>>,
    {
        let read = 1 + self.started.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let Some((spaces, complete)) = fetch_discovered_spaces(post, &still_current).await else {
            return;
        };
        let payload = discovery_sync_payload(&spaces, complete);
        // Answers are saved one at a time, under the profile lock.
        let mut profile = profile.lock().await;
        let before = {
            let mut saved = self.saved.lock().unwrap();
            // A read that started later knows better than this one.
            if !still_current() || saved.0 > read {
                return;
            }
            if saved.1.as_ref() == Some(&payload) {
                saved.0 = read;
                if !always {
                    return;
                }
            }
            saved.1.clone()
        };
        let found = match profile.request(Operation::HostedSync, &payload).await {
            Ok(found) => found,
            Err(error) => {
                crate::perf::log(&format!("hosted discovery sync failed: {error}"));
                return;
            }
        };
        let changed = match &before {
            Some(before) => *before != payload,
            // The first answer changes nothing when there are no Groups in it.
            None => ["active", "pruned"]
                .iter()
                .any(|count| found[count].as_u64().unwrap_or(0) > 0),
        };
        *self.saved.lock().unwrap() = (read, Some(payload));
        if changed {
            self.untold.store(true, std::sync::atomic::Ordering::SeqCst);
        }
    }

    /// Whether there is a change to tell the app of. True once for each.
    fn take_untold(&self) -> bool {
        self.untold.swap(false, std::sync::atomic::Ordering::SeqCst)
    }
}

/// When to ask after a computer of the account said that its Groups changed.
/// Plus lists a new Group only once its host has settled it, up to 15 seconds
/// later. The desktop asks at the same times.
const HEARD_LOOKS_MS: [u64; 6] = [500, 4_000, 9_000, 14_000, 20_000, 30_000];

/// The next look after the one that started at `last`: at `usual`, or sooner
/// after `heard`.
fn next_look(
    last: tokio::time::Instant,
    usual: tokio::time::Instant,
    heard: Option<tokio::time::Instant>,
) -> tokio::time::Instant {
    HEARD_LOOKS_MS
        .iter()
        .filter_map(|ms| Some(heard? + std::time::Duration::from_millis(*ms)))
        .find(|look| *look > last)
        .map_or(usual, |look| look.min(usual))
}

/// Run `step` now, every `interval`, sooner after `heard`, and on each return
/// to the app, until it says to stop. No step starts while the app is in the
/// background.
async fn while_open<F, Fut>(
    mut open: tokio::sync::watch::Receiver<bool>,
    interval: std::time::Duration,
    mut heard: tokio::sync::watch::Receiver<Option<tokio::time::Instant>>,
    mut step: F,
) where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    while open.wait_for(|open| *open).await.is_ok() {
        // From its start: what is heard during a step may be too new for it.
        let last = tokio::time::Instant::now();
        if !step().await {
            return;
        }
        let usual = tokio::time::Instant::now() + interval;
        loop {
            let look = next_look(last, usual, *heard.borrow_and_update());
            tokio::select! {
                _ = tokio::time::sleep_until(look) => break,
                _ = open.changed() => break,
                changed = heard.changed() => if changed.is_err() { return },
            }
        }
    }
}

fn is_first_list_page(input_json: &str) -> bool {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(input_json) else {
        return false;
    };
    value
        .as_object()
        .is_some_and(|map| map.get("cursor").is_none_or(|v| v.is_null()))
}

fn run_local_clear(profile: Arc<tokio::sync::Mutex<Profile>>) {
    let clear = async move {
        let mut guard = profile.lock().await;
        let _ = guard.request(Operation::HostedClear, "{}").await;
    };
    if tokio::runtime::Handle::try_current().is_ok() {
        let _ = std::thread::spawn(move || {
            if let Ok(runtime) = crate::pairing::runtime() {
                runtime.block_on(clear);
            }
        })
        .join();
    } else if let Ok(runtime) = crate::pairing::runtime() {
        runtime.block_on(clear);
    }
}

impl PhoneNetEngine {
    fn hosted_adapter(&self) -> Option<Arc<dyn mousse_spaces_client::HostedKeyStore>> {
        let store = self.hosted_key_store.lock().ok()?.clone()?;
        Some(Arc::new(HostedKeyAdapter(store)))
    }

    pub(crate) fn hosted_clear_all(&self, fallback: Option<(Id, std::path::PathBuf)>) {
        self.hosted_generation
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let old = self.hosted.lock().unwrap().take();
        if let Some(hosted) = old {
            hosted.abort_watches();
            let root = hosted.root.clone();
            let profile = hosted.profile.clone();
            drop(hosted);
            run_local_clear(profile);
            let _ = std::fs::remove_dir_all(&root);
            return;
        }
        if let Some((endpoint, root)) = fallback {
            if root.exists() {
                if let Ok(mut profile) = Profile::open_hosted(&root, endpoint) {
                    let _ = profile.set_hosted_key_store(self.hosted_adapter());
                    let clear = async move {
                        let _ = profile.request(Operation::HostedClear, "{}").await;
                    };
                    if tokio::runtime::Handle::try_current().is_ok() {
                        let _ = std::thread::spawn(move || {
                            if let Ok(runtime) = crate::pairing::runtime() {
                                runtime.block_on(clear);
                            }
                        })
                        .join();
                    } else if let Ok(runtime) = crate::pairing::runtime() {
                        runtime.block_on(clear);
                    }
                }
                let _ = std::fs::remove_dir_all(&root);
            }
        }
    }

    fn hosted_snapshot(&self, session_id: &str) -> Result<Arc<Hosted>, SpacesError> {
        let slot = self.hosted.lock().map_err(|_| failure("unavailable"))?;
        let hosted = slot
            .as_ref()
            .filter(|h| h.session == session_id)
            .cloned()
            .ok_or_else(|| failure("closed"))?;
        drop(slot);
        if !hosted.is_current(self) {
            self.drop_if_session(&hosted);
            return Err(failure("closed"));
        }
        Ok(hosted)
    }

    fn drop_if_session(&self, target: &Arc<Hosted>) {
        let removed = {
            let mut slot = match self.hosted.lock() {
                Ok(g) => g,
                Err(_) => return,
            };
            if slot
                .as_ref()
                .is_some_and(|h| Arc::ptr_eq(h, target))
            {
                self.hosted_generation
                    .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                slot.take()
            } else {
                None
            }
        };
        if let Some(h) = removed {
            h.abort_watches();
        }
    }

    /// Keep the list of `hosted` up to date while the app is open.
    fn follow_hosted_discovery(&self, hosted: &Arc<Hosted>) {
        let Ok(runtime) = crate::pairing::runtime() else {
            return;
        };
        let heard = self.groups_heard.subscribe();
        // Held only during a read, so an ended session frees its database.
        let hosted = Arc::downgrade(hosted);
        let plus = self.plus.clone();
        let gen_ref = self.hosted_generation_arc();
        let listener = self.groups_listener.lock().ok().and_then(|g| g.clone());
        let open = self.app_foreground.subscribe();
        let step = move || {
            let hosted = hosted.upgrade();
            let open = open.clone();
            let (plus, gen_ref, listener) = (plus.clone(), gen_ref.clone(), listener.clone());
            async move {
                let Some(hosted) = hosted else {
                    return false;
                };
                let still_current = || {
                    gen_ref.load(std::sync::atomic::Ordering::SeqCst) == hosted.generation
                        && plus.group_link().is_some_and(|(link, id, _)| {
                            id == hosted.endpoint && Arc::ptr_eq(&link, &hosted.link)
                        })
                };
                // A read that is under way asks for no more pages once the app closes.
                let wanted = || *open.borrow() && still_current();
                hosted
                    .discovery
                    .sync(&hosted.profile, spaces_list(&hosted.link), wanted, false)
                    .await;
                if !still_current() {
                    return false;
                }
                if let Some(listener) = listener.filter(|_| wanted() && hosted.discovery.take_untold()) {
                    listener.groups_changed(
                        serde_json::json!({
                            "ev": "groups.changed",
                            "groupId": "",
                            "reason": "discovery",
                            "state": "changed",
                            "revision": "0",
                            "unread": 0
                        })
                        .to_string(),
                    );
                }
                true
            }
        };
        runtime.spawn(while_open(
            self.app_foreground.subscribe(),
            DISCOVERY_INTERVAL,
            heard,
            step,
        ));
    }

    fn hosted_generation_arc(&self) -> Arc<std::sync::atomic::AtomicU64> {
        self.hosted_generation.clone()
    }

    async fn sync_discovery_for(&self, hosted: &Arc<Hosted>) {
        hosted
            .discovery
            .sync(
                &hosted.profile,
                spaces_list(&hosted.link),
                || hosted.is_current(self),
                true,
            )
            .await;
    }
}

/// One page of the account's Groups from Plus.
fn spaces_list(
    link: &Arc<mousse_plus_client::Plus>,
) -> impl FnMut(Vec<u8>) -> futures_util::future::BoxFuture<'static, Option<(u16, Vec<u8>)>> {
    let link = link.clone();
    move |body| {
        let link = link.clone();
        Box::pin(async move { link.post_bearer_raw("/v1/spaces/list", &body, 2).await.ok() })
    }
}

#[uniffi::export]
impl PhoneNetEngine {
    /// Register the platform keystore used for NEW hosted Group enrollments.
    pub fn set_hosted_key_store(&self, store: Box<dyn PlatformHostedKeyStore>) {
        let store: Arc<dyn PlatformHostedKeyStore> = Arc::from(store);
        if let Ok(mut slot) = self.hosted_key_store.lock() {
            *slot = Some(store.clone());
        }
        let hosted = self.hosted.lock().ok().and_then(|g| g.clone());
        if let Some(hosted) = hosted {
            let adapter: Arc<dyn mousse_spaces_client::HostedKeyStore> =
                Arc::new(HostedKeyAdapter(store));
            let attach = async move {
                let mut profile = hosted.profile.lock().await;
                let _ = profile.set_hosted_key_store(Some(adapter));
            };
            if tokio::runtime::Handle::try_current().is_ok() {
                if let Ok(handle) = tokio::runtime::Handle::try_current() {
                    handle.spawn(attach);
                }
            } else if let Ok(runtime) = crate::pairing::runtime() {
                runtime.block_on(attach);
            }
        }
    }

    /// Register the listener receiving live `groups.changed` events.
    pub fn set_groups_listener(&self, listener: Box<dyn GroupsEvents>) {
        if let Ok(mut slot) = self.groups_listener.lock() {
            *slot = Some(Arc::from(listener));
        }
    }

    /// The linked endpoint owns this database. No bearer, pass, server
    /// address, device key or filesystem path is supplied by the WebView.
    pub fn hosted_session(&self) -> Result<String, SpacesError> {
        let Some((link, endpoint, root)) = self.plus.group_link() else {
            self.hosted_clear_all(None);
            return Err(failure("closed"));
        };
        let existing = self.hosted.lock().map_err(|_| failure("unavailable"))?.clone();
        let needs_open = !existing
            .as_ref()
            .is_some_and(|h| h.endpoint == endpoint && Arc::ptr_eq(&h.link, &link));
        let hosted = if needs_open {
            self.hosted_clear_all(existing.as_ref().map(|h| (h.endpoint, h.root.clone())));
            let mut dir = std::fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                dir.mode(0o700);
            }
            dir.recursive(true)
                .create(&root)
                .map_err(|_| failure("storage_unavailable"))?;
            let mut profile = Profile::open_hosted(&root, endpoint)?;
            profile.set_hosted_key_store(self.hosted_adapter())?;
            let generation = self
                .hosted_generation
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
                + 1;
            let made = Arc::new(Hosted {
                profile: Arc::new(tokio::sync::Mutex::new(profile)),
                link,
                endpoint,
                root,
                session: crate::attempt_id(),
                generation,
                watches: Mutex::new(std::collections::HashMap::new()),
                discovery: Discovery::default(),
            });
            *self.hosted.lock().map_err(|_| failure("unavailable"))? = Some(made.clone());
            self.follow_hosted_discovery(&made);
            made
        } else {
            existing.ok_or_else(|| failure("closed"))?
        };
        let pending = if tokio::runtime::Handle::try_current().is_ok() {
            None
        } else {
            let runtime = crate::pairing::runtime().map_err(|_| failure("unavailable"))?;
            runtime.block_on(async {
                let profile = hosted.profile.lock().await;
                profile.pending_hosted()
            })?
        };
        Ok(serde_json::json!({
            "sessionId": hosted.session,
            "profileId": mousse_net_io::store::hex(&endpoint),
            "pending": pending
        })
        .to_string())
    }

    pub fn hosted_request(
        &self,
        session_id: String,
        method: String,
        input_json: String,
    ) -> Result<String, SpacesError> {
        if input_json.len() >= mousse_spaces_client::LIMIT {
            return Err(failure("invalid_request"));
        }
        if tokio::runtime::Handle::try_current().is_ok() {
            return Err(failure("busy"));
        }
        let hosted = self.hosted_snapshot(&session_id)?;
        let runtime = crate::pairing::runtime().map_err(|_| failure("unavailable"))?;
        let current = || hosted.is_current(self);
        if method == "groups.list" && is_first_list_page(&input_json) {
            runtime.block_on(self.sync_discovery_for(&hosted));
            if !current() {
                self.drop_if_session(&hosted);
                return Err(failure("closed"));
            }
        }
        let link = &hosted.link;
        let result = runtime.block_on(async {
            let mut profile = hosted.profile.lock().await;
            if !current() {
                return Err(failure("closed"));
            }
            profile
                .plus_request(&method, &input_json, |path, body| async move {
                    if !current() {
                        return None;
                    }
                    match link.post_bearer_raw(path, &body, 2).await {
                        Ok(answer) => Some(answer),
                        // No longer linked reads as the refusal it is, not as no answer.
                        Err(error) if error.is_signed_out() => Some((401, Vec::new())),
                        Err(_) => None,
                    }
                })
                .await
                .map_err(Into::into)
        });
        if !current() {
            self.drop_if_session(&hosted);
            return Err(failure("closed"));
        }
        Ok(result?.to_string())
    }

    /// A computer of this account said that its Groups changed: ask Plus soon,
    /// and a few times more. It names no Group and gives no access. A session
    /// that opens within that time takes over what is left of it.
    pub fn hosted_look(&self) {
        self.groups_heard
            .send_replace(Some(tokio::time::Instant::now()));
    }

    /// Start a non-blocking live watch for `group_id` with `readSync: true`.
    /// Never holds `PhoneNetEngine.hosted` across `watch.next().await`.
    pub fn hosted_watch(
        &self,
        session_id: String,
        group_id: String,
        channel_ids: Vec<String>,
    ) -> Result<String, SpacesError> {
        if tokio::runtime::Handle::try_current().is_ok() {
            return Err(failure("busy"));
        }
        let hosted = self.hosted_snapshot(&session_id)?;
        let mut unique = Vec::new();
        for ch in channel_ids {
            if unique.len() >= 8 {
                break;
            }
            if !ch.is_empty() && !unique.contains(&ch) {
                unique.push(ch);
            }
        }
        if unique.is_empty() {
            return Err(failure("invalid_request"));
        }
        let runtime = crate::pairing::runtime().map_err(|_| failure("unavailable"))?;
        let input = serde_json::json!({
            "groupId": group_id,
            "channelIds": unique,
            "readSync": true,
        })
        .to_string();
        let (ack, mut watch) = runtime.block_on(async {
            let mut profile = hosted.profile.lock().await;
            profile.watch(&input).await
        })?;
        if !hosted.is_current(self) {
            self.drop_if_session(&hosted);
            return Err(failure("closed"));
        }
        let listener = self.groups_listener.lock().ok().and_then(|g| g.clone());
        let plus = self.plus.clone();
        let gen_ref = self.hosted_generation_arc();
        let watch_hosted = hosted.clone();
        let task = runtime.spawn(async move {
            loop {
                let Ok(event) = watch.next().await else {
                    break;
                };
                if gen_ref.load(std::sync::atomic::Ordering::SeqCst) != watch_hosted.generation
                    || !plus.group_link().is_some_and(|(link, id, _)| {
                        id == watch_hosted.endpoint && Arc::ptr_eq(&link, &watch_hosted.link)
                    })
                {
                    break;
                }
                if let Some(listener) = &listener {
                    listener.groups_changed(event.to_string());
                }
            }
        });
        if let Ok(mut map) = hosted.watches.lock() {
            if let Some(prev) = map.insert(group_id, task) {
                prev.abort();
            }
        } else {
            task.abort();
        }
        Ok(ack.to_string())
    }

    pub fn hosted_unwatch(&self, session_id: String, group_id: String) {
        let Ok(hosted) = self.hosted_snapshot(&session_id) else {
            return;
        };
        let prev = hosted.watches.lock().ok().and_then(|mut map| map.remove(&group_id));
        if let Some(task) = prev {
            task.abort();
        }
    }
}
