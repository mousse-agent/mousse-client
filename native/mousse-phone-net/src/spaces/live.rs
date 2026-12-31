//! The live watch of one open Group. It never ends without a word: it goes on
//! from the last message, revision and read mark it had, or tells the app why
//! it cannot. Only a lost connection is tried again after a wait. In a Group
//! with private chat, every gap, also one it starts again from at once, is
//! told: `ended`, then `resumed`.
use super::SpacesError;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    future::Future,
    pin::pin,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use tokio::{
    sync::watch,
    time::{sleep, sleep_until, Duration, Instant},
};

/// Changes that come this close together are told as one for each channel.
const TOGETHER: Duration = Duration::from_millis(100);
const FIRST_WAIT: Duration = Duration::from_secs(1);
const LAST_WAIT: Duration = Duration::from_secs(30);
/// A connection that lasted this long was a good one: start anew at once.
const GOOD: Duration = Duration::from_secs(10);

/// Why a watch that was up starts again without an error: the app went away or
/// came back, the network or the channels changed.
pub(crate) const RESTARTING: &str = "restarting";

/// Whether the watch of a Group is up: a server answered it on this session,
/// and nothing ended it since. The app is told `ended` before it goes down,
/// and `resumed` or `coverage` once it is up.
#[derive(Clone, Default)]
pub(crate) struct Up(Arc<AtomicBool>);

impl Up {
    pub(crate) fn is_up(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    pub(crate) fn force(&self, up: bool) {
        self.set(up);
    }

    fn set(&self, up: bool) {
        self.0.store(up, Ordering::SeqCst);
    }
}

/// Down with the watch, however it ends, also when its task is aborted.
struct Down(Up);

impl Drop for Down {
    fn drop(&mut self) {
        self.0.set(false);
    }
}

/// An open watch. Dropping it closes its connection.
pub(crate) trait Live: Send {
    /// The next event. An error ends the watch.
    fn next(&mut self) -> impl Future<Output = Result<Value, SpacesError>> + Send;
    /// Private chat is on in the Group: the server said so, and it is not fenced.
    fn private(&self) -> bool;
}

impl Live for mousse_spaces_client::Watch {
    async fn next(&mut self) -> Result<Value, SpacesError> {
        Ok(mousse_spaces_client::Watch::next(self).await?)
    }

    fn private(&self) -> bool {
        mousse_spaces_client::Watch::private(self)
    }
}

/// What wakes the watch, and what ends it.
pub(crate) struct Signals {
    /// The app is in front.
    pub(crate) open: watch::Receiver<bool>,
    /// The phone is on another network: the connection may be dead.
    pub(crate) network: watch::Receiver<()>,
    /// Its sender lives as long as the session.
    pub(crate) session: watch::Receiver<()>,
    /// Plus told of the account's Groups: a refusal may be over.
    pub(crate) word: watch::Receiver<()>,
    /// The channels the app shows, the one on screen first.
    pub(crate) channels: watch::Receiver<Vec<String>>,
}

/// Up to where the app was told.
#[derive(Default)]
struct Place {
    /// In the order they are asked for: an older server takes only the first.
    channels: Vec<String>,
    /// Those of them that the server does not watch, as it said last.
    not_live: BTreeSet<String>,
    /// An older server does not say how far each channel was read.
    reads_unknown: bool,
    /// What the server takes past the old wire caps, as its watch said last (mousse-spaces#152).
    limits: Limits,
    /// What the owner's devices all take past the old caps, as its watch said last (mousse-spaces#155). None until one
    /// said it: that may come some time after the watch began (mousse-spaces#292), and is no "they do not".
    uncapped: Option<Uncapped>,
    seen: BTreeMap<String, u64>,
    read: BTreeMap<String, u64>,
    revision: Option<u64>,
    /// The server did not know the place, and the app was not told yet.
    reset: bool,
}

/// A watch's `limits`: `unbounded` (`unbounded-v1`: counts such as mentions) and `longBody` (`long-body-v1`:
/// messages over 16 KiB). Only `true` counts: a missing word is an older server.
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
pub(crate) struct Limits {
    unbounded: bool,
    long_body: bool,
}

impl Limits {
    fn of(said: &Value) -> Self {
        Self {
            unbounded: said["unbounded"] == json!(true),
            long_body: said["longBody"] == json!(true),
        }
    }

    fn told(self) -> Value {
        json!({"unbounded": self.unbounded, "longBody": self.long_body})
    }
}

/// A watch's `uncapped`: `approvals` and `botText`, each `true` only while every enrolled device of the owner
/// announced `approvals-uncapped` or `bot-text-uncapped`. Only `true` counts: a missing word holds the old caps.
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
pub(crate) struct Uncapped {
    approvals: bool,
    bot_text: bool,
}

impl Uncapped {
    fn of(said: &Value) -> Self {
        Self {
            approvals: said["approvals"] == json!(true),
            bot_text: said["botText"] == json!(true),
        }
    }

    fn told(self) -> Value {
        json!({"approvals": self.approvals, "botText": self.bot_text})
    }
}

fn number(value: &Value) -> Option<u64> {
    value.as_str()?.parse().ok()
}

impl Place {
    fn show(&mut self, channels: &[String]) {
        self.channels.clear();
        for id in channels {
            if !self.channels.contains(id) {
                self.channels.push(id.clone());
            }
        }
        self.seen.retain(|id, _| self.channels.contains(id));
        self.read.retain(|id, _| self.channels.contains(id));
    }

    /// Whether these are the same channels, in any order.
    fn shows(&self, channels: &[String]) -> bool {
        let set = |ids: &[String]| ids.iter().cloned().collect::<BTreeSet<_>>();
        set(channels) == set(&self.channels)
    }

    fn forget(&mut self) {
        self.seen.clear();
        self.read.clear();
        self.revision = None;
        self.reset = true;
    }

    fn input(&self, group: &str) -> Value {
        let text = |marks: &BTreeMap<String, u64>| -> Value {
            let marks = marks.iter().map(|(id, at)| (id.clone(), json!(at.to_string())));
            Value::Object(marks.collect())
        };
        let mut input = json!({
            // `limits`: the answer and the watch's events say what the server takes past the old caps. Only the
            // client pinned with it takes the field: an older one refuses the whole watch.
            "groupId": group, "channelIds": self.channels, "readSync": true, "resume": true, "limits": true,
            "cursors": text(&self.seen), "readMarks": text(&self.read),
        });
        // `uncapped`, for what the owner's devices all take: only of a client that lists `groups.uncapped`.
        if super::opts_uncapped(&mousse_spaces_client::CAPABILITIES) {
            input["uncapped"] = json!(true);
        }
        // `reactions`: without it the watch says nothing of them.
        if super::opts_reactions(&mousse_spaces_client::CAPABILITIES) {
            input["reactions"] = json!(true);
        }
        if let Some(revision) = self.revision {
            input["revision"] = json!(revision.to_string());
        }
        input
    }

    /// The watch asked for with `input` is up. Messages after its cursors come as events. A revision or
    /// a read mark that moved meanwhile is only in this answer: the changes to
    /// tell the app of.
    fn started(&mut self, input: &Value, ack: &Value) -> Vec<Value> {
        let ids = ack["notLive"]["channelIds"].as_array().into_iter().flatten();
        self.not_live = ids.filter_map(|id| Some(id.as_str()?.to_owned())).collect();
        self.limits = Limits::of(&ack["limits"]);
        // Without the word it is read later: until then what was said before stands.
        if let Some(said) = ack.get("uncapped") {
            self.uncapped = Some(Uncapped::of(said));
        }
        self.reads_unknown = false;
        let mut moved = Vec::new();
        for channel in ack["channels"].as_array().into_iter().flatten() {
            let Some(id) = channel["channelId"].as_str() else {
                continue;
            };
            if let Some(head) = number(&input["cursors"][id]).or(number(&channel["head"])) {
                self.seen.entry(id.into()).or_insert(head);
            }
            if let Some(read) = number(&channel["maxRead"]) {
                if self.read.insert(id.into(), read).is_some_and(|before| before != read) {
                    moved.push(json!({"reason": "read", "channelId": id, "maxRead": read.to_string()}));
                }
            } else {
                self.reads_unknown = true;
            }
        }
        if let Some(revision) = number(&ack["revision"]) {
            let before = number(&input["revision"]);
            self.revision = Some(revision);
            if before.is_some_and(|before| before != revision) {
                moved.push(json!({"reason": "revision", "revision": revision.to_string()}));
            }
        }
        moved
    }

    /// What the watch that began says of itself, for the app.
    fn tells(&self, reason: &str) -> Value {
        let mut said = json!({"reason": reason, "limits": self.limits.told()});
        if let Some(uncapped) = self.uncapped {
            said["uncapped"] = uncapped.told();
        }
        said
    }

    /// The owner's devices changed what they take, or it was read by now. One that says no values holds the old caps.
    /// What to tell the app, which was `told` this before.
    fn takes(&mut self, group: &str, event: &Value, told: &mut Option<Uncapped>) -> Option<Value> {
        let now = Uncapped::of(&event["uncapped"]);
        self.uncapped = Some(now);
        (told.replace(now) != Some(now))
            .then(|| json!({"ev": "groups.changed", "groupId": group, "reason": "uncapped", "uncapped": now.told()}))
    }

    /// Note an event. True when channels came that the watch does not have.
    fn heard(&mut self, event: &Value) -> bool {
        let channel = event["channelId"].as_str().unwrap_or_default().to_owned();
        match event["reason"].as_str() {
            Some("message") => self.seen.extend(number(&event["head"]).map(|at| (channel, at))),
            Some("reset") => self.seen.extend(number(&event["floor"]).map(|at| (channel, at))),
            Some("read") => self.read.extend(number(&event["maxRead"]).map(|at| (channel, at))),
            Some("revision") => {
                self.revision = number(&event["revision"]).or(self.revision);
                let ids = |key: &str| -> Vec<String> {
                    let ids = event[key].as_array().into_iter().flatten();
                    ids.filter_map(|id| Some(id.as_str()?.to_owned())).collect()
                };
                for id in ids("channelsRemoved") {
                    self.channels.retain(|channel| *channel != id);
                    self.seen.remove(&id);
                    self.read.remove(&id);
                }
                let before = self.channels.len();
                for id in ids("channelsAdded") {
                    if !self.channels.contains(&id) {
                        self.channels.push(id);
                    }
                }
                return self.channels.len() > before;
            }
            _ => {}
        }
        false
    }
}

/// Begin where the app is: at the `revision` of the Group it has read, and in
/// each channel that has no cursor yet after the newest message it has read.
/// Call it while nothing of the Group can be read, right before the watch
/// starts: what changes between the two is then told of.
pub(crate) fn after_opened(input: &mut Value, revision: Option<u64>, opened: impl Fn(&str) -> Option<u64>) {
    if input["cursors"].is_null() {
        return;
    }
    if let (true, Some(at)) = (input["revision"].is_null(), revision) {
        input["revision"] = json!(at.to_string());
    }
    let ids = input["channelIds"].as_array().cloned().unwrap_or_default();
    for id in ids.iter().filter_map(Value::as_str) {
        if let (true, Some(at)) = (input["cursors"][id].is_null(), opened(id)) {
            input["cursors"][id] = json!(at.to_string());
        }
    }
}

/// A change of rights, or one that ends what private chat was allowed: told
/// at once, never held with others.
fn revokes(event: &Value) -> bool {
    let rights = event["reason"] == "permissions" && event["what"] == "rights";
    let private = event["what"] == "private" && event.get("channelId").is_none();
    rights || private
}

/// Nobody refused: the connection, or the way to Plus, was lost, or the Group
/// changed while the watch began, and a new start reads it again.
fn lost(error: &SpacesError) -> bool {
    let SpacesError::Failed { code } = error;
    matches!(code.as_str(), "unavailable" | "offline" | "busy" | "stale_revision")
}

fn is(error: &SpacesError, wanted: &str) -> bool {
    let SpacesError::Failed { code } = error;
    code == wanted
}

/// Start from `place`, with one renewed pass at the most. Gives what changed
/// meanwhile. `resumed` when the server no longer knew the place, so that the
/// app must read everything again.
async fn begin<W, O, S, R>(
    group: &str,
    place: &mut Place,
    start: &mut impl FnMut(Value) -> S,
    renew: &mut impl FnMut() -> R,
) -> Result<(W, O, Vec<Value>), SpacesError>
where
    S: Future<Output = Result<(Value, Value, W, O), SpacesError>>,
    R: Future<Output = Result<(), SpacesError>>,
{
    let mut renewed = false;
    loop {
        let mut input = place.input(group);
        if place.reset {
            // From the newest there is: what was read before may be ahead of it.
            input["cursors"] = Value::Null;
        }
        match start(input).await {
            Ok((input, ack, live, owed)) => {
                let mut moved = place.started(&input, &ack);
                if std::mem::take(&mut place.reset) {
                    moved = vec![json!({"reason": "resumed"})];
                }
                return Ok((live, owed, moved));
            }
            Err(error) if is(&error, "pass_required") && !renewed => {
                renewed = true;
                renew().await?;
            }
            Err(error) if is(&error, "reset_required") && !place.reset => {
                place.forget();
            }
            Err(error) => return Err(error),
        }
    }
}

/// Watch `group` for one session while the app is in front. `start` opens a
/// watch and gives the input it used, the answer, the watch, and what is still
/// to do for it: that runs only while the watch is up, and gives what it then
/// says of `uncapped`, if anything. `renew` asks Plus for a pass once, and
/// `tell` hands an event to the app. `up` says whether the watch is up.
pub(crate) async fn keep<W, O, S, R>(
    group: String,
    up: Up,
    mut signals: Signals,
    mut start: impl FnMut(Value) -> S,
    mut renew: impl FnMut() -> R,
    mut tell: impl FnMut(Value),
) where
    W: Live,
    O: Future<Output = Option<Value>>,
    S: Future<Output = Result<(Value, Value, W, O), SpacesError>>,
    R: Future<Output = Result<(), SpacesError>>,
{
    let down = Down(up);
    let mut place = Place::default();
    let mut wait = Duration::ZERO;
    // Why the watch ended, as the app was told.
    let mut ended: Option<String> = None;
    // The channels that are not live, as the app was told.
    let mut not_live: Option<BTreeSet<String>> = None;
    // What the server takes past the old caps, as the app was told.
    let mut limits: Option<Limits> = None;
    // What the owner's devices all take past the old caps, as the app was told.
    let mut uncapped: Option<Uncapped> = None;
    place.show(&signals.channels.borrow_and_update());
    'watch: loop {
        tokio::select! {
            open = signals.open.wait_for(|open| *open) => if open.is_err() { return },
            _ = signals.session.changed() => return,
        }
        signals.network.mark_unchanged();
        signals.word.mark_unchanged();
        if signals.channels.has_changed().unwrap_or(false) {
            place.show(&signals.channels.borrow_and_update());
        }
        let begun = tokio::select! {
            begun = begin(&group, &mut place, &mut start, &mut renew) => begun,
            _ = signals.open.changed() => continue,
            _ = signals.network.changed() => continue,
            _ = signals.session.changed() => return,
        };
        // Whether to try again without a word from Plus or the person.
        let (error, again) = match begun {
            Ok((mut live, owed, mut moved)) => {
                let up = Instant::now();
                let private = live.private();
                // Before the app hears of it, so what it then asks is allowed.
                down.0.set(true);
                if ended.take().is_some() {
                    // The app forgot what the watch said when it ended.
                    moved = vec![place.tells("resumed")];
                    limits = Some(place.limits);
                    uncapped = place.uncapped;
                }
                // Also when a read elsewhere may have been missed: the app then reads the counts. And when the server
                // was updated, or went back to an older one, while the watch started again without a word.
                let other = limits != Some(place.limits) || uncapped != place.uncapped;
                if place.reads_unknown || not_live.as_ref() != Some(&place.not_live) || other {
                    let mut coverage = place.tells("coverage");
                    coverage["notLive"] = json!(place.not_live);
                    moved.push(coverage);
                    not_live = Some(place.not_live.clone());
                    limits = Some(place.limits);
                    uncapped = place.uncapped;
                }
                // Nothing says which reactions changed while no watch ran: the app reads those it shows again.
                if super::opts_reactions(&mousse_spaces_client::CAPABILITIES) {
                    moved.push(json!({"reason": "reaction"}));
                }
                for mut change in moved {
                    change["ev"] = json!("groups.changed");
                    change["groupId"] = json!(group);
                    tell(change);
                }
                // The newest of each kind: by reason, channel and what changed:
                // for one of the whole Group such as `permissions` its `what`,
                // for a reaction its message, since each has its own.
                let mut held: BTreeMap<(String, String, String), Value> = BTreeMap::new();
                let mut due = up;
                let mut renewing = pin!(None);
                // Ends with the watch: the next one owes it again.
                let mut owed = pin!(Some(owed));
                let end = 'live: loop {
                    let mut next = pin!(live.next());
                    // One `next` runs to its end: it may be renewing the connection.
                    let event = loop {
                        tokio::select! {
                            event = &mut next => break event,
                            () = sleep_until(due), if !held.is_empty() => {
                                std::mem::take(&mut held).into_values().for_each(&mut tell);
                            }
                            // Without a new pass the connection ends, and the next start asks again.
                            _ = async { renewing.as_mut().as_pin_mut().unwrap().await }, if renewing.is_some() => {
                                renewing.set(None);
                            }
                            said = async { owed.as_mut().as_pin_mut().unwrap().await }, if owed.is_some() => {
                                owed.set(None);
                                said.and_then(|said| place.takes(&group, &said, &mut uncapped)).into_iter().for_each(&mut tell);
                            }
                            changed = signals.channels.changed() => {
                                let shown = signals.channels.borrow_and_update().clone();
                                // One that is not live has to take the place of another.
                                let first = shown.first().is_some_and(|id| place.not_live.contains(id));
                                let anew = changed.is_err() || first || !place.shows(&shown);
                                place.show(&shown);
                                if anew {
                                    break 'live None;
                                }
                            }
                            _ = signals.open.changed() => break 'live None,
                            _ = signals.network.changed() => break 'live None,
                            _ = signals.session.changed() => return,
                        }
                    };
                    let event = match event {
                        Ok(event) => event,
                        Err(error) => break Some(error),
                    };
                    if event["ev"] == "pass.needed" {
                        if renewing.is_none() {
                            renewing.set(Some(renew()));
                        }
                        continue;
                    }
                    // The server changed what it takes during the watch: told at once, and only when it differs.
                    // One that says no values takes back what was lifted, rather than keep a `true` from before.
                    if event["reason"] == "capabilities" {
                        place.limits = Limits::of(&event["limits"]);
                        if limits != Some(place.limits) {
                            tell(json!({"ev": "groups.changed", "groupId": group, "reason": "capabilities", "limits": place.limits.told()}));
                            limits = Some(place.limits);
                        }
                        continue;
                    }
                    if event["reason"] == "uncapped" {
                        place.takes(&group, &event, &mut uncapped).into_iter().for_each(&mut tell);
                        continue;
                    }
                    // What this member may do changed: the app hears of it at once.
                    if revokes(&event) {
                        tell(event);
                        continue;
                    }
                    let more = place.heard(&event);
                    if held.is_empty() {
                        due = Instant::now() + TOGETHER;
                    }
                    let of = |key: &str| event[key].as_str().unwrap_or_default().to_owned();
                    let what = if event["reason"] == "reaction" { of("messageId") } else { of("what") };
                    held.insert((of("reason"), of("channelId"), what), event);
                    if more {
                        break None;
                    }
                };
                down.0.set(false);
                // What was heard counts as told, so tell it before anything else.
                held.into_values().for_each(&mut tell);
                if up.elapsed() >= GOOD {
                    wait = Duration::ZERO;
                }
                // With private chat, a gap all the same, also when it starts again at once.
                if private {
                    let ended_now = json!({"ev": "groups.changed", "groupId": group, "reason": "ended", "error": RESTARTING});
                    tell(ended_now);
                    ended = Some(RESTARTING.into());
                }
                match end {
                    None => continue,
                    // Whatever it says: a pass that ran out reads as a denial
                    // too. The next start tells which it was.
                    Some(error) => (error, true),
                }
            }
            Err(error) => {
                let again = lost(&error);
                (error, again)
            }
        };
        // The first try after a loss is at once, and tells no more than that the
        // watch starts again. A refusal that follows a loss is news.
        let SpacesError::Failed { code } = error;
        let news = if again {
            !wait.is_zero() && ended.as_deref().is_none_or(|ended| ended == RESTARTING)
        } else {
            ended.as_ref() != Some(&code)
        };
        if news {
            tell(json!({"ev": "groups.changed", "groupId": group, "reason": "ended", "error": code}));
            ended = Some(code);
        }
        let delay = wait;
        let pause = async move {
            if again {
                sleep(delay).await;
            } else {
                std::future::pending::<()>().await;
            }
        };
        let mut pause = pin!(pause);
        loop {
            tokio::select! {
                () = &mut pause => wait = (wait * 2).clamp(FIRST_WAIT, LAST_WAIT),
                _ = signals.open.changed() => {}
                _ = signals.network.changed(), if again => {}
                _ = signals.word.changed() => {}
                changed = signals.channels.changed() => {
                    if changed.is_err() {
                        return;
                    }
                    let shown = signals.channels.borrow_and_update().clone();
                    // The same ones would be refused as before.
                    let same = place.shows(&shown);
                    place.show(&shown);
                    if same {
                        continue;
                    }
                }
                _ = signals.session.changed() => return,
            }
            continue 'watch;
        }
    }
}
