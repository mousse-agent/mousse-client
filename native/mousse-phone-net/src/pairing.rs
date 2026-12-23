pub(crate) mod hello;

use crate::{
    routes::{InvitationRoute, RelayState},
    MobileIdentity,
};
use mousse_net_core::{
    control::DIRECT_MINOR_VERSION,
    pairing::{
        Arrival, DirectEnd, DirectJoinError, DirectJoinerState, DirectPaired, InvitationKind,
        JoinerError, PairingCode, Ticket,
    },
    ErrorCode,
};
use mousse_net_io::{
    caller::{
        route_rank, Caller, CodeEntry, DirectDialFailure, DirectJoin, DirectJoinEvent, DirectPins,
        DirectSetup, JoinOutcome,
    },
    conn::local_minor,
    pipe::{route_from_addr, route_uri, AddrClass, AddrPolicy, LocalRoute, Route},
    relay::RelayError,
    store::{hex, short_id, FlowRecordStore, PeerRecord},
    Connection, Limits, NetError, SystemClock,
};
use std::{
    net::SocketAddr,
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tokio::{
    runtime::{Builder, Runtime},
    sync::{oneshot, watch},
};
use zeroize::Zeroizing;

const MAX_DISCOVERY_ADDRESSES: usize = 16;

#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Error)]
pub enum PairingError {
    InvalidInvitation,
    ScanInApp,
    OwnDevice,
    InvalidAddress,
    InvalidCode,
    InvalidName,
    NoRoute,
    Unreachable,
    /// A typed name did not resolve (Pair with IP, wire 1.4).
    NotFound,
    NotMousse,
    ForbiddenAddress,
    /// The invitation goes through a relay whose address works only on its own
    /// network, and this phone uses no such relay of another device.
    RelayNotPublic,
    NeedsUpdate,
    AttemptsExhausted,
    WrongCode,
    Declined,
    NotAuthorized,
    Disconnected,
    Storage,
    Busy,
    AppProtocol,
    WrongState,
    CancelUnconfirmed,
    Internal,
}

impl std::fmt::Display for PairingError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{self:?}")
    }
}

impl std::error::Error for PairingError {}

impl From<NetError> for PairingError {
    fn from(error: NetError) -> Self {
        if matches!(
            error,
            NetError::Store(_) | NetError::Join(JoinerError::BadRecord)
        ) {
            // `Storage` alone hides the cause (a path, an OS error); keep it in the log.
            crate::perf::log(&format!("pairing storage error: {error:?}"));
        }
        match error {
            NetError::Closed(reason) => wire_error(reason.code()),
            NetError::Join(error) => match error {
                JoinerError::InPersonFromLink => Self::ScanInApp,
                JoinerError::OwnTicket => Self::OwnDevice,
                JoinerError::InvalidName => Self::InvalidName,
                JoinerError::BadRecord => Self::Storage,
                other => wire_error(other.code()),
            },
            NetError::Store(_) => Self::Storage,
            NetError::Version { .. } => Self::NeedsUpdate,
            NetError::Forbidden(_) => Self::ForbiddenAddress,
            NetError::Io(_) | NetError::Timeout(_) => Self::Unreachable,
            NetError::PeerCertificate(_) | NetError::Tls(_) => Self::NotMousse,
            NetError::PairPeer(_) => Self::NotAuthorized,
            NetError::Refused(reason)
                if reason == "another pairing with this link is in progress on this device" =>
            {
                Self::Busy
            }
            _ => Self::Internal,
        }
    }
}

/// Why one way of an invitation did not open.
pub(crate) fn open_failure(way: &InvitationRoute, error: NetError) -> PairingError {
    match error {
        NetError::Forbidden(_) if way.is_relay() => PairingError::RelayNotPublic,
        NetError::Relay(
            RelayError::Io(_)
            | RelayError::Timeout
            | RelayError::Unreachable
            | RelayError::Closed(_),
        ) => PairingError::Unreachable,
        error => error.into(),
    }
}

fn wire_error(code: Option<ErrorCode>) -> PairingError {
    match code {
        Some(ErrorCode::InvitationInvalid) => PairingError::InvalidInvitation,
        Some(ErrorCode::PairingDeclined) => PairingError::Declined,
        Some(ErrorCode::AttemptsExhausted) => PairingError::AttemptsExhausted,
        Some(ErrorCode::PairingFailed) => PairingError::WrongCode,
        Some(ErrorCode::UnsupportedVersion) => PairingError::NeedsUpdate,
        Some(ErrorCode::NotAuthorized | ErrorCode::GrantRevoked) => PairingError::NotAuthorized,
        Some(ErrorCode::InternalError) => PairingError::Internal,
        _ => PairingError::Disconnected,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum InvitationArrival {
    InAppScan,
    LinkOrPaste,
}

#[derive(uniffi::Record)]
pub struct InvitationDetails {
    pub needs_code: bool,
    /// Instance labels (without the ._mousse._tcp.local. suffix).
    pub discovery_instances: Vec<String>,
    pub discovery_service_type: String,
    pub tcp_candidates: Vec<String>,
    pub has_tailnet_route: bool,
    pub has_alternative_route: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum PairingStep {
    Connecting,
    CheckingCode,
    NeedsCode {
        attempts_left: u8,
        retry: bool,
    },
    WaitingForAllow {
        short_id: String,
    },
    Reconnecting,
    Cancelling,
    Paired {
        identity: String,
        name: String,
        /// The pin is durable even if the desktop app did not answer its hello.
        session_error: Option<PairingError>,
    },
    Failed {
        error: PairingError,
        attempts_left: Option<u8>,
    },
    Cancelled,
}

impl PairingStep {
    fn ended(&self) -> bool {
        matches!(
            self,
            Self::Paired { .. } | Self::Failed { .. } | Self::Cancelled
        )
    }
}

#[derive(Clone, uniffi::Record)]
pub struct PairingStatus {
    pub revision: u64,
    pub step: PairingStep,
}

type CodeSlot = Arc<Mutex<Option<oneshot::Sender<Zeroizing<String>>>>>;

/// A single operation. Dropping the engine's handle also requests cancellation.
pub struct PairingAttempt {
    status: watch::Receiver<PairingStatus>,
    code: CodeSlot,
    cancel: Mutex<Option<oneshot::Sender<()>>>,
    discovery: watch::Sender<Vec<(String, SocketAddr)>>,
    instances: Vec<String>,
    policy: AddrPolicy,
}

impl PairingAttempt {
    pub fn status(&self) -> PairingStatus {
        self.status.borrow().clone()
    }

    /// Wait for a newer snapshot. A terminal snapshot is returned immediately.
    pub async fn next_status(&self, after_revision: u64) -> PairingStatus {
        let mut receiver = self.status.clone();
        loop {
            let status = receiver.borrow_and_update().clone();
            if status.revision > after_revision || status.step.ended() {
                return status;
            }
            if receiver.changed().await.is_err() {
                return status;
            }
        }
    }

    pub fn submit_code(&self, code: String) -> Result<(), PairingError> {
        let mut code = Zeroizing::new(code);
        let trimmed = code.trim();
        if PairingCode::parse(trimmed).is_none() {
            return Err(PairingError::InvalidCode);
        }
        if trimmed.len() != code.len() {
            code = Zeroizing::new(trimmed.to_owned());
        }
        self.code
            .lock()
            .unwrap()
            .take()
            .ok_or(PairingError::WrongState)?
            .send(code)
            .map_err(|_| PairingError::WrongState)
    }

    /// Replace the latest resolved sockets for a matching DNS-SD instance.
    /// Only LAN addresses can come from discovery. The invitation still supplies the TLS pin.
    pub fn update_discovery(&self, instance: String, addresses: Vec<String>) {
        if !self.instances.contains(&instance) {
            return;
        }
        let addresses = addresses
            .into_iter()
            .take(MAX_DISCOVERY_ADDRESSES)
            .filter_map(|address| address.parse::<SocketAddr>().ok())
            .filter(|address| {
                address.port() != 0 && self.policy.class_of(*address) == AddrClass::Lan
            });
        self.discovery.send_modify(|found| {
            found.retain(|(name, _)| *name != instance);
            found.extend(addresses.map(|address| (instance.clone(), address)));
        });
    }

    pub fn cancel(&self) {
        if let Some(sender) = self.cancel.lock().unwrap().take() {
            let _ = sender.send(());
        }
    }
}

fn publish(status: &watch::Sender<PairingStatus>, step: PairingStep) {
    status.send_if_modified(|current| {
        if current.step == step {
            return false;
        }
        current.revision += 1;
        current.step = step;
        true
    });
}

struct CodePrompt {
    status: watch::Sender<PairingStatus>,
    slot: CodeSlot,
}

impl CodeEntry for CodePrompt {
    async fn code(&mut self, retry: Option<u8>) -> Option<String> {
        self.ask(retry.unwrap_or(0), retry.is_some()).await
    }

    async fn ask(&mut self, attempts_left: u8, retry: bool) -> Option<String> {
        let (sender, receiver) = oneshot::channel();
        *self.slot.lock().unwrap() = Some(sender);
        publish(
            &self.status,
            PairingStep::NeedsCode {
                attempts_left,
                retry,
            },
        );
        let mut code = receiver.await.ok()?;
        publish(&self.status, PairingStep::CheckingCode);
        Some(std::mem::take(&mut *code))
    }
}

pub(crate) fn runtime() -> Result<&'static Runtime, PairingError> {
    static RUNTIME: OnceLock<Option<Runtime>> = OnceLock::new();
    RUNTIME
        .get_or_init(|| {
            Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .ok()
        })
        .as_ref()
        .ok_or(PairingError::Internal)
}

pub struct MobilePairing {
    identity: Arc<MobileIdentity>,
    caller: Arc<Caller>,
    policy: AddrPolicy,
}

impl MobilePairing {
    pub fn new(identity: Arc<MobileIdentity>) -> Result<Arc<Self>, PairingError> {
        let policy = AddrPolicy::for_build()?;
        let mut caller = Caller::new(
            identity.signer(),
            Arc::new(SystemClock::new()),
            Limits::DEFAULT,
        );
        caller.use_addr_policy(policy.clone());
        caller.use_flow_records(Arc::new(FlowRecordStore::in_dir(identity.peers().dir())));
        Ok(Arc::new(Self {
            identity,
            caller: Arc::new(caller),
            policy,
        }))
    }

    pub fn direct_available(&self) -> bool {
        local_minor() >= DIRECT_MINOR_VERSION
    }

    pub fn inspect_invitation(
        &self,
        input: String,
        arrival: InvitationArrival,
    ) -> Result<InvitationDetails, PairingError> {
        let (ticket, _) = ticket_input(input, arrival)?;
        Ok(InvitationDetails {
            needs_code: ticket.kind == InvitationKind::SendLink,
            discovery_instances: instances(&ticket),
            discovery_service_type: mousse_net_io::discovery::SERVICE_TYPE.into(),
            tcp_candidates: tcp_routes(&ticket)
                .into_iter()
                .filter_map(|route| route.to_route().map(|route| route_uri(&route)))
                .collect(),
            has_alternative_route: ticket.routes.iter().any(|hint| {
                Route::parse(hint)
                    .ok()
                    .and_then(LocalRoute::from_route)
                    .is_some()
                    || RelayState::ticket_routes(std::slice::from_ref(hint))
                        .next()
                        .is_some()
            }),
            has_tailnet_route: tcp_routes(&ticket).iter().any(|route| {
                route.ip().zip(route.port()).is_some_and(|(ip, port)| {
                    self.policy.class_of(SocketAddr::new(ip, port)) == AddrClass::Tailnet
                })
            }),
        })
    }

    pub fn start_invitation(
        self: Arc<Self>,
        input: String,
        arrival: InvitationArrival,
        device_name: String,
    ) -> Result<Arc<PairingAttempt>, PairingError> {
        let (ticket, arrival) = ticket_input(input, arrival)?;
        self.caller
            .check_join(&ticket, arrival, &device_name, false)?;
        let runtime = runtime()?;
        let (attempt, mut task) = self.attempt(instances(&ticket));
        runtime.spawn(async move {
            let mut codes = CodePrompt {
                status: task.status.clone(),
                slot: task.code.clone(),
            };
            let result = {
                let join = self.join_ticket(
                    ticket,
                    arrival,
                    &device_name,
                    &mut codes,
                    &mut task.discovery,
                );
                tokio::pin!(join);
                tokio::select! {
                    biased;
                    _ = &mut task.cancel => {
                        let waiting_for_code = task.code.lock().unwrap().take().is_some();
                        if waiting_for_code {
                            // Let CodeEntry return None, so the engine cancels
                            // the connection and releases its ticket hold.
                            let _ = (&mut join).await;
                        }
                        None
                    }
                    result = &mut join => Some(result),
                }
            };
            task.code.lock().unwrap().take();
            let step = match result {
                None => PairingStep::Cancelled,
                Some(Err(error)) => failed(error),
                Some(Ok((peer, connection))) => {
                    let step =
                        finish_pairing(peer.identity, peer.name, Some(connection), &device_name)
                            .await;
                    self.identity.peers_changed();
                    step
                }
            };
            publish(&task.status, step);
        });
        Ok(attempt)
    }

    pub fn start_direct(
        self: Arc<Self>,
        address: String,
        code: String,
        device_name: String,
    ) -> Result<Arc<PairingAttempt>, PairingError> {
        let code = Zeroizing::new(code);
        if !self.direct_available() {
            return Err(PairingError::NeedsUpdate);
        }
        let runtime = runtime()?;
        let (attempt, task) = self.attempt(Vec::new());
        let join = {
            let _entered = runtime.enter();
            self.caller
                .join_direct(&self.direct_setup(), address.trim(), &code, &device_name)
                .map_err(|error| match error {
                    DirectJoinError::BadAddress => PairingError::InvalidAddress,
                    DirectJoinError::BadCode(_) => PairingError::InvalidCode,
                    DirectJoinError::InvalidName => PairingError::InvalidName,
                    _ => PairingError::Internal,
                })?
        };
        runtime.spawn(self.run_direct(join, task, device_name));
        Ok(attempt)
    }
}

struct AttemptTask {
    status: watch::Sender<PairingStatus>,
    code: CodeSlot,
    cancel: oneshot::Receiver<()>,
    discovery: watch::Receiver<Vec<(String, SocketAddr)>>,
}

impl MobilePairing {
    fn attempt(&self, instances: Vec<String>) -> (Arc<PairingAttempt>, AttemptTask) {
        let (status, latest) = watch::channel(PairingStatus {
            revision: 0,
            step: PairingStep::Connecting,
        });
        let (cancel, cancel_rx) = oneshot::channel();
        let (discovery, discovery_rx) = watch::channel(Vec::new());
        let code = Arc::new(Mutex::new(None));
        let attempt = Arc::new(PairingAttempt {
            status: latest,
            code: code.clone(),
            cancel: Mutex::new(Some(cancel)),
            discovery,
            instances,
            policy: self.policy.clone(),
        });
        (
            attempt,
            AttemptTask {
                status,
                code,
                cancel: cancel_rx,
                discovery: discovery_rx,
            },
        )
    }

    async fn join_ticket(
        &self,
        ticket: Ticket,
        arrival: Arrival,
        name: &str,
        codes: &mut CodePrompt,
        discovery: &mut watch::Receiver<Vec<(String, SocketAddr)>>,
    ) -> Result<(PeerRecord, Connection), PairingError> {
        let pin = hex(ticket.host_identity.as_bytes());
        let existing = self
            .identity
            .peers()
            .load()?
            .into_iter()
            .find(|peer| peer.identity == pin);
        let direct_routes: Vec<_> = ticket
            .routes
            .iter()
            .filter_map(|hint| LocalRoute::from_route(Route::parse(hint).ok()?))
            .collect();
        let needs_discovery = !instances(&ticket).is_empty();
        let browse_deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        let mut tried = Vec::new();
        let mut relays = RelayState::ticket_routes(&ticket.routes);
        let mut last_error = PairingError::NoRoute;
        while tried.len() < MAX_DISCOVERY_ADDRESSES {
            let mut candidates = direct_routes.clone();
            // Read the latest feed after each failed route. A disappearing host
            // drops out until native discovery sees its instance again.
            let found_lan = {
                let found = discovery.borrow_and_update();
                for (_, address) in found.iter() {
                    if let Some(route) = LocalRoute::from_route(route_from_addr(*address)) {
                        if !candidates.contains(&route) {
                            candidates.push(route);
                        }
                    }
                }
                !found.is_empty()
            };
            let route = candidates
                .into_iter()
                .filter(|route| !tried.contains(route))
                .min_by_key(|route| route_rank(&self.policy, route).unwrap_or(usize::MAX));
            let wait_for_browse = needs_discovery
                && !found_lan
                && route
                    .as_ref()
                    .is_none_or(|route| !self.policy.automatic(route));
            if wait_for_browse
                && tokio::time::Instant::now() < browse_deadline
                && tokio::time::timeout_at(browse_deadline, discovery.changed())
                    .await
                    .is_ok_and(|result| result.is_ok())
            {
                continue;
            }
            let candidate = match route {
                Some(route) => {
                    tried.push(route.clone());
                    InvitationRoute::Direct(route)
                }
                None => match relays.next() {
                    Some(route) => InvitationRoute::Relay(route),
                    None => break,
                },
            };
            let pipe = match candidate
                .open(&self.caller, self.identity.relay().dialer(), &ticket)
                .await
            {
                Ok(pipe) => pipe,
                Err(error) => {
                    last_error = open_failure(&candidate, error);
                    continue;
                }
            };
            if ticket.kind == InvitationKind::InPerson {
                publish(
                    &codes.status,
                    PairingStep::WaitingForAllow {
                        short_id: hex(&self.caller.identity().fingerprint()[..3]),
                    },
                );
            }
            let redial = || candidate.open(&self.caller, self.identity.relay().dialer(), &ticket);
            let result = self
                .caller
                .join_with_redial(
                    pipe,
                    &ticket,
                    arrival,
                    name,
                    codes,
                    existing.is_some(),
                    redial,
                )
                .await;
            let (connection, outcome) = match result {
                Ok(joined) => joined,
                Err(error) if error.is_step1() => {
                    last_error = error.into();
                    publish(&codes.status, PairingStep::Connecting);
                    continue;
                }
                Err(error) => return Err(error.into()),
            };
            let peer = match outcome {
                JoinOutcome::Paired(host) => {
                    let peer = peer_record(
                        pin,
                        host.name,
                        host.role.as_str().to_owned(),
                        ticket.routes.clone(),
                        Some(candidate.hint()),
                        paired_addresses(
                            existing
                                .as_ref()
                                .map(|peer| {
                                    crate::session_routes::kept_addresses(&self.identity, peer)
                                })
                                .transpose()?
                                .unwrap_or_default(),
                            &ticket.routes,
                            &candidate.hint(),
                        ),
                        self.caller.now().0,
                    );
                    if candidate.is_relay() {
                        self.identity
                            .relay()
                            .remember_tag(ticket.host_identity, &ticket)?;
                    }
                    self.identity.peers().upsert(peer.clone())?;
                    // A new ceremony: a fresh enrollment, so a computer that pinned an older
                    // pairing with this phone never takes it for this one. Without one the
                    // pairing could not prove itself, so it does not report success.
                    self.identity
                        .enrollments()
                        .renew(&peer.identity)
                        .map_err(|_| PairingError::Storage)?;
                    peer
                }
                JoinOutcome::AlreadyPaired => existing.ok_or(PairingError::NotAuthorized)?,
            };
            self.caller.pin_stored(&ticket)?;
            return Ok((peer, connection));
        }
        Err(last_error)
    }

    fn direct_setup(&self) -> DirectSetup {
        DirectSetup {
            records: Arc::new(self.identity.direct_records().clone()),
            pins: Arc::new(DirectPeerStore(self.identity.clone())),
            denied: Arc::new(|_| false),
            may_contact: None,
        }
    }

    async fn run_direct(
        self: Arc<Self>,
        mut join: DirectJoin,
        mut task: AttemptTask,
        name: String,
    ) {
        let mut state = join.state();
        let mut cancelling = false;
        let mut confirmation = None;
        let mut paired = None;
        loop {
            let current = *state.borrow_and_update();
            if !cancelling {
                let step = match current {
                    DirectJoinerState::Exchanging => PairingStep::CheckingCode,
                    DirectJoinerState::AwaitingAllow => PairingStep::WaitingForAllow {
                        short_id: hex(&self.caller.identity().fingerprint()[..3]),
                    },
                    DirectJoinerState::Away => PairingStep::Reconnecting,
                    _ => PairingStep::Connecting,
                };
                if !matches!(
                    current,
                    DirectJoinerState::Paired | DirectJoinerState::Ended(_)
                ) {
                    publish(&task.status, step);
                }
            }
            tokio::select! {
                biased;
                _ = &mut task.cancel, if !cancelling => {
                    cancelling = true;
                    publish(&task.status, PairingStep::Cancelling);
                    confirmation = join.cancel().ok().map(|cancel| Box::pin(cancel.confirmed()));
                }
                confirmed = async { confirmation.as_mut().unwrap().await }, if confirmation.is_some() => {
                    confirmation = None;
                    if confirmed.is_ok() {
                        // The durable cancel may still need to be delivered to a
                        // host that is offline. The user can leave the screen.
                        publish(&task.status, PairingStep::Cancelled);
                        let _ = join.finish().await;
                        return;
                    }
                }
                _ = state.changed() => {}
                event = join.event() => match event {
                    Some(DirectJoinEvent::Paired(host)) => paired = Some(host),
                    None => break,
                    _ => {}
                }
            }
        }
        // DirectPins ran before the engine cleared the pending record.
        let result = join.finish().await;
        let step = match result {
            Ok(joined) if joined.end == DirectEnd::Paired => match paired {
                Some(host) => {
                    let step = finish_pairing(
                        hex(host.identity.as_bytes()),
                        host.name,
                        joined.connection,
                        &name,
                    )
                    .await;
                    self.identity.peers_changed();
                    step
                }
                None => failed(PairingError::Internal),
            },
            _ if cancelling => match confirmation {
                Some(confirm) => match confirm.await {
                    Ok(()) => PairingStep::Cancelled,
                    Err(_) => failed(PairingError::CancelUnconfirmed),
                },
                _ => failed(PairingError::CancelUnconfirmed),
            },
            Ok(joined) => direct_end(joined.end, joined.dial),
            Err(error) => failed(error.into()),
        };
        publish(&task.status, step);
    }
}

struct DirectPeerStore(Arc<MobileIdentity>);

impl DirectPins for DirectPeerStore {
    fn store(&self, paired: &DirectPaired) -> Result<(), NetError> {
        let route = format!("tcp://{}", paired.address);
        let now = mousse_net_io::Clock::now(&SystemClock::new()).0;
        let record = peer_record(
            hex(paired.identity.as_bytes()),
            paired.name.clone(),
            paired.role.as_str().to_owned(),
            Vec::new(),
            Some(route.clone()),
            vec![route],
            now,
        );
        let identity = record.identity.clone();
        self.0.peers().upsert(record)?;
        // A new ceremony: a fresh enrollment (see `join_ticket`).
        self.0
            .enrollments()
            .renew(&identity)
            .map(|_| ())
            .map_err(|_| NetError::Store("enrollments.json".into()))
    }
}

/// A new pairing's addresses: those the person kept, and the route the
/// pairing completed over (`completed_over`, canonical), which counts as the
/// person's. The ticket's other routes stay listed and off.
fn paired_addresses(mut kept: Vec<String>, ticket: &[String], completed_over: &str) -> Vec<String> {
    let offered: Vec<String> = ticket
        .iter()
        .map(|hint| match mousse_net_core::pairing::Route::parse(hint) {
            Ok(route) => mousse_net_io::pipe::route_uri(&route),
            Err(_) => hint.clone(),
        })
        .collect();
    for route in mousse_net_core::route_select::added_at_pairing(&offered, completed_over) {
        if !kept.contains(&route) {
            kept.push(route);
        }
    }
    kept
}

fn peer_record(
    identity: String,
    name: String,
    role: String,
    routes: Vec<String>,
    last_route: Option<String>,
    addresses: Vec<String>,
    paired_at: u64,
) -> PeerRecord {
    PeerRecord {
        identity,
        name,
        role,
        routes,
        last_route,
        addresses,
        offered: Vec::new(),
        paired_at,
    }
}

async fn finish_pairing(
    identity: String,
    name: String,
    connection: Option<Connection>,
    device_name: &str,
) -> PairingStep {
    let session_error = match connection {
        Some(connection) => hello::exchange(&connection, device_name).await.err(),
        None => Some(PairingError::Disconnected),
    };
    PairingStep::Paired {
        identity,
        name,
        session_error,
    }
}

fn failed(error: PairingError) -> PairingStep {
    PairingStep::Failed {
        error,
        attempts_left: None,
    }
}

fn direct_end(end: DirectEnd, dial: Option<DirectDialFailure>) -> PairingStep {
    if let Some(dial) = dial {
        return failed(match dial {
            DirectDialFailure::Unreachable => PairingError::Unreachable,
            DirectDialFailure::NotMousse => PairingError::NotMousse,
            DirectDialFailure::Forbidden => PairingError::ForbiddenAddress,
            DirectDialFailure::NotFound => PairingError::NotFound,
        });
    }
    match end {
        DirectEnd::CodeFailed { attempts_left } => PairingStep::Failed {
            error: PairingError::WrongCode,
            attempts_left: Some(attempts_left),
        },
        DirectEnd::NotReceived { attempts_left } => PairingStep::Failed {
            error: PairingError::Disconnected,
            attempts_left: Some(attempts_left),
        },
        DirectEnd::NeedsUpdate => failed(PairingError::NeedsUpdate),
        DirectEnd::OwnDevice => failed(PairingError::OwnDevice),
        DirectEnd::AttemptsExhausted => failed(PairingError::AttemptsExhausted),
        DirectEnd::Busy => failed(PairingError::Busy),
        DirectEnd::BadRecord => failed(PairingError::Storage),
        DirectEnd::Cancelled | DirectEnd::Closed(Some(ErrorCode::Cancelled)) => {
            PairingStep::Cancelled
        }
        DirectEnd::Closed(code) => failed(wire_error(code)),
        _ => failed(PairingError::Disconnected),
    }
}

fn ticket_input(
    input: String,
    arrival: InvitationArrival,
) -> Result<(Ticket, Arrival), PairingError> {
    let input = Zeroizing::new(input);
    let text = input.trim();
    if text.len() > 8192 {
        return Err(PairingError::InvalidInvitation);
    }
    let fragment = match text.split_once('#') {
        Some((prefix, fragment))
            if prefix
                .split('?')
                .next()
                .is_some_and(|uri| uri.eq_ignore_ascii_case("mousse://pair")) =>
        {
            fragment
        }
        Some(_) => return Err(PairingError::InvalidInvitation),
        None => text,
    };
    let ticket = Ticket::from_fragment(fragment).map_err(|_| PairingError::InvalidInvitation)?;
    let arrival = match arrival {
        InvitationArrival::InAppScan => Arrival::InAppScan,
        InvitationArrival::LinkOrPaste => Arrival::Link,
    };
    if ticket.kind == InvitationKind::InPerson && arrival == Arrival::Link {
        return Err(PairingError::ScanInApp);
    }
    Ok((ticket, arrival))
}

/// The short device id (wire 10.1: the first 8 bytes of the key's fingerprint, 16 hex digits) of an in-person
/// ticket's host, for the person to compare with the host's screen before a link of it may pair. None for any
/// other input.
pub(crate) fn in_person_host(input: &str) -> Option<String> {
    let (ticket, _) = ticket_input(input.to_owned(), InvitationArrival::InAppScan).ok()?;
    (ticket.kind == InvitationKind::InPerson).then(|| short_id(&ticket.host_identity))
}

/// How a ticket that was not scanned arrived. A link whose in-person host the person confirmed (`confirmed`: the
/// short device id they compared with the host's screen, however spaced or cased) counts as scanned, as the
/// desktop helper's `join` with `confirmed` does (wire 10.1). Anything else is a link, which an in-person ticket
/// cannot pair from.
pub(crate) fn link_arrival(input: &str, confirmed: Option<&str>) -> InvitationArrival {
    match (in_person_host(input), confirmed) {
        (Some(host), Some(typed)) if same_device(typed, &host) => InvitationArrival::InAppScan,
        _ => InvitationArrival::LinkOrPaste,
    }
}

fn same_device(typed: &str, id: &str) -> bool {
    let typed: String = typed
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .map(|c| c.to_ascii_lowercase())
        .collect();
    typed == id
}

fn instances(ticket: &Ticket) -> Vec<String> {
    ticket
        .routes
        .iter()
        .filter_map(|hint| match Route::parse(hint) {
            Ok(Route::Mdns { instance }) => Some(instance),
            _ => None,
        })
        .collect()
}

fn tcp_routes(ticket: &Ticket) -> Vec<LocalRoute> {
    ticket
        .routes
        .iter()
        .filter_map(|hint| match Route::parse(hint) {
            Ok(route @ Route::Tcp { .. }) => LocalRoute::from_route(route),
            _ => None,
        })
        .collect()
}

#[cfg(test)]
mod paired_addresses_tests {
    use super::paired_addresses;

    /// Paired over the owner's tunnel: the tunnel is the person's, the
    /// ticket's tailnet address is not. Paired on the same Wi-Fi: nothing is
    /// added (LAN is automatic).
    #[test]
    fn the_route_a_pairing_completed_over_is_added() {
        let tunnel = "wss://t.example.test:443/phone/mousse-net/1".to_owned();
        let tail = "tcp://100.64.0.2:47100".to_owned();
        let ticket = [
            tunnel.clone(),
            tail.clone(),
            "tcp://192.168.1.5:47100".into(),
        ];
        assert_eq!(
            paired_addresses(Vec::new(), &ticket, &tunnel),
            std::slice::from_ref(&tunnel)
        );
        assert_eq!(paired_addresses(Vec::new(), &ticket, &tail), [tail]);
        assert!(
            paired_addresses(Vec::new(), &ticket, "tcp://192.168.1.5:47100")
                .iter()
                .all(|r| r.contains("192.168"))
        );
        assert_eq!(
            paired_addresses(vec![tunnel.clone()], &ticket, &tunnel),
            [tunnel]
        );
    }
}

#[cfg(test)]
mod link_arrival_tests {
    use super::{in_person_host, link_arrival, InvitationArrival};
    use mousse_net_core::{
        identity::SoftwareKey,
        pairing::{InvitationId, InvitationKind, Ticket, TicketSecret, TICKET_VERSION},
        UnixTime,
    };
    use mousse_net_io::{rng::os_rng, store::short_id};

    fn link(kind: InvitationKind) -> (String, String) {
        let host = SoftwareKey::generate(&mut os_rng()).public_key();
        let ticket = Ticket {
            version: TICKET_VERSION,
            kind,
            host_identity: host,
            invitation: InvitationId([7; 16]),
            secret: TicketSecret::from_bytes([9; 16]),
            expires_at: UnixTime(u64::MAX / 2),
            routes: vec!["tcp://192.168.1.20:47100".into()],
        };
        (
            format!("mousse://pair?n=Studio#{}", ticket.to_fragment()),
            short_id(&host),
        )
    }

    /// A pasted or opened in-person link pairs once the person confirmed its
    /// host's id, however they spaced or cased it, and never with another id
    /// or none (wire 10.1).
    #[test]
    fn a_confirmed_in_person_link_counts_as_scanned() {
        let (raw, id) = link(InvitationKind::InPerson);
        assert_eq!(in_person_host(&raw).as_deref(), Some(id.as_str()));
        assert_eq!(id.len(), 16);
        assert_eq!(link_arrival(&raw, Some(&id)), InvitationArrival::InAppScan);
        let grouped = id
            .to_uppercase()
            .as_bytes()
            .chunks(4)
            .map(|c| std::str::from_utf8(c).unwrap())
            .collect::<Vec<_>>()
            .join(" ");
        assert_eq!(
            link_arrival(&raw, Some(&grouped)),
            InvitationArrival::InAppScan
        );
        assert_eq!(link_arrival(&raw, None), InvitationArrival::LinkOrPaste);
        let (_, other) = link(InvitationKind::InPerson);
        assert_eq!(
            link_arrival(&raw, Some(&other)),
            InvitationArrival::LinkOrPaste
        );
    }

    /// A send link has no host id to confirm: it pairs with its code.
    #[test]
    fn a_send_link_has_no_host_to_confirm() {
        let (raw, id) = link(InvitationKind::SendLink);
        assert_eq!(in_person_host(&raw), None);
        assert_eq!(
            link_arrival(&raw, Some(&id)),
            InvitationArrival::LinkOrPaste
        );
        assert_eq!(in_person_host("not a link"), None);
    }
}
