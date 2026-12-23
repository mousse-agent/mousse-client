//! The Mousse ID on the phone: a phone signed in to Mousse Plus is a member
//! of the account, and the account's computers are its computers with no
//! pairing (mousse-net `docs/account-trust-design.md`).
//!
//! The shared [`AccountClient`] keeps the account's signed device list and
//! checks it. The computers it names become records of the shared store
//! ([`MobileIdentity::settle_account`]); this file keeps only what neither
//! holds: Plus's labels, and the members that left or were removed here
//! although the list still names them.

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, MutexGuard, Weak,
    },
    time::Duration,
};

use mousse_net_core::account::AgreementKey;
use mousse_net_io::{
    rng::os_rng,
    store::{hex, write_atomic_checked},
    Limits, SystemClock,
};
use mousse_plus_client::{
    account_client::{AccountClient, AccountComputer},
    Failure, Plus,
};
use serde::{Deserialize, Serialize};

use crate::plus::PlusEvents;
use crate::{secret_file, MobileIdentity, PairingError};

/// The account state, in the Plus URL's folder.
pub(crate) const ACCOUNT_FILE: &str = "account.json";
pub(crate) const FILE_VERSION: u32 = 2;
/// This phone's agreement key secret, in its own owner-only file beside
/// the account state, kept across links.
const AGREEMENT_FILE: &str = "account-key.json";

/// While in the foreground the list is fetched again this often (§4.8).
const FOREGROUND_REFRESH: Duration = Duration::from_secs(15 * 60);
/// After a failed round, the next one waits at least this long unless
/// something wakes it.
const RETRY_FIRST: Duration = Duration::from_secs(5);
const RETRY_MAX: Duration = Duration::from_secs(5 * 60);

#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq, Eq)]
#[serde(default)]
struct StateFile {
    version: u32,
    /// Plus's label of each member (endpoint id, hex), display only.
    labels: BTreeMap<String, String>,
    /// Members that are gone although the list still names them: they said so,
    /// or were removed on this phone. Only a computer may take another device
    /// off the Mousse ID, so a removal here is between the two.
    left: Vec<String>,
}

/// An account computer, as the last verified list named it.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountDevice {
    /// Its identity key (hex, SEC1).
    pub identity: String,
    /// Its Plus endpoint id (hex).
    pub endpoint: String,
    /// `computer`.
    pub kind: String,
    /// Plus's platform text, display only (`macOS arm64`).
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
    /// Until when Plus vouches for the list shown (Unix seconds). Its
    /// computers stay in use after that.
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
    identity: Weak<MobileIdentity>,
    plus: Arc<Plus>,
    client: Arc<AccountClient>,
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
    /// `signed_out` because Plus refused this link (401), not only because
    /// the phone holds none: the app then signs out here too.
    refused: AtomicBool,
}

/// A round whose link changed, or whose worker stopped, while it ran.
fn superseded() -> Failure {
    Failure::local("superseded", "the link changed")
}

fn endpoint_of(computer: &AccountComputer) -> String {
    hex(&computer.statement.endpoint.0)
}

fn identity_of(computer: &AccountComputer) -> String {
    hex(computer.statement.identity.as_bytes())
}

/// This phone's agreement key, made on first use. A file that holds no key
/// is replaced: the next statement then names the new key.
fn agreement(dir: &Path) -> Result<AgreementKey, Failure> {
    let path = dir.join(AGREEMENT_FILE);
    let failed = |e: String| Failure::local("account_key", format!("{AGREEMENT_FILE}: {e}"));
    match secret_file::read(&path) {
        secret_file::Read::Secret(secret) => {
            if let Ok(key) = AgreementKey::from_secret_bytes(&secret) {
                return Ok(key);
            }
        }
        secret_file::Read::Failed(e) => return Err(failed(e)),
        secret_file::Read::None | secret_file::Read::NotAKey => {}
    }
    let key = AgreementKey::generate(&mut os_rng());
    secret_file::write(&path, &key.secret_bytes()).map_err(failed)?;
    Ok(key)
}

impl PhoneAccount {
    /// The account of `plus`, as it was when the app last ran: its computers
    /// are known at once, whether or not Plus answers.
    pub(crate) fn new(
        dir: &Path,
        identity: &Arc<MobileIdentity>,
        plus: Arc<Plus>,
        listener: Arc<Mutex<Option<Arc<dyn PlusEvents>>>>,
        foreground: bool,
    ) -> Result<Arc<Self>, Failure> {
        let client = AccountClient::open(
            plus.clone(),
            dir,
            identity.signer(),
            agreement(dir)?,
            Arc::new(SystemClock::new()),
            Limits::DEFAULT,
        );
        let path = dir.join(ACCOUNT_FILE);
        // One that can't be read went before this, as an old one
        // (`old_files`).
        let file = std::fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<StateFile>(&bytes).ok())
            .filter(|file| file.version == FILE_VERSION)
            .unwrap_or_default();
        let state = if !plus.is_linked() {
            State::SignedOut
        } else {
            State::Checking
        };
        let this = Arc::new(Self {
            path,
            identity: Arc::downgrade(identity),
            plus,
            client,
            listener,
            file: Mutex::new(file),
            state: Mutex::new(state),
            wake: tokio::sync::Notify::new(),
            foreground: AtomicBool::new(foreground),
            task: Mutex::new(None),
            generation: AtomicU64::new(0),
            refused: AtomicBool::new(false),
        });
        identity.use_account(&this);
        let _ = this.settle(true);
        Ok(this)
    }

    pub(crate) fn client(&self) -> &Arc<AccountClient> {
        &self.client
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

    /// The Plus link is about to change: what the old link's account linked
    /// goes at once, and a round under way commits nothing.
    pub(crate) fn link_changing(&self) {
        {
            let file = self.file.lock().unwrap();
            self.next_generation(&file);
            self.refused.store(false, Ordering::SeqCst);
        }
        self.set_state(State::Checking);
        self.drop_computers();
        self.changed();
        self.wake();
    }

    /// Unlinked: the account's computers go. A link made meanwhile keeps its
    /// own.
    pub(crate) fn signed_out(&self) {
        let generation = {
            let file = self.file.lock().unwrap();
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
            self.generation()
        };
        self.drop_computers();
        // Not over a link made since: its round moved the generation on.
        self.set_state_for(generation, State::SignedOut);
    }

    /// Plus refused this phone's link (401 after a fresh token) in the
    /// round of `generation`: its account and computers go.
    fn refused(&self, generation: u64) {
        {
            let _file = self.file.lock().unwrap();
            if self.generation() != generation {
                return;
            }
            self.refused.store(true, Ordering::SeqCst);
        }
        self.drop_computers();
        self.set_state_for(generation, State::SignedOut);
    }

    /// Nothing is on this phone's Mousse ID any more: only pairings stay.
    fn drop_computers(&self) {
        if let Some(identity) = self.identity.upgrade() {
            let _ = identity.leave_account();
        }
    }

    pub(crate) fn status(&self) -> AccountStatus {
        let state = self.state.lock().unwrap().clone();
        let view = self
            .client
            .view()
            .filter(|_| matches!(state, State::Active | State::Error(_) | State::KeyChanged));
        let expired = view
            .as_ref()
            .is_some_and(|v| crate::session_routes::now_secs() >= v.not_after.0);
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
            account: view.as_ref().map(|v| hex(&v.account.0)),
            epoch: view.as_ref().map(|v| v.order.epoch),
            sequence: view.as_ref().map(|v| v.order.sequence),
            not_after: view.as_ref().map(|v| v.not_after.0),
            why: match state {
                State::Error(why) => Some(why),
                // Plus refused this link (an unlink in the dashboard), as
                // opposed to holding none yet.
                State::SignedOut if self.refused.load(Ordering::SeqCst) => Some("refused".into()),
                _ => None,
            },
        }
    }

    /// The account's computers in force: those of the last verified list
    /// that have not left since. `None`: not known (just signed in).
    fn computers(&self) -> Option<Vec<AccountComputer>> {
        let view = self.client.view()?;
        let file = self.file.lock().unwrap();
        Some(
            view.computers
                .into_iter()
                .filter(|c| !file.left.contains(&endpoint_of(c)))
                .collect(),
        )
    }

    fn label(&self, computer: &AccountComputer) -> Option<String> {
        let file = self.file.lock().unwrap();
        file.labels.get(&endpoint_of(computer)).cloned()
    }

    pub(crate) fn devices(&self) -> Vec<AccountDevice> {
        self.computers()
            .unwrap_or_default()
            .iter()
            .map(|c| {
                let declared_name = self.label(c);
                AccountDevice {
                    identity: identity_of(c),
                    endpoint: endpoint_of(c),
                    kind: "computer".into(),
                    platform: c.platform.clone(),
                    name_source: match declared_name {
                        Some(_) => "label",
                        None => "platform",
                    }
                    .into(),
                    declared_name,
                }
            })
            .collect()
    }

    /// Bring this phone's computers in line with the account
    /// ([`MobileIdentity::settle_account`]).
    pub(crate) fn settle(&self, quiet: bool) -> Result<(), PairingError> {
        let Some(identity) = self.identity.upgrade() else {
            return Ok(());
        };
        if !self.plus.is_linked() {
            return identity.leave_account();
        }
        let listed: Option<Vec<(String, String)>> = self.computers().map(|computers| {
            computers
                .iter()
                .map(|c| {
                    let name = self.label(c).unwrap_or_else(|| c.platform.clone());
                    (identity_of(c), name)
                })
                .collect()
        });
        identity.settle_account(listed.as_deref(), quiet)
    }

    /// The computer `identity` said that it is on this Mousse ID no more, or
    /// (`own`) that it took the member `own`, this phone, off it: it is gone
    /// here at once, whatever the list in force still names. Nothing for a
    /// membership this phone no longer has.
    pub(crate) fn note_left(
        &self,
        identity: &str,
        own: Option<[u8; 16]>,
    ) -> Result<(), PairingError> {
        if own.is_some() {
            if own != self.plus.endpoint_id() {
                return Ok(());
            }
            // Plus says whether this phone is on the account still.
            self.wake();
        }
        self.leave(identity)?;
        self.settle(true)?;
        self.changed();
        Ok(())
    }

    /// Whether this phone is on a Mousse ID.
    pub(crate) fn is_linked(&self) -> bool {
        self.plus.is_linked()
    }

    /// The computer `identity` was removed on this phone: its membership is
    /// over here. Returns it; `None` when it was on the Mousse ID no more.
    pub(crate) fn remove(&self, identity: &str) -> Result<Option<String>, PairingError> {
        let endpoint = self.leave(identity)?;
        if endpoint.is_some() {
            self.changed();
        }
        Ok(endpoint)
    }

    fn leave(&self, identity: &str) -> Result<Option<String>, PairingError> {
        let Some(view) = self.client.view() else {
            return Ok(None);
        };
        let Some(endpoint) = view
            .computers
            .iter()
            .find(|c| identity_of(c) == identity)
            .map(endpoint_of)
        else {
            return Ok(None);
        };
        let mut file = self.file.lock().unwrap();
        self.save(&mut file, |f| {
            if !f.left.contains(&endpoint) {
                f.left.push(endpoint.clone());
            }
        })
        .map_err(|_| PairingError::Storage)?;
        Ok(Some(endpoint))
    }

    /// Whether the member `endpoint` is gone here while the list names it.
    pub(crate) fn has_left(&self, endpoint: &str) -> bool {
        let file = self.file.lock().unwrap();
        file.left.iter().any(|gone| gone == endpoint)
    }

    fn set_state(&self, state: State) -> bool {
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
            if state != State::SignedOut {
                self.refused.store(false, Ordering::SeqCst);
            }
            self.set_state(state)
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

    /// Change the state and save it, for the round of `generation`; once
    /// the link changed or the phone was signed out it changes nothing.
    fn update(&self, generation: u64, change: impl FnOnce(&mut StateFile)) -> Result<(), Failure> {
        let mut file = self.file.lock().unwrap();
        if self.generation() != generation {
            return Err(superseded());
        }
        self.save(&mut file, change)
    }

    /// Save `change` with the file lock held. Memory follows the file: a save
    /// that failed after the new file was in place still counts in memory.
    fn save(
        &self,
        file: &mut MutexGuard<'_, StateFile>,
        change: impl FnOnce(&mut StateFile),
    ) -> Result<(), Failure> {
        let mut next = (**file).clone();
        change(&mut next);
        next.version = FILE_VERSION;
        if next == **file {
            return Ok(());
        }
        let bytes =
            serde_json::to_vec(&next).map_err(|e| Failure::local("state", e.to_string()))?;
        match write_atomic_checked(&self.path, &bytes) {
            Ok(()) => {
                **file = next;
                Ok(())
            }
            Err(failure) => {
                if failure.in_place {
                    **file = next;
                }
                Err(Failure::local(
                    "state_file",
                    format!("{ACCOUNT_FILE}: {}", failure.error),
                ))
            }
        }
    }

    /// One round: fetch the list, and bring this phone's computers in line
    /// with it.
    async fn round(&self, generation: u64) -> Result<(), Failure> {
        if !self.plus.is_linked() {
            if *self.state.lock().unwrap() != State::SignedOut {
                self.signed_out();
            }
            return Ok(());
        }
        let mut synced = self.client.sync().await;
        if matches!(&synced, Err(Failure::Bad(_))) {
            // Plus lost this phone's statement (a restore) or never had it:
            // the client posts a new one the second time.
            synced = self.client.sync().await;
        }
        let view = match synced {
            Ok(view) => view,
            Err(e) if e.is_unsupported() => {
                self.set_state_for(generation, State::Unsupported);
                return Ok(());
            }
            // Its key was replaced, or what this phone keeps of it is damaged:
            // only a new sign-in may trust a key again.
            Err(e) if matches!(e.local_code(), Some("account_key" | "account_state")) => {
                self.set_state_for(generation, State::KeyChanged);
                return Ok(());
            }
            Err(e) => return Err(e),
        };
        // Labels are display only: without them the platform is the name.
        let endpoint = view.me.endpoint.0;
        let still = || self.plus.endpoint_id() == Some(endpoint);
        let labels = self
            .plus
            .account_approvals_for(endpoint, &still)
            .await
            .ok()
            .map(|answer| answer.labels);
        let listed: Vec<String> = view.computers.iter().map(endpoint_of).collect();
        self.update(generation, |f| {
            if let Some(labels) = labels {
                f.labels = labels.into_iter().map(|(id, l)| (hex(&id), l)).collect();
            }
            // A list without them settles it.
            f.left.retain(|gone| listed.contains(gone));
        })?;
        if self.generation() != generation {
            return Err(superseded());
        }
        self.settle(false)
            .map_err(|_| Failure::local("state_file", "peers.json"))?;
        self.set_state_for(generation, State::Active);
        self.changed();
        Ok(())
    }
}
