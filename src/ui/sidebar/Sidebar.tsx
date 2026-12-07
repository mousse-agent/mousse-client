// The phone's version of the desktop sidebar: the three lists of the Projects / Threads / Chats tabs
// (the tab pill itself is in the home dock, HomeDock.tsx), drawn from a computer's live lists. Rows, status icons and colours follow
// mousse/src/renderer/components/ThreadsSidebar.tsx and chats/ChatsSidebar.tsx.
import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import '../bots/bots.css'
import type { ListBot } from '../../connection/bots'
import type { ComputerLists, ListChat, ListProject, ListThread, ThreadStatus } from '../../connection/types'
import { LazyBotFace } from '../bots/face/LazyBotFace'
import { BotBoundary } from '../bots/BotBoundary'
import { Mascot } from '../bots/Mascot'
import { botRowLine } from '../bots/botChatShape'
import { botGroupTime, botDayLabel } from '../bots/messageGroups'
import {
  ChevronDown,
  ChevronRight,
  Check,
  CircleAlert,
  CircleCheck,
  Folder,
  FolderOpen,
  GitBranch,
  Loader2,
  MessageSquarePlus,
  Monitor,
  Pin,
} from '../components/icons'
import { Button, SearchField, SectionHeading } from '../components/primitives'
import { useLongPress, type LongPressHandlers } from '../hooks/useLongPress'
import { SWIPE_COMMIT_PX, useSwipe, type SwipeHandlers } from '../hooks/useSwipe'
import {
  chatColor,
  chatPreview,
  PROJECT_PREVIEW_LIMIT,
  projectHue,
  projectInitials,
  sidebarModel,
  threadAge,
  TRIAGE_FILTERS,
  TRIAGE_LABELS,
  triageCounts,
  triageMatches,
  type SidebarTab,
  type TriageFilter,
} from './model'
import './sidebar.css'

/** The status icon of a compact row (Projects tab). Idle threads show nothing. */
export function StatusIcon({ status }: { status?: ThreadStatus }) {
  switch (status?.state) {
    case 'processing':
      return <Loader2 size={15} className="m-sb-status m-sb-status--running m-sb-spin" aria-label="Working" />
    case 'awaiting_input':
      return <CircleAlert size={15} className="m-sb-status m-sb-status--waiting" aria-label="Agent has a question" />
    case 'completed':
      return <CircleCheck size={15} className="m-sb-status m-sb-status--done" aria-label="Agent finished" />
    case 'failed':
      return <CircleAlert size={15} className="m-sb-status m-sb-status--error" aria-label={status.error ? `Failed: ${status.error}` : 'Failed'} />
    default:
      return null
  }
}

/** The right side of a card's meta line: Working 3m, Waiting, Done, Failed, or the age. */
function CardStatus({ thread, status, now }: { thread: ListThread; status?: ThreadStatus; now: number }) {
  switch (status?.state) {
    case 'processing': {
      const age = threadAge(status.since ?? thread.updatedAt, now)
      return (
        <span className="m-sb-card__status m-sb-card__status--working">
          <Loader2 size={12} strokeWidth={2} className="m-sb-spin" aria-hidden="true" />
          Working{age && age !== 'now' ? ` ${age}` : ''}
        </span>
      )
    }
    case 'awaiting_input':
      return <span className="m-sb-card__status m-sb-card__status--waiting"><CircleAlert size={12} strokeWidth={2} aria-hidden="true" />Waiting</span>
    case 'completed':
      return <span className="m-sb-card__status m-sb-card__status--done"><CircleCheck size={12} strokeWidth={2} aria-hidden="true" />Done</span>
    case 'failed':
      return <span className="m-sb-card__status m-sb-card__status--error" title={status.error}><CircleAlert size={12} strokeWidth={2} aria-hidden="true" />Failed</span>
    default:
      return <span className="m-sb-card__age">{threadAge(thread.updatedAt, now)}</span>
  }
}

/** Which computer a row is on, as the desktop marks a thread of another computer. */
export interface RowComputer {
  name: string
  /** The computer cannot be reached; the row comes from the saved lists. */
  offline?: boolean
}

/**
 * Pressing and holding a thread row opens its options; screen readers reach them through a hidden button after the
 * row, outside the tab order (keyboards use the context-menu key or Shift+F10 on the row).
 */
function OptionsButton({ thread, onOptions }: { thread: ListThread; onOptions?(): void }) {
  if (!onOptions) return null
  return <button type="button" className="m-sr-only" tabIndex={-1} onClick={onOptions}>{`Options for ${thread.title}`}</button>
}

/** The computer's name beside its icon, and "offline" when the row comes from the saved lists. */
function ComputerMark({ computer }: { computer: RowComputer }) {
  const title = computer.offline ? `Runs on ${computer.name} · Offline` : `Runs on ${computer.name}`
  return (
    <span className="m-sb-computer" data-state={computer.offline ? 'offline' : 'online'} title={title}>
      <Monitor size={11} strokeWidth={2} aria-hidden="true" />
      <span className="m-sb-computer__name">{computer.name}</span>
      {computer.offline && <span className="m-sb-computer__state">offline</span>}
    </span>
  )
}

/** A row's press-and-hold and swipe together: each pointer event goes to both. */
function bothGestures(hold: LongPressHandlers, swipe: SwipeHandlers): Omit<LongPressHandlers, 'onPointerUp'> & Pick<SwipeHandlers, 'onPointerUp'> {
  return {
    ...hold,
    onPointerDown: (event) => { hold.onPointerDown(event); swipe.onPointerDown(event) },
    onPointerMove: (event) => { hold.onPointerMove(event); swipe.onPointerMove(event) },
    onPointerUp: (event?: PointerEvent<HTMLElement>) => { hold.onPointerUp(); swipe.onPointerUp(event) },
    onPointerCancel: () => { hold.onPointerCancel(); swipe.onPointerCancel() },
  }
}

function ThreadCard({ thread, projectName, status, active, now, computer, selected, onOpen, onOptions, onSwipe }: {
  thread: ListThread
  projectName?: string
  status?: ThreadStatus
  active: boolean
  now: number
  computer?: RowComputer
  /** Set while the list is in selection mode: whether this row is picked. A tap then picks or drops it. */
  selected?: boolean
  onOpen(): void
  onOptions?(): void
  /** Swiping the row to the left (archive or unarchive). */
  onSwipe?(): void
}) {
  const selecting = selected !== undefined
  const swipe = useSwipe(selecting ? undefined : onSwipe)
  // Once a hold opens the options, the same finger moving on can no longer archive the row behind the sheet.
  const hold = useLongPress(selecting || !onOptions ? undefined : () => { swipe.cancel(); onOptions() })
  const swipeLabel = thread.settled ? 'Unarchive' : 'Archive'
  return (
    <div className="m-sb-swipe">
    {swipe.offset > 0 && <span className="m-sb-swipe__reveal" style={{ width: swipe.offset }} data-ready={swipe.offset >= SWIPE_COMMIT_PX ? '' : undefined} aria-hidden="true">{swipeLabel}</span>}
    <button
      type="button"
      className={`m-sb-card${active ? ' is-active' : ''}${thread.settled ? ' is-settled' : ''}${selected ? ' is-selected' : ''}`}
      style={swipe.offset > 0 ? { transform: `translateX(${-swipe.offset}px)` } : undefined}
      aria-current={active && !selecting ? 'true' : undefined}
      aria-pressed={selecting ? selected : undefined}
      aria-keyshortcuts={onOptions && !selecting ? 'Shift+F10' : undefined}
      onClick={onOpen}
      {...bothGestures(hold, swipe.handlers)}
    >
      {selecting ? (
        <span className={`m-sb-card__mark m-sb-check${selected ? ' is-on' : ''}`} aria-hidden="true">{selected && <Check size={13} strokeWidth={2.4} />}</span>
      ) : projectName && thread.projectId ? (
        <span className="m-sb-card__mark" style={{ color: `var(--hue-${projectHue(thread.projectId)})` }} aria-hidden="true">{projectInitials(projectName)}</span>
      ) : (
        <span className="m-sb-card__mark m-sb-card__mark--empty" aria-hidden="true"><Folder size={13} strokeWidth={1.8} /></span>
      )}
      <span className="m-sb-card__body">
        <span className="m-sb-card__meta">
          <span className="m-sb-card__project">{projectName ?? 'No project'}</span>
          <CardStatus thread={thread} status={status} now={now} />
        </span>
        <span className="m-sb-card__title">
          {thread.pinned && <Pin size={11} strokeWidth={2} aria-label="Pinned" />}
          {thread.title}
        </span>
        {(thread.worktree || computer) && (
          <span className="m-sb-card__sub">
            {computer && <ComputerMark computer={computer} />}
            {thread.worktree && <><GitBranch size={11} strokeWidth={2} aria-hidden="true" />Worktree</>}
          </span>
        )}
      </span>
    </button>
    {!selecting && <OptionsButton thread={thread} onOptions={onOptions} />}
    {/* The swipe's action for screen readers, beside the row like its options. */}
    {!selecting && onSwipe && (
      <button type="button" className="m-sr-only" tabIndex={-1} onClick={onSwipe}>{`${swipeLabel} ${thread.title}`}</button>
    )}
    </div>
  )
}

function ThreadRow({ thread, status, active, onOpen, onOptions }: { thread: ListThread; status?: ThreadStatus; active: boolean; onOpen(): void; onOptions?(): void }) {
  const hold = useLongPress(onOptions)
  return (
    <>
    <button type="button" className={`m-sb-row${active ? ' is-active' : ''}`} aria-current={active ? 'true' : undefined} aria-keyshortcuts={onOptions ? 'Shift+F10' : undefined} onClick={onOpen} {...hold}>
      {thread.pinned && <Pin size={12} strokeWidth={2} className="m-sb-row__pin" aria-label="Pinned" />}
      <span className="m-sb-row__title">{thread.title}</span>
      <span className="m-sb-row__trailing">
        <StatusIcon status={status} />
        {thread.worktree && <GitBranch size={13} className="m-faint" aria-label="Worktree" />}
      </span>
    </button>
    <OptionsButton thread={thread} onOptions={onOptions} />
    </>
  )
}

function Collapsible({ title, count, open, onToggle, children }: { title: string; count: number; open: boolean; onToggle(): void; children: ReactNode }) {
  return (
    <section className="m-sb-section">
      <button type="button" className="m-sb-section__toggle" aria-expanded={open} onClick={onToggle}>
        <ChevronDown size={14} className={`m-sb-chevron${open ? ' is-open' : ''}`} aria-hidden="true" />
        <span>{title}</span>
        <span className="m-sb-section__count">{count}</span>
      </button>
      {open && children}
    </section>
  )
}

function ProjectGroup({ project, threads, lists, selectedId, computer, expanded, onToggle, onOpen, onOptions, onNewThread }: {
  project: ListProject
  threads: ListThread[]
  lists: ComputerLists
  selectedId?: string
  computer?: RowComputer
  expanded: boolean
  onToggle(): void
  onOpen(thread: ListThread): void
  onOptions?(thread: ListThread): void
  onNewThread?(project: ListProject): void
}) {
  const [all, setAll] = useState(false)
  const shown = all ? threads : threads.slice(0, PROJECT_PREVIEW_LIMIT)
  const busy = threads.some((thread) => lists.status[thread.id]?.state === 'processing')
  return (
    <div className="m-sb-project" style={{ ['--project-hue' as string]: `var(--hue-${projectHue(project.id)})` }}>
      <div className="m-sb-project__head">
        <button type="button" className="m-sb-project__row" aria-expanded={expanded} onClick={onToggle}>
          {expanded ? <FolderOpen size={17} className="m-sb-project__icon" aria-hidden="true" /> : <Folder size={17} className="m-sb-project__icon" aria-hidden="true" />}
          <span className="m-sb-project__name">{project.name}</span>
          {computer && <ComputerMark computer={computer} />}
          {!expanded && busy && <Loader2 size={14} className="m-sb-status m-sb-status--running m-sb-spin" aria-label="Working" />}
          {!expanded && threads.length > 0 && <span className="m-sb-project__count">{threads.length}</span>}
        </button>
        {onNewThread && (
          <button type="button" className="m-sb-project__new" aria-label={`New thread in ${project.name}`} title="New thread" onClick={() => onNewThread(project)}>
            <MessageSquarePlus size={17} />
          </button>
        )}
      </div>
      {expanded && (
        <div className="m-sb-children">
          {threads.length === 0 && <p className="m-sb-empty">No threads yet.</p>}
          {shown.map((thread) => (
            <ThreadRow key={thread.id} thread={thread} status={lists.status[thread.id]} active={thread.id === selectedId} onOpen={() => onOpen(thread)} {...(onOptions ? { onOptions: () => onOptions(thread) } : {})} />
          ))}
          {threads.length > PROJECT_PREVIEW_LIMIT && (
            <button type="button" className="m-sb-more" onClick={() => setAll((value) => !value)}>{all ? 'Show less' : `Show ${threads.length - PROJECT_PREVIEW_LIMIT} more`}</button>
          )}
        </div>
      )}
    </div>
  )
}

export function ChatAvatar({ chat }: { chat: ListChat }) {
  const group = chat.kind === 'group'
  return <span className={`m-chat-avatar m-chat-color-${chatColor(chat.name)}${group ? ' is-group' : ''}`} aria-hidden="true">{group ? '#' : chat.name.slice(0, 1).toUpperCase()}</span>
}

function ChatRow({ chat, active, computer, onOpen }: { chat: ListChat; active: boolean; computer?: RowComputer; onOpen(): void }) {
  const working = chat.run?.state === 'running'
  return (
    <button type="button" className={`m-chat-row${active ? ' is-active' : ''}${chat.network ? ' is-network' : ''}`} aria-current={active ? 'true' : undefined} onClick={onOpen}>
      <ChatAvatar chat={chat} />
      <span className="m-chat-row__text">
        <span className="m-chat-row__name">{chat.name}</span>
        <span className="m-chat-row__preview">{computer && <span>{`${computer.name}${computer.offline ? ' (offline)' : ''} · `}</span>}{chatPreview(chat)}</span>
      </span>
      {working && <span className="m-chat-working-dot" role="img" aria-label="Working" />}
      {!working && chat.run?.state === 'failed' && <CircleAlert size={14} className="m-sb-status m-sb-status--error" aria-label="Failed" />}
    </button>
  )
}

/** Recent draws this many rows at first, and as many more each time the reader nears its end. */
const RECENT_PAGE = 30

/** Sits under a list's last drawn row and asks for more once it comes within a screen of view. */
function MoreRows({ onNear }: { onNear(): void }) {
  const ref = useRef<HTMLDivElement>(null)
  const onNearRef = useRef(onNear)
  onNearRef.current = onNear
  useEffect(() => {
    const node = ref.current
    if (!node) return
    if (typeof IntersectionObserver === 'undefined') {
      onNearRef.current()
      return
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect()
        onNearRef.current()
      }
    }, { rootMargin: '100% 0px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return <div ref={ref} className="m-sb-more" aria-hidden style={{ height: 1 }} />
}

const CHATS_COLLAPSED_KEY = 'mousse.sidebar.chatsCollapsed'

function readChatsCollapsed(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(CHATS_COLLAPSED_KEY)
    const parsed = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, boolean>) : {}
  } catch {
    return {}
  }
}

function saveChatsCollapsed(value: Record<string, boolean>): void {
  try {
    localStorage.setItem(CHATS_COLLAPSED_KEY, JSON.stringify(value))
  } catch {
    // Ignore storage failures.
  }
}

function FoldableChatHeading({ title, open, onToggle }: { title: string; open: boolean; onToggle(): void }) {
  return (
    <div className="m-section-heading bot-section-heading">
      <h2>
        <button type="button" className="bot-section-toggle" aria-expanded={open} onClick={onToggle}>
          <span>{title}</span>
          <ChevronRight size={13} className={`bot-section-chevron${open ? ' is-open' : ''}`} aria-hidden="true" />
        </button>
      </h2>
    </div>
  )
}

function botRowTime(at: string, now = new Date()): string {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return ''
  return date.toDateString() === now.toDateString() ? botGroupTime(at) : botDayLabel(at, now)
}

const botActivityAt = (bot: ListBot) => bot.last?.at ?? bot.createdAt

/**
 * A bot's row (#1404, #915): its face (sleeping at full colour when idle), its name, unread count
 * badge (hidden while open), last time, and under them what it does now in coloured words or its
 * latest reply when idle. Press and hold opens its options.
 */
function BotRow({ bot, active, computer, onOpen, onOptions }: {
  bot: ListBot
  active: boolean
  computer?: RowComputer
  onOpen(): void
  onOptions?(): void
}) {
  const hold = useLongPress(onOptions)
  const line = botRowLine(bot)
  const preview = line.resting && bot.lastReply ? bot.lastReply : undefined
  const time = bot.last ? botRowTime(bot.last.at) : undefined
  const unread = active ? 0 : bot.unread
  return (
    <>
      <button
        type="button"
        className={`m-chat-row bot-list-row${active ? ' is-active' : ''}`}
        aria-current={active ? 'true' : undefined}
        aria-label={`Message ${bot.name}`}
        aria-keyshortcuts={onOptions ? 'Shift+F10' : undefined}
        onClick={onOpen}
        {...hold}
      >
        <span className={`bot-row-face${line.resting ? ' is-resting' : ''}`}>
          <LazyBotFace
            look={bot.look}
            state={line.resting ? 'paused' : bot.state}
            size={40}
            view="head"
            still={bot.state === 'idle' || bot.state === 'paused'}
          />
          {unread > 0 && <span className="bot-row-dot" aria-hidden="true" />}
        </span>
        <span className="m-chat-row__text">
          <span className="bot-row-head">
            <span className="m-chat-row__name">{bot.name}</span>
            {unread > 0 && <span className="bot-unread" aria-label={`${unread} unread`}>{unread}</span>}
            {time && <span className="bot-row-time">{time}</span>}
          </span>
          <span className="m-chat-row__preview bot-row-state" data-tone={preview ? 'idle' : line.tone}>
            {computer && <span className="bot-row-computer">{`${computer.name}${computer.offline ? ' (offline)' : ''} · `}</span>}
            {preview ?? line.text}
          </span>
        </span>
      </button>
      {onOptions && (
        <button type="button" className="m-sr-only" tabIndex={-1} onClick={onOptions}>{`Options for ${bot.name}`}</button>
      )}
    </>
  )
}

export interface SidebarProps {
  lists: ComputerLists
  tab: SidebarTab
  selectedId?: string
  onOpenThread(thread: ListThread): void
  onOpenChat(chat: ListChat): void
  onNewThread?(project: ListProject): void
  /** Opens a bot's chat; without it the Chats tab lists no bots. */
  onOpenBot?(bot: ListBot): void
  /** Opens a bot's options sheet (press and hold on a bot row). */
  onBotOptions?(bot: ListBot): void
  /** Opens the New bot sheet from the empty Bots page. */
  onNewBot?(): void
  /** The home dock's + makes a bot now; the empty Bots line then says so. */
  canMakeBots?: boolean
  /** The lists come from polls, which carry no bots: an empty Bots section can't say none are shared. */
  botsUnknown?: boolean
  /** The open bot's id. */
  selectedBotId?: string
  /** Shown above the list, under the search field: connection notices and the like. */
  banner?: ReactNode
  /** For lists merged from several computers: the computer of a row, by its id. Rows then name their computer. */
  computerOf?(id: string): RowComputer | undefined
  /** `recent` orders the Threads tab by activity, for merged lists. */
  order?: 'desktop' | 'recent'
  /** Opens a thread's options (press and hold, right-click, or the context-menu key on a row). */
  onThreadOptions?(thread: ListThread): void
  /** The picked threads' keys while the Threads tab is in selection mode; undefined otherwise. */
  selection?: ReadonlySet<string>
  /** Picks or drops a thread in selection mode. */
  onToggleSelect?(thread: ListThread): void
  /** Starts selection mode; without it the Threads tab offers no Select. */
  onStartSelect?(): void
  /** Swiping a Threads tab card to the left archives (or unarchives) it. */
  onSwipeArchive?(thread: ListThread): void
  /** What the Usage tab shows. */
  usage?: ReactNode
}

function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(timer)
  }, [ms])
  return now
}

export function Sidebar({ lists, tab, selectedId, onOpenThread, onOpenChat, onNewThread, onOpenBot, onBotOptions, onNewBot, canMakeBots, botsUnknown, selectedBotId, banner, computerOf, order = 'desktop', onThreadOptions, selection, onToggleSelect, onStartSelect, onSwipeArchive, usage }: SidebarProps) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<TriageFilter>('all')
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [settledOpen, setSettledOpen] = useState(false)
  const [standaloneOpen, setStandaloneOpen] = useState(false)
  const [chatsCollapsed, setChatsCollapsed] = useState<Record<string, boolean>>(readChatsCollapsed)
  const now = useNow()
  const model = useMemo(() => sidebarModel(lists, query, order), [lists, query, order])

  const searching = !!query.trim()
  const needle = query.trim().toLowerCase()
  const toggleChatSection = (key: string) => {
    setChatsCollapsed((current) => {
      const next = { ...current, [key]: !current[key] }
      saveChatsCollapsed(next)
      return next
    })
  }
  const botsOpen = searching || !chatsCollapsed.bots
  const groupsOpen = searching || !chatsCollapsed.groups
  const recentOpen = searching || !chatsCollapsed.recent

  // Like the desktop, the project holding the open thread starts expanded.
  const selectedProject = lists.threads.find((thread) => thread.id === selectedId)?.projectId
  useEffect(() => {
    if (selectedProject) setExpanded((current) => (current.has(selectedProject) ? current : new Set(current).add(selectedProject)))
  }, [selectedProject])
  const toggle = (id: string) => setExpanded((current) => {
    const next = new Set(current)
    if (!next.delete(id)) next.add(id)
    return next
  })
  // Bots are listed once in the Bots section, ordered by latest activity (desktop #1404).
  const bots = onOpenBot
    ? (lists.bots ?? [])
      .filter((bot) => !needle || bot.name.toLowerCase().includes(needle) || bot.stateText.toLowerCase().includes(needle))
      .sort((a, b) => botActivityAt(b).localeCompare(botActivityAt(a)))
    : []
  // Recent: direct chats, the latest first.
  const recent = model.direct
    .map((chat) => ({ at: chat.updatedAt, key: chat.id, row: () => <ChatRow key={chat.id} chat={chat} active={!!chat.threadId && chat.threadId === selectedId} computer={computerOf?.(chat.id)} onOpen={() => onOpenChat(chat)} /> }))
    .sort((a, b) => b.at - a.at)
  const [recentShown, setRecentShown] = useState(RECENT_PAGE)
  useEffect(() => setRecentShown(RECENT_PAGE), [tab, needle])
  const projects = [...lists.projects].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
  const card = (thread: ListThread) => (
    <ThreadCard
      key={thread.id}
      thread={thread}
      projectName={thread.projectId ? model.projectNames.get(thread.projectId) : undefined}
      status={lists.status[thread.id]}
      active={thread.id === selectedId}
      now={now}
      computer={computerOf?.(thread.id)}
      {...(selection ? { selected: selection.has(thread.id) } : {})}
      onOpen={() => (selection ? onToggleSelect?.(thread) : onOpenThread(thread))}
      {...(onThreadOptions ? { onOptions: () => onThreadOptions(thread) } : {})}
      {...(onSwipeArchive ? { onSwipe: () => onSwipeArchive(thread) } : {})}
    />
  )
  const counts = triageCounts(model.threads, lists.status)
  const filtered = filter === 'all' ? model.threads : model.threads.filter((thread) => triageMatches(lists.status[thread.id]?.state, filter))
  const emptyLine = searching
    ? `No threads match “${query.trim()}”.`
    : filter === 'all' ? 'No threads yet.' : `No ${TRIAGE_LABELS[filter].toLowerCase()} threads.`

  return (
    <div className="m-sidebar">
      {tab !== 'usage' && (
        <div className="m-sidebar__top">
          <SearchField value={query} onChange={setQuery} placeholder={tab === 'chats' ? 'Search chats' : 'Search threads'} />
        </div>
      )}
      {banner}
      <div className="m-sidebar__panel" role="tabpanel" id={`m-sidebar-panel-${tab}`} aria-labelledby={`m-sidebar-tab-${tab}`}>
        {tab === 'usage' && usage}
        {tab === 'projects' && (
          <>
            {projects.length === 0 && <p className="m-sb-empty">No projects yet.</p>}
            {projects.map((project) => {
              const threads = model.byProject.get(project.id) ?? []
              if (searching && !threads.length && !project.name.toLowerCase().includes(query.trim().toLowerCase())) return null
              return (
                <ProjectGroup
                  key={project.id}
                  project={project}
                  threads={threads}
                  lists={lists}
                  selectedId={selectedId}
                  computer={computerOf?.(project.id)}
                  expanded={searching || expanded.has(project.id)}
                  onToggle={() => toggle(project.id)}
                  onOpen={onOpenThread}
                  {...(onThreadOptions ? { onOptions: onThreadOptions } : {})}
                  onNewThread={onNewThread}
                />
              )
            })}
            {model.standalone.length > 0 && (
              <Collapsible title="Recent chats" count={model.standalone.length} open={searching || standaloneOpen} onToggle={() => setStandaloneOpen((value) => !value)}>
                <div className="m-sb-children m-sb-children--flat">
                  {model.standalone.map((thread) => (
                    <ThreadRow key={thread.id} thread={thread} status={lists.status[thread.id]} active={thread.id === selectedId} onOpen={() => onOpenThread(thread)} {...(onThreadOptions ? { onOptions: () => onThreadOptions(thread) } : {})} />
                  ))}
                </div>
              </Collapsible>
            )}
          </>
        )}

        {tab === 'threads' && (
          <>
            <div className="m-sb-triage">
              <div className="m-chips m-sb-triage__chips" role="group" aria-label="Show threads">
                {TRIAGE_FILTERS.map((entry) => (
                  <button
                    key={entry}
                    type="button"
                    className="m-chip"
                    aria-pressed={filter === entry}
                    aria-label={entry === 'all' ? 'All threads' : `${TRIAGE_LABELS[entry]}, ${counts[entry]} ${counts[entry] === 1 ? 'thread' : 'threads'}`}
                    onClick={() => setFilter(entry)}
                  >
                    {TRIAGE_LABELS[entry]}
                    {entry !== 'all' && counts[entry] > 0 && <span className="m-sb-triage__count" aria-hidden="true">{counts[entry]}</span>}
                  </button>
                ))}
              </div>
              {onStartSelect && !selection && (model.threads.length > 0 || model.settled.length > 0) && (
                <button type="button" className="m-sb-triage__select" aria-label="Select threads" onClick={onStartSelect}>Select</button>
              )}
            </div>
            {filtered.length === 0 && <p className="m-sb-empty">{emptyLine}</p>}
            <div className="m-sb-feed">{filtered.map(card)}</div>
            {filter === 'all' && model.settled.length > 0 && (
              <Collapsible title="Archived" count={model.settled.length} open={settledOpen} onToggle={() => setSettledOpen((value) => !value)}>
                <div className="m-sb-feed">{model.settled.map(card)}</div>
              </Collapsible>
            )}
          </>
        )}

        {tab === 'chats' && (
          <>
            {onOpenBot && (
              <BotBoundary fallback={<p className="m-sb-empty">Bots can't be shown right now.</p>}>
                <section aria-label="Bots">
                  <FoldableChatHeading title="Bots" open={botsOpen} onToggle={() => toggleChatSection('bots')} />
                  {botsOpen && (
                    bots.length > 0 ? (
                      <div className="m-chat-list bot-list">
                        {bots.map((bot) => (
                          <BotBoundary key={`bot:${bot.id}`}>
                            <BotRow
                              bot={bot}
                              active={bot.id === selectedBotId}
                              computer={computerOf?.(bot.id)}
                              onOpen={() => onOpenBot(bot)}
                              {...(onBotOptions ? { onOptions: () => onBotOptions(bot) } : {})}
                            />
                          </BotBoundary>
                        ))}
                      </div>
                    ) : searching ? (
                      <p className="m-sb-empty">{`No bots match “${query.trim()}”.`}</p>
                    ) : (
                      <div className="bot-empty-page">
                        <Mascot size={88} />
                        {/* A computer lists only the bots this phone reaches: its bot access on and each bot's Devices including it. */}
                        <p className="bot-empty-page__title">{botsUnknown ? 'Bots aren’t listed right now' : 'No bots shared with this phone'}</p>
                        <p className="bot-empty-page__body">
                          {botsUnknown
                            ? 'Your bots show here once the computer sends its live lists again.'
                            : 'A bot shows here once the computer allows this phone to use bots in Settings → Devices and the phone is turned on in that bot’s About → Devices.'}
                          {canMakeBots ? ' Or make a new bot from here.' : ''}
                        </p>
                        {canMakeBots && onNewBot && (
                          <Button variant="primary" onClick={onNewBot}>New bot</Button>
                        )}
                      </div>
                    )
                  )}
                </section>
              </BotBoundary>
            )}
            {model.groups.length + recent.length === 0 && !onOpenBot && (
              <p className="m-sb-empty">{searching ? `No chats match “${query.trim()}”.` : 'No chats yet. Start one with an agent on the computer.'}</p>
            )}
            {searching && model.groups.length + recent.length + bots.length === 0 && onOpenBot && (
              <p className="m-sb-empty">{`No chats match “${query.trim()}”.`}</p>
            )}
            {model.groups.length > 0 && (
              <section aria-label="Groups">
                <FoldableChatHeading title="Groups" open={groupsOpen} onToggle={() => toggleChatSection('groups')} />
                {groupsOpen && (
                  <div className="m-chat-list">{model.groups.map((chat) => <ChatRow key={chat.id} chat={chat} active={!!chat.threadId && chat.threadId === selectedId} computer={computerOf?.(chat.id)} onOpen={() => onOpenChat(chat)} />)}</div>
                )}
              </section>
            )}
            {recent.length > 0 && (
              <section aria-label="Recent">
                <FoldableChatHeading title="Recent" open={recentOpen} onToggle={() => toggleChatSection('recent')} />
                {recentOpen && (
                  <>
                    <div className="m-chat-list">{recent.slice(0, recentShown).map((entry) => entry.row())}</div>
                    {recent.length > recentShown && <MoreRows key={recentShown} onNear={() => setRecentShown((shown) => shown + RECENT_PAGE)} />}
                  </>
                )}
              </section>
            )}
          </>
        )}
      </div>
    </div>
  )
}
