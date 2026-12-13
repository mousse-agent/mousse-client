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
    let mut spans = SPANS.lock().unwrap();
    if spans.len() == KEEP {
        spans.pop_front();
    }
    spans.push_back(Span {
        id,
        action: cut(action, 48),
        key: cut(key, 16),
        started,
        wall_ms: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |since| since.as_millis() as u64)
            .saturating_sub(ago.as_millis() as u64),
        base: totals(),
        marks: Vec::new(),
        end: None,
        note: None,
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
/// result to show as it is, such as a direct QUIC attempt's report.
#[cfg_attr(not(feature = "quic"), allow(dead_code))]
pub(crate) fn record(action: &str, key: &str, note: &str) {
    let id = begin_ago(action, key, Duration::ZERO);
    with_span(id, |span| span.note = Some(cut(note, RECORD_NOTE)));
    end(id);
}

/// The longest note [`record`] keeps.
#[cfg_attr(not(feature = "quic"), allow(dead_code))]
const RECORD_NOTE: usize = 400;

fn set_note(id: u64, note: &str) {
    with_span(id, |span| span.note = Some(cut(note, 48)));
}

pub(crate) fn end(id: u64) {
    let mut line = None;
    with_span(id, |span| {
        if span.end.is_none() {
            span.end = Some(totals());
            line = Some(render(&public(span)));
        }
    });
    if let Some(line) = line {
        log(&line);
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
        note: span.note.clone(),
    }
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
    fn a_record_is_a_finished_row_with_its_whole_note() {
        let note = format!("unanswered; try 2; {}", "x".repeat(300));
        record("quic report", "0123456789abcdef0123", &note);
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
}
