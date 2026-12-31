//! `mousse-phone-net`: the Mousse phone app's thin mousse-net transport.
//!
//! Two planes (`docs/mousse-net-bridge-contract.md`):
//! - the **control plane**, [`PhoneNetEngine`], exported through UniFFI to the
//!   Capacitor `MousseNetPlugin` (lifecycle, pairing, trust store, connection
//!   status, direct probing and speed spans);
//! - the **data plane**, an authenticated loopback WebSocket ([`pipe`]) that
//!   carries every labeled mousse-net stream to the WebView's engine client.
//!
//! No app view-models live here: the app protocol (`mousse.hello`, RPC,
//! subscriptions, blobs) runs in TypeScript over the pipe.

mod account;
#[cfg(target_os = "android")]
mod android_tls;
mod direct;
mod enrollments;
mod identity;
mod pairing;
mod perf;
pub mod pipe;
mod plus;
mod quic;
mod routes;
mod secret_file;
mod session;
mod session_routes;
mod spaces;
mod status;
mod transfers;

pub use account::{AccountDevice, AccountStatus};
pub use direct::{
    LocalNetworkBrowse, LocalNetworkBrowser, LocalNetworkOutcome, MobileDirectKind,
    MobileDirectProblem,
};
pub use identity::{IdentityError, MobileIdentity, PlatformIdentitySigner};
pub use pairing::{
    InvitationArrival, InvitationDetails, MobilePairing, PairingAttempt, PairingError,
    PairingStatus, PairingStep,
};
pub use perf::*;
pub use plus::{
    PlusAvatarDefault, PlusEvent, PlusEvents, PlusLinkStart, PlusPendingLink, PlusProfile,
    PlusStatus, PlusUsernameCheck,
};
pub use session::{
    MobileConnectionInfo, MobileConnectionPath, MobilePathChange, MobileReach, MobileSessions,
    SessionStatuses,
};
pub use spaces::{
    PhoneSpacesProfile, PlatformSpacesSigner, SpacesEnrollment, SpacesError, SpacesProfileConfig,
    SpacesPurpose,
};
pub use status::*;

use mousse_net_core::{pairing::DirectAddress, PROTOCOL_MINOR_VERSION, PROTOCOL_VERSION};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tokio::task::JoinHandle;
use zeroize::Zeroizing;

uniffi::setup_scaffolding!();

/// The linked mousse-net wire protocol, as major.minor.
#[uniffi::export]
pub fn engine_protocol() -> String {
    format!("{PROTOCOL_VERSION}.{PROTOCOL_MINOR_VERSION}")
}

#[derive(Debug, uniffi::Error)]
pub enum EngineError {
    /// `start` has not run, or `stop` ran.
    NotRunning,
    /// The platform key or the app sandbox.
    Identity { code: String },
    /// Pairing refused before anything was dialled, or a session store error.
    Pairing { code: String },
    /// A missing or unknown attempt or computer.
    NotFound,
    /// The loopback pipe could not start.
    Io { detail: String },
    /// A Mousse Plus call failed. `code` is the Plus client's error word
    /// (`plus_off`, `not_linked`, `unreachable`, `bad_code`,
    /// `code_rejected`, `no_link`, a Plus error code) or, for a local
    /// failure, its reason code (`plus_key_create`, `state_file`, ...).
    /// `retry_after`: the seconds Plus asked to wait, when it gave them
    /// (`rate_limited`, `unavailable`).
    Plus {
        code: String,
        detail: String,
        retry_after: Option<u64>,
    },
}

impl From<plus::PlusFailure> for EngineError {
    fn from(failure: plus::PlusFailure) -> Self {
        Self::Plus {
            code: failure.code,
            detail: failure.detail,
            retry_after: failure.retry_after,
        }
    }
}

impl std::fmt::Display for EngineError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{self:?}")
    }
}

impl std::error::Error for EngineError {}

impl From<PairingError> for EngineError {
    fn from(error: PairingError) -> Self {
        Self::Pairing {
            code: snake(&format!("{error:?}")),
        }
    }
}

impl From<IdentityError> for EngineError {
    fn from(error: IdentityError) -> Self {
        Self::Identity {
            code: snake(&format!("{error:?}")),
        }
    }
}

/// `AttemptsExhausted` → `attempts_exhausted`.
fn snake(name: &str) -> String {
    let mut out = String::with_capacity(name.len() + 4);
    for (i, c) in name.chars().enumerate() {
        if c.is_ascii_uppercase() {
            if i > 0 {
                out.push('_');
            }
            out.push(c.to_ascii_lowercase());
        } else {
            out.push(c);
        }
    }
    out
}

#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct BytePathEndpoint {
    /// `ws://127.0.0.1:<port>/bytes`; the WebView appends `?t=<token>`.
    pub url: String,
    /// 32 random bytes as hex, new on every start.
    pub token: String,
    pub port: u16,
}

#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct EngineProtocol {
    /// `major.minor`, such as `1.4`.
    pub protocol: String,
    pub minor: u64,
}

/// What the app's hello proof needs from this side of one pairing
/// (`docs/plans/computer-ids.md`, "Proving an id: the hello").
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct ProofContext {
    /// This phone's endpoint as computers name it (hex of its public key).
    pub endpoint: String,
    /// This phone's `own_enrollment` for the pairing, base64url.
    pub enrollment: String,
}

#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct EngineStart {
    pub protocol: String,
    pub minor: u64,
    pub byte_path: BytePathEndpoint,
}

#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct EngineComputerStatus {
    pub identity: String,
    pub name: String,
    /// `offline`, `connecting`, `connected` or `removed`.
    pub kind: String,
    /// Why an offline computer cannot be used: `access_denied`, `update_needed`,
    /// `awaiting_approval` (an account computer whose owner has not chosen
    /// Allow for this phone yet), or `route_not_allowed` (it does not let this
    /// phone in over the route that reached it, and no other route got through).
    pub reason: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct EngineComputersChanged {
    pub revision: u64,
    pub computers: Vec<EngineComputerStatus>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum EngineRelayKind {
    Mousse,
}

#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct EngineConnectionInfo {
    pub identity: String,
    pub kind: String,
    /// `direct` or `relay`.
    pub path: Option<String>,
    /// Whose relay is active, by the computer's signed manifest.
    pub relay_kind: Option<EngineRelayKind>,
    pub connect_ms: Option<u32>,
    pub direct_failed: bool,
    /// `lan`, `tailnet`, `public`, `tunnel` or `quic` (a punched UDP path).
    pub direct_kind: Option<String>,
    pub changed_at_ms: Option<u64>,
    /// `connected`, `network_changed`, `found_direct` or `direct_lost`.
    pub change: Option<String>,
    /// Through the relay: why not direct (`looking`, `no_address`, `no_local_network`,
    /// `permission_needed`, `permission_denied`, `no_answer`, `relay_faster`, `unstable`).
    pub direct_problem: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct ParsedPairingInput {
    /// `qr`, `link`, `ip` or `invalid`.
    pub kind: String,
    pub requires_code: bool,
    pub computer_name: Option<String>,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub error: Option<String>,
    /// DNS-SD instances to browse for (`_mousse._tcp`); report them with
    /// [`PhoneNetEngine::update_pairing_discovery`].
    pub discovery_instances: Vec<String>,
    /// An in-person ticket's host short device id (16 hex digits). A pasted
    /// or opened link of it pairs only once the person compared this with the
    /// host's screen and the app passes it to `start_pairing` as `confirmed`.
    pub host_device: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct PairingUpdate {
    pub attempt_id: String,
    /// `connecting`, `code_required`, `awaiting_approval`, `paired`, `failed` or `cancelled`.
    pub phase: String,
    pub identity: Option<String>,
    pub computer_name: Option<String>,
    pub attempts_remaining: Option<u8>,
    pub error_code: Option<String>,
    /// Awaiting approval: this phone's short device id, to compare on the computer.
    pub message: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct EnginePerfMark {
    pub label: String,
    pub elapsed_ms: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct EnginePerfSpan {
    pub name: String,
    pub subject: String,
    pub started_at_ms: u64,
    pub marks: Vec<EnginePerfMark>,
    pub calls: u64,
    pub bytes_in: u64,
    pub bytes_out: u64,
    pub notes: Vec<String>,
}

/// Events for the plugin's `addListener`. Called on engine threads; must return
/// at once.
#[uniffi::export(callback_interface)]
pub trait PhoneNetEvents: Send + Sync {
    fn computers_changed(&self, event: EngineComputersChanged);
    fn pairing_update(&self, event: PairingUpdate);
}

struct Running {
    sessions: Arc<MobileSessions>,
    pipe: pipe::PipeServer,
    watcher: JoinHandle<()>,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.watcher.abort();
    }
}

/// The control plane: one per app process.
#[derive(uniffi::Object)]
pub struct PhoneNetEngine {
    identity: Arc<MobileIdentity>,
    pairing: Arc<MobilePairing>,
    device_name: String,
    origin: String,
    events: Arc<dyn PhoneNetEvents>,
    browser: Mutex<Option<Arc<dyn LocalNetworkBrowser>>>,
    /// Direct QUIC, kept across `stop` and `start`: on whenever the `quic` feature
    /// is built in (no user setting; leaving the feature out is the kill switch).
    quic: Arc<quic::DirectQuic>,
    /// The app's last lifecycle call (foreground until told otherwise), kept while
    /// the engine is stopped so a start honours a pause that came first.
    app_foreground: tokio::sync::watch::Sender<bool>,
    running: Mutex<Option<Running>>,
    attempts: Arc<Mutex<HashMap<String, Arc<PairingAttempt>>>>,
    /// Mousse Plus: sign-in, status and account trust.
    plus: Arc<plus::PhonePlus>,
    hosted: Mutex<Option<Arc<spaces::Hosted>>>,
    hosted_generation: Arc<std::sync::atomic::AtomicU64>,
    hosted_key_store: Mutex<Option<Arc<dyn spaces::PlatformHostedKeyStore>>>,
    groups_listener: Mutex<Option<Arc<dyn spaces::GroupsEvents>>>,
    network_changes: tokio::sync::watch::Sender<()>,
}

fn kind_text(kind: ComputerStatusKind) -> (&'static str, Option<&'static str>) {
    match kind {
        ComputerStatusKind::Online => ("connected", None),
        ComputerStatusKind::Connecting => ("connecting", None),
        ComputerStatusKind::Offline => ("offline", None),
        ComputerStatusKind::AccessDenied => ("offline", Some("access_denied")),
        ComputerStatusKind::UpdateNeeded => ("offline", Some("update_needed")),
        ComputerStatusKind::AwaitingApproval => ("offline", Some("awaiting_approval")),
        ComputerStatusKind::RouteNotAllowed => ("offline", Some("route_not_allowed")),
    }
}

fn computers_of(statuses: &SessionStatuses) -> EngineComputersChanged {
    EngineComputersChanged {
        revision: statuses.revision,
        computers: statuses
            .computers
            .iter()
            .map(|computer| {
                let (kind, reason) = kind_text(computer.kind);
                EngineComputerStatus {
                    identity: computer.identity.clone(),
                    name: computer.name.clone(),
                    kind: kind.into(),
                    reason: reason.map(Into::into),
                }
            })
            .collect(),
    }
}

fn info_of(
    info: MobileConnectionInfo,
    relay_kind: Option<EngineRelayKind>,
) -> EngineConnectionInfo {
    EngineConnectionInfo {
        identity: info.identity,
        kind: kind_text(info.kind).0.into(),
        path: info.path.map(|path| {
            match path {
                MobileConnectionPath::Direct => "direct",
                MobileConnectionPath::Relay => "relay",
            }
            .into()
        }),
        relay_kind,
        connect_ms: info.connect_ms,
        direct_failed: info.direct_failed,
        direct_kind: info.direct_kind.map(|kind| {
            match kind {
                MobileDirectKind::SameNetwork => "lan",
                MobileDirectKind::Tailnet => "tailnet",
                MobileDirectKind::Internet => "public",
                MobileDirectKind::Tunnel => "tunnel",
                MobileDirectKind::Quic => "quic",
            }
            .into()
        }),
        changed_at_ms: info.changed_at_ms,
        change: info.change.map(|change| snake(&format!("{change:?}"))),
        direct_problem: info
            .direct_problem
            .map(|problem| snake(&format!("{problem:?}"))),
    }
}

fn update_of(attempt_id: &str, step: &PairingStep) -> PairingUpdate {
    let mut update = PairingUpdate {
        attempt_id: attempt_id.to_owned(),
        phase: "connecting".into(),
        identity: None,
        computer_name: None,
        attempts_remaining: None,
        error_code: None,
        message: None,
    };
    match step {
        PairingStep::Connecting
        | PairingStep::CheckingCode
        | PairingStep::Reconnecting
        | PairingStep::Cancelling => {}
        PairingStep::NeedsCode {
            attempts_left,
            retry,
        } => {
            update.phase = "code_required".into();
            update.attempts_remaining = retry.then_some(*attempts_left);
        }
        PairingStep::WaitingForAllow { short_id } => {
            update.phase = "awaiting_approval".into();
            update.message = Some(short_id.clone());
        }
        PairingStep::Paired {
            identity,
            name,
            session_error,
        } => {
            update.phase = "paired".into();
            update.identity = Some(identity.clone());
            update.computer_name = Some(name.clone());
            update.error_code = session_error.map(|error| snake(&format!("{error:?}")));
        }
        PairingStep::Failed {
            error,
            attempts_left,
        } => {
            update.phase = "failed".into();
            update.error_code = Some(snake(&format!("{error:?}")));
            update.attempts_remaining = *attempts_left;
        }
        PairingStep::Cancelled => update.phase = "cancelled".into(),
    }
    update
}

fn ended(step: &PairingStep) -> bool {
    matches!(
        step,
        PairingStep::Paired { .. } | PairingStep::Failed { .. } | PairingStep::Cancelled
    )
}

/// An identity as the peer store and the workers name it: lowercase hex of a
/// valid key, so a paired computer and the same account computer meet.
fn canonical_identity(identity: &str) -> Result<String, EngineError> {
    let key = mousse_net_io::store::identity_from_hex(identity.trim())
        .map_err(|_| EngineError::NotFound)?;
    Ok(mousse_net_io::store::hex(key.as_bytes()))
}

/// What reaching an account computer takes: from the last account sync,
/// or (the computer not in it yet, or its slot moved on) from a fresh one.
async fn account_access(
    client: &mousse_plus_client::account_client::AccountClient,
    computer: mousse_net_core::identity::PublicKey,
) -> Result<
    mousse_plus_client::account_client::ComputerAccess,
    mousse_plus_client::account_client::DialError,
> {
    use mousse_plus_client::account_client::DialError;
    if let Ok(access) = client.computer(&computer).await {
        return Ok(access);
    }
    let view = client
        .sync()
        .await
        .map_err(|e| DialError::Unreachable(format!("account sync: {e}")))?;
    if !view
        .computers
        .iter()
        .any(|c| c.statement.identity == computer)
    {
        return Err(DialError::NotListed);
    }
    client
        .computer(&computer)
        .await
        .map_err(|e| DialError::Unreachable(format!("account computer: {e}")))
}

fn attempt_id() -> String {
    let mut bytes = [0u8; 12];
    let _ = getrandom::fill(&mut bytes);
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// `host` and `port` as one typed address. An IPv6 literal gets its brackets.
fn typed_address(host: &str, port: Option<u16>) -> String {
    let host = host.trim();
    match port {
        None => host.to_owned(),
        Some(port) if host.contains(':') && !host.starts_with('[') => format!("[{host}]:{port}"),
        Some(port) => format!("{host}:{port}"),
    }
}

impl PhoneNetEngine {
    fn sessions(&self) -> Result<Arc<MobileSessions>, EngineError> {
        self.running
            .lock()
            .unwrap()
            .as_ref()
            .map(|running| running.sessions.clone())
            .ok_or(EngineError::NotRunning)
    }

    /// Account computers belong to one Plus account: a switch or sign-out
    /// stops reaching them.
    fn forget_account_computers(&self) {
        if let Ok(sessions) = self.sessions() {
            let _ = sessions.clear_account_computers();
        }
    }

    fn endpoint(running: &Running) -> BytePathEndpoint {
        BytePathEndpoint {
            url: running.pipe.url(),
            token: running.pipe.token.clone(),
            port: running.pipe.port,
        }
    }

    /// Follow one attempt until it ends, reporting each step. A code given up
    /// front answers the first code prompt.
    fn follow(&self, id: String, attempt: Arc<PairingAttempt>, code: Option<Zeroizing<String>>) {
        self.attempts
            .lock()
            .unwrap()
            .insert(id.clone(), attempt.clone());
        let (events, attempts) = (self.events.clone(), self.attempts.clone());
        let Ok(runtime) = pairing::runtime() else {
            return;
        };
        runtime.spawn(async move {
            let mut code = code;
            let mut status = attempt.status();
            loop {
                let prompt = matches!(status.step, PairingStep::NeedsCode { retry: false, .. });
                let answered = prompt
                    && code.take().is_some_and(|mut code| {
                        attempt.submit_code(std::mem::take(&mut *code)).is_ok()
                    });
                if !answered {
                    events.pairing_update(update_of(&id, &status.step));
                }
                if ended(&status.step) {
                    break;
                }
                status = attempt.next_status(status.revision).await;
            }
            attempts.lock().unwrap().remove(&id);
        });
    }
}

#[uniffi::export]
impl PhoneNetEngine {
    /// `signer` holds the phone's identity key in the platform keystore. `sandbox`
    /// is a private, non-backed-up directory. `webview_origin` is the only Origin
    /// the pipe accepts (`https://localhost` on Android, `capacitor://localhost` on iOS).
    #[uniffi::constructor]
    pub fn new(
        signer: Box<dyn PlatformIdentitySigner>,
        sandbox: String,
        device_name: String,
        webview_origin: String,
        events: Box<dyn PhoneNetEvents>,
    ) -> Result<Arc<Self>, EngineError> {
        let identity = MobileIdentity::new(signer, sandbox.clone())?;
        let plus = plus::PhonePlus::new(identity.clone(), std::path::Path::new(&sandbox));
        let pairing = MobilePairing::new(identity.clone())?;
        let quic = Arc::<quic::DirectQuic>::default();
        // Which computer may punch is the route selector's: automatic for a Plus
        // computer, otherwise only a QUIC route the person added.
        quic.start();
        Ok(Arc::new(Self {
            identity,
            pairing,
            device_name,
            origin: webview_origin,
            events: Arc::from(events),
            browser: Mutex::new(None),
            quic,
            app_foreground: tokio::sync::watch::Sender::new(true),
            running: Mutex::new(None),
            attempts: Arc::new(Mutex::new(HashMap::new())),
            plus: Arc::new(plus),
            hosted: Mutex::new(None),
            hosted_generation: Arc::new(std::sync::atomic::AtomicU64::new(0)),
            hosted_key_store: Mutex::new(None),
            groups_listener: Mutex::new(None),
            network_changes: tokio::sync::watch::Sender::new(()),
        }))
    }

    /// Start sessions to every paired computer and the loopback pipe. Starting
    /// again returns the running pipe.
    pub fn start(&self) -> Result<EngineStart, EngineError> {
        // A sign-in the app left for the browser polls again.
        self.plus.resume();
        let mut running = self.running.lock().unwrap();
        if running.is_none() {
            // Pairings made before enrollments get one before any hello signs it. A
            // store that can't be read is left as it is: hellos then go unproven.
            if let Ok(peers) = self.identity.peers().load() {
                let _ = self
                    .identity
                    .enrollments()
                    .backfill(peers.iter().map(|peer| peer.identity.as_str()));
            }
            let runtime = pairing::runtime()?;
            let sessions = MobileSessions::new(
                self.identity.clone(),
                self.device_name.clone(),
                self.quic.clone(),
            )?;
            sessions.set_local_network_browser(self.browser.lock().unwrap().clone());
            let foreground = *self.app_foreground.borrow();
            sessions.set_foreground(foreground)?;
            let pipe = match pipe::start(
                runtime.handle(),
                Arc::downgrade(&sessions),
                self.origin.clone(),
                Some(Arc::downgrade(&self.plus)),
            ) {
                Ok(pipe) => pipe,
                Err(error) => {
                    // Nothing runs: direct QUIC gives up the foreground it was given.
                    self.quic.set_foreground(false);
                    self.quic.sleep();
                    return Err(EngineError::Io {
                        detail: error.to_string(),
                    });
                }
            };
            let mut statuses = sessions.status_receiver();
            let events = self.events.clone();
            let watcher = runtime.spawn(async move {
                let mut previous = None;
                loop {
                    let snapshot = computers_of(&statuses.borrow_and_update().statuses());
                    if previous.as_ref() != Some(&snapshot.computers) {
                        previous = Some(snapshot.computers.clone());
                        events.computers_changed(snapshot);
                    }
                    if statuses.changed().await.is_err() {
                        return;
                    }
                }
            });
            *running = Some(Running {
                sessions,
                pipe,
                watcher,
            });
        }
        let protocol = self.engine_protocol();
        Ok(EngineStart {
            protocol: protocol.protocol,
            minor: protocol.minor,
            byte_path: Self::endpoint(running.as_ref().unwrap()),
        })
    }

    /// Close every session and the pipe. Pairing attempts are cancelled.
    pub fn stop(&self) {
        let attempts: Vec<_> = self.attempts.lock().unwrap().values().cloned().collect();
        for attempt in attempts {
            attempt.cancel();
        }
        let mut slot = self.running.lock().unwrap();
        let running = slot.take();
        // No sessions: no punching and no UDP socket until the next start. Done
        // before the slot is free, so it never reaches a start that follows.
        self.quic.set_foreground(false);
        self.quic.sleep();
        drop(slot);
        drop(running);
    }

    pub fn engine_protocol(&self) -> EngineProtocol {
        EngineProtocol {
            protocol: engine_protocol(),
            minor: PROTOCOL_MINOR_VERSION,
        }
    }

    pub fn byte_path_endpoint(&self) -> Result<BytePathEndpoint, EngineError> {
        self.running
            .lock()
            .unwrap()
            .as_ref()
            .map(Self::endpoint)
            .ok_or(EngineError::NotRunning)
    }

    /// This phone's identity fingerprint (hex).
    pub fn fingerprint(&self) -> String {
        self.identity.fingerprint()
    }

    pub fn list_computers(&self) -> Result<EngineComputersChanged, EngineError> {
        if let Ok(sessions) = self.sessions() {
            return Ok(computers_of(&sessions.statuses()));
        }
        let peers = self.identity.peers().load().map_err(PairingError::from)?;
        Ok(EngineComputersChanged {
            revision: 0,
            computers: peers
                .into_iter()
                .map(|peer| EngineComputerStatus {
                    identity: peer.identity,
                    name: peer.name,
                    kind: "offline".into(),
                    reason: None,
                })
                .collect(),
        })
    }

    pub fn connection_info(&self, identity: String) -> Result<EngineConnectionInfo, EngineError> {
        let (info, relay_kind) = self
            .sessions()?
            .connection_details(identity)
            .ok_or(EngineError::NotFound)?;
        Ok(info_of(info, relay_kind))
    }

    pub fn reaches(&self, identity: String) -> Result<Vec<MobileReach>, EngineError> {
        Ok(self.sessions()?.reach(identity))
    }

    /// This phone's endpoint and its enrollment with one paired computer, for the
    /// hello proof. An enrollment is made now for a pairing that has none.
    pub fn proof_context(&self, identity: String) -> Result<ProofContext, EngineError> {
        let peers = self.identity.peers().load().map_err(PairingError::from)?;
        if !peers.iter().any(|peer| peer.identity == identity) {
            return Err(EngineError::NotFound);
        }
        let enrollment = self
            .identity
            .enrollments()
            .get_or_make(&identity)
            .map_err(|_| EngineError::from(PairingError::Storage))?;
        Ok(ProofContext {
            endpoint: self.identity.endpoint(),
            enrollment,
        })
    }

    /// Delete this phone's pin, routes and relay credentials for one computer.
    pub fn forget_computer(&self, identity: String) -> Result<(), EngineError> {
        Ok(self.sessions()?.forget(identity)?)
    }

    /// Look for a direct path to this computer now, with a fresh local network browse.
    /// Others reached through the relay look too, but not in a way they refused.
    pub fn probe_direct_now(&self, identity: String) -> Result<(), EngineError> {
        self.sessions()?.look_for_direct(&identity);
        Ok(())
    }

    pub fn parse_pairing_input(&self, raw: String) -> ParsedPairingInput {
        let raw = Zeroizing::new(raw);
        let text = raw.trim();
        let mut parsed = ParsedPairingInput {
            kind: "invalid".into(),
            requires_code: false,
            computer_name: None,
            host: None,
            port: None,
            error: None,
            discovery_instances: Vec::new(),
            host_device: None,
        };
        let link = text
            .split(['#', '?'])
            .next()
            .is_some_and(|uri| uri.eq_ignore_ascii_case("mousse://pair"));
        match self
            .pairing
            .inspect_invitation(text.to_owned(), InvitationArrival::InAppScan)
        {
            Ok(details) => {
                parsed.kind = if link { "link" } else { "qr" }.into();
                parsed.requires_code = details.needs_code;
                parsed.discovery_instances = details.discovery_instances;
                parsed.host_device = pairing::in_person_host(text);
                return parsed;
            }
            Err(error) if link => {
                parsed.error = Some(snake(&format!("{error:?}")));
                return parsed;
            }
            Err(_) => {}
        }
        match DirectAddress::parse(text) {
            Some(address) => {
                parsed.kind = "ip".into();
                parsed.requires_code = true;
                parsed.computer_name = address.name().map(Into::into);
                parsed.host = Some(match address.ip() {
                    Some(ip) => ip.to_string(),
                    None => address.name().unwrap_or_default().to_owned(),
                });
                parsed.port = Some(address.port);
            }
            None => parsed.error = Some("invalid_invitation".into()),
        }
        parsed
    }

    /// Pair from a QR code or `mousse://pair#` link. `scanned` is true only for
    /// the in-app scanner. An in-person invitation that came as a link (pasted,
    /// or opened from another app) pairs only with `confirmed`: its host's short
    /// device id (`ParsedPairingInput::host_device`) the person compared with
    /// the host's screen. Without it, or with another id, it is refused.
    pub fn start_pairing(
        &self,
        raw: String,
        code: Option<String>,
        device_name: Option<String>,
        scanned: bool,
        confirmed: Option<String>,
    ) -> Result<String, EngineError> {
        let code = code.map(Zeroizing::new);
        let arrival = if scanned {
            InvitationArrival::InAppScan
        } else {
            pairing::link_arrival(&raw, confirmed.as_deref())
        };
        let name = device_name.unwrap_or_else(|| self.device_name.clone());
        let attempt = self.pairing.clone().start_invitation(raw, arrival, name)?;
        let id = attempt_id();
        self.follow(id.clone(), attempt, code);
        Ok(id)
    }

    /// Pair with IP (wire 1.4): a typed address or name and the code the
    /// computer shows.
    pub fn pair_with_ip(
        &self,
        host: String,
        port: Option<u16>,
        code: String,
        device_name: Option<String>,
    ) -> Result<String, EngineError> {
        let address = typed_address(&host, port);
        let name = device_name.unwrap_or_else(|| self.device_name.clone());
        let attempt = self.pairing.clone().start_direct(address, code, name)?;
        let id = attempt_id();
        self.follow(id.clone(), attempt, None);
        Ok(id)
    }

    /// Answer a `code_required` update.
    pub fn submit_pairing_code(&self, attempt_id: String, code: String) -> Result<(), EngineError> {
        let attempt = self
            .attempts
            .lock()
            .unwrap()
            .get(&attempt_id)
            .cloned()
            .ok_or(EngineError::NotFound)?;
        Ok(attempt.submit_code(code)?)
    }

    /// Addresses the app's browse resolved for one of the invitation's instances.
    pub fn update_pairing_discovery(
        &self,
        attempt_id: String,
        instance: String,
        addresses: Vec<String>,
    ) {
        let attempt = self.attempts.lock().unwrap().get(&attempt_id).cloned();
        if let Some(attempt) = attempt {
            attempt.update_discovery(instance, addresses);
        }
    }

    pub fn cancel_pairing(&self, attempt_id: String) {
        let attempt = self.attempts.lock().unwrap().get(&attempt_id).cloned();
        if let Some(attempt) = attempt {
            attempt.cancel();
        }
    }

    pub fn on_foreground(&self) -> Result<(), EngineError> {
        self.app_foreground.send_replace(true);
        self.keep_hosted_anew();
        self.plus.set_foreground(true);
        Ok(self.sessions()?.set_foreground(true)?)
    }

    /// Connections stay up for a grace period, so a quick return needs no handshake.
    pub fn on_background(&self) -> Result<(), EngineError> {
        self.app_foreground.send_replace(false);
        self.keep_hosted_anew();
        self.plus.set_foreground(false);
        Ok(self.sessions()?.set_foreground(false)?)
    }

    pub fn on_network_change(&self) {
        self.plus.nudge();
        self.network_changes.send_modify(|_| {});
        self.keep_hosted_anew();
        if let Ok(sessions) = self.sessions() {
            sessions.network_changed();
        }
    }

    /// Tries computers that are not connected again now.
    pub fn retry_offline(&self) {
        if let Ok(sessions) = self.sessions() {
            sessions.retry_offline();
        }
    }

    /// The app's browse for Mousse computers on the local network (NSD, Bonjour).
    pub fn set_local_network_browser(&self, browser: Box<dyn LocalNetworkBrowser>) {
        let browser: Arc<dyn LocalNetworkBrowser> = Arc::from(browser);
        *self.browser.lock().unwrap() = Some(browser.clone());
        if let Ok(sessions) = self.sessions() {
            sessions.set_local_network_browser(Some(browser));
        }
    }

    /// Where Plus and account events go (`plusChanged`, `accountChanged`).
    pub fn set_plus_listener(&self, listener: Box<dyn PlusEvents>) {
        self.plus.set_listener(Arc::from(listener));
    }

    /// Use Mousse Plus at `url` (`https://api.mousse.work`), remembered for
    /// the next start. Reads nothing from the network.
    pub fn plus_open(&self, url: String) -> Result<PlusStatus, EngineError> {
        let before = self.plus.status().url;
        let previous_group = self.plus.group_link().map(|(_, id, root)| (id, root));
        let status = self.plus.open(&url);
        if self.plus.status().url != before {
            self.forget_account_computers();
            self.hosted_clear_all(previous_group);
        }
        Ok(status?)
    }

    /// The cached Plus status; `url` is None until Plus is opened.
    pub fn plus_status(&self) -> PlusStatus {
        self.plus.status()
    }

    /// Start a sign-in through the browser. The app opens `browser_url`; the
    /// browser comes back to `com.ryspa.mousse:/plus/return?code=…`, whose
    /// code goes to [`Self::plus_link_returned`]. The result arrives as a
    /// `link` Plus event.
    ///
    /// `url` (here and on the code, cancel and unlink calls): the Plus URL
    /// the app means; when a returned code switched URLs since, the call
    /// fails as `plus_switched` instead of acting on another one.
    pub fn plus_link_start(&self, url: Option<String>) -> Result<PlusLinkStart, EngineError> {
        Ok(self.plus.link_start(url.as_deref())?)
    }

    /// A handoff code pasted from the page's **Show code** (either case,
    /// with or without the hyphen). It goes out first.
    pub fn plus_link_code(&self, code: String, url: Option<String>) -> Result<(), EngineError> {
        Ok(self.plus.link_code(&code, url.as_deref())?)
    }

    /// The handoff code the return link brought back, exactly as it
    /// travels. Any app can fire that link, so at most two returned codes
    /// count per sign-in, queued behind codes already taken; after that
    /// only a pasted code does, and one past the cap fails as
    /// `code_dropped` (one Plus already refused as `code_rejected`). The
    /// code goes to the Plus URL whose sign-in waits for it.
    pub fn plus_link_returned(&self, code: String) -> Result<(), EngineError> {
        let before = self.plus.status().url;
        let previous_group = self.plus.group_link().map(|(_, id, root)| (id, root));
        let returned = self.plus.link_returned(&code);
        if self.plus.status().url != before {
            self.forget_account_computers();
            self.hosted_clear_all(previous_group);
        }
        Ok(returned?)
    }

    /// Stop waiting for a sign-in and forget it.
    pub fn plus_link_cancel(&self, url: Option<String>) -> Result<(), EngineError> {
        Ok(self.plus.link_cancel(url.as_deref())?)
    }

    /// Unlink this phone from its Plus account (Plus stops serving it).
    pub fn plus_unlink(&self, url: Option<String>) -> Result<(), EngineError> {
        let previous_group = self.plus.group_link().map(|(_, id, root)| (id, root));
        let unlinked = self.plus.unlink(url.as_deref());
        // Plus may have taken the unlink even when saving it here failed:
        // whatever left the link stops reaching the account's computers.
        if unlinked.is_ok() || !self.plus.status().linked() {
            self.forget_account_computers();
            self.hosted_clear_all(previous_group);
        }
        Ok(unlinked?)
    }

    /// The Mousse ID profile of the linked account, read from Plus. A Plus
    /// with no profiles yet (it answers 404) fails as `profile_unavailable`.
    /// `url` as on [`Self::plus_unlink`]: a read meant for a Plus URL no
    /// longer open fails as `plus_switched`.
    pub fn plus_profile(&self, url: Option<String>) -> Result<plus::PlusProfile, EngineError> {
        Ok(self.plus.profile(url.as_deref())?)
    }

    /// Set the username, the picture to one of the defaults, or both, in one
    /// write. Refused by Plus as `taken`, `invalid`, `reserved` or
    /// `rate_limited`; a username outside the rule is `username_invalid`
    /// before anything is sent. `url` as on [`Self::plus_unlink`].
    pub fn plus_set_profile(
        &self,
        username: Option<String>,
        default_id: Option<String>,
        url: Option<String>,
    ) -> Result<plus::PlusProfile, EngineError> {
        Ok(self
            .plus
            .set_profile(username.as_deref(), default_id.as_deref(), url.as_deref())?)
    }

    /// A picture of the person's own (PNG, JPEG or WebP, at most 5 MB;
    /// otherwise `avatar_type` or `avatar_too_large`) as the account's
    /// picture. Answers its URL. `url` as on [`Self::plus_unlink`].
    pub fn plus_upload_avatar(
        &self,
        image: Vec<u8>,
        url: Option<String>,
    ) -> Result<String, EngineError> {
        Ok(self.plus.upload_avatar(&image, url.as_deref())?)
    }

    /// The default pictures a profile may pick.
    pub fn plus_avatar_defaults(&self) -> Result<Vec<plus::PlusAvatarDefault>, EngineError> {
        Ok(self.plus.avatar_defaults()?)
    }

    /// Whether `username` is free now, for the live check while it is typed.
    pub fn plus_check_username(
        &self,
        username: String,
    ) -> Result<plus::PlusUsernameCheck, EngineError> {
        Ok(self.plus.check_username(&username)?)
    }

    /// Reach a computer of this phone's Plus account with no pairing. Its
    /// status comes in `computersChanged` like a paired computer's: while
    /// its owner has not chosen Allow yet it stays `offline` with reason
    /// `awaiting_approval` and is asked again every few seconds; a computer
    /// that declined shows `access_denied`. A paired computer with the same
    /// identity wins. Workers stop in the background and start again in
    /// the foreground, like paired ones; the app re-adds its computers
    /// after each start.
    pub fn account_connect(&self, identity: String, name: String) -> Result<(), EngineError> {
        let identity = canonical_identity(&identity)?;
        let sessions = self.sessions()?;
        let (client, _url) = self.plus.account_client()?;
        let dialler = client.clone();
        let access: session::AccountAccess = Arc::new(move |computer| {
            let client = dialler.clone();
            Box::pin(async move { account_access(&client, computer).await })
        });
        sessions
            .add_account_computer(identity.clone(), session::AccountComputer { name, access })?;
        // A sign-out or another Plus URL while this ran cleared the account
        // computers before this one went in: it goes too.
        let current = self.plus.account_client().ok();
        if !current.is_some_and(|(now, _)| Arc::ptr_eq(&now, &client)) {
            sessions.remove_account_computer(&identity)?;
            return Err(
                plus::PlusFailure::new("not_linked", "this phone signed out meanwhile").into(),
            );
        }
        Ok(())
    }

    /// Stop reaching an account computer (Cancel, or the app forgot it).
    pub fn account_disconnect(&self, identity: String) -> Result<(), EngineError> {
        let identity = canonical_identity(&identity)?;
        Ok(self.sessions()?.remove_account_computer(&identity)?)
    }

    /// This phone's short device ID as its account computers show it on
    /// their Allow prompt (6 hex digits).
    pub fn account_short_id(&self) -> String {
        self.identity.short_fingerprint()
    }

    /// Account trust: this phone's view of its Plus account.
    pub fn account_status(&self) -> AccountStatus {
        self.plus
            .account()
            .map_or_else(AccountStatus::off, |account| account.status())
    }

    /// The account's other devices, as the last verified list named them.
    pub fn account_devices(&self) -> Vec<AccountDevice> {
        self.plus
            .account()
            .map(|account| account.devices())
            .unwrap_or_default()
    }

    /// Fetch the account's device list again now.
    pub fn account_refresh(&self) -> Result<(), EngineError> {
        // Not `account()`: a saved URL whose folder can't be opened says so.
        self.plus.current_account()?.wake();
        Ok(())
    }

    pub fn perf_spans(&self) -> Vec<EnginePerfSpan> {
        perf::perf_spans()
            .into_iter()
            .map(|span| EnginePerfSpan {
                name: span.action,
                subject: span.key,
                started_at_ms: span.started_at_ms,
                marks: span
                    .marks
                    .into_iter()
                    .map(|mark| EnginePerfMark {
                        label: mark.name,
                        elapsed_ms: mark.ms,
                    })
                    .collect(),
                calls: span.calls,
                bytes_in: span.bytes_in,
                bytes_out: span.bytes_out,
                notes: span.note.into_iter().collect(),
            })
            .collect()
    }
}

impl Drop for PhoneNetEngine {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A pause that comes before the engine starts holds: the engine starts in the
    /// background, so direct QUIC may not punch (or open a socket) until the app is
    /// back. Stopping takes the foreground away from it again.
    #[cfg(feature = "quic")]
    #[test]
    fn a_pause_before_start_keeps_direct_quic_in_the_background() {
        use mousse_net_core::identity::SoftwareKey;
        use mousse_net_io::rng::{os_rng, random_bytes};

        struct Signer(SoftwareKey);
        impl PlatformIdentitySigner for Signer {
            fn public_key_sec1(&self) -> Result<Vec<u8>, IdentityError> {
                Ok(self.0.public_key().as_bytes().to_vec())
            }
            fn sign_der(&self, record: Vec<u8>) -> Result<Vec<u8>, IdentityError> {
                Ok(self.0.sign_raw(&record).to_der())
            }
        }
        struct NoEvents;
        impl PhoneNetEvents for NoEvents {
            fn computers_changed(&self, _event: EngineComputersChanged) {}
            fn pairing_update(&self, _event: PairingUpdate) {}
        }

        let sandbox = std::env::temp_dir().join(mousse_net_io::store::hex(&random_bytes::<16>()));
        std::fs::create_dir(&sandbox).unwrap();
        let engine = PhoneNetEngine::new(
            Box::new(Signer(SoftwareKey::generate(&mut os_rng()))),
            sandbox.to_str().unwrap().into(),
            "phone".into(),
            "http://localhost".into(),
            Box::new(NoEvents),
        )
        .unwrap();
        assert!(engine.on_background().is_err(), "not running yet");
        engine.start().unwrap();
        assert!(
            !engine.quic.may_punch(),
            "started in the foreground after a pause"
        );
        assert!(!engine.quic.socket_state().1);
        engine.on_foreground().unwrap();
        assert!(engine.quic.may_punch());
        engine.stop();
        assert!(
            !engine.quic.may_punch(),
            "stopped but still in the foreground"
        );
        let _ = std::fs::remove_dir_all(&sandbox);
    }

    #[test]
    fn names_read_as_snake_case() {
        assert_eq!(snake("AttemptsExhausted"), "attempts_exhausted");
        assert_eq!(snake("NoAnswer"), "no_answer");
        assert_eq!(snake("Busy"), "busy");
    }

    #[test]
    fn typed_addresses_get_their_port() {
        assert_eq!(
            typed_address("192.168.1.20", Some(47100)),
            "192.168.1.20:47100"
        );
        assert_eq!(typed_address("fe80::1", Some(47100)), "[fe80::1]:47100");
        assert_eq!(typed_address("[fe80::1]", Some(1)), "[fe80::1]:1");
        assert_eq!(typed_address(" desk.local:5 ", None), "desk.local:5");
    }

    #[test]
    fn pairing_steps_map_to_the_contract_phases() {
        let code = update_of(
            "a",
            &PairingStep::NeedsCode {
                attempts_left: 2,
                retry: true,
            },
        );
        assert_eq!(code.phase, "code_required");
        assert_eq!(code.attempts_remaining, Some(2));
        let failed = update_of(
            "a",
            &PairingStep::Failed {
                error: PairingError::WrongCode,
                attempts_left: Some(1),
            },
        );
        assert_eq!(failed.error_code.as_deref(), Some("wrong_code"));
        assert_eq!(update_of("a", &PairingStep::Cancelled).phase, "cancelled");
        assert_eq!(
            update_of(
                "a",
                &PairingStep::WaitingForAllow {
                    short_id: "AB12".into()
                }
            )
            .message,
            Some("AB12".into())
        );
    }
}
