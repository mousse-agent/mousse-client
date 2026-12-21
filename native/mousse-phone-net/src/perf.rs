//! Timing spans for what a person waits on: opening lists, threads and bot chats,
//! connecting and coming back from the background. Each span keeps its marks in
//! milliseconds since it began, and the app calls, bytes and connections made on
//! this phone while it ran. The counts are phone-wide, so work running at the same
//! time (a prefetch, another screen) is included. Spans hold no message text,
//! titles, codes or keys: only an action name, a short key and numbers.

use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicU64, Ordering::Relaxed},
        Mutex,
    },
    time::{Duration, Instant},
};

const KEEP: usize = 96;
const MARKS: usize = 12;

static CALLS: AtomicU64 = AtomicU64::new(0);
static BYTES_IN: AtomicU64 = AtomicU64::new(0);
static BYTES_OUT: AtomicU64 = AtomicU64::new(0);
static NEXT: AtomicU64 = AtomicU64::new(1);
static SPANS: Mutex<VecDeque<Span>> = Mutex::new(VecDeque::new());

/// One app request that waits for an answer: a round trip on the wire.
pub(crate) fn count_call() {
    CALLS.fetch_add(1, Relaxed);
}

pub(crate) fn count_in(bytes: usize) {
    BYTES_IN.fetch_add(bytes as u64, Relaxed);
}

pub(crate) fn count_out(bytes: usize) {
    BYTES_OUT.fetch_add(bytes as u64, Relaxed);
}

fn totals() -> [u64; 3] {
    [
        CALLS.load(Relaxed),
        BYTES_IN.load(Relaxed),
        BYTES_OUT.load(Relaxed),
    ]
}

struct Span {
    id: u64,
    action: String,
    key: String,
    started: Instant,
    /// When it began, in Unix ms.
    wall_ms: u64,
    base: [u64; 3],
    marks: Vec<(String, u32)>,
    end: Option<[u64; 3]>,
    note: Option<String>,
    /// The full id behind the short key, when the span has one (never shown):
    /// spans fold only within one group.
    group: Option<String>,
    /// A repeat of the last span of its group with the same action and kind
    /// folds into it ([`Timer::repeating`]); `None`: never folds.
    repeat: Option<&'static str>,
    /// How many spans this row stands for, and when the first began (Unix ms).
    times: u32,
    first_wall_ms: u64,
    /// Also written to the platform log when it ends (Android's `MoussePerf`).
    /// Off for [`record`] rows: those stay in the speed log only.
    to_log: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct MobilePerfMark {
    pub name: String,
    pub ms: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct MobilePerfSpan {
    pub id: u64,
    pub action: String,
    pub key: String,
    /// When the span began, in Unix ms.
    pub started_at_ms: u64,
    pub marks: Vec<MobilePerfMark>,
    /// App requests that waited for an answer while the span ran.
    pub calls: u64,
    pub bytes_in: u64,
    pub bytes_out: u64,
    pub done: bool,
    /// The connection path or a cache result, such as `relay` or `cache hit`.
    pub note: Option<String>,
}

/// A span that ends when dropped.
pub(crate) struct Timer(u64);

impl Timer {
    pub fn start(action: &str, key: &str) -> Self {
        Self(begin_ago(action, key, Duration::ZERO))
    }

    /// [`Timer::start`] for one of `group`'s spans: `group` is the full id
    /// behind the short `key` (never shown), so that spans of two computers
    /// whose keys look alike never fold together ([`Timer::repeating`]).
    pub fn start_in(action: &str, key: &str, group: &str) -> Self {
        let timer = Self::start(action, key);
        let group = group.to_string();
        with_span(timer.0, |span| span.group = Some(group));
        timer
    }

    #[cfg(test)]
    pub fn id(&self) -> u64 {
        self.0
    }

    pub fn mark(&self, name: &str) {
        mark(self.0, name);
    }

    pub fn note(&self, note: &str) {
        set_note(self.0, note);
    }

    /// Fold this span, when it ends, into the last one of its group
    /// ([`Timer::start_in`]) if that one has the same action and was marked with
    /// the same `kind` too. Any other finished row of the group in between
    /// that is not itself a repeat ends the run; rows still open do not. A
    /// retry that keeps failing stays one row with a count instead of filling
    /// the log, and misses of another kind (a wait, a busy answer) keep their
    /// own row. A span without a group never folds.
    pub fn repeating(&self, kind: &'static str) {
        with_span(self.0, |span| span.repeat = Some(kind));
    }
}

impl Drop for Timer {
    fn drop(&mut self) {
        end(self.0);
    }
}

/// A short, non-secret label for a computer or thread id.
pub(crate) fn short(id: &str) -> String {
    id.chars().take(8).collect()
}

fn begin_ago(action: &str, key: &str, ago: Duration) -> u64 {
    let id = NEXT.fetch_add(1, Relaxed);
    let started = Instant::now().checked_sub(ago).unwrap_or_else(Instant::now);
    let wall_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_millis() as u64)
        .saturating_sub(ago.as_millis() as u64);
    let mut spans = SPANS.lock().unwrap();
    // Rows are trimmed to KEEP when a span ends, after a repeat may have folded
    // (and freed a row); this only bounds spans that never end.
    if spans.len() >= 2 * KEEP {
        spans.pop_front();
    }
    spans.push_back(Span {
        id,
        action: cut(action, 48),
        key: cut(key, 16),
        started,
        wall_ms,
        base: totals(),
        marks: Vec::new(),
        end: None,
        note: None,
        group: None,
        repeat: None,
        times: 1,
        first_wall_ms: wall_ms,
        to_log: true,
    });
    id
}

fn with_span(id: u64, apply: impl FnOnce(&mut Span)) {
    if let Some(span) = SPANS.lock().unwrap().iter_mut().find(|span| span.id == id) {
        apply(span);
    }
}

/// The first time each mark is reached counts; later ones are ignored.
pub(crate) fn mark(id: u64, name: &str) {
    let mut line = None;
    with_span(id, |span| {
        if span.end.is_some()
            || span.marks.len() == MARKS
            || span.marks.iter().any(|(old, _)| old == name)
        {
            return;
        }
        let ms = span.started.elapsed().as_millis().min(u32::MAX as u128) as u32;
        span.marks.push((cut(name, 32), ms));
        line = Some(format!("{} {} {} {}ms", span.action, span.key, name, ms));
    });
    if let Some(line) = line {
        log(&line);
    }
}

/// A finished row with a longer note (up to [`RECORD_NOTE`] bytes): one
/// result to show as it is, such as a direct QUIC attempt's report. With a
/// `repeat` kind it folds like [`Timer::repeating`] into the last row of
/// `group` with the same action and kind.
#[cfg_attr(not(feature = "quic"), allow(dead_code))]
pub(crate) fn record(
    action: &str,
    key: &str,
    group: &str,
    note: &str,
    repeat: Option<&'static str>,
) -> u64 {
    let id = begin_ago(action, key, Duration::ZERO);
    let (group, note) = (group.to_string(), cut(note, RECORD_NOTE));
    with_span(id, |span| {
        span.group = Some(group);
        span.note = Some(note);
        span.repeat = repeat;
        span.to_log = false;
    });
    end(id);
    id
}

/// The longest note [`record`] keeps.
#[cfg_attr(not(feature = "quic"), allow(dead_code))]
pub(crate) const RECORD_NOTE: usize = 640;

fn set_note(id: u64, note: &str) {
    with_span(id, |span| span.note = Some(cut(note, 48)));
}

pub(crate) fn end(id: u64) {
    let mut line = None;
    {
        let mut spans = SPANS.lock().unwrap();
        if let Some(at) = spans.iter().position(|span| span.id == id) {
            if spans[at].end.is_none() {
                spans[at].end = Some(totals());
                fold_repeat(&mut spans, at);
                if let Some(span) = spans.iter().find(|span| span.id == id && span.to_log) {
                    line = Some(render(&public(span)));
                }
                trim(&mut spans);
            }
        }
    }
    if let Some(line) = line {
        log(&line);
    }
}

/// Keep at most KEEP rows, dropping the oldest finished ones first (a span still
/// running keeps its row until it ends).
fn trim(spans: &mut VecDeque<Span>) {
    while spans.len() > KEEP {
        match spans.iter().position(|span| span.end.is_some()) {
            Some(oldest) => {
                spans.remove(oldest);
            }
            None => {
                spans.pop_front();
            }
        }
    }
}

/// The span at `at` just ended. If it repeats, and the last earlier span with its
/// action and key ended as a repeat of the same kind, that one is dropped and
/// counted in this one, which keeps the newer place in the log (so it is not the
/// next to go).
fn fold_repeat(spans: &mut VecDeque<Span>, at: usize) {
    let (Some(kind), Some(group)) = (spans[at].repeat, spans[at].group.clone()) else {
        return;
    };
    // The last earlier row of the same computer with the same action. Any
    // other finished row of that computer in between that is not a repeat (a
    // connect, a direct path that worked) ends the run; repeats of other
    // actions (each attempt's report row) do not.
    let action = spans[at].action.clone();
    let mine = |span: &Span| span.group.as_ref() == Some(&group);
    let Some(before) = spans
        .iter()
        .take(at)
        .rposition(|span| mine(span) && span.action == action)
    else {
        return;
    };
    let broken = spans
        .iter()
        .take(at)
        .skip(before + 1)
        .any(|span| mine(span) && span.end.is_some() && span.repeat.is_none());
    if broken || spans[before].repeat != Some(kind) || spans[before].end.is_none() {
        return;
    }
    if let Some(old) = spans.remove(before) {
        let span = &mut spans[at - 1];
        span.times = old.times.saturating_add(1);
        span.first_wall_ms = old.first_wall_ms;
    }
}

fn public(span: &Span) -> MobilePerfSpan {
    let now = span.end.unwrap_or_else(totals);
    MobilePerfSpan {
        id: span.id,
        action: span.action.clone(),
        key: span.key.clone(),
        started_at_ms: span.wall_ms,
        marks: span
            .marks
            .iter()
            .map(|(name, ms)| MobilePerfMark {
                name: name.clone(),
                ms: *ms,
            })
            .collect(),
        calls: now[0].saturating_sub(span.base[0]),
        bytes_in: now[1].saturating_sub(span.base[1]),
        bytes_out: now[2].saturating_sub(span.base[2]),
        done: span.end.is_some(),
        note: repeat_note(span),
    }
}

/// The note, with how many times in a row and over how long when it repeated.
fn repeat_note(span: &Span) -> Option<String> {
    if span.times < 2 {
        return span.note.clone();
    }
    let minutes = span.wall_ms.saturating_sub(span.first_wall_ms) / 60_000;
    let over = if minutes == 0 {
        "under a minute".to_string()
    } else {
        format!("{minutes} min")
    };
    let count = format!("×{} over {over}", span.times);
    Some(match &span.note {
        Some(note) => format!("{note} · {count}"),
        None => count,
    })
}

fn kb(bytes: u64) -> String {
    if bytes < 1024 {
        format!("{bytes} B")
    } else {
        format!("{:.1} KB", bytes as f64 / 1024.0)
    }
}

fn render(span: &MobilePerfSpan) -> String {
    let marks = span
        .marks
        .iter()
        .map(|mark| format!("{} {}ms", mark.name, mark.ms))
        .collect::<Vec<_>>()
        .join(", ");
    let mut line = format!("{} {}", span.action, span.key);
    if !marks.is_empty() {
        line.push_str(": ");
        line.push_str(&marks);
    }
    line.push_str(&format!(
        " | {} calls, {} in, {} out",
        span.calls,
        kb(span.bytes_in),
        kb(span.bytes_out)
    ));
    if let Some(note) = &span.note {
        line.push_str(&format!(" | {note}"));
    }
    if !span.done {
        line.push_str(" | still open");
    }
    line
}

#[cfg(target_os = "android")]
pub(crate) fn log(line: &str) {
    use std::ffi::CString;
    #[link(name = "log")]
    extern "C" {
        fn __android_log_write(priority: i32, tag: *const i8, text: *const i8) -> i32;
    }
    if let (Ok(tag), Ok(text)) = (CString::new("MoussePerf"), CString::new(line)) {
        // SAFETY: both pointers are valid NUL-terminated strings for the call.
        unsafe {
            __android_log_write(4, tag.as_ptr().cast(), text.as_ptr().cast());
        }
    }
}

#[cfg(not(target_os = "android"))]
pub(crate) fn log(line: &str) {
    if std::env::var_os("MOUSSE_PERF_LOG").is_some() {
        eprintln!("[perf] {line}");
    }
}

/// Start a span from the app, `ago_ms` before now (such as the process start).
#[uniffi::export]
pub fn perf_begin(action: String, key: String, ago_ms: u64) -> u64 {
    begin_ago(&action, &key, Duration::from_millis(ago_ms.min(600_000)))
}

#[uniffi::export]
pub fn perf_mark(span: u64, name: String) {
    mark(span, &name);
}

#[uniffi::export]
pub fn perf_end(span: u64) {
    end(span);
}

/// The kept spans, oldest first.
#[uniffi::export]
pub fn perf_spans() -> Vec<MobilePerfSpan> {
    SPANS.lock().unwrap().iter().map(public).collect()
}

/// The kept spans as text, newest first, for the speed log and its copy button.
#[uniffi::export]
pub fn perf_report() -> String {
    let spans = perf_spans();
    if spans.is_empty() {
        return "Nothing measured yet.".into();
    }
    spans
        .iter()
        .rev()
        .map(render)
        .collect::<Vec<_>>()
        .join("\n")
}

pub(crate) fn cut(text: &str, max: usize) -> String {
    let mut end = text.len().min(max);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_record_is_a_finished_row_with_its_whole_note() {
        let note = format!("unanswered; try 2; {}", "x".repeat(300));
        let id = record(
            "quic report",
            "0123456789abcdef0123",
            "g-record",
            &note,
            None,
        );
        let span = perf_spans()
            .into_iter()
            .rev()
            .find(|span| span.action == "quic report")
            .unwrap();
        assert!(span.done);
        assert_eq!(span.key, "0123456789abcdef");
        assert_eq!(span.note.as_deref(), Some(note.as_str()));
        let report = perf_report();
        assert!(report.contains("quic report 0123456789abcdef"), "{report}");
        assert!(report.contains(&note), "{report}");
        // Kept in the speed log only, never written to the platform log.
        let logged = SPANS
            .lock()
            .unwrap()
            .iter()
            .find(|span| span.id == id)
            .map(|span| span.to_log);
        assert_eq!(logged, Some(false));
    }

    #[test]
    fn spans_keep_first_marks_and_count_only_their_own_window() {
        count_call();
        let timer = Timer::start("open thread", "abcdef0123456789xyz");
        count_call();
        count_in(2048);
        timer.mark("first content");
        timer.mark("first content");
        timer.note("relay");
        let id = timer.id();
        drop(timer);
        count_call();
        let span = perf_spans().into_iter().find(|span| span.id == id).unwrap();
        assert_eq!(span.key, "abcdef0123456789");
        assert_eq!(span.marks.len(), 1);
        assert!(span.done);
        assert!(span.calls >= 1 && span.bytes_in >= 2048);
        assert_eq!(span.note.as_deref(), Some("relay"));
        assert!(perf_report().contains("open thread abcdef0123456789: first content"));
    }

    fn rows(action: &str, key: &str) -> Vec<MobilePerfSpan> {
        perf_spans()
            .into_iter()
            .filter(|span| span.action == action && span.key == key)
            .collect()
    }

    fn attempt(action: &str, key: &str, note: &str, kind: Option<&'static str>) {
        attempt_of(action, key, &format!("{key}-full-id"), note, kind);
    }

    fn attempt_of(action: &str, key: &str, group: &str, note: &str, kind: Option<&'static str>) {
        let timer = Timer::start_in(action, key, group);
        timer.note(note);
        if let Some(kind) = kind {
            timer.repeating(kind);
        }
    }

    const FAILED: Option<&str> = Some("failed");

    /// Failed attempts in a row for one computer are one row with a count, the
    /// newest result and the newest place in the log; another computer's stay
    /// apart, and one that is not a repeat (a success) starts a new row.
    #[test]
    fn repeated_failures_fold_into_one_row_with_a_count() {
        for _ in 0..5 {
            attempt("quic-fold", "mac00001", "unanswered", FAILED);
        }
        attempt("quic-fold", "pc000002", "unanswered", FAILED);
        attempt("quic-fold", "mac00001", "deadline", FAILED);
        let mac = rows("quic-fold", "mac00001");
        assert_eq!(mac.len(), 1, "{mac:?}");
        assert_eq!(
            mac[0].note.as_deref(),
            Some("deadline · ×6 over under a minute")
        );
        let pc = rows("quic-fold", "pc000002");
        assert_eq!(pc.len(), 1);
        assert_eq!(pc[0].note.as_deref(), Some("unanswered"));
        // Newest place: the folded row comes after the other computer's.
        let spans = perf_spans();
        let at = |key: &str| {
            spans
                .iter()
                .rposition(|s| s.action == "quic-fold" && s.key == key)
        };
        assert!(at("mac00001") > at("pc000002"));

        // A success is its own row, and the failures after it count afresh.
        attempt("quic-fold", "mac00001", "moving", None);
        attempt("quic-fold", "mac00001", "unanswered", FAILED);
        attempt("quic-fold", "mac00001", "unanswered", FAILED);
        let notes: Vec<_> = rows("quic-fold", "mac00001")
            .into_iter()
            .map(|span| span.note.unwrap_or_default())
            .collect();
        assert_eq!(
            notes,
            [
                "deadline · ×6 over under a minute",
                "moving",
                "unanswered · ×2 over under a minute"
            ]
        );
    }

    /// Waits of another kind keep their own row, so they never hide the last
    /// failure's reason or count as failures.
    #[test]
    fn misses_of_another_kind_keep_their_own_row() {
        attempt("quic-kind", "mac00003", "unanswered", FAILED);
        attempt("quic-kind", "mac00003", "unanswered", FAILED);
        for _ in 0..4 {
            attempt("quic-kind", "mac00003", "path turn taken", Some("later"));
        }
        attempt("quic-kind", "mac00003", "unanswered", FAILED);
        let notes: Vec<_> = rows("quic-kind", "mac00003")
            .into_iter()
            .map(|span| span.note.unwrap_or_default())
            .collect();
        assert_eq!(
            notes,
            [
                "unanswered · ×2 over under a minute",
                "path turn taken · ×4 over under a minute",
                "unanswered"
            ]
        );
    }

    fn row(id: u64, key: &str, repeat: Option<&'static str>) -> Span {
        Span {
            id,
            action: "quic".into(),
            key: key.into(),
            started: Instant::now(),
            wall_ms: 0,
            base: [0; 3],
            marks: Vec::new(),
            end: Some([0; 3]),
            note: None,
            group: Some(format!("{key}-full")),
            repeat,
            times: 1,
            first_wall_ms: 0,
            to_log: true,
        }
    }

    /// With the log full, a repeat that folds takes no other row: the oldest
    /// unrelated row stays, and the run keeps its count.
    #[test]
    fn a_fold_in_a_full_log_drops_no_other_row() {
        let mut spans: VecDeque<Span> = (0..KEEP as u64 - 1)
            .map(|i| row(i, "other", None))
            .collect();
        spans.push_back(row(1_000, "mac", Some("failed")));
        let mut new = row(1_001, "mac", Some("failed"));
        new.end = None;
        spans.push_back(new);
        let at = spans.len() - 1;
        spans[at].end = Some([0; 3]);
        fold_repeat(&mut spans, at);
        trim(&mut spans);
        assert_eq!(spans.len(), KEEP);
        assert_eq!(
            spans.front().map(|s| s.id),
            Some(0),
            "an unrelated row was dropped"
        );
        assert_eq!(spans.back().map(|s| (s.id, s.times)), Some((1_001, 2)));
    }

    /// Past KEEP without a fold, the oldest finished row goes, not a running one.
    #[test]
    fn trimming_drops_the_oldest_finished_row() {
        let mut running = row(0, "open", None);
        running.end = None;
        let mut spans: VecDeque<Span> = std::iter::once(running)
            .chain((1..=KEEP as u64).map(|i| row(i, "other", None)))
            .collect();
        trim(&mut spans);
        assert_eq!(spans.len(), KEEP);
        assert_eq!(spans.front().map(|s| s.id), Some(0));
        assert_eq!(spans.get(1).map(|s| s.id), Some(2));
    }

    /// Two computers whose short keys are the same keep their own rows and
    /// their own counts, also when their misses alternate.
    #[test]
    fn computers_with_the_same_short_key_do_not_fold_together() {
        for _ in 0..3 {
            attempt_of(
                "quic-twins",
                "abcd1234",
                "abcd1234-mac",
                "unanswered",
                FAILED,
            );
            attempt_of("quic-twins", "abcd1234", "abcd1234-pc", "deadline", FAILED);
        }
        let notes: Vec<_> = rows("quic-twins", "abcd1234")
            .into_iter()
            .map(|span| span.note.unwrap_or_default())
            .collect();
        assert_eq!(
            notes,
            [
                "unanswered · ×3 over under a minute",
                "deadline · ×3 over under a minute"
            ]
        );
    }

    /// Another row of the same computer between two misses (a direct path that
    /// worked, a reconnect) ends the run: the next miss counts afresh.
    #[test]
    fn another_row_of_the_computer_ends_a_run() {
        let group = "mac00004-full-id";
        attempt_of("quic", "mac00004", group, "unanswered", FAILED);
        attempt_of("direct", "mac00004", group, "lan", None);
        attempt_of("quic", "mac00004", group, "unanswered", FAILED);
        attempt_of("quic", "mac00004", group, "unanswered", FAILED);
        let notes: Vec<_> = rows("quic", "mac00004")
            .into_iter()
            .map(|span| span.note.unwrap_or_default())
            .collect();
        assert_eq!(notes, ["unanswered", "unanswered · ×2 over under a minute"]);
    }

    /// Each attempt's report row folds with the computer's earlier failed
    /// reports, and the attempt rows fold too: report rows in between do not
    /// end the attempt rows' run, and a success ends both.
    #[test]
    fn report_rows_fold_alongside_attempt_rows() {
        let group = "mac00005-full-id";
        for n in 1..=3 {
            let timer = Timer::start_in("quic-r", "mac00005", group);
            record(
                "quic-r report",
                "mac00005",
                group,
                &format!("unanswered; try {n}"),
                Some("unanswered"),
            );
            timer.note("unanswered");
            timer.repeating("failed");
        }
        let timer = Timer::start_in("quic-r", "mac00005", group);
        record("quic-r report", "mac00005", group, "won; try 4", None);
        timer.note("moving");
        drop(timer);
        let notes = |action: &str| -> Vec<String> {
            rows(action, "mac00005")
                .into_iter()
                .map(|span| span.note.unwrap_or_default())
                .collect()
        };
        assert_eq!(
            notes("quic-r"),
            ["unanswered · ×3 over under a minute", "moving"]
        );
        assert_eq!(
            notes("quic-r report"),
            ["unanswered; try 3 · ×3 over under a minute", "won; try 4"]
        );
    }

    /// A span without a group never folds.
    #[test]
    fn a_span_without_a_group_never_folds() {
        for _ in 0..2 {
            let timer = Timer::start("quic-nogroup", "k0000001");
            timer.repeating("failed");
        }
        assert_eq!(rows("quic-nogroup", "k0000001").len(), 2);
    }

    /// The count says over how long the repeats ran.
    #[test]
    fn a_repeat_note_names_the_time_it_covers() {
        let mut span = Span {
            id: 0,
            action: "quic".into(),
            key: "k".into(),
            started: Instant::now(),
            wall_ms: 10 * 60_000,
            base: [0; 3],
            marks: Vec::new(),
            end: None,
            note: None,
            group: Some("k".into()),
            repeat: Some("failed"),
            times: 8,
            first_wall_ms: 60_000,
            to_log: true,
        };
        assert_eq!(repeat_note(&span).as_deref(), Some("×8 over 9 min"));
        span.times = 1;
        assert_eq!(repeat_note(&span), None);
    }
}
