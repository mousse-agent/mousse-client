//! Native-only access to an already enrolled Spaces profile. These records
//! come from trusted platform storage, never a WebView request.
use crate::PhoneNetEngine;
use mousse_spaces_client::{
    Connections, Endpoint, Enrollment, Id, Operation, Owed, PrivateServer, Profile, PublicKey, Purpose,
    RawSignature, SignerError, SpaceRecord, SpaceSigner,
};
use std::{
    collections::HashMap,
    future::Future,
    path::Path,
    pin::Pin,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard, RwLock, TryLockError, Weak,
    },
    time::Duration,
};
use turns::{Turns, Work};

#[derive(uniffi::Record)]
pub struct SpacesEnrollment {
    pub group_id: Vec<u8>,
    pub device_public_key_sec1: Vec<u8>,
}

#[derive(uniffi::Record)]
pub struct SpacesProfileConfig {
    pub private_root: String,
    pub profile_id: Vec<u8>,
    /// Empty on a clean phone, with no CA, pin, key or enrollments either:
    /// no provisioned server. It adds servers with `groups.server.trust`.
    pub address: String,
    pub ca_der: Vec<u8>,
    pub spki_sha256: Vec<u8>,
    pub server_public_key_sec1: Vec<u8>,
    pub enrollments: Vec<SpacesEnrollment>,
    /// Further private servers, each trusted on its own.
    pub servers: Vec<SpacesServer>,
}

/// One more private server, with the Groups this phone is enrolled in there.
#[derive(uniffi::Record)]
pub struct SpacesServer {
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
    /// A device binding its seal key for private conversations.
    Enroll,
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
            Purpose::Enroll => SpacesPurpose::Enroll,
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

fn private_server(
    server: SpacesServer,
    platform: &Arc<dyn PlatformSpacesSigner>,
) -> Result<PrivateServer, SpacesError> {
    let invalid = || failure("invalid_request");
    let endpoint = Endpoint::pinned(
        server
            .address
            .parse::<std::net::SocketAddr>()
            .map_err(|_| invalid())?,
        server.ca_der,
        server.spki_sha256.try_into().map_err(|_| invalid())?,
        PublicKey::from_sec1(&server.server_public_key_sec1).map_err(|_| invalid())?,
    );
    // A fresh phone has no Group yet and joins its first one.
    let mut enrollments = Vec::with_capacity(server.enrollments.len());
    for entry in server.enrollments {
        let group = entry.group_id.try_into().map_err(|_| invalid())?;
        let public = PublicKey::from_sec1(&entry.device_public_key_sec1).map_err(|_| invalid())?;
        enrollments.push(Enrollment {
            group,
            signer: Box::new(Device {
                group,
                public,
                platform: platform.clone(),
            }),
        });
    }
    Ok(PrivateServer {
        endpoint,
        enrollments,
    })
}

#[derive(uniffi::Object)]
pub struct PhoneSpacesProfile {
    /// This profile, for the watches it starts.
    me: Weak<Self>,
    profile: Arc<Turns<Option<Profile>>>,
    /// Held by the one request other than for older pages.
    busy: Mutex<()>,
    /// The Groups the app watches, until it says otherwise or shuts down.
    watches: Mutex<HashMap<String, Watched>>,
    /// The revision of each Group that the app has read, as on a hosted session.
    revisions: Mutex<HashMap<String, u64>>,
    /// Never sent: no Plus tells of a change on a private server.
    word: tokio::sync::watch::Sender<()>,
    /// Lives as long as the profile.
    alive: tokio::sync::watch::Sender<()>,
    /// The app is in front, as it said last.
    open: tokio::sync::watch::Sender<bool>,
    /// The phone is on another network.
    network: tokio::sync::watch::Sender<()>,
    /// The connection kept for each Group between requests. See [`keep_anew`].
    connections: Connections,
    /// Held while an event is told, and taken at shutdown: nothing is told after it.
    listener: RwLock<Option<Arc<dyn GroupsEvents>>>,
    closed: AtomicBool,
}

/// Closes the kept connections, and keeps new ones only while the app is in front. For after each change of that or of
/// the network: one from another network would hold the next request up for seconds. It goes by what `open` says by then,
/// so of two calls at once either may be last.
fn keep_anew(connections: &Connections, open: &tokio::sync::watch::Sender<bool>) {
    let open = open.borrow();
    connections.keep(false);
    connections.keep(*open);
}

/// How long a read may take, with the wait for its turn. The app gives up then too, and may ask anew: a read that went
/// on would only hold up the next one.
const READ_LIMIT: Duration = Duration::from_secs(30);

/// The answer to a read, or `timeout` once `left` is over. Never for a write, whose outcome counts.
async fn within<T>(
    left: Duration,
    read: impl Future<Output = Result<T, SpacesError>>,
) -> Result<T, SpacesError> {
    if left.is_zero() {
        return Err(failure("timeout"));
    }
    tokio::time::timeout(left, read)
        .await
        .unwrap_or_else(|_| Err(failure("timeout")))
}

fn acquire<T>(slot: &Mutex<T>) -> Result<MutexGuard<'_, T>, SpacesError> {
    slot.try_lock().map_err(|error| match error {
        TryLockError::WouldBlock => failure("busy"),
        TryLockError::Poisoned(_) => failure("unavailable"),
    })
}

/// The permission methods the embedded client implements (`groups.features`
/// says which of them work in a given Group), and the names of the old caps it
/// lifts toward a server that takes more (mousse-spaces#152).
fn permission_methods() -> Vec<String> {
    built_names(
        &mousse_spaces_client::PERMISSION_METHODS,
        &mousse_spaces_client::CAPABILITIES,
        LONG_NAMES_HELD.load(Ordering::SeqCst),
    )
}

/// The embedded client lifts its caps toward a server that echoed
/// `unbounded-v1` or `long-body-v1`. The app lifts its own for a Group only
/// with this name and that Group's watch saying which in `limits`. One name
/// covers both.
pub(crate) const LIMITS: &str = "groups.limits";

/// Names past the old limits (120 characters, 64 for a role): this process
/// declared `long-names-v1` with `groups.names`, so the app may write them.
/// A server without long names still refuses one with `invalid_name`.
pub(crate) const LONG_NAMES: &str = "groups.names";

/// What this build can do with a message besides reading and sending it, named to the app too: an app newer than its
/// native part then offers nothing that would only fail. Whether a Group's server takes them is for the server to say.
pub(crate) const MESSAGE_METHODS: [&str; 11] = [
    "groups.messages.get",
    "groups.messages.read",
    "groups.messages.edit",
    "groups.messages.remove",
    "groups.messages.answer",
    "groups.react",
    "groups.files.begin",
    "groups.files.part",
    "groups.files.read",
    "groups.picture.read",
    "groups.picture.set",
];

/// Whether `groups.names {"long":true}` was answered in this process. It
/// cannot be undone, so once is enough.
static LONG_NAMES_HELD: AtomicBool = AtomicBool::new(false);

fn built_names(permission: &[&str], capabilities: &[&str], long_names: bool) -> Vec<String> {
    let limits = capabilities.contains(&LIMITS).then_some(LIMITS);
    let long_names = (long_names && capabilities.contains(&LONG_NAMES)).then_some(LONG_NAMES);
    let messages = MESSAGE_METHODS.into_iter().filter(|name| capabilities.contains(name));
    permission
        .iter()
        .copied()
        .chain(limits)
        .chain(long_names)
        .chain(messages)
        .map(str::to_owned)
        .collect()
}

/// What this build's readers take past the old caps (mousse-spaces#155): approvals over 4,000 characters or 10 files,
/// a personal bot's about and skills over 2,000 and 256, and receipts over 256 readers or 3 bots. A Group lifts them
/// only while every enrolled device of the owner announced them, as its watch says in `uncapped`. Never the sealed
/// abilities (`sealed-unbounded-v1`, `sealed-long-v1`): this build does not read such content.
pub(crate) const ABILITIES: [&str; 3] = ["approvals-uncapped", "bot-text-uncapped", "receipts-uncapped"];

/// The embedded client takes a host's declared abilities (`groups.abilities`).
pub(crate) const DECLARES: &str = "groups.abilities";

/// The embedded client's watch takes `uncapped: true` (`groups.uncapped`). An older one refuses the whole watch.
pub(crate) const UNCAPPED: &str = "groups.uncapped";

/// What to declare to a client that lists `capabilities`: `ABILITIES` only when it takes them, as `built_names` does
/// for `groups.limits`.
fn abilities_for(capabilities: &[&str]) -> &'static [&'static str] {
    if capabilities.contains(&DECLARES) {
        &ABILITIES
    } else {
        &[]
    }
}

/// Whether a watch asks for `uncapped`: only of a client that lists `groups.uncapped`.
pub(crate) fn opts_uncapped(capabilities: &[&str]) -> bool {
    capabilities.contains(&UNCAPPED)
}

/// Declare `ABILITIES` on `profile`, right after it opened and before any watch, when the embedded client takes them.
/// The client keeps it in memory only, so every open declares again; one that failed to open declared nothing, and
/// the next open does. Gives the names the client knows, sorted (none when nothing was declared).
pub(crate) fn declare_abilities(profile: &mut Profile) -> Vec<String> {
    let abilities = abilities_for(&mousse_spaces_client::CAPABILITIES);
    if abilities.is_empty() {
        return Vec::new();
    }
    let names: Vec<String> = abilities.iter().map(|name| (*name).to_owned()).collect();
    profile.declare_abilities(&names)
}

/// Send `groups.names {"long":true}` unless `held` says it was answered. A
/// failure leaves it for the next open, and sending it again changes nothing.
async fn opt_in_long_names<Fut>(held: &AtomicBool, send: impl FnOnce() -> Fut)
where
    Fut: Future<Output = Result<serde_json::Value, SpacesError>>,
{
    if held.load(Ordering::SeqCst) {
        return;
    }
    if send().await.is_ok_and(|answer| answer["long"] == true) {
        held.store(true, Ordering::SeqCst);
    }
}

/// This process reads names of any length from now on, as `profile` is opened.
async fn hold_long_names(profile: &mut Profile) {
    opt_in_long_names(&LONG_NAMES_HELD, || async move {
        let answer = profile.request(Operation::Names, r#"{"long":true}"#).await;
        answer.map_err(SpacesError::from)
    })
    .await;
}

#[uniffi::export]
impl PhoneSpacesProfile {
    /// The permission methods this build implements at all. A Group offers
    /// only those `groups.features` also lists for it.
    pub fn permission_methods(&self) -> Vec<String> {
        permission_methods()
    }

    #[uniffi::constructor]
    pub fn new(
        config: SpacesProfileConfig,
        signer: Box<dyn PlatformSpacesSigner>,
    ) -> Result<Arc<Self>, SpacesError> {
        let first = if config.address.is_empty() {
            // A clean phone: nothing else may name a server.
            if !(config.ca_der.is_empty()
                && config.spki_sha256.is_empty()
                && config.server_public_key_sec1.is_empty()
                && config.enrollments.is_empty())
            {
                return Err(failure("invalid_request"));
            }
            None
        } else {
            Some(SpacesServer {
                address: config.address,
                ca_der: config.ca_der,
                spki_sha256: config.spki_sha256,
                server_public_key_sec1: config.server_public_key_sec1,
                enrollments: config.enrollments,
            })
        };
        let platform: Arc<dyn PlatformSpacesSigner> = Arc::from(signer);
        let servers = first
            .into_iter()
            .chain(config.servers)
            .map(|server| private_server(server, &platform))
            .collect::<Result<Vec<_>, _>>()?;
        // A signing key belongs to one server, as on the desktop.
        let mut homes = HashMap::new();
        for (home, server) in servers.iter().enumerate() {
            for entry in &server.enrollments {
                let key = entry.signer.public_key().as_bytes().to_vec();
                if *homes.entry(key).or_insert(home) != home {
                    return Err(failure("invalid_request"));
                }
            }
        }
        let mut profile = Profile::open_servers(
            Path::new(&config.private_root),
            config
                .profile_id
                .try_into()
                .map_err(|_| failure("invalid_request"))?,
            servers,
        )?;
        // Before any connection opens. Never inside a runtime: the next open tries again.
        if tokio::runtime::Handle::try_current().is_err() {
            if let Ok(runtime) = crate::pairing::runtime() {
                runtime.block_on(hold_long_names(&mut profile));
            }
        }
        declare_abilities(&mut profile);
        // The app is not known to be in front yet.
        let connections = profile.connections();
        connections.keep(false);
        Ok(Arc::new_cyclic(|me| Self {
            me: me.clone(),
            profile: Arc::new(Turns::new(Some(profile))),
            busy: Mutex::new(()),
            watches: Mutex::new(HashMap::new()),
            revisions: Mutex::new(HashMap::new()),
            word: tokio::sync::watch::Sender::new(()),
            alive: tokio::sync::watch::Sender::new(()),
            open: tokio::sync::watch::Sender::new(false),
            network: tokio::sync::watch::Sender::new(()),
            connections,
            listener: RwLock::new(None),
            closed: AtomicBool::new(false),
        }))
    }

    /// A clean phone profile with no provisioned server: it adds the private
    /// servers it uses, each confirmed by the person, and keeps them in the
    /// profile's database under `private_root`. `profile_id` must be 16 bytes.
    #[uniffi::constructor]
    pub fn local(
        private_root: String,
        profile_id: Vec<u8>,
        signer: Box<dyn PlatformSpacesSigner>,
    ) -> Result<Arc<Self>, SpacesError> {
        if profile_id.len() != 16 {
            return Err(failure("invalid_request"));
        }
        Self::new(
            SpacesProfileConfig {
                private_root,
                profile_id,
                address: String::new(),
                ca_der: Vec::new(),
                spki_sha256: Vec::new(),
                server_public_key_sec1: Vec::new(),
                enrollments: Vec::new(),
                servers: Vec::new(),
            },
            signer,
        )
    }

    /// Call from a native worker. A concurrent or reentrant call fails fast.
    /// Only `groups.history` and `groups.picture.read` may be asked for next to
    /// another request, from a worker of their own: they give way to that
    /// request, and older pages end with `cancelled` once newer ones were asked
    /// for. `waited_ms` is how long the
    /// call waited for its worker: a read the app gave up on does not run.
    /// Only the embedded library parses the original JSON object. A
    /// `groups.private.*` operation fails with `no_watch` unless the watch of
    /// its Group is up.
    pub fn request(
        &self,
        operation: String,
        input_json: String,
        waited_ms: u64,
    ) -> Result<String, SpacesError> {
        if tokio::runtime::Handle::try_current().is_ok() {
            return Err(failure("busy"));
        }
        if !watch_allows(&self.watches, &operation, &input_json) {
            return Err(failure("no_watch"));
        }
        let gives_way = matches!(operation.as_str(), "groups.history" | "groups.picture.read");
        let _busy = if gives_way { None } else { Some(acquire(&self.busy)?) };
        let runtime = crate::pairing::runtime().map_err(|_| failure("unavailable"))?;
        let op: Operation = serde_json::from_value(serde_json::Value::String(operation))
            .map_err(|_| failure("unsupported"))?;
        if !offered(op) {
            return Err(failure("unsupported"));
        }
        let left = READ_LIMIT.saturating_sub(Duration::from_millis(waited_ms));
        let result = if gives_way {
            let read = async |profile: &mut _| ask(profile, op, &input_json).await;
            runtime.block_on(within(left, async {
                if matches!(op, Operation::PictureRead) {
                    return self.profile.last(read).await;
                }
                let done = self.profile.aside(read).await;
                done.unwrap_or_else(|| Err(failure("cancelled")))
            }))?
        } else {
            let request = async {
                let mut profile = self.profile.lock().await;
                let answer = ask(&mut profile, op, &input_json).await;
                // Under the profile lock, so a watch starts either before this was read or from it on.
                if let (Operation::Info, Ok(answer)) = (op, &answer) {
                    note_revision(&self.revisions, answer);
                }
                answer
            };
            match op {
                op if bounded(op) => {
                    runtime.block_on(within(left, request))?
                }
                _ => runtime.block_on(request)?,
            }
        };
        serde_json::to_string(&result).map_err(|_| failure("unavailable"))
    }

    /// Release the exclusive database and callback. Retry after any active
    /// call. A read of older pages ends for it. Every watch ends at once, also
    /// when it has to be retried, and the listener is told nothing after it.
    pub fn shutdown(&self) -> Result<(), SpacesError> {
        if tokio::runtime::Handle::try_current().is_ok() {
            return Err(failure("busy"));
        }
        self.end_watches();
        let _busy = acquire(&self.busy)?;
        let runtime = crate::pairing::runtime().map_err(|_| failure("unavailable"))?;
        let profile = runtime.block_on(self.profile.lock()).take();
        drop(profile);
        Ok(())
    }

    /// Receives the `groups.changed` events of this profile's watches. Do not
    /// call this or `shutdown` from the listener itself.
    pub fn set_groups_listener(&self, listener: Box<dyn GroupsEvents>) {
        if let Ok(mut slot) = self.listener.write() {
            if !self.closed.load(Ordering::SeqCst) {
                *slot = Some(Arc::from(listener));
            }
        }
    }

    /// Whether the app is in front. Watches and connections are kept only then; it starts false.
    pub fn set_foreground(&self, open: bool) {
        self.open.send_replace(open);
        keep_anew(&self.connections, &self.open);
    }

    /// The phone is on another network: each watch starts again, and each request on a new connection.
    pub fn network_changed(&self) {
        self.network.send_modify(|_| {});
        keep_anew(&self.connections, &self.open);
    }

    /// Watch these channels of a Group on a private server until `unwatch` or
    /// `shutdown`, while the app is in front and whatever becomes of the
    /// connection, as `PhoneNetEngine::hosted_watch` does on a hosted session:
    /// the same `groups.changed` events go to this profile's listener (see
    /// `live.rs`). `places` names the channels whose messages the app keeps,
    /// each with the last place it has, empty for none: their events go on
    /// from there. Returns at once, never behind a request; called again, it
    /// only changes the channels.
    pub fn watch(
        &self,
        group_id: String,
        channel_ids: Vec<String>,
        places: HashMap<String, String>,
    ) -> Result<(), SpacesError> {
        if group_id.is_empty() || channel_ids.is_empty() || channel_ids.iter().any(String::is_empty)
        {
            return Err(failure("invalid_request"));
        }
        let runtime = crate::pairing::runtime().map_err(|_| failure("unavailable"))?;
        let mut watches = self.watches.lock().map_err(|_| failure("unavailable"))?;
        // Under the lock that shutdown clears the watches with.
        if self.closed.load(Ordering::SeqCst) {
            return Err(failure("closed"));
        }
        let shown = live::Shown { channels: channel_ids, places };
        if let Some(watched) = watches.get(&group_id) {
            watched.shown.send_replace(shown);
            return Ok(());
        }
        let shown = tokio::sync::watch::Sender::new(shown);
        let signals = live::Signals {
            open: self.open.subscribe(),
            network: self.network.subscribe(),
            session: self.alive.subscribe(),
            word: self.word.subscribe(),
            shown: shown.subscribe(),
        };
        let up = live::Up::default();
        let watch = keep_private(self.me.clone(), group_id.clone(), up.clone(), signals);
        let task = runtime.spawn(watch);
        watches.insert(group_id, Watched { shown, task, up });
        Ok(())
    }

    pub fn unwatch(&self, group_id: String) {
        let watched = self
            .watches
            .lock()
            .ok()
            .and_then(|mut map| map.remove(&group_id));
        drop(watched);
    }
}

impl PhoneSpacesProfile {
    /// End every watch, and tell nothing after this returns.
    fn end_watches(&self) {
        if let Ok(mut watches) = self.watches.lock() {
            self.closed.store(true, Ordering::SeqCst);
            watches.clear();
        }
        // Waits for an event that is being told.
        if let Ok(mut slot) = self.listener.write() {
            self.closed.store(true, Ordering::SeqCst);
            *slot = None;
        }
    }

    fn tell(&self, event: &serde_json::Value) {
        if let Ok(slot) = self.listener.read() {
            if let Some(listener) = slot.as_ref() {
                listener.groups_changed(event.to_string());
            }
        }
    }
}

/// The watch of a Group on a private server. No pass is needed there.
fn keep_private(
    profile: Weak<PhoneSpacesProfile>,
    group: String,
    up: live::Up,
    signals: live::Signals,
) -> impl Future<Output = ()> + Send + 'static {
    let start = {
        let (profile, group) = (profile.clone(), group.clone());
        move |mut input: serde_json::Value| {
            // Held only while a watch starts, so a profile that is gone ends it.
            let (phone, group) = (profile.upgrade(), group.clone());
            async move {
                let phone = phone.ok_or_else(|| failure("closed"))?;
                let mut slot = phone.profile.lock().await;
                live::after_read(&mut input, read_revision(&phone.revisions, &group));
                let profile = slot.as_mut().ok_or_else(|| failure("closed"))?;
                let (ack, watch, owed) = profile.start_watch(&input.to_string()).await?;
                Ok((input, ack, watch, settle(phone.profile.clone(), owed)))
            }
        }
    };
    let renew = || std::future::ready(Err::<(), _>(failure("pass_required")));
    let tell = move |event: serde_json::Value| {
        if let Some(phone) = profile.upgrade() {
            phone.tell(&event);
        }
    };
    live::keep(group, up, signals, start, renew, tell)
}

/// Do what a watch that began still owes its Group, once the app asks nothing
/// for a moment: remove again what a server that was restored from a copy
/// brought back, tell the Group what this phone takes past the old caps, and
/// read what all of the owner's devices take, which is told as `uncapped`.
/// Approval cards are left to the owner's computer, which runs the bots.
fn settle<T: AsProfile + Send + 'static>(turns: Arc<Turns<T>>, owed: Vec<Owed>) -> Work<'static, Option<serde_json::Value>> {
    Box::pin(async move {
        let mut said = None;
        for owed in owed.into_iter().filter(|owed| !matches!(owed, Owed::Cards { .. })) {
            let work = turns.quiet(|slot| {
                let owed = owed.clone();
                Box::pin(async move { slot.as_profile()?.settle(&owed).await })
            });
            said = work.await.or(said);
        }
        said
    })
}

/// A profile, or the place of one that may have been given up.
trait AsProfile {
    fn as_profile(&mut self) -> Option<&mut Profile>;
}

impl AsProfile for Profile {
    fn as_profile(&mut self) -> Option<&mut Profile> {
        Some(self)
    }
}

impl AsProfile for Option<Profile> {
    fn as_profile(&mut self) -> Option<&mut Profile> {
        self.as_mut()
    }
}

/// Whether `operation` may run now: a `groups.private.*` one only while the
/// watch of its Group is up, or the app would not hear of what changes in it.
fn watch_allows(watches: &Mutex<HashMap<String, Watched>>, operation: &str, input: &str) -> bool {
    if !operation.starts_with("groups.private.") {
        return true;
    }
    let Ok(input) = serde_json::from_str::<serde_json::Value>(input) else {
        return false;
    };
    let Some(group) = input["groupId"].as_str() else {
        return false;
    };
    let Ok(watches) = watches.lock() else {
        return false;
    };
    watches.get(group).is_some_and(|watched| watched.up.is_up())
}

/// The app has read this Group.
fn note_revision(revisions: &Mutex<HashMap<String, u64>>, group: &serde_json::Value) {
    let text = |key: &str| group[key].as_str().unwrap_or_default();
    if let (Ok(at), Ok(mut revisions)) = (text("revision").parse(), revisions.lock()) {
        revisions.insert(text("groupId").into(), at);
    }
}

fn read_revision(revisions: &Mutex<HashMap<String, u64>>, group: &str) -> Option<u64> {
    revisions.lock().ok()?.get(group).copied()
}

/// What the app may ask of a profile. Never the owner's own requests, its
/// commits or a wake: those belong to the owner's computer, not a phone.
fn offered(op: Operation) -> bool {
    matches!(
        op,
        Operation::List
            | Operation::Info
            | Operation::ChannelInfo
            | Operation::Audience
            | Operation::Features
            | Operation::RolesList
            | Operation::RolesSave
            | Operation::RolesRemove
            | Operation::RightsRead
            | Operation::RightsSave
            | Operation::RightsAgree
            | Operation::ReceiptsList
            | Operation::Open
            | Operation::History
            | Operation::Send
            | Operation::MessagesGet
            | Operation::MessagesRead
            | Operation::MessagesEdit
            | Operation::MessagesRemove
            | Operation::MessagesAnswer
            | Operation::React
            | Operation::FilesBegin
            | Operation::FilesPart
            | Operation::FilesRead
            | Operation::PictureRead
            | Operation::PictureSet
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
            | Operation::PrivateChannels
            | Operation::PrivateList
            | Operation::PrivateStart
            | Operation::PrivateOpen
            | Operation::PrivateHistory
            | Operation::PrivateSend
            | Operation::PrivatePeople
            | Operation::PrivatePreview
            | Operation::PrivateStatus
            | Operation::RequestsList
            | Operation::RequestsCancel
            | Operation::RequestsConfirm
            | Operation::RequestsMine
            | Operation::ApprovalsList
            | Operation::ApprovalsDecide
            | Operation::ApprovalsRevise
            | Operation::ApprovalsEnd
            // This member's devices: list, link, add (this phone, from a
            // link or IDs, with a key of its own) and revoke.
            | Operation::Devices
            // A private server the person confirms from a link: review
            // reaches it and saves nothing, trust keeps it. Neither needs a
            // Group, and a clean phone starts with no server.
            | Operation::ServerReview
            | Operation::ServerTrust
    )
}

/// The reads, which the app waits for no longer than `READ_LIMIT`.
fn bounded(op: Operation) -> bool {
    matches!(
        op,
        Operation::List
            | Operation::Info
            | Operation::ChannelInfo
            | Operation::Audience
            | Operation::Features
            | Operation::RolesList
            | Operation::RightsRead
            | Operation::ReceiptsList
            | Operation::Open
            | Operation::MessagesGet
            | Operation::MessagesRead
            | Operation::FilesRead
            | Operation::PrivateChannels
            | Operation::PrivateList
            | Operation::PrivateOpen
            | Operation::PrivateHistory
            | Operation::PrivatePreview
            | Operation::PrivateStatus
            | Operation::RequestsList
            | Operation::ApprovalsList
    )
}

/// One request on a profile that is still open.
async fn ask(
    profile: &mut Option<Profile>,
    op: Operation,
    input: &str,
) -> Result<serde_json::Value, SpacesError> {
    let profile = profile.as_mut().ok_or_else(|| failure("closed"))?;
    Ok(profile.request(op, input).await?)
}

mod follow;
mod live;
#[cfg(test)]
mod hosted_tests;
#[cfg(test)]
mod live_tests;
#[cfg(test)]
mod servers_tests;
#[cfg(test)]
mod tests;
// Never in a release build: its module, its calls and its file read.
#[cfg(debug_assertions)]
mod test_roots;
mod turns;

pub(crate) struct Hosted {
    link: Arc<mousse_plus_client::Plus>,
    endpoint: Id,
    root: std::path::PathBuf,
    session: String,
    generation: u64,
    profile: Arc<Turns<Profile>>,
    /// As in [`PhoneSpacesProfile`].
    connections: Connections,
    watches: Mutex<HashMap<String, Watched>>,
    /// The revision of each Group that the app has read.
    revisions: Mutex<HashMap<String, u64>>,
    discovery: Discovery,
    /// Dropped with the session, which ends its stream.
    alive: tokio::sync::watch::Sender<()>,
}

/// A Group the app watches, until it says otherwise or the session ends.
struct Watched {
    shown: tokio::sync::watch::Sender<live::Shown>,
    task: tokio::task::JoinHandle<()>,
    up: live::Up,
}

impl Drop for Watched {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Drop for Hosted {
    fn drop(&mut self) {
        self.abort_watches();
    }
}

impl Hosted {
    fn abort_watches(&self) {
        if let Ok(mut map) = self.watches.lock() {
            map.clear();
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

/// Rows asked for in one page. The list itself has no end but the account's Groups.
const DISCOVERY_PAGE_LIMIT: u64 = 64;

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

#[cfg(test)]
async fn fetch_discovered_spaces<F, Fut>(
    post: F,
    still_current: impl FnMut() -> bool,
) -> Option<(Vec<DiscoveredSpaceRow>, bool)>
where
    F: FnMut(Vec<u8>) -> Fut,
    Fut: std::future::Future<Output = Option<(u16, Vec<u8>)>>,
{
    let (rows, complete, _listed) = fetch_discovery(post, still_current).await?;
    Some((rows, complete))
}

/// The account's Groups as Plus lists them, whether the list is whole, and
/// whether it says which Groups are the account's: Plus lists none while
/// new-device enrollment is off, which says nothing of the Groups opened here.
async fn fetch_discovery<F, Fut>(
    mut post: F,
    mut still_current: impl FnMut() -> bool,
) -> Option<(Vec<DiscoveredSpaceRow>, bool, bool)>
where
    F: FnMut(Vec<u8>) -> Fut,
    Fut: std::future::Future<Output = Option<(u16, Vec<u8>)>>,
{
    let mut after: Option<Id> = None;
    let mut seen_cursors = std::collections::HashSet::<Id>::new();
    let mut seen_spaces = std::collections::HashSet::<Id>::new();
    let mut collected = Vec::new();
    let complete;
    let mut first_page = true;
    // Pages are read until Plus says there are no more. A page that goes on but brings no Group not seen yet, or a
    // cursor given before, ends the list as not whole: a server that only goes round cannot keep the phone reading.
    loop {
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
                return Some((Vec::new(), true, false));
            }
            first_page = false;
        }
        let mut new_space = false;
        for row in &page {
            new_space |= seen_spaces.insert(row.space_id);
        }
        collected.extend(page);
        match next {
            None => {
                complete = true;
                break;
            }
            Some(cursor) => {
                if !new_space || !seen_cursors.insert(cursor) {
                    complete = false;
                    break;
                }
                after = Some(cursor);
            }
        }
    }
    Some((collected, complete, true))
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

/// What Plus last said the account's Groups are.
#[derive(Default)]
struct Discovery {
    started: std::sync::atomic::AtomicU64,
    /// The newest read that was answered, and the answer saved in the profile.
    saved: Mutex<(u64, Option<String>)>,
    /// A change was saved that the app was not told of yet. A list of the app
    /// may save one too, and then be dropped for a newer list that missed it.
    untold: std::sync::atomic::AtomicBool,
    /// Plus told of a change, or can be reached again: what it refused before
    /// may be allowed now.
    word: tokio::sync::watch::Sender<()>,
    marks: Arc<follow::Marks>,
    /// The account's Groups (hex Space IDs) in the last whole list Plus gave,
    /// kept in `LISTED_FILE` under this sign-in's folder so it outlives a
    /// relaunch, and goes with the folder at sign-out. None until one came.
    listed: Mutex<Listed>,
    file: Option<std::path::PathBuf>,
}

#[derive(Default)]
struct Listed {
    ids: Option<std::collections::HashSet<String>>,
    /// The file holds `ids`. A write that failed is tried again with the next read.
    stored: bool,
}

/// Where a sign-in keeps the Groups Plus last listed whole for it.
const LISTED_FILE: &str = "discovery-listed.json";

impl Discovery {
    /// The discovery of the sign-in whose folder is `root`, with what Plus
    /// last listed whole for it there.
    fn at(root: &std::path::Path) -> Self {
        let file = root.join(LISTED_FILE);
        let listed = std::fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Vec<String>>(&bytes).ok())
            .map(|ids| ids.into_iter().collect());
        Discovery {
            listed: Mutex::new(Listed {
                stored: listed.is_some(),
                ids: listed,
            }),
            file: Some(file),
            ..Default::default()
        }
    }

    /// Plus listed these Groups as the account's: all of them (`whole`), or
    /// only some, which adds them and takes none away. True when what is left
    /// out of a list changed, which the app is then told of.
    fn remember(&self, ids: std::collections::HashSet<String>, whole: bool) -> bool {
        let mut listed = self.listed.lock().unwrap();
        let next = match (&listed.ids, whole) {
            (_, true) => ids,
            // Nothing is left out before a whole list came, so a part adds nothing to keep.
            (None, false) => return false,
            (Some(before), false) => before.union(&ids).cloned().collect(),
        };
        let changed = listed.ids.as_ref() != Some(&next);
        if !changed && listed.stored {
            return false;
        }
        listed.stored = match &self.file {
            Some(file) => {
                let mut sorted: Vec<&String> = next.iter().collect();
                sorted.sort();
                let temp = file.with_extension("tmp");
                let written = serde_json::to_vec(&sorted)
                    .ok()
                    .is_some_and(|bytes| std::fs::write(&temp, bytes).is_ok())
                    && std::fs::rename(&temp, file).is_ok();
                if !written {
                    let _ = std::fs::remove_file(&temp);
                }
                written
            }
            None => true,
        };
        listed.ids = Some(next);
        changed
    }

    /// Leave out of a `groups.list` page each Group of the account this
    /// phone has not opened that the last whole list from Plus no longer has:
    /// it was deleted, or the account left it. Only those: a Group that cannot
    /// be reached, or one whose name is still to come, stays. Without a whole
    /// list yet (offline, a read that failed or stopped early) nothing goes.
    fn drop_gone(&self, page: &mut serde_json::Value) {
        let listed = self.listed.lock().unwrap();
        let Some(listed) = listed.ids.as_ref() else {
            return;
        };
        if let Some(groups) = page.get_mut("groups").and_then(|g| g.as_array_mut()) {
            groups.retain(|group| {
                group["discovered"] != true
                    || group["spaceId"]
                        .as_str()
                        .is_none_or(|id| listed.contains(&id.to_ascii_lowercase()))
            });
        }
    }

    /// Read the account's Groups and save them. `always` saves an unchanged
    /// answer too. A failed read changes nothing.
    async fn sync<F, Fut>(
        &self,
        profile: &Turns<Profile>,
        post: F,
        still_current: impl Fn() -> bool,
        always: bool,
    ) where
        F: FnMut(Vec<u8>) -> Fut,
        Fut: std::future::Future<Output = Option<(u16, Vec<u8>)>>,
    {
        let seen = self.marks.begin();
        let read = 1 + self.started.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let Some((spaces, complete, says)) = fetch_discovery(post, &still_current).await else {
            return;
        };
        let payload = discovery_sync_payload(&spaces, complete);
        let listed = says.then(|| {
            spaces
                .iter()
                .filter(|s| s.state == "active")
                .map(|s| mousse_net_io::store::hex(&s.space_id))
                .collect::<std::collections::HashSet<_>>()
        });
        // One that stopped early still owes the rest.
        let seen = seen.filter(|_| complete);
        // Answers are saved one at a time, under the profile lock.
        let mut profile = profile.lock().await;
        let before = {
            let mut saved = self.saved.lock().unwrap();
            // A read that started later knows better than this one.
            if !still_current() || saved.0 > read {
                return;
            }
            // Also when the core itself saved nothing new: it keeps the Groups opened here.
            if listed.is_some_and(|listed| self.remember(listed, complete)) {
                self.untold.store(true, std::sync::atomic::Ordering::SeqCst);
            }
            if saved.1.as_ref() == Some(&payload) {
                saved.0 = read;
                self.marks.read(seen);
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
        self.marks.read(seen);
        if changed {
            self.untold.store(true, std::sync::atomic::Ordering::SeqCst);
        }
    }

    /// Whether there is a change to tell the app of. True once for each, and
    /// then a watch that waits hears of it too.
    fn take_untold(&self) -> bool {
        let untold = self.untold.swap(false, std::sync::atomic::Ordering::SeqCst);
        if untold {
            self.word.send_replace(());
        }
        untold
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

fn run_local_clear(profile: Arc<Turns<Profile>>) {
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
                    #[cfg(debug_assertions)]
                    test_roots::trust_test_roots(self.plus.sandbox(), |roots| {
                        profile.set_hosted_roots(Some(roots))
                    });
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

    /// After each change of whether the app is in front, of the network, and of the session itself.
    pub(crate) fn keep_hosted_anew(&self) {
        let hosted = self.hosted.lock().ok().and_then(|slot| slot.clone());
        if let Some(hosted) = hosted {
            keep_anew(&hosted.connections, &self.app_foreground);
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
        let signals = follow::Signals {
            open: self.app_foreground.subscribe(),
            network: self.network_changes.subscribe(),
            session: hosted.alive.subscribe(),
        };
        let marks = hosted.discovery.marks.clone();
        let link = hosted.link.clone();
        let word = hosted.discovery.word.clone();
        // Held only during a read, so an ended session frees its database.
        let hosted = Arc::downgrade(hosted);
        let plus = self.plus.clone();
        let gen_ref = self.hosted_generation_arc();
        let listener = self.groups_listener.lock().ok().and_then(|g| g.clone());
        let told = listener.clone();
        let open = self.app_foreground.subscribe();
        let list = move || {
            let hosted = hosted.upgrade();
            let open = open.clone();
            let (plus, gen_ref, listener) = (plus.clone(), gen_ref.clone(), listener.clone());
            async move {
                let Some(hosted) = hosted else {
                    return;
                };
                // A read that is under way asks for no more pages once the app closes.
                let wanted = || {
                    *open.borrow()
                        && gen_ref.load(std::sync::atomic::Ordering::SeqCst) == hosted.generation
                        && plus.group_link().is_some_and(|(link, id, _)| {
                            id == hosted.endpoint && Arc::ptr_eq(&link, &hosted.link)
                        })
                };
                hosted
                    .discovery
                    .sync(&hosted.profile, spaces_list(&hosted.link), wanted, false)
                    .await;
                if wanted() && hosted.discovery.take_untold() {
                    tell(&listener, "discovery");
                }
            }
        };
        let connect = move |events: tokio::sync::mpsc::UnboundedSender<_>| {
            mousse_plus_client::GroupsEvents::start_with_callback(
                link.clone(),
                Default::default(),
                Arc::new(move |event| {
                    let _ = events.send(event);
                }),
            )
            .ok()
        };
        runtime.spawn(async move {
            let connected = || {
                word.send_replace(());
                tell(&told, "connected");
            };
            follow::follow(signals, &marks, connect, list, connected).await;
        });
    }

    fn hosted_generation_arc(&self) -> Arc<std::sync::atomic::AtomicU64> {
        self.hosted_generation.clone()
    }

    async fn sync_discovery_for(&self, hosted: &Arc<Hosted>) {
        // Plus told of nothing new since the last read, and would have.
        if hosted.discovery.marks.current() {
            return;
        }
        hosted
            .discovery
            .sync(
                &hosted.profile,
                spaces_list(&hosted.link),
                || hosted.is_current(self),
                true,
            )
            .await;
        // The app may drop this list for a newer one that began before the
        // change was saved. The word starts one that began after it.
        if *self.app_foreground.borrow()
            && hosted.is_current(self)
            && hosted.discovery.take_untold()
        {
            let listener = self.groups_listener.lock().ok().and_then(|g| g.clone());
            tell(&listener, "discovery");
        }
    }
}

/// Tell the app of the account's Groups: `discovery`, they changed, or
/// `connected`, Plus can be reached again.
fn tell(listener: &Option<Arc<dyn GroupsEvents>>, reason: &str) {
    if let Some(listener) = listener {
        listener.groups_changed(
            serde_json::json!({
                "ev": "groups.changed",
                "groupId": "",
                "reason": reason,
                "state": "changed",
                "revision": "0",
                "unread": 0
            })
            .to_string(),
        );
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
            #[cfg(debug_assertions)]
            test_roots::trust_test_roots(self.plus.sandbox(), |roots| {
                profile.set_hosted_roots(Some(roots))
            });
            profile.set_hosted_key_store(self.hosted_adapter())?;
            // Before the profile is shared, so no watch starts without it.
            declare_abilities(&mut profile);
            let generation = self
                .hosted_generation
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
                + 1;
            let discovery = Discovery::at(&root);
            let made = Arc::new(Hosted {
                connections: profile.connections(),
                profile: Arc::new(Turns::new(profile)),
                link,
                endpoint,
                root,
                session: crate::attempt_id(),
                generation,
                watches: Mutex::new(HashMap::new()),
                revisions: Mutex::new(HashMap::new()),
                discovery,
                alive: tokio::sync::watch::Sender::new(()),
            });
            *self.hosted.lock().map_err(|_| failure("unavailable"))? = Some(made.clone());
            self.keep_hosted_anew();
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
                let mut profile = hosted.profile.lock().await;
                hold_long_names(&mut profile).await;
                profile.pending_hosted()
            })?
        };
        Ok(serde_json::json!({
            "sessionId": hosted.session,
            "profileId": mousse_net_io::store::hex(&endpoint),
            "pending": pending,
            // `groups.audience` is answered on this session.
            "audienceV1": true,
            "permissionMethods": permission_methods()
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
        if !hosted_offered(&method) {
            return Err(failure("unsupported"));
        }
        let hosted = self.hosted_snapshot(&session_id)?;
        if !watch_allows(&hosted.watches, &method, &input_json) {
            return Err(failure("no_watch"));
        }
        let runtime = crate::pairing::runtime().map_err(|_| failure("unavailable"))?;
        let current = || hosted.is_current(self);
        if method == "groups.list" && is_first_list_page(&input_json) {
            runtime.block_on(self.sync_discovery_for(&hosted));
            if !current() {
                self.drop_if_session(&hosted);
                return Err(failure("closed"));
            }
        }
        let result = runtime.block_on(self.ask_hosted(&hosted, &method, &input_json));
        if !current() {
            self.drop_if_session(&hosted);
            return Err(failure("closed"));
        }
        let mut result = result?;
        if method == "groups.list" {
            hosted.discovery.drop_gone(&mut result);
        }
        Ok(result.to_string())
    }

    /// Watch these channels of a Group until `hosted_unwatch`, wherever the
    /// app is and whatever becomes of the connection. Returns at once; called
    /// again, it only changes the channels. `places` as in
    /// `PhoneSpacesProfile::watch`. See `live.rs` for what it tells.
    /// `groups.private.*` operations of the Group work only while it is up.
    pub fn hosted_watch(
        &self,
        session_id: String,
        group_id: String,
        channel_ids: Vec<String>,
        places: HashMap<String, String>,
    ) -> Result<String, SpacesError> {
        let hosted = self.hosted_snapshot(&session_id)?;
        if channel_ids.is_empty() || channel_ids.iter().any(String::is_empty) {
            return Err(failure("invalid_request"));
        }
        let runtime = crate::pairing::runtime().map_err(|_| failure("unavailable"))?;
        let mut watches = hosted.watches.lock().map_err(|_| failure("unavailable"))?;
        let shown = live::Shown { channels: channel_ids, places };
        if let Some(watched) = watches.get(&group_id) {
            watched.shown.send_replace(shown);
            return Ok("{}".into());
        }
        let shown = tokio::sync::watch::Sender::new(shown);
        let signals = live::Signals {
            open: self.app_foreground.subscribe(),
            network: self.network_changes.subscribe(),
            session: hosted.alive.subscribe(),
            word: hosted.discovery.word.subscribe(),
            shown: shown.subscribe(),
        };
        let up = live::Up::default();
        let task = runtime.spawn(self.keep_watch(&hosted, group_id.clone(), up.clone(), signals));
        watches.insert(group_id, Watched { shown, task, up });
        Ok("{}".into())
    }

    pub fn hosted_unwatch(&self, session_id: String, group_id: String) {
        let Ok(hosted) = self.hosted_snapshot(&session_id) else {
            return;
        };
        let watched = hosted.watches.lock().ok().and_then(|mut map| map.remove(&group_id));
        drop(watched);
    }
}

impl PhoneNetEngine {
    /// The request itself, a read of a channel within the time the app waits.
    fn ask_hosted<'a>(
        &'a self,
        hosted: &'a Hosted,
        method: &'a str,
        input: &'a str,
    ) -> Pin<Box<dyn Future<Output = Result<serde_json::Value, SpacesError>> + 'a>> {
        let current = move || hosted.is_current(self);
        if matches!(method, "groups.history" | "groups.picture.read") {
            return Box::pin(within(READ_LIMIT, async move {
                let read = async |profile: &mut Profile| {
                    ask_as(profile, hosted, method, input, current).await
                };
                if method == "groups.picture.read" {
                    return hosted.profile.last(read).await;
                }
                let done = hosted.profile.aside(read).await;
                done.unwrap_or_else(|| Err(failure("cancelled")))
            }));
        }
        let request = async move {
            let mut profile = hosted.profile.lock().await;
            ask_as(&mut profile, hosted, method, input, current).await
        };
        if is_hosted_read(method) {
            return Box::pin(within(READ_LIMIT, request));
        }
        if !matches!(method, "groups.open" | "groups.messages.read") {
            return Box::pin(request);
        }
        // Both mark messages as read. One that still waits when the person
        // leaves is given up.
        let front = self.app_foreground.subscribe();
        Box::pin(within(READ_LIMIT, while_in_front(front, request)))
    }

    fn keep_watch(
        &self,
        hosted: &Arc<Hosted>,
        group: String,
        up: live::Up,
        signals: live::Signals,
    ) -> impl std::future::Future<Output = ()> + Send + 'static {
        // Held only while a watch starts, so an ended session frees its database.
        let session = Arc::downgrade(hosted);
        let plus = self.plus.clone();
        let generation = self.hosted_generation_arc();
        let listener = self.groups_listener.lock().ok().and_then(|g| g.clone());
        let current = move || {
            session.upgrade().filter(|hosted| {
                generation.load(std::sync::atomic::Ordering::SeqCst) == hosted.generation
                    && plus.group_link().is_some_and(|(link, id, _)| {
                        id == hosted.endpoint && Arc::ptr_eq(&link, &hosted.link)
                    })
            })
        };
        let start = {
            let (current, group) = (current.clone(), group.clone());
            move |mut input: serde_json::Value| {
                let (hosted, group) = (current(), group.clone());
                async move {
                    let hosted = hosted.ok_or_else(|| failure("closed"))?;
                    let mut profile = hosted.profile.lock().await;
                    live::after_read(&mut input, read_revision(&hosted.revisions, &group));
                    let (ack, watch, owed) = profile.start_watch(&input.to_string()).await?;
                    Ok((input, ack, watch, settle(hosted.profile.clone(), owed)))
                }
            }
        };
        let renew = {
            let (current, group) = (current.clone(), group.clone());
            move || {
                let (hosted, group) = (current(), group.clone());
                async move {
                    let hosted = hosted.ok_or_else(|| failure("closed"))?;
                    let mut profile = hosted.profile.lock().await;
                    let post = |path, body| ask_plus(&hosted.link, path, body);
                    Ok(profile.plus_renew(&group, post).await?)
                }
            }
        };
        let tell = move |event: serde_json::Value| {
            if let (Some(_), Some(listener)) = (current(), &listener) {
                listener.groups_changed(event.to_string());
            }
        };
        live::keep(group, up, signals, start, renew, tell)
    }
}

/// What the app may ask on a hosted session: what it may ask of a private
/// server, the devices of a Group, and a Group's creation and usage, which
/// Plus answers. Nothing else reaches the embedded client.
fn hosted_offered(method: &str) -> bool {
    matches!(method, "groups.usage" | "groups.create" | "groups.cancel")
        || serde_json::from_value(serde_json::Value::String(method.into()))
            .is_ok_and(|op| matches!(op, Operation::Devices) || offered(op))
}

/// The reads on a hosted session that the app waits for no longer than any
/// read. What marks a channel as read and older pages have their own rules.
fn is_hosted_read(method: &str) -> bool {
    matches!(
        method,
        "groups.private.channels"
            | "groups.private.list"
            | "groups.private.open"
            | "groups.private.history"
            | "groups.private.preview"
            | "groups.private.status"
            | "groups.requests.list"
            | "groups.approvals.list"
            | "groups.messages.get"
            | "groups.files.read"
    )
}

/// One request on the profile of `hosted`, as the account it is linked to. On
/// the heap and made here: it is large, and the threads that the app calls from
/// have a small stack.
#[inline(never)]
fn ask_as<'a>(
    profile: &'a mut Profile,
    hosted: &'a Hosted,
    method: &'a str,
    input: &'a str,
    current: impl Fn() -> bool + Copy + 'a,
) -> Pin<Box<dyn Future<Output = Result<serde_json::Value, SpacesError>> + 'a>> {
    let link = &hosted.link;
    Box::pin(async move {
        if !current() {
            return Err(failure("closed"));
        }
        let answer = profile
            .plus_request(method, input, |path, body| async move {
                if !current() {
                    return None;
                }
                ask_plus(link, path, body).await
            })
            .await?;
        // Under the profile lock, so a watch starts either before this was
        // read or from it on.
        if method == "groups.info" {
            note_revision(&hosted.revisions, &answer);
        }
        Ok(answer)
    })
}

/// Do `work` only while the app is in front. The app opens everything anew when
/// it comes back.
async fn while_in_front<T>(
    mut front: tokio::sync::watch::Receiver<bool>,
    work: impl Future<Output = Result<T, SpacesError>>,
) -> Result<T, SpacesError> {
    tokio::select! {
        // Looked at before each step of the work, also the first after a wait.
        biased;
        _ = front.wait_for(|front| !front) => Err(failure("offline")),
        done = work => done,
    }
}

/// One request to Plus as the linked account; none when no answer came.
async fn ask_plus(
    link: &Arc<mousse_plus_client::Plus>,
    path: &'static str,
    body: Vec<u8>,
) -> Option<(u16, Vec<u8>)> {
    match link.post_bearer_raw(path, &body, 2).await {
        Ok(answer) => Some(answer),
        // No longer linked reads as the refusal it is, not as no answer.
        Err(error) if error.is_signed_out() => Some((401, Vec::new())),
        Err(_) => None,
    }
}
