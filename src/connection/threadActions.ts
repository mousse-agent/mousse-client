// A thread's menu on the computer that runs it: rename, pin, archive, regenerate its title and set when it deletes
// itself. The methods are the ones the computer offers phones (mousse/src/mms/bridge/remote/capabilities.ts,
// BRIDGE_REMOTE_METHODS); each answers with the changed thread, and the lists stream then shows the change.
// Archive is `threads.archive` (`threads.settle` on an older computer). Mark seen exists only as a routed method
// (`routed.threads.markSeen`, mousse/src/shared/bridge/routed.ts), and every routed method needs the `settings`
// grant (OwnerRoutes.methodFor), which a phone does not get by default: the phone offers it only once a harmless
// call shows the computer lets it through. Its answer is `{ ok: true, result }` or `{ ok: false, error }`.
// Deleting is not here: only the computer that runs a thread deletes it.

/** Which of the menu's actions a computer offers phones, from its `net.info`. Rename, pin and archive are always there. */
export interface ThreadActionSupport {
  regenerateTitle: boolean
  expiry: boolean
  /**
   * `routed.threads.markSeen` is offered (net.info `routed`) and this phone may call it: clears a thread's Done, as
   * opening it on the desktop does. Off on a phone without the computer's `settings` grant, the default.
   */
  markSeen: boolean
  /**
   * `threads.archive`: the computer refuses to archive a thread that still runs something unless asked to stop it
   * (`force`). An older computer (`threads.settle` only) archives, and stops, without asking.
   */
  archiveGuard: boolean
}

/**
 * Archiving would stop what the thread still runs: the computer asks for a Stop and archive. Over a phone's call
 * the computer's `thread_busy` arrives as `outcome_uncertain` (a refused change it cannot name to a phone), so an
 * unforced archive answered that way is taken as this too; the person then decides, and the list shows the truth.
 */
export class ThreadBusyError extends Error {
  readonly code = 'thread_busy'
}

export interface ThreadActions {
  /** Read once per session; an older computer offers neither extra. */
  support(): Promise<ThreadActionSupport>
  rename(threadId: string, name: string): Promise<void>
  pin(threadId: string, pinned: boolean): Promise<void>
  /**
   * The desktop's Archive (`true`) and Unarchive (`false`). Where `support().archiveGuard`, archiving a thread that
   * still runs something fails with `ThreadBusyError` unless `force` (Stop and archive), which only a person's
   * confirmation may set.
   */
  archive(threadId: string, archived: boolean, force?: boolean): Promise<void>
  /** Asks the computer's title model for a new title; resolves once the thread has it. */
  regenerateTitle(threadId: string): Promise<void>
  /** When the thread deletes itself (an ISO time), or null to keep it. `stopsRun` stops a running turn at that time. */
  setExpiry(threadId: string, expiresAt: string | null, stopsRun: boolean): Promise<void>
  /** Marks the thread seen, which clears its Done (unread) on every device. Only where `support().markSeen`. */
  markSeen(threadId: string): Promise<void>
}

/** The longest name the computer accepts. */
export const THREAD_NAME_MAX = 512

type Rpc = (method: string, params: Record<string, unknown>, options?: { idem?: string }) => Promise<unknown>

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A thread id no computer has, to ask whether mark seen is let through without touching a thread. */
const MARK_SEEN_PROBE = 'mousse-phone-probe'

const NONE: ThreadActionSupport = { regenerateTitle: false, expiry: false, markSeen: false, archiveGuard: false }

/** The version of a routed method the computer offers (net.info `routed`), 0 for none. */
function routedVersion(info: Record<string, unknown>, method: string): number {
  const routed = isObject(info.routed) ? info.routed[method] : undefined
  return typeof routed === 'number' && Number.isFinite(routed) ? routed : 0
}

/** A failed menu action in plain words. The computer's own words stay there: only a code crosses the wire. */
export function plainThreadError(error: unknown): Error {
  const code = (error as { code?: unknown } | undefined)?.code
  switch (code) {
    case 'forbidden':
      return new Error('This phone may not change threads on the computer. Check its devices in Mousse there (Settings, Devices).')
    case 'stream_unknown':
      return new Error('This thread is gone from the computer.')
    case 'bad_request':
      return new Error('The computer didn’t accept this request.')
    case 'outcome_uncertain':
    case 'internal':
      return new Error('The computer couldn’t confirm this. Check the thread list, then try again.')
    case 'peer_offline':
    case 'route_unreachable':
    case 'deadline_exceeded':
    case 'unavailable':
    case 'offline':
      return new Error('Couldn’t reach the computer. Try again.')
  }
  return error instanceof Error ? error : new Error('The computer couldn’t do this.')
}

/** `threads.*` menu actions over a computer session. */
export class SessionThreadActions implements ThreadActions {
  private supported?: Promise<ThreadActionSupport>
  /** net.info lists `threads.archive`; without it the legacy `threads.settle` goes. */
  private archives = false

  constructor(private readonly rpc: Rpc) {}

  support(): Promise<ThreadActionSupport> {
    this.supported ??= this.rpc('net.info', {}).then(
      async (value) => {
        if (!isObject(value)) return NONE
        const methods = Array.isArray(value.remote) ? new Set(value.remote.filter((entry) => typeof entry === 'string')) : new Set()
        this.archives = methods.has('threads.archive')
        return {
          regenerateTitle: methods.has('threads.regenerateTitle'),
          expiry: methods.has('threads.setExpiry'),
          markSeen: await this.mayMarkSeen(value),
          archiveGuard: this.archives,
        }
      },
      // A computer from before net.info refuses it: it has neither.
      () => NONE,
    )
    return this.supported
  }

  /**
   * Whether this phone may call `routed.threads.markSeen` there: asked once with a thread id no computer has, which
   * a phone it lets through answers (`{ seen: false }`, or a routed refusal) and one without the grant refuses outright.
   */
  private async mayMarkSeen(info: Record<string, unknown>): Promise<boolean> {
    if ( routedVersion(info, 'threads.markSeen') < 1) return false
    try {
      const value = await this.rpc('routed.threads.markSeen', { threadId: MARK_SEEN_PROBE })
      return isObject(value) && typeof value.ok === 'boolean'
    } catch {
      return false
    }
  }

  private async call(method: string, params: Record<string, unknown>): Promise<void> {
    let value: unknown
    try {
      value = await this.rpc(method, params, { idem: crypto.randomUUID() })
    } catch (error) {
      throw plainThreadError(error)
    }
    if (isObject(value) && value.ok === false) throw new Error(typeof value.error === 'string' && value.error ? value.error : 'The computer refused the request.')
  }

  /** A routed call: its answer is an envelope, and a refusal names its code. */
  private async routed(method: string, params: Record<string, unknown>, write: boolean): Promise<unknown> {
    let value: unknown
    try {
      value = await this.rpc(`routed.${method}`, params, write ? { idem: crypto.randomUUID() } : undefined)
    } catch (error) {
      throw plainThreadError(error)
    }
    if (!isObject(value) || typeof value.ok !== 'boolean') throw new Error('The computer sent an answer this phone doesn’t read.')
    if (value.ok) return value.result
    const error = isObject(value.error) ? value.error : {}
    const text = typeof error.message === 'string' && error.message ? error.message : undefined
    if (error.code === 'thread_busy') throw new ThreadBusyError(text ?? 'This thread is still working.')
    throw text ? new Error(text) : plainThreadError({ code: error.code })
  }

  rename(threadId: string, name: string): Promise<void> {
    const trimmed = name.trim()
    if (!trimmed) return Promise.reject(new Error('Write a name first.'))
    if (trimmed.length > THREAD_NAME_MAX) return Promise.reject(new Error(`A name can be at most ${THREAD_NAME_MAX} characters.`))
    return this.call('threads.rename', { threadId, name: trimmed })
  }

  pin(threadId: string, pinned: boolean): Promise<void> {
    return this.call('threads.pin', { threadId, pinned })
  }

  async archive(threadId: string, archived: boolean, force = false): Promise<void> {
    await this.support()
    if (!this.archives) return this.call('threads.settle', { threadId, settled: archived })
    const confirmed = force && archived
    try {
      await this.rpc('threads.archive', { threadId, archived, ...(confirmed ? { force: true } : {}) }, { idem: crypto.randomUUID() })
    } catch (error) {
      // The computer refused to stop what the thread runs (its `thread_busy` reaches a phone as `outcome_uncertain`).
      if (archived && !confirmed && (error as { code?: unknown } | undefined)?.code === 'outcome_uncertain')
        throw new ThreadBusyError('The computer didn’t archive this thread: it may still be working.')
      throw plainThreadError(error)
    }
  }

  regenerateTitle(threadId: string): Promise<void> {
    return this.call('threads.regenerateTitle', { threadId })
  }

  setExpiry(threadId: string, expiresAt: string | null, stopsRun: boolean): Promise<void> {
    return this.call('threads.setExpiry', { threadId, expiresAt, ...(expiresAt && stopsRun ? { stopsRun: true } : {}) })
  }

  async markSeen(threadId: string): Promise<void> {
    await this.routed('threads.markSeen', { threadId }, false)
  }
}
