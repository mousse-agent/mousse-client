//! Account trust on the phone (mousse-net `docs/account-trust-design.md`,
//! §4.8 and §7.3): a phone signed in to Mousse Plus posts its member
//! statement and fetches the account's signed device list, checked with
//! the shared `verify_list`, to discover the account's computers.
//!
//! The phone enforces nothing: computers grant access. A list that fails
//! its checks keeps the previous one for discovery. Dialling an account
//! computer (its slot, pair secret and caller key) is not here yet.

use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, MutexGuard,
    },
    time::Duration,
};

use mousse_net_core::{
    account::{
        verify_list, AccountId, AccountKind, AgreementKey, ChainError, EndpointId, KeyPin, Last,
        ListError, Me, MemberStatement, Order, SignedMember, VerifiedList,
    },
    time::UnixTime,
};
use mousse_net_io::{
    rng::{os_rng, random_bytes},
    store::{hex, unhex, write_atomic_checked},
    Limits, SharedSigner,
};
use mousse_plus_client::{Failure, Plus};
use serde::{Deserialize, Serialize};

use crate::plus::PlusEvents;
use crate::secret_file;

/// The account state, in the Plus URL's folder.
const ACCOUNT_FILE: &str = "account.json";
const FILE_VERSION: u32 = 1;
/// This phone's agreement key secret, in its own owner-only file beside
/// the account state, kept across links.
const AGREEMENT_FILE: &str = "account-key.json";

/// While in the foreground the list is fetched again this often (§4.8).
const FOREGROUND_REFRESH: Duration = Duration::from_secs(15 * 60);
/// After a failed round, the next one waits at least this long unless
/// something wakes it.
const RETRY_FIRST: Duration = Duration::from_secs(5);
const RETRY_MAX: Duration = Duration::from_secs(5 * 60);

/// The phone's account state.
#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq, Eq)]
#[serde(default)]
struct StateFile {
    version: u32,
    /// The link (endpoint id, hex) this state belongs to; a new link starts
    /// over.
    endpoint: Option<String>,
    account: Option<String>,
    /// The pinned account key chain (`KeyPin` CBOR, hex).
    pin: Option<String>,
    /// Plus started a new account key chain: only a new link clears it.
    key_changed: bool,
    /// The member statement posted for this link and its request id, and
    /// whether Plus took it.
    statement: Option<String>,
    request: Option<String>,
    posted: bool,
    /// The newest authenticated list's order, members digest and own
    /// `not after`: no older list counts again (§5.1). Kept across a new
    /// link to the same account.
    checkpoint: Option<Checkpoint>,
    /// The other members of the last list that verified, and when it stops
    /// counting.
    members: Vec<Member>,
    not_after: Option<u64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
struct Checkpoint {
    epoch: u64,
    sequence: u64,
    digest: String,
    not_after: u64,
}

impl Checkpoint {
    fn of(last: &Last) -> Self {
        Self {
            epoch: last.order.epoch,
            sequence: last.order.sequence,
            digest: hex(&last.members_digest),
            not_after: last.not_after.0,
        }
    }

    fn last(&self) -> Option<Last> {
        Some(Last {
            order: Order {
                epoch: self.epoch,
                sequence: self.sequence,
            },
            members_digest: unhex(&self.digest).ok()?.try_into().ok()?,
            not_after: UnixTime(self.not_after),
        })
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
struct Member {
    identity: String,
    endpoint: String,
    /// `computer` or `client`.
    kind: String,
    platform: String,
    #[serde(default)]
    declared_name: Option<String>,
}

/// An account member other than this phone, as the last verified list
/// named it.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountDevice {
    /// Its identity key (hex, SEC1).
    pub identity: String,
    /// Its Plus endpoint id (hex).
    pub endpoint: String,
    /// `computer` or `client`.
    pub kind: String,
    /// Plus's platform text, display only (`macOS arm64`, `Android arm64`).
    pub platform: String,
    pub declared_name: Option<String>,
    pub name_source: String,
}

/// The phone's account trust state.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct AccountStatus {
    /// `off` (Plus not opened), `signed_out`, `unsupported` (this Plus has no
    /// account trust), `checking` (no list yet), `active`, `stale` (the last
    /// list expired), `key_changed` (sign in again) or `error`.
    pub state: String,
    /// The account id (hex).
    pub account: Option<String>,
    pub epoch: Option<u64>,
    pub sequence: Option<u64>,
    /// When the list shown stops counting (Unix seconds).
    pub not_after: Option<u64>,
    /// `error`: what failed. `signed_out`: `refused` when Plus refused this
    /// phone's link (401, as after an unlink in the dashboard).
    pub why: Option<String>,
}

impl AccountStatus {
    pub(crate) fn off() -> Self {
        Self {
            state: "off".into(),
            account: None,
            epoch: None,
            sequence: None,
            not_after: None,
            why: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum State {
    SignedOut,
    Unsupported,
    Checking,
    Active,
    KeyChanged,
    Error(String),
}

pub(crate) struct PhoneAccount {
    path: PathBuf,
    agreement_path: PathBuf,
    signer: SharedSigner,
    plus: Arc<Plus>,
    listener: Arc<Mutex<Option<Arc<dyn PlusEvents>>>>,
    file: Mutex<StateFile>,
    state: Mutex<State>,
    wake: tokio::sync::Notify,
    foreground: AtomicBool,
    task: Mutex<Option<tokio::task::JoinHandle<()>>>,
    /// Moves on (under the `file` lock) when the link changes, the phone is
    /// signed out or the worker stops: a round that began before commits
    /// nothing after it.
    generation: AtomicU64,
    /// The link is changing: the old link's account and devices are not
    /// shown until a round has the new link's account.
    hidden: AtomicBool,
    /// `account.json` is there but unreadable: nothing is written over it
    /// (its pin and checkpoint) until a new link starts over.
    broken: Mutex<Option<String>>,
    /// `signed_out` because Plus refused this link (401), not only because
    /// the phone holds none: the app then signs out here too.
    refused: AtomicBool,
}

/// A round whose link changed, or whose worker stopped, while it ran.
fn superseded() -> Failure {
    Failure::local("superseded", "the link changed")
}

fn now() -> UnixTime {
    UnixTime(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0),
    )
}

fn fixed<const N: usize>(text: &Option<String>) -> Option<[u8; N]> {
    unhex(text.as_deref()?).ok()?.try_into().ok()
}

fn kind_word(kind: AccountKind) -> &'static str {
    match kind {
        AccountKind::ClientApp => "client",
        AccountKind::Computer => "computer",
    }
}

impl PhoneAccount {
    pub(crate) fn new(
        dir: &Path,
        signer: SharedSigner,
        plus: Arc<Plus>,
        listener: Arc<Mutex<Option<Arc<dyn PlusEvents>>>>,
        foreground: bool,
    ) -> Arc<Self> {
        let path = dir.join(ACCOUNT_FILE);
        let agreement_path = dir.join(AGREEMENT_FILE);
        // Only a missing file starts afresh; any other failure keeps the
        // file (its pin and checkpoint) and shows an error.
        let (file, broken) = match std::fs::read(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (StateFile::default(), None),
            Err(e) => (StateFile::default(), Some(format!("{ACCOUNT_FILE}: {e}"))),
            Ok(bytes) => match serde_json::from_slice::<StateFile>(&bytes) {
                // A checkpoint that doesn't decode would drop the replay floor.
                Ok(f) if f.checkpoint.as_ref().is_some_and(|c| c.last().is_none()) => (
                    StateFile::default(),
                    Some(format!("{ACCOUNT_FILE}: bad checkpoint")),
                ),
                Ok(f) if f.version == FILE_VERSION => (f, None),
                Ok(f) => (
                    StateFile::default(),
                    Some(format!("{ACCOUNT_FILE}: version {}", f.version)),
                ),
                Err(e) => (StateFile::default(), Some(format!("{ACCOUNT_FILE}: {e}"))),
            },
        };
        // A list saved for another link (the app stopped before a round
        // caught up with a new sign-in) stays hidden until a round has the
        // current link's account.
        let hidden =
            file.endpoint.is_some() && plus.endpoint_id().map(|e| hex(&e)) != file.endpoint;
        let state = if !plus.is_linked() {
            State::SignedOut
        } else if let Some(why) = &broken {
            State::Error(why.clone())
        } else if file.key_changed {
            State::KeyChanged
        } else {
            State::Checking
        };
        Arc::new(Self {
            path,
            agreement_path,
            signer,
            plus,
            listener,
            file: Mutex::new(file),
            state: Mutex::new(state),
            wake: tokio::sync::Notify::new(),
            foreground: AtomicBool::new(foreground),
            task: Mutex::new(None),
            generation: AtomicU64::new(0),
            hidden: AtomicBool::new(hidden),
            broken: Mutex::new(broken),
            refused: AtomicBool::new(false),
        })
    }

    /// Start the worker: a round now, then on every wake, and every 15
    /// minutes while in the foreground.
    pub(crate) fn start(self: &Arc<Self>, runtime: &tokio::runtime::Handle) {
        // Held until `stop` (the Plus client closing) aborts the task.
        let this = self.clone();
        let task = runtime.spawn(async move {
            let mut retry = RETRY_FIRST;
            loop {
                let generation = this.generation();
                let failed = match this.round(generation).await {
                    Ok(()) => false,
                    // The link changed or the worker stopped meanwhile: the
                    // next round (already woken) starts over.
                    Err(_) if this.generation() != generation => false,
                    Err(e) if e.is_signed_out() => {
                        // Plus refused this link even with a fresh token.
                        this.refused(generation);
                        false
                    }
                    Err(e) => {
                        this.set_state_for(generation, State::Error(e.to_string()));
                        e.is_transient()
                    }
                };
                let wait = if failed {
                    let wait = retry;
                    retry = (retry * 2).min(RETRY_MAX);
                    wait
                } else {
                    retry = RETRY_FIRST;
                    FOREGROUND_REFRESH
                };
                let woken = tokio::time::timeout(wait, this.wake.notified())
                    .await
                    .is_ok();
                // A timer round runs only in the foreground: wait for a wake.
                if !woken && !this.foreground.load(Ordering::SeqCst) {
                    this.wake.notified().await;
                }
            }
        });
        *self.task.lock().unwrap() = Some(task);
    }

    /// Stop the worker. Once this returns nothing more is written, so
    /// another client opened on the same folder can take over its file.
    pub(crate) fn stop(&self) {
        if let Some(task) = self.task.lock().unwrap().take() {
            task.abort();
        }
        // Taken under the file lock: a write under way finishes first.
        let _file = self.file.lock().unwrap();
        self.generation.store(u64::MAX, Ordering::SeqCst);
    }

    fn generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    /// Move on to a new generation (none after `stop`). Every change is
    /// made with the file lock held, which the caller shows.
    fn next_generation(&self, _file: &MutexGuard<'_, StateFile>) {
        let g = self.generation();
        if g != u64::MAX {
            self.generation.store(g + 1, Ordering::SeqCst);
        }
    }

    /// Fetch the list again now (foreground, network change, a sign-in, an
    /// explicit refresh).
    pub(crate) fn wake(&self) {
        self.wake.notify_one();
    }

    pub(crate) fn set_foreground(&self, foreground: bool) {
        let was = self.foreground.swap(foreground, Ordering::SeqCst);
        if foreground && !was {
            self.wake();
        }
    }

    /// The Plus link is about to change: what this phone knew of the old
    /// link's account stops showing at once, and a round under way commits
    /// nothing. An unreadable account file is given up: the new link
    /// starts over.
    pub(crate) fn link_changing(&self) {
        let newly_hidden = {
            let file = self.file.lock().unwrap();
            self.next_generation(&file);
            *self.broken.lock().unwrap() = None;
            self.refused.store(false, Ordering::SeqCst);
            !self.hidden.swap(true, Ordering::SeqCst)
        };
        // One notice for what stops showing, even when the state word
        // stays `checking`.
        if self.swap_state(State::Checking) || newly_hidden {
            self.changed();
        }
        self.wake();
    }

    /// Unlinked: the account members go; the checkpoint (and the agreement
    /// key file) stay. A link made meanwhile keeps its state: it is checked
    /// under the same lock that clears it.
    pub(crate) fn signed_out(&self) {
        let generation = {
            let mut file = self.file.lock().unwrap();
            if self.generation() == u64::MAX {
                // Stopped: another client may own the folder now.
                return;
            }
            if self.plus.is_linked() {
                drop(file);
                self.wake();
                return;
            }
            self.next_generation(&file);
            self.refused.store(false, Ordering::SeqCst);
            let _ = self.save(&mut file, false, Self::clear_view);
            self.generation()
        };
        // Not over a link made since: its round moved the generation on.
        self.set_state_for(generation, State::SignedOut);
    }

    /// Plus refused this phone's link (401 after a fresh token) in the
    /// round of `generation`: its account and devices stop showing.
    fn refused(&self, generation: u64) {
        {
            let mut file = self.file.lock().unwrap();
            if self.generation() != generation {
                return;
            }
            let _ = self.save(&mut file, true, Self::clear_view);
            self.refused.store(true, Ordering::SeqCst);
        }
        self.set_state_for(generation, State::SignedOut);
    }

    fn clear_view(f: &mut StateFile) {
        f.members.clear();
        f.not_after = None;
        f.statement = None;
        f.request = None;
        f.posted = false;
    }

    pub(crate) fn status(&self) -> AccountStatus {
        let state = self.state.lock().unwrap().clone();
        let file = self.file.lock().unwrap().clone();
        let hidden = self.hidden.load(Ordering::SeqCst);
        let shown = !hidden && matches!(state, State::Active | State::Error(_));
        let expired = file.not_after.is_some_and(|t| now().0 >= t);
        let word = match &state {
            State::SignedOut => "signed_out",
            State::Unsupported => "unsupported",
            State::Checking => "checking",
            State::Active if expired => "stale",
            State::Active => "active",
            State::KeyChanged => "key_changed",
            State::Error(_) => "error",
        };
        AccountStatus {
            state: word.into(),
            account: file
                .account
                .clone()
                .filter(|_| !hidden && state != State::SignedOut),
            epoch: file.checkpoint.as_ref().filter(|_| shown).map(|c| c.epoch),
            sequence: file
                .checkpoint
                .as_ref()
                .filter(|_| shown)
                .map(|c| c.sequence),
            not_after: file.not_after.filter(|_| shown),
            why: match state {
                State::Error(why) => Some(why),
                // Plus refused this link (an unlink in the dashboard), as
                // opposed to holding none yet.
                State::SignedOut if self.refused.load(Ordering::SeqCst) => Some("refused".into()),
                _ => None,
            },
        }
    }

    /// The other members of the last verified list.
    pub(crate) fn devices(&self) -> Vec<AccountDevice> {
        if self.hidden.load(Ordering::SeqCst)
            || matches!(
                *self.state.lock().unwrap(),
                State::SignedOut | State::KeyChanged
            )
        {
            return Vec::new();
        }
        self.file
            .lock()
            .unwrap()
            .members
            .iter()
            .map(|m| AccountDevice {
                identity: m.identity.clone(),
                endpoint: m.endpoint.clone(),
                kind: m.kind.clone(),
                platform: m.platform.clone(),
                declared_name: m.declared_name.clone(),
                name_source: if m.declared_name.is_some() {
                    "label"
                } else {
                    "platform"
                }
                .into(),
            })
            .collect()
    }

    /// Set the state; whether it changed.
    fn swap_state(&self, state: State) -> bool {
        let mut current = self.state.lock().unwrap();
        let changed = *current != state;
        *current = state;
        changed
    }

    /// [`Self::set_state`] for the round of `generation`: nothing once the
    /// link changed or the phone was signed out.
    fn set_state_for(&self, generation: u64, state: State) {
        let changed = {
            let _file = self.file.lock().unwrap();
            if self.generation() != generation {
                return;
            }
            let mut current = self.state.lock().unwrap();
            if state != State::SignedOut {
                self.refused.store(false, Ordering::SeqCst);
            }
            let changed = *current != state;
            *current = state;
            changed
        };
        if changed {
            self.changed();
        }
    }

    fn changed(&self) {
        let listener = self.listener.lock().unwrap().clone();
        if let Some(listener) = listener {
            listener.account_changed();
        }
    }

    fn snapshot(&self) -> StateFile {
        self.file.lock().unwrap().clone()
    }

    /// Change the state and save it, for the round of `generation`; once
    /// the link changed or the phone was signed out it changes nothing. On
    /// a failed save the state in memory stays as it was.
    fn update(&self, generation: u64, change: impl FnOnce(&mut StateFile)) -> Result<(), Failure> {
        let mut file = self.file.lock().unwrap();
        if self.generation() != generation {
            return Err(superseded());
        }
        self.save(&mut file, false, change)
    }

    /// [`Self::update`] for a change that drops trust (a new key chain, a
    /// list that drops access): it holds in memory even when it can't be
    /// saved, so the old devices stop showing either way.
    fn drop_trust(
        &self,
        generation: u64,
        change: impl FnOnce(&mut StateFile),
    ) -> Result<(), Failure> {
        let mut file = self.file.lock().unwrap();
        if self.generation() != generation {
            return Err(superseded());
        }
        self.save(&mut file, true, change)
    }

    /// Save `change` with the file lock held. Nothing is written over an
    /// unreadable file. Memory follows the file: a save that failed after
    /// the new file was in place still counts in memory, and so does any
    /// change when `always`.
    fn save(
        &self,
        file: &mut MutexGuard<'_, StateFile>,
        always: bool,
        change: impl FnOnce(&mut StateFile),
    ) -> Result<(), Failure> {
        if let Some(why) = self.broken.lock().unwrap().clone() {
            return Err(Failure::local("account_state", why));
        }
        let mut next = (**file).clone();
        change(&mut next);
        next.version = FILE_VERSION;
        let bytes = zeroize::Zeroizing::new(
            serde_json::to_vec(&next).map_err(|e| Failure::local("state", e.to_string()))?,
        );
        match write_atomic_checked(&self.path, &bytes) {
            Ok(()) => {
                **file = next;
                Ok(())
            }
            Err(failure) => {
                if failure.in_place || always {
                    **file = next;
                }
                Err(Failure::local(
                    "state_file",
                    format!("{ACCOUNT_FILE}: {}", failure.error),
                ))
            }
        }
    }

    /// This phone's agreement key, made on first use. A file that holds no
    /// key is replaced: the next statement then names the new key.
    /// Under the file lock, for the round of `generation`: a stopped worker
    /// never writes a key its successor on the same folder doesn't use.
    fn agreement(&self, generation: u64) -> Result<AgreementKey, Failure> {
        let file = self.file.lock().unwrap();
        if self.generation() != generation {
            return Err(superseded());
        }
        self.agreement_locked(&file)
    }

    /// This phone's agreement key for the account client (dialing account
    /// computers): the same one its statements name, made on first use.
    pub(crate) fn agreement_key(&self) -> Result<AgreementKey, Failure> {
        let file = self.file.lock().unwrap();
        if self.generation() == u64::MAX {
            return Err(superseded());
        }
        self.agreement_locked(&file)
    }

    /// The agreement key, with the file lock held.
    fn agreement_locked(&self, _file: &MutexGuard<'_, StateFile>) -> Result<AgreementKey, Failure> {
        let failed = |e: String| Failure::local("account_key", format!("{AGREEMENT_FILE}: {e}"));
        match secret_file::read(&self.agreement_path) {
            secret_file::Read::Secret(secret) => {
                if let Ok(key) = AgreementKey::from_secret_bytes(&secret) {
                    return Ok(key);
                }
            }
            secret_file::Read::Failed(e) => return Err(failed(e)),
            secret_file::Read::None | secret_file::Read::NotAKey => {}
        }
        let key = AgreementKey::generate(&mut os_rng());
        secret_file::write(&self.agreement_path, &key.secret_bytes()).map_err(failed)?;
        Ok(key)
    }

    /// One round: post this phone's statement if Plus lacks it, fetch the
    /// list and check it.
    async fn round(&self, generation: u64) -> Result<(), Failure> {
        if !self.plus.is_linked() {
            if *self.state.lock().unwrap() != State::SignedOut {
                self.signed_out();
            }
            return Ok(());
        }
        let held = self.plus.endpoint_id();
        let (account_id, endpoint) = match self.plus.account_ids().await {
            Err(e) if e.is_unsupported() => {
                self.set_state_for(generation, State::Unsupported);
                return Ok(());
            }
            ids => ids?,
        };
        if self.plus.endpoint_id() != held {
            // Linked again meanwhile: the next wake starts over.
            return Ok(());
        }
        let file = self.snapshot();
        if fixed::<16>(&file.endpoint) != Some(endpoint)
            || fixed::<16>(&file.account) != Some(account_id)
        {
            let same_account = fixed::<16>(&file.account) == Some(account_id);
            self.update(generation, |f| {
                *f = StateFile {
                    version: FILE_VERSION,
                    endpoint: Some(hex(&endpoint)),
                    account: Some(hex(&account_id)),
                    checkpoint: f.checkpoint.take().filter(|_| same_account),
                    ..StateFile::default()
                };
            })?;
            self.set_state_for(generation, State::Checking);
        }
        // The state is this link's now: it shows again.
        let shown_again = {
            let _file = self.file.lock().unwrap();
            if self.generation() != generation {
                return Err(superseded());
            }
            self.hidden.swap(false, Ordering::SeqCst)
        };
        if shown_again {
            self.changed();
        }
        if self.snapshot().key_changed {
            self.set_state_for(generation, State::KeyChanged);
            return Ok(());
        }
        let agreement = self.agreement(generation)?;
        let me = Me {
            account: AccountId(account_id),
            endpoint: EndpointId(endpoint),
            identity: self.signer.public_key(),
            agreement: agreement.public_key(),
            kind: AccountKind::ClientApp,
        };
        let still = move || self.plus.endpoint_id() == Some(endpoint);
        let mut pin = match self.snapshot().pin {
            Some(stored) => unhex(&stored)
                .ok()
                .and_then(|b| KeyPin::decode(&b).ok())
                .ok_or_else(|| Failure::local("account_state", "stored account key pin"))?,
            None => {
                let pin = KeyPin::first_use(&self.plus.account_keys().await?)
                    .map_err(|e| Failure::Bad(e.to_string()))?;
                let key = hex(&pin.to_cbor());
                self.update(generation, |f| f.pin = Some(key))?;
                pin
            }
        };
        for attempt in 0..2 {
            self.post_statement(generation, &me, &still).await?;
            let list = self
                .plus
                .account_devices_for(endpoint, &still, None, 0)
                .await?;
            let last = self.snapshot().checkpoint.and_then(|c| c.last());
            let skew = Limits::DEFAULT.core().clock_skew_secs();
            let at = now();
            let mut checked = verify_list(&list, &pin, &me, last.as_ref(), at, skew);
            if checked == Err(ListError::UnknownKey) {
                match pin.advance(&self.plus.account_keys().await?) {
                    Ok(next) => {
                        pin = next;
                        let key = hex(&pin.to_cbor());
                        self.update(generation, |f| f.pin = Some(key))?;
                        // The list may have expired while the keys came.
                        checked = verify_list(&list, &pin, &me, last.as_ref(), now(), skew);
                    }
                    Err(ChainError::KeyChanged) => {
                        let saved = self.drop_trust(generation, |f| {
                            f.key_changed = true;
                            f.members.clear();
                            f.not_after = None;
                        });
                        if self.generation() == generation {
                            self.set_state_for(generation, State::KeyChanged);
                        }
                        return saved;
                    }
                    Err(e) => return Err(Failure::Bad(e.to_string())),
                }
            }
            match checked {
                Ok(list) => {
                    // Older Plus servers may omit labels. Device identities
                    // and kinds still come only from the verified list.
                    let labels = self
                        .plus
                        .account_approvals_for(endpoint, &still)
                        .await
                        .ok()
                        .map(|answer| answer.labels);
                    self.accept(generation, &list, &me, labels.as_deref())?;
                    return Ok(());
                }
                Err(ListError::NotMember(checkpoint)) if attempt == 0 => {
                    // Plus lost this phone's statement (a restore) or never
                    // had it: the old list goes, and the phone posts a new
                    // statement and asks again.
                    self.drop_trust(generation, |f| {
                        f.checkpoint = Some(Checkpoint::of(&checkpoint));
                        f.members.clear();
                        f.not_after = None;
                        f.statement = None;
                        f.request = None;
                        f.posted = false;
                    })?;
                }
                Err(e) if e.drops_access() => {
                    self.drop_trust(generation, |f| {
                        if let ListError::NotMember(checkpoint) = e {
                            f.checkpoint = Some(Checkpoint::of(&checkpoint));
                        }
                        f.members.clear();
                        f.not_after = None;
                    })?;
                    self.set_state_for(generation, State::Error(e.to_string()));
                    return Ok(());
                }
                Err(e) => {
                    // The previous list stays for discovery.
                    self.set_state_for(generation, State::Error(e.to_string()));
                    return Ok(());
                }
            }
        }
        Ok(())
    }

    fn accept(
        &self,
        generation: u64,
        list: &VerifiedList,
        me: &Me,
        labels: Option<&[([u8; 16], String)]>,
    ) -> Result<(), Failure> {
        let before = self.snapshot();
        let members: Vec<Member> = list
            .members
            .iter()
            .filter(|m| m.member.statement().identity != me.identity)
            .map(|m| {
                let s = m.member.statement();
                let endpoint = hex(&s.endpoint.0);
                let declared_name = match labels {
                    Some(labels) => labels
                        .iter()
                        .find(|(id, _)| id == &s.endpoint.0)
                        .map(|(_, label)| label.clone()),
                    None => before
                        .members
                        .iter()
                        .find(|old| old.endpoint == endpoint)
                        .and_then(|old| old.declared_name.clone()),
                };
                Member {
                    identity: hex(s.identity.as_bytes()),
                    endpoint,
                    kind: kind_word(s.kind).into(),
                    platform: m.platform.clone(),
                    declared_name,
                }
            })
            .collect();
        let checkpoint = Checkpoint::of(&list.last());
        let not_after = list.not_after.0;
        let changed = {
            // One lock for the check, the save and the state: an unlink or a
            // new link can't come in between.
            let mut file = self.file.lock().unwrap();
            if self.generation() != generation {
                return Err(superseded());
            }
            self.save(&mut file, false, |f| {
                f.checkpoint = Some(checkpoint);
                f.members = members;
                f.not_after = Some(not_after);
            })?;
            let saved = (file.members != before.members) || (file.checkpoint != before.checkpoint);
            let was = std::mem::replace(&mut *self.state.lock().unwrap(), State::Active);
            saved || was != State::Active
        };
        if changed {
            self.changed();
        }
        Ok(())
    }

    /// Post this phone's member statement unless Plus took the current one.
    async fn post_statement(
        &self,
        generation: u64,
        me: &Me,
        still: &(dyn Fn() -> bool + Sync),
    ) -> Result<(), Failure> {
        let file = self.snapshot();
        let current = fixed_bytes(&file.statement)
            .and_then(|e| SignedMember::decode(&e).ok())
            .filter(|m| {
                let s = m.statement();
                s.account == me.account
                    && s.endpoint == me.endpoint
                    && s.identity == me.identity
                    && s.agreement == me.agreement
                    && s.kind == me.kind
            });
        if current.is_some() && file.posted {
            return Ok(());
        }
        let (member, request) = match (current, fixed::<16>(&file.request)) {
            (Some(m), Some(request)) => (m, request),
            _ => {
                let statement = MemberStatement {
                    account: me.account,
                    endpoint: me.endpoint,
                    plus_key: self.plus.key()?.public_key(),
                    identity: me.identity,
                    agreement: me.agreement,
                    kind: me.kind,
                    issued_at: now(),
                };
                let m = SignedMember::sign(statement, &*self.signer).map_err(|e| {
                    Failure::local("account_state", format!("member statement: {e:?}"))
                })?;
                let request = random_bytes::<16>();
                let (env, req) = (hex(m.envelope()), hex(&request));
                self.update(generation, |f| {
                    f.statement = Some(env);
                    f.request = Some(req);
                    f.posted = false;
                })?;
                (m, request)
            }
        };
        self.plus
            .account_member_for(me.endpoint.0, still, request, member.envelope())
            .await?;
        self.update(generation, |f| f.posted = true)
    }
}

fn fixed_bytes(text: &Option<String>) -> Option<Vec<u8>> {
    unhex(text.as_deref()?).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_checkpoint_round_trips() {
        let last = Last {
            order: Order {
                epoch: 2,
                sequence: 9,
            },
            members_digest: [7; 32],
            not_after: UnixTime(1234),
        };
        assert_eq!(Checkpoint::of(&last).last(), Some(last));
    }
}
