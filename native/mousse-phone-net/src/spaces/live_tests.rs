//! The live watch against a stand-in for a Group's node, on simulated time.
use super::{failure, live, SpacesError};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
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
    /// The newest message of each channel this member may see. Its number is the channel's place here.
    heads: BTreeMap<String, u64>,
    revision: u64,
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
    /// The places of each start that got so far.
    asked: Vec<Value>,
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
        assert_eq!(input["groupId"], json!(GROUP));
        // Every watch opts in to `limits`: the pinned client takes it.
        assert_eq!(input["limits"], json!(true));
        // And to `uncapped`, for what the owner's devices all take.
        assert_eq!(input["uncapped"], json!(true));
        self.asked.push(input["places"].clone());
        if input["revision"].as_str().is_some_and(|r| r.parse::<u64>().unwrap() > self.revision) {
            return Err(failure("reset_required"));
        }
        let ids: Vec<String> = serde_json::from_value(input["channelIds"].clone()).unwrap();
        // The one before is closed first.
        assert!(self.watching.iter().all(|(_, events)| events.is_closed()));
        let mut channels = Vec::new();
        for id in &ids {
            let head = *self.heads.get(id).ok_or_else(|| failure("access_denied"))?;
            let place = input["places"][id].as_str().map(|place| place.parse::<u64>());
            let place = place.transpose().map_err(|_| failure("invalid_request"))?;
            let mut channel = json!({"channelId": id, "place": place.unwrap_or(head).to_string(), "head": head.to_string()});
            match place {
                // Nothing of a place that an older copy of the server does not have.
                Some(place) if place > head => (channel["place"], channel["reset"]) = (json!(head.to_string()), json!(true)),
                Some(place) => {
                    for at in place + 1..=head {
                        let _ = events.send(Ok(message(id, at)));
                    }
                }
                None => {}
            }
            channels.push(channel);
        }
        self.watching.push((ids, events));
        let mut ack = json!({"groupId": GROUP, "channels": channels, "revision": self.revision.to_string()});
        if let Some(limits) = &self.limits {
            ack["limits"] = limits.clone();
        }
        if let (Some(uncapped), None) = (&self.uncapped, self.owes) {
            ack["uncapped"] = uncapped.clone();
        }
        Ok(ack)
    }
}

fn message(channel: &str, place: u64) -> Value {
    let whole = json!({"messageId": format!("m{place}"), "sequence": place.to_string(), "text": "Whole"});
    json!({
        "ev": "groups.changed", "groupId": GROUP, "channelId": channel, "reason": "messages",
        "place": place.to_string(), "clock": place.to_string(), "messages": [whole]
    })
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
    shown: watch::Sender<live::Shown>,
    up: live::Up,
    /// Whether the watch was up as each event was told, by its reason.
    up_when_told: Arc<Mutex<Vec<(String, bool)>>>,
    task: tokio::task::JoinHandle<()>,
}

fn names(count: usize) -> Vec<String> {
    (1..=count).map(|i| format!("c{i}")).collect()
}

/// These channels, and the app keeps the messages of c1 up to `kept`, empty for none.
fn shown(channels: Vec<String>, kept: &str) -> live::Shown {
    live::Shown { channels, places: HashMap::from([("c1".into(), kept.into())]) }
}

impl Phone {
    /// Nine channels at message 5, of which the app keeps c1 up to `kept`.
    async fn start(kept: &str, change: impl FnOnce(&mut Node)) -> Self {
        let mut node = Node { revision: 3, pass: true, ..Node::default() };
        node.heads = names(9).into_iter().map(|id| (id, 5)).collect();
        change(&mut node);
        let node = Arc::new(Mutex::new(node));
        let told = Arc::new(Mutex::new(Vec::new()));
        let (open, network, word) = (watch::Sender::new(true), watch::Sender::new(()), watch::Sender::new(()));
        let (session, shown) = (watch::Sender::new(()), watch::Sender::new(shown(names(9), kept)));
        let signals = live::Signals {
            open: open.subscribe(),
            network: network.subscribe(),
            session: session.subscribe(),
            word: word.subscribe(),
            shown: shown.subscribe(),
        };
        let start = {
            let node = node.clone();
            move |mut input: Value| {
                let (node, later) = (node.clone(), node.clone());
                async move {
                    sleep(Duration::from_millis(5)).await;
                    let (events, stream) = mpsc::unbounded_channel();
                    let mut node = node.lock().unwrap();
                    live::after_read(&mut input, node.known);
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
            shown,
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

    /// What the app was told since the last look, in short. Not of coverage, which every watch that begins tells of.
    fn told(&self) -> Vec<String> {
        let mut told = self.told.lock().unwrap();
        let (others, events) = std::mem::take(&mut *told).into_iter().partition(|event| event["reason"] == "coverage");
        *told = others;
        let short = events.iter().map(|event| {
            assert_eq!((&event["ev"], &event["groupId"]), (&json!("groups.changed"), &json!(GROUP)));
            let of = |key: &str| event[key].as_str().unwrap_or_default().to_owned();
            let at = of("place") + &of("revision") + &of("error");
            format!("{} {}{at}", of("reason"), of("channelId")).trim_end().to_owned()
        });
        short.collect()
    }

    /// Where the channels that the app keeps go on, each time a watch began since the last look. Leaves the rest.
    fn began(&self) -> Vec<String> {
        let mut told = self.told.lock().unwrap();
        let says = |event: &Value| event.get("channels").is_some();
        let (said, others): (Vec<_>, _) = std::mem::take(&mut *told).into_iter().partition(says);
        *told = others;
        let of = |channel: &Value| {
            let reset = if channel["reset"] == json!(true) { " reset" } else { "" };
            format!("{} {}{reset}", channel["channelId"].as_str().unwrap(), channel["place"].as_str().unwrap())
        };
        let all = |event: &Value| event["channels"].as_array().unwrap().iter().map(of).collect::<Vec<_>>().join(", ");
        said.iter().map(|event| format!("{} {}", event["reason"].as_str().unwrap(), all(event)).trim_end().to_owned()).collect()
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
    let phone = Phone::start("5", |_| {}).await;
    sleep(LONG).await;
    assert_eq!((phone.counts(), phone.connections()), ((1, 0), 1));
    phone.sends("c9");
    settle().await;
    assert_eq!(phone.told(), ["messages c96"]);
    assert_eq!(phone.counts(), (1, 0));
}

/// Each message goes to the app at once, whole and in order: the app shows it from this, and asks for nothing.
#[tokio::test(start_paused = true)]
async fn every_message_is_told_as_it_came() {
    let phone = Phone::start("5", |_| {}).await;
    phone.told.lock().unwrap().clear();
    for channel in ["c1", "c2", "c1"] {
        phone.sends(channel);
    }
    let read = json!({"ev": "groups.changed", "groupId": GROUP, "channelId": "c1", "reason": "read", "place": "8", "maxRead": "7"});
    phone.node().push(read.clone());
    sleep(Duration::from_millis(1)).await;
    let told = std::mem::take(&mut *phone.told.lock().unwrap());
    assert_eq!(told, [message("c1", 6), message("c2", 6), message("c1", 7), read]);
    // Each brought the channel to its place, also one without a message.
    phone.node().heads.insert("c1".into(), 8);
    phone.network.send_modify(|_| {});
    settle().await;
    assert_eq!((phone.began(), phone.told().len()), (vec!["coverage c1 8".to_owned()], 0));
}

/// What the app keeps goes on from its place after any gap, with what came between the two. Of the other channels it
/// keeps nothing: they begin at the newest, and the app reads their counts when it hears that a watch began.
#[tokio::test(start_paused = true)]
async fn what_came_between_two_watches_is_told_once() {
    // Two came after the app was closed, before the first watch.
    let phone = Phone::start("3", |_| {}).await;
    assert_eq!((phone.began(), phone.told()), (vec!["coverage c1 3".to_owned()], vec!["messages c14".into(), "messages c15".into()]));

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
    assert_eq!((phone.began(), phone.told()), (vec!["coverage c1 5".to_owned()], vec!["messages c16".to_owned()]));

    // Another network, and a connection that broke.
    phone.sends("c1");
    phone.network.send_modify(|_| {});
    phone.sends("c1");
    settle().await;
    assert_eq!(phone.told().last().unwrap(), "messages c18");
    phone.breaks("unavailable");
    phone.sends("c1");
    settle().await;
    assert_eq!(phone.told(), ["messages c19"]);
    // A return with nothing missed tells only that it goes on.
    phone.began();
    phone.open.send_replace(false);
    settle().await;
    phone.open.send_replace(true);
    settle().await;
    assert_eq!((phone.began(), phone.told().len(), phone.connections()), (vec!["coverage c1 9".to_owned()], 0, 1));
}

/// The app opens another channel: what it keeps of that one goes on from its own place.
#[tokio::test(start_paused = true)]
async fn the_channel_on_screen_goes_on_from_its_own_place() {
    let phone = Phone::start("5", |_| {}).await;
    phone.began();
    let keeps = |places: &[(&str, &str)]| {
        let places = places.iter().map(|(id, place)| ((*id).to_owned(), (*place).to_owned())).collect();
        phone.shown.send_replace(live::Shown { channels: names(9), places });
    };
    keeps(&[("c2", "4")]);
    settle().await;
    assert_eq!((phone.began(), phone.told()), (vec!["coverage c2 4".to_owned()], vec!["messages c25".to_owned()]));
    // It says the same again, by now with an older place than it was told: nothing starts again.
    keeps(&[("c2", "4")]);
    settle().await;
    assert_eq!((phone.counts().0, phone.began().len()), (2, 0));
    // One it keeps nothing of begins at the newest, and one it does not watch is none.
    keeps(&[("c3", ""), ("c77", "2")]);
    settle().await;
    phone.sends("c3");
    settle().await;
    assert_eq!((phone.began(), phone.told()), (vec!["coverage c3 5".to_owned()], vec!["messages c36".to_owned()]));
    assert_eq!(phone.node().asked, [json!({"c1": "5"}), json!({"c2": "4"}), json!({})]);
}

/// An older copy of the server, or a place that this build cannot read: the app reads that channel anew.
#[tokio::test(start_paused = true)]
async fn a_place_that_is_not_good_any_more_begins_anew() {
    let phone = Phone::start("9", |_| {}).await;
    assert_eq!((phone.began(), phone.told().len()), (vec!["coverage c1 5 reset".to_owned()], 0));
    let phone = Phone::start("from before", |_| {}).await;
    assert_eq!((phone.began(), phone.told().len(), phone.counts().0), (vec!["coverage c1 5".to_owned()], 0, 2));
    phone.network.send_modify(|_| {});
    settle().await;
    assert_eq!(phone.node().asked.last().unwrap(), &json!({"c1": "5"}));
    // Refused for something else: once more, and then it is told.
    let phone = Phone::start("5", |node| node.refuses = Some("invalid_request")).await;
    sleep(LONG).await;
    assert_eq!((phone.told(), phone.counts().0), (vec!["ended invalid_request".to_owned()], 2));
}

#[tokio::test(start_paused = true)]
async fn a_start_without_a_good_pass_renews_it_once() {
    let phone = Phone::start("5", |node| node.pass = false).await;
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
    phone.sends("c1");
    phone.word.send_replace(());
    settle().await;
    assert_eq!(phone.told(), ["resumed", "messages c16"]);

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
    let phone = Phone::start("5", |node| node.plus = Some("offline")).await;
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
    assert_eq!((phone.told(), phone.connections()), (vec!["resumed".to_owned(), "messages c16".to_owned()], 1));
}

/// The app reads the Group while the watch starts. What changed since is told.
#[tokio::test(start_paused = true)]
async fn a_group_read_while_the_watch_starts_is_where_it_begins() {
    let mut input = json!({"channelIds": ["c1"]});
    live::after_read(&mut input, Some(7));
    live::after_read(&mut input, Some(8));
    assert_eq!(input["revision"], json!("7"));

    // The Group changed after the app read it, before the first watch.
    let phone = Phone::start("5", |node| node.known = Some(2)).await;
    assert_eq!(phone.told(), ["revision 3"]);
    let phone = Phone::start("5", |node| node.known = Some(3)).await;
    assert_eq!(phone.told().len(), 0);
}

#[tokio::test(start_paused = true)]
async fn a_pass_is_renewed_while_messages_go_on() {
    let phone = Phone::start("5", |node| node.takes = Duration::from_secs(4)).await;
    phone.node().push(json!({"ev": "pass.needed", "purpose": "open", "groupId": GROUP}));
    settle().await;
    phone.sends("c9");
    settle().await;
    assert_eq!((phone.told(), phone.counts()), (vec!["messages c96".to_owned()], (1, 1)));
    sleep(LONG).await;
    assert_eq!((phone.counts(), phone.connections()), ((1, 1), 1));
}

#[tokio::test(start_paused = true)]
async fn removed_access_is_told_and_waits_for_a_word() {
    let phone = Phone::start("5", |_| {}).await;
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
    phone.shown.send_replace(shown(names(9), "5"));
    settle().await;
    assert_eq!((phone.told().len(), phone.counts()), (0, (4, 0)));
    phone.node().refuses = None;
    phone.word.send_replace(());
    settle().await;
    assert_eq!((phone.told(), phone.connections()), (vec!["resumed".to_owned()], 1));
}

#[tokio::test(start_paused = true)]
async fn a_lost_connection_is_tried_again_less_and_less_often() {
    let phone = Phone::start("5", |_| {}).await;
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
    assert_eq!((phone.told(), phone.counts().0), (vec!["resumed".to_owned(), "messages c16".to_owned()], starts + 1));
}

#[tokio::test(start_paused = true)]
async fn a_server_that_needs_an_update_is_asked_again_ever_more_rarely() {
    let phone = Phone::start("5", |node| node.refuses = Some("server_update_required")).await;
    assert_eq!(phone.told(), ["ended server_update_required"]);
    sleep(Duration::from_secs(60 * 60)).await;
    let starts = phone.counts().0;
    assert!((18..25).contains(&starts), "{starts}");
    // It restarts with the update: from then on as for any lost connection.
    phone.node().refuses = Some("unavailable");
    sleep(Duration::from_secs(5 * 60)).await;
    phone.node().refuses = None;
    sleep(Duration::from_secs(31)).await;
    assert_eq!(phone.told(), ["resumed"]);
}

#[tokio::test(start_paused = true)]
async fn a_revision_that_moved_meanwhile_is_told() {
    let phone = Phone::start("5", |_| {}).await;
    phone.open.send_replace(false);
    settle().await;
    phone.node().revision = 4;
    phone.open.send_replace(true);
    settle().await;
    assert_eq!(phone.told(), ["revision 4"]);

    // The node went back, as after a restored copy: everything of the Group is read again, and the messages too.
    phone.open.send_replace(false);
    settle().await;
    phone.began();
    phone.node().revision = 1;
    phone.node().heads.insert("c1".into(), 2);
    phone.open.send_replace(true);
    settle().await;
    assert_eq!((phone.began(), phone.connections()), (vec!["resumed c1 2 reset".to_owned()], 1));
    phone.sends("c1");
    settle().await;
    assert_eq!(phone.told(), ["messages c13"]);

    // The start after that is cut short: the app is still told.
    phone.node().revision = 0;
    phone.network.send_modify(|_| {});
    sleep(Duration::from_millis(7)).await;
    assert_eq!(phone.connections(), 0);
    phone.network.send_modify(|_| {});
    settle().await;
    assert_eq!((phone.told(), phone.connections()), (vec!["resumed".to_owned()], 1));

    // Also when the app read a newer one than the node has, at the first start.
    let phone = Phone::start("5", |node| node.known = Some(9)).await;
    assert_eq!((phone.told(), phone.connections()), (vec!["resumed".to_owned()], 1));
}

#[tokio::test(start_paused = true)]
async fn channels_that_come_or_go_change_the_watch() {
    let phone = Phone::start("5", |_| {}).await;
    phone.node().heads.insert("c10".into(), 0);
    phone.node().revision = 4;
    phone.node().push(json!({"ev": "groups.changed", "groupId": GROUP, "reason": "revision", "revision": "4", "channelsAdded": ["c10"]}));
    settle().await;
    phone.sends("c10");
    settle().await;
    assert_eq!(phone.told(), ["revision 4", "messages c101"]);
    let starts = phone.counts().0;
    assert_eq!((starts, phone.connections()), (2, 1));
    // The app read the same list again: nothing to change.
    phone.shown.send_replace(shown(names(10), "5"));
    settle().await;
    assert_eq!(phone.counts().0, starts);

    // A channel this member lost while away refuses the whole watch, until
    // the app has read which ones are left.
    phone.open.send_replace(false);
    settle().await;
    phone.began();
    phone.node().heads.remove("c1");
    phone.open.send_replace(true);
    settle().await;
    assert_eq!((phone.told(), phone.connections()), (vec!["ended access_denied".to_owned()], 0));
    phone.shown.send_replace(shown(names(10).split_off(1), "5"));
    settle().await;
    assert_eq!((phone.began(), phone.connections()), (vec!["resumed".to_owned()], 1));
}

#[tokio::test(start_paused = true)]
async fn a_group_that_changes_while_the_watch_begins_is_read_again() {
    // It never holds still: no busy loop, and it goes on once it does.
    let phone = Phone::start("5", |node| node.stale = 6).await;
    assert!(phone.counts().0 <= 2);
    sleep(LONG).await;
    assert_eq!((phone.counts().0, phone.connections()), (7, 1));
}

#[tokio::test(start_paused = true)]
async fn the_end_of_the_session_ends_the_watch() {
    for refused in [None, Some("access_denied"), Some("unavailable")] {
        let mut phone = Phone::start("5", |node| node.refuses = refused).await;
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
    let phone = Phone::start("5", |node| {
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
    let phone = Phone::start("5", |node| node.private = true).await;
    let rights = json!({"ev": "groups.changed", "groupId": GROUP, "watchId": "w1", "reason": "permissions", "what": "rights"});
    let other = json!({"ev": "groups.changed", "groupId": GROUP, "watchId": "w1", "reason": "permissions", "what": "features"});
    phone.node().push(rights.clone());
    phone.node().push(other.clone());
    phone.sends("c1");
    settle().await;
    let told: Vec<Value> = std::mem::take(&mut *phone.told.lock().unwrap());
    let told: Vec<&Value> = told
        .iter()
        .filter(|event| event["reason"] != "coverage")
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
    let phone = Phone::start("5", |_| {}).await;
    phone.told.lock().unwrap().clear();
    let rights = json!({"ev": "groups.changed", "groupId": GROUP, "watchId": "w1", "reason": "permissions", "what": "rights"});
    let private = json!({"ev": "groups.changed", "groupId": GROUP, "watchId": "w1", "reason": "permissions", "what": "private"});
    let features = json!({"ev": "groups.changed", "groupId": GROUP, "watchId": "w1", "reason": "permissions", "what": "features"});
    // One before it waits for the others of its kind.
    phone.node().push(features.clone());
    phone.node().push(rights.clone());
    phone.node().push(private.clone());
    phone.node().push(features.clone());
    sleep(Duration::from_millis(10)).await;
    assert_eq!(*phone.told.lock().unwrap(), [rights.clone(), private.clone()]);
    settle().await;
    assert_eq!(*phone.told.lock().unwrap(), [rights, private, features]);
}

/// Only in a Group with private chat does the app hear of a gap that the
/// watch starts again from at once: elsewhere it goes on as it always did.
#[tokio::test(start_paused = true)]
async fn only_a_group_with_private_chat_is_told_of_each_gap() {
    for private in [false, true] {
        let phone = Phone::start("5", |node| node.private = private).await;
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

/// The app lifts its caps for a Group only while its watch says the server takes more. Each new watch says it, also one
/// that starts again without a word, and so does the server when it changes during a watch.
#[tokio::test(start_paused = true)]
async fn the_app_hears_what_the_server_takes_past_the_old_caps() {
    let said = |pairs: &[(&str, bool, bool)]| -> Vec<(String, bool, bool)> {
        pairs.iter().map(|(reason, wide, long)| ((*reason).to_owned(), *wide, *long)).collect()
    };
    // A server that says neither.
    let phone = Phone::start("5", |_| {}).await;
    assert_eq!(phone.limits(), said(&[("coverage", false, false)]));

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
    let phone = Phone::start("5", |node| node.uncapped = Some(json!({"approvals": false, "botText": true}))).await;
    assert_eq!(phone.uncapped(), said(&[("coverage", false, true)]));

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
    let phone = Phone::start("5", |node| {
        (node.uncapped, node.owes) = (both(true), Some(Duration::from_millis(500)));
    })
    .await;
    // Up, and what comes meanwhile is told.
    assert_eq!((phone.began().len(), phone.up.is_up(), phone.uncapped()), (1, true, vec![]));
    phone.sends("c1");
    settle().await;
    assert_eq!((phone.uncapped(), phone.told()), (vec![row("uncapped", true)], vec!["messages c16".to_owned()]));
    // Once for each watch.
    sleep(LONG).await;
    assert_eq!((phone.uncapped(), phone.node().settled), (vec![], 1));

    // The next watch says what stood before, reads it anew, and tells it only when it differs.
    phone.network.send_modify(|_| {});
    sleep(LONG).await;
    assert_eq!((phone.uncapped(), phone.node().settled), (vec![row("coverage", true)], 2));
    phone.node().uncapped = both(false);
    phone.network.send_modify(|_| {});
    sleep(LONG).await;
    assert_eq!((phone.uncapped(), phone.node().settled), (vec![row("coverage", true), row("uncapped", false)], 3));

    // With private chat the app hears of the gap: it is told with it what stood before, and then the news.
    phone.node().private = true;
    phone.network.send_modify(|_| {});
    sleep(LONG).await;
    phone.uncapped();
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
