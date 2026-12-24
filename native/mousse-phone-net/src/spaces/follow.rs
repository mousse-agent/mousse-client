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
    stream: Stream,
    /// The newest number of a change that Plus told of.
    seen: Option<u64>,
    /// `seen` as it was when the last whole read that succeeded began.
    read: Option<u64>,
}

#[derive(Clone, Copy, Default, PartialEq)]
enum Stream {
    /// None is up, and none is about to be.
    #[default]
    Down,
    /// The app just came to the front. Its stream says next whether anything
    /// was missed, or fails, and then the loop reads.
    Starting,
    /// Up, so `seen` is the newest there is.
    Up,
}

impl Marks {
    fn stream(&self, stream: Stream) {
        self.0.lock().unwrap().stream = stream;
    }

    fn heard(&self, seq: u64) {
        let mut mark = self.0.lock().unwrap();
        mark.stream = Stream::Up;
        mark.seen = Some(seq);
    }

    /// Plus told of a change that is not read yet.
    fn unread(&self) -> bool {
        let mark = self.0.lock().unwrap();
        mark.seen != mark.read
    }

    /// Whether a list of the app need not ask Plus: everything told of was
    /// read, and the stream tells, or is about to tell, of anything more.
    pub(crate) fn current(&self) -> bool {
        let mark = self.0.lock().unwrap();
        mark.stream != Stream::Down && mark.read.is_some() && mark.read == mark.seen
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
        marks.stream(Stream::Starting);
        let mut up = false;
        // Whether this stream has said how things stand since the app opened.
        let mut said = false;
        // Until the app leaves the front or the network changes. A socket that
        // slept can look connected for a minute, so each return starts anew,
        // also one so quick that only the change of `open` tells of it.
        loop {
            let event = tokio::select! {
                event = events.recv() => event,
                _ = signals.open.changed() => break,
                _ = signals.network.changed() => break,
                _ = signals.session.changed() => return,
            };
            if event.is_none() {
                // The stream ended for good. Only a new session has another.
                marks.stream(Stream::Down);
                return;
            }
            let mut next = event;
            // Changes that came together are one. One that was told of is read
            // even when the stream broke right after it.
            let mut read = false;
            while let Some(event) = next {
                let now = event.state == GroupsStreamState::Connected;
                match (event.state, event.seq) {
                    (_, Some(seq)) => {
                        marks.heard(seq);
                        read |= marks.unread();
                    }
                    (GroupsStreamState::Connecting, _) => {}
                    // Without a stream, one read for each time the app opens:
                    // an older Plus, or a network that lets no stream through.
                    _ => {
                        marks.stream(Stream::Down);
                        read |= !said;
                    }
                }
                said |= event.state != GroupsStreamState::Connecting;
                if now && !up {
                    connected();
                }
                up = now;
                next = events.try_recv().ok();
            }
            if !read {
                continue;
            }
            let read = list();
            tokio::pin!(read);
            loop {
                tokio::select! {
                    _ = &mut read => break,
                    _ = signals.open.changed(), if stream.is_some() => {
                        // Nothing stays connected in the background. The read
                        // under way ends by itself and starts nothing more.
                        stream = None;
                        marks.stream(Stream::Down);
                    }
                }
            }
            if stream.is_none() {
                break;
            }
        }
        marks.stream(Stream::Down);
    }
}
