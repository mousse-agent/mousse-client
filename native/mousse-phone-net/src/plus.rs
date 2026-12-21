//! Mousse Plus on the phone: sign-in through the browser with the app's own
//! return link (`com.ryspa.mousse:/plus/return`), the cached Plus status,
//! unlink, and the account trust state ([`crate::account`]).
//!
//! The shared `mousse-plus-client` does the work; this module gives it the
//! phone's folder, a Plus key file and a log, and turns its events into the
//! plugin's.
//!
//! Each Plus URL has its own folder (`plus/<origin hash>/`): its client
//! state, Plus key and account state. Opening another URL leaves the first
//! one's pin and checkpoint as they were, and the two servers never see the
//! same Plus key.

use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

use mousse_net_core::{
    identity::{PublicKey, SoftwareKey},
    relay::proof::RelayId,
    relay_endpoint::RelayEndpoint,
};
use mousse_net_io::{
    rng::os_rng,
    store::{hex, write_atomic_checked},
    SystemClock,
};
use mousse_plus_client::account_client::AccountClient;
use mousse_plus_client::{
    client::ReturnTarget, proto::FleetEntry, Failure, KeyLoad, Plus, PlusKeyStore, PlusSigner, Returned, Settings,
};
use serde_json::Value as Json;
use sha2::{Digest, Sha256};
use tokio::{sync::mpsc, time};

use crate::account::PhoneAccount;
use crate::identity::MobileIdentity;
use crate::{routes::RelayDestination, secret_file, EngineRelayKind};

/// The Plus folder, inside the engine's sandbox: the saved URL, and a
/// folder per Plus URL ([`url_folder`]).
const PLUS_DIR: &str = "plus";
/// The Plus URL the app last opened, so a cold start (the browser handing a
/// code back to a killed app) reopens it before the app asks.
const URL_FILE: &str = "plus-url";
/// In each Plus URL's folder: that URL, so a code the app link brings back
/// (which names no Plus) can find the folder whose sign-in waits for it.
const FOLDER_URL_FILE: &str = "url";
/// The phone's Plus key for one Plus URL: a P-256 software key in an
/// owner-only file in the non-backed-up sandbox, apart from the identity
/// key (Plus never learns the identity key).
const KEY_FILE: &str = "plus-key.json";

/// The folder of a Plus URL's state, under the Plus folder: the first 16
/// bytes of its origin's SHA-256, in hex.
pub(crate) fn url_folder(url: &str) -> String {
    hex(&Sha256::digest(url.as_bytes())[..16])
}

/// Account kind a phone declares on every link: a client app.
const CLIENT_APP: u64 = 0;

/// Why a Plus call failed, as the plugin reports it: `code` is the shared
/// client's error word, or for a local failure its reason code
/// (`plus_key_create`, `state_file`, ...). `retry_after`: the seconds Plus
/// asked to wait, when it gave them (`rate_limited`, `unavailable`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlusFailure {
    pub code: String,
    pub detail: String,
    pub retry_after: Option<u64>,
}

impl From<Failure> for PlusFailure {
    fn from(failure: Failure) -> Self {
        let code = failure
            .local_code()
            .map(str::to_owned)
            .unwrap_or_else(|| failure.word());
        Self {
            code,
            detail: failure.to_string(),
            retry_after: failure.retry_after().map(|wait| wait.as_secs()),
        }
    }
}

impl PlusFailure {
    pub(crate) fn new(code: &str, detail: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            detail: detail.into(),
            retry_after: None,
        }
    }
}

/// A Plus event, as the plugin forwards it.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct PlusEvent {
    /// `link` (a sign-in ended or the phone was unlinked), `status` (account
    /// and usage refreshed) or `state` (where the phone stands with Plus
    /// changed).
    pub kind: String,
    /// `link`: `approved`, `denied`, `expired`, `gone`, `unlinked` or
    /// `code_rejected`. `state`: as [`PlusStatus::state`].
    pub state: Option<String>,
    /// `link` approved: the account it was approved in (its email).
    pub linked_account: Option<String>,
    /// `state` offline: since when Plus has not answered (Unix seconds).
    pub since: Option<u64>,
    /// `link` unlinked: Plus had already unlinked this phone (it answered
    /// 401 or not_found), so the sign-out was done here only.
    pub already_unlinked: Option<bool>,
}

/// The Plus and account events the plugin listens to. Called on engine
/// threads; must return at once.
#[uniffi::export(callback_interface)]
pub trait PlusEvents: Send + Sync {
    fn plus_changed(&self, event: PlusEvent);
    /// The account status or its devices changed: read them again.
    fn account_changed(&self);
}

/// A sign-in through the browser, started.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct PlusLinkStart {
    /// The page to open in the browser (it holds the verifier: never log
    /// it). None from an older Plus that takes no return link: the person
    /// types `user_code` at `verify_url` instead.
    pub browser_url: Option<String>,
    pub user_code: String,
    pub verify_url: String,
    pub expires_at: u64,
}

/// A sign-in waiting for the browser.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct PlusPendingLink {
    pub user_code: String,
    pub verify_url: String,
    pub expires_at: u64,
    pub browser_url: Option<String>,
}

/// What the phone knows of Plus now, from its cache (no network).
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct PlusStatus {
    /// The Plus URL, or None when the app has not opened Plus.
    pub url: Option<String>,
    /// `unlinked`, `linking` (a sign-in waits for the browser), `connected`,
    /// `degraded` or `offline` (linked, and Plus has not answered since `since`).
    pub state: String,
    pub link: Option<PlusPendingLink>,
    /// The last sign-in result: `approved`, `denied`, `expired` or `gone`.
    pub link_result: Option<String>,
    /// The account the phone was linked in (its email), when Plus named it.
    pub linked_account: Option<String>,
    /// `active`, `past_due`, `cancelled` or `none`; None before the first
    /// refresh.
    pub plan: Option<String>,
    pub period_ends_at: Option<u64>,
    /// When account and usage were last fetched (Unix seconds, 0 never).
    pub fetched_at: u64,
    /// `offline`: Plus has not answered since then (Unix seconds).
    pub since: Option<u64>,
}

impl PlusStatus {
    /// Linked to Plus, whether it answers now or not.
    pub fn linked(&self) -> bool {
        matches!(self.state.as_str(), "connected" | "degraded" | "offline")
    }

    pub(crate) fn off() -> Self {
        Self {
            url: None,
            state: "unlinked".into(),
            link: None,
            link_result: None,
            linked_account: None,
            plan: None,
            period_ends_at: None,
            fetched_at: 0,
            since: None,
        }
    }

    /// The shared client's status JSON (`Plus::status`) as a record.
    pub(crate) fn of(status: &Json) -> Self {
        let text = |v: &Json| v.as_str().map(str::to_owned);
        let link = status
            .get("link")
            .filter(|l| l.is_object())
            .map(|l| PlusPendingLink {
                user_code: text(&l["user_code"]).unwrap_or_default(),
                verify_url: text(&l["verify_url"]).unwrap_or_default(),
                expires_at: l["expires_at"].as_u64().unwrap_or(0),
                browser_url: text(&l["browser_url"]),
            });
        Self {
            url: text(&status["url"]),
            state: text(&status["state"]).unwrap_or_else(|| "unlinked".into()),
            link,
            link_result: text(&status["link_result"]),
            linked_account: text(&status["linked_account"]),
            plan: text(&status["account"]["plan"]),
            period_ends_at: status["account"]["period_ends_at"].as_u64(),
            fetched_at: status["fetched_at"].as_u64().unwrap_or(0),
            since: status["since"].as_u64(),
        }
    }
}

/// A shared-client event (`plus.link`, `plus.status`, `plus.state`) as a
/// plugin event; None for one the app does not need.
pub(crate) fn event_of(event: &Json) -> Option<PlusEvent> {
    let text = |key: &str| event[key].as_str().map(str::to_owned);
    let kind = match event["ev"].as_str()? {
        "plus.link" => "link",
        "plus.status" => "status",
        "plus.state" => "state",
        _ => return None,
    };
    Some(PlusEvent {
        kind: kind.into(),
        state: if kind == "status" {
            None
        } else {
            text("state")
        },
        linked_account: if kind == "link" {
            text("linked_account")
        } else {
            None
        },
        since: event["since"].as_u64().filter(|_| kind == "state"),
        already_unlinked: event["already_unlinked"]
            .as_bool()
            .filter(|_| kind == "link"),
    })
}

/// The Mousse ID profile: a username and a picture (mousse-plus-client
/// `profile()`). The app shows it wherever the account appears.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct PlusProfile {
    /// None until one is chosen.
    pub username: Option<String>,
    /// None for no picture.
    pub avatar_url: Option<String>,
    /// Changes whenever the profile does.
    pub revision: u64,
}

impl From<mousse_plus_client::proto::Profile> for PlusProfile {
    fn from(profile: mousse_plus_client::proto::Profile) -> Self {
        Self {
            username: profile.username,
            avatar_url: profile.avatar_url,
            revision: profile.revision,
        }
    }
}

/// One picture of the designed set (`avatar_defaults()`).
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct PlusAvatarDefault {
    pub id: String,
    pub url: String,
}

/// Whether a username is free now (`check_username()`): if not, why
/// (`taken`, `invalid`, `reserved`) and a name Plus suggests.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct PlusUsernameCheck {
    pub available: bool,
    pub reason: Option<String>,
    pub suggestion: Option<String>,
}

impl From<mousse_plus_client::proto::UsernameCheck> for PlusUsernameCheck {
    fn from(check: mousse_plus_client::proto::UsernameCheck) -> Self {
        match check {
            mousse_plus_client::proto::UsernameCheck::Available => Self {
                available: true,
                reason: None,
                suggestion: None,
            },
            mousse_plus_client::proto::UsernameCheck::Unavailable { reason, suggestion } => Self {
                available: false,
                reason: (!reason.is_empty()).then_some(reason),
                suggestion,
            },
        }
    }
}

/// A profile call's failure. A Plus that answers 404 has no profiles yet
/// (the server side isn't there): `profile_unavailable`, which the app
/// takes as "no profiles", as for an engine without these calls.
fn profile_failure(failure: Failure) -> PlusFailure {
    match &failure {
        Failure::Plus(e) if e.status == 404 => {
            PlusFailure::new("profile_unavailable", failure.to_string())
        }
        _ => PlusFailure::from(failure),
    }
}

/// The Plus key in an owner-only file.
pub(crate) struct FilePlusKeys {
    path: PathBuf,
}

impl FilePlusKeys {
    pub(crate) fn new(dir: &Path) -> Self {
        Self {
            path: dir.join(KEY_FILE),
        }
    }

    fn set_aside_paths(&self) -> impl Iterator<Item = PathBuf> {
        let prefix = format!("{KEY_FILE}.lost-");
        let dir = self
            .path
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_default();
        std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter(move |e| e.file_name().to_string_lossy().starts_with(&prefix))
            .map(|e| e.path())
    }
}

impl PlusKeyStore for FilePlusKeys {
    fn load(&self) -> KeyLoad {
        let lost = || KeyLoad::Lost(format!("{KEY_FILE} is not a key"));
        match secret_file::read(&self.path) {
            secret_file::Read::Secret(secret) => match SoftwareKey::from_secret_bytes(&secret) {
                Ok(key) => KeyLoad::Key(Arc::new(key)),
                Err(_) => lost(),
            },
            secret_file::Read::NotAKey => lost(),
            secret_file::Read::None => KeyLoad::None,
            secret_file::Read::Failed(e) => KeyLoad::Failed(format!("{KEY_FILE}: {e}")),
        }
    }

    fn has_set_aside(&self) -> bool {
        self.set_aside_paths().next().is_some()
    }

    fn create(&self, _fresh: bool) -> Result<Arc<dyn PlusSigner>, String> {
        let key = SoftwareKey::generate(&mut os_rng());
        secret_file::write(&self.path, &key.secret_bytes())?;
        Ok(Arc::new(key))
    }

    fn set_aside(&self, now: u64) -> Result<(), String> {
        let aside = self.path.with_file_name(format!("{KEY_FILE}.lost-{now}"));
        std::fs::rename(&self.path, aside).map_err(|e| e.to_string())
    }
}

/// Drop the link from the Plus state file in `dir`, as an unlink Plus took
/// would: the endpoint, the account and usage it named, the last result and
/// the relay requests. The Plus key stays (a new sign-in makes a new link
/// with it). The account client's view of that account goes too.
fn forget_link_in(dir: &Path) -> Result<(), PlusFailure> {
    let failed = |e: String| PlusFailure::new("state_file", e);
    let path = dir.join(mousse_plus_client::client::PLUS_FILE);
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(failed(e.to_string())),
    };
    let mut file: Json = serde_json::from_slice(&bytes).map_err(|e| failed(e.to_string()))?;
    if let Some(map) = file.as_object_mut() {
        for key in ["endpoint_id", "link", "link_result", "account", "usage"] {
            map.insert(key.into(), Json::Null);
        }
        map.remove("linked_account");
        map.insert("fetched_at".into(), Json::from(0));
        map.insert("lease_requests".into(), Json::Object(Default::default()));
        map.insert(
            "admission_requests".into(),
            Json::Object(Default::default()),
        );
    }
    let bytes = serde_json::to_vec(&file).map_err(|e| failed(e.to_string()))?;
    write_atomic_checked(&path, &bytes).map_err(|f| failed(f.error.to_string()))?;
    match std::fs::remove_file(dir.join(mousse_plus_client::account_client::STATE_FILE)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(failed(e.to_string())),
        _ => Ok(()),
    }
}

const FLEET_REFRESH: Duration = Duration::from_secs(300);
const FLEET_RETRY: Duration = Duration::from_secs(30);
const FLEET_READ_WITHIN: Duration = Duration::from_secs(10);

/// Match the same relay ID and advertised endpoint that the helper reads from Plus.
fn fleet_destinations(entries: Vec<FleetEntry>) -> HashSet<RelayDestination> {
    entries
        .into_iter()
        .filter_map(|entry| {
            let key = PublicKey::from_sec1(&entry.identity_key).ok()?;
            Some((RelayId::of(&key), entry.endpoints))
        })
        .flat_map(|(relay, endpoints)| {
            endpoints
                .into_iter()
                .filter_map(move |endpoint| RelayEndpoint::parse(&endpoint).map(|parsed| (relay, parsed)))
        })
        .collect()
}

struct RelayFleet {
    link: [u8; 16],
    read_after: time::Instant,
    destinations: HashSet<RelayDestination>,
}

struct Opened {
    url: String,
    dir: PathBuf,
    plus: Arc<Plus>,
    account: Arc<PhoneAccount>,
    /// The client role of account trust (reaching the account's computers
    /// with no pairing), opened on first use.
    client: Mutex<Option<Arc<AccountClient>>>,
    relay_fleet: Arc<Mutex<Option<RelayFleet>>>,
    pump: tokio::task::JoinHandle<()>,
}

impl Drop for Opened {
    fn drop(&mut self) {
        self.pump.abort();
        self.account.stop();
        // Its sign-in poll and refresh end, and it writes nothing more, so a
        // client opened on the same folder later is the only one there.
        self.plus.close();
    }
}

/// The phone's Plus client, opened for one Plus URL at a time.
pub(crate) struct PhonePlus {
    dir: PathBuf,
    identity: Arc<MobileIdentity>,
    listener: Arc<Mutex<Option<Arc<dyn PlusEvents>>>>,
    opened: Mutex<Option<Opened>>,
    /// Whether the app is in the foreground, kept for a client opened
    /// later. Changed with the `opened` lock held.
    foreground: AtomicBool,
    /// Held while the open URL is chosen: by `open`, and by a returned code
    /// from finding its URL to handing the code in, so an `open` from the
    /// app can't switch URLs in between.
    selecting: Mutex<()>,
    /// Looks the Plus host up: every address it has is raced.
    resolver: Arc<dyn mousse_plus_client::Resolver>,
    /// What this phone's device mark is made from (the app's
    /// `device_source`), given to each client opened: a new link sends the
    /// mark, so Plus can offer to replace this phone's old entry after its
    /// data was cleared. None: no mark. Never logged.
    device_source: Option<Vec<u8>>,
}

fn log() -> mousse_plus_client::Log {
    Arc::new(|line: &str| {
        #[cfg(debug_assertions)]
        eprintln!("mousse-plus: {line}");
        #[cfg(not(debug_assertions))]
        let _ = line;
    })
}

impl PhonePlus {
    pub(crate) fn new(
        identity: Arc<MobileIdentity>,
        sandbox: &Path,
        device_source: Option<Vec<u8>>,
    ) -> Self {
        Self {
            dir: sandbox.join(PLUS_DIR),
            identity,
            listener: Arc::new(Mutex::new(None)),
            opened: Mutex::new(None),
            foreground: AtomicBool::new(true),
            selecting: Mutex::new(()),
            resolver: mousse_plus_client::system_resolver(),
            // An empty source would give every such phone the same mark.
            device_source: device_source.filter(|source| !source.is_empty()),
        }
    }

    pub(crate) fn set_listener(&self, listener: Arc<dyn PlusEvents>) {
        *self.listener.lock().unwrap() = Some(listener);
    }

    /// Open Plus at `url` (an `https://` origin), remembered for the next
    /// start. Opening the URL already open changes nothing; another URL
    /// opens its own folder, and the first URL's folder stays as it was.
    ///
    /// The URL is saved first. If the save fails before the file is
    /// replaced, the open client stays; once the file names the new URL,
    /// the new URL opens (and the save error is still reported), so a
    /// restart opens what this call left open. The old client is closed (its
    /// sign-in poll and account worker stop, and it writes nothing more)
    /// before the new one reads its folder.
    pub(crate) fn open(&self, url: &str) -> Result<PlusStatus, PlusFailure> {
        let _selecting = self.selecting.lock().unwrap();
        self.open_selected(url)
    }

    /// [`Self::open`] with the `selecting` lock held.
    fn open_selected(&self, url: &str) -> Result<PlusStatus, PlusFailure> {
        let url = mousse_plus_client::check_plus_url(url.trim())
            .map_err(|e| PlusFailure::new("bad_url", e))?;
        let opened_now = {
            let mut opened = self.opened.lock().unwrap();
            if opened.as_ref().is_some_and(|o| o.url == url) {
                return Ok(PlusStatus::of(&opened.as_ref().unwrap().plus.status()));
            }
            let saved = std::fs::create_dir_all(&self.dir)
                .map_err(|e| (e.to_string(), false))
                .and_then(|()| {
                    write_atomic_checked(&self.dir.join(URL_FILE), url.as_bytes())
                        .map_err(|f| (f.error.to_string(), f.in_place))
                });
            let save_error = match saved {
                Ok(()) => None,
                Err((e, true)) => Some(PlusFailure::new("state_file", e)),
                Err((e, false)) => return Err(PlusFailure::new("state_file", e)),
            };
            *opened = None;
            let made = self.make(&url).map(|made| {
                let status = PlusStatus::of(&made.plus.status());
                *opened = Some(made);
                status
            });
            match (made, save_error) {
                (Ok(_), Some(e)) | (Err(e), _) => Err(e),
                (Ok(status), None) => Ok(status),
            }
        };
        // The old client is gone either way: its status, account and devices
        // are replaced by the new URL's (or by none).
        let listener = self.listener.lock().unwrap().clone();
        if let Some(listener) = listener {
            listener.plus_changed(PlusEvent {
                kind: "status".into(),
                state: None,
                linked_account: None,
                since: None,
                already_unlinked: None,
            });
            listener.account_changed();
        }
        opened_now
    }

    /// The open client, reopening the URL saved by an earlier run.
    fn current(&self) -> Result<(Arc<Plus>, Arc<PhoneAccount>), PlusFailure> {
        let mut opened = self.opened.lock().unwrap();
        if opened.is_none() {
            if let Some(url) = self.saved_url() {
                *opened = Some(self.make(&url)?);
            }
        }
        opened
            .as_ref()
            .map(|o| (o.plus.clone(), o.account.clone()))
            .ok_or_else(|| PlusFailure::from(Failure::NotConfigured))
    }

    /// The open client, when it is for `expected` (the Plus URL the app
    /// means; none: whichever is open). A returned code may have switched
    /// URLs since the app read them: then this fails as `plus_switched`
    /// instead of acting on another URL. Checked under the `selecting`
    /// lock; a switch after it closes the client returned, so its calls
    /// fail instead of reaching the other URL.
    fn current_for(
        &self,
        expected: Option<&str>,
    ) -> Result<(Arc<Plus>, Arc<PhoneAccount>), PlusFailure> {
        let _selecting = self.selecting.lock().unwrap();
        let found = self.current()?;
        if let Some(expected) = expected {
            let expected = mousse_plus_client::check_plus_url(expected.trim())
                .map_err(|e| PlusFailure::new("bad_url", e))?;
            let open = self.opened.lock().unwrap().as_ref().map(|o| o.url.clone());
            if open.as_deref() != Some(expected.as_str()) {
                return Err(PlusFailure::new(
                    "plus_switched",
                    "Mousse Plus switched to another address",
                ));
            }
        }
        Ok(found)
    }

    fn saved_url(&self) -> Option<String> {
        let text = std::fs::read_to_string(self.dir.join(URL_FILE)).ok()?;
        mousse_plus_client::check_plus_url(text.trim()).ok()
    }

    /// Reopen the saved Plus (a pending sign-in polls again), if any.
    pub(crate) fn resume(&self) {
        let _ = self.current();
    }

    fn make(&self, url: &str) -> Result<Opened, PlusFailure> {
        let runtime =
            crate::pairing::runtime().map_err(|_| PlusFailure::new("local", "no runtime"))?;
        let _entered = runtime.enter();
        let dir = self.dir.join(url_folder(url));
        std::fs::create_dir_all(&dir).map_err(|e| PlusFailure::new("state_file", e.to_string()))?;
        // Best effort: without it a returned code only finds this folder
        // while its URL is the open one.
        if std::fs::read_to_string(dir.join(FOLDER_URL_FILE))
            .ok()
            .as_deref()
            != Some(url)
        {
            let _ = write_atomic_checked(&dir.join(FOLDER_URL_FILE), url.as_bytes());
        }
        let (tx, mut rx) = mpsc::unbounded_channel::<Json>();
        let plus = Plus::open(
            Some(url),
            &dir,
            Arc::new(SystemClock::new()),
            Box::new(FilePlusKeys::new(&dir)),
            Settings::default(),
            log(),
            tx,
            self.resolver.clone(),
        )
        .map_err(|e| PlusFailure::new("bad_url", e))?
        .ok_or_else(|| PlusFailure::from(Failure::NotConfigured))?;
        plus.set_link_kind(CLIENT_APP);
        // One app per phone user: no installs or profiles to keep apart.
        if let Some(source) = &self.device_source {
            plus.set_device_source(source.clone(), Vec::new());
        }
        let account = PhoneAccount::new(
            &dir,
            self.identity.signer(),
            plus.clone(),
            self.listener.clone(),
            self.foreground.load(Ordering::SeqCst),
        );
        {
            let account = Arc::downgrade(&account);
            plus.on_link_change(Arc::new(move || {
                if let Some(account) = account.upgrade() {
                    account.link_changing();
                }
            }));
        }
        let listener = self.listener.clone();
        let account_events = Arc::downgrade(&account);
        let pump = runtime.spawn(async move {
            while let Some(event) = rx.recv().await {
                if event["ev"] == "plus.link" {
                    if let Some(account) = account_events.upgrade() {
                        account.wake();
                    }
                }
                let Some(event) = event_of(&event) else {
                    continue;
                };
                let listener = listener.lock().unwrap().clone();
                if let Some(listener) = listener {
                    listener.plus_changed(event);
                }
            }
        });
        plus.start();
        account.start(runtime.handle());
        Ok(Opened {
            url: url.to_owned(),
            dir,
            plus,
            account,
            client: Mutex::new(None),
            relay_fleet: Arc::new(Mutex::new(None)),
            pump,
        })
    }

    pub(crate) fn status(&self) -> PlusStatus {
        match self.current() {
            Ok((plus, _)) => PlusStatus::of(&plus.status()),
            Err(_) => PlusStatus::off(),
        }
    }

    /// Start a sign-in through the browser that returns to the app link.
    pub(crate) fn link_start(&self, expected: Option<&str>) -> Result<PlusLinkStart, PlusFailure> {
        let (plus, _) = self.current_for(expected)?;
        let runtime =
            crate::pairing::runtime().map_err(|_| PlusFailure::new("local", "no runtime"))?;
        let link = runtime.block_on(plus.link_start_to(ReturnTarget::AppLink))?;
        Ok(PlusLinkStart {
            browser_url: link.browser_url,
            user_code: link.user_code,
            verify_url: link.verify_url,
            expires_at: link.expires_at,
        })
    }

    /// The code the person pasted from the page's **Show code**: it goes
    /// out first.
    pub(crate) fn link_code(&self, code: &str, expected: Option<&str>) -> Result<(), PlusFailure> {
        let (plus, _) = self.current_for(expected)?;
        Ok(plus.link_code(code)?)
    }

    /// The code the app link brought back. Any app can fire that link, so
    /// it is taken like the desktop's loopback listener takes one: queued
    /// behind codes already taken, and at most two per sign-in; wrong codes
    /// can't deny it. A code Plus already refused fails as `code_rejected`,
    /// one past the cap as `code_dropped` (only a pasted code counts then).
    ///
    /// The link names no Plus: the code goes to the Plus URL whose sign-in
    /// waits for it, which opens if another one is open now.
    pub(crate) fn link_returned(&self, code: &str) -> Result<(), PlusFailure> {
        let _selecting = self.selecting.lock().unwrap();
        if let Some(url) = self.waiting_url() {
            let open_url = || self.opened.lock().unwrap().as_ref().map(|o| o.url.clone());
            // A sign-in going on at the open URL (an older Plus's typed code
            // has no return link) goes on: switching would close its client
            // and stop it. The code then meets that URL.
            let busy =
                self.opened.lock().unwrap().as_ref().is_some_and(|o| {
                    o.url != url && PlusStatus::of(&o.plus.status()).link.is_some()
                });
            if open_url().as_deref() != Some(url.as_str()) && !busy {
                if let Err(e) = self.open_selected(&url) {
                    // A switch that took effect (only saving the URL failed)
                    // still gets the code.
                    if open_url().as_deref() != Some(url.as_str()) {
                        return Err(e);
                    }
                }
            }
        }
        let (plus, _) = self.current()?;
        match plus.link_returned(code)? {
            Returned::Queued | Returned::AlreadyQueued => Ok(()),
            Returned::Refused => Err(PlusFailure::new(
                "code_rejected",
                "Plus already refused this code",
            )),
            Returned::Dropped => Err(PlusFailure::new(
                "code_dropped",
                "this sign-in took all the codes the browser may bring back; paste the code instead",
            )),
        }
    }

    /// The Plus URL whose sign-in waits for a code from the browser: the open
    /// (or saved) one if it does, else the one whose sign-in started last.
    fn waiting_url(&self) -> Option<String> {
        let current = self
            .opened
            .lock()
            .unwrap()
            .as_ref()
            .map(|o| o.url.clone())
            .or_else(|| self.saved_url());
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        // An expired sign-in waits for nothing any more.
        let waiting = |folder: &Path, url: &str| {
            Plus::pending_return_link(folder, url).filter(|link| link.expires_at > now)
        };
        if let Some(url) = &current {
            if waiting(&self.dir.join(url_folder(url)), url).is_some() {
                return Some(url.clone());
            }
        }
        std::fs::read_dir(&self.dir)
            .ok()?
            .flatten()
            .filter_map(|entry| {
                let folder = entry.path();
                let text = std::fs::read_to_string(folder.join(FOLDER_URL_FILE)).ok()?;
                let url = mousse_plus_client::check_plus_url(text.trim()).ok()?;
                // The folder must be this URL's own, not one copied elsewhere.
                if folder.file_name()?.to_str()? != url_folder(&url) {
                    return None;
                }
                let link = waiting(&folder, &url)?;
                Some((link.expires_at, url))
            })
            .max()
            .map(|(_, url)| url)
    }

    pub(crate) fn link_cancel(&self, expected: Option<&str>) -> Result<(), PlusFailure> {
        let (plus, _) = self.current_for(expected)?;
        Ok(plus.link_cancel()?)
    }

    /// The account's Mousse ID profile, read from Plus at `expected` (as on
    /// `unlink`): a read meant for a Plus URL no longer open fails as
    /// `plus_switched`.
    pub(crate) fn profile(&self, expected: Option<&str>) -> Result<PlusProfile, PlusFailure> {
        let (plus, _) = self.current_for(expected)?;
        let runtime =
            crate::pairing::runtime().map_err(|_| PlusFailure::new("local", "no runtime"))?;
        runtime
            .block_on(plus.profile())
            .map(PlusProfile::from)
            .map_err(profile_failure)
    }

    /// Set the username, the picture to one of the defaults, or both, in one
    /// write, on the Plus URL `expected` (as on `unlink`).
    pub(crate) fn set_profile(
        &self,
        username: Option<&str>,
        default_id: Option<&str>,
        expected: Option<&str>,
    ) -> Result<PlusProfile, PlusFailure> {
        let (plus, _) = self.current_for(expected)?;
        let runtime =
            crate::pairing::runtime().map_err(|_| PlusFailure::new("local", "no runtime"))?;
        runtime
            .block_on(plus.set_profile(username, default_id))
            .map(PlusProfile::from)
            .map_err(profile_failure)
    }

    /// A picture of the person's own (PNG, JPEG or WebP, at most 5 MB) as the
    /// account's picture, on the Plus URL `expected`. Answers its URL.
    pub(crate) fn upload_avatar(
        &self,
        image: &[u8],
        expected: Option<&str>,
    ) -> Result<String, PlusFailure> {
        let (plus, _) = self.current_for(expected)?;
        let runtime =
            crate::pairing::runtime().map_err(|_| PlusFailure::new("local", "no runtime"))?;
        runtime
            .block_on(plus.upload_avatar(image))
            .map_err(profile_failure)
    }

    /// The pictures a profile may pick by id.
    pub(crate) fn avatar_defaults(&self) -> Result<Vec<PlusAvatarDefault>, PlusFailure> {
        let (plus, _) = self.current()?;
        let runtime =
            crate::pairing::runtime().map_err(|_| PlusFailure::new("local", "no runtime"))?;
        let defaults = runtime
            .block_on(plus.avatar_defaults())
            .map_err(profile_failure)?;
        Ok(defaults
            .into_iter()
            .map(|d| PlusAvatarDefault {
                id: d.id,
                url: d.url,
            })
            .collect())
    }

    /// Whether `username` is free now (a name outside the rule is
    /// `invalid` without asking Plus).
    pub(crate) fn check_username(&self, username: &str) -> Result<PlusUsernameCheck, PlusFailure> {
        let (plus, _) = self.current()?;
        let runtime =
            crate::pairing::runtime().map_err(|_| PlusFailure::new("local", "no runtime"))?;
        runtime
            .block_on(plus.check_username(username))
            .map(PlusUsernameCheck::from)
            .map_err(profile_failure)
    }

    /// Unlink this phone: Plus stops serving it, and its account state goes
    /// (unless a sign-in approved meanwhile linked it again).
    pub(crate) fn unlink(&self, expected: Option<&str>) -> Result<(), PlusFailure> {
        let (plus, account) = self.current_for(expected)?;
        // The link this unlink is for: a sign-in approved meanwhile is another.
        let endpoint = plus.endpoint_id();
        let runtime =
            crate::pairing::runtime().map_err(|_| PlusFailure::new("local", "no runtime"))?;
        match runtime.block_on(plus.unlink()) {
            Ok(()) => {
                account.signed_out();
                Ok(())
            }
            // A phone Plus already unlinked (401, not_found) signs out in
            // `Plus::unlink` itself (`already_unlinked`). Any other failure
            // (Plus can't be reached, or refuses for another reason): signing
            // out still works here; the phone then stays listed in the
            // dashboard until it is unlinked there.
            Err(e) => {
                crate::perf::log(&format!("plus unlink failed, signing out here: {e}"));
                self.sign_out_here(&plus, endpoint)
            }
        }
    }

    /// Forget the link `endpoint` of the open client `plus` on this phone
    /// only: the client closes, its state file drops the link and the account
    /// it named, and the folder opens again signed out. When another client
    /// (another URL) or another link (a sign-in approved meanwhile) is there
    /// by now, it stays, and this fails as `plus_switched`: the sign-out it
    /// was for no longer applies.
    fn sign_out_here(
        &self,
        plus: &Arc<Plus>,
        endpoint: Option<[u8; 16]>,
    ) -> Result<(), PlusFailure> {
        let _selecting = self.selecting.lock().unwrap();
        let mut opened = self.opened.lock().unwrap();
        let Some(current) = opened
            .as_ref()
            .filter(|o| Arc::ptr_eq(&o.plus, plus) && o.plus.endpoint_id() == endpoint)
        else {
            return Err(PlusFailure::new(
                "plus_switched",
                "Mousse Plus changed while signing out",
            ));
        };
        let (url, dir) = (current.url.clone(), current.dir.clone());
        // Closed first: it writes nothing after this.
        *opened = None;
        forget_link_in(&dir)?;
        let made = self.make(&url)?;
        made.account.signed_out();
        *opened = Some(made);
        drop(opened);
        let listener = self.listener.lock().unwrap().clone();
        if let Some(listener) = listener {
            listener.plus_changed(PlusEvent {
                kind: "link".into(),
                state: Some("unlinked".into()),
                linked_account: None,
                since: None,
                already_unlinked: None,
            });
            listener.account_changed();
        }
        Ok(())
    }

    /// The account client of the open Plus URL, and that URL: what dialing
    /// the account's computers takes. It syncs the account itself when a dial
    /// needs it.
    pub(crate) fn account_client(&self) -> Result<(Arc<AccountClient>, String), PlusFailure> {
        self.current()?;
        let opened = self.opened.lock().unwrap();
        let opened = opened
            .as_ref()
            .ok_or_else(|| PlusFailure::from(Failure::NotConfigured))?;
        if !opened.plus.is_linked() {
            return Err(PlusFailure::from(Failure::NotLinked));
        }
        let mut client = opened.client.lock().unwrap();
        if let Some(client) = client.as_ref() {
            return Ok((client.clone(), opened.url.clone()));
        }
        let agreement = opened.account.agreement_key()?;
        let made = AccountClient::open(
            opened.plus.clone(),
            &opened.dir,
            self.identity.signer(),
            agreement,
            Arc::new(SystemClock::new()),
            mousse_net_io::Limits::DEFAULT,
        );
        *client = Some(made.clone());
        Ok((made, opened.url.clone()))
    }

    /// Classify the live relay for connection details without making the dial wait.
    pub(crate) fn relay_kind(&self, destination: &RelayDestination) -> Option<EngineRelayKind> {
        if !self.foreground.load(Ordering::SeqCst) {
            return None;
        }
        let opened = self.opened.lock().unwrap();
        let opened = opened.as_ref()?;
        let link = opened.plus.endpoint_id()?;
        let now = time::Instant::now();
        let mut fleet = opened.relay_fleet.lock().unwrap();
        if let Some(fleet) = fleet
            .as_ref()
            .filter(|fleet| fleet.link == link && now < fleet.read_after)
        {
            return fleet
                .destinations
                .contains(destination)
                .then_some(EngineRelayKind::Mousse);
        }

        let runtime = crate::pairing::runtime().ok()?;
        let read_after = now + FLEET_RETRY;
        *fleet = Some(RelayFleet {
            link,
            read_after,
            destinations: HashSet::new(),
        });
        let cached = opened.relay_fleet.clone();
        let plus = opened.plus.clone();
        runtime.spawn(async move {
            let Ok(Ok(entries)) = time::timeout(FLEET_READ_WITHIN, plus.relays()).await else {
                return;
            };
            let mut cached = cached.lock().unwrap();
            if let Some(fleet) = cached.as_mut().filter(|fleet| {
                fleet.link == link
                    && fleet.read_after == read_after
                    && plus.endpoint_id() == Some(link)
            }) {
                fleet.destinations = fleet_destinations(entries);
                fleet.read_after = time::Instant::now() + FLEET_REFRESH;
            }
        });
        None
    }

    /// The account of the open client, for reads: None when Plus is off or
    /// can't be reopened.
    pub(crate) fn account(&self) -> Option<Arc<PhoneAccount>> {
        self.current_account().ok()
    }

    /// The account of the open client, or why there is none (`plus_off`,
    /// or the saved URL's folder that could not be opened).
    pub(crate) fn current_account(&self) -> Result<Arc<PhoneAccount>, PlusFailure> {
        self.current().map(|(_, account)| account)
    }

    /// The app came to the foreground or the network changed: the account
    /// list is fetched again.
    pub(crate) fn nudge(&self) {
        if let Ok(guard) = self.opened.lock() {
            if let Some(opened) = guard.as_ref() {
                opened.account.wake();
            }
        }
    }

    pub(crate) fn set_foreground(&self, foreground: bool) {
        if let Ok(guard) = self.opened.lock() {
            self.foreground.store(foreground, Ordering::SeqCst);
            if let Some(opened) = guard.as_ref() {
                opened.account.set_foreground(foreground);
            }
        }
    }

    pub(crate) fn group_link(&self) -> Option<(Arc<Plus>, [u8; 16], PathBuf)> {
        let (plus, _) = self.current().ok()?;
        let endpoint = plus.endpoint_id()?;
        let url = PlusStatus::of(&plus.status()).url?;
        let root = self
            .dir
            .join(url_folder(&url))
            .join(format!("groups-{}", hex(&endpoint)));
        Some((plus, endpoint, root))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_current_links_fleet_can_name_the_live_relay() {
        use mousse_plus_client::standin::PlusStandIn;

        let standin = PlusStandIn::start();
        standin.set_browser_returns(false);
        let key = SoftwareKey::generate(&mut os_rng());
        let sandbox = crate::identity::tests::Sandbox::new();
        let identity = sandbox.open(key.public_key(), key);
        let phone = PhonePlus::new(identity, &sandbox.0, None);
        phone.open(&standin.url()).unwrap();
        let link = phone.link_start(None).unwrap();
        assert!(standin.approve(link.browser_url.as_ref().unwrap()).is_some());
        phone
            .link_code(&standin.handoff_code(&link.user_code).unwrap(), None)
            .unwrap();
        let wait_until = |ready: &dyn Fn() -> bool| {
            let deadline = std::time::Instant::now() + Duration::from_secs(8);
            while !ready() {
                assert!(std::time::Instant::now() < deadline, "fixture timed out");
                std::thread::sleep(Duration::from_millis(25));
            }
        };
        wait_until(&|| phone.status().linked());

        let relay_key = SoftwareKey::generate(&mut os_rng()).public_key();
        let relay = RelayId::of(&relay_key);
        standin.set_relays(vec![(
            *relay_key.as_bytes(),
            "test".into(),
            vec!["192.0.2.12:443".into()],
            0,
        )]);
        let endpoint = RelayEndpoint::parse("192.0.2.12:443").unwrap();
        let active = (relay, endpoint.clone());
        wait_until(&|| phone.relay_kind(&active) == Some(EngineRelayKind::Mousse));
        assert_eq!(phone.relay_kind(&(RelayId([0; 32]), endpoint)), None);
        let other = RelayEndpoint::parse("192.0.2.12:8443").unwrap();
        assert_eq!(phone.relay_kind(&(relay, other)), None);

        phone.open(&PlusStandIn::start().url()).unwrap();
        assert_eq!(phone.relay_kind(&active), None);
    }

    /// Plus on two addresses, the first one dead: the phone's requests go
    /// to the other at once, with no wait on the dead one.
    #[test]
    fn plus_answers_from_its_other_address_when_one_is_dead() {
        use mousse_plus_client::{standin::PlusStandIn, ResolveFuture, Resolver};
        use std::net::SocketAddr;

        struct Names(Vec<SocketAddr>);
        impl Resolver for Names {
            fn resolve<'a>(&'a self, _name: &'a str, _port: u16) -> ResolveFuture<'a> {
                Box::pin(async move { Ok(self.0.clone()) })
            }
        }

        let standin = PlusStandIn::start();
        let port: u16 = standin.url().rsplit_once(':').unwrap().1.parse().unwrap();
        // An address nothing listens on any more: connecting is refused.
        let dead = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap();
        let live = SocketAddr::from(([127, 0, 0, 1], port));
        let sandbox = crate::identity::tests::Sandbox::new();
        let key = SoftwareKey::generate(&mut os_rng());
        let identity = sandbox.open(key.public_key(), key);
        let mut phone = PhonePlus::new(identity, &sandbox.0, None);
        phone.resolver = Arc::new(Names(vec![dead, live]));
        phone.open(&format!("http://localhost:{port}")).unwrap();
        let started = std::time::Instant::now();
        let link = phone.link_start(None).unwrap();
        assert!(!link.user_code.is_empty());
        let took = started.elapsed();
        assert!(took < mousse_net_io::pool::STAGGER, "{took:?}");
        drop(phone);
    }

    #[test]
    fn local_failures_report_their_reason_code() {
        let failure = PlusFailure::from(Failure::local("plus_key_create", "keystore refused"));
        assert_eq!(failure.code, "plus_key_create");
        assert_eq!(failure.detail, "keystore refused");
        assert_eq!(PlusFailure::from(Failure::BadCode).code, "bad_code");
        assert_eq!(PlusFailure::from(Failure::NotConfigured).code, "plus_off");
    }

    #[test]
    fn shared_client_events_map_to_plugin_events() {
        let approved = event_of(&serde_json::json!({
            "ev": "plus.link", "state": "approved", "linked_account": "a@b.c"
        }))
        .unwrap();
        assert_eq!(approved.kind, "link");
        assert_eq!(approved.state.as_deref(), Some("approved"));
        assert_eq!(approved.linked_account.as_deref(), Some("a@b.c"));
        let offline = event_of(&serde_json::json!({
            "ev": "plus.state", "state": "offline", "since": 7, "url": "https://api.mousse.work"
        }))
        .unwrap();
        assert_eq!(
            (
                offline.kind.as_str(),
                offline.state.as_deref(),
                offline.since
            ),
            ("state", Some("offline"), Some(7))
        );
        assert!(event_of(&serde_json::json!({"ev": "account"})).is_none());
    }

    #[test]
    fn a_status_reads_the_shared_client_cache() {
        let status = PlusStatus::of(&serde_json::json!({
            "url": "https://api.mousse.work",
            "state": "offline",
            "since": 7,
            "link": null,
            "link_result": "approved",
            "linked_account": "a@b.c",
            "account": {"plan": "active", "period_ends_at": 99},
            "usage": null,
            "fetched_at": 5,
        }));
        assert_eq!((status.state.as_str(), status.since), ("offline", Some(7)));
        assert_eq!(status.linked_account.as_deref(), Some("a@b.c"));
        assert_eq!(status.plan.as_deref(), Some("active"));
        assert_eq!(status.period_ends_at, Some(99));
        assert_eq!(status.link, None);
    }

    #[test]
    fn the_plus_key_file_keeps_one_key_and_sets_a_lost_one_aside() {
        let dir = std::env::temp_dir().join(hex(&mousse_net_io::rng::random_bytes::<8>()));
        std::fs::create_dir_all(&dir).unwrap();
        let keys = FilePlusKeys::new(&dir);
        assert!(matches!(keys.load(), KeyLoad::None));
        let made = keys.create(false).unwrap().public_key();
        match keys.load() {
            KeyLoad::Key(k) => assert_eq!(k.public_key(), made),
            _ => panic!("the key made is loaded"),
        }
        std::fs::write(dir.join(KEY_FILE), b"{}").unwrap();
        assert!(matches!(keys.load(), KeyLoad::Lost(_)));
        assert!(!keys.has_set_aside());
        keys.set_aside(42).unwrap();
        assert!(keys.has_set_aside());
        assert!(matches!(keys.load(), KeyLoad::None));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
