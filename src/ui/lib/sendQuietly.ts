// Tries a thread message with pictures or files again while the link drops, as the outbox does for bot messages
// (docs/connection.md): with the same key on every attempt, a backoff, and for about a minute after the drop. An
// attempt that went on for a while was getting through, so its drop starts the window again.
import { isLinkDown, isUnreachable } from '../../connection/types'
import { OUTBOX_GIVE_UP_MS, OUTBOX_LONG_ATTEMPT_MS, OUTBOX_RETRY_DELAYS_MS } from '../../connection/outbox'

export interface QuietOptions {
  delaysMs?: number[]
  giveUpAfterMs?: number
  longAttemptMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

/** Whether a send failed only because the computer could not be reached just then (no link, or it dropped). */
export function triesAgain(failure: unknown): boolean {
  return failure === undefined || isUnreachable(failure) || isLinkDown(failure)
}

/**
 * Runs `attempt` (told whether it is the first) until it sends, a failure is not a dropped link, or the window is over.
 * Answers whether it was sent; the last attempt's failure stays with the caller.
 */
export async function sendQuietly(attempt: (first: boolean) => Promise<true | { failure: unknown }>, options: QuietOptions = {}): Promise<boolean> {
  const delays = options.delaysMs ?? OUTBOX_RETRY_DELAYS_MS
  const window = options.giveUpAfterMs ?? OUTBOX_GIVE_UP_MS
  const long = options.longAttemptMs ?? OUTBOX_LONG_ATTEMPT_MS
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  let until = now() + window
  for (let tries = 0; ; tries++) {
    const started = now()
    const result = await attempt(tries === 0)
    if (result === true) return true
    if (now() - started >= long) {
      until = now() + window
      tries = 0
    }
    const wait = delays[Math.min(tries, delays.length - 1)] ?? 0
    if (!triesAgain(result.failure) || now() + wait > until) return false
    await sleep(wait)
  }
}
