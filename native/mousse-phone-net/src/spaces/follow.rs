//! When the account's Groups are read from Plus while the app is open. Plus
//! says on a stream that they changed (`/v1/account/events`). No timer asks.
use mousse_plus_client::{GroupsStreamEvent, GroupsStreamState};
use std::sync::Mutex;
use tokio::sync::{mpsc, watch};

/// What Plus said last of the account's Groups, and what was read of them.
#[derive(Default)]
pub(crate) struct Marks(Mutex<Mark>);

#[derive(Default)]
struct Mark {
    /// The stream is up, so `seen` is the newest there is.
    live: bool,
    /// The newest number of a change that Plus told of.
    seen: Option<u64>,
    /// `seen` as it was when the last read that succeeded began.
    read: Option<u64>,
}

impl Marks {
    fn heard(&self, event: GroupsStreamEvent) {
        let mut mark = self.0.lock().unwrap();
        mark.live = event.state == GroupsStreamState::Connected;
        mark.seen = event.seq.or(mark.seen);
    }

    fn quiet(&self) {
        self.0.lock().unwrap().live = false;
    }

    /// Whether everything Plus told of was read, and it would have told of more.
    pub(crate) fn current(&self) -> bool {
        let mark = self.0.lock().unwrap();
        mark.live && mark.seen.is_some() && mark.read == mark.seen
    }

    /// A read begins: what to give `read` when it succeeds.
    pub(crate) fn begin(&self) -> Option<u64> {
        self.0.lock().unwrap().seen
    }

    pub(crate) fn read(&self, seen: Option<u64>) {
        let mut mark = self.0.lock().unwrap();
        // An older read that ends last does not take back what a newer one read.
        mark.read = mark.read.max(seen);
    }
}

/// What wakes the loop, and what ends it.
pub(crate) struct Signals {
    /// The app is in front.
    pub(crate) open: watch::Receiver<bool>,
    /// The phone is on another network: the stream may be dead without a word.
    pub(crate) network: watch::Receiver<()>,
    /// Its sender lives as long as the session.
    pub(crate) session: watch::Receiver<()>,
}

/// Follow the account's Groups for one session. `connect` starts a stream
/// that ends when its value is dropped; none when the phone is not linked.
/// `list` reads the Groups from Plus and marks what it read. `connected` is
/// called when a stream is up again.
///
/// A read that failed is not tried on a timer. It stays owed until Plus tells
/// of a change, the stream connects again, or the app comes back to the front.
pub(crate) async fn follow<S, L, Fut>(
    mut signals: Signals,
    marks: &Marks,
    mut connect: impl FnMut(mpsc::UnboundedSender<GroupsStreamEvent>) -> Option<S>,
    mut list: L,
    mut connected: impl FnMut(),
) where
    L: FnMut() -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    loop {
        tokio::select! {
            open = signals.open.wait_for(|open| *open) => if open.is_err() { return },
            _ = signals.session.changed() => return,
        }
        signals.network.mark_unchanged();
        let (sender, mut events) = mpsc::unbounded_channel();
        let mut stream = connect(sender);
        if stream.is_none() {
            return;
        }
        let mut up = false;
        // Until the app leaves the front or the network changes. A socket that
        // slept can look connected for a minute, so each return starts anew.
        loop {
            let event = tokio::select! {
                event = events.recv() => event,
                _ = signals.open.wait_for(|open| !*open) => break,
                _ = signals.network.changed() => break,
                _ = signals.session.changed() => return,
            };
            // The stream ended for good: the link is gone.
            let Some(first) = event else { return };
            let mut older = false;
            let mut next = Some(first);
            // Changes that came together are one.
            while let Some(event) = next {
                marks.heard(event);
                older |= event.state == GroupsStreamState::Unsupported;
                let now = event.state == GroupsStreamState::Connected;
                if now && !up {
                    connected();
                }
                up = now;
                next = events.try_recv().ok();
            }
            if !older && (!up || marks.current()) {
                continue;
            }
            // An older Plus tells of nothing: read once each time the app opens.
            let read = list();
            tokio::pin!(read);
            loop {
                tokio::select! {
                    _ = &mut read => break,
                    _ = signals.open.wait_for(|open| !*open), if stream.is_some() => {
                        // Nothing stays connected in the background. The read
                        // under way ends by itself and starts nothing more.
                        stream = None;
                        marks.quiet();
                    }
                }
            }
            if stream.is_none() {
                break;
            }
        }
        marks.quiet();
    }
}
