//! What runs on a connection that a move off it waits for: calls that wait for
//! an answer, and bulk transfers (`mousse.put`, `mousse.blob`). Of an upload it
//! also keeps how much the computer has confirmed over time, so a move can tell
//! a slow path from a fast one (`session.rs`, `hand_over_wait`).

use std::{
    collections::{BTreeMap, VecDeque},
    time::Duration,
};
use tokio::{
    sync::watch,
    time::{self, Instant},
};

/// An upload's speed counts once the computer's confirmations of it span this
/// long, and is measured over about the last this long.
pub(crate) const RATE_WINDOW: Duration = Duration::from_secs(10);
/// An upload's progress is marked at most this often.
const MARK_EVERY: Duration = Duration::from_secs(1);
/// Uploads on a path slower than this together are slow, in bytes a second: no
/// faster than the relay, which the phone already leaves mid-upload.
pub(crate) const SLOW_BELOW: u64 = 1_000_000;
/// A slow path's uploads give way only with more than this left at their speed.
/// A move costs about 9 s (the stream resets and carries on from what the
/// computer confirmed); onto a path at least twice as fast it pays off from
/// 18 s left, so this leaves room.
pub(crate) const LEFT_ABOVE: Duration = Duration::from_secs(30);

/// The calls and transfers running on one connection.
#[derive(Debug, Default)]
pub(crate) struct Running {
    calls: usize,
    transfers: BTreeMap<u64, Transfer>,
    next: u64,
}

impl Running {
    /// Calls that wait for an answer.
    pub(crate) fn calls(&self) -> usize {
        self.calls
    }

    /// Bulk transfers.
    pub(crate) fn transfers(&self) -> usize {
        self.transfers.len()
    }

    /// Whether the bulk transfers may be cut for a cheaper path that is already
    /// proven: each is an upload whose speed counts ([`RATE_WINDOW`]), together
    /// under [`SLOW_BELOW`], with more than [`LEFT_ABOVE`] to go at that speed.
    /// A download never gives way; an upload cut carries on from what the
    /// computer confirmed.
    pub(crate) fn give_way(&self, now: Instant) -> bool {
        if self.transfers.is_empty() {
            return false;
        }
        let (mut rate, mut left) = (0u64, 0u64);
        for transfer in self.transfers.values() {
            let (Some(end), Some(speed)) = (transfer.end, transfer.rate(now)) else {
                return false;
            };
            rate = rate.saturating_add(speed);
            left = left.saturating_add(end.saturating_sub(transfer.confirmed));
        }
        rate < SLOW_BELOW && left > rate.saturating_mul(LEFT_ABOVE.as_secs())
    }
}

/// One bulk transfer. An upload knows where it ends once its first message
/// passes and marks what the computer confirms; a download marks nothing.
#[derive(Debug, Default)]
struct Transfer {
    end: Option<u64>,
    confirmed: u64,
    /// `(when, confirmed)`, oldest first, back to the newest one older than
    /// [`RATE_WINDOW`].
    marks: VecDeque<(Instant, u64)>,
}

impl Transfer {
    fn starts(&mut self, now: Instant, offset: u64, bytes: u64) {
        self.end = Some(offset.saturating_add(bytes));
        self.confirmed = offset;
        self.marks.clear();
        self.marks.push_back((now, offset));
    }

    fn confirms(&mut self, now: Instant, received: u64) {
        if self.end.is_none() {
            return;
        }
        self.confirmed = self.confirmed.max(received);
        if self
            .marks
            .back()
            .is_some_and(|(at, _)| now.duration_since(*at) < MARK_EVERY)
        {
            return;
        }
        self.marks.push_back((now, self.confirmed));
        while self
            .marks
            .get(1)
            .is_some_and(|(at, _)| now.duration_since(*at) >= RATE_WINDOW)
        {
            self.marks.pop_front();
        }
    }

    /// Bytes a second the computer confirmed over the last [`RATE_WINDOW`] or a
    /// little more, up to `now`: a stall counts as slow. `None` until marks span
    /// that long.
    fn rate(&self, now: Instant) -> Option<u64> {
        let (at, from) = self
            .marks
            .iter()
            .rev()
            .find(|(at, _)| now.duration_since(*at) >= RATE_WINDOW)?;
        let millis = now.duration_since(*at).as_millis().max(1);
        let rate = u128::from(self.confirmed.saturating_sub(*from)) * 1000 / millis;
        Some(u64::try_from(rate).unwrap_or(u64::MAX))
    }
}

/// Holds a connection busy until dropped: as a call, or as a transfer.
pub(crate) struct Busy {
    running: watch::Sender<Running>,
    transfer: Option<u64>,
}

impl Busy {
    pub(crate) fn hold(running: &watch::Sender<Running>, transfer: bool) -> Self {
        let mut id = None;
        running.send_modify(|running| {
            if transfer {
                let next = running.next;
                running.next += 1;
                running.transfers.insert(next, Transfer::default());
                id = Some(next);
            } else {
                running.calls += 1;
            }
        });
        Busy {
            running: running.clone(),
            transfer: id,
        }
    }

    /// The upload's first message: it sends `bytes` from `offset`.
    pub(crate) fn sends(&self, offset: u64, bytes: u64) {
        self.on_transfer(|transfer| transfer.starts(Instant::now(), offset, bytes));
    }

    /// The computer holds the upload's first `received` bytes.
    pub(crate) fn confirmed(&self, received: u64) {
        self.on_transfer(|transfer| transfer.confirms(Instant::now(), received));
    }

    fn on_transfer(&self, change: impl FnOnce(&mut Transfer)) {
        let Some(id) = self.transfer else { return };
        self.running.send_modify(|running| {
            if let Some(transfer) = running.transfers.get_mut(&id) {
                change(transfer);
            }
        });
    }
}

impl Drop for Busy {
    fn drop(&mut self) {
        self.running.send_modify(|running| match self.transfer {
            Some(id) => {
                running.transfers.remove(&id);
            }
            None => running.calls = running.calls.saturating_sub(1),
        });
    }
}

/// Until a connection's bulk transfers end (`false`) or give way (`true`,
/// [`Running::give_way`]). Speeds change with time alone, so it looks again at
/// least every [`MARK_EVERY`].
pub(crate) async fn settled(running: &watch::Sender<Running>) -> bool {
    let mut watching = running.subscribe();
    loop {
        {
            let now = watching.borrow_and_update();
            if now.transfers.is_empty() {
                return false;
            }
            if now.give_way(Instant::now()) {
                return true;
            }
        }
        tokio::select! {
            _ = watching.changed() => {}
            () = time::sleep(MARK_EVERY) => {}
        }
    }
}

/// The largest message on an engine stream (`MAX_MESSAGE_BYTES` in `frame.ts`).
const MAX_MESSAGE: usize = 64 * 1024;

/// Reads an upload's (`mousse.put`) messages as they pass the pipe: where it
/// ends, from the WebView's first message (`stage.put`), and how much the
/// computer holds, from its answers (`held`, `stored`). The bytes themselves
/// are not read. It stops at anything it cannot read; the upload then never
/// gives way.
#[derive(Debug)]
pub(crate) struct UploadWatch {
    /// The first message as it comes, until it is whole.
    first: Option<Vec<u8>>,
    /// The computer's answers not yet whole; `None` once stopped.
    answers: Option<Vec<u8>>,
}

impl Default for UploadWatch {
    fn default() -> Self {
        Self {
            first: Some(Vec::new()),
            answers: Some(Vec::new()),
        }
    }
}

impl UploadWatch {
    /// Bytes the WebView sent: `(offset, bytes)` once its first message is in.
    pub(crate) fn sent(&mut self, bytes: &[u8]) -> Option<(u64, u64)> {
        let first = self.first.as_mut()?;
        first.extend_from_slice(bytes);
        match message(first) {
            Ok(None) => return None,
            Ok(Some((header, _))) => {
                self.first = None;
                if header.get("t").and_then(|t| t.as_str()) == Some("stage.put") {
                    let field = |name| header.get(name).and_then(serde_json::Value::as_u64);
                    return field("offset").zip(field("bytes"));
                }
            }
            Err(()) => self.first = None,
        }
        self.answers = None;
        None
    }

    /// Bytes the computer answered: the most it now holds, if it said.
    pub(crate) fn answered(&mut self, bytes: &[u8]) -> Option<u64> {
        let answers = self.answers.as_mut()?;
        answers.extend_from_slice(bytes);
        let mut held = None;
        loop {
            match message(answers) {
                Ok(None) => return held,
                Ok(Some((header, length))) => {
                    answers.drain(..length);
                    if matches!(
                        header.get("t").and_then(|t| t.as_str()),
                        Some("held" | "stored")
                    ) {
                        if let Some(received) = header.get("received").and_then(|r| r.as_u64()) {
                            held = Some(received);
                        }
                    }
                }
                Err(()) => {
                    self.answers = None;
                    return held;
                }
            }
        }
    }
}

/// The first whole message in `bytes` (`u32` big-endian header length, a JSON
/// header that lists its parts' lengths, then the parts): its header and length.
fn message(bytes: &[u8]) -> Result<Option<(serde_json::Value, usize)>, ()> {
    let Some(length) = bytes.get(..4) else {
        return Ok(None);
    };
    let header_bytes = u32::from_be_bytes(length.try_into().map_err(|_| ())?) as usize;
    if header_bytes > MAX_MESSAGE - 4 {
        return Err(());
    }
    let Some(header) = bytes.get(4..4 + header_bytes) else {
        return Ok(None);
    };
    let header: serde_json::Value = serde_json::from_slice(header).map_err(|_| ())?;
    if !header.get("t").is_some_and(serde_json::Value::is_string) {
        return Err(());
    }
    let parts = match header.get("parts") {
        None => 0,
        Some(serde_json::Value::Array(parts)) => parts.iter().try_fold(0usize, |sum, part| {
            part.as_u64()
                .and_then(|part| usize::try_from(part).ok())
                .and_then(|part| sum.checked_add(part))
                .ok_or(())
        })?,
        Some(_) => return Err(()),
    };
    let total = (4 + header_bytes).checked_add(parts).ok_or(())?;
    if total > MAX_MESSAGE {
        return Err(());
    }
    Ok((bytes.len() >= total).then_some((header, total)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const MB: u64 = 1_000_000;

    fn running() -> watch::Sender<Running> {
        watch::channel(Running::default()).0
    }

    fn gives_way(running: &watch::Sender<Running>) -> bool {
        running.borrow().give_way(Instant::now())
    }

    /// Confirms `rate` bytes a second for `secs` seconds, one confirmation a
    /// quarter second, from what the upload holds now.
    async fn confirm(upload: &Busy, from: &mut u64, rate: u64, secs: u64) {
        for _ in 0..secs * 4 {
            time::sleep(Duration::from_millis(250)).await;
            *from += rate / 4;
            upload.confirmed(*from);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_slow_upload_with_a_long_way_to_go_gives_way_once_measured() {
        let running = running();
        let upload = Busy::hold(&running, true);
        upload.sends(0, 44 * MB);
        let mut held = 0;
        confirm(&upload, &mut held, 300_000, 9).await;
        assert!(!gives_way(&running), "not measured for 10 s yet");
        confirm(&upload, &mut held, 300_000, 1).await;
        // 3 MB held at 300 KB/s: 41 MB, over two minutes, to go.
        assert!(gives_way(&running));
    }

    #[tokio::test(start_paused = true)]
    async fn a_fast_upload_or_one_nearly_done_keeps_its_path() {
        let running = running();
        let upload = Busy::hold(&running, true);
        upload.sends(0, 200 * MB);
        let mut held = 0;
        confirm(&upload, &mut held, 2 * MB, 12).await;
        assert!(!gives_way(&running), "2 MB/s is not slow");

        let running = self::running();
        let upload = Busy::hold(&running, true);
        // 20 s left at 300 KB/s: it finishes sooner than a move would pay off.
        upload.sends(0, 9 * MB);
        let mut held = 0;
        confirm(&upload, &mut held, 300_000, 10).await;
        assert!(9 * MB - held < 300_000 * LEFT_ABOVE.as_secs());
        assert!(!gives_way(&running));
    }

    #[tokio::test(start_paused = true)]
    async fn the_speed_is_the_last_ten_seconds_and_a_stall_is_slow() {
        let running = running();
        let upload = Busy::hold(&running, true);
        upload.sends(0, 500 * MB);
        let mut held = 0;
        confirm(&upload, &mut held, 5 * MB, 20).await;
        assert!(!gives_way(&running));
        // The path slows down: once ten slow seconds are in, it gives way.
        confirm(&upload, &mut held, 200_000, 5).await;
        assert!(!gives_way(&running), "the fast seconds still count");
        confirm(&upload, &mut held, 200_000, 6).await;
        assert!(gives_way(&running));

        // A path that stops confirming anything is slow too.
        let running = self::running();
        let upload = Busy::hold(&running, true);
        upload.sends(10 * MB, 40 * MB);
        time::sleep(RATE_WINDOW).await;
        assert!(gives_way(&running));
    }

    #[tokio::test(start_paused = true)]
    async fn uploads_together_count_as_one_path_and_a_download_never_gives_way() {
        let running = running();
        let first = Busy::hold(&running, true);
        let second = Busy::hold(&running, true);
        first.sends(0, 100 * MB);
        second.sends(0, 100 * MB);
        let (mut a, mut b) = (0, 0);
        for _ in 0..12 {
            confirm(&first, &mut a, 600_000, 1).await;
            second.confirmed({
                b += 600_000;
                b
            });
        }
        // 600 KB/s each is 1.2 MB/s for the path: not slow.
        assert!(!gives_way(&running));

        let running = self::running();
        let upload = Busy::hold(&running, true);
        upload.sends(0, 44 * MB);
        let download = Busy::hold(&running, true);
        time::sleep(RATE_WINDOW).await;
        assert!(!gives_way(&running), "a download is never measured");
        drop(download);
        assert!(gives_way(&running));
        drop(upload);
        assert!(!gives_way(&running), "nothing left to give way");
        assert_eq!(
            (running.borrow().calls(), running.borrow().transfers()),
            (0, 0)
        );
    }

    #[tokio::test(start_paused = true)]
    async fn settled_ends_when_the_transfers_end_or_give_way() {
        let running = running();
        assert!(!settled(&running).await, "nothing running: at once");

        let upload = Busy::hold(&running, true);
        upload.sends(0, 44 * MB);
        let started = Instant::now();
        // No confirmations at all: slow once ten seconds are in.
        assert!(settled(&running).await);
        assert!(started.elapsed() >= RATE_WINDOW);
        assert!(started.elapsed() <= RATE_WINDOW + MARK_EVERY);

        let download = Busy::hold(&running, true);
        drop(upload);
        let ends = tokio::spawn(async move {
            time::sleep(Duration::from_secs(300)).await;
            drop(download);
        });
        assert!(!settled(&running).await, "a download waits until it ends");
        ends.await.unwrap();
    }

    fn encode(header: &str, parts: &[&[u8]]) -> Vec<u8> {
        let mut out = (header.len() as u32).to_be_bytes().to_vec();
        out.extend_from_slice(header.as_bytes());
        for part in parts {
            out.extend_from_slice(part);
        }
        out
    }

    #[test]
    fn an_upload_is_read_from_its_first_message_and_the_computer_answers() {
        let mut watch = UploadWatch::default();
        let first = encode(
            r#"{"t":"stage.put","stage":"s1","offset":4096,"bytes":8192}"#,
            &[],
        );
        // In any chunking.
        assert_eq!(watch.sent(&first[..3]), None);
        assert_eq!(watch.sent(&first[3..]), Some((4096, 8192)));
        // The bytes after it are not read.
        assert_eq!(
            watch.sent(&encode(r#"{"t":"bytes","parts":[3]}"#, &[b"abc"])),
            None
        );
        let mut answers = encode(r#"{"t":"held","received":5000}"#, &[]);
        answers.extend(encode(r#"{"t":"held","received":7000}"#, &[]));
        let (one, two) = answers.split_at(10);
        assert_eq!(watch.answered(one), None);
        assert_eq!(watch.answered(two), Some(7000));
        assert_eq!(
            watch.answered(&encode(r#"{"t":"stored","received":12288}"#, &[])),
            Some(12288)
        );
    }

    #[test]
    fn anything_else_stops_the_watch() {
        let mut watch = UploadWatch::default();
        assert_eq!(watch.sent(&encode(r#"{"t":"stage.open"}"#, &[])), None);
        assert_eq!(
            watch.answered(&encode(r#"{"t":"held","received":1}"#, &[])),
            None,
            "not an upload: its answers are not read"
        );

        let mut watch = UploadWatch::default();
        assert_eq!(watch.sent(&[0xff, 0xff, 0xff, 0xff]), None);
        let mut watch = UploadWatch::default();
        watch.sent(&encode(r#"{"t":"stage.put","offset":0,"bytes":10}"#, &[]));
        assert_eq!(watch.answered(b"\0\0\0\x02{]"), None);
        assert_eq!(
            watch.answered(&encode(r#"{"t":"held","received":5}"#, &[])),
            None
        );
    }
}
