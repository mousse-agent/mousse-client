//! One request at a time on a profile. Older pages of a channel give way to every other request, also once they run.
use crate::perf;
use tokio::sync::{watch, Mutex, MutexGuard};

pub(crate) struct Turns<T> {
    slot: Mutex<T>,
    /// How many requests wait for their turn, other than for older pages.
    waiting: watch::Sender<usize>,
    /// The newest request for older pages. One before it is of a chat that no longer wants its answer.
    newest: watch::Sender<u64>,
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
        }
    }

    /// The next turn, in the order asked. A read of older pages that runs stops for it.
    pub(crate) async fn lock(&self) -> MutexGuard<'_, T> {
        let _waiting = Waiting::new(&self.waiting);
        self.slot.lock().await
    }

    /// [`Turns::lock`] for a request in the speed log: `span` is marked `turn` once it comes, so the wait behind
    /// other requests shows apart from the request itself.
    pub(crate) async fn lock_for(&self, span: &perf::Timer) -> MutexGuard<'_, T> {
        let turn = self.lock().await;
        span.mark("turn");
        turn
    }

    /// Do `read`, which changes nothing, while no other request waits. It is dropped when one comes, and starts anew
    /// after it. None once a newer such read was asked for.
    pub(crate) async fn aside<R>(&self, mut read: impl AsyncFnMut(&mut T) -> R) -> Option<R> {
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
}

#[cfg(test)]
mod tests {
    use super::Turns;
    use crate::perf;
    use std::{cell::RefCell, time::Duration};
    use tokio::time::{sleep, timeout};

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
    async fn a_request_given_up_while_it_waits_holds_nothing_up() {
        let turns = Turns::new(());
        let busy = turns.lock().await;
        assert!(timeout(SECOND, turns.lock()).await.is_err());
        assert!(timeout(SECOND, turns.aside(async |_: &mut ()| ())).await.is_err());
        drop(busy);
        assert_eq!(turns.aside(async |_: &mut ()| 1).await, Some(1));
    }

    #[tokio::test]
    async fn a_request_behind_another_marks_its_turn_once_that_one_ends() {
        let turns = Turns::new(());
        let busy = turns.lock().await;
        let span = perf::Timer::start("groups", "turn-test");
        let waits = async {
            let _turn = turns.lock_for(&span).await;
        };
        let frees = async {
            // Real time: the span counts in real milliseconds.
            std::thread::sleep(Duration::from_millis(200));
            drop(busy);
        };
        tokio::join!(waits, frees);
        let row = perf::perf_spans().into_iter().find(|row| row.id == span.id()).unwrap();
        let turn = row.marks.iter().find(|mark| mark.name == "turn").unwrap();
        assert!(turn.ms >= 200, "{turn:?}");
    }
}
