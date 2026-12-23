//! The phone app without its screens: the library as the app runs it, with
//! its folder and key kept while the app is closed. What it lists is read over
//! the same loopback socket the screens read it from.
#![allow(dead_code)] // Each test file uses its own part.

use std::{
    path::PathBuf,
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};

use futures_util::{SinkExt, StreamExt};
use mousse_net_core::identity::SoftwareKey;
use mousse_net_io::{
    rng::{os_rng, random_bytes},
    store::hex,
};
use mousse_phone_net::{
    pipe::Frame, EngineComputersChanged, IdentityError, LocalNetworkBrowse, LocalNetworkBrowser,
    LocalNetworkOutcome, PairingUpdate, PhoneNetEngine, PhoneNetEvents, PlatformIdentitySigner,
};
use mousse_plus_client::standin::PlusStandIn;
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message};

use crate::desk::{until, Desk, WAIT};

const ORIGIN: &str = "http://localhost";

struct Signer(SoftwareKey);

impl PlatformIdentitySigner for Signer {
    fn public_key_sec1(&self) -> Result<Vec<u8>, IdentityError> {
        Ok(self.0.public_key().as_bytes().to_vec())
    }
    fn sign_der(&self, record: Vec<u8>) -> Result<Vec<u8>, IdentityError> {
        Ok(self.0.sign_raw(&record).to_der())
    }
}

#[derive(Clone, Default)]
struct Events(Arc<Mutex<Vec<PairingUpdate>>>);

impl PhoneNetEvents for Events {
    fn computers_changed(&self, _event: EngineComputersChanged) {}
    fn pairing_update(&self, event: PairingUpdate) {
        self.0.lock().unwrap().push(event);
    }
}

/// The computers the phone sees on its local network.
#[derive(Clone, Default)]
struct Wifi(Arc<Mutex<Vec<String>>>);

impl LocalNetworkBrowser for Wifi {
    fn browse(&self, _wait_ms: u32, results: Arc<LocalNetworkBrowse>) {
        results.found(self.0.lock().unwrap().clone());
        results.finish(LocalNetworkOutcome::Done);
    }
}

pub fn rt() -> &'static tokio::runtime::Runtime {
    static RT: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
    RT.get_or_init(|| tokio::runtime::Runtime::new().unwrap())
}

pub struct Phone {
    pub dir: PathBuf,
    key: SoftwareKey,
    pub identity: String,
    app: Option<Arc<PhoneNetEngine>>,
    wifi: Wifi,
    events: Events,
}

impl Phone {
    /// A new phone with the app open.
    pub fn new() -> Self {
        let mut phone = Self::closed();
        phone.open();
        phone
    }

    /// A phone whose app was not opened yet.
    pub fn closed() -> Self {
        let dir = std::env::temp_dir().join(format!("phone-{}", hex(&random_bytes::<6>())));
        std::fs::create_dir_all(&dir).unwrap();
        let key = SoftwareKey::generate(&mut os_rng());
        Self {
            dir,
            identity: hex(key.public_key().as_bytes()),
            key,
            app: None,
            wifi: Wifi::default(),
            events: Events::default(),
        }
    }

    pub fn open(&mut self) {
        let app = PhoneNetEngine::new(
            Box::new(Signer(self.key.clone())),
            self.dir.to_str().unwrap().into(),
            "phone".into(),
            ORIGIN.into(),
            Box::new(self.events.clone()),
        )
        .unwrap();
        app.set_local_network_browser(Box::new(self.wifi.clone()));
        app.start().unwrap();
        app.on_foreground().unwrap();
        self.app = Some(app);
    }

    pub fn close(&mut self) {
        if let Some(app) = self.app.take() {
            app.stop();
        }
    }

    pub fn reopen(&mut self) {
        self.close();
        self.open();
    }

    pub fn app(&self) -> &PhoneNetEngine {
        self.app.as_ref().expect("the app is open")
    }

    /// `desk` is on the phone's local network.
    pub fn sees(&self, desk: &Desk) {
        let at = format!("127.0.0.1:{}", desk.port);
        self.wifi.0.lock().unwrap().push(at);
    }

    /// Scan the code `desk` shows for `way`; the person there says yes.
    pub fn pair(&self, desk: &mut Desk, way: &str) {
        let (link, invitation) = desk.invite(way);
        self.paired(desk, Some(&invitation), |app| {
            app.start_pairing(link, None, None, true, None).unwrap();
        });
    }

    /// Open the link `desk` made and type the six digits it shows: they are the
    /// computer's yes, it does not ask again.
    pub fn pair_by_link(&self, desk: &mut Desk) {
        let made = desk.invite_with_code("link");
        let text = |key: &str| made[key].as_str().unwrap().to_owned();
        self.paired(desk, None, |app| {
            let code = Some(text("code"));
            app.start_pairing(text("uri"), code, None, false, None)
                .unwrap();
        });
    }

    /// Type the address of `desk` and the code it shows.
    pub fn pair_by_address(&self, desk: &mut Desk) {
        let made = desk.invite_with_code("direct");
        let text = |key: &str| made[key].as_str().unwrap().to_owned();
        let port = Some(desk.port);
        self.paired(desk, Some(&text("invitation")), |app| {
            app.pair_with_ip("127.0.0.1".into(), port, text("code"), None)
                .unwrap();
        });
    }

    /// Start pairing; the person at `desk` says yes to the one that joins with
    /// `invitation`, if it asks, and it is done.
    fn paired(
        &self,
        desk: &mut Desk,
        invitation: Option<&str>,
        start: impl FnOnce(&PhoneNetEngine),
    ) {
        let from = self.events.0.lock().unwrap().len();
        start(self.app());
        if let Some(invitation) = invitation {
            desk.approve(invitation);
        }
        let mut last = None;
        until("the pairing is done", || {
            last = self.events.0.lock().unwrap()[from..].last().cloned();
            last.as_ref()
                .is_some_and(|u| u.phase == "paired" || u.phase == "failed")
        });
        assert_eq!(last.as_ref().unwrap().phase, "paired", "{last:?}");
    }

    /// Sign in to the Mousse ID.
    pub fn sign_in(&self, plus: &PlusStandIn) {
        plus.set_browser_returns(false);
        let app = self.app();
        app.plus_open(plus.url()).unwrap();
        let link = app.plus_link_start(None).unwrap();
        assert!(plus.approve(link.browser_url.as_deref().unwrap()).is_some());
        let code = plus.handoff_code(&link.user_code).unwrap();
        app.plus_link_code(code, None).unwrap();
        until("the phone is on the Mousse ID", || {
            app.account_status().state == "active"
        });
    }

    async fn socket(
        app: &PhoneNetEngine,
    ) -> tokio_tungstenite::WebSocketStream<tokio::net::TcpStream> {
        let at = app.byte_path_endpoint().unwrap();
        let mut request = format!("{}?t={}", at.url, at.token)
            .into_client_request()
            .unwrap();
        request
            .headers_mut()
            .insert("Origin", ORIGIN.parse().unwrap());
        let tcp = tokio::net::TcpStream::connect(("127.0.0.1", at.port)).await;
        tokio_tungstenite::client_async(request, tcp.unwrap())
            .await
            .unwrap()
            .0
    }

    fn ask<T>(&self, frame: Frame, answer: impl Fn(Frame) -> Option<T>) -> T {
        let ask = async {
            let mut socket = Self::socket(self.app()).await;
            let bytes = frame.encode().unwrap();
            socket.send(Message::Binary(bytes.into())).await.unwrap();
            loop {
                let Message::Binary(bytes) = socket.next().await.unwrap().unwrap() else {
                    continue;
                };
                if let Some(answer) = answer(Frame::decode(&bytes).unwrap()) {
                    return answer;
                }
            }
        };
        rt().block_on(async { tokio::time::timeout(Duration::from_secs(10), ask).await })
            .expect("the app's socket answers")
    }

    /// What the screens show: the computers, and what to tell the person.
    pub fn shows(&self) -> Value {
        self.ask(Frame::WatchPeers, |frame| match frame {
            Frame::PeerSnapshot(bytes) => Some(serde_json::from_slice(&bytes).unwrap()),
            _ => None,
        })
    }

    pub fn computers(&self) -> Vec<Value> {
        self.shows()["computers"].as_array().unwrap().clone()
    }

    /// The one computer it lists.
    pub fn only(&self) -> Value {
        let mut all = self.computers();
        assert_eq!(all.len(), 1, "{all:?}");
        all.remove(0)
    }

    /// The sentences the person has not seen yet.
    pub fn told(&self) -> Vec<String> {
        let shows = self.shows();
        let all = shows["notices"].as_array().unwrap().iter();
        all.map(|n| n["text"].as_str().unwrap().to_owned())
            .collect()
    }

    /// Wait until the only computer is connected, and through `path`.
    pub fn connected(&self, path: &str) {
        let mut last = Value::Null;
        let start = std::time::Instant::now();
        while !(last["state"] == "connected" && last["path"] == path) {
            assert!(start.elapsed() < WAIT, "never connected by {path}: {last}");
            std::thread::sleep(Duration::from_millis(50));
            last = self.only();
        }
    }

    /// What the person does with one row of the computer `desk`.
    pub fn row(&self, desk: &Desk, id: &str, edit: &str) {
        self.control(json!({
            "op": "route", "request": 1, "identity": desk.identity, "id": id, "edit": edit
        }))
        .unwrap();
    }

    pub fn control(&self, command: Value) -> Result<(), String> {
        self.ask(Frame::Control(command.to_string()), |frame| match frame {
            Frame::ControlResult { ok: true, .. } => Some(Ok(())),
            Frame::ControlResult { data, .. } => Some(Err(String::from_utf8(data).unwrap())),
            _ => None,
        })
    }

    /// [`Phone::control`] for a command that gets no answer.
    pub fn control_quietly(&self, command: Value) {
        rt().block_on(async {
            let mut socket = Self::socket(self.app()).await;
            let bytes = Frame::Control(command.to_string()).encode().unwrap();
            socket.send(Message::Binary(bytes.into())).await.unwrap();
            // It is read before the socket closes.
            let bytes = Frame::Ping(1).encode().unwrap();
            socket.send(Message::Binary(bytes.into())).await.unwrap();
            while let Some(Ok(message)) = socket.next().await {
                let Message::Binary(bytes) = message else {
                    continue;
                };
                if matches!(Frame::decode(&bytes), Ok(Frame::Pong(1))) {
                    return;
                }
            }
        });
    }

    /// Every file under the app's folder, by its path in it.
    pub fn files(&self) -> Vec<String> {
        fn walk(dir: &std::path::Path, into: &mut Vec<PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap().flatten() {
                match entry.path() {
                    path if path.is_dir() => walk(&path, into),
                    path => into.push(path),
                }
            }
        }
        let mut all = Vec::new();
        walk(&self.dir, &mut all);
        let name = |p: PathBuf| p.strip_prefix(&self.dir).unwrap().display().to_string();
        all.into_iter().map(name).collect()
    }
}

impl Drop for Phone {
    fn drop(&mut self) {
        self.close();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}
