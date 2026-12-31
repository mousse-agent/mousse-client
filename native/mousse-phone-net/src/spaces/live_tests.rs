//! The live watch against a stand-in for a Group's node, on simulated time.
use super::{failure, live, SpacesError};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex},
};
use tokio::{
    sync::{mpsc, watch},
    time::{sleep, Duration},
};

const LONG: Duration = Duration::from_secs(600);
const GROUP: &str = "atlas";

type Events = mpsc::UnboundedSender<Result<Value, SpacesError>>;

/// What the node has, and who watches it.
#[derive(Default)]
struct Node {
    /// The newest message of each channel this member may see.
    heads: BTreeMap<String, u64>,
    reads: BTreeMap<String, u64>,
    revision: u64,
    /// An older server: only so many channels in one watch.
    limit: Option<usize>,
    /// The newest message of c1 that the app has read.
    opened: u64,
    /// The revision of the Group that the app has read.
    known: Option<u64>,
    /// The Group changes during so many starts.
    stale: usize,
    /// No start succeeds: the reason.
    refuses: Option<&'static str>,
    /// The phone has a pass, and whether Plus gives another.
    pass: bool,
    plus: Option<&'static str>,
    watching: Vec<(Vec<String>, Events)>,
    starts: usize,
    renewed: usize,
    /// How long Plus takes to answer.
    takes: Duration,
    /// Private chat is on in the Group.
    private: bool,
    /// What the server's watch says in `limits`, if anything.
    limits: Option<Value>,
    /// What the server's watch says in `uncapped`, if anything.
    uncapped: Option<Value>,
    /// It is not in the answer, but read so long after it.
    owes: Option<Duration>,
    /// How often it was read after the answer.
    settled: usize,
}

impl Node {
    fn push(&mut self, event: Value) {
        self.watching.retain(|(channels, events)| {
            let to = event["channelId"].as_str();
            if to.is_some_and(|id| !channels.iter().any(|c| c == id)) {
                return !events.is_closed();
            }
            events.send(Ok(event.clone())).is_ok()
        });
    }

    fn watch(&mut self, input: &Value, events: Events) -> Result<Value, SpacesError> {
        self.starts += 1;
        if self.stale > 0 {
            self.stale -= 1;
            return Err(failure("stale_revision"));
        }
        if let Some(code) = self.refuses {
            return Err(failure(code));
        }
        if !self.pass {
            return Err(failure("pass_required"));
        }
        assert_eq!((&input["groupId"], &input["readSync"]), (&json!(GROUP), &json!(true)));
        // Every watch opts in to `limits`: the pinned client takes it.
        assert_eq!(input["limits"], json!(true));
        // And to `uncapped`, for what the owner's devices all take.
        assert_eq!(input["uncapped"], json!(true));
        // And to reactions: a server says nothing of them to a watch that did not ask.
        assert_eq!(input["reactions"], json!(true));
        let known = |key: &str, id: &str| -> Option<u64> { input[key][id].as_str()?.parse().ok() };
        if input["revision"].as_str().is_some_and(|r| r.parse::<u64>().unwrap() > self.revision) {
            return Err(failure("reset_required"));
        }
        let mut ids: Vec<String> = serde_json::from_value(input["channelIds"].clone()).unwrap();
        let others = ids.split_off(self.limit.unwrap_or(ids.len()).min(ids.len()));
        // The one before is closed first, or it would take one of the places.
        assert!(self.watching.iter().all(|(_, events)| events.is_closed()));
        let mut channels = Vec::new();
        for id in &ids {
            let head = *self.heads.get(id).ok_or_else(|| failure("access_denied"))?;
            let read = self.reads.get(id).copied().unwrap_or(0);
            if known("cursors", id).is_some_and(|at| at > head) {
                return Err(failure("reset_required"));
            }
            for seq in known("cursors", id).unwrap_or(head) + 1..=head {
                let _ = events.send(Ok(message(id, seq)));
            }
            let mut channel = json!({"channelId": id, "head": head.to_string()});
            if self.limit.is_none() {
                channel["maxRead"] = json!(read.to_string());
            }
            channels.push(channel);
        }
        self.watching.push((ids, events));
        let mut ack = json!({"groupId": GROUP, "channels": channels, "revision": self.revision.to_string()});
        if !others.is_empty() {
            ack["notLive"] = json!({"channelIds": others, "reason": "server_update"});
        }
        if let Some(limits) = &self.limits {
            ack["limits"] = limits.clone();
        }
        if let (Some(uncapped), None) = (&self.uncapped, self.owes) {
            ack["uncapped"] = uncapped.clone();
        }
        Ok(ack)
    }
}

fn message(channel: &str, head: u64) -> Value {
    json!({"ev": "groups.changed", "groupId": GROUP, "channelId": channel, "reason": "message", "head": head.to_string()})
}

/// The events of one watch, and whether private chat is on in its Group.
struct Stream(mpsc::UnboundedReceiver<Result<Value, SpacesError>>, bool);

impl live::Live for Stream {
    async fn next(&mut self) -> Result<Value, SpacesError> {
        self.0.recv().await.unwrap_or_else(|| Err(failure("unavailable")))
    }

    fn private(&self) -> bool {
        self.1
    }
}

struct Phone {
    node: Arc<Mutex<Node>>,
    told: Arc<Mutex<Vec<Value>>>,
    open: watch::Sender<bool>,
    network: watch::Sender<()>,
    session: Option<watch::Sender<()>>,
    word: watch::Sender<()>,
    channels: watch::Sender<Vec<String>>,
    up: live::Up,
    /// Whether the watch was up as each event was told, by its reason.
    up_when_told: Arc<Mutex<Vec<(String, bool)>>>,
    task: tokio::task::JoinHandle<()>,
}

fn names(count: usize) -> Vec<String> {
    (1..=count).map(|i| format!("c{i}")).collect()
}

impl Phone {
    /// Nine channels at message 5, of which the app read c1 up to `opened`.
    async fn start(opened: u64, change: impl FnOnce(&mut Node)) -> Self {
        let mut node = Node { revision: 3, opened, pass: true, ..Node::default() };
        node.heads = names(9).into_iter().map(|id| (id, 5)).collect();
        change(&mut node);
        let node = Arc::new(Mutex::new(node));
        let told = Arc::new(Mutex::new(Vec::new()));
        let (open, network, word) = (watch::Sender::new(true), watch::Sender::new(()), watch::Sender::new(()));
        let (session, channels) = (watch::Sender::new(()), watch::Sender::new(names(9)));
        let signals = live::Signals {
            open: open.subscribe(),
            network: network.subscribe(),
            session: session.subscribe(),
            word: word.subscribe(),
            channels: channels.subscribe(),
        };
        let start = {
            let node = node.clone();
            move |mut input: Value| {
                let (node, later) = (node.clone(), node.clone());
                async move {
                    sleep(Duration::from_millis(5)).await;
                    let (events, stream) = mpsc::unbounded_channel();
                    let mut node = node.lock().unwrap();
                    let (opened, known) = (node.opened, node.known);
                    live::after_opened(&mut input, known, |id| (id == "c1").then_some(opened));
                    let ack = node.watch(&input, events)?;
                    let owes = node.owes;
                    let owed = async move {
                        sleep(owes?).await;
                        let mut node = later.lock().unwrap();
                        node.settled += 1;
                        Some(json!({"ev": "groups.changed", "groupId": GROUP, "reason": "uncapped", "uncapped": node.uncapped}))
                    };
                    Ok((input, ack, Stream(stream, node.private), owed))
                }
            }
        };
        let renew = {
            let node = node.clone();
            move || {
                let node = node.clone();
                async move {
                    let takes = {
                        let mut node = node.lock().unwrap();
                        node.renewed += 1;
                        node.takes
                    };
                    sleep(takes).await;
                    let mut node = node.lock().unwrap();
                    if let Some(code) = node.plus {
                        return Err(failure(code));
                    }
                    node.pass = true;
                    Ok(())
                }
            }
        };
        let up = live::Up::default();
        let up_when_told = Arc::new(Mutex::new(Vec::new()));
        let tell = {
            let (told, up, at) = (told.clone(), up.clone(), up_when_told.clone());
            move |event: Value| {
                let reason = event["reason"].as_str().unwrap_or_default().to_owned();
                at.lock().unwrap().push((reason, up.is_up()));
                told.lock().unwrap().push(event)
            }
        };
        let task = tokio::spawn(live::keep(
            GROUP.into(),
            up.clone(),
            signals,
            start,
            renew,
            tell,
        ));
        let phone = Self {
            node,
            told,
            open,
            network,
            session: Some(session),
            word,
            channels,
            up,
            up_when_told,
            task,
        };
        settle().await;
        phone
    }

    fn node(&self) -> std::sync::MutexGuard<'_, Node> {
        self.node.lock().unwrap()
    }

    /// Someone sends a message.
    fn sends(&self, channel: &str) {
        let mut node = self.node();
        let head = node.heads.get_mut(channel).unwrap();
        *head += 1;
        let event = message(channel, *head);
        node.push(event);
    }

    /// The connection ends with this error.
    fn breaks(&self, code: &'static str) {
        for (_, events) in self.node().watching.drain(..) {
            let _ = events.send(Err(failure(code)));
        }
    }

    /// What the app was told since the last look, in short. Not of coverage, nor of reactions, which every watch that
    /// begins tells of.
    fn told(&self) -> Vec<String> {
        let mut told = self.told.lock().unwrap();
        let apart = |event: &Value| event["reason"] == "coverage" || event["reason"] == "reaction";
        let (others, events) = std::mem::take(&mut *told).into_iter().partition(apart);
        *told = others;
        let short = events.iter().map(|event| {
            assert_eq!((&event["ev"], &event["groupId"]), (&json!("groups.changed"), &json!(GROUP)));
            let of = |key: &str| event[key].as_str().unwrap_or_default().to_owned();
            let at = of("head") + &of("revision") + &of("maxRead") + &of("error");
            format!("{} {}{at}", of("reason"), of("channelId")).trim_end().to_owned()
        });
        short.collect()
    }

    /// The channels that are not live, each time the app was told since the last look.
    fn coverage(&self) -> Vec<Vec<String>> {
        let mut told = self.told.lock().unwrap();
        let (coverage, events): (Vec<_>, _) = std::mem::take(&mut *told).into_iter().partition(|event| event["reason"] == "coverage");
        *told = events;
        coverage.iter().map(|event| serde_json::from_value(event["notLive"].clone()).unwrap()).collect()
    }

    /// What the app was told of `limits` since the last look: the reason, `unbounded` and `longBody`. Leaves the rest.
    fn limits(&self) -> Vec<(String, bool, bool)> {
        let mut told = self.told.lock().unwrap();
        let says = |event: &Value| event.get("limits").is_some();
        let (said, others): (Vec<_>, _) = std::mem::take(&mut *told).into_iter().partition(says);
        *told = others;
        let on = |event: &Value, key: &str| event["limits"][key] == json!(true);
        let of = |event: &Value| (event["reason"].as_str().unwrap().to_owned(), on(event, "unbounded"), on(event, "longBody"));
        said.iter().map(of).collect()
    }

    /// What the app was told of `uncapped` since the last look: the reason, `approvals` and `botText`. Leaves the rest.
    fn uncapped(&self) -> Vec<(String, bool, bool)> {
        let mut told = self.told.lock().unwrap();
        let says = |event: &Value| event.get("uncapped").is_some();
        let (said, others): (Vec<_>, _) = std::mem::take(&mut *told).into_iter().partition(says);
        *told = others;
        let on = |event: &Value, key: &str| event["uncapped"][key] == json!(true);
        let of = |event: &Value| (event["reason"].as_str().unwrap().to_owned(), on(event, "approvals"), on(event, "botText"));
        said.iter().map(of).collect()
    }

    /// The message and version of each word of a reaction since the last look, both empty for one of all messages.
    fn reactions(&self) -> Vec<(String, String)> {
        let mut told = self.told.lock().unwrap();
        let (said, others): (Vec<_>, _) = std::mem::take(&mut *told).into_iter().partition(|event| event["reason"] == "reaction");
        *told = others;
        let of = |event: &Value, key: &str| event[key].as_str().unwrap_or_default().to_owned();
        said.iter().map(|event| (of(event, "messageId"), of(event, "version"))).collect()
    }

    fn connections(&self) -> usize {
        self.node().watching.iter().filter(|(_, events)| !events.is_closed()).count()
    }

    fn counts(&self) -> (usize, usize) {
        let node = self.node();
        (node.starts, node.renewed)
    }
}

async fn settle() {
    sleep(Duration::from_millis(300)).await;
}

#[tokio::test(start_paused = true)]
async fn an_open_group_hears_all_its_channels_and_asks_for_nothing_while_idle() {
    let phone = Phone::start(5, |_| {}).await;
    sleep(LONG).await;
    assert_eq!((phone.counts(), phone.connections()), ((1, 0), 1));
    phone.sends("c9");
    settle().await;
    assert_eq!(phone.told(), ["message c96"]);
    // Many at once are one for each channel, the newest.
    for _ in 0..5 {
        phone.sends("c1");
        phone.sends("c2");
    }
    settle().await;
    assert_eq!(phone.told(), ["message c110", "message c210"]);
    assert_eq!(phone.counts(), (1, 0));
}

/// Reactions to one message are told as one, the newest. Those to another message have a word of their own: the app
/// shows each message apart. What changed while no watch ran nobody says, so the app hears that it may have.
#[tokio::test(start_paused = true)]
async fn each_message_that_people_react_to_is_told_of() {
    let phone = Phone::start(5, |_| {}).await;
    let any = (String::new(), String::new());
    assert_eq!(phone.reactions(), std::slice::from_ref(&any));
    for (message, version) in [("m1", 1), ("m2", 1), ("m1", 2), ("m1", 3)] {
        phone.node().push(json!({
            "ev": "groups.changed", "groupId": GROUP, "channelId": "c1", "reason": "reaction",
            "messageId": message, "version": version.to_string()
        }));
    }
    settle().await;
    assert_eq!(phone.reactions(), [("m1".into(), "3".into()), ("m2".into(), "1".into())]);
    assert_eq!((phone.told(), phone.counts()), (vec![], (1, 0)));
    // Another network, or back in the app.
    phone.network.send_replace(());
    settle().await;
    assert_eq!((phone.reactions(), phone.counts()), (vec![any], (2, 0)));
}

#[tokio::test(start_paused = true)]
async fn what_came_between_two_watches_is_told_once() {
    // Two came after the app read the page, before the first watch.
    let phone = Phone::start(3, |_| {}).await;
    assert_eq!(phone.told(), ["message c15"]);

    // The background has no connection. The return hears what was missed.
    phone.open.send_replace(false);
    settle().await;
    assert_eq!(phone.connections(), 0);
    phone.sends("c1");
    phone.sends("c9");
    sleep(LONG).await;
    assert_eq!((phone.told().len(), phone.counts()), (0, (1, 0)));
    phone.open.send_replace(true);
    settle().await;
    assert_eq!(phone.told(), ["message c16", "message c96"]);

    // Another network, and a connection that broke.
    phone.sends("c2");
    phone.network.send_modify(|_| {});
    phone.sends("c2");
    settle().await;
    assert_eq!(phone.told().last().unwrap(), "message c27");
    phone.breaks("unavailable");
    phone.sends("c3");
    settle().await;
    assert_eq!(phone.told(), ["message c36"]);
    // A return with nothing missed tells nothing.
    phone.open.send_replace(false);
    settle().await;
    phone.open.send_replace(true);
    settle().await;
    assert_eq!((phone.told().len(), phone.connections()), (0, 1));
}

#[tokio::test(start_paused = true)]
async fn a_start_without_a_good_pass_renews_it_once() {
    let phone = Phone::start(5, |node| node.pass = false).await;
    assert_eq!((phone.counts(), phone.connections()), ((2, 1), 1));
    assert_eq!(phone.told().len(), 0);

    // It runs out while Plus gives none: told once, and no timer asks.
    phone.node().pass = false;
    phone.node().plus = Some("not_found");
    phone.breaks("unavailable");
    settle().await;
    assert_eq!(phone.told(), ["ended not_found"]);
    let counts = phone.counts();
    sleep(LONG).await;
    assert_eq!((phone.counts(), phone.told().len()), (counts, 0));
    // Plus tells of a change.
    phone.node().plus = None;
    phone.sends("c4");
    phone.word.send_replace(());
    settle().await;
    assert_eq!(phone.told(), ["resumed", "message c46"]);

    // Still refused with a fresh pass: no loop.
    phone.node().refuses = Some("pass_required");
    let before = phone.counts();
    phone.breaks("unavailable");
    sleep(LONG).await;
    assert_eq!(phone.counts(), (before.0 + 2, before.1 + 1));
    assert_eq!(phone.told(), ["ended unavailable", "ended pass_required"]);
}

/// The node closes with a policy reason then, which reads as a denial.
#[tokio::test(start_paused = true)]
async fn a_pass_that_ran_out_is_no_denial() {
    let phone = Phone::start(5, |node| node.plus = Some("offline")).await;
    // The renewal in place fails, and then the pass is over.
    phone.node().push(json!({"ev": "pass.needed", "purpose": "open", "groupId": GROUP}));
    settle().await;
    phone.node().pass = false;
    phone.breaks("access_denied");
    phone.sends("c1");
    sleep(Duration::from_secs(5)).await;
    assert_eq!(phone.told(), ["ended offline"]);
    // Plus can be reached again, and nothing says so.
    phone.node().plus = None;
    sleep(Duration::from_secs(31)).await;
    assert_eq!((phone.told(), phone.connections()), (vec!["resumed".to_owned(), "message c16".to_owned()], 1));
}

/// The app reads a page while the watch starts. What comes after that page is told.
#[tokio::test(start_paused = true)]
async fn a_page_read_while_the_watch_starts_is_where_it_begins() {
    let node = Arc::new(Mutex::new(Node { opened: 5, ..Node::default() }));
    let mut input = json!({"channelIds": ["c1", "c2", "c3"], "cursors": {"c2": "4"}});
    let opened = |id: &str| (id != "c3").then(|| node.lock().unwrap().opened);
    live::after_opened(&mut input, Some(7), opened);
    assert_eq!((&input["cursors"], &input["revision"]), (&json!({"c1": "5", "c2": "4"}), &json!("7")));

    // It breaks before the missed one was told: the next start still has it.
    let phone = Phone::start(3, |node| node.refuses = Some("access_denied")).await;
    assert_eq!(phone.told(), ["ended access_denied"]);
    phone.node().opened = 4;
    phone.node().refuses = None;
    phone.word.send_replace(());
    settle().await;
    assert_eq!(phone.told(), ["resumed", "message c15"]);

    // The Group changed after the app read it, before the first watch.
    let phone = Phone::start(5, |node| node.known = Some(2)).await;
    assert_eq!(phone.told(), ["revision 3"]);
    let phone = Phone::start(5, |node| node.known = Some(3)).await;
    assert_eq!(phone.told().len(), 0);
    // It read a newer one than an older copy of the server has.
    let phone = Phone::start(5, |node| node.known = Some(9)).await;
    assert_eq!((phone.told(), phone.connections()), (vec!["resumed".to_owned()], 1));
}

#[tokio::test(start_paused = true)]
async fn a_pass_is_renewed_while_messages_go_on() {
    let phone = Phone::start(5, |node| node.takes = Duration::from_secs(4)).await;
    phone.node().push(json!({"ev": "pass.needed", "purpose": "open", "groupId": GROUP}));
    settle().await;
    phone.sends("c9");
    settle().await;
    assert_eq!((phone.told(), phone.counts()), (vec!["message c96".to_owned()], (1, 1)));
    sleep(LONG).await;
    assert_eq!((phone.counts(), phone.connections()), ((1, 1), 1));
}

#[tokio::test(start_paused = true)]
async fn removed_access_is_told_and_waits_for_a_word() {
    let phone = Phone::start(5, |_| {}).await;
    phone.node().refuses = Some("access_denied");
    phone.breaks("access_denied");
    sleep(LONG).await;
    assert_eq!((phone.told(), phone.counts()), (vec!["ended access_denied".to_owned()], (2, 0)));
    // Still refused after a word, and after a return: tried once each, told no more.
    phone.word.send_replace(());
    settle().await;
    phone.open.send_replace(false);
    settle().await;
    phone.open.send_replace(true);
    sleep(LONG).await;
    // The same channels again are no reason either.
    phone.channels.send_replace(names(9));
    settle().await;
    assert_eq!((phone.told().len(), phone.counts()), (0, (4, 0)));
    phone.node().refuses = None;
    phone.word.send_replace(());
    settle().await;
    assert_eq!((phone.told(), phone.connections()), (vec!["resumed".to_owned()], 1));
}

#[tokio::test(start_paused = true)]
async fn a_lost_connection_is_tried_again_less_and_less_often() {
    let phone = Phone::start(5, |_| {}).await;
    phone.node().refuses = Some("unavailable");
    phone.breaks("unavailable");
    sleep(LONG).await;
    assert_eq!(phone.told(), ["ended unavailable"]);
    let starts = phone.counts().0;
    assert!((20..30).contains(&starts), "{starts}");
    // Another network does not wait.
    phone.node().refuses = None;
    phone.sends("c1");
    phone.network.send_modify(|_| {});
    settle().await;
    assert_eq!((phone.told(), phone.counts().0), (vec!["resumed".to_owned(), "message c16".to_owned()], starts + 1));
}

#[tokio::test(start_paused = true)]
async fn a_revision_or_read_mark_that_moved_meanwhile_is_told() {
    let phone = Phone::start(5, |_| {}).await;
    phone.open.send_replace(false);
    settle().await;
    phone.node().revision = 4;
    phone.node().reads.insert("c2".into(), 5);
    phone.open.send_replace(true);
    settle().await;
    assert_eq!(phone.told(), ["read c25", "revision 4"]);

    // The node went back, as after a restored copy: everything is read again.
    phone.open.send_replace(false);
    settle().await;
    phone.node().revision = 1;
    phone.node().heads.insert("c1".into(), 2);
    phone.open.send_replace(true);
    settle().await;
    assert_eq!((phone.told(), phone.connections()), (vec!["resumed".to_owned()], 1));
    phone.sends("c1");
    settle().await;
    assert_eq!(phone.told(), ["message c13"]);

    // The start after a reset is cut short: the app is still told.
    phone.node().revision = 0;
    phone.node().opened = 3;
    phone.network.send_modify(|_| {});
    sleep(Duration::from_millis(7)).await;
    assert_eq!(phone.connections(), 0);
    phone.network.send_modify(|_| {});
    settle().await;
    assert_eq!((phone.told(), phone.connections()), (vec!["resumed".to_owned()], 1));

    // Also when only a page read before is ahead of it, at the first start.
    let phone = Phone::start(9, |_| {}).await;
    assert_eq!((phone.told(), phone.connections()), (vec!["resumed".to_owned()], 1));
}

#[tokio::test(start_paused = true)]
async fn channels_that_come_or_go_change_the_watch() {
    let phone = Phone::start(5, |_| {}).await;
    phone.node().heads.insert("c10".into(), 0);
    phone.node().revision = 4;
    phone.node().push(json!({"ev": "groups.changed", "groupId": GROUP, "reason": "revision", "revision": "4", "channelsAdded": ["c10"]}));
    settle().await;
    phone.sends("c10");
    settle().await;
    assert_eq!(phone.told(), ["revision 4", "message c101"]);
    let starts = phone.counts().0;
    assert_eq!((starts, phone.connections()), (2, 1));
    // The app read the same list again: nothing to change.
    phone.channels.send_replace(names(10));
    settle().await;
    assert_eq!(phone.counts().0, starts);

    // A channel this member lost while away refuses the whole watch, until
    // the app has read which ones are left.
    phone.open.send_replace(false);
    settle().await;
    phone.node().heads.remove("c1");
    phone.open.send_replace(true);
    settle().await;
    assert_eq!((phone.told(), phone.connections()), (vec!["ended access_denied".to_owned()], 0));
    phone.sends("c2");
    phone.channels.send_replace(names(10).split_off(1));
    settle().await;
    assert_eq!((phone.told(), phone.connections()), (vec!["resumed".to_owned(), "message c26".to_owned()], 1));
}

/// A server from before watches of any size takes the first eight.
#[tokio::test(start_paused = true)]
async fn on_an_older_server_the_channel_on_screen_is_live() {
    let first = |id: &str| {
        let mut ids = names(9);
        ids.sort_by_key(|other| other != id);
        ids
    };
    let phone = Phone::start(5, |node| node.limit = Some(8)).await;
    assert_eq!(phone.coverage(), [["c9"]]);
    phone.sends("c9");
    settle().await;
    assert_eq!((phone.told().len(), phone.counts().0), (0, 1));

    // It is opened: it takes the place of another, and what it missed is not lost.
    phone.channels.send_replace(first("c9"));
    settle().await;
    assert_eq!((phone.coverage(), phone.counts().0, phone.connections()), (vec![vec!["c8".to_owned()]], 2, 1));
    phone.sends("c9");
    settle().await;
    assert_eq!(phone.told(), ["message c97"]);
    // One that is live already changes nothing, and no timer asks for the others.
    phone.channels.send_replace(first("c1"));
    sleep(LONG).await;
    assert_eq!((phone.coverage().len(), phone.counts().0), (0, 2));

    // Another network. A read elsewhere may have been missed: the app is told each time, and reads the counts.
    phone.network.send_modify(|_| {});
    settle().await;
    assert_eq!((phone.coverage(), phone.counts().0), (vec![vec!["c9".to_owned()]], 3));
    phone.network.send_modify(|_| {});
    settle().await;
    assert_eq!((phone.coverage(), phone.counts().0), (vec![vec!["c9".to_owned()]], 4));

    // The server is updated. The next connection has them all, and what c9 missed.
    phone.node().limit = None;
    phone.sends("c9");
    phone.breaks("unavailable");
    settle().await;
    assert_eq!((phone.coverage(), phone.told()), (vec![vec![]], vec!["message c98".to_owned()]));
}

/// An older server cannot say what a member may read of the channels that it
/// leaves out, when the Group changed in between.
#[tokio::test(start_paused = true)]
async fn a_group_that_changes_while_the_watch_begins_is_read_again() {
    let phone = Phone::start(5, |node| (node.limit, node.stale) = (Some(8), 1)).await;
    assert_eq!((phone.told().len(), phone.counts().0, phone.connections()), (0, 2, 1));
    assert_eq!(phone.coverage(), [["c9"]]);

    // It never holds still: no busy loop, and it goes on once it does.
    let phone = Phone::start(5, |node| node.stale = 6).await;
    assert!(phone.counts().0 <= 2);
    sleep(LONG).await;
    assert_eq!((phone.counts().0, phone.connections()), (7, 1));
}

#[tokio::test(start_paused = true)]
async fn a_refusal_is_not_tried_again_for_a_channel_that_was_not_live() {
    let phone = Phone::start(5, |node| node.limit = Some(8)).await;
    phone.node().refuses = Some("access_denied");
    phone.breaks("access_denied");
    settle().await;
    let starts = phone.counts().0;
    let mut ids = names(9);
    ids.reverse();
    phone.channels.send_replace(ids);
    sleep(LONG).await;
    assert_eq!(phone.counts().0, starts);
}

#[tokio::test(start_paused = true)]
async fn the_end_of_the_session_ends_the_watch() {
    for refused in [None, Some("access_denied"), Some("unavailable")] {
        let mut phone = Phone::start(5, |node| node.refuses = refused).await;
        drop(phone.session.take());
        settle().await;
        assert!(phone.task.is_finished());
        assert_eq!((phone.connections(), phone.up.is_up()), (0, false));
    }
}

/// The phone allows what needs the watch only while it is up, and the app is
/// told of each gap: also one the watch starts again from at once.
#[tokio::test(start_paused = true)]
async fn the_watch_is_up_only_from_an_answer_until_any_gap() {
    let phone = Phone::start(5, |node| {
        (node.refuses, node.private) = (Some("unavailable"), true)
    })
    .await;
    assert!(!phone.up.is_up());
    phone.node().refuses = None;
    phone.network.send_modify(|_| {});
    settle().await;
    assert!(phone.up.is_up());
    assert_eq!(phone.told(), ["ended unavailable", "resumed"]);

    // A silent restart: down at once, and told, until the next answer.
    phone.node().stale = 1_000;
    phone.open.send_replace(true);
    settle().await;
    assert_eq!(
        (phone.up.is_up(), phone.told().first().cloned()),
        (false, Some("ended restarting".to_owned()))
    );
    phone.node().stale = 0;
    phone.network.send_modify(|_| {});
    settle().await;
    assert!(phone.up.is_up());
    assert_eq!(phone.told(), ["resumed"]);

    // Each other gap: the app goes away, a lost connection that is tried again at once.
    phone.open.send_replace(false);
    settle().await;
    assert!(!phone.up.is_up());
    phone.open.send_replace(true);
    settle().await;
    assert!(phone.up.is_up());
    // A good connection: the next try is at once.
    sleep(Duration::from_secs(11)).await;
    phone.breaks("unavailable");
    sleep(Duration::from_millis(2)).await;
    assert!(!phone.up.is_up());
    settle().await;
    assert!(phone.up.is_up());
    assert_eq!(
        phone.told(),
        ["ended restarting", "resumed", "ended restarting", "resumed"]
    );

    // A refusal, and the end of the watch.
    phone.node().refuses = Some("access_denied");
    phone.breaks("access_denied");
    settle().await;
    assert!(!phone.up.is_up());
    phone.node().refuses = None;
    phone.word.send_replace(());
    settle().await;
    assert!(phone.up.is_up());
    phone.task.abort();
    settle().await;
    assert!(!phone.up.is_up());
}

/// A change of what this member may do in the whole Group goes to the app as
/// the engine gave it, and a gap takes the watch down before `ended` is told.
#[tokio::test(start_paused = true)]
async fn a_change_of_rights_is_told_as_it_came() {
    let phone = Phone::start(5, |node| node.private = true).await;
    let rights = json!({"ev": "groups.changed", "groupId": GROUP, "watchId": "w1", "reason": "permissions", "what": "rights"});
    let other = json!({"ev": "groups.changed", "groupId": GROUP, "watchId": "w1", "reason": "permissions", "what": "features"});
    phone.node().push(rights.clone());
    phone.node().push(other.clone());
    phone.sends("c1");
    settle().await;
    let told: Vec<Value> = std::mem::take(&mut *phone.told.lock().unwrap());
    let told: Vec<&Value> = told
        .iter()
        .filter(|event| event["reason"] != "coverage" && event["reason"] != "reaction")
        .collect();
    assert!(
        told.contains(&&rights) && told.contains(&&other),
        "{told:?}"
    );
    assert_eq!(told.len(), 3);

    // Down before the app hears of the gap, up again before it hears `resumed`.
    phone.breaks("unavailable");
    settle().await;
    phone.open.send_replace(false);
    settle().await;
    phone.open.send_replace(true);
    settle().await;
    assert_eq!(
        phone.told(),
        ["ended restarting", "resumed", "ended restarting", "resumed"]
    );
    let at = phone.up_when_told.lock().unwrap().clone();
    for (reason, up) in at {
        match reason.as_str() {
            "ended" => assert!(!up),
            "coverage" | "resumed" => assert!(up),
            _ => {}
        }
    }
}

/// A change of rights, and one that ends private chat, are not held with
/// others for a moment: the app may no longer do what it shows.
#[tokio::test(start_paused = true)]
async fn a_change_of_rights_is_told_at_once() {
    let phone = Phone::start(5, |_| {}).await;
    phone.told.lock().unwrap().clear();
    let rights = json!({"ev": "groups.changed", "groupId": GROUP, "watchId": "w1", "reason": "permissions", "what": "rights"});
    let private = json!({"ev": "groups.changed", "groupId": GROUP, "watchId": "w1", "reason": "permissions", "what": "private"});
    let features = json!({"ev": "groups.changed", "groupId": GROUP, "watchId": "w1", "reason": "permissions", "what": "features"});
    phone.sends("c1");
    phone.node().push(rights.clone());
    phone.node().push(private.clone());
    phone.node().push(features.clone());
    sleep(Duration::from_millis(10)).await;
    assert_eq!(*phone.told.lock().unwrap(), [rights, private]);
    settle().await;
    let told = phone.told.lock().unwrap().clone();
    assert_eq!(told.len(), 4);
    assert!(told.contains(&features));
}

/// Only in a Group with private chat does the app hear of a gap that the
/// watch starts again from at once: elsewhere it goes on as it always did.
#[tokio::test(start_paused = true)]
async fn only_a_group_with_private_chat_is_told_of_each_gap() {
    for private in [false, true] {
        let phone = Phone::start(5, |node| node.private = private).await;
        assert_eq!(phone.told().len(), 0);
        // A return, another network, and a connection lost and tried again at once.
        phone.open.send_replace(false);
        settle().await;
        phone.open.send_replace(true);
        settle().await;
        phone.network.send_modify(|_| {});
        settle().await;
        phone.breaks("unavailable");
        settle().await;
        let gaps = if private { 3 } else { 0 };
        let told: Vec<String> = ["ended restarting", "resumed"]
            .repeat(gaps)
            .into_iter()
            .map(str::to_owned)
            .collect();
        assert_eq!(
            (phone.told(), phone.connections()),
            (told, 1),
            "private: {private}"
        );
        // Up again either way.
        assert!(phone.up.is_up());
    }
}

/// The app lifts its caps for a Group only while its watch says the server takes more. Each new watch says it again
/// when it differs from what the app holds, also one that starts again without a word, and so does the server during
/// a watch.
#[tokio::test(start_paused = true)]
async fn the_app_hears_what_the_server_takes_past_the_old_caps() {
    let said = |pairs: &[(&str, bool, bool)]| -> Vec<(String, bool, bool)> {
        pairs.iter().map(|(reason, wide, long)| ((*reason).to_owned(), *wide, *long)).collect()
    };
    // An older server: the first word says neither, and nothing more while that holds.
    let phone = Phone::start(5, |_| {}).await;
    assert_eq!(phone.limits(), said(&[("coverage", false, false)]));
    phone.network.send_modify(|_| {});
    settle().await;
    assert_eq!(phone.limits(), []);

    // Updated while the watch starts again without a word: told at once. A word that is not `true` is no word.
    phone.node().limits = Some(json!({"unbounded": true, "longBody": "yes"}));
    phone.network.send_modify(|_| {});
    settle().await;
    assert_eq!(phone.limits(), said(&[("coverage", true, false)]));

    // During the watch: told once, and the watch goes on.
    let capabilities = |limits: Value| json!({"ev": "groups.changed", "groupId": GROUP, "reason": "capabilities", "limits": limits});
    phone.node().push(capabilities(json!({"unbounded": true, "longBody": true})));
    phone.node().push(capabilities(json!({"unbounded": true, "longBody": true})));
    settle().await;
    assert_eq!(phone.limits(), said(&[("capabilities", true, true)]));
    assert_eq!((phone.told(), phone.connections()), (Vec::<String>::new(), 1));

    // Back to an older server, during a watch or while it starts again: told at once, so the app's caps come back.
    phone.node().push(capabilities(json!({})));
    settle().await;
    assert_eq!(phone.limits(), said(&[("capabilities", false, false)]));
    // The shape the client sends, with no `limits` at all: a `true` from before is taken back too.
    phone.node().push(capabilities(json!({"unbounded": true})));
    settle().await;
    assert_eq!(phone.limits(), said(&[("capabilities", true, false)]));
    phone.node().push(json!({"ev": "groups.changed", "groupId": GROUP, "reason": "capabilities"}));
    settle().await;
    assert_eq!(phone.limits(), said(&[("capabilities", false, false)]));
    assert_eq!(phone.connections(), 1);
    phone.node().limits = Some(json!({"unbounded": true}));
    phone.network.send_modify(|_| {});
    settle().await;
    assert_eq!(phone.limits(), said(&[("coverage", true, false)]));
    phone.node().limits = None;
    phone.network.send_modify(|_| {});
    settle().await;
    assert_eq!(phone.limits(), said(&[("coverage", false, false)]));

    // A watch that ended and comes back says it again, as the app forgot it at the end.
    phone.node().limits = Some(json!({"unbounded": true, "longBody": true}));
    phone.node().refuses = Some("access_denied");
    phone.network.send_modify(|_| {});
    settle().await;
    assert_eq!(phone.told(), ["ended access_denied"]);
    phone.node().refuses = None;
    phone.word.send_modify(|_| {});
    settle().await;
    let told = phone.limits();
    assert_eq!(told.first(), Some(&("resumed".to_owned(), true, true)));
    assert!(told.iter().all(|(_, wide, long)| *wide && *long));
    assert_eq!(phone.connections(), 1);
}

/// The app lifts a personal bot's about and skills caps, and the approval caps, only while the watch, up now, says
/// every device of the owner takes more. From the answer, during a watch, after a downgrade, with no values and after
/// the watch ended: a `true` from before never stays.
#[tokio::test(start_paused = true)]
async fn the_app_hears_what_the_owners_devices_all_take_and_never_keeps_a_stale_lift() {
    let said = |rows: &[(&str, bool, bool)]| -> Vec<(String, bool, bool)> {
        rows.iter().map(|(reason, approvals, bot)| ((*reason).to_owned(), *approvals, *bot)).collect()
    };
    // From the first answer.
    let phone = Phone::start(5, |node| node.uncapped = Some(json!({"approvals": false, "botText": true}))).await;
    assert_eq!(phone.uncapped(), said(&[("coverage", false, true)]));
    // The same again without a word: nothing.
    phone.network.send_modify(|_| {});
    settle().await;
    assert_eq!(phone.uncapped(), []);

    // During a watch: told once, and the watch goes on. A word that is not `true` is no word.
    let changed = |uncapped: Value| json!({"ev": "groups.changed", "groupId": GROUP, "reason": "uncapped", "uncapped": uncapped});
    phone.node().push(changed(json!({"approvals": true, "botText": true})));
    phone.node().push(changed(json!({"approvals": true, "botText": true})));
    settle().await;
    assert_eq!(phone.uncapped(), said(&[("uncapped", true, true)]));
    assert_eq!((phone.told(), phone.connections()), (Vec::<String>::new(), 1));
    // A device of the owner that does not take it: a downgrade, told at once.
    phone.node().push(changed(json!({"approvals": true, "botText": "yes"})));
    settle().await;
    assert_eq!(phone.uncapped(), said(&[("uncapped", true, false)]));
    // One with no values takes back what was lifted.
    phone.node().push(json!({"ev": "groups.changed", "groupId": GROUP, "reason": "uncapped"}));
    settle().await;
    assert_eq!(phone.uncapped(), said(&[("uncapped", false, false)]));
    assert_eq!(phone.connections(), 1);

    // A new answer that says no values: the lift is not kept.
    phone.node().uncapped = Some(json!({"approvals": true, "botText": true}));
    phone.network.send_modify(|_| {});
    settle().await;
    assert_eq!(phone.uncapped(), said(&[("coverage", true, true)]));
    phone.node().uncapped = Some(json!({}));
    phone.network.send_modify(|_| {});
    settle().await;
    assert_eq!(phone.uncapped(), said(&[("coverage", false, false)]));

    // A watch that ended and comes back says it again, as the app forgot it at the end.
    phone.node().uncapped = Some(json!({"approvals": true, "botText": true}));
    phone.node().refuses = Some("access_denied");
    phone.network.send_modify(|_| {});
    settle().await;
    assert_eq!(phone.told(), ["ended access_denied"]);
    phone.node().refuses = None;
    phone.word.send_modify(|_| {});
    settle().await;
    let told = phone.uncapped();
    assert_eq!(told.first(), Some(&("resumed".to_owned(), true, true)));
    assert!(told.iter().all(|(_, approvals, bot)| *approvals && *bot));
    assert_eq!(phone.connections(), 1);
}

/// The watch may begin before it is read what the owner's devices all take (mousse-spaces#292): the app hears nothing of
/// it until then, never a `false` that nobody said, and what it heard before stands while a watch begins again.
#[tokio::test(start_paused = true)]
async fn what_the_owners_devices_all_take_may_come_after_the_watch_began() {
    let row = |reason: &str, on: bool| (reason.to_owned(), on, on);
    let both = |on: bool| Some(json!({"approvals": on, "botText": on}));
    let phone = Phone::start(5, |node| {
        (node.uncapped, node.owes) = (both(true), Some(Duration::from_millis(500)));
    })
    .await;
    // Up, and what comes meanwhile is told.
    assert_eq!((phone.coverage().len(), phone.up.is_up(), phone.uncapped()), (1, true, vec![]));
    phone.sends("c1");
    settle().await;
    assert_eq!((phone.uncapped(), phone.told()), (vec![row("uncapped", true)], vec!["message c16".to_owned()]));
    // Once for each watch.
    sleep(LONG).await;
    assert_eq!((phone.uncapped(), phone.node().settled), (vec![], 1));

    // The next watch reads it anew, and tells it only when it differs.
    phone.network.send_modify(|_| {});
    sleep(LONG).await;
    assert_eq!((phone.uncapped(), phone.node().settled), (vec![], 2));
    phone.node().uncapped = both(false);
    phone.network.send_modify(|_| {});
    sleep(LONG).await;
    assert_eq!((phone.uncapped(), phone.node().settled), (vec![row("uncapped", false)], 3));

    // With private chat the app hears of the gap: it is told with it what stood before, and then the news.
    phone.node().private = true;
    phone.network.send_modify(|_| {});
    sleep(LONG).await;
    phone.node().uncapped = both(true);
    phone.network.send_modify(|_| {});
    settle().await;
    assert_eq!(phone.uncapped(), [row("resumed", false)]);
    settle().await;
    assert_eq!(phone.uncapped(), [row("uncapped", true)]);

    // A watch that ends before it was read owes nothing more: the one after it does.
    let settled = phone.node().settled;
    phone.network.send_modify(|_| {});
    settle().await;
    phone.open.send_replace(false);
    sleep(LONG).await;
    assert_eq!(phone.node().settled, settled);
    phone.open.send_replace(true);
    sleep(LONG).await;
    assert_eq!(phone.node().settled, settled + 1);
    assert_eq!(phone.connections(), 1);
}
