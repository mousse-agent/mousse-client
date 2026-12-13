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
    /// A repeat of the last span with the same action, key and kind folds into
    /// it ([`Timer::repeating`]); `None`: never folds.
    repeat: Option<&'static str>,
    /// How many spans this row stands for, and when the first began (Unix ms).
    times: u32,
    first_wall_ms: u64,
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

    /// Fold this span, when it ends, into the last one with the same action and
    /// key if that one was marked with the same `kind` too: a retry that keeps
    /// failing stays one row with a count instead of filling the log, and
    /// misses of another kind (a wait, a busy answer) keep their own row.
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
    if spans.len() == KEEP {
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
        repeat: None,
        times: 1,
        first_wall_ms: wall_ms,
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
                if let Some(span) = spans.iter().find(|span| span.id == id) {
                    line = Some(render(&public(span)));
                }
            }
        }
    }
    if let Some(line) = line {
        log(&line);
    }
}

/// The span at `at` just ended. If it repeats, and the last earlier span with its
/// action and key ended as a repeat of the same kind, that one is dropped and
/// counted in this one, which keeps the newer place in the log (so it is not the
/// next to go).
fn fold_repeat(spans: &mut VecDeque<Span>, at: usize) {
    let Some(kind) = spans[at].repeat else {
        return;
    };
    let (action, key) = (spans[at].action.clone(), spans[at].key.clone());
    let Some(before) = spans
        .iter()
        .take(at)
        .rposition(|span| span.action == action && span.key == key)
    else {
        return;
    };
    if spans[before].repeat != Some(kind) || spans[before].end.is_none() {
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

fn cut(text: &str, max: usize) -> String {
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
        let timer = Timer::start(action, key);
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
            repeat: Some("failed"),
            times: 8,
            first_wall_ms: 60_000,
        };
        assert_eq!(repeat_note(&span).as_deref(), Some("×8 over 9 min"));
        span.times = 1;
        assert_eq!(repeat_note(&span), None);
    }
}
