// A thread's menu on the computer that runs it: rename, pin, archive, regenerate its title and set when it deletes
// itself. The methods are the ones the computer offers phones (mousse/src/mms/bridge/remote/capabilities.ts,
// BRIDGE_REMOTE_METHODS); each answers with the changed thread, and the lists then show the change.
// Archive is `threads.archive` (`threads.settle` on an older computer). Mark seen exists only as a routed method
// (`routed.threads.markSeen`, mousse/src/shared/bridge/routed.ts), and every routed method needs the `settings`
// grant (OwnerRoutes.methodFor), which a phone does not get by default: the phone offers it only once a harmless
// call shows the computer lets it through. Its answer is `{ ok: true, result }` or `{ ok: false, error }`.
// Deleting is not here: only the computer that runs a thread deletes it.
import { isRoutedEnvelope } from './terminals'
import { unreachable, type ThreadHide } from './types'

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
  mute: boolean
  hide: boolean
}

/**
 * One thing an archive would stop, in the computer's few words: "A turn is running", "npm test", "Wake-up", "1 queued
 * message" (mousse/src/shared/archiveBlockers.ts). `at` is a wake-up's time (ISO).
 */
export interface ArchiveBlocker {
  label: string
  at?: string
}

/** The computer refused to archive (`thread_busy`): it would stop what the thread still runs, waits for or has set. */
export class ThreadBusyError extends Error {
  readonly code = 'thread_busy'
  constructor(message: string, readonly blockers: readonly ArchiveBlocker[] = []) {
    super(message)
  }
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
  setMute(threadId: string, muted: boolean): Promise<void>
  setHide(threadId: string, hide: ThreadHide | null): Promise<void>
}

/** The longest name the computer accepts. */
export const THREAD_NAME_MAX = 512

type Rpc = (method: string, params: Record<string, unknown>, options?: { idem?: string }) => Promise<unknown>

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** What a refused archive would stop, as the refusal's details name it; whatever has another shape is left out. */
function blockersOf(error: unknown): ArchiveBlocker[] {
  const details = isObject(error) ? error.details : undefined
  const list = isObject(details) && Array.isArray(details.blockers) ? details.blockers : []
  return list.flatMap((entry) => (isObject(entry) && typeof entry.label === 'string' && entry.label
    ? [{ label: entry.label, ...(typeof entry.at === 'string' ? { at: entry.at } : {}) }]
    : []))
}

/** A thread id no computer has, to ask whether mark seen is let through without touching a thread. */
const MARK_SEEN_PROBE = 'mousse-phone-probe'

/** Why an older computer's archive asks first. */
export const OLDER_ARCHIVE = 'Mousse on this computer is older and archives without checking: anything still running in this thread stops.'

const NONE: ThreadActionSupport = { regenerateTitle: false, expiry: false, markSeen: false, archiveGuard: false, mute: false, hide: false }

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
      return unreachable(new Error('Couldn’t reach the computer. Try again.'))
  }
  return error instanceof Error ? error : new Error('The computer couldn’t do this.')
}

/** `threads.*` menu actions over a computer session. */
export class SessionThreadActions implements ThreadActions {
  private supported?: Promise<ThreadActionSupport>
  /**
   * How this computer archives: `archive` (`threads.archive`, which refuses to stop work unasked), `settle` (an older
   * computer: `threads.settle`, which stops it without asking), or `unknown` while net.info could not be read.
   */
  private route: 'archive' | 'settle' | 'unknown' = 'unknown'

  constructor(private readonly rpc: Rpc) {}

  support(): Promise<ThreadActionSupport> {
    this.supported ??= this.rpc('net.info', {}).then(
      async (value) => {
        if (!isObject(value)) {
          this.forget()
          return NONE
        }
        const methods = Array.isArray(value.remote) ? new Set(value.remote.filter((entry) => typeof entry === 'string')) : new Set()
        // Decided from net.info alone: the mark-seen probe below never changes how archive goes.
        this.route = methods.has('threads.archive') ? 'archive' : 'settle'
        return {
          regenerateTitle: methods.has('threads.regenerateTitle'),
          expiry: methods.has('threads.setExpiry'),
          markSeen: await this.mayMarkSeen(value),
          archiveGuard: this.route === 'archive',
          mute: methods.has('threads.setMute'),
          hide: methods.has('threads.setHide'),
        }
      },
      (error: unknown) => {
        // A computer from before net.info refuses it (`forbidden`): an older one, with none of these. Any other failure
        // says nothing about the computer; it is asked again next time.
        if ((error as { code?: unknown } | undefined)?.code === 'forbidden') this.route = 'settle'
        else this.forget()
        return NONE
      },
    )
    return this.supported
  }

  /** Reads net.info again on the next call. */
  private forget(): void {
    this.route = 'unknown'
    this.supported = undefined
  }

  /**
   * Whether this phone may call `routed.threads.markSeen` there: asked once with a thread id no computer has, which
   * a phone it lets through answers (`{ seen: false }`, or a routed refusal) and one without the grant refuses outright.
   */
  private async mayMarkSeen(info: Record<string, unknown>): Promise<boolean> {
    if ( routedVersion(info, 'threads.markSeen') < 1) return false
    try {
      const value = await this.rpc('routed.threads.markSeen', { threadId: MARK_SEEN_PROBE })
      if (!isObject(value)) return false
      // Let through: the unknown thread is not found, or was not there to clear. Anything else is not a yes. An engine
      // link hands over the result itself, and throws the refusal.
      if (!isRoutedEnvelope(value)) return value.seen === false
      if (value.ok === true) return isObject(value.result) && value.result.seen === false
      return value.ok === false && isObject(value.error) && value.error.code === 'thread_not_found'
    } catch (error) {
      return isObject(error) && (error as { code?: unknown }).code === 'thread_not_found'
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
    // An engine link (RoutedSessionLink) hands over the result itself, already unwrapped, and throws a refusal.
    if (isObject(value) && !isRoutedEnvelope(value)) return value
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
    const confirmed = force && archived
    // Bringing a thread back stops nothing: any route will do.
    if (!archived && this.route !== 'archive') return this.call('threads.settle', { threadId, settled: false })
    // What it offers could not be read (`support`): it was not reached.
    if (this.route === 'unknown') throw unreachable(new Error('Couldn’t check what Mousse on the computer can do. Try again.'))
    if (this.route === 'settle') {
      // An older computer archives, and stops whatever runs, without checking: only with the person's say-so.
      if (!confirmed) throw new ThreadBusyError(OLDER_ARCHIVE)
      return this.call('threads.settle', { threadId, settled: true })
    }
    try {
      await this.rpc('threads.archive', { threadId, archived, ...(confirmed ? { force: true } : {}) }, { idem: crypto.randomUUID() })
    } catch (error) {
      const code = (error as { code?: unknown } | undefined)?.code
      if (code === 'thread_busy') throw new ThreadBusyError((error as Error).message, blockersOf(error))
      if (code !== 'outcome_uncertain') throw plainThreadError(error)
      // Whether it happened is not known: ask the computer how the thread is now, and decide from that.
      const now = await this.freshState(threadId)
      if (now?.archived === archived) return
      if (archived && !confirmed && now?.working) throw new ThreadBusyError('This thread is still working. Archiving it stops its turn.')
      const unsure = new Error('The computer couldn’t confirm this. Check the thread list, then try again.')
      // Not a word about the thread either: the link went with the answer.
      throw now ? unsure : unreachable(unsure)
    }
  }

  /** How the thread is on the computer now: archived, and whether a turn runs. Undefined when it can't be read. */
  private async freshState(threadId: string): Promise<{ archived: boolean; working: boolean } | undefined> {
    try {
      const got = await this.rpc('threads.get', { threadId })
      const thread = isObject(got) && isObject(got.thread) ? got.thread : undefined
      if (!thread || thread.id !== threadId) return undefined
      const turn = await this.rpc('orchestrator.isTurnActive', { threadId })
      if (!isObject(turn) || typeof turn.active !== 'boolean') return undefined
      return { archived: !!(thread.archivedAt ?? thread.settledAt), working: turn.active }
    } catch {
      return undefined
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

  setMute(threadId: string, muted: boolean): Promise<void> {
    return this.call('threads.setMute', { threadId, muted })
  }

  setHide(threadId: string, hide: ThreadHide | null): Promise<void> {
    return this.call('threads.setHide', { threadId, hide })
  }
}
