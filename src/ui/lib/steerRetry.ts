// A steer that came before the reply's turn started (the reply is queued, starting, or between a watch's wake-ups):
// the computer queued the message but could not move it into the reply yet. The phone tries again quietly for a
// while, and the queued message says "Will steer when the thread starts" meanwhile; it is never an error. Once the
// reply runs, the message joins it; if it never does in time, the message simply stays queued and goes after it.
import { useSyncExternalStore } from 'react'
import type { ComputerSession } from '../../connection/types'
import { isSteerNotReady } from '../../connection/types'

/** How long a steer is tried again before the message is left to go after the reply (docs/connection.md: ~45 s). */
export const STEER_RETRY_MS = 45_000
const RETRY_DELAYS_MS = [1_000, 2_000, 3_000, 5_000]

const waiting = new Map<string, ReadonlySet<string>>()
/** Messages whose retry was stopped (the person removed them): no further try is sent for them. */
const stopped = new Set<string>()
const listeners = new Set<() => void>()
const NONE: ReadonlySet<string> = new Set()

const keyOf = (nodeId: string, threadId: string) => `${nodeId}.${threadId}`

function mark(key: string, itemId: string, on: boolean): void {
  const now = waiting.get(key) ?? NONE
  if (now.has(itemId) === on) return
  const next = new Set(now)
  if (on) next.add(itemId)
  else next.delete(itemId)
  if (next.size) waiting.set(key, next)
  else waiting.delete(key)
  for (const listener of listeners) listener()
}

/**
 * Tries to move the queued `itemId` into the running reply again, quietly, until it goes, it leaves the queue, the
 * computer refuses it for another reason, or `STEER_RETRY_MS` is over. A second call for the same item joins the first.
 */
export function retrySteer(session: ComputerSession, threadId: string, itemId: string, expectedRunId?: string): void {
  const key = keyOf(session.nodeId, threadId)
  if (waiting.get(key)?.has(itemId)) return
  const stop = `${key}|${itemId}`
  stopped.delete(stop)
  mark(key, itemId, true)
  const until = Date.now() + STEER_RETRY_MS
  void (async () => {
    try {
      for (let tries = 0; Date.now() < until; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[Math.min(tries, RETRY_DELAYS_MS.length - 1)]))
        // Out of time after the wait (a timer the background held back may fire late): it stays queued, to go next.
        // Removed meanwhile: no try goes for it.
        if (Date.now() >= until || stopped.has(stop)) return
        const state = session.state()
        // A closed session never opens again (the next one is new): the message stays queued, its note goes.
        if (state === 'closed') return
        if (state !== 'open') continue
        try {
          // Resolves once it went into the reply, or once the message left the queue on its own (it started).
          await session.steerQueued(threadId, itemId, expectedRunId)
          return
        } catch (error) {
          if (!isSteerNotReady(error)) return
        }
      }
    } finally {
      stopped.delete(stop)
      mark(key, itemId, false)
    }
  })()
}

/** Stops moving `itemId` into the reply (the person removed it): no try is sent for it from now on. */
export function stopSteer(nodeId: string, threadId: string, itemId: string): void {
  const key = keyOf(nodeId, threadId)
  if (!waiting.get(key)?.has(itemId)) return
  stopped.add(`${key}|${itemId}`)
  mark(key, itemId, false)
}

/** The queued messages of a thread that wait to be moved into its reply. */
export function useSteersWaiting(nodeId: string, threadId: string): ReadonlySet<string> {
  const key = keyOf(nodeId, threadId)
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    () => waiting.get(key) ?? NONE,
    () => waiting.get(key) ?? NONE,
  )
}
