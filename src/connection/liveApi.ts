// A part of a computer's session (its bots, speech, files...) that screens hold on to across reconnects. The object
// stays the same while the link drops and comes back, so a screen keeps its state and what it shows; each call goes to
// the session open at the time, waiting for the link when it is down. Calls named in `queued` go through the computer's
// outbox instead: they keep their order and idempotency key while the link is down (see docs/connection.md).
// Only reads (`waits`) wait for the link: an action without a key or a precondition, done later, could undo what
// changed on the computer meanwhile, so while the link is down it fails at once and the person can do it again.
import type { ComputerSession } from './types'
import { LinkDownError } from './types'
import type { Outbox } from './outbox'

export interface SessionSource {
  /** The open session, or the last one while the link is down; undefined before the first opened. */
  latest(): ComputerSession | undefined
  /** Resolves with the open session; rejects with a `LinkDownError` once the failure is real. */
  whenOpen(): Promise<ComputerSession>
  /** The session when the link is open now, else undefined. */
  openNow(): ComputerSession | undefined
}

/** Said when an action is asked for while the link is down. */
export const NOT_CONNECTED = 'Not connected to the computer right now. Try again once it is back.'

/** How one queued method goes through the outbox: its idempotency key, what to show, and its arguments with that key. */
export interface QueuedCall {
  kind: string
  key: string
  meta: unknown
  args(key: string): unknown[]
}

export type QueuedMethods = Record<string, (args: unknown[]) => QueuedCall>

type Method = (...args: unknown[]) => unknown

export function liveApi<T extends object>(
  source: SessionSource,
  pick: (session: ComputerSession) => T | undefined,
  outbox: Outbox,
  queued: QueuedMethods = {},
  /** Whether a call only reads, so it waits for the link while it reconnects. Every other call acts only on a link open now. */
  waits: (name: string, args: unknown[]) => boolean = () => false,
): T {
  const wrappers = new Map<PropertyKey, Method>()
  const call = async (prop: PropertyKey, args: unknown[]): Promise<unknown> => {
    const session = typeof prop === 'string' && waits(prop, args) ? await source.whenOpen() : source.openNow()
    if (!session) throw new LinkDownError(NOT_CONNECTED)
    const api = pick(session) as Record<PropertyKey, unknown> | undefined
    const method = api?.[prop]
    if (typeof method !== 'function') throw new Error('The computer no longer offers this.')
    return (method as Method).apply(api, args)
  }
  return new Proxy({} as T, {
    get(_target, prop) {
      const latest = source.latest()
      const api = latest ? (pick(latest) as Record<PropertyKey, unknown> | undefined) : undefined
      const value = api?.[prop]
      // Plain values (a saved-chat cache) come from the latest session; methods follow the open one.
      if (typeof value !== 'function') return value
      let wrapper = wrappers.get(prop)
      if (!wrapper) {
        const plan = typeof prop === 'string' ? queued[prop] : undefined
        wrapper = plan
          ? (...args: unknown[]) => {
              const queuedCall = plan(args)
              return outbox.enqueue(queuedCall.kind, queuedCall.key, queuedCall.meta, (key) => call(prop, queuedCall.args(key)))
            }
          : (...args: unknown[]) => call(prop, args)
        wrappers.set(prop, wrapper)
      }
      return wrapper
    },
    has(_target, prop) {
      const latest = source.latest()
      const api = latest ? (pick(latest) as object | undefined) : undefined
      return api !== undefined && prop in api
    },
  })
}
