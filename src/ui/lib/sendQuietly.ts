// Tries a thread message with pictures or files again while the link drops, as the outbox does for bot messages
// (docs/connection.md): with the same key on every attempt, a backoff, and for about a minute with the computer
// connected; time spent waiting for the link does not count. An attempt that went on for a while was getting through, so
// its drop starts the window again.
import { isLinkDown, isUnreachable } from '../../connection/types'
import { OUTBOX_GIVE_UP_MS, OUTBOX_LONG_ATTEMPT_MS, OUTBOX_RETRY_DELAYS_MS } from '../../connection/outbox'

export interface QuietOptions {
  delaysMs?: number[]
  giveUpAfterMs?: number
  longAttemptMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  signal?: AbortSignal
  gateFirst?: boolean
}

/** Whether a send failed only because the computer could not be reached just then (no link, or it dropped). */
export function triesAgain(failure: unknown): boolean {
  return failure === undefined || isUnreachable(failure) || isLinkDown(failure)
}

/**
 * Runs `attempt` (told whether it is the first) until it sends, a failure is not a dropped link, or the window is over.
 * Before each try after the first, `gate` waits for the link and gives what the try goes through; a wait that brought the
 * link is not counted, and never starts the window again. Answers whether it was sent; the last
 * attempt's failure stays with the caller.
 */
export async function sendQuietly<T = undefined>(
  attempt: (first: boolean, opened: T | undefined) => Promise<true | { failure: unknown }>,
  options: QuietOptions & { gate?: () => Promise<T> } = {},
): Promise<boolean> {
  const signal = options.signal
  if (!signal) return trySends(attempt, options)
  if (signal.aborted) return false
  let stop!: () => void
  const cancelled = new Promise<false>((resolve) => { stop = () => resolve(false) })
  signal.addEventListener('abort', stop, { once: true })
  try {
    return await Promise.race([trySends(attempt, options), cancelled])
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

async function trySends<T>(
  attempt: (first: boolean, opened: T | undefined) => Promise<true | { failure: unknown }>,
  options: QuietOptions & { gate?: () => Promise<T> },
): Promise<boolean> {
  const { signal } = options
  const delays = options.delaysMs ?? OUTBOX_RETRY_DELAYS_MS
  const window = options.giveUpAfterMs ?? OUTBOX_GIVE_UP_MS
  const long = options.longAttemptMs ?? OUTBOX_LONG_ATTEMPT_MS
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  let until = now() + window
  for (let tries = 0; !signal?.aborted; tries++) {
    let result: true | { failure: unknown }
    let opened: T | undefined
    let gated = true
    if ((tries > 0 || options.gateFirst) && options.gate) {
      const asked = now()
      try {
        opened = await options.gate()
        until += now() - asked
      } catch (failure) {
        result = { failure }
        gated = false
      }
    }
    if (signal?.aborted) return false
    if (gated) {
      const started = now()
      result = await attempt(tries === 0, opened)
      if (signal?.aborted) return false
      if (result === true) return true
      if (now() - started >= long) {
        until = now() + window
        tries = 0
      }
    }
    const failure = (result! as { failure: unknown }).failure
    const wait = delays[Math.min(tries, delays.length - 1)] ?? 0
    if (!triesAgain(failure) || now() + wait > until) return false
    await sleep(wait)
  }
  return false
}
