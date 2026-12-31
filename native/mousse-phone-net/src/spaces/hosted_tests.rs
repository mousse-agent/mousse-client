//! Hosted Groups on the phone engine while Mousse Plus gives no answer: a signed-in engine against the shared Plus
//! stand-in, with a front that answers for the Groups, or holds the answer back.

use super::{HostedKeyCreated, PlatformHostedKeyStore, SpacesError};
use crate::{
    EngineComputersChanged, IdentityError, PairingUpdate, PhoneNetEngine, PhoneNetEvents,
    PlatformIdentitySigner,
};
use mousse_net_core::{
    cbor::{encode, Value},
    identity::SoftwareKey,
};
use mousse_net_io::{rng::os_rng, store::hex};
use mousse_plus_client::standin::PlusStandIn;
use serde_json::json;
use std::{
    collections::HashMap,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst},
        Arc,
    },
    thread::JoinHandle,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

struct Signer(SoftwareKey);

impl PlatformIdentitySigner for Signer {
    fn public_key_sec1(&self) -> Result<Vec<u8>, IdentityError> {
        Ok(self.0.public_key().as_bytes().to_vec())
    }
    fn sign_der(&self, record: Vec<u8>) -> Result<Vec<u8>, IdentityError> {
        Ok(self.0.sign_raw(&record).to_der())
    }
}

/// The phone has a key for one Group only.
struct GroupKey(SoftwareKey);

impl PlatformHostedKeyStore for GroupKey {
    fn create_key(&self, _space_id: Vec<u8>) -> Result<HostedKeyCreated, SpacesError> {
        let public_key_sec1 = self.public_key_sec1(String::new())?;
        Ok(HostedKeyCreated { alias: "group".into(), public_key_sec1 })
    }
    fn public_key_sec1(&self, _alias: String) -> Result<Vec<u8>, SpacesError> {
        Ok(self.0.public_key().as_bytes().to_vec())
    }
    fn sign_der(&self, _alias: String, record: Vec<u8>) -> Result<Vec<u8>, SpacesError> {
        Ok(self.0.sign_raw(&record).to_der())
    }
    fn delete_key(&self, _alias: String) {}
}

struct NoEvents;

impl PhoneNetEvents for NoEvents {
    fn computers_changed(&self, _event: EngineComputersChanged) {}
    fn pairing_update(&self, _event: PairingUpdate) {}
}

/// Mousse Plus as the phone reaches it. It has one Group, whose server is not ready: `no_capacity` to each request for
/// a pass, unless it holds the answer back.
struct Front {
    url: String,
    holds: Arc<AtomicBool>,
    passes: Arc<AtomicUsize>,
}

fn request(phone: &mut TcpStream) -> Option<(String, Vec<u8>)> {
    let (mut bytes, mut byte) = (Vec::new(), [0]);
    while !bytes.ends_with(b"\r\n\r\n") {
        phone.read_exact(&mut byte).ok()?;
        bytes.push(byte[0]);
    }
    let head = String::from_utf8(bytes.clone()).ok()?;
    let length = head.lines().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.eq_ignore_ascii_case("content-length").then(|| value.trim().parse().unwrap())
    });
    let mut body = vec![0; length.unwrap_or(0)];
    phone.read_exact(&mut body).ok()?;
    bytes.extend(body);
    Some((head.split(' ').nth(1)?.to_owned(), bytes))
}

impl Front {
    fn start(standin: &PlusStandIn) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let (holds, passes) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicUsize::new(0)));
        let behind = standin.url().strip_prefix("http://").unwrap().to_owned();
        let (hold, count) = (holds.clone(), passes.clone());
        std::thread::spawn(move || {
            for phone in listener.incoming() {
                let (behind, hold, count) = (behind.clone(), hold.clone(), count.clone());
                std::thread::spawn(move || answer(phone.unwrap(), &behind, &hold, &count));
            }
        });
        Self { url, holds, passes }
    }

    /// Runs `ask` on a thread of its own, and returns once its request for a pass is held.
    fn held<T: Send + 'static>(&self, ask: impl FnOnce() -> T + Send + 'static) -> JoinHandle<T> {
        let before = self.passes.load(SeqCst);
        self.holds.store(true, SeqCst);
        let asked = std::thread::spawn(ask);
        wait_for(|| self.passes.load(SeqCst) > before);
        self.holds.store(false, SeqCst);
        asked
    }
}

fn answer(mut phone: TcpStream, behind: &str, hold: &AtomicBool, count: &AtomicUsize) {
    let Some((path, bytes)) = request(&mut phone) else {
        return;
    };
    let (status, body) = match path.as_str() {
        // The stand-in takes a request for a token only at its own address.
        "/v1/token" => {
            let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
            let until = now.as_secs() + 600;
            let token = vec![(1, Value::Text("token".into())), (2, Value::Uint(until))];
            ("200 OK", encode(&Value::Map(token)))
        }
        "/v1/endpoint/unlink" => ("200 OK", encode(&Value::Map(Vec::new()))),
        "/v1/spaces/list" => {
            let group = [(1, Value::Bytes(vec![7; 16])), (2, Value::Text("active".into())), (3, Value::Text("owner".into()))];
            let page = vec![(1, Value::Array(vec![Value::Map(group.into())])), (3, Value::Uint(1))];
            ("200 OK", encode(&Value::Map(page)))
        }
        "/v1/spaces/resolve" => {
            let held = hold.load(SeqCst);
            count.fetch_add(1, SeqCst);
            if held {
                // Until the phone lets go of it.
                let _ = phone.read(&mut [0]);
                return;
            }
            ("503 Service Unavailable", encode(&Value::Map(vec![(1, Value::Text("no_capacity".into()))])))
        }
        _ => {
            let mut plus = TcpStream::connect(behind).unwrap();
            let _ = plus.write_all(&bytes);
            let _ = std::io::copy(&mut plus, &mut phone);
            return;
        }
    };
    let head = format!("HTTP/1.1 {status}\r\nContent-Type: application/cbor\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
    let _ = phone.write_all(head.as_bytes()).and_then(|()| phone.write_all(&body));
}

fn wait_for(done: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !done() {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// Fails when `work` had to wait for the call that is held: Plus is given up on after 10 seconds.
fn soon<T>(work: impl FnOnce() -> T) -> T {
    let started = Instant::now();
    let done = work();
    assert!(started.elapsed() < Duration::from_secs(5), "waited {:?}", started.elapsed());
    done
}

pub(super) struct Phone {
    pub(super) engine: Arc<PhoneNetEngine>,
    pub(super) session: String,
    group: String,
    front: Front,
    _standin: PlusStandIn,
    dir: std::path::PathBuf,
}

impl Drop for Phone {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn ask(engine: &PhoneNetEngine, session: &str, method: &str, input: serde_json::Value) -> Result<serde_json::Value, SpacesError> {
    engine
        .hosted_request(session.into(), method.into(), input.to_string())
        .map(|answer| serde_json::from_str(&answer).unwrap())
}

impl Phone {
    /// Signed in, in front, with its key for the one Group made.
    pub(super) fn start() -> Self {
        let standin = PlusStandIn::start();
        standin.set_browser_returns(false);
        let front = Front::start(&standin);
        let dir = std::env::temp_dir().join(format!("mousse-phone-reads-{}", hex(&mousse_net_io::rng::random_bytes::<6>())));
        std::fs::create_dir_all(&dir).unwrap();
        let engine = PhoneNetEngine::new(
            Box::new(Signer(SoftwareKey::generate(&mut os_rng()))),
            dir.to_str().unwrap().into(),
            "phone".into(),
            "http://localhost".into(),
            Box::new(NoEvents),
        )
        .unwrap();
        engine.set_hosted_key_store(Box::new(GroupKey(SoftwareKey::generate(&mut os_rng()))));
        engine.plus_open(front.url.clone()).unwrap();
        let link = engine.plus_link_start(None).unwrap();
        standin.approve(&link.browser_url.unwrap()).unwrap();
        engine.plus_link_code(standin.handoff_code(&link.user_code).unwrap(), None).unwrap();
        wait_for(|| engine.plus_status().linked());
        let session: serde_json::Value = serde_json::from_str(&engine.hosted_session().unwrap()).unwrap();
        let session = session["sessionId"].as_str().unwrap().to_owned();
        let row = || ask(&engine, &session, "groups.list", json!({})).unwrap()["groups"][0]["groupId"].as_str().unwrap().to_owned();
        assert_eq!(open(&engine, &session, &row()), Err(no_capacity()));
        let group = row();
        Self { engine, session, group, front, _standin: standin, dir }
    }

    fn open(&self) -> Result<serde_json::Value, SpacesError> {
        open(&self.engine, &self.session, &self.group)
    }

    fn older(&self) -> impl FnOnce() -> Result<serde_json::Value, SpacesError> + Send + 'static {
        let (engine, session) = (self.engine.clone(), self.session.clone());
        let input = json!({"groupId": self.group, "channelId": "06".repeat(16), "before": "9"});
        move || ask(&engine, &session, "groups.history", input)
    }
}

fn open(engine: &PhoneNetEngine, session: &str, group: &str) -> Result<serde_json::Value, SpacesError> {
    ask(engine, session, "groups.open", json!({"groupId": group, "channelId": "06".repeat(16)}))
}

fn failure(code: &str) -> SpacesError {
    SpacesError::Failed { code: code.into() }
}

/// The front's answer to a read that got through.
fn no_capacity() -> SpacesError {
    failure("no_capacity")
}

/// A private read with exactly the fields mousse-spaces requires of it, and
/// its answer once asked: the Group's reads find no capacity here, while a
/// change's status is this phone's own record (none yet).
fn private_read(method: &str, group: &str) -> (serde_json::Value, Result<serde_json::Value, SpacesError>) {
    let (channel, conversation) = ("06".repeat(16), "08".repeat(16));
    match method {
        "groups.private.channels" => (json!({"groupId": group}), Err(no_capacity())),
        "groups.private.list" => (json!({"groupId": group, "channelId": channel}), Err(no_capacity())),
        "groups.private.open" => (json!({"groupId": group, "conversationId": conversation}), Err(no_capacity())),
        "groups.private.history" => (
            json!({"groupId": group, "conversationId": conversation, "before": "1"}),
            Err(no_capacity()),
        ),
        "groups.private.preview" => (
            json!({"groupId": group, "channelId": channel, "memberIds": [], "botIds": []}),
            Err(no_capacity()),
        ),
        "groups.private.status" => (json!({"groupId": group, "opId": "op-1"}), Ok(serde_json::Value::Null)),
        other => panic!("no private read {other}"),
    }
}

#[test]
fn a_hosted_session_offers_the_audience_and_asks_the_group_for_it() {
    let phone = Phone::start();
    let session: serde_json::Value = serde_json::from_str(&phone.engine.hosted_session().unwrap()).unwrap();
    assert_eq!(session["audienceV1"], true);
    // It gets as far as the Group, like any read, instead of being refused here.
    let target = json!({"groupId": phone.group, "channelId": "06".repeat(16)});
    assert_eq!(soon(|| ask(&phone.engine, &phone.session, "groups.audience", target.clone())), Err(no_capacity()));
    // An operation the phone does not offer is still refused before that.
    let refused = ask(&phone.engine, &phone.session, "groups.bots.reply", target);
    assert!(matches!(&refused, Err(e) if *e != no_capacity()), "{refused:?}");
}

#[test]
fn a_hosted_session_names_its_permission_methods_and_asks_the_group_for_roles() {
    let phone = Phone::start();
    let session: serde_json::Value = serde_json::from_str(&phone.engine.hosted_session().unwrap()).unwrap();
    let methods = session["permissionMethods"].as_array().unwrap().clone();
    for m in ["groups.features", "groups.roles.list", "groups.roles.save", "groups.roles.remove", "groups.rights.read", "groups.rights.save"] {
        assert!(methods.contains(&json!(m)), "{m}");
    }
    // Each reaches the Group like any read, instead of being refused here.
    let group = json!({"groupId": phone.group});
    for m in ["groups.features", "groups.roles.list"] {
        assert_eq!(soon(|| ask(&phone.engine, &phone.session, m, group.clone())), Err(no_capacity()), "{m}");
    }
    let bot = json!({"groupId": phone.group, "botId": "07".repeat(16)});
    assert_eq!(soon(|| ask(&phone.engine, &phone.session, "groups.rights.read", bot)), Err(no_capacity()));
}

#[test]
fn a_hosted_session_asks_the_group_for_each_private_chat_read_while_its_watch_is_up() {
    let phone = Phone::start();
    let methods = [
        "groups.private.channels",
        "groups.private.list",
        "groups.private.open",
        "groups.private.history",
        "groups.private.preview",
        "groups.private.status",
    ];
    // Refused here with this code, or with none asked like any read.
    let each = |refused: Option<&str>| {
        for m in methods {
            let (input, answer) = private_read(m, &phone.group);
            let expected = refused.map_or(answer, |code| Err(failure(code)));
            assert_eq!(soon(|| ask(&phone.engine, &phone.session, m, input)), expected, "{m}");
        }
    };
    // Refused here without a watch, and with one the Group has not answered.
    each(Some("no_watch"));
    let channels = vec!["06".repeat(16)];
    phone
        .engine
        .hosted_watch(phone.session.clone(), phone.group.clone(), channels, HashMap::new())
        .unwrap();
    each(Some("no_watch"));
    // Once it is up, each is asked like any read.
    let hosted = phone.engine.hosted_snapshot(&phone.session).unwrap();
    hosted.watches.lock().unwrap()[&phone.group].up.force(true);
    each(None);
    // Down again with any gap, or once the app stops watching.
    hosted.watches.lock().unwrap()[&phone.group].up.force(false);
    each(Some("no_watch"));
    hosted.watches.lock().unwrap()[&phone.group].up.force(true);
    phone
        .engine
        .hosted_unwatch(phone.session.clone(), phone.group.clone());
    each(Some("no_watch"));
}

#[test]
fn a_hosted_session_asks_the_group_for_its_requests() {
    let phone = Phone::start();
    // A channel's requests, as the page asks for them.
    let channel = json!({"groupId": phone.group, "channelId": "06".repeat(16)});
    assert_eq!(soon(|| ask(&phone.engine, &phone.session, "groups.requests.list", channel)), Err(no_capacity()));
}

#[test]
fn a_hosted_session_reads_approvals_from_the_profile_without_asking_a_group() {
    let phone = Phone::start();
    let before = phone.front.passes.load(SeqCst);
    // No groupId: the approvals are the profile's own, not any Group's.
    let read = ask(&phone.engine, &phone.session, "groups.approvals.list", json!({}));
    for refused in ["unsupported", "invalid_request", "no_capacity"] {
        assert!(!matches!(&read, Err(e) if *e == failure(refused)), "{read:?}");
    }
    assert_eq!(phone.front.passes.load(SeqCst), before);
}

#[test]
fn a_hosted_session_refuses_the_owner_s_own_operations() {
    let phone = Phone::start();
    let before = phone.front.passes.load(SeqCst);
    let group = json!({"groupId": phone.group});
    for m in ["groups.owner.requests", "groups.owner.commit", "groups.wake", "wake"] {
        let refused = ask(&phone.engine, &phone.session, m, group.clone());
        assert_eq!(refused, Err(failure("unsupported")), "{m}");
    }
    assert_eq!(phone.front.passes.load(SeqCst), before);
}

#[test]
fn a_hosted_chat_is_read_at_once_while_older_pages_get_no_answer() {
    let phone = Phone::start();
    let older = phone.front.held(phone.older());
    let before = phone.front.passes.load(SeqCst);
    assert_eq!(soon(|| phone.open()), Err(no_capacity()));
    // The older pages are asked for again by themselves after it.
    assert_eq!(older.join().unwrap(), Err(no_capacity()));
    assert_eq!(phone.front.passes.load(SeqCst), before + 2);
}

#[test]
fn a_newer_read_of_older_pages_ends_the_one_before_it() {
    let phone = Phone::start();
    let older = phone.front.held(phone.older());
    assert_eq!(soon(phone.older()), Err(no_capacity()));
    assert_eq!(older.join().unwrap(), Err(failure("cancelled")));
}

#[test]
fn a_sign_out_does_not_wait_for_older_pages() {
    let phone = Phone::start();
    let older = phone.front.held(phone.older());
    soon(|| phone.engine.plus_unlink(None)).unwrap();
    assert_eq!(older.join().unwrap(), Err(failure("closed")));
    assert_eq!(phone.open(), Err(failure("closed")));
}

#[test]
fn a_request_takes_little_of_the_stack_of_the_thread_that_asks() {
    let phone = Phone::start();
    let hosted = phone.engine.hosted_snapshot(&phone.session).unwrap();
    for method in ["groups.open", "groups.history", "groups.list"] {
        let size = std::mem::size_of_val(&*phone.engine.ask_hosted(&hosted, method, "{}"));
        assert!(size < 4096, "{method}: {size}");
    }
}
