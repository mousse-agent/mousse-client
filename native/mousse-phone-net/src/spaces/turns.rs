//! One request at a time on a profile. Older pages of a channel give way to every other request, also once they run, and
//! what can wait gives way to both.
use std::{
    future::Future,
    pin::Pin,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tokio::{
    sync::{watch, Mutex, MutexGuard},
    time::{sleep, timeout},
};

/// Longer than the app needs between two requests of one screen.
const QUIET: Duration = Duration::from_millis(300);
/// A read cut off halfway costs the request that comes a new connection: measured on a poor link, 1.6 s, where the rest
/// of a picture took 0.3 s. So it may go on for about as long.
const FINISH: Duration = Duration::from_secs(2);

/// On the heap and of a plain type, so that a task can hold it.
pub(crate) type Work<'a, R> = Pin<Box<dyn Future<Output = R> + Send + 'a>>;

pub(crate) struct Turns<T> {
    slot: Mutex<T>,
    /// How many requests wait for their turn, other than for older pages.
    waiting: watch::Sender<usize>,
    /// The newest request for older pages. One before it is of a chat that no longer wants its answer.
    newest: watch::Sender<u64>,
    /// How many of those are not done.
    older: watch::Sender<usize>,
    /// Something was asked for since the last read that nobody waits for.
    asked: AtomicBool,
}

/// Counted until the turn comes, or the request is given up.
struct Waiting<'a>(&'a watch::Sender<usize>);

impl<'a> Waiting<'a> {
    fn new(count: &'a watch::Sender<usize>) -> Self {
        count.send_modify(|n| *n += 1);
        Self(count)
    }
}

impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        self.0.send_modify(|n| *n -= 1);
    }
}

impl<T> Turns<T> {
    pub(crate) fn new(value: T) -> Self {
        Self {
            slot: Mutex::new(value),
            waiting: watch::Sender::new(0),
            newest: watch::Sender::new(0),
            older: watch::Sender::new(0),
            asked: AtomicBool::new(true),
        }
    }

    /// The next turn, in the order asked. A read of older pages that runs stops for it.
    pub(crate) async fn lock(&self) -> MutexGuard<'_, T> {
        let _waiting = Waiting::new(&self.waiting);
        self.asked.store(true, Ordering::SeqCst);
        self.slot.lock().await
    }

    /// Do `read`, which changes nothing, while no other request waits. It is dropped when one comes, and starts anew
    /// after it. None once a newer such read was asked for.
    pub(crate) async fn aside<R>(&self, mut read: impl AsyncFnMut(&mut T) -> R) -> Option<R> {
        let _older = Waiting::new(&self.older);
        self.asked.store(true, Ordering::SeqCst);
        let mut mine = 0;
        self.newest.send_modify(|n| {
            *n += 1;
            mine = *n;
        });
        let (mut newest, mut waiting) = (self.newest.subscribe(), self.waiting.subscribe());
        let done = async {
            loop {
                let _ = waiting.wait_for(|n| *n == 0).await;
                let mut slot = self.slot.lock().await;
                tokio::select! {
                    // Looked at before each step of the read, also the first.
                    biased;
                    _ = waiting.wait_for(|n| *n > 0) => {}
                    done = read(&mut slot) => return done,
                }
            }
        };
        tokio::select! {
            biased;
            _ = newest.wait_for(|n| *n != mine) => None,
            done = done => Some(done),
        }
    }

    /// Do `read`, which changes nothing and nobody waits for, such as somebody's picture: only between all other
    /// requests, and once nothing was asked for [`QUIET`]. More of them then follow at once. When a request comes it is
    /// dropped after [`FINISH`], and starts anew once nothing else is asked for.
    pub(crate) async fn last<R>(&self, mut read: impl AsyncFnMut(&mut T) -> R) -> R {
        loop {
            let _ = self.older.subscribe().wait_for(|n| *n == 0).await;
            let _ = self.waiting.subscribe().wait_for(|n| *n == 0).await;
            let mut slot = self.slot.lock().await;
            if self.asked.swap(false, Ordering::SeqCst) && timeout(QUIET, self.other()).await.is_ok() {
                continue;
            }
            let comes = async {
                self.other().await;
                sleep(FINISH).await;
            };
            tokio::select! {
                biased;
                done = read(&mut slot) => return done,
                () = comes => {}
            }
        }
    }

    /// Another request is there.
    async fn other(&self) {
        let (mut older, mut waiting) = (self.older.subscribe(), self.waiting.subscribe());
        tokio::select! {
            _ = older.wait_for(|n| *n > 0) => {}
            _ = waiting.wait_for(|n| *n > 0) => {}
        }
    }

    /// Do `work`, which may be dropped halfway, once nothing was asked for [`QUIET`]. It is dropped when a request comes,
    /// also one for older pages, and starts anew after it.
    pub(crate) async fn quiet<R>(&self, work: impl Fn(&mut T) -> Work<'_, R>) -> R {
        let (mut older, mut waiting) = (self.newest.subscribe(), self.waiting.subscribe());
        loop {
            let _ = waiting.wait_for(|n| *n == 0).await;
            let mut slot = self.slot.lock().await;
            tokio::select! {
                biased;
                _ = waiting.wait_for(|n| *n > 0) => {}
                _ = older.changed() => {}
                done = async {
                    sleep(QUIET).await;
                    work(&mut slot).await
                } => return done,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Turns, FINISH, QUIET};
    use std::{cell::RefCell, time::Duration};
    use tokio::time::{sleep, timeout, Instant};

    const SECOND: Duration = Duration::from_secs(1);

    #[tokio::test(start_paused = true)]
    async fn older_pages_stop_for_each_request_and_start_anew_after_it() {
        let turns = Turns::new(());
        let log = RefCell::new(Vec::new());
        let older = turns.aside(async |_: &mut ()| {
            log.borrow_mut().push("older starts");
            sleep(10 * SECOND).await;
            log.borrow_mut().push("older done");
        });
        let ask = async |after: u32, name: &'static str| {
            sleep(after * SECOND).await;
            let _turn = turns.lock().await;
            log.borrow_mut().push(name);
            sleep(SECOND).await;
        };
        // The second waits for the first, the third comes once the read runs again.
        let (done, ..) = tokio::join!(older, ask(1, "first"), ask(1, "second"), ask(5, "third"));
        assert_eq!(done, Some(()));
        let expected = "older starts,first,second,older starts,third,older starts,older done";
        assert_eq!(log.borrow().join(","), expected);
    }

    #[tokio::test(start_paused = true)]
    async fn a_picture_comes_after_everything_else_and_holds_a_request_up_for_a_moment_at_most() {
        let turns = Turns::new(());
        let (log, start) = (RefCell::new(Vec::new()), Instant::now());
        let note = |what: &str| log.borrow_mut().push(format!("{what} {}", start.elapsed().as_millis()));
        let picture = async |name: &'static str, ms: u64| {
            turns
                .last(async |_: &mut ()| {
                    note(&format!("{name} starts"));
                    sleep(Duration::from_millis(ms)).await;
                })
                .await;
            note(name);
        };
        let ask = async |after: u64| {
            sleep(Duration::from_millis(after)).await;
            let _turn = turns.lock().await;
            note("message");
            sleep(Duration::from_millis(50)).await;
        };
        let pictures = async {
            // Nothing before all was quiet for a while. The next follows at once.
            picture("a", 100).await;
            picture("b", 100).await;
            // Nearly there when a message comes: it is done first.
            tokio::join!(picture("c", 200), ask(100));
            // Far from it: it starts anew, after the quiet.
            tokio::join!(picture("d", 5_000), ask(500));
            // One that waits for the quiet holds up nothing at all.
            tokio::join!(ask(0), picture("e", 100), ask(200));
        };
        pictures.await;
        let expected = [
            "a starts 300", "a 400", "b starts 400", "b 500", "c starts 500", "c 700", "message 700",
            "d starts 1050", "message 3250", "d starts 3600", "d 8600",
            "message 8600", "message 8800", "e starts 9150", "e 9250",
        ];
        assert_eq!(log.into_inner(), expected);
        assert_eq!((QUIET, FINISH), (Duration::from_millis(300), 2 * SECOND));
    }

    #[tokio::test(start_paused = true)]
    async fn a_picture_gives_way_to_older_pages_too() {
        let turns = Turns::new(());
        let log = RefCell::new(Vec::new());
        let picture = turns.last(async |_: &mut ()| {
            log.borrow_mut().push("picture starts");
            sleep(10 * SECOND).await;
            log.borrow_mut().push("picture done");
        });
        let older = async {
            sleep(5 * SECOND).await;
            turns.aside(async |_: &mut ()| {
                log.borrow_mut().push("older starts");
                sleep(10 * SECOND).await;
                log.borrow_mut().push("older done");
            })
            .await
        };
        // Older pages start anew after a message. A picture never comes in between.
        let ask = async {
            sleep(8 * SECOND).await;
            let _turn = turns.lock().await;
        };
        tokio::join!(picture, older, ask);
        assert_eq!(log.borrow().join(","), "picture starts,older starts,older starts,older done,picture starts,picture done");
    }

    #[tokio::test(start_paused = true)]
    async fn a_newer_read_of_older_pages_ends_the_one_before() {
        let turns = Turns::new(());
        let first = turns.aside(async |_: &mut ()| {
            sleep(60 * SECOND).await;
            1
        });
        let second = async {
            sleep(SECOND).await;
            turns.aside(async |_: &mut ()| 2).await
        };
        assert_eq!(tokio::join!(first, second), (None, Some(2)));
    }

    #[tokio::test(start_paused = true)]
    async fn what_can_wait_is_done_once_nothing_was_asked_for_a_while() {
        let turns = Turns::new(Vec::new());
        let later = turns.quiet(|log| {
            Box::pin(async {
                log.push("later starts");
                sleep(10 * SECOND).await;
                log.push("later done");
            })
        });
        let ask = async |after: Duration, name: &'static str| {
            sleep(after).await;
            turns.lock().await.push(name);
        };
        let older = async {
            sleep(5 * SECOND).await;
            turns.aside(async |log: &mut Vec<_>| log.push("older")).await
        };
        // Three soon after one another are asked before it starts. One request stops it, and so do older pages.
        let soon = QUIET / 2;
        let asks = async { tokio::join!(ask(Duration::ZERO, "1"), ask(soon, "2"), ask(2 * soon, "3"), ask(2 * SECOND, "4")) };
        let start = Instant::now();
        tokio::join!(asks, later, older);
        assert_eq!(start.elapsed(), 5 * SECOND + QUIET + 10 * SECOND);
        let expected = "1,2,3,later starts,4,later starts,older,later starts,later done";
        assert_eq!(turns.lock().await.join(","), expected);
    }

    #[tokio::test(start_paused = true)]
    async fn a_request_given_up_while_it_waits_holds_nothing_up() {
        let turns = Turns::new(());
        let busy = turns.lock().await;
        assert!(timeout(SECOND, turns.lock()).await.is_err());
        assert!(timeout(SECOND, turns.aside(async |_: &mut ()| ())).await.is_err());
        drop(busy);
        assert_eq!(turns.aside(async |_: &mut ()| 1).await, Some(1));
    }
}
