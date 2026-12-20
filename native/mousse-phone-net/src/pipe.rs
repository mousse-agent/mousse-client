//! The data plane: an authenticated loopback WebSocket that carries every
//! mousse-net labeled stream between this crate and the WebView's engine
//! client, as binary frames (`docs/mousse-net-bridge-contract.md`).
//!
//! The server binds `127.0.0.1:0` and only upgrades a request when:
//! - `Host` is exactly `127.0.0.1:<port>` (DNS rebinding cannot reach it),
//! - `Origin` is exactly the app's own WebView origin,
//! - the path is `/bytes` and the `t` query parameter equals the per-launch
//!   32-byte hex token, compared in constant time.
//!
//! Anything else is answered `403` before any WebSocket traffic.
//!
//! Every binary message is `[u8 version = 1][u8 op]` and an op payload
//! (big-endian). See [`Frame`].

use crate::{
    perf,
    session::{ConnEvent, MobileConnectionPath, MobileSessions},
    CallFailureKind, ComputerStatusKind,
};
use futures_util::{SinkExt, StreamExt};
use mousse_net_core::{mux::PriorityClass, ErrorCode};
use mousse_net_io::NetError;
use std::{
    collections::HashMap,
    sync::{Arc, Weak},
    time::Duration,
};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::{broadcast, mpsc},
    task::JoinHandle,
};
use tokio_tungstenite::tungstenite::{
    handshake::server::{ErrorResponse, Request, Response},
    http::StatusCode,
    Message,
};
use tokio_util::sync::CancellationToken;

pub const PIPE_PROTOCOL_VERSION: u8 = 1;

pub mod op {
    pub const OPEN_STREAM: u8 = 0x01;
    pub const STREAM_DATA: u8 = 0x02;
    pub const STREAM_FIN: u8 = 0x03;
    pub const STREAM_RESET: u8 = 0x04;
    pub const STREAM_OPENED: u8 = 0x05;
    pub const CONN_STATE: u8 = 0x06;
    pub const PING: u8 = 0x07;
    pub const PONG: u8 = 0x08;
    pub const PEER_SNAPSHOT: u8 = 0x09;
    pub const CONTROL: u8 = 0x0a;
    pub const CONTROL_RESULT: u8 = 0x0b;
    pub const OPEN_STREAM_AT: u8 = 0x0c;
    pub const WATCH_PEERS: u8 = 0x0d;
}

/// Labels the WebView may open: the desktop's `ENGINE_LABELS`. The engine's own
/// labels (`mousse-keys`, `mousse-manifest`) stay inside this crate.
pub const ENGINE_LABELS: [&str; 9] = [
    "mousse.hello",
    "mousse.rpc",
    "mousse.sub",
    "mousse.blob",
    "mousse.put",
    "mousse.tunnel",
    "mousse.botsub",
    "mousse.botrpc",
    "mousse.botview",
];

/// Streams that wait for an answer: a move to a direct path lets them finish
/// on the old path first. Subscriptions and tunnels are reopened instead.
const BUSY_LABELS: [&str; 4] = ["mousse.rpc", "mousse.botrpc", "mousse.put", "mousse.blob"];

/// Most streams one WebSocket may hold open at once.
const MAX_STREAMS: usize = 1024;
/// Frames queued toward one mux stream before the WebSocket reader waits.
const STREAM_QUEUE: usize = 64;
/// Frames queued toward the WebView before stream readers wait.
const OUT_QUEUE: usize = 256;
const MAX_TEXT: usize = 1024;

/// Connection states on the wire.
pub mod conn_state {
    pub const OFFLINE: u8 = 0;
    pub const CONNECTING: u8 = 1;
    pub const CONNECTED: u8 = 2;
    pub const REMOVED: u8 = 3;
}

/// Path kinds on the wire.
pub mod path_kind {
    pub const NONE: u8 = 0;
    pub const DIRECT: u8 = 1;
    pub const RELAY: u8 = 2;
}

/// One pipe message.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Frame {
    OpenStream {
        stream: u32,
        priority: u8,
        peer: String,
        label: String,
    },
    OpenStreamAt {
        stream: u32,
        priority: u8,
        peer: String,
        label: String,
        generation: String,
    },
    WatchPeers,
    PeerSnapshot(Vec<u8>),
    Control(String),
    ControlResult {
        request: u32,
        ok: bool,
        data: Vec<u8>,
    },
    StreamData {
        stream: u32,
        bytes: Vec<u8>,
    },
    StreamFin {
        stream: u32,
    },
    StreamReset {
        stream: u32,
        reason: String,
    },
    StreamOpened {
        stream: u32,
        ok: bool,
        error: String,
    },
    ConnState {
        state: u8,
        path: u8,
        peer: String,
        connection: String,
    },
    Ping(u64),
    Pong(u64),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FrameError {
    Short,
    Version(u8),
    UnknownOp(u8),
    Utf8,
    TooLong,
    Trailing,
}

struct Cursor<'a>(&'a [u8]);

impl<'a> Cursor<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], FrameError> {
        if self.0.len() < n {
            return Err(FrameError::Short);
        }
        let (head, rest) = self.0.split_at(n);
        self.0 = rest;
        Ok(head)
    }

    fn u8(&mut self) -> Result<u8, FrameError> {
        Ok(self.take(1)?[0])
    }

    fn u16(&mut self) -> Result<u16, FrameError> {
        Ok(u16::from_be_bytes(self.take(2)?.try_into().unwrap()))
    }

    fn u32(&mut self) -> Result<u32, FrameError> {
        Ok(u32::from_be_bytes(self.take(4)?.try_into().unwrap()))
    }

    fn u64(&mut self) -> Result<u64, FrameError> {
        Ok(u64::from_be_bytes(self.take(8)?.try_into().unwrap()))
    }

    fn text(&mut self) -> Result<String, FrameError> {
        let len = self.u16()? as usize;
        let bytes = self.take(len)?;
        String::from_utf8(bytes.to_vec()).map_err(|_| FrameError::Utf8)
    }

    fn end(&self) -> Result<(), FrameError> {
        if self.0.is_empty() {
            Ok(())
        } else {
            Err(FrameError::Trailing)
        }
    }
}

fn put_text(out: &mut Vec<u8>, text: &str) -> Result<(), FrameError> {
    let len = u16::try_from(text.len()).map_err(|_| FrameError::TooLong)?;
    out.extend_from_slice(&len.to_be_bytes());
    out.extend_from_slice(text.as_bytes());
    Ok(())
}

/// Cut `text` to at most `max` bytes on a character boundary.
fn cut(text: &str, max: usize) -> &str {
    let mut end = text.len().min(max);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

impl Frame {
    pub fn encode(&self) -> Result<Vec<u8>, FrameError> {
        let mut out = vec![PIPE_PROTOCOL_VERSION];
        match self {
            Self::OpenStream {
                stream,
                priority,
                peer,
                label,
            } => {
                out.push(op::OPEN_STREAM);
                out.extend_from_slice(&stream.to_be_bytes());
                out.push(*priority);
                put_text(&mut out, peer)?;
                put_text(&mut out, label)?;
            }
            Self::OpenStreamAt {
                stream,
                priority,
                peer,
                label,
                generation,
            } => {
                out.push(op::OPEN_STREAM_AT);
                out.extend_from_slice(&stream.to_be_bytes());
                out.push(*priority);
                put_text(&mut out, peer)?;
                put_text(&mut out, label)?;
                put_text(&mut out, generation)?;
            }
            Self::WatchPeers => out.push(op::WATCH_PEERS),
            Self::PeerSnapshot(bytes) => {
                out.push(op::PEER_SNAPSHOT);
                out.extend_from_slice(bytes);
            }
            Self::Control(command) => {
                out.push(op::CONTROL);
                put_text(&mut out, command)?;
            }
            Self::ControlResult { request, ok, data } => {
                out.push(op::CONTROL_RESULT);
                out.extend_from_slice(&request.to_be_bytes());
                out.push(u8::from(*ok));
                out.extend_from_slice(data);
            }
            Self::StreamData { stream, bytes } => {
                out.reserve(5 + bytes.len());
                out.push(op::STREAM_DATA);
                out.extend_from_slice(&stream.to_be_bytes());
                out.extend_from_slice(bytes);
            }
            Self::StreamFin { stream } => {
                out.push(op::STREAM_FIN);
                out.extend_from_slice(&stream.to_be_bytes());
            }
            Self::StreamReset { stream, reason } => {
                out.push(op::STREAM_RESET);
                out.extend_from_slice(&stream.to_be_bytes());
                put_text(&mut out, reason)?;
            }
            Self::StreamOpened { stream, ok, error } => {
                out.push(op::STREAM_OPENED);
                out.extend_from_slice(&stream.to_be_bytes());
                out.push(u8::from(*ok));
                put_text(&mut out, error)?;
            }
            Self::ConnState {
                state,
                path,
                peer,
                connection,
            } => {
                out.push(op::CONN_STATE);
                out.push(*state);
                out.push(*path);
                put_text(&mut out, peer)?;
                put_text(&mut out, connection)?;
            }
            Self::Ping(seq) => {
                out.push(op::PING);
                out.extend_from_slice(&seq.to_be_bytes());
            }
            Self::Pong(seq) => {
                out.push(op::PONG);
                out.extend_from_slice(&seq.to_be_bytes());
            }
        }
        Ok(out)
    }

    pub fn decode(bytes: &[u8]) -> Result<Self, FrameError> {
        let mut cursor = Cursor(bytes);
        let version = cursor.u8()?;
        if version != PIPE_PROTOCOL_VERSION {
            return Err(FrameError::Version(version));
        }
        let frame = match cursor.u8()? {
            op::OPEN_STREAM => Self::OpenStream {
                stream: cursor.u32()?,
                priority: cursor.u8()?,
                peer: cursor.text()?,
                label: cursor.text()?,
            },
            op::OPEN_STREAM_AT => Self::OpenStreamAt {
                stream: cursor.u32()?,
                priority: cursor.u8()?,
                peer: cursor.text()?,
                label: cursor.text()?,
                generation: cursor.text()?,
            },
            op::WATCH_PEERS => Self::WatchPeers,
            op::PEER_SNAPSHOT => Self::PeerSnapshot(std::mem::take(&mut cursor.0).to_vec()),
            op::CONTROL => Self::Control(cursor.text()?),
            op::CONTROL_RESULT => Self::ControlResult {
                request: cursor.u32()?,
                ok: cursor.u8()? != 0,
                data: std::mem::take(&mut cursor.0).to_vec(),
            },
            op::STREAM_DATA => {
                let stream = cursor.u32()?;
                let bytes = std::mem::take(&mut cursor.0).to_vec();
                Self::StreamData { stream, bytes }
            }
            op::STREAM_FIN => Self::StreamFin {
                stream: cursor.u32()?,
            },
            op::STREAM_RESET => Self::StreamReset {
                stream: cursor.u32()?,
                reason: cursor.text()?,
            },
            op::STREAM_OPENED => Self::StreamOpened {
                stream: cursor.u32()?,
                ok: cursor.u8()? != 0,
                error: cursor.text()?,
            },
            op::CONN_STATE => Self::ConnState {
                state: cursor.u8()?,
                path: cursor.u8()?,
                peer: cursor.text()?,
                connection: cursor.text()?,
            },
            op::PING => Self::Ping(cursor.u64()?),
            op::PONG => Self::Pong(cursor.u64()?),
            other => return Err(FrameError::UnknownOp(other)),
        };
        cursor.end()?;
        Ok(frame)
    }
}

/// Equal-length byte strings compared without an early exit.
pub(crate) fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn query_param<'a>(query: Option<&'a str>, key: &str) -> Option<&'a str> {
    query?.split('&').find_map(|pair| {
        let (name, value) = pair.split_once('=')?;
        (name == key).then_some(value)
    })
}

/// 32 random bytes as lowercase hex.
pub(crate) fn random_token() -> Option<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).ok()?;
    Some(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// What an upgrade must carry.
#[derive(Clone)]
pub(crate) struct Gate {
    pub port: u16,
    pub token: String,
    pub origin: String,
}

impl Gate {
    /// Why a request is refused, if it is.
    pub(crate) fn check(
        &self,
        host: Option<&str>,
        origin: Option<&str>,
        path: &str,
        query: Option<&str>,
    ) -> Result<(), &'static str> {
        let expected_host = format!("127.0.0.1:{}", self.port);
        if host.ok_or("missing host")? != expected_host {
            return Err("bad host");
        }
        if origin.ok_or("missing origin")? != self.origin {
            return Err("bad origin");
        }
        if path != "/bytes" {
            return Err("bad path");
        }
        let token = query_param(query, "t").ok_or("missing token")?;
        if !ct_eq(token.as_bytes(), self.token.as_bytes()) {
            return Err("bad token");
        }
        Ok(())
    }

    fn check_request(&self, request: &Request) -> Result<(), &'static str> {
        let header = |name: &str| {
            let mut values = request.headers().get_all(name).iter();
            let first = values.next()?;
            // A repeated header is not one value.
            if values.next().is_some() {
                return None;
            }
            first.to_str().ok()
        };
        self.check(
            header("host"),
            header("origin"),
            request.uri().path(),
            request.uri().query(),
        )
    }
}

/// The running pipe server.
pub(crate) struct PipeServer {
    pub port: u16,
    pub token: String,
    stop: CancellationToken,
}

impl PipeServer {
    pub(crate) fn url(&self) -> String {
        format!("ws://127.0.0.1:{}/bytes", self.port)
    }
}

impl Drop for PipeServer {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}

/// Bind `127.0.0.1:0` and serve pipe sessions on `runtime` until the server is
/// dropped. Sessions hold `sessions` weakly: an engine that stops ends them.
pub(crate) fn start(
    runtime: &tokio::runtime::Handle,
    sessions: Weak<MobileSessions>,
    origin: String,
    plus: Option<Weak<crate::plus::PhonePlus>>,
) -> std::io::Result<PipeServer> {
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0))?;
    listener.set_nonblocking(true)?;
    let port = listener.local_addr()?.port();
    let token = random_token().ok_or_else(|| std::io::Error::other("no randomness"))?;
    let gate = Arc::new(Gate {
        port,
        token: token.clone(),
        origin,
    });
    let stop = CancellationToken::new();
    let listener = {
        let _entered = runtime.enter();
        TcpListener::from_std(listener)?
    };
    let root = stop.clone();
    runtime.spawn(async move {
        loop {
            let accepted = tokio::select! {
                _ = root.cancelled() => break,
                accepted = listener.accept() => accepted,
            };
            let Ok((socket, from)) = accepted else {
                continue;
            };
            if !from.ip().is_loopback() {
                continue;
            }
            let _ = socket.set_nodelay(true);
            let (gate, sessions, root) = (gate.clone(), sessions.clone(), root.clone());
            let plus = plus.clone();
            tokio::spawn(async move {
                tokio::select! {
                    _ = root.cancelled() => {}
                    _ = serve(socket, gate, sessions, plus) => {}
                }
            });
        }
    });
    Ok(PipeServer { port, token, stop })
}

/// The handshake callback's error type is tungstenite's HTTP response.
#[allow(clippy::result_large_err)]
async fn serve(
    socket: TcpStream,
    gate: Arc<Gate>,
    sessions: Weak<MobileSessions>,
    plus: Option<Weak<crate::plus::PhonePlus>>,
) {
    let check = |request: &Request, response: Response| -> Result<Response, ErrorResponse> {
        match gate.check_request(request) {
            Ok(()) => Ok(response),
            Err(why) => {
                let mut refusal = ErrorResponse::new(Some(why.to_string()));
                *refusal.status_mut() = StatusCode::FORBIDDEN;
                Err(refusal)
            }
        }
    };
    let accepted = tokio::time::timeout(
        Duration::from_secs(10),
        tokio_tungstenite::accept_hdr_async(socket, check),
    )
    .await;
    let Ok(Ok(ws)) = accepted else {
        return;
    };
    let Some(engine) = sessions.upgrade() else {
        return;
    };
    // Subscribe before the snapshot, so no change falls between them.
    let events = engine.events();
    let snapshot = engine.snapshot();
    let states = engine.status_receiver();
    drop(engine);
    let (sink, mut incoming) = ws.split();
    let (out, outgoing) = mpsc::channel::<Vec<u8>>(OUT_QUEUE);
    let writer = tokio::spawn(write_out(sink, outgoing));
    let pusher = tokio::spawn(push_states(out.clone(), events, snapshot, sessions.clone()));
    let mut supervisor = None;
    let mut streams: HashMap<u32, StreamSlot> = HashMap::new();
    while let Some(message) = incoming.next().await {
        let bytes = match message {
            Ok(Message::Binary(bytes)) => bytes,
            Ok(Message::Close(_)) | Err(_) => break,
            // Text frames are not part of the protocol.
            Ok(Message::Text(_)) => break,
            Ok(_) => continue,
        };
        streams.retain(|_, slot| !slot.task.is_finished());
        let Ok(frame) = Frame::decode(&bytes) else {
            break;
        };
        if matches!(frame, Frame::WatchPeers) {
            if supervisor.is_none() {
                pusher.abort();
                supervisor = Some(tokio::spawn(push_supervisor(out.clone(), states.clone())));
            }
            continue;
        }
        if !handle(frame, &mut streams, &out, &sessions, plus.as_ref()).await {
            break;
        }
    }
    for (_, slot) in streams.drain() {
        slot.cancel.cancel();
    }
    pusher.abort();
    if let Some(supervisor) = supervisor {
        supervisor.abort();
    }
    drop(out);
    let _ = writer.await;
}

async fn write_out(
    mut sink: futures_util::stream::SplitSink<
        tokio_tungstenite::WebSocketStream<TcpStream>,
        Message,
    >,
    mut outgoing: mpsc::Receiver<Vec<u8>>,
) {
    while let Some(bytes) = outgoing.recv().await {
        perf::count_in(bytes.len());
        if sink.feed(Message::binary(bytes)).await.is_err() {
            return;
        }
        // Batch what is already queued into one flush.
        while let Ok(bytes) = outgoing.try_recv() {
            perf::count_in(bytes.len());
            if sink.feed(Message::binary(bytes)).await.is_err() {
                return;
            }
        }
        if sink.flush().await.is_err() {
            return;
        }
    }
    let _ = sink.close().await;
}

async fn send(out: &mpsc::Sender<Vec<u8>>, frame: Frame) -> bool {
    match frame.encode() {
        Ok(bytes) => out.send(bytes).await.is_ok(),
        Err(_) => true,
    }
}

fn wire_state(event: &ConnEvent) -> Frame {
    let state = match event.kind {
        None => conn_state::REMOVED,
        Some(ComputerStatusKind::Online) => conn_state::CONNECTED,
        Some(ComputerStatusKind::Connecting) => conn_state::CONNECTING,
        Some(_) => conn_state::OFFLINE,
    };
    let path = match (state, event.path) {
        (conn_state::CONNECTED, Some(MobileConnectionPath::Direct)) => path_kind::DIRECT,
        (conn_state::CONNECTED, Some(MobileConnectionPath::Relay)) => path_kind::RELAY,
        _ => path_kind::NONE,
    };
    Frame::ConnState {
        state,
        path,
        peer: event.identity.clone(),
        connection: event
            .connection
            .filter(|_| state == conn_state::CONNECTED)
            .map(|id| id.to_string())
            .unwrap_or_default(),
    }
}

/// Push `CONN_STATE` for every change of a computer's state, path or connection.
async fn push_states(
    out: mpsc::Sender<Vec<u8>>,
    mut events: broadcast::Receiver<ConnEvent>,
    snapshot: Vec<ConnEvent>,
    sessions: Weak<MobileSessions>,
) {
    let mut sent: HashMap<String, Frame> = HashMap::new();
    let mut pending = snapshot;
    loop {
        for event in pending.drain(..) {
            let frame = wire_state(&event);
            if sent.get(&event.identity) == Some(&frame) {
                continue;
            }
            if event.kind.is_none() {
                sent.remove(&event.identity);
            } else {
                sent.insert(event.identity.clone(), frame.clone());
            }
            if !send(&out, frame).await {
                return;
            }
        }
        match events.recv().await {
            Ok(event) => pending.push(event),
            Err(broadcast::error::RecvError::Lagged(_)) => {
                // Some changes were missed: send the whole state again.
                let Some(engine) = sessions.upgrade() else {
                    return;
                };
                pending = engine.snapshot();
            }
            Err(broadcast::error::RecvError::Closed) => return,
        }
    }
}

async fn push_supervisor(
    out: mpsc::Sender<Vec<u8>>,
    mut states: tokio::sync::watch::Receiver<crate::session::PeerSnapshot>,
) {
    loop {
        let bytes = serde_json::to_vec(&*states.borrow_and_update());
        let Ok(bytes) = bytes else {
            return;
        };
        if !send(&out, Frame::PeerSnapshot(bytes)).await {
            return;
        }
        if states.changed().await.is_err() {
            return;
        }
    }
}

#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Control {
    Route {
        request: u32,
        identity: String,
        id: String,
        edit: crate::session_routes::RouteEdit,
    },
    RouteAdd {
        request: u32,
        identity: String,
        kind: crate::session_routes::AddRouteKind,
        address: String,
    },
    Ready {
        identity: String,
        generation: String,
    },
    Reject {
        identity: String,
        generation: String,
        #[serde(default)]
        reason: String,
    },
    Retry {
        identity: String,
    },
    Descriptors {
        request: u32,
    },
}

/// Toward one mux stream, from the WebView.
enum Inbound {
    Data(Vec<u8>),
    Fin,
}

/// What `OPEN_STREAM` asked for.
struct Opening {
    stream: u32,
    class: PriorityClass,
    peer: String,
    label: String,
    generation: Option<String>,
}

struct StreamSlot {
    inbound: mpsc::Sender<Inbound>,
    /// Resets the stream at once, however full its queue.
    cancel: CancellationToken,
    task: JoinHandle<()>,
}

/// Act on one frame from the WebView. `false` ends the WebSocket.
async fn handle(
    frame: Frame,
    streams: &mut HashMap<u32, StreamSlot>,
    out: &mpsc::Sender<Vec<u8>>,
    sessions: &Weak<MobileSessions>,
    plus: Option<&Weak<crate::plus::PhonePlus>>,
) -> bool {
    let (frame, generation) = match frame {
        Frame::OpenStreamAt {
            stream,
            priority,
            peer,
            label,
            generation,
        } => (
            Frame::OpenStream {
                stream,
                priority,
                peer,
                label,
            },
            Some(generation),
        ),
        other => (other, None),
    };
    match frame {
        Frame::OpenStream {
            stream,
            priority,
            peer,
            label,
        } => {
            let refusal = if streams.contains_key(&stream) {
                Some("stream id in use")
            } else if streams.len() >= MAX_STREAMS {
                Some("too many streams")
            } else if !ENGINE_LABELS.contains(&label.as_str()) {
                Some("label not allowed")
            } else if priority > 1 {
                Some("bad priority")
            } else {
                None
            };
            if let Some(why) = refusal {
                return send(
                    out,
                    Frame::StreamOpened {
                        stream,
                        ok: false,
                        error: why.into(),
                    },
                )
                .await;
            }
            let class = if priority == 0 {
                PriorityClass::Interactive
            } else {
                PriorityClass::Bulk
            };
            let (inbound, queue) = mpsc::channel(STREAM_QUEUE);
            let cancel = CancellationToken::new();
            let task = tokio::spawn(run_stream(
                Opening {
                    stream,
                    class,
                    peer,
                    label,
                    generation,
                },
                queue,
                cancel.clone(),
                out.clone(),
                sessions.clone(),
            ));
            streams.insert(
                stream,
                StreamSlot {
                    inbound,
                    cancel,
                    task,
                },
            );
            perf::count_call();
            true
        }
        Frame::StreamData { stream, bytes } => {
            perf::count_out(bytes.len());
            if let Some(slot) = streams.get(&stream) {
                // Waits while the stream's queue is full: backpressure toward the WebView.
                if slot.inbound.send(Inbound::Data(bytes)).await.is_err() {
                    streams.remove(&stream);
                }
            }
            true
        }
        Frame::StreamFin { stream } => {
            if let Some(slot) = streams.get(&stream) {
                let _ = slot.inbound.send(Inbound::Fin).await;
            }
            true
        }
        Frame::StreamReset { stream, .. } => {
            if let Some(slot) = streams.remove(&stream) {
                slot.cancel.cancel();
            }
            true
        }
        Frame::Ping(seq) => send(out, Frame::Pong(seq)).await,
        Frame::Pong(_) => true,
        Frame::Control(command) => {
            let Some(engine) = sessions.upgrade() else {
                return false;
            };
            match serde_json::from_str(&command) {
                Ok(Control::Ready {
                    identity,
                    generation,
                }) => {
                    engine.app_ready(&identity, &generation);
                    true
                }
                Ok(Control::Reject {
                    identity,
                    generation,
                    reason,
                }) => {
                    engine.reject_candidate(&identity, &generation, &reason);
                    true
                }
                Ok(Control::Descriptors { request }) => {
                    let devices = plus
                        .and_then(Weak::upgrade)
                        .and_then(|plus| plus.account())
                        .map(|account| account.devices())
                        .unwrap_or_default();
                    let data = serde_json::to_vec(&devices).unwrap_or_default();
                    send(
                        out,
                        Frame::ControlResult {
                            request,
                            ok: true,
                            data,
                        },
                    )
                    .await
                }
                Ok(Control::Retry { identity }) => {
                    engine.retry_peer(&identity);
                    true
                }
                Ok(Control::Route {
                    request,
                    identity,
                    id,
                    edit,
                }) => {
                    let ok = tokio::task::spawn_blocking(move || {
                        engine.edit_route(&identity, id, edit).is_ok()
                    })
                    .await
                    .unwrap_or(false);
                    send(
                        out,
                        Frame::ControlResult {
                            request,
                            ok,
                            data: Vec::new(),
                        },
                    )
                    .await
                }
                Ok(Control::RouteAdd {
                    request,
                    identity,
                    kind,
                    address,
                }) => {
                    let result = tokio::task::spawn_blocking(move || {
                        engine.add_route(&identity, kind, &address)
                    })
                    .await
                    .unwrap_or_else(|_| Err("Could not add this route.".into()));
                    let (ok, data) = match result {
                        Ok(()) => (true, Vec::new()),
                        Err(error) => (false, error.into_bytes()),
                    };
                    send(out, Frame::ControlResult { request, ok, data }).await
                }
                Err(_) => false,
            }
        }
        Frame::StreamOpened { .. }
        | Frame::ConnState { .. }
        | Frame::PeerSnapshot(_)
        | Frame::ControlResult { .. }
        | Frame::OpenStreamAt { .. }
        | Frame::WatchPeers => false,
    }
}

pub(crate) fn failure_text(kind: CallFailureKind) -> &'static str {
    match kind {
        CallFailureKind::Connecting => "connecting",
        CallFailureKind::Offline => "offline",
        CallFailureKind::Busy => "busy",
        CallFailureKind::DidNotAnswer => "did not answer",
        CallFailureKind::AwaitingApproval => "awaiting approval",
        CallFailureKind::AccessDenied => "access denied",
        CallFailureKind::UpdateNeeded => "update needed",
        CallFailureKind::MayHaveHappened => "may have happened",
    }
}

fn reset_text(error: &NetError) -> String {
    match error {
        NetError::StreamReset(code) => format!("{code:?}"),
        other => cut(&other.to_string(), MAX_TEXT).to_owned(),
    }
}

/// One WebView stream: open it on the computer's live connection, then carry
/// bytes both ways until both directions end or either side resets.
async fn run_stream(
    opening: Opening,
    mut queue: mpsc::Receiver<Inbound>,
    cancel: CancellationToken,
    out: mpsc::Sender<Vec<u8>>,
    sessions: Weak<MobileSessions>,
) {
    let Opening {
        stream,
        class,
        peer,
        label,
        generation,
    } = opening;
    let opened = async {
        let engine = sessions.upgrade().ok_or("stopped".to_owned())?;
        engine
            .open_stream(
                &peer,
                generation.as_deref(),
                class,
                &label,
                BUSY_LABELS.contains(&label.as_str()),
            )
            .await
            .map_err(|error| match error {
                NetError::Refused(reason) => reason,
                error => reset_text(&error),
            })
    };
    let opened = tokio::select! {
        _ = cancel.cancelled() => return,
        opened = opened => opened,
    };
    let (mux, _busy) = match opened {
        Ok(opened) => opened,
        Err(error) => {
            let _ = send(
                &out,
                Frame::StreamOpened {
                    stream,
                    ok: false,
                    error,
                },
            )
            .await;
            return;
        }
    };
    let (mut reader, writer) = mux.split();
    let ok = Frame::StreamOpened {
        stream,
        ok: true,
        error: String::new(),
    };
    if !send(&out, ok).await {
        writer.reset(ErrorCode::Cancelled);
        return;
    }
    let (mut down_open, mut up_open) = (true, true);
    while down_open || up_open {
        tokio::select! {
            biased;
            _ = cancel.cancelled() => {
                // Reset by the WebView, or its WebSocket ended.
                writer.reset(ErrorCode::Cancelled);
                return;
            }
            // Cancel-safe: a chunk is only taken off the queue when returned.
            read = reader.read(), if down_open => match read {
                Ok(Some(bytes)) => {
                    if !send(&out, Frame::StreamData { stream, bytes }).await {
                        writer.reset(ErrorCode::Cancelled);
                        return;
                    }
                }
                Ok(None) => {
                    down_open = false;
                    if !send(&out, Frame::StreamFin { stream }).await {
                        writer.reset(ErrorCode::Cancelled);
                        return;
                    }
                }
                Err(error) => {
                    // Reset by the computer, or the connection closed.
                    let reason = reset_text(&error);
                    let _ = send(&out, Frame::StreamReset { stream, reason }).await;
                    writer.reset(ErrorCode::Cancelled);
                    return;
                }
            },
            inbound = queue.recv(), if up_open => match inbound {
                Some(Inbound::Data(bytes)) => {
                    if let Err(error) = writer.write(&bytes).await {
                        let reason = reset_text(&error);
                        let _ = send(&out, Frame::StreamReset { stream, reason }).await;
                        writer.reset(ErrorCode::Cancelled);
                        return;
                    }
                }
                Some(Inbound::Fin) => {
                    up_open = false;
                    writer.finish();
                }
                None => {
                    writer.reset(ErrorCode::Cancelled);
                    return;
                }
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn roundtrip(frame: Frame) {
        let bytes = frame.encode().unwrap();
        assert_eq!(bytes[0], PIPE_PROTOCOL_VERSION);
        assert_eq!(Frame::decode(&bytes).unwrap(), frame);
    }

    #[test]
    fn every_frame_roundtrips() {
        roundtrip(Frame::OpenStream {
            stream: 7,
            priority: 1,
            peer: "04ab".into(),
            label: "mousse.rpc".into(),
        });
        roundtrip(Frame::StreamData {
            stream: u32::MAX,
            bytes: vec![0, 1, 2, 255],
        });
        roundtrip(Frame::StreamData {
            stream: 1,
            bytes: Vec::new(),
        });
        roundtrip(Frame::StreamFin { stream: 3 });
        roundtrip(Frame::StreamReset {
            stream: 3,
            reason: "Cancelled".into(),
        });
        roundtrip(Frame::StreamOpened {
            stream: 9,
            ok: false,
            error: "offline".into(),
        });
        roundtrip(Frame::ConnState {
            state: conn_state::CONNECTED,
            path: path_kind::RELAY,
            peer: "04cd".into(),
            connection: "12".into(),
        });
        roundtrip(Frame::Ping(u64::MAX));
        roundtrip(Frame::Pong(42));
    }

    #[test]
    fn layout_is_big_endian_as_the_contract_says() {
        let open = Frame::OpenStream {
            stream: 0x0102_0304,
            priority: 0,
            peer: "ab".into(),
            label: "mousse.sub".into(),
        }
        .encode()
        .unwrap();
        assert_eq!(
            &open[..10],
            &[1, op::OPEN_STREAM, 1, 2, 3, 4, 0, 0, 2, b'a']
        );
        let state = Frame::ConnState {
            state: 2,
            path: 1,
            peer: "p".into(),
            connection: "9".into(),
        }
        .encode()
        .unwrap();
        assert_eq!(state, vec![1, op::CONN_STATE, 2, 1, 0, 1, b'p', 0, 1, b'9']);
        assert_eq!(
            Frame::Ping(1).encode().unwrap(),
            vec![1, op::PING, 0, 0, 0, 0, 0, 0, 0, 1]
        );
        assert_eq!(
            Frame::StreamData {
                stream: 5,
                bytes: b"hi".to_vec()
            }
            .encode()
            .unwrap(),
            vec![1, op::STREAM_DATA, 0, 0, 0, 5, b'h', b'i']
        );
    }

    #[test]
    fn malformed_frames_are_refused() {
        assert_eq!(Frame::decode(&[]), Err(FrameError::Short));
        assert_eq!(Frame::decode(&[2, op::PING]), Err(FrameError::Version(2)));
        assert_eq!(Frame::decode(&[1, 0x7f]), Err(FrameError::UnknownOp(0x7f)));
        assert_eq!(
            Frame::decode(&[1, op::STREAM_FIN, 0, 0]),
            Err(FrameError::Short)
        );
        assert_eq!(
            Frame::decode(&[1, op::STREAM_FIN, 0, 0, 0, 1, 9]),
            Err(FrameError::Trailing)
        );
        assert_eq!(
            Frame::decode(&[1, op::STREAM_RESET, 0, 0, 0, 1, 0, 2, 0xff, 0xfe]),
            Err(FrameError::Utf8)
        );
        assert_eq!(
            Frame::decode(&[1, op::STREAM_RESET, 0, 0, 0, 1, 0, 9, b'x']),
            Err(FrameError::Short)
        );
        let long = "x".repeat(70_000);
        assert_eq!(
            Frame::StreamReset {
                stream: 1,
                reason: long
            }
            .encode(),
            Err(FrameError::TooLong)
        );
    }

    #[test]
    fn tokens_compare_in_constant_time_and_exactly() {
        let token = random_token().unwrap();
        assert_eq!(token.len(), 64);
        assert!(token.bytes().all(|b| b.is_ascii_hexdigit()));
        assert_ne!(token, random_token().unwrap());
        assert!(ct_eq(token.as_bytes(), token.as_bytes()));
        let mut other = token.clone().into_bytes();
        other[63] ^= 1;
        assert!(!ct_eq(token.as_bytes(), &other));
        assert!(!ct_eq(token.as_bytes(), &token.as_bytes()[..63]));
        assert!(!ct_eq(b"", token.as_bytes()));
    }

    fn gate() -> Gate {
        Gate {
            port: 41234,
            token: "ab".repeat(32),
            origin: "https://localhost".into(),
        }
    }

    #[test]
    fn host_origin_path_and_token_must_all_match() {
        let gate = gate();
        let host = Some("127.0.0.1:41234");
        let origin = Some("https://localhost");
        let query = format!("t={}", gate.token);
        let q = Some(query.as_str());
        assert_eq!(gate.check(host, origin, "/bytes", q), Ok(()));
        type Case<'a> = (
            Option<&'a str>,
            Option<&'a str>,
            &'a str,
            Option<&'a str>,
            &'a str,
        );
        let cases: [Case; 10] = [
            (None, origin, "/bytes", q, "missing host"),
            (Some("localhost:41234"), origin, "/bytes", q, "bad host"),
            (Some("127.0.0.1:41235"), origin, "/bytes", q, "bad host"),
            (Some("evil.example:41234"), origin, "/bytes", q, "bad host"),
            (host, None, "/bytes", q, "missing origin"),
            (host, Some("null"), "/bytes", q, "bad origin"),
            (
                host,
                Some("capacitor://localhost"),
                "/bytes",
                q,
                "bad origin",
            ),
            (host, origin, "/other", q, "bad path"),
            (host, origin, "/bytes", None, "missing token"),
            (host, origin, "/bytes", Some("t=00"), "bad token"),
        ];
        for (host, origin, path, query, why) in cases {
            assert_eq!(gate.check(host, origin, path, query), Err(why));
        }
        let mut wrong = gate.token.clone().into_bytes();
        wrong[0] = b'c';
        let wrong = format!("x=1&t={}", String::from_utf8(wrong).unwrap());
        assert_eq!(
            gate.check(host, origin, "/bytes", Some(&wrong)),
            Err("bad token")
        );
    }

    /// Send a hand-written upgrade and return the answer's status code.
    async fn probe(port: u16, host: Option<&str>, origin: Option<&str>, query: &str) -> u16 {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut socket = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let mut request = format!("GET /bytes{query} HTTP/1.1\r\n");
        if let Some(host) = host {
            request.push_str(&format!("Host: {host}\r\n"));
        }
        if let Some(origin) = origin {
            request.push_str(&format!("Origin: {origin}\r\n"));
        }
        request.push_str(
            "Upgrade: websocket\r\nConnection: Upgrade\r\n\
             Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
        );
        socket.write_all(request.as_bytes()).await.unwrap();
        let mut answer = Vec::new();
        let mut chunk = [0u8; 1024];
        while !answer.windows(4).any(|w| w == b"\r\n\r\n") {
            let n = socket.read(&mut chunk).await.unwrap();
            if n == 0 {
                break;
            }
            answer.extend_from_slice(&chunk[..n]);
        }
        String::from_utf8_lossy(&answer)
            .split_whitespace()
            .nth(1)
            .and_then(|code| code.parse().ok())
            .unwrap_or(0)
    }

    #[tokio::test]
    async fn the_server_answers_403_before_any_websocket_traffic() {
        let server = start(
            &tokio::runtime::Handle::current(),
            Weak::new(),
            "https://localhost".into(),
            None,
        )
        .unwrap();
        let port = server.port;
        let host = format!("127.0.0.1:{port}");
        let good = format!("?t={}", server.token);
        let bad = format!("?t={}", "0".repeat(64));
        let origin = Some("https://localhost");
        assert_eq!(probe(port, Some(&host), origin, &bad).await, 403);
        assert_eq!(probe(port, Some(&host), origin, "").await, 403);
        assert_eq!(
            probe(port, Some(&format!("localhost:{port}")), origin, &good).await,
            403
        );
        assert_eq!(probe(port, None, origin, &good).await, 403);
        assert_eq!(
            probe(port, Some(&host), Some("https://evil.example"), &good).await,
            403
        );
        assert_eq!(probe(port, Some(&host), None, &good).await, 403);
        // The right request is upgraded (and closed at once: no engine runs).
        assert_eq!(probe(port, Some(&host), origin, &good).await, 101);
        assert!(server.url().ends_with("/bytes"));
    }

    #[test]
    fn control_reject_decodes_with_or_without_reason() {
        let with_reason: Control = serde_json::from_str(
            r#"{"op":"reject","identity":"ab","generation":"2","reason":"peer_key_mismatch (proof_required)"}"#,
        )
        .unwrap();
        assert!(matches!(
            with_reason,
            Control::Reject { identity, generation, reason }
                if identity == "ab"
                    && generation == "2"
                    && reason == "peer_key_mismatch (proof_required)"
        ));
        let without_reason: Control =
            serde_json::from_str(r#"{"op":"reject","identity":"ab","generation":"3"}"#).unwrap();
        assert!(matches!(
            without_reason,
            Control::Reject { identity, generation, reason }
                if identity == "ab" && generation == "3" && reason.is_empty()
        ));
    }
}
