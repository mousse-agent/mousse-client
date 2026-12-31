// A computer's sidebar lists (projects, threads with run status, agent chats, bots), as its lists view gives them.
import type { NetError } from '../net/errors'
import type { LiveBatch } from '../net/live'
import { applyLists, type ListsState } from '../net/liveLists'
import type { LiveState } from '../net/liveReader'
import { accessEnded, type LiveModel } from './liveViews'
import { mayKeepThread } from './threadCache'
import { parseBots } from './bots'
import type { ComputerLists, ListChat, ListProject, ListsHandlers, ListThread, RunState, ThreadHide, ThreadSetupFailure, ThreadStatus } from './types'

const RUN_STATES = new Set<RunState>(['processing', 'awaiting_input', 'completed', 'failed', 'waiting', 'paused'])

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined)
const time = (value: unknown): number | undefined => {
  const at = typeof value === 'string' ? Date.parse(value) : typeof value === 'number' ? value : NaN
  return Number.isFinite(at) ? at : undefined
}
const order = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

function project(value: unknown): ListProject | undefined {
  if (!isObject(value) || !text(value.id)) return undefined
  return {
    id: value.id as string,
    name: text(value.name) ?? (value.id as string),
    ...(text(value.path) ? { path: value.path as string } : {}),
    order: order(value.order),
    pinned: !!value.pinnedAt,
  }
}

/** One thread as the desktop's thread DTO describes it (the lists, threads.list and threads.create). */
export function listThread(value: unknown): ListThread | undefined {
  if (!isObject(value) || !text(value.id)) return undefined
  const updatedAt = time(value.updatedAt) ?? 0
  const name = typeof value.name === 'string' ? value.name.trim() : ''
  return {
    id: value.id as string,
    title: name || 'New thread',
    ...(text(value.projectId) ? { projectId: value.projectId as string } : {}),
    createdAt: time(value.createdAt) ?? updatedAt,
    updatedAt,
    order: order(value.order),
    pinned: !!value.pinnedAt,
    // `archivedAt`; a desktop from before archived threads were called archived names the time `settledAt`.
    settled: !!value.archivedAt || !!value.settledAt,
    // The desktop hides empty drafts: never sent to, still under their default name.
    started: !!value.startedAt || 'working' in value || (!!name && !/^new (thread|chat)$/i.test(name)),
    ...(value.worktreeEnabled === true ? { worktree: true } : {}),
    ...lineageOf(value),
    ...rowExtras(value),
    ...expiryOf(value),
    ...muteHideOf(value),
    ...botsOf(value),
    ...(typeof value.openSecretRequests === 'number' && Number.isInteger(value.openSecretRequests) && value.openSecretRequests > 0
      ? { openSecretRequests: value.openSecretRequests }
      : {}),
    ...setupFailureOf(value.setupFailure),
  }
}

/** Why the thread's agent could not start (`Thread.setupFailure`), ignoring malformed values. */
function setupFailureOf(value: unknown): Pick<ListThread, 'setupFailure'> {
  if (!isObject(value) || !text(value.reason) || !text(value.at)) return {}
  const failure: ThreadSetupFailure = {
    reason: value.reason as string,
    at: value.at as string,
    retryable: value.retryable === true,
    ...(text(value.detail) ? { detail: value.detail as string } : {}),
    ...(value.passed === true ? { passed: true } : {}),
  }
  return { setupFailure: failure }
}

/**
 * The status a thread's row, link or header shows: an open secret request (`openSecretRequests`) wins over a plain
 * Waiting or Working and stays after the agent stopped waiting. Only for labels and icons; filters, unread and
 * mark-read keep reading the real run state.
 */
export function shownStatus(thread: Pick<ListThread, 'openSecretRequests'> | undefined, status: ThreadStatus | undefined): ThreadStatus | undefined {
  if (!thread?.openSecretRequests) return status
  return { state: 'awaiting_input', ...(status?.since !== undefined ? { since: status.since } : {}), secret: true }
}

/** Whether a thread is the Automation manager's, and the bots it was started by or is answered as. */
function botsOf(value: Record<string, unknown>): Pick<ListThread, 'startedByBot' | 'answeredAs' | 'automationManager'> {
  const started = isObject(value.startedByBot) ? value.startedByBot : undefined
  const answered = isObject(value.answeredAs) ? value.answeredAs : undefined
  return {
    ...(value.automationManager === true ? { automationManager: true } : {}),
    ...(started
      ? {
          startedByBot: {
            botId: typeof started.botId === 'string' ? started.botId : '',
            name: text(started.name) ?? 'a bot',
            ...(text(started.node) ? { node: started.node as string } : {}),
          },
        }
      : {}),
    ...(answered && text(answered.botId) && text(answered.name)
      ? { answeredAs: { botId: answered.botId as string, name: answered.name as string } }
      : {}),
  }
}

/** What a thread's row shows beside its title: its pull request count and its model's provider. */
function rowExtras(value: Record<string, unknown>): Pick<ListThread, 'prCount' | 'provider'> {
  const listed = Array.isArray(value.pullRequests) ? value.pullRequests.filter(isObject) : []
  const urls = new Set(listed.map((entry) => entry.url).filter((url): url is string => typeof url === 'string'))
  const link = isObject(value.pullRequest) && typeof value.pullRequest.url === 'string' ? value.pullRequest.url : undefined
  const prCount = Math.min(listed.length + (link && !urls.has(link) ? 1 : 0), 99)
  const override = isObject(value.modelOverride) ? value.modelOverride : undefined
  const provider = text(override?.instanceId) ?? text(override?.llmProvider)
  return { ...(prCount ? { prCount } : {}), ...(provider ? { provider: provider.slice(0, 64) } : {}) }
}

/** Where a thread sits in its family (`Thread.lineage`): under a parent (a subagent, a helper mirror) or a side chat. */
function lineageOf(value: Record<string, unknown>): Pick<ListThread, 'parentId' | 'sideChat' | 'sideOf'> {
  const lineage = value.lineage
  if (!isObject(lineage)) return {}
  if (lineage.relationship === 'side') return { sideChat: true, ...(text(lineage.parentThreadId) ? { sideOf: lineage.parentThreadId as string } : {}) }
  if ((lineage.relationship === 'subagent' || lineage.relationship === 'native') && text(lineage.parentThreadId)) return { parentId: lineage.parentThreadId as string }
  return {}
}

/** When a thread deletes itself (`Thread.expiresAt`), from computers that list it; a time that is not one is ignored. */
function expiryOf(value: Record<string, unknown>): Pick<ListThread, 'expiresAt' | 'expiryStopsRun'> {
  const at = typeof value.expiresAt === 'string' && time(value.expiresAt) !== undefined ? value.expiresAt : undefined
  if (!at) return {}
  return { expiresAt: at, ...(value.expiryStopsRun === true ? { expiryStopsRun: true } : {}) }
}

/** User mute/hide settings (`Thread.muted`, `Thread.hide`), ignoring malformed values. */
function muteHideOf(value: Record<string, unknown>): Pick<ListThread, 'muted' | 'hide'> {
  const hide = parseThreadHide(value.hide)
  return {
    ...(value.muted === true ? { muted: true } : {}),
    ...(hide ? { hide } : {}),
  }
}

function parseThreadHide(value: unknown): ThreadHide | undefined {
  if (!isObject(value)) return undefined
  if (value.mode === 'until_reply') return { mode: 'until_reply' }
  if (value.mode === 'forever') return { mode: 'forever' }
  if (value.mode === 'until' && typeof value.until === 'string' && time(value.until) !== undefined) {
    return { mode: 'until', until: value.until }
  }
  return undefined
}

/** Whether the user currently has this thread hidden (timed hides expire automatically once `until` passes). */
export function isThreadUserHidden(thread: Pick<ListThread, 'hide'>, now = Date.now()): boolean {
  const hide = thread.hide
  if (!hide) return false
  if (hide.mode === 'forever' || hide.mode === 'until_reply') return true
  const until = Date.parse(hide.until)
  return Number.isFinite(until) && until > now
}

function status(value: unknown): ThreadStatus | undefined {
  if (!isObject(value) || !RUN_STATES.has(value.state as RunState)) return undefined
  const since = time(value.since)
  return {
    state: value.state as RunState,
    ...(since !== undefined ? { since } : {}),
    ...(text(value.error) ? { error: value.error as string } : {}),
  }
}

function chat(value: unknown): ListChat | undefined {
  if (!isObject(value) || !text(value.id)) return undefined
  const run = isObject(value.run) && text(value.run.id) && text(value.run.state) ? value.run : undefined
  return {
    id: value.id as string,
    kind: value.kind === 'group' ? 'group' : 'direct',
    name: text(value.name) ?? 'Chat',
    ...(text(value.threadId) ? { threadId: value.threadId as string } : {}),
    ...(text(value.projectId) ? { projectId: value.projectId as string } : {}),
    network: value.network === true,
    agents: Array.isArray(value.agents) ? value.agents.filter((entry): entry is string => typeof entry === 'string') : [],
    updatedAt: time(value.updatedAt) ?? 0,
    ...(text(value.preview) ? { preview: value.preview as string } : {}),
    ...(run
      ? {
          run: {
            id: run.id as string,
            state: run.state as string,
            startedAt: time(run.startedAt) ?? 0,
            ...(text(run.error) ? { error: run.error as string } : {}),
          },
        }
      : {}),
  }
}

const WORKING: ThreadStatus = { state: 'processing' }
const listOf = <T>(value: unknown, parse: (entry: unknown) => T | undefined): T[] =>
  Array.isArray(value) ? value.map(parse).filter((entry): entry is T => !!entry) : []

/** `read`, once per object: a row or list that did not change keeps the one read from it, and what is drawn from that. */
function once<T>(read: (value: unknown) => T): (value: unknown) => T {
  const known = new WeakMap<object, T>()
  return (value) => {
    if (typeof value !== 'object' || value === null) return read(value)
    if (!known.has(value)) known.set(value, read(value))
    return known.get(value)!
  }
}
const threadOnce = once(listThread)
const statusOnce = once(status)
const projectsOf = once((value) => listOf(value, project))
/** The threads for the phone: one an agent or bot keeps out of the sidebar (`Thread.hidden`) stays apart with those below it. */
const rowsOf = once((value) => {
  const rows = (value as unknown[]).filter(isObject)
  const hidden = new Set(rows.filter((row) => row.hidden === true).map((row) => row.id))
  const apart = (row: Record<string, unknown>) => hidden.has(row.id) || (isObject(row.lineage) && hidden.has(row.lineage.rootThreadId))
  return { listed: rows.filter((row) => !apart(row)), unlisted: rows.filter(apart) }
})
const threadsOf = once((value) => listOf(value, threadOnce))
const chatsOf = once((value) => listOf(value, chat))
const botsIn = once(parseBots)

/**
 * Each thread's status with its subagents counted, as the desktop's own rows show it (threadLineage.ts `rolledUp`): its
 * own Needs you first; then a subagent's; then Working, its own or below; then Paused; and a subagent still Waiting
 * turns a finished or quiet thread Waiting. The computer sends each thread's own.
 */
export function rolledUp(threads: readonly ListThread[], own: Record<string, ThreadStatus>): Record<string, ThreadStatus> {
  const childrenOf = new Map<string, string[]>()
  for (const { id, parentId } of threads) if (parentId) childrenOf.set(parentId, [...(childrenOf.get(parentId) ?? []), id])
  const all = { ...own }
  for (const id of childrenOf.keys()) {
    // Every subagent below, once each, even in a malformed loop.
    const below = new Set(childrenOf.get(id))
    for (const next of below) for (const child of childrenOf.get(next) ?? []) below.add(child)
    below.delete(id)
    const states = new Set([...below].map((child) => own[child]?.state))
    const mine = own[id]?.state
    const state: RunState | undefined =
      (['awaiting_input', 'processing', 'paused'] as const).find((first) => mine === first || states.has(first)) ??
      ((mine === 'completed' || mine === undefined) && states.has('waiting') ? 'waiting' : mine)
    if (state && state !== mine) all[id] = { state, ...(own[id]?.since !== undefined ? { since: own[id]!.since } : {}) }
  }
  return all
}

/** Reads a computer's lists; undefined when they are not. */
export function parseLists(value: unknown, receivedAt = Date.now()): ComputerLists | undefined {
  if (!isObject(value) || !Array.isArray(value.projects) || !Array.isArray(value.threads)) return undefined
  const { listed: rows, unlisted } = rowsOf(value.threads)
  const statuses: Record<string, ThreadStatus> = {}
  for (const row of rows) {
    // A reader is told only whether a thread is working.
    const parsed = text(row.id) ? (row.working === true ? WORKING : statusOnce(row.status)) : undefined
    if (parsed) statuses[row.id as string] = parsed
  }
  const threads = threadsOf(rows)
  return {
    projects: projectsOf(value.projects),
    threads,
    ...(unlisted.length ? { unlisted: threadsOf(unlisted) } : {}),
    chats: chatsOf(value.chats),
    bots: botsIn(value.bots),
    status: rolledUp(threads, statuses),
    receivedAt,
  }
}

/** A computer's lists for whoever follows them (`liveViews.ts`). */
export class FollowedLists implements LiveModel {
  current?: ComputerLists
  live: LiveState = 'loading'
  private held?: ListsState
  private error?: NetError
  /** The threads in the lists whose copies may stay on this phone. */
  private savable: ReadonlySet<string> = new Set()
  /** One entry per `add`: over a new session the store adds itself again before it lets go of the last one. */
  private readonly listeners = new Set<{ handlers: ListsHandlers }>()

  /** `kept` is told the threads whose copies may stay whenever some may have to go: a thread left the lists, was archived or got an expiry. */
  constructor(private readonly kept?: (threadIds: ReadonlySet<string>) => void) {}

  apply(batch: LiveBatch): void {
    const held = 'full' in batch ? (batch.full as ListsState) : applyLists(this.held!, batch.changes)
    const lists = parseLists(held)
    if (!lists) throw new Error('The computer sent unreadable lists.')
    this.held = held
    this.current = lists
    this.live = 'live'
    const before = this.savable
    const unsaved = new Set(held.threads.filter((row) => isObject(row) && !mayKeepThread(row)).map((row) => row.id))
    this.savable = new Set([...lists.threads.map((thread) => thread.id), ...lists.chats.flatMap((entry) => entry.threadId ?? [])].filter((id) => !unsaved.has(id)))
    if ('full' in batch || [...before].some((id) => !this.savable.has(id))) this.kept?.(this.savable)
    for (const { handlers } of [...this.listeners]) handlers.lists(lists)
  }

  changed(state: LiveState, error?: NetError): void {
    this.live = state
    this.error = error
    if (state === 'refused' && accessEnded(error)) {
      this.current = undefined
      this.savable = new Set()
      this.kept?.(this.savable)
    }
    for (const { handlers } of [...this.listeners]) handlers.state?.(state, error)
  }

  add(handlers: ListsHandlers): () => void {
    const entry = { handlers }
    this.listeners.add(entry)
    if (this.current) handlers.lists(this.current)
    handlers.state?.(this.live, this.error)
    return () => this.listeners.delete(entry)
  }
}
