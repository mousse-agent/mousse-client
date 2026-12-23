// What a thread runs in the background, as the desktop's strip above a thread's composer lists it
// (mousse/src/renderer/components/BackgroundWorkRow.tsx `backgroundLines`): its running subagents (`subagents.list`), its
// agent's background commands, monitors, holds and wake-ups and its provider's own background tasks
// (`threads.backgroundWork`), and the scheduled jobs its agent made. The desktop pushes each change on the thread's
// private stream (`thread.backgroundWork`, and `subagents.updated` as a note to read the list again), which an engine
// link follows; elsewhere the list is read again every few seconds. Stop and Cancel go through `threads.stopBackground`
// (a command, a monitor, a hold, a wake-up, the provider's work) and `orchestrator.abort` (a subagent's run).
import { NetError } from '../net/errors'
import { isComputerId, type ComputerId } from '../net/ref'
import type { SessionLink } from '../net/session'
import { needsComputerGrant, routedCall } from './terminals'
import { routedRead } from './workspaceFiles'

type Link = Pick<SessionLink, 'rpc'>

/** What a job is: each has its own ring colour and its own icon. */
export type BackgroundJobKind = 'subagent' | 'command' | 'monitor' | 'waiting' | 'wake' | 'schedule'

/** The other computer a subagent runs on, as the computer that lists the subagent names it. */
export interface SubagentComputer {
  node: string
  name: string
  computer?: ComputerId
  ref?: string
}

export interface BackgroundJob {
  /** Unique in the list. */
  key: string
  kind: BackgroundJobKind
  /** What its label calls it in place of its kind's word ("Work" for a bot's own work). */
  kindWord?: string
  /** What its label says it is doing, in place of the word its kind and state give ("held", "queued" for a bot's work). */
  stateWord?: string
  title: string
  /** Where or what it runs: a subagent's model, a monitor's address, what a wake-up waits for, a job's cadence. */
  detail?: string
  /** The command or script it runs. */
  command?: string
  /** Its last line of output, cut. */
  latest?: string
  /** When it started (ms), for how long it has run. */
  since?: number
  /** A wake-up due at a time: when it was set and when it is due (ms), for its countdown. */
  due?: { from: number; at: number }
  /** A wake-up on an event: what it waits for ("when acme/app#12 merges"). */
  waitsFor?: string
  /** A scheduled job's next run (ms); null when nothing is due. */
  nextRunAt?: number | null
  paused?: boolean
  /** It works now: its ring turns. */
  working: boolean
  /** A subagent that waits on a person (a question). */
  asks?: boolean
  /** A subagent's state as the computer names it (`working`, `needs_input`, …), for its screen-reader label. */
  state?: string
  /** Nothing of it runs any more; its agent has not read its result yet. */
  finished?: boolean
  /** The id `threads.stopBackground` stops it by (a wake-up is cancelled by it). */
  stopId?: string
  /** A subagent: its thread, which Open shows and Stop stops. */
  childThreadId?: string
  /**
   * A subagent: the provider it was asked to run on (`subagents.list`'s `provider`, an instance id of the computer that
   * runs it); absent when it runs on its parent thread's, or on another computer's default.
   */
  provider?: string
  /**
   * A subagent that runs on another computer: that computer (its Net node id and name), whose ids its `provider` names,
   * and its thread there as a qualified id (`<node>:<id>`) once that computer has made it. Its `childThreadId` is only
   * a stand-in on this computer. `node` is this computer's own name for that one, which the phone may not know it by;
   * `computer` is the id that computer proves (`cmp_…`), the same for every computer and phone, where it is known.
   */
  computer?: SubagentComputer
}

/**
 * One of the thread's subagents, running or finished, as far as its logo goes: its thread, the provider it was asked to
 * run on and the computer that runs it, with `BackgroundJob`'s meanings. The transcript's notices about a subagent find
 * it here by its thread; the rail lists only those still running.
 */
export interface SubagentIdentity {
  childThreadId: string
  provider?: string
  computer?: SubagentComputer
  /** Its thread is gone (`subagents.list`'s `removed` rows), and its row no longer names the computer it ran on. */
  removed?: true
}

/** What this phone may do with a thread's background work, as the computer says. */
export interface BackgroundAccess {
  /** Stop and Cancel: the computer lets this phone work on its threads. */
  act: boolean
}

export interface ThreadBackgroundApi {
  /** Whether the computer sends a thread's background work to this phone; undefined when it does not. */
  access(): Promise<BackgroundAccess | undefined>
  /**
   * Follows a thread's background work: `onJobs` gets the whole list now and after every change, with every subagent of
   * the thread, finished ones too (the same list again while none of them changes). Returns a stop.
   */
  watch(threadId: string, onJobs: (jobs: BackgroundJob[], subagents: SubagentIdentity[]) => void): () => void
  /** Stops a command, monitor, hold or subagent, or cancels a wake-up. */
  stop(threadId: string, job: BackgroundJob): Promise<void>
}

/** A note the thread's stream carried for it (`{ threadId, type, data }`), or that the stream (re)opened. */
export type ThreadNote = { type: string; data?: unknown }
export type ThreadNotes = (threadId: string, listener: (note: ThreadNote) => void) => () => void
/** The note a thread's stream gives when it opened or opened again: anything pushed meanwhile was missed. */
export const STREAM_OPENED = 'stream.opened'

/** How often the list is read again where the computer pushes no changes. */
export const BACKGROUND_POLL_MS = 5000

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined)
const msOf = (value: unknown): number | undefined => {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(ms) ? ms : undefined
}
const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim()

/** The subagent states of one still going, and of one working now (mousse/src/shared/subagents.ts). */
const RUNNING_STATES = new Set(['needs_input', 'queued', 'starting', 'working', 'paused', 'waiting'])
const WORKING_STATES = new Set(['queued', 'starting', 'working'])
/** The id `threads.stopBackground` takes for the provider's own work, and the prefix of one provider task. */
const PROVIDER = 'provider'

const ITEM_KINDS: Record<string, BackgroundJobKind> = {
  command: 'monitor',
  url: 'monitor',
  background: 'command',
  keep_working: 'waiting',
  wake: 'wake',
}

/** A `subagents.list` row's provider and computer, as `SubagentIdentity` holds them. */
function identityOf(entry: Record<string, unknown> & { childThreadId: string }): SubagentIdentity {
  const provider = text(entry.provider)
  const computer = isObject(entry.computer) ? entry.computer : undefined
  const node = text(computer?.node)
  const ref = text(computer?.ref)
  return {
    childThreadId: entry.childThreadId,
    ...(provider ? { provider } : {}),
    ...(node ? { computer: { node, name: text(computer?.name) ?? node, ...(isComputerId(computer?.computer) ? { computer: computer.computer } : {}), ...(ref ? { ref } : {}) } } : {}),
  }
}

const identities = (rows: unknown): SubagentIdentity[] =>
  (Array.isArray(rows) ? rows : []).flatMap((entry) => (isObject(entry) && typeof entry.childThreadId === 'string' ? [identityOf(entry as Record<string, unknown> & { childThreadId: string })] : []))

/**
 * Every subagent `subagents.list` names, in any state, and those whose thread is gone (its `removed` rows). The computer
 * leaves a removed row's `computer` out: one `elsewhere` remembers from earlier answers (each subagent's computer, by
 * its thread) is kept on it.
 */
export function subagentIdentities(value: unknown, elsewhere?: Map<string, SubagentComputer>): SubagentIdentity[] {
  if (!isObject(value)) return []
  const live = identities(value.subagents)
  const removed = identities(value.removed)
  for (const subagent of [...live, ...removed]) if (subagent.computer) elsewhere?.set(subagent.childThreadId, subagent.computer)
  return [
    ...live,
    ...removed.map((subagent): SubagentIdentity => {
      const computer = subagent.computer ?? elsewhere?.get(subagent.childThreadId)
      return { ...subagent, ...(computer ? { computer } : {}), removed: true }
    }),
  ]
}

/**
 * Reads one watch's `subagents.list` answers into `SubagentIdentity` lists: each answer once, however many updates
 * show it, giving the same list again while nothing in it changes; and the computer each subagent was seen on is kept
 * for when its thread is gone.
 */
export function subagentReader(): (value: unknown) => SubagentIdentity[] {
  const elsewhere = new Map<string, SubagentComputer>()
  let from: unknown
  let list: SubagentIdentity[] = []
  let key = '[]'
  return (value) => {
    if (value === from) return list
    from = value
    const next = subagentIdentities(value, elsewhere)
    const nextKey = JSON.stringify(next)
    if (nextKey !== key) {
      list = next
      key = nextKey
    }
    return list
  }
}

function subagentJobs(value: unknown): BackgroundJob[] {
  if (!isObject(value) || !Array.isArray(value.subagents)) return []
  return value.subagents.flatMap((entry): BackgroundJob[] => {
    if (!isObject(entry) || typeof entry.childThreadId !== 'string' || typeof entry.state !== 'string' || !RUNNING_STATES.has(entry.state)) return []
    const tasks = Array.isArray(entry.tasks) ? entry.tasks : []
    const last = tasks.at(-1)
    const since = msOf(isObject(last) ? last.createdAt : undefined) ?? msOf(entry.createdAt)
    const model = text(entry.model)
    const { provider, computer } = identityOf(entry as Record<string, unknown> & { childThreadId: string })
    return [{
      key: `subagent:${entry.childThreadId}`,
      kind: 'subagent',
      title: oneLine(text(entry.title) ?? '') || 'Subagent',
      ...(model ? { detail: model } : {}),
      ...(since !== undefined ? { since } : {}),
      working: WORKING_STATES.has(entry.state),
      state: entry.state,
      ...(entry.state === 'needs_input' ? { asks: true } : {}),
      childThreadId: entry.childThreadId,
      ...(provider ? { provider } : {}),
      ...(computer ? { computer } : {}),
    }]
  })
}

/** The thread's own background work, its provider's, and its scheduled jobs, in the desktop's order. */
function workJobs(work: unknown): BackgroundJob[] {
  if (!isObject(work)) return []
  const items = (Array.isArray(work.items) ? work.items : []).flatMap((item): BackgroundJob[] => {
    if (!isObject(item) || typeof item.id !== 'string') return []
    // A kind a newer computer added is left out rather than shown as something else.
    const kind = typeof item.kind === 'string' ? ITEM_KINDS[item.kind] : undefined
    if (!kind) return []
    const from = msOf(item.startedAt)
    const at = msOf(item.until)
    const waitsFor = kind === 'wake' ? text(item.waitsFor) : undefined
    const command = text(item.command)
    const latest = text(item.latest)
    const url = text(item.url)
    return [{
      key: item.id,
      kind,
      title: oneLine(text(item.description) ?? '') || (kind === 'wake' ? 'Wake-up' : command ? oneLine(command) : 'Background work'),
      ...(waitsFor ? { waitsFor, detail: waitsFor } : url ? { detail: url } : {}),
      ...(command ? { command } : {}),
      ...(latest ? { latest: oneLine(latest) } : {}),
      // Only a wake-up due at a time counts down; one waiting for an event may come any time before its `until`.
      ...(kind === 'wake' && !waitsFor && from !== undefined && at !== undefined && at > from ? { due: { from, at } } : {}),
      ...(kind !== 'wake' && from !== undefined ? { since: from } : {}),
      // Nothing of a wake-up runs: the thread carries on when it is due.
      working: kind !== 'wake',
      stopId: item.id,
    }]
  })
  return [...items, ...providerJobs(work), ...scheduledJobs(work.jobs)]
}

/**
 * The provider's own background work: a job for each task it names, or one for all of it when it names none. A task
 * the provider can stop alone has its own Stop; otherwise only the whole of it stops, so a task has a Stop only when
 * it is the only one (mousse/src/renderer/components/BackgroundWorkRow.tsx `providerLines`).
 */
function providerJobs(work: Record<string, unknown>): BackgroundJob[] {
  if (work.providerWork !== true) return []
  const named = (Array.isArray(work.providerTasks) ? work.providerTasks : []).filter((task): task is Record<string, unknown> => isObject(task) && typeof task.id === 'string')
  if (!named.length) return [{ key: PROVIDER, kind: 'command', title: 'Agent background work', detail: 'Background agents or shells', working: true, stopId: PROVIDER }]
  const alone = named.length === 1
  return named.map((task): BackgroundJob => {
    const id = task.id as string
    const agent = task.kind === 'agent'
    const command = text(task.command)
    const ended = task.ended === true
    const stopping = task.stopping === true
    const since = ended ? undefined : msOf(task.startedAt)
    const stopId = ended || stopping ? undefined : task.stoppable === true ? `${PROVIDER}:${id}` : alone ? PROVIDER : undefined
    return {
      key: `${PROVIDER}:${id}`,
      // The provider's helper agents are subagents, as the desktop counts them; they have no thread here to open.
      kind: agent ? 'subagent' : 'command',
      title: oneLine(text(task.description) ?? '') || (command ? oneLine(command) : agent ? 'Background agent' : 'Background command'),
      ...(command ? { command } : {}),
      ...(since !== undefined ? { since } : {}),
      working: !ended,
      ...(ended ? { finished: true } : {}),
      ...(stopId ? { stopId } : {}),
    }
  })
}

function scheduledJobs(value: unknown): BackgroundJob[] {
  return (Array.isArray(value) ? value : []).flatMap((job): BackgroundJob[] => {
    if (!isObject(job) || typeof job.id !== 'string') return []
    const next = msOf(job.nextRunAt)
    return [{
      key: `job:${job.id}`,
      kind: 'schedule',
      title: oneLine(text(job.name) ?? '') || 'Scheduled job',
      nextRunAt: next ?? null,
      ...(job.paused === true ? { paused: true } : {}),
      working: false,
    }]
  })
}

/** Every job, in the desktop's order: running subagents, the thread's own work, the provider's, scheduled jobs. */
export function backgroundJobs(subagents: unknown, work: unknown): BackgroundJob[] {
  return [...subagentJobs(subagents), ...workJobs(work)]
}

/** What to say when Stop or Cancel failed. */
export function backgroundMessage(error: unknown, fallback: string): string {
  if (needsComputerGrant(error) || (error instanceof NetError && error.reason === 'work_off'))
    return 'This computer lets this phone view its threads only, so stop it on the computer.'
  if (error instanceof NetError) {
    if (error.code === 'deadline_exceeded' || error.code === 'peer_offline' || error.code === 'route_unreachable') return 'The computer didn’t answer.'
    if (error.message && error.message !== error.code) return error.message
  }
  return fallback
}

export interface SessionBackgroundOptions {
  /** Notes the thread's stream carries; without them (or with `live` off) the list is read again every few seconds. */
  notes?: ThreadNotes
  /** The thread's stream carries `thread.backgroundWork` and `subagents.updated` (an engine link's private stream). */
  live?: boolean
  pollMs?: number
}

export class SessionBackground implements ThreadBackgroundApi {
  private routes?: Promise<Record<string, unknown> | undefined>
  private granted?: Promise<BackgroundAccess | undefined>

  constructor(private readonly link: Link, private readonly options: SessionBackgroundOptions = {}) {}

  /** The routed rows this computer accepts (`net.info`'s `routed`). */
  private routed(): Promise<Record<string, unknown> | undefined> {
    this.routes ??= this.link.rpc('net.info', {}).then(
      (info) => (isObject(info) && isObject(info.routed) ? info.routed : undefined),
      (error: unknown) => {
        this.routes = undefined
        throw error
      },
    )
    return this.routes
  }

  access(): Promise<BackgroundAccess | undefined> {
    this.granted ??= this.ask().catch((error: unknown) => {
      this.granted = undefined
      throw error
    })
    return this.granted
  }

  private async ask(): Promise<BackgroundAccess | undefined> {
    const routed = await this.routed()
    if (!routed || !('threads.backgroundWork' in routed)) return undefined
    if (!('threads.stopBackground' in routed)) return { act: false }
    // Stop and Cancel need "Work on threads" there; a computer that does not say lets the phone try, and says why if not.
    const mine = await this.link.rpc('bridge.access.mine', {}).catch(() => undefined)
    return { act: isObject(mine) && typeof mine.work === 'boolean' ? mine.work : true }
  }

  watch(threadId: string, onJobs: (jobs: BackgroundJob[], subagents: SubagentIdentity[]) => void): () => void {
    let stopped = false
    let work: unknown
    let subagents: unknown
    let shown = ''
    const listSubagents = subagentReader()
    let shownSubagents: SubagentIdentity[] | undefined
    // Pushes counted, so a read sent before a push never overwrites it.
    let workPushes = 0
    let subagentPushes = 0
    const show = () => {
      if (stopped) return
      const jobs = backgroundJobs(subagents, work)
      const listed = listSubagents(subagents)
      const key = JSON.stringify(jobs)
      if (key === shown && listed === shownSubagents) return
      shown = key
      shownSubagents = listed
      onJobs(jobs, listed)
    }
    const readWork = () => {
      const pushed = workPushes
      routedRead(this.link, 'threads.backgroundWork', { threadId }).then(
        (latest) => {
          if (pushed !== workPushes) return
          work = latest
          show()
        },
        () => undefined,
      )
    }
    const readSubagents = () => {
      const pushed = subagentPushes
      routedRead(this.link, 'subagents.list', { threadId }).then(
        (latest) => {
          if (pushed !== subagentPushes) return
          subagents = latest
          show()
        },
        // A computer without the list, or that refuses it, shows the rest.
        () => undefined,
      )
    }
    const readAll = () => {
      if (stopped || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return
      readWork()
      readSubagents()
    }
    const unnote = this.options.notes?.(threadId, (note) => {
      if (note.type === STREAM_OPENED) return readAll()
      if (note.type === 'thread.backgroundWork') {
        workPushes += 1
        // One too large to send whole says only that it changed: read it.
        if (isObject(note.data) && Array.isArray(note.data.items)) {
          work = note.data
          show()
        } else readWork()
      } else if (note.type === 'subagents.updated') {
        subagentPushes += 1
        readSubagents()
      }
    })
    readAll()
    const poll = this.options.live && this.options.notes ? undefined : setInterval(readAll, this.options.pollMs ?? BACKGROUND_POLL_MS)
    return () => {
      stopped = true
      unnote?.()
      if (poll) clearInterval(poll)
    }
  }

  async stop(threadId: string, job: BackgroundJob): Promise<void> {
    if (job.childThreadId) {
      await routedCall(this.link, 'orchestrator.abort', { threadId: job.childThreadId }, { idem: crypto.randomUUID() })
      return
    }
    if (!job.stopId) throw new Error('This can only be stopped on the computer.')
    // It answers `ok: false` for one that had already ended: the next picture leaves it out either way.
    await routedCall(this.link, 'threads.stopBackground', { threadId, id: job.stopId }, { idem: crypto.randomUUID() })
  }
}
