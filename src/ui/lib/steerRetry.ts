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
/** Which retry owns each message now (by `node.thread|item`): an older one that lost it changes nothing. */
const owners = new Map<string, symbol>()
/** A promote on its way for a message: true once it went into the reply. */
const inFlight = new Map<string, Promise<boolean>>()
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
export function retrySteer(session: ComputerSession, threadId: string, itemId: string, expectedRunId?: string, signal?: AbortSignal): void {
  const key = keyOf(session.nodeId, threadId)
  if (signal?.aborted || waiting.get(key)?.has(itemId)) return
  const id = `${key}|${itemId}`
  const token = Symbol(id)
  owners.set(id, token)
  const owns = () => owners.get(id) === token
  const clear = () => {
    if (!owns()) return
    owners.delete(id)
    mark(key, itemId, false)
  }
  signal?.addEventListener('abort', clear, { once: true })
  mark(key, itemId, true)
  const until = Date.now() + STEER_RETRY_MS
  void (async () => {
    try {
      for (let tries = 0; Date.now() < until; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[Math.min(tries, RETRY_DELAYS_MS.length - 1)]))
        // Out of time after the wait (a timer the background held back may fire late), or removed or taken over
        // meanwhile: no try goes. It stays queued, to go next.
        if (Date.now() >= until || !owns()) return
        const state = session.state()
        // A closed session never opens again (the next one is new): the message stays queued, its note goes.
        if (state === 'closed') return
        if (state !== 'open') continue
        // Resolves once it went into the reply, or once the message left the queue on its own (it started).
        const promote = signal ? session.steerQueued(threadId, itemId, expectedRunId, signal) : session.steerQueued(threadId, itemId, expectedRunId)
        const sending = promote.then(() => true, (error: unknown) => {
          if (isSteerNotReady(error)) return false
          throw error
        })
        const settled = sending.then((went) => went, () => false)
        inFlight.set(id, settled)
        try {
          if (await sending) return
        } catch {
          return
        } finally {
          if (inFlight.get(id) === settled) inFlight.delete(id)
        }
      }
    } finally {
      signal?.removeEventListener('abort', clear)
      clear()
    }
  })()
}

/**
 * Stops moving `itemId` into the reply (the person removed it): no try is sent for it from now on. Settles with
 * whether a promote already on its way took it into the reply, so a removal knows if there is still something to remove.
 */
export function stopSteer(nodeId: string, threadId: string, itemId: string): Promise<boolean> {
  const key = keyOf(nodeId, threadId)
  const id = `${key}|${itemId}`
  owners.delete(id)
  mark(key, itemId, false)
  return inFlight.get(id) ?? Promise.resolve(false)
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
