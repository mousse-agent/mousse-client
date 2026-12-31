//! The live watch of one open Group. It never ends without a word: it goes on
//! from the last place and revision it had, or tells the app why it cannot.
//! Only a lost connection is tried again after a wait, and a server that needs
//! an update: nothing else says when it has it. In a Group with private chat,
//! every gap, also one it starts again from at once, is told: `ended`, then
//! `resumed`.
use super::SpacesError;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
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

/// Changes of the Group itself that come this close together are told as one.
const TOGETHER: Duration = Duration::from_millis(100);
const FIRST_WAIT: Duration = Duration::from_secs(1);
const LAST_WAIT: Duration = Duration::from_secs(30);
/// An update of the Group's server takes its time.
const LAST_WAIT_FOR_AN_UPDATE: Duration = Duration::from_secs(5 * 60);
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
    pub(crate) shown: watch::Receiver<Shown>,
}

/// What the app watches in a Group.
#[derive(Clone, Default)]
pub(crate) struct Shown {
    pub(crate) channels: Vec<String>,
    /// The channels whose messages it keeps, each with the last place it has.
    /// Empty for one that starts now.
    pub(crate) places: HashMap<String, String>,
}

/// Up to where the app was told.
#[derive(Default)]
struct Place {
    channels: Vec<String>,
    /// The channels whose messages the app keeps, and how far it was told of
    /// each. The others start now each time: the app reads their counts then.
    kept: BTreeMap<String, Option<String>>,
    /// What the watch said of these as it began last.
    begun: Vec<Value>,
    /// What the server takes past the old wire caps, as its watch said last (mousse-spaces#152).
    limits: Limits,
    /// What the owner's devices all take past the old caps, as its watch said last (mousse-spaces#155). None until one
    /// said it: that may come some time after the watch began (mousse-spaces#292), and is no "they do not".
    uncapped: Option<Uncapped>,
    revision: Option<u64>,
    /// The server did not know the revision, and the app was not told yet.
    anew: bool,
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
    fn show(&mut self, shown: &Shown) {
        self.channels.clear();
        for id in &shown.channels {
            if !self.channels.contains(id) {
                self.channels.push(id.clone());
            }
        }
        let mut before = std::mem::take(&mut self.kept);
        for (id, place) in &shown.places {
            if self.channels.contains(id) {
                // What it was told since is further than what it gives.
                let told = before.remove(id).flatten();
                let given = Some(place.clone()).filter(|place| !place.is_empty());
                self.kept.insert(id.clone(), told.or(given));
            }
        }
    }

    /// Whether these are the same channels, in any order, and the watch says how far each has come that the app keeps.
    fn shows(&self, shown: &Shown) -> bool {
        let set = |ids: &[String]| ids.iter().cloned().collect::<BTreeSet<_>>();
        set(&shown.channels) == set(&self.channels) && shown.places.keys().all(|id| self.kept.contains_key(id))
    }

    fn input(&self, group: &str) -> Value {
        let places: BTreeMap<_, _> = self.kept.iter().filter_map(|(id, place)| Some((id, place.as_ref()?))).collect();
        let mut input = json!({
            // `limits`: the answer and the watch's events say what the server takes past the old caps.
            "groupId": group, "channelIds": self.channels, "places": places, "limits": true,
        });
        // `uncapped`, for what the owner's devices all take: only of a client that lists `groups.uncapped`.
        if super::opts_uncapped(&mousse_spaces_client::CAPABILITIES) {
            input["uncapped"] = json!(true);
        }
        // Null also where the app has read one, when the server did not know it.
        if self.revision.is_some() || self.anew {
            input["revision"] = json!(self.revision.map(|revision| revision.to_string()));
        }
        input
    }

    /// The watch asked for with `input` is up. What changed since its places comes as events. A revision that moved
    /// meanwhile is only in this answer: the change to tell the app of.
    fn started(&mut self, input: &Value, ack: &Value) -> Option<Value> {
        self.limits = Limits::of(&ack["limits"]);
        // Without the word it is read later: until then what was said before stands.
        if let Some(said) = ack.get("uncapped") {
            self.uncapped = Some(Uncapped::of(said));
        }
        self.begun.clear();
        for channel in ack["channels"].as_array().into_iter().flatten() {
            let id = channel["channelId"].as_str().unwrap_or_default();
            if let Some(place) = self.kept.get_mut(id) {
                *place = channel["place"].as_str().map(str::to_owned);
                self.begun.push(channel.clone());
            }
        }
        let revision = number(&ack["revision"])?;
        let before = number(&input["revision"]);
        self.revision = Some(revision);
        before
            .is_some_and(|before| before != revision)
            .then(|| json!({"reason": "revision", "revision": revision.to_string()}))
    }

    /// What the watch that began says of itself, for the app. In `channels`, those whose messages it keeps: each goes on
    /// from `place`, and one with `reset` is read anew.
    fn tells(&self, reason: &str) -> Value {
        let mut said = json!({"reason": reason, "channels": self.begun, "limits": self.limits.told()});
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

    /// Note a change of the Group. True when channels came that the watch does not have.
    fn changed(&mut self, event: &Value) -> bool {
        if event["reason"] != "revision" {
            return false;
        }
        self.revision = number(&event["revision"]).or(self.revision);
        let ids = |key: &str| -> Vec<String> {
            let ids = event[key].as_array().into_iter().flatten();
            ids.filter_map(|id| Some(id.as_str()?.to_owned())).collect()
        };
        for id in ids("channelsRemoved") {
            self.channels.retain(|channel| *channel != id);
            self.kept.remove(&id);
        }
        let before = self.channels.len();
        for id in ids("channelsAdded") {
            if !self.channels.contains(&id) {
                self.channels.push(id);
            }
        }
        self.channels.len() > before
    }

    /// Messages, or how far they were read or are kept: told at once and in order, each with the `place` it brings the
    /// channel to. False for a change of the Group.
    fn moves(&mut self, event: &Value) -> bool {
        let Some(at) = event["place"].as_str() else {
            return false;
        };
        if let Some(place) = event["channelId"].as_str().and_then(|id| self.kept.get_mut(id)) {
            *place = Some(at.to_owned());
        }
        true
    }
}

/// Begin at the `revision` of the Group that the app has read, if the watch has none yet. Call it while nothing of the
/// Group can be read, right before the watch starts: what changes between the two is then told of.
pub(crate) fn after_read(input: &mut Value, revision: Option<u64>) {
    if let (None, Some(at)) = (input.get("revision"), revision) {
        input["revision"] = json!(at.to_string());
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

/// Start from `place`, with one renewed pass at the most. Gives the revision
/// when that changed meanwhile. `anew` in `place` when the server no longer
/// knew it, so that the app must read everything of the Group again.
async fn begin<W, O, S, R>(
    group: &str,
    place: &mut Place,
    start: &mut impl FnMut(Value) -> S,
    renew: &mut impl FnMut() -> R,
) -> Result<(W, O, Option<Value>), SpacesError>
where
    S: Future<Output = Result<(Value, Value, W, O), SpacesError>>,
    R: Future<Output = Result<(), SpacesError>>,
{
    let mut renewed = false;
    loop {
        match start(place.input(group)).await {
            Ok((input, ack, live, owed)) => {
                let moved = place.started(&input, &ack);
                return Ok((live, owed, moved));
            }
            Err(error) if is(&error, "pass_required") && !renewed => {
                renewed = true;
                renew().await?;
            }
            Err(error) if is(&error, "reset_required") && !place.anew => {
                place.revision = None;
                place.anew = true;
            }
            // A place that an earlier build kept and this one can't read: the app reads the channel again.
            Err(error) if is(&error, "invalid_request") && place.kept.values().any(Option::is_some) => {
                place.kept.values_mut().for_each(|place| *place = None);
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
    place.show(&signals.shown.borrow_and_update());
    'watch: loop {
        tokio::select! {
            open = signals.open.wait_for(|open| *open) => if open.is_err() { return },
            _ = signals.session.changed() => return,
        }
        signals.network.mark_unchanged();
        signals.word.mark_unchanged();
        if signals.shown.has_changed().unwrap_or(false) {
            place.show(&signals.shown.borrow_and_update());
        }
        let begun = tokio::select! {
            begun = begin(&group, &mut place, &mut start, &mut renew) => begun,
            _ = signals.open.changed() => continue,
            _ = signals.network.changed() => continue,
            _ = signals.session.changed() => return,
        };
        // Whether to try again without a word from Plus or the person.
        let (error, again) = match begun {
            Ok((mut live, owed, moved)) => {
                let up = Instant::now();
                let private = live.private();
                // Before the app hears of it, so what it then asks is allowed.
                down.0.set(true);
                // What the server, and what the owner's devices all take past the old caps, as the app was told.
                let mut limits = place.limits;
                let mut uncapped = place.uncapped;
                // The app reads everything of the Group again then, also what it forgot when the watch ended.
                let anew = ended.take().is_some() | std::mem::take(&mut place.anew);
                let began = place.tells(if anew { "resumed" } else { "coverage" });
                for mut change in moved.filter(|_| !anew).into_iter().chain([began]) {
                    change["ev"] = json!("groups.changed");
                    change["groupId"] = json!(group);
                    tell(change);
                }
                // The newest of each kind of change of the Group: by reason,
                // channel and, as for `permissions`, its `what`.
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
                            changed = signals.shown.changed() => {
                                let shown = signals.shown.borrow_and_update().clone();
                                let anew = changed.is_err() || !place.shows(&shown);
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
                        if limits != place.limits {
                            tell(json!({"ev": "groups.changed", "groupId": group, "reason": "capabilities", "limits": place.limits.told()}));
                            limits = place.limits;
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
                    if place.moves(&event) {
                        tell(event);
                        continue;
                    }
                    let more = place.changed(&event);
                    if held.is_empty() {
                        due = Instant::now() + TOGETHER;
                    }
                    let of = |key: &str| event[key].as_str().unwrap_or_default().to_owned();
                    held.insert((of("reason"), of("channelId"), of("what")), event);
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
        let update = code == "server_update_required";
        let news = if again {
            !wait.is_zero() && ended.as_deref().is_none_or(|ended| ended == RESTARTING)
        } else {
            ended.as_ref() != Some(&code)
        };
        if news {
            tell(json!({"ev": "groups.changed", "groupId": group, "reason": "ended", "error": code}));
            ended = Some(code);
        }
        let last = if update { LAST_WAIT_FOR_AN_UPDATE } else { LAST_WAIT };
        let delay = wait.min(last);
        let pause = async move {
            if again || update {
                sleep(delay).await;
            } else {
                std::future::pending::<()>().await;
            }
        };
        let mut pause = pin!(pause);
        loop {
            tokio::select! {
                () = &mut pause => wait = (wait * 2).clamp(FIRST_WAIT, last),
                _ = signals.open.changed() => {}
                _ = signals.network.changed(), if again => {}
                _ = signals.word.changed() => {}
                changed = signals.shown.changed() => {
                    if changed.is_err() {
                        return;
                    }
                    let shown = signals.shown.borrow_and_update().clone();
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
