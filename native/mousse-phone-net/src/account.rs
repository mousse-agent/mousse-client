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
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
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
    store::{hex, unhex, write_atomic},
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
}

/// An account member other than this phone, as the last verified list
/// named it.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct AccountDevice {
    /// Its identity key (hex, SEC1).
    pub identity: String,
    /// Its Plus endpoint id (hex).
    pub endpoint: String,
    /// `computer` or `client`.
    pub kind: String,
    /// Plus's platform text, display only (`macOS arm64`, `Android arm64`).
    pub platform: String,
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
    /// `error`: what failed.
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
    ) -> Arc<Self> {
        let path = dir.join(ACCOUNT_FILE);
        let agreement_path = dir.join(AGREEMENT_FILE);
        let file = std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice::<StateFile>(&b).ok())
            .filter(|f| f.version == FILE_VERSION)
            .unwrap_or_default();
        let state = if !plus.is_linked() {
            State::SignedOut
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
            foreground: AtomicBool::new(true),
            task: Mutex::new(None),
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
                let failed = match this.round().await {
                    Ok(()) => false,
                    Err(e) => {
                        if !e.is_signed_out() {
                            this.set_state(State::Error(e.to_string()));
                        }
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

    pub(crate) fn stop(&self) {
        if let Some(task) = self.task.lock().unwrap().take() {
            task.abort();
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
    /// link's account stops showing.
    pub(crate) fn link_changing(&self) {
        self.set_state(State::Checking);
        self.wake();
    }

    /// Unlinked: the account members go; the checkpoint (and the agreement
    /// key file) stay.
    pub(crate) fn signed_out(&self) {
        let _ = self.update(|f| {
            f.members.clear();
            f.not_after = None;
            f.statement = None;
            f.request = None;
            f.posted = false;
        });
        self.set_state(State::SignedOut);
    }

    pub(crate) fn status(&self) -> AccountStatus {
        let state = self.state.lock().unwrap().clone();
        let file = self.file.lock().unwrap().clone();
        let shown = matches!(state, State::Active | State::Error(_));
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
            account: file.account.clone().filter(|_| state != State::SignedOut),
            epoch: file.checkpoint.as_ref().filter(|_| shown).map(|c| c.epoch),
            sequence: file
                .checkpoint
                .as_ref()
                .filter(|_| shown)
                .map(|c| c.sequence),
            not_after: file.not_after.filter(|_| shown),
            why: match state {
                State::Error(why) => Some(why),
                _ => None,
            },
        }
    }

    /// The other members of the last verified list.
    pub(crate) fn devices(&self) -> Vec<AccountDevice> {
        if matches!(
            *self.state.lock().unwrap(),
            State::SignedOut | State::KeyChanged
        ) {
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
            })
            .collect()
    }

    fn set_state(&self, state: State) {
        let changed = {
            let mut current = self.state.lock().unwrap();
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

    /// Change the state and save it; on a failed save the state in memory
    /// stays as it was.
    fn update(&self, change: impl FnOnce(&mut StateFile)) -> Result<(), Failure> {
        let mut file = self.file.lock().unwrap();
        let mut next = file.clone();
        change(&mut next);
        next.version = FILE_VERSION;
        let bytes = zeroize::Zeroizing::new(
            serde_json::to_vec(&next).map_err(|e| Failure::local("state", e.to_string()))?,
        );
        write_atomic(&self.path, &bytes)
            .map_err(|e| Failure::local("state_file", format!("{ACCOUNT_FILE}: {e}")))?;
        *file = next;
        Ok(())
    }

    /// This phone's agreement key, made on first use. A file that holds no
    /// key is replaced: the next statement then names the new key.
    fn agreement(&self) -> Result<AgreementKey, Failure> {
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
    async fn round(&self) -> Result<(), Failure> {
        if !self.plus.is_linked() {
            if *self.state.lock().unwrap() != State::SignedOut {
                self.signed_out();
            }
            return Ok(());
        }
        let held = self.plus.endpoint_id();
        let (account_id, endpoint) = match self.plus.account_ids().await {
            Err(e) if e.is_unsupported() => {
                self.set_state(State::Unsupported);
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
            self.update(|f| {
                *f = StateFile {
                    version: FILE_VERSION,
                    endpoint: Some(hex(&endpoint)),
                    account: Some(hex(&account_id)),
                    checkpoint: f.checkpoint.take().filter(|_| same_account),
                    ..StateFile::default()
                };
            })?;
            self.set_state(State::Checking);
        }
        if self.snapshot().key_changed {
            self.set_state(State::KeyChanged);
            return Ok(());
        }
        let agreement = self.agreement()?;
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
                self.update(|f| f.pin = Some(key))?;
                pin
            }
        };
        for attempt in 0..2 {
            self.post_statement(&me, &still).await?;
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
                        self.update(|f| f.pin = Some(key))?;
                        checked = verify_list(&list, &pin, &me, last.as_ref(), at, skew);
                    }
                    Err(ChainError::KeyChanged) => {
                        self.update(|f| {
                            f.key_changed = true;
                            f.members.clear();
                            f.not_after = None;
                        })?;
                        self.set_state(State::KeyChanged);
                        return Ok(());
                    }
                    Err(e) => return Err(Failure::Bad(e.to_string())),
                }
            }
            match checked {
                Ok(list) => {
                    self.accept(&list, &me)?;
                    return Ok(());
                }
                Err(ListError::NotMember(checkpoint)) if attempt == 0 => {
                    // Plus lost this phone's statement (a restore) or never
                    // had it: post a new one and ask again.
                    self.update(|f| {
                        f.checkpoint = Some(Checkpoint::of(&checkpoint));
                        f.statement = None;
                        f.request = None;
                        f.posted = false;
                    })?;
                }
                Err(e) if e.drops_access() => {
                    self.update(|f| {
                        if let ListError::NotMember(checkpoint) = e {
                            f.checkpoint = Some(Checkpoint::of(&checkpoint));
                        }
                        f.members.clear();
                        f.not_after = None;
                    })?;
                    self.set_state(State::Error(e.to_string()));
                    return Ok(());
                }
                Err(e) => {
                    // The previous list stays for discovery.
                    self.set_state(State::Error(e.to_string()));
                    return Ok(());
                }
            }
        }
        Ok(())
    }

    fn accept(&self, list: &VerifiedList, me: &Me) -> Result<(), Failure> {
        let members: Vec<Member> = list
            .members
            .iter()
            .filter(|m| m.member.statement().identity != me.identity)
            .map(|m| {
                let s = m.member.statement();
                Member {
                    identity: hex(s.identity.as_bytes()),
                    endpoint: hex(&s.endpoint.0),
                    kind: kind_word(s.kind).into(),
                    platform: m.platform.clone(),
                }
            })
            .collect();
        let before = self.snapshot();
        let checkpoint = Checkpoint::of(&list.last());
        let not_after = list.not_after.0;
        self.update(|f| {
            f.checkpoint = Some(checkpoint);
            f.members = members;
            f.not_after = Some(not_after);
        })?;
        let changed = {
            let after = self.snapshot();
            after.members != before.members || after.checkpoint != before.checkpoint
        };
        let was = std::mem::replace(&mut *self.state.lock().unwrap(), State::Active);
        if changed || was != State::Active {
            self.changed();
        }
        Ok(())
    }

    /// Post this phone's member statement unless Plus took the current one.
    async fn post_statement(
        &self,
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
                self.update(|f| {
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
        self.update(|f| f.posted = true)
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
