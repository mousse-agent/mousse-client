//! A real computer for the phone's tests: the desktop's own helper
//! (`mousse-helper serve --app`), built from the mousse-net the phone is built
//! with, with a profile and a port it keeps when it starts again. The test
//! drives it as the desktop app does, with JSON frames over stdin and stdout.
#![allow(dead_code)] // Each test file uses its own part.

use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicU16, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::{Duration, Instant},
};

use mousse_net_io::{rng::random_bytes, store::hex};
use mousse_plus_client::standin::PlusStandIn;
use serde_json::{json, Value};

pub const WAIT: Duration = Duration::from_secs(45);

pub fn until(what: &str, mut ok: impl FnMut() -> bool) {
    let start = Instant::now();
    while !ok() {
        assert!(start.elapsed() < WAIT, "never: {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// The helper, built once from the pinned mousse-net into this crate's own
/// target folder. A debug build: only that one listens on loopback alone.
fn helper() -> &'static Path {
    static BIN: OnceLock<PathBuf> = OnceLock::new();
    BIN.get_or_init(|| {
        let cargo = || Command::new(std::env::var_os("CARGO").unwrap_or("cargo".into()));
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
        let out = cargo()
            .args(["metadata", "--format-version", "1", "--locked"])
            .arg("--manifest-path")
            .arg(manifest)
            .output()
            .unwrap();
        let metadata: Value = serde_json::from_slice(&out.stdout).expect("cargo metadata");
        let packages = metadata["packages"].as_array().unwrap();
        let core = packages.iter().find(|p| {
            p["name"] == "mousse-relay" && p["source"].as_str().is_some_and(|s| s.contains('#'))
        });
        let core = Path::new(core.unwrap()["manifest_path"].as_str().unwrap());
        let crates = core.parent().unwrap().parent().unwrap();
        let target = Path::new(env!("CARGO_TARGET_TMPDIR")).join("helper-build");
        let built = cargo()
            .args(["build", "--locked", "--manifest-path"])
            .arg(crates.join("mousse-helper").join("Cargo.toml"))
            .arg("--target-dir")
            .arg(&target)
            .status()
            .unwrap();
        assert!(built.success(), "the helper did not build");
        target
            .join("debug")
            .join(format!("mousse-helper{}", std::env::consts::EXE_SUFFIX))
    })
}

/// Below the range systems hand out by themselves, so nothing takes it while
/// the helper is down.
fn free_port() -> u16 {
    static NEXT: AtomicU16 = AtomicU16::new(0);
    loop {
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let port = 20_000 + (std::process::id() as u16).wrapping_mul(61).wrapping_add(n) % 12_000;
        if std::net::TcpListener::bind(("127.0.0.1", port)).is_ok() {
            return port;
        }
    }
}

struct Running {
    child: Child,
    stdin: ChildStdin,
    messages: Arc<Mutex<Vec<Value>>>,
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub struct Desk {
    dir: PathBuf,
    pub port: u16,
    pub name: String,
    pub identity: String,
    env: Vec<(String, String)>,
    next: u64,
    running: Option<Running>,
}

impl Desk {
    /// A computer that is on, with no direct QUIC.
    pub fn new(name: &str) -> Self {
        Self::with(name, &[("QUIC", "0")])
    }

    /// One whose Mousse servers are `plus`.
    pub fn on_plus(name: &str, plus: &PlusStandIn) -> Self {
        Self::with(
            name,
            &[
                ("QUIC", "0"),
                ("PLUS_URL", &plus.url()),
                ("PLUS_RETRY_FIRST_MS", "100"),
                ("PLUS_ACCOUNT_POLL_SECS", "1"),
            ],
        )
    }

    /// One with these `MOUSSE_NET_<name>` settings.
    pub fn with(name: &str, env: &[(&str, &str)]) -> Self {
        // Short: the helper's control socket is in it.
        let dir = std::env::temp_dir().join(format!("desk-{}", hex(&random_bytes::<5>())));
        let mut desk = Self {
            dir,
            port: free_port(),
            name: name.into(),
            identity: String::new(),
            env: env
                .iter()
                .map(|(k, v)| (format!("MOUSSE_NET_{k}"), (*v).to_owned()))
                .chain([
                    ("MOUSSE_NET_END_RETRY_FIRST_MS".into(), "100".into()),
                    ("MOUSSE_NET_END_RETRY_MAX_MS".into(), "300".into()),
                ])
                .collect(),
            next: 1,
            running: None,
        };
        let init = desk.command(&["init"]).output().unwrap();
        assert!(init.status.success(), "{init:?}");
        desk.start();
        desk
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(helper());
        command
            .env("MOUSSE_HELPER_TEST_LOOPBACK", "1")
            // It asks again soon after Mousse's servers were away.
            .env("MOUSSE_NET_PLUS_RETRY_FIRST_MS", "500")
            .env("MOUSSE_NET_PLUS_RETRY_MAX_MS", "2000")
            .env_remove("MOUSSE_NET_QUIC")
            .envs(self.env.iter().map(|(k, v)| (k, v)))
            .arg("--state")
            .arg(&self.dir)
            .arg("--insecure-file-key")
            .args(args);
        command
    }

    /// Switched on.
    pub fn start(&mut self) {
        let port = self.port.to_string();
        let mut child = self
            .command(&["serve", "--app", "--no-mdns", "--port", &port, "--name"])
            .arg(&self.name)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut out = child.stdout.take().unwrap();
        let messages: Arc<Mutex<Vec<Value>>> = Arc::default();
        let into = messages.clone();
        std::thread::spawn(move || loop {
            let mut head = [0; 5];
            if out.read_exact(&mut head).is_err() {
                return;
            }
            let len = u32::from_be_bytes(head[..4].try_into().unwrap()) as usize;
            let mut body = vec![0; len - 1];
            if out.read_exact(&mut body).is_err() {
                return;
            }
            if head[4] == 1 {
                into.lock()
                    .unwrap()
                    .push(serde_json::from_slice(&body).unwrap());
            }
        });
        self.running = Some(Running {
            stdin: child.stdin.take().unwrap(),
            child,
            messages,
        });
        let hello = json!({"proto": [1, 4], "name": self.name, "features": ["grant-roles"]});
        let reply = self.call("hello", hello);
        self.identity = reply["identity"].as_str().unwrap().to_owned();
    }

    /// Switched off, as by a power cut.
    pub fn off(&mut self) {
        self.running = None;
    }

    pub fn call(&mut self, op: &str, mut fields: Value) -> Value {
        let id = self.next;
        self.next += 1;
        fields["id"] = json!(id);
        fields["op"] = json!(op);
        let body = serde_json::to_vec(&fields).unwrap();
        let mut frame = (body.len() as u32 + 1).to_be_bytes().to_vec();
        frame.push(1);
        frame.extend(body);
        let stdin = &mut self.running.as_mut().expect("switched on").stdin;
        stdin.write_all(&frame).unwrap();
        stdin.flush().unwrap();
        let reply = self.wait(op, |m| m["re"] == id);
        assert!(reply.get("error").is_none(), "{op}: {reply}");
        reply
    }

    fn wait(&self, what: &str, pred: impl Fn(&Value) -> bool) -> Value {
        let messages = &self.running.as_ref().expect("switched on").messages;
        let mut found = None;
        until(&format!("{what} at {}", self.name), || {
            found = messages.lock().unwrap().iter().find(|m| pred(m)).cloned();
            found.is_some()
        });
        found.unwrap()
    }

    pub fn event(&self, ev: &str, pred: impl Fn(&Value) -> bool) -> Value {
        self.wait(ev, |m| m["ev"] == ev && pred(m))
    }

    /// Register on the relay with the enrollment `link`.
    pub fn enroll(&mut self, link: String) {
        let reply = self.call("relay.enroll", json!({"link": link}));
        assert_eq!(reply["relay"]["state"], "registered", "{reply}");
    }

    /// Sign in to the Mousse ID.
    pub fn sign_in(&mut self, plus: &PlusStandIn) {
        plus.set_browser_returns(true);
        let link = self.call("plus.link.start", json!({}));
        let by = link["browser_url"].as_str();
        plus.approve(by.or(link["user_code"].as_str()).unwrap())
            .unwrap();
        self.event("plus.link", |m| m["state"] == "approved");
        until("the computer is on the Mousse ID", || {
            self.call("account.status", json!({}))["state"] == "active"
        });
        // As the desktop app does: the name the other devices list it by.
        let name = json!({"label": self.name});
        self.call("account.label", name);
    }

    /// A pairing code for `way`, and its invitation's name.
    pub fn invite(&mut self, way: &str) -> (String, String) {
        let invite = self.call("invite.create", json!({"way": way}));
        let of = |key: &str| invite[key].as_str().unwrap().to_owned();
        (of("uri"), of("invitation"))
    }

    /// An invitation of `kind` over the local network, with the code the
    /// computer shows for it.
    pub fn invite_with_code(&mut self, kind: &str) -> Value {
        self.call("invite.create", json!({"kind": kind, "way": "lan"}))
    }

    /// The rows the computer shows for the phone.
    pub fn rows(&mut self, phone: &str) -> Vec<Value> {
        let list = self.call("peers.list", json!({}));
        let mut rows = list["peers"].as_array().unwrap().clone();
        rows.retain(|row| row["identity"] == phone);
        rows
    }

    /// The person says yes to the phone that joins with `invitation`.
    pub fn approve(&mut self, invitation: &str) {
        let asked = self.event("approval", |m| m["invitation"] == invitation);
        self.call(
            "approval.answer",
            json!({"request": asked["request"], "yes": true}),
        );
    }

    /// The person lets the phone of the Mousse ID in.
    pub fn allow(&mut self, phone: &str) {
        let mut request = Value::Null;
        until("the computer asks about the phone", || {
            let pending = self.call("account.pending", json!({}));
            let cards = pending["pending"].as_array().unwrap();
            if let Some(card) = cards.iter().find(|card| card["identity"] == phone) {
                request = card["request"].clone();
            }
            !request.is_null()
        });
        self.call(
            "approval.answer",
            json!({"request": request, "yes": true, "role": "owner"}),
        );
    }

    /// Whether the computer still has anything of the phone: an entry in its
    /// list, access, or something left to tell it.
    pub fn knows(&mut self, phone: &str) -> bool {
        let list = self.call("peers.list", json!({}));
        let grants = self.call("grants.list", json!({}));
        let rows = [&list["peers"], &list["ended"], &grants["grants"]];
        let mut rows = rows.iter().flat_map(|all| all.as_array()).flatten();
        rows.any(|row| row["identity"] == phone)
    }

    /// The person removes the phone here.
    pub fn remove(&mut self, phone: &str) {
        let done = self.call("peer.unpair", json!({"identity": phone}));
        assert_eq!(done["unpaired"], true, "{done}");
    }

    /// The person leaves only `ways` on for the phone.
    pub fn set_ways(&mut self, phone: &str, ways: &[&str]) {
        self.call("peer.set_ways", json!({"identity": phone, "ways": ways}));
    }
}

impl Drop for Desk {
    fn drop(&mut self) {
        self.running = None;
        if std::thread::panicking() {
            let log = std::fs::read_to_string(self.dir.join("helper.log")).unwrap_or_default();
            eprintln!("log of {}:\n{log}", self.name);
        }
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}
