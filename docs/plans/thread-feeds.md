# Thread feeds: follow only what is on screen

Status: chosen design, level 2, reviewed once. Replaces the approach in [#56](https://github.com/mousse-agent/mousse-client/pull/56).

## The problem

Opening more than 16 threads in a few minutes makes the phone show "Could not update this thread: rate_limited" or "Could not open this thread: rate_limited". The error clears about 10 minutes after the person stops opening threads, or when Mousse restarts on the computer.

Each open takes a private display stream on the computer. The computer keeps at most 16 per device (`PRIVATE_THREAD_STREAMS_PER_READER`) and 32 in total (`PRIVATE_THREAD_STREAMS_TOTAL`), and refuses beyond that. The phone never sends `routed.stream.close`. When the person leaves a thread, the phone stays subscribed for 4 more minutes (`WARM_LEASE_MS`), and read-ahead opens up to 3 recent threads without a tap. So ordinary browsing fills the quota.

### What is wrong at the root

The computer treats a device's stream as a place the reader must hand back, and refuses when all are taken. The phone treats the same stream as a cache it may keep, and never hands it back. Nobody owns letting go. A stream holds only display state that can be rebuilt, so a full quota should evict, not refuse.

### Flows

1. **App opens.** The phone shows the saved list and follows the one list feed. It opens no thread by itself.
2. **Tap a thread.** The phone shows the saved copy at once, then opens the thread and follows from the saved position. The computer sends a replay if it still holds the stream, or a snapshot if not.
3. **Leave and come back.** Leaving saves the copy and unsubscribes at once. Coming back to one of the last 4 threads costs one open and a short replay.
4. **Flick through 20+ threads.** No error, on an old or a new computer.
5. **Background, network change, reconnect.** The engine's 3-minute grace covers short trips. After a drop, the on-screen thread opens again on the new session.
6. **Failure.**
   - A new generation or a long absence: the snapshot replaces the saved copy.
   - The stream of an on-screen thread ends: the phone opens the thread again.
   - Capacity refusal: the phone keeps what is on screen (the saved copy, or the loading state for a thread with no saved copy), shows it as catching up with no error line, and retries quietly.
   - Final, with no retry: `thread_not_found`, `not_found`, `stream_unknown`, `revoked`, `bad_request`, and `forbidden` on the open itself.

### Rules that must hold

1. Opening any number of threads one after another never shows `rate_limited`.
2. A phone keeps a live subscription only for threads on screen.
3. A phone holds at most 5 thread streams on a computer: the ones on screen plus the 4 it left most recently. It closes the rest with `routed.stream.close`.
4. A close and a later open of the same thread reach the computer in that order.
5. The computer never ends a running agent turn to make room. It only drops display streams.
6. Whenever the computer ends a stream that has a reader (eviction or close), the reader is told.
7. A reader that opens a thread mid-reply sees the reply's current text, even if no new update arrives.
8. Phones already shipped stop seeing the error once only the computer is updated.

### Fixed and free

- **Fixed:** no new wire message or field, no protocol test-vector change; the saved thread format; desktop-to-desktop attachments keep their current policy; legacy Mousse ID sessions (`PathSession`, iOS) keep shared streams and are out of scope.
- **Free:** the phone's warm period for thread streams and its network read-ahead may be deleted; caps on either side may change.

## The design

| State | Owner | Lifetime |
|---|---|---|
| Saved copy (`ThreadCache`) | Phone | The only thing the phone keeps for a thread that is off screen. Draws the first frame. |
| Live subscription | Phone | Only while the thread is on screen. Ends when the last view leaves, with no timer. |
| Held list | Phone: `EngineMousseConnection`, per computer `nodeId`, kept across reconnects, cleared when the computer is forgotten | Threads whose open has started and that are not closed yet: what is on screen, the 4 left most recently, and failed closes waiting to be sent again. |
| Private thread stream and prepared snapshot | Computer | A per-device cache. The computer may drop an unread stream at any time and rebuilds it on the next open. |

The phone never assumes the computer still holds a stream, and the computer never assumes a phone will let go of one.

### Phone

Applies to routed sessions with private thread streams only.

- **No warm period for thread streams.** Leaving unsubscribes at once. Lists, terminals and bot streams keep their current warm period.
- **No network read-ahead.** `prefetch` keeps loading saved copies from disk into memory (so the first frame can be drawn at once) and stops opening threads over the network.
- **Held list.** A thread enters the held list when its open starts, so leaving mid-open still leads to a close. When more than 4 left threads are held, the oldest is closed. A close that fails stays on the list and is sent again on the next open, reconnect or capacity refusal.
- **Ordering.** Opens and closes of one thread run one at a time, in order. Repeated taps of one thread share one open.
- **Cancellable open.** `openThread` gives the caller its release handle before the open settles, so leaving during the open or during retries cancels them.
- **Capacity refusal** (`rate_limited`, or the helper's `RefusedStream`): close every held thread that is not on screen, then retry at 1 s, 3 s and 10 s, then every 30 s while the thread is on screen. Retry at once on reconnect. The thread shows a `catchingUp` flag on `ThreadDisplayState`, drawn with the existing reconnecting indicator, and no error line.
- **Stream ended under an on-screen thread** (an end from the computer, or `forbidden` from `subscribe` or `snapshot` without a policy reason such as `blocked` or `setting_off`): open the thread again. At most 3 reopens a minute; after that, show the existing "stopped updating" note.
- **Error mapping.** `RefusedStream` maps to `rate_limited`, not `peer_offline` (from #56). `thread_not_found` joins `GONE`.

### Computer

Owned by the desktop app (`mousse-agent/mousse`). The per-device cap stays 16 and the total stays 32; they stay well under the engine's 32 app streams per connection.

**Which streams count as read.** A thread stream is read when it has a subscriber that has not ended, including one still replaying or receiving a snapshot, or when it was opened in the last 5 seconds (the gap before the first subscribe). Today `EngineHost.serves()` is true only after catch-up; that check alone is not enough.

**Open order.** Each `ActiveThread` gets a counter that rises on every open of it, including a reopen of a stream already held. The idle sweep does not touch it. "Least recently opened" means the lowest counter.

**Making room.** Instead of refusing a private thread stream, in this order:

1. When the device is at 16: its unread thread streams with no running turn, least recently opened first; then its unread thread streams with a running turn. The turn is untouched.
2. When the device is still at 16: its least recently opened read stream, never the one being opened. A shipped phone's warm subscriptions are dropped this way; it ignores the end of a warm stream.
3. When the total is at 32: other devices' unread thread streams, in the order of step 1.
4. Refuse with `rate_limited` only when every stream is read by another device.

Only `kind === 'thread'` streams are ever evicted. When the pool of all private streams (96) is full, an open of any kind may evict unread thread streams, in the order of step 1.

**Telling the reader.** Eviction and `routed.stream.close` both end the stream through `peers.failStream`, with an existing end code that a shipped phone already treats as a stream end. The desktop change names the code it uses.

**Shared preparation.** Opens still being prepared count against the caps. Duplicate opens of one thread share one preparation; each caller still runs its own `stillAllowed` check after it, so one caller giving up does not cancel the other.

**A reply in progress.** When a reader catches up on a thread with a reply in progress, the computer sends it the latest streaming delta of that reply. A delta carries the whole message so far, so the reader shows the current text without a snapshot and without wiping newer deltas. This also covers a turn that started while the thread was off screen.

The 10-minute idle release stays.

### Old against new

| Phone | Computer | Result |
|---|---|---|
| Shipped | New | No error. Step 1 frees unread streams, and step 2 drops warm subscriptions, which the shipped phone ignores. Mid-reply text appears on open. |
| New | Shipped | No error. At most 5 thread streams held, and closes are sent. Mid-reply text appears with the reply's next update, as today. |
| New | New | Eviction almost never runs. |

## Rejected

- **Close on every leave** (Proposer B): a return to a recent thread would often rebuild the whole snapshot. Keeping the last 4 makes returns cheap at little cost.
- **A recovery marker on disk for evicted streams** (Proposer B): extra stored state to save a shipped phone's rare dead view, which already shows "stopped updating".
- **Letting a device go past 16 with subscribed streams, up to 32** (Proposer A): a shipped phone hits the engine's 32 app streams per connection first and gets `RefusedStream`, and one phone could fill the computer-wide 32 and lock out other devices.
- **A fresh snapshot on open when the thread is mid-reply** (Proposer B): on a stream that was never truncated, the computer replays the old snapshot and no reply text, and a snapshot applied on the phone clears newer live text. Resending the latest delta is simpler and also fixes shipped phones.
- **Only the computer change** (the smallest change): it stops the error for shipped phones but keeps hidden traffic, and a new phone on an old computer still fails.
- **#56 as written**: caps warm subscriptions at 4 and retries up to 3 times, but keeps 4 minutes of hidden traffic per thread and still depends on the computer for shipped phones. Its close, ordering, retry and `RefusedStream` parts are reused.

## Marks

Both proposals had the same shape, so no judge ran. A Gemini 4 Neon review checked this document against the code; its findings are folded in above. Against the rubric:

- **One owner per state:** met. See the table.
- **Rules kept by structure:** met. The held list and the per-thread queue own release and ordering. Eviction lives in one function on the computer.
- **The next two features fit:** met. A tablet split view is two threads on screen. Several devices following the same threads are separate per-device quotas.
- **Each part replaceable:** met. Either side reverts alone.
- **No compatibility layer without its removal:** met. There is none.
- **Shipped phones fixed by the computer alone:** met.
- **A cheap return to a recent thread:** met for the last 4.
- **No background traffic for threads left behind:** met.

## Costs

- A thread never opened before shows a spinner, because nothing is opened ahead.
- Coming back to an older thread costs one extra round trip.

## Revisit when

- People often go back to threads more than 4 steps back.
- Profiles show evictions running often on new phones.

## Proof

- **Computer:** a fake shipped phone opens 40 threads without closing any, some with running turns; the last thread still streams its reply. A second device keeps one thread open throughout and is never refused. A stream mid-snapshot is never evicted. A reader that opens a thread mid-reply gets the current text.
- **Phone (`npm test`):** flicking through 20 threads holds at most 5; leaving mid-open sends a close; a failed close is sent again; A → B → A with a delayed close; quiet retry after a refusal, cancelled on leave; reopen after a stream ends, capped at 3 a minute; the held list survives a reconnect.
- **Not checked without a device:** the real 20-thread flick on a phone against a real computer.
