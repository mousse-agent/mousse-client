// A share not yet put into a chat can't say for which computer it was meant: whenever any computer's phone changes
// hands, Android is told (`shareHandedOver`) and lets go of every share it took before, and the page refuses one
// stamped before. Counted by Android, not by the clock, and kept there for the app's process. A report Android does
// not answer in time leaves shares refused until a report made again is answered, also by a page made again meanwhile.
//
// Tested (tests/ui/handoverSharedFiles.test.tsx, with a fake of Android's side run in Capacitor's order): shares from
// before a handover refused as they come, before the picker shows, and as picked; reports failed, unanswered, or
// answered late or out of order; a page made again with the flag, or without it; storage that keeps failing (each new
// page tells Android again) and storage that failed only for a moment (Android lets go of every share taken for an
// earlier page, so a page loaded again never gets one, also one checked just before it loaded); a share that opened
// the app; Capacitor handing the screen's intent over twice; a share reopened from recents or restored after the app
// was killed.
// Not run on a phone: the Java itself (CI only compiles it), Android restoring a killed app, the WebView loading a
// page again, and the real timing. A device run can confirm those flows end to end; it can't force every race.
// Limits: any computer's handover lets a share not yet in a chat go; the same person's unpicked share goes once the
// app was killed or its page loaded again; while storage keeps failing, a share that opened the app is refused; an
// Android side without the report can't tell a late notice from a fresh share.
import { shareHandedOver, type PendingShare } from '../lib/sharedItems'

/** How long a report may wait for Android's answer, and how long before one is made again (doubling up to the most). */
export const reportTiming = { timeoutMs: 2_000, firstRetryMs: 2_000, maxRetryMs: 30_000 }

/** Handovers found by this page. */
let found = 0
/** The most handovers found that Android has answered a report for: shares are judged by its count once it reaches `found`. */
let answeredUpTo = 0
/** Android's count in its latest answer: a share stamped below it was taken before a handover. */
let acknowledged = 0
/** Reports still waiting for an answer, within their time. */
let waiting = 0
/** Android has no such report (an older build): only what the page saw is known. */
let unsupported = false
let retry: ReturnType<typeof setTimeout> | undefined
let retryMs = 0
let waiters: Array<() => void> = []
/** Whether this page looked for a report the page before it left unanswered. */
let resumed = false

/**
 * Kept on the phone while a handover is not answered by Android: a page made again before the answer (Android's
 * process going on) tells Android again before it takes a share. It holds only that.
 */
const OUTSTANDING = 'mousse.share.handoverReport'

function outstanding(on: boolean): void {
  try {
    if (on) globalThis.localStorage?.setItem(OUTSTANDING, '1')
    else globalThis.localStorage?.removeItem(OUTSTANDING)
  } catch {
    // Storage that fails is not trusted on the next page (`maybeOutstanding`).
  }
}

/**
 * Whether the page before this one may have left a report unanswered: its flag is set, or the storage can't be
 * trusted to have kept it (it throws, or a write fails now, as one may have failed then).
 */
function maybeOutstanding(): boolean {
  try {
    const storage = globalThis.localStorage
    if (!storage) return true
    if (storage.getItem(OUTSTANDING) === '1') return true
    storage.setItem(OUTSTANDING, '0')
    storage.removeItem(OUTSTANDING)
    return false
  } catch {
    return true
  }
}

/** A report the page before this one may have left unanswered counts as a handover found now, told again. */
function resume(): void {
  if (resumed) return
  resumed = true
  if (!maybeOutstanding()) return
  found += 1
  report()
}

/** Tells Android of every handover found so far; answered or not, within `reportTiming.timeoutMs`. */
function report(): void {
  const upTo = found
  let timedOut = false
  waiting += 1
  const done = () => {
    waiting -= 1
    if (answeredUpTo < found && !unsupported) retryLater()
    if (!waiting) for (const wake of waiters.splice(0)) wake()
  }
  const timer = setTimeout(() => { timedOut = true; done() }, reportTiming.timeoutMs)
  outstanding(true)
  void shareHandedOver().then((answer) => {
    // An answer that comes late still counts: Android counted it.
    if (answer === 'unsupported') unsupported = true
    else if (answer !== undefined) {
      acknowledged = Math.max(acknowledged, answer)
      answeredUpTo = Math.max(answeredUpTo, upTo)
      retryMs = 0
    }
    if (unsupported || answeredUpTo >= found) outstanding(false)
    if (timedOut) return
    clearTimeout(timer)
    done()
  })
}

function retryLater(): void {
  if (retry) return
  retryMs = Math.min(retryMs ? retryMs * 2 : reportTiming.firstRetryMs, reportTiming.maxRetryMs)
  retry = setTimeout(() => {
    retry = undefined
    if (answeredUpTo < found) report()
  }, retryMs)
}

/** A computer's phone changed hands: Android is told at once, whether or not a share is known here. */
export function handOverShares(): void {
  resume()
  found += 1
  report()
}

/** Handovers found by this page so far: kept with a share as it comes, for `staleShare`. */
export function handoversFound(): number {
  resume()
  return found
}

/**
 * Whether a share is from before a handover, as known right now, so the caller acts on it in the same tick: true once
 * a handover was found since the page got it (at `seen` handovers found), Android's count is past its stamp, or Android
 * did not answer a report in time; false when not; undefined while a report waits for its answer (`handoversAnswered`,
 * then ask again).
 */
export function staleShare(share: PendingShare, seen: number): boolean | undefined {
  if (found > seen) return true
  if (!found || unsupported) return false
  if (answeredUpTo < found) return waiting ? undefined : true
  return (share.generation ?? -1) < acknowledged
}

/** Settles once no report waits for an answer within its time. */
export function handoversAnswered(): Promise<void> {
  return waiting ? new Promise((resolve) => { waiters.push(resolve) }) : Promise.resolve()
}

/** Forgets the handovers found, as a new page does (a report left unanswered stays on the phone); tests start clean. */
export function resetShareHandovers(): void {
  resumed = false
  found = 0
  answeredUpTo = 0
  acknowledged = 0
  waiting = 0
  unsupported = false
  if (retry) clearTimeout(retry)
  retry = undefined
  retryMs = 0
  waiters = []
}
