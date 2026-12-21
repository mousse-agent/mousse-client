// What the phone's Projects, Threads and Chats tabs show, computed from a computer's lists the way
// the desktop sidebar computes it (mousse/src/renderer/components/ThreadsSidebar.tsx, ChatsSidebar.tsx).
import { isThreadUserHidden } from '../../connection/lists'
import type { ComputerLists, ListChat, ListThread, RunState } from '../../connection/types'

export const SIDEBAR_TABS = ['projects', 'threads', 'chats', 'usage'] as const
export type SidebarTab = (typeof SIDEBAR_TABS)[number]

/** Rows a project shows before "Show more", as on the desktop. */
export const PROJECT_PREVIEW_LIMIT = 5

/** Desktop sidebar order: the persisted position, then the id. */
export function compareThreads(a: ListThread, b: ListThread): number {
  if (a.order !== b.order) return a.order - b.order
  return a.id.localeCompare(b.id)
}

/** Merged lists: pinned first, then the most recent activity. Positions of different computers cannot be compared. */
export function compareRecent(a: ListThread, b: ListThread): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt
  return a.id.localeCompare(b.id)
}

/** Threads that back an agent chat; they appear under Chats, never under Threads or Projects. */
export function chatThreadIds(lists: ComputerLists): Set<string> {
  return new Set(lists.chats.map((chat) => chat.threadId).filter((id): id is string => !!id))
}

export interface SidebarModel {
  /** Started, unsettled, non-user-hidden threads that are not chats, in sidebar order. */
  threads: ListThread[]
  settled: ListThread[]
  /** Started, unsettled threads hidden by the user or by a bot/agent (`isThreadUserHidden` or `thread.hidden`). */
  hidden: ListThread[]
  byProject: Map<string, ListThread[]>
  /** Started threads with no project (the Projects tab's "Recent chats"). */
  standalone: ListThread[]
  projectNames: Map<string, string>
  groups: ListChat[]
  direct: ListChat[]
}

/** Human-readable label for a hidden thread (`Hidden for 3h` / `Hidden for 3 hours`, `Hidden until reply`, `Hidden`). */
export function hiddenLabel(thread: Pick<ListThread, 'hide' | 'hidden'>, style: 'short' | 'long' = 'short', now = Date.now()): string | undefined {
  const hide = thread.hide
  if (hide && isThreadUserHidden(thread, now)) {
    if (hide.mode === 'until_reply') return 'Hidden until reply'
    if (hide.mode === 'forever') return 'Hidden'
    const left = Date.parse(hide.until) - now
    if (!Number.isFinite(left) || left <= 0) return undefined
    const unit = (value: number, short: string, long: string) =>
      style === 'short' ? `${value}${short}` : `${value} ${long}${value === 1 ? '' : 's'}`
    if (left <= 60_000) return style === 'short' ? 'Hidden for 1m' : 'Hidden for a minute'
    const minutes = Math.round(left / 60_000)
    if (minutes < 60) return `Hidden for ${unit(minutes, 'm', 'minute')}`
    const hours = Math.round(left / 3_600_000)
    if (hours < 48) return `Hidden for ${unit(hours, 'h', 'hour')}`
    return `Hidden for ${unit(Math.round(left / 86_400_000), 'd', 'day')}`
  }
  return thread.hidden ? 'Hidden' : undefined
}

/** `recent` orders the Threads tab by activity, for lists merged from several computers. Projects keep the desktop order. */
export function sidebarModel(lists: ComputerLists, query = '', order: 'desktop' | 'recent' = 'desktop', now = Date.now()): SidebarModel {
  const hidden = chatThreadIds(lists)
  const needle = query.trim().toLowerCase()
  const projectNames = new Map(lists.projects.map((project) => [project.id, project.name]))
  const matches = (thread: ListThread) =>
    !needle || thread.title.toLowerCase().includes(needle) || (projectNames.get(thread.projectId ?? '') ?? '').toLowerCase().includes(needle)
  // Subagents sit under their parent, not beside it, while that parent is listed; a side chat opens from its parent only.
  const known = new Set(lists.threads.map((thread) => thread.id))
  const listed = (thread: ListThread) => !thread.sideChat && !thread.automationManager && !(thread.parentId && known.has(thread.parentId))
  const visible = lists.threads.filter((thread) => thread.started && !hidden.has(thread.id) && listed(thread) && matches(thread)).sort(compareThreads)
  const unsettled = visible.filter((thread) => !thread.settled && !isThreadUserHidden(thread, now))
  const hiddenThreads = visible.filter((thread) => !thread.settled && (isThreadUserHidden(thread, now) || thread.hidden))
  const byProject = new Map<string, ListThread[]>()
  const standalone: ListThread[] = []
  for (const thread of unsettled) {
    if (thread.projectId && projectNames.has(thread.projectId)) {
      const list = byProject.get(thread.projectId) ?? []
      list.push(thread)
      byProject.set(thread.projectId, list)
    } else standalone.push(thread)
  }
  const chats = lists.chats
    .filter((chat) => !needle || chat.name.toLowerCase().includes(needle) || (chat.preview ?? '').toLowerCase().includes(needle))
    .sort((a, b) => b.updatedAt - a.updatedAt)
  const feed = order === 'recent' ? (list: ListThread[]) => [...list].sort(compareRecent) : (list: ListThread[]) => list
  return {
    threads: feed(unsettled),
    settled: feed(visible.filter((thread) => thread.settled)),
    hidden: feed(hiddenThreads),
    byProject,
    standalone,
    projectNames,
    groups: chats.filter((chat) => chat.kind === 'group'),
    direct: chats.filter((chat) => chat.kind === 'direct'),
  }
}

// ---------- Show (desktop threadFilter.ts) ----------

export const THREAD_SHOWS = ['mine', 'bots', 'all'] as const
export type ThreadShow = (typeof THREAD_SHOWS)[number]
export const SHOW_LABELS: Record<ThreadShow, string> = { mine: 'My threads', bots: 'Bot threads', all: 'All' }

/**
 * Whether a thread belongs under the Show filter, as the desktop's `threadInFilter`: a picked bot shows the threads it
 * started or answers, hidden or not; My threads leaves out hidden threads that are not archived; Bot threads shows the
 * bot-started ones; All shows everything.
 */
export function matchesThreadShow(thread: ListThread, show: ThreadShow = 'mine', botId?: string): boolean {
  if (botId) return thread.startedByBot?.botId === botId || thread.answeredAs?.botId === botId
  if (show === 'mine') return !(thread.hidden && !thread.settled)
  if (show === 'bots') return Boolean(thread.startedByBot)
  return true
}

// ---------- Triage ----------

/**
 * The Threads tab's filters, as the desktop names a row's status (threadAttention.ts, ThreadActivityState):
 * - Idle: not Working, not Waiting and not Needs you (finished, failed, paused at a usage limit, or quiet);
 * - Unread: finished and not seen yet (the desktop's Done);
 * - Needs you: a question or an approval for the person;
 * - Working: a turn runs;
 * - Waiting: blocked only on something that is not the person (a wait, a monitor, a wake-up, a subagent's work that
 *   reports back).
 * Each reads the thread's state with its subagents counted (`rolledUpStates`).
 */
export const TRIAGE_FILTERS = ['all', 'idle', 'unread', 'input', 'working', 'waiting'] as const
export type TriageFilter = (typeof TRIAGE_FILTERS)[number]

export const TRIAGE_LABELS: Record<TriageFilter, string> = { all: 'All', idle: 'Idle', unread: 'Unread', input: 'Needs you', working: 'Working', waiting: 'Waiting' }

/** Whether a thread with this run state (and an open secret request, `secret`) belongs under the filter. Unread is the desktop's Done: it clears once seen. */
export function triageMatches(state: RunState | undefined, filter: TriageFilter, secret = false): boolean {
  switch (filter) {
    case 'all':
      return true
    case 'idle':
      return !secret && state !== 'processing' && state !== 'waiting' && state !== 'awaiting_input'
    case 'unread':
      return state === 'completed'
    case 'input':
      // An open secret request needs the person too, whatever the run is doing.
      return secret || state === 'awaiting_input'
    case 'working':
      return state === 'processing'
    case 'waiting':
      return state === 'waiting'
  }
}

/** How many of these threads each filter keeps, by their state (`stateOf`, with subagents counted). */
export function triageCounts(threads: readonly ListThread[], stateOf: (thread: ListThread) => RunState | undefined): Record<TriageFilter, number> {
  const counts = Object.fromEntries(TRIAGE_FILTERS.map((filter) => [filter, 0])) as Record<TriageFilter, number>
  for (const thread of threads) {
    const state = stateOf(thread)
    for (const filter of TRIAGE_FILTERS) if (triageMatches(state, filter, !!thread.openSecretRequests)) counts[filter] += 1
  }
  return counts
}

/**
 * A thread's state with its subagents counted, as the desktop rolls them up (threadLineage.ts `rolledUp`): its own
 * Needs you first; then a subagent's; then Working, its own or below; then Paused; and a subagent still Waiting turns a
 * finished or quiet thread Waiting. A computer already rolls up the states it sends a phone; this adds what the phone
 * itself lists below a thread. Only threads with subagents listed are in the map.
 */
export function rolledUpStates(lists: ComputerLists): Map<string, RunState | undefined> {
  const childrenOf = new Map<string, string[]>()
  for (const thread of lists.threads) {
    if (!thread.parentId) continue
    const children = childrenOf.get(thread.parentId) ?? []
    children.push(thread.id)
    childrenOf.set(thread.parentId, children)
  }
  const stateOf = (id: string) => lists.status[id]?.state
  const rolled = new Map<string, RunState | undefined>()
  for (const id of childrenOf.keys()) {
    const below: (RunState | undefined)[] = []
    // Every subagent below, once each, even in a malformed loop.
    const seen = new Set([id])
    const queue = [...(childrenOf.get(id) ?? [])]
    while (queue.length) {
      const next = queue.pop()!
      if (seen.has(next)) continue
      seen.add(next)
      below.push(stateOf(next))
      queue.push(...(childrenOf.get(next) ?? []))
    }
    const own = stateOf(id)
    rolled.set(id,
      own === 'awaiting_input' || below.includes('awaiting_input') ? 'awaiting_input'
      : own === 'processing' || below.includes('processing') ? 'processing'
      : own === 'paused' || below.includes('paused') ? 'paused'
      : (own === 'completed' || own === undefined) && below.includes('waiting') ? 'waiting'
      : own)
  }
  return rolled
}

/** The status a row shows; a run in the chat counts for its backing thread. */
export function runState(lists: ComputerLists, threadId: string): RunState | undefined {
  return lists.status[threadId]?.state
}

/** "now", "5m", "3h" (under 36 hours), then days: the desktop's threadAge. */
export function threadAge(at: number | undefined, now = Date.now()): string {
  if (!at) return ''
  const delta = now - at
  if (!Number.isFinite(delta) || delta < 45_000) return 'now'
  const minutes = Math.round(delta / 60_000)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  if (hours < 36) return `${hours}h`
  return `${Math.round(hours / 24)}d`
}

export function projectInitials(name: string): string {
  const parts = name.split(/[\s/._-]+/).filter(Boolean)
  const letters = `${parts[0]?.[0] ?? ''}${parts[1]?.[0] ?? parts[0]?.[1] ?? ''}`
  return letters.toUpperCase() || '•'
}

function hashText(value: string): number {
  let hash = 0
  for (let index = 0; index < value.length; index += 1) hash = (hash * 31 + value.charCodeAt(index)) | 0
  return hash
}

/** The project's colour, 1 to 6 (var(--hue-N)), stable across devices. Merged keys use the computer's own project id. */
export function projectHue(projectId: string): number {
  return (Math.abs(hashText(splitKey(projectId)?.id ?? projectId)) % 6) + 1
}

// ---------- One list from several computers ----------

/** One computer's lists, to merge into the home screen's single list. */
export interface ListsSource {
  nodeId: string
  lists: ComputerLists
}

const KEY_SEPARATOR = '\u001f'

/** The id of a project, thread or chat in merged lists: unique across computers. */
export function mergedKey(nodeId: string, id: string): string {
  return `${nodeId}${KEY_SEPARATOR}${id}`
}

/** The computer and its own id behind a merged key; undefined for an id that is not one. */
export function splitKey(key: string): { nodeId: string; id: string } | undefined {
  const at = key.indexOf(KEY_SEPARATOR)
  return at < 0 ? undefined : { nodeId: key.slice(0, at), id: key.slice(at + 1) }
}

/** Positions of one computer's projects stay together, in the order of the computers. */
const PROJECT_ORDER_SPAN = 1_000_000

/**
 * The lists of several computers as one: every id becomes a merged key, so threads of different
 * computers never collide, and each computer's projects stay together in the computers' order.
 */
export function mergeLists(sources: readonly ListsSource[]): ComputerLists {
  const merged: ComputerLists = { projects: [], threads: [], chats: [], bots: [], status: {}, receivedAt: 0 }
  sources.forEach(({ nodeId, lists }, index) => {
    const key = (id: string) => mergedKey(nodeId, id)
    for (const project of lists.projects) merged.projects.push({ ...project, id: key(project.id), order: index * PROJECT_ORDER_SPAN + project.order })
    for (const thread of lists.threads) merged.threads.push({
      ...thread,
      id: key(thread.id),
      ...(thread.projectId ? { projectId: key(thread.projectId) } : {}),
      ...(thread.parentId ? { parentId: key(thread.parentId) } : {}),
      // Bot ids match `merged.bots`; a redacted bot keeps its empty id, so it never matches a real one.
      ...(thread.startedByBot
        ? { startedByBot: { ...thread.startedByBot, botId: thread.startedByBot.botId ? mergedKey(thread.startedByBot.node ?? nodeId, thread.startedByBot.botId) : '' } }
        : {}),
      ...(thread.answeredAs ? { answeredAs: { ...thread.answeredAs, botId: key(thread.answeredAs.botId) } } : {}),
    })
    for (const chat of lists.chats)
      merged.chats.push({
        ...chat,
        id: key(chat.id),
        ...(chat.threadId ? { threadId: key(chat.threadId) } : {}),
        ...(chat.projectId ? { projectId: key(chat.projectId) } : {}),
      })
    for (const bot of lists.bots ?? []) merged.bots.push({ ...bot, id: key(bot.id) })
    for (const [id, status] of Object.entries(lists.status)) merged.status[key(id)] = status
    merged.receivedAt = Math.max(merged.receivedAt, lists.receivedAt)
  })
  return merged
}

/** The chat avatar's colour, 0 to 4 (.m-chat-color-N). */
export function chatColor(name: string): number {
  return [...name].reduce((value, char) => value + char.charCodeAt(0), 0) % 5
}

/** The line under a chat's name, as on the desktop. */
export function chatPreview(chat: ListChat): string {
  if (chat.network) return 'Space conversation'
  if (chat.run?.state === 'running') return 'Working…'
  if (chat.preview) return chat.preview
  return chat.agents.length === 1 ? '1 agent' : `${chat.agents.length} agents`
}

const TAB_KEY = 'mousse.sidebar.tab'

export function savedTab(): SidebarTab {
  try {
    const value = localStorage.getItem(TAB_KEY)
    return (SIDEBAR_TABS as readonly string[]).includes(value ?? '') ? (value as SidebarTab) : 'threads'
  } catch {
    return 'threads'
  }
}

export function saveTab(tab: SidebarTab): void {
  try {
    localStorage.setItem(TAB_KEY, tab)
  } catch {
    // The tab simply resets to Threads on the next start.
  }
}

/**
 * The bottom bar's tabs: Threads, Bots (the `chats` list) and Usage. Projects is not a tab of its own: it is the
 * Threads tab grouped by project, switched from the search row as on the desktop (ThreadFilterBar's swap button).
 */
export const DOCK_TABS = ['threads', 'chats', 'usage'] as const
export type DockTab = (typeof DOCK_TABS)[number]

/** The bar's tab a list belongs to: the Projects view is the Threads tab. */
export const dockTabOf = (tab: SidebarTab): DockTab => (tab === 'projects' ? 'threads' : tab)

const LIST_VIEW_KEY = 'mousse.sidebar.listView'
/** This run's choice, so it holds where storage is not kept. */
let listView: 'projects' | 'threads' | undefined

/** Projects or Threads, whichever the Threads tab showed last (the desktop's `lastThreadListView`). */
export function savedListView(): 'projects' | 'threads' {
  if (listView) return listView
  try {
    return localStorage.getItem(LIST_VIEW_KEY) === 'projects' ? 'projects' : 'threads'
  } catch {
    return 'threads'
  }
}

export function saveListView(view: 'projects' | 'threads'): void {
  listView = view
  try {
    localStorage.setItem(LIST_VIEW_KEY, view)
  } catch {
    // The view resets to the list on the next start.
  }
}

// ---------- Group by status ----------

/**
 * The listed threads at work, their subagents counted: Working or Waiting, as the desktop's Group by status folds
 * them (`threadAttention` 'working'). Needs you is not work: it is the person's turn.
 */
export function threadsAtWork(lists: ComputerLists): Set<string> {
  const rolled = rolledUpStates(lists)
  const atWork = new Set<string>()
  for (const thread of lists.threads) {
    const state = rolled.has(thread.id) ? rolled.get(thread.id) : lists.status[thread.id]?.state
    if (state === 'processing' || state === 'waiting') atWork.add(thread.id)
  }
  return atWork
}

/** A boolean home preference kept in storage. */
function savedFlag(key: string, fallback: boolean): { get(): boolean; set(on: boolean): void } {
  return {
    get() {
      try {
        const value = localStorage.getItem(key)
        return value === null ? fallback : value === '1'
      } catch {
        return fallback
      }
    },
    set(on) {
      try {
        localStorage.setItem(key, on ? '1' : '0')
      } catch {
        // It resets on the next start.
      }
    },
  }
}

const groupByStatus = savedFlag('mousse.sidebar.groupByStatus', true)
/** "Group by status" in the filter sheet: the Threads list folds the threads at work into a Working section. On by default. */
export const savedGroupByStatus = groupByStatus.get
export const saveGroupByStatus = groupByStatus.set

const workingOpen = savedFlag('mousse.sidebar.workingOpen', false)
/** Whether the Working section is open; it starts closed, as the desktop's `threadFeedWorkingOpen`. */
export const savedWorkingOpen = workingOpen.get
export const saveWorkingOpen = workingOpen.set
