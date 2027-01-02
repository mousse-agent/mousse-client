// The phone's version of the desktop sidebar: the three lists of the Projects / Threads / Chats tabs
// (the tab pill itself is in the home dock, HomeDock.tsx), drawn from a computer's live lists. Rows, status icons and colours follow
// mousse/src/renderer/components/ThreadsSidebar.tsx and chats/ChatsSidebar.tsx.
import { memo, useEffect, useId, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import '../bots/bots.css'
import { GroupsTree, matchingGroups, NoGroupsHere } from '../groups/GroupsTree'
import type { Directory } from '../groups/useGroups'
import type { ListBot } from '../../connection/bots'
import type { ComputerSystem } from '../../connection/accountComputers'
import type { ComputerLists, ListChat, ListProject, ListThread, ThreadStatus } from '../../connection/types'
import { pullRequestsMark, type ThreadPullRequest } from '../../github/threadPullRequests'
import { LazyBotFace } from '../bots/face/LazyBotFace'
import { BotBoundary } from '../bots/BotBoundary'
import { Mascot } from '../bots/Mascot'
import { botRowLine } from '../bots/botChatShape'
import { botGroupTime, botDayLabel } from '../bots/messageGroups'
import {
  Activity,
  Apple,
  BellOff,
  ChevronDown,
  ChevronRight,
  Clock,
  Check,
  CircleAlert,
  CircleCheck,
  CircleDotDashed,
  CircleX,
  EyeOff,
  Folder,
  FolderOpen,
  GitBranch,
  Loader2,
  MessageSquarePlus,
  Monitor,
  Pause,
  Pin,
  AlertTriangle,
  ArrowLeftRight,
  Archive,
  ArchiveRestore,
  WifiOff,
  Windows,
  X,
} from '../components/icons'
import { Button, SearchField, SectionHeading } from '../components/primitives'
import { ProviderIcon } from '../components/providerIcons'
import { PULL_REQUEST_ICONS } from '../components/pullRequestIcons'
import { LONG_PRESS_MS, SELECT_PRESS_MS, useLongPress, type LongPressHandlers } from '../hooks/useLongPress'
import { SWIPE_COMMIT_PX, useSwipe, type SwipeHandlers } from '../hooks/useSwipe'
import {
  chatColor,
  chatPreview,
  hiddenLabel,
  PROJECT_PREVIEW_LIMIT,
  projectHue,
  projectInitials,
  sidebarModel,
  threadAge,
  TRIAGE_FILTERS,
  TRIAGE_LABELS,
  saveGroupByStatus,
  savedGroupByStatus,
  savedWorkingOpen,
  saveWorkingOpen,
  threadsAtWork,
  triageCounts,
  triageMatches,
  withoutUnknownWork,
  dockTabOf,
  splitKey,
  matchesThreadShow,
  SHOW_LABELS,
  THREAD_SHOWS,
  type ThreadShow,
  type SidebarModel,
  type SidebarTab,
  type TriageFilter,
} from './model'
import { Sheet } from '../components/Sheet'
import './sidebar.css'
import { shownStatus } from '../../connection/lists'
import { useProjectPlaces } from './projectPlaces'
import { SECRET_WAIT } from '../lib/linkTargets'
import { Collapse } from '../components/Collapse'
import { useBackLayer } from '../state/backLayers'
import { RowMotion, type ThreadPlaces } from './RowMotion'
import { isLastThread, type UsedThread } from './lastThread'

/** How often the threads archived long ago are read again while Archived or a search shows them. */
export const ARCHIVED_REFRESH_MS = 60_000

/** The status icon of a compact row (Projects tab). Idle threads show nothing. */
export function StatusIcon({ status }: { status?: ThreadStatus }) {
  switch (status?.state) {
    case 'processing':
      return <Loader2 size={15} className="m-sb-status m-sb-status--running m-sb-spin" aria-label="Working" />
    case 'awaiting_input':
      return <CircleAlert size={15} className="m-sb-status m-sb-status--waiting" aria-label={status.secret ? SECRET_WAIT : 'Needs you'} />
    case 'completed':
      return <CircleCheck size={15} className="m-sb-status m-sb-status--done" aria-label="Agent finished" />
    case 'failed':
      return <AlertTriangle size={15} className="m-sb-status m-sb-status--error" aria-label={status.error ? `Failed: ${status.error}` : 'Failed'} />
    case 'waiting':
      return <CircleDotDashed size={15} className="m-sb-status m-sb-status--running" aria-label="Waiting" />
    case 'paused':
      return <Pause size={15} className="m-sb-status" aria-label="Paused by a usage limit" />
    default:
      return null
  }
}

/**
 * A card's status mark, before its time: Working (`working`: its words, with for how long), Needs you, Done, Failed,
 * Waiting or Paused (labelled for screen readers); idle shows none.
 */
function CardStatus({ status, working = 'Working' }: { status?: ThreadStatus; working?: string }) {
  switch (status?.state) {
    case 'processing':
      return <Loader2 size={15} strokeWidth={1.75} className="m-sb-spin" aria-label={working} />
    case 'awaiting_input':
      return <CircleAlert size={15} strokeWidth={1.75} aria-label={status.secret ? SECRET_WAIT : 'Needs you'} />
    case 'completed':
      return <CircleCheck size={15} strokeWidth={1.75} aria-label="Done" />
    case 'failed':
      return <AlertTriangle size={15} strokeWidth={1.75} aria-label={status.error ? `Failed: ${status.error}` : 'Failed'} />
    // The desktop's Waiting (its dashed circle) and Paused (a usage limit), where the computer reports them.
    case 'waiting':
      return <CircleDotDashed size={15} strokeWidth={1.75} aria-label="Waiting" />
    case 'paused':
      return <Pause size={15} strokeWidth={1.75} aria-label="Paused by a usage limit" />
    default:
      return null
  }
}

const STATUS_TONES: Partial<Record<ThreadStatus['state'], string>> = { processing: 'working', waiting: 'working', awaiting_input: 'waiting', completed: 'done', failed: 'error' }

/**
 * A project's picture, 48 round like a bot's face: its icon from the computer, else its initials on its colour, or a
 * folder for a thread in no project. Decorative: the row says the project in words.
 */
export function ProjectAvatar({ projectId, name, icon }: { projectId?: string; name?: string; icon?: string }) {
  const [broken, setBroken] = useState<string>()
  if (icon && broken !== icon) {
    return (
      <span className="m-sb-avatar m-sb-avatar--image" aria-hidden="true">
        <img src={icon} alt="" draggable={false} onError={() => setBroken(icon)} />
      </span>
    )
  }
  if (!projectId || !name) return <span className="m-sb-avatar m-sb-avatar--empty" aria-hidden="true"><Folder size={20} strokeWidth={1.75} /></span>
  return <span className="m-sb-avatar" style={{ ['--avatar-hue' as string]: `var(--hue-${projectHue(projectId)})` }} aria-hidden="true">{projectInitials(name)}</span>
}

/** Which computer a row is on, as the desktop marks a thread of another computer. */
export interface RowComputer {
  name: string
  /** What it runs, where the account says; the row's icon comes from it. */
  system?: ComputerSystem
  /** The computer cannot be reached; the row comes from the saved lists. */
  offline?: boolean
  /** This phone only reads there: its rows open, and offer nothing that changes them. */
  reads?: true
}

/**
 * A thread row's options: screen readers reach them through a hidden button after the row, outside the tab order;
 * keyboards use the context-menu key or Shift+F10 on the row, and a mouse its right-click. Pressing and holding a
 * project-view row opens them too; a held Threads-tab card starts selection instead, whose bar offers them again.
 */
function OptionsButton({ thread, onOptions }: { thread: ListThread; onOptions?(): void }) {
  if (!onOptions) return null
  return <button type="button" className="m-sr-only" tabIndex={-1} onClick={onOptions}>{`Options for ${thread.title}`}</button>
}

/** The computer's name beside its icon, and the offline mark when the row comes from the saved lists. */
function ComputerMark({ computer }: { computer: RowComputer }) {
  const title = computer.offline ? `Runs on ${computer.name} · Offline` : `Runs on ${computer.name}`
  return (
    <span className="m-sb-computer" data-state={computer.offline ? 'offline' : 'online'} title={title}>
      <Monitor size={14} strokeWidth={1.5} aria-hidden="true" />
      <span className="m-sb-computer__name">{computer.name}</span>
      {computer.offline && <WifiOff size={14} strokeWidth={1.5} className="m-sb-computer__state" aria-label="Offline" />}
    </span>
  )
}

/** The time at the end of a row's first line, for threads and bots alike: the clock today, then "Yesterday" or the date. */
function rowTime(at: string | number | undefined, now = new Date()): string {
  const date = new Date(at || NaN)
  if (Number.isNaN(date.getTime())) return ''
  const text = date.toISOString()
  return date.toDateString() === now.toDateString() ? botGroupTime(text) : botDayLabel(text, now)
}

/**
 * The computer a thread or a bot runs on, small and quiet on the row's third line: an icon for what it runs, its name,
 * and Offline in amber.
 */
function RowComputerLine({ id, computer }: { id?: string; computer: RowComputer }) {
  const Icon = computer.system === 'mac' ? Apple : computer.system === 'windows' ? Windows : Monitor
  return (
    <span id={id} className="bot-row-computer" title={`Runs on ${computer.name}`}>
      <Icon size={12} strokeWidth={1.6} aria-hidden="true" />
      <span className="bot-row-computer__name">{computer.name}</span>
      {computer.offline && <span className="bot-row-computer__offline"><WifiOff size={13} strokeWidth={1.6} aria-hidden="true" />Offline</span>}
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

/** What a thread's row does on a tap, a hold and a swipe: the list's handlers, read when it happens. */
interface RowActions {
  open(thread: ListThread): void
  options(thread: ListThread): void
  holdSelect(thread: ListThread): void
  swipe(thread: ListThread): void
}

/**
 * A row's props are what it shows, and its handlers are read from `actions` as it is touched, so opening a thread beside
 * the list draws only the rows it changes again.
 */
interface ThreadRowProps {
  thread: ListThread
  status?: ThreadStatus
  active: boolean
  /** The thread used last, beside the open one: its row has a faint fill. */
  last: boolean
  actions: { readonly current: RowActions }
  /** The row has options (press and hold, or a card's selection bar). */
  hasOptions: boolean
}

const CHECK_MARKS = { failing: CircleX, pending: Clock, waiting: Clock, passing: undefined }

/** A thread's pull requests: how many, the one that may still need something by its icon, and checks that need a look. */
function PullRequestCount({ entries }: { entries: readonly ThreadPullRequest[] }) {
  const { badge, checks, words } = pullRequestsMark(entries)
  const Icon = PULL_REQUEST_ICONS[badge?.label ?? 'Open']
  const Mark = checks && CHECK_MARKS[checks]
  return (
    <span className="m-sb-card__prs" role="img" aria-label={words}>
      {Mark && <Mark size={13} strokeWidth={1.8} data-checks={checks} aria-hidden="true" />}
      <Icon size={14} strokeWidth={1.5} data-tone={badge?.tone} aria-hidden="true" />{entries.length}
    </span>
  )
}

const ThreadCard = memo(function ThreadCard({ thread, projectName, projectIcon, status: runStatus, active, last, now, computerName, computerSystem, computerOffline, selected, showHidden = false, actions, hasOptions, holdSelects, swipes }: ThreadRowProps & {
  projectName?: string
  /** The project's picture from its computer, when it has one. */
  projectIcon?: string
  /** The time now, or the start of today for a row that counts nothing: it is then drawn again once a day, not every tick. */
  now: number
  /** The computer it runs on, what that one runs, and whether it can't be reached (`RowComputer`). */
  computerName?: string
  computerSystem?: ComputerSystem
  computerOffline?: boolean
  /** Set while the list is in selection mode: whether this row is picked. A tap then picks or drops it. */
  selected?: boolean
  /** Shows the hidden reason label (e.g. `Hidden for 3h`, `Hidden until reply`, `Hidden`) inside the Hidden section. */
  showHidden?: boolean
  /** Pressing and holding the row starts selection with this row picked. Without it a hold opens the options. */
  holdSelects: boolean
  /** Swiping the row to the left archives or unarchives it. */
  swipes: boolean
}) {
  const computer = computerName === undefined ? undefined : { name: computerName, system: computerSystem, offline: computerOffline }
  const onOptions = hasOptions ? () => actions.current.options(thread) : undefined
  const onHoldSelect = holdSelects ? () => actions.current.holdSelect(thread) : undefined
  const onSwipe = swipes ? () => actions.current.swipe(thread) : undefined
  const selecting = selected !== undefined
  const swipe = useSwipe(selecting ? undefined : onSwipe)
  // Once a hold takes, the same finger moving on can no longer archive the row (or the one behind the options sheet).
  const onHold = onHoldSelect ?? onOptions
  const hold = useLongPress(selecting || !onHold ? undefined : () => { swipe.cancel(); onHold() }, {
    ms: onHoldSelect ? SELECT_PRESS_MS : LONG_PRESS_MS,
    ...(onOptions ? { onMenu: onOptions } : {}),
  })
  const status = shownStatus(thread, runStatus)
  const swipeLabel = thread.settled ? 'Unarchive' : 'Archive'
  // The time is written as on a bot's row; how long a working thread has been at it stands in words beside its project.
  const time = rowTime(thread.updatedAt, new Date(now))
  const age = status?.state === 'processing' ? threadAge(status.since ?? thread.updatedAt, now) : undefined
  const working = age === undefined ? undefined : age && age !== 'now' ? `Working ${age}` : 'Working'
  const tone = status ? STATUS_TONES[status.state] : undefined
  const secret = !!status?.secret
  const hiddenText = showHidden ? hiddenLabel(thread, 'short', now) : undefined
  return (
    <div className="m-sb-swipe" data-thread={thread.id}>
    {swipe.offset > 0 && <span className="m-sb-swipe__reveal" style={{ width: swipe.offset }} data-ready={swipe.offset >= SWIPE_COMMIT_PX ? '' : undefined} aria-hidden="true">{thread.settled ? <ArchiveRestore size={24} strokeWidth={1.75} /> : <Archive size={24} strokeWidth={1.75} />}</span>}
    <button
      type="button"
      className={`m-sb-card${active ? ' is-active' : ''}${last ? ' is-last' : ''}${thread.settled ? ' is-settled' : ''}${showHidden ? ' is-hidden' : ''}${selected ? ' is-selected' : ''}${computer ? ' has-computer' : ''}`}
      style={swipe.offset > 0 ? { transform: `translateX(${-swipe.offset}px)` } : undefined}
      aria-current={active && !selecting ? 'true' : undefined}
      aria-pressed={selecting ? selected : undefined}
      aria-keyshortcuts={onOptions && !selecting ? 'Shift+F10' : undefined}
      onClick={() => actions.current.open(thread)}
      {...bothGestures(hold, swipe.handlers)}
    >
      {selecting ? (
        <span className="m-sb-avatar m-sb-avatar--check" aria-hidden="true">
          <span className={`m-sb-check${selected ? ' is-on' : ''}`}>{selected && <Check size={16} strokeWidth={2.4} />}</span>
        </span>
      ) : (
        <ProjectAvatar projectId={thread.projectId} name={projectName} icon={projectIcon} />
      )}
      {/* A bot's row (BotRow), line for line: the title with its marks and time, the project, then the computer. */}
      <span className="m-chat-row__text">
        <span className="bot-row-head">
          <span className="m-chat-row__name m-sb-card__title">{thread.title}</span>
          <span className="m-sb-card__marks" data-tone={tone}>
            {thread.unsent && <Clock size={14} strokeWidth={1.5} className="m-sb-card__unsent" aria-label="Not on its computer yet" />}
            {thread.pinned && <Pin size={14} strokeWidth={1.5} className="m-sb-card__pin" aria-label="Pinned" />}
            {thread.muted && <BellOff size={14} strokeWidth={1.5} className="m-sb-card__muted" aria-label="Muted" />}
            <CardStatus status={status} working={working} />
          </span>
          {time && <span className="bot-row-time">{time}</span>}
        </span>
        <span className="m-chat-row__preview bot-row-state m-sb-card__detail" data-tone="idle">
          <span className="m-sb-card__project">{projectName ?? 'No project'}</span>
          {(working || secret || hiddenText) && (
            <span className="m-sb-card__now">
              {/* Said by the status mark above. */}
              {working && <span className="m-sb-card__working" aria-hidden="true">{working}</span>}
              {secret && <span className="m-sb-card__secret" aria-hidden="true">{SECRET_WAIT}</span>}
              {hiddenText && <span className="m-sb-card__hidden"><EyeOff size={13} strokeWidth={1.5} aria-hidden="true" />{hiddenText}</span>}
            </span>
          )}
          <span className="m-sb-card__end">
            {thread.worktree && <GitBranch size={14} strokeWidth={1.5} aria-label="Worktree" />}
            {thread.pullRequests && <PullRequestCount entries={thread.pullRequests} />}
            {thread.provider && <span className="m-sb-card__provider" aria-hidden="true"><ProviderIcon providerId={thread.provider} size={14} /></span>}
          </span>
        </span>
        {computer && <RowComputerLine computer={computer} />}
      </span>
    </button>
    {!selecting && <OptionsButton thread={thread} onOptions={onOptions} />}
    {/* The swipe's action for screen readers, beside the row like its options. */}
    {!selecting && onSwipe && (
      <button type="button" className="m-sr-only" tabIndex={-1} onClick={onSwipe}>{`${swipeLabel} ${thread.title}`}</button>
    )}
    </div>
  )
})

const ThreadRow = memo(function ThreadRow({ thread, status: runStatus, active, last, actions, hasOptions }: ThreadRowProps) {
  const onOptions = hasOptions ? () => actions.current.options(thread) : undefined
  const status = shownStatus(thread, runStatus)
  const hold = useLongPress(onOptions)
  return (
    <>
    <button type="button" data-thread={thread.id} className={`m-sb-row${active ? ' is-active' : ''}${last ? ' is-last' : ''}`} aria-current={active ? 'true' : undefined} aria-keyshortcuts={onOptions ? 'Shift+F10' : undefined} onClick={() => actions.current.open(thread)} {...hold}>
      {thread.pinned && <Pin size={12} strokeWidth={2} className="m-sb-row__pin" aria-label="Pinned" />}
      <span className="m-sb-row__title">{thread.title}</span>
      <span className="m-sb-row__trailing">
        {thread.unsent && <Clock size={13} className="m-faint" aria-label="Not on its computer yet" />}
        {thread.muted && <BellOff size={13} className="m-sb-row__muted" aria-label="Muted" />}
        <StatusIcon status={status} />
        {thread.worktree && <GitBranch size={13} className="m-faint" aria-label="Worktree" />}
      </span>
    </button>
    <OptionsButton thread={thread} onOptions={onOptions} />
    </>
  )
})

function Collapsible({ title, count, open, onToggle, icon, label, children }: { title: string; count?: number; open: boolean; onToggle(): void; icon?: ReactNode; label?: string; children: ReactNode }) {
  return (
    <section className="m-sb-section" aria-label={label}>
      <button type="button" className="m-sb-section__toggle" aria-expanded={open} aria-label={label} onClick={onToggle}>
        <ChevronDown size={14} className={`m-sb-chevron${open ? ' is-open' : ''}`} aria-hidden="true" />
        {icon}
        <span>{title}</span>
        {count !== undefined && <span className="m-sb-section__count">{count}</span>}
      </button>
      <Collapse open={open}>{children}</Collapse>
    </section>
  )
}

function ProjectGroup({ project, threads, empty, none, lists, selectedId, lastThread, computer, expanded: open, onToggle, actions, hasOptions, onNewThread }: {
  project: ListProject
  threads: ListThread[]
  /** It is known to have no threads, not only none that pass the filter or were saved. */
  empty: boolean
  /** What it says, open, while it shows no thread. */
  none: string
  lists: ComputerLists
  selectedId?: string
  lastThread?: UsedThread
  computer?: RowComputer
  expanded: boolean
  onToggle(): void
  actions: { readonly current: RowActions }
  hasOptions: boolean
  onNewThread?(project: ListProject): void
}) {
  const [all, setAll] = useState(false)
  const shown = all ? threads : threads.slice(0, PROJECT_PREVIEW_LIMIT)
  const busy = threads.some((thread) => lists.status[thread.id]?.state === 'processing')
  // With no threads there is nothing to open: as on the desktop, a tap on the row starts one where this phone may.
  const starts = empty && onNewThread ? () => onNewThread(project) : undefined
  const expanded = open && !starts
  return (
    <div className={`m-sb-project${empty ? ' is-empty' : ''}`} style={{ ['--project-hue' as string]: `var(--hue-${projectHue(project.id)})` }}>
      <div className="m-sb-project__head">
        <button type="button" className="m-sb-project__row" aria-expanded={starts ? undefined : expanded} onClick={starts ?? onToggle}>
          {expanded ? <FolderOpen size={17} className="m-sb-project__icon" aria-hidden="true" /> : <Folder size={17} className="m-sb-project__icon" aria-hidden="true" />}
          <span className="m-sb-project__name">{project.name}</span>
          {computer && <ComputerMark computer={computer} />}
          {!expanded && busy && <Loader2 size={14} className="m-sb-status m-sb-status--running m-sb-spin" aria-label="Working" />}
          {!expanded && (empty ? <span className="m-sb-project__count" aria-label="No threads">0</span> : threads.length > 0 && <span className="m-sb-project__count">{threads.length}</span>)}
        </button>
        {onNewThread && (
          <button type="button" className="m-sb-project__new" aria-label={`New thread in ${project.name}`} title="New thread" onClick={() => onNewThread(project)}>
            <MessageSquarePlus size={17} />
          </button>
        )}
      </div>
      <Collapse open={expanded}>
        <div className="m-sb-children">
          {threads.length === 0 && <p className="m-sb-empty">{none}</p>}
          {shown.map((thread) => (
            <ThreadRow key={thread.id} thread={thread} status={lists.status[thread.id]} active={thread.id === selectedId} last={isLastThread(lastThread, thread)} actions={actions} hasOptions={hasOptions} />
          ))}
          {threads.length > PROJECT_PREVIEW_LIMIT && (
            <button type="button" className="m-sb-more" onClick={() => setAll((value) => !value)}>{all ? 'Show less' : `Show ${threads.length - PROJECT_PREVIEW_LIMIT} more`}</button>
          )}
        </div>
      </Collapse>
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
        <span className="m-chat-row__preview">{computer && <span>{computer.name}{computer.offline && <WifiOff size={14} strokeWidth={1.5} className="m-sb-offline" aria-label="Offline" />}{' · '}</span>}{chatPreview(chat)}</span>
      </span>
      {working && <span className="m-chat-working-dot" role="img" aria-label="Working" />}
      {!working && chat.run?.state === 'failed' && <AlertTriangle size={14} className="m-sb-status m-sb-status--error" aria-label="Failed" />}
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

const botActivityAt = (bot: ListBot) => bot.last?.at ?? bot.createdAt

/**
 * A bot's row (#1404, #915): its face (sleeping at full colour when idle), its name, unread count
 * badge (hidden while open), last time, and under them what it does now in coloured words or its
 * latest reply when idle or when its computer can't be reached. The computer has a line of its own under that.
 * Press and hold opens its options.
 */
function BotRow({ bot, active, computer, onOpen, onOptions }: {
  bot: ListBot
  active: boolean
  computer?: RowComputer
  onOpen(): void
  onOptions?(): void
}) {
  const hold = useLongPress(onOptions)
  const computerId = useId()
  const line = botRowLine(bot, !!computer?.offline)
  const preview = (line.resting || computer?.offline) && bot.lastReply ? bot.lastReply : undefined
  const time = bot.last ? rowTime(bot.last.at) : undefined
  const unread = active ? 0 : bot.unread
  return (
    <>
      <button
        type="button"
        className={`m-chat-row bot-list-row${computer ? ' has-computer' : ''}${active ? ' is-active' : ''}`}
        aria-current={active ? 'true' : undefined}
        aria-label={`Message ${bot.name}`}
        aria-describedby={computer ? computerId : undefined}
        aria-keyshortcuts={onOptions ? 'Shift+F10' : undefined}
        onClick={onOpen}
        {...hold}
      >
        <span className={`bot-row-face${line.resting ? ' is-resting' : ''}`}>
          <LazyBotFace
            look={bot.look}
            state={line.resting ? 'paused' : bot.state}
            size={48}
            view="head"
            round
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
            {preview ?? line.text}
          </span>
          {computer && <RowComputerLine id={computerId} computer={computer} />}
        </span>
      </button>
      {onOptions && (
        <button type="button" className="m-sr-only" tabIndex={-1} onClick={onOptions}>{`Options for ${bot.name}`}</button>
      )}
    </>
  )
}

/** The desktop's filter mark (ThreadFilterBar's FilterLines): three lines, each shorter. */
function FilterLines({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
      <path d="M4 7h16M7 12h10M10 17h4" />
    </svg>
  )
}

/** The filter's pick of the threads in no project, or in one that was removed. */
const NO_PROJECT = 'none'

/** What the filter button narrows the threads to: one project (merged id) or `NO_PROJECT`, one computer (node id), or both. */
interface ThreadScope {
  projectId?: string
  nodeId?: string
  /** My threads (default) or Bot threads, as the desktop's Show. */
  show?: ThreadShow
  /** One bot (merged id): the threads it started or answers. Overrides `show`. */
  botId?: string
}

/** The scope without one of its picks. */
function without(scope: ThreadScope, ...keys: (keyof ThreadScope)[]): ThreadScope {
  const next = { ...scope }
  for (const key of keys) delete next[key]
  return next
}

/** Whether a row (by its merged id, and its project's) passes the filter. */
function inScope(scope: ThreadScope, id: string, projectId: string | undefined): boolean {
  if (scope.projectId && projectId !== scope.projectId) return false
  if (scope.nodeId && splitKey(id)?.nodeId !== scope.nodeId) return false
  return true
}

const projectOf = ({ projectNames }: SidebarModel, { projectId }: ListThread): string => (projectId && projectNames.has(projectId) ? projectId : NO_PROJECT)

function scopedModel(model: SidebarModel, scope: ThreadScope): SidebarModel {
  const keep = (thread: ListThread) => inScope(scope, thread.id, projectOf(model, thread)) && matchesThreadShow(thread, scope.show, scope.botId)
  const byProject = new Map<string, ListThread[]>()
  for (const [id, threads] of model.byProject) {
    const kept = threads.filter(keep)
    if (kept.length) byProject.set(id, kept)
  }
  const threads = model.threads.filter(keep)
  const shownIds = new Set(threads.map((thread) => thread.id))
  const hidden = model.hidden.filter((thread) => inScope(scope, thread.id, projectOf(model, thread)) && !shownIds.has(thread.id))
  return { ...model, threads, settled: model.settled.filter(keep), hidden, byProject, standalone: model.standalone.filter(keep) }
}

/** The computers the rows name, once each, by name. */
function scopeComputers(threads: readonly ListThread[], computerOf: (id: string) => RowComputer | undefined): { nodeId: string; name: string }[] {
  const found = new Map<string, string>()
  for (const thread of threads) {
    const nodeId = splitKey(thread.id)?.nodeId
    const name = nodeId && !found.has(nodeId) ? computerOf(thread.id)?.name : undefined
    if (nodeId && name) found.set(nodeId, name)
  }
  return [...found].map(([nodeId, name]) => ({ nodeId, name })).sort((a, b) => a.name.localeCompare(b.name))
}

function ScopeChips({ chips }: { chips: { key: string; label: string; clear(): void }[] }) {
  return (
    <div className="m-chips m-sb-scope" role="group" aria-label="Filters">
      {chips.map((chip) => (
        <button key={chip.key} type="button" className="m-chip m-sb-scope-chip" aria-pressed="true" aria-label={`Clear filter: ${chip.label}`} onClick={chip.clear}>
          {chip.label}
          <X size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      ))}
    </div>
  )
}

/** One choice in the filter sheet, in the sheets' option row (ComposerSheets.tsx). */
function SheetOption({ selected, onClick, leading, title, detail, role = 'menuitemradio' }: { selected: boolean; onClick(): void; leading?: ReactNode; title: string; detail?: string; role?: 'menuitemradio' | 'menuitemcheckbox' }) {
  return (
    <button type="button" role={role} aria-checked={selected} className={`m-option${selected ? ' m-option--selected' : ''}`} onClick={onClick}>
      {leading && <span className="m-option__leading">{leading}</span>}
      <span className="m-option__body">
        <span className="m-option__title">{title}</span>
        {detail && <span className="m-option__detail">{detail}</span>}
      </span>
      {selected && <Check size={20} className="m-option__check" />}
    </button>
  )
}

/**
 * The filter button's sheet (the desktop's filter menu at phone size): Group by status on the Threads list, then pick a
 * project, and a computer when there are several.
 */
function ThreadFilterSheet({ open, onClose, scope, onScope, projects, loose, computers, bots, byStatus, onByStatus }: {
  open: boolean
  onClose(): void
  scope: ThreadScope
  onScope(scope: ThreadScope): void
  projects: readonly ListProject[]
  /** Some threads are in no project. */
  loose: boolean
  computers: readonly { nodeId: string; name: string }[]
  bots: readonly { id: string; name: string }[]
  /** Set on the Threads list only: whether Group by status is on. */
  byStatus?: boolean
  onByStatus?(on: boolean): void
}) {
  return (
    <Sheet open={open} title="Filter threads" onClose={onClose}>
      {byStatus !== undefined && onByStatus && (
        <div className="m-options" role="menu" aria-label="List">
          <h3 className="m-sheet__section">List</h3>
          <SheetOption
            role="menuitemcheckbox"
            selected={byStatus}
            onClick={() => onByStatus(!byStatus)}
            title="Group by status"
            detail="Working threads fold into a section at the bottom"
          />
        </div>
      )}
      <div className="m-options" role="menu" aria-label="Show">
        <h3 className="m-sheet__section">Show</h3>
        {THREAD_SHOWS.map((show) => (
          <SheetOption
            key={show}
            selected={!scope.botId && (scope.show ?? 'mine') === show}
            onClick={() => onScope({ ...without(scope, 'botId', 'show'), ...(show === 'mine' ? {} : { show }) })}
            title={SHOW_LABELS[show]}
            detail={show === 'bots' ? 'Threads bots started' : undefined}
          />
        ))}
      </div>
      {bots.length > 0 && (
        <div className="m-options" role="menu" aria-label="Bot">
          <h3 className="m-sheet__section">Bot</h3>
          <SheetOption selected={!scope.botId} onClick={() => onScope(without(scope, 'botId'))} title="Any bot" />
          {bots.map((bot) => (
            <SheetOption key={bot.id} selected={scope.botId === bot.id} onClick={() => onScope({ ...without(scope, 'show'), botId: bot.id })} title={bot.name} />
          ))}
        </div>
      )}
      <div className="m-options" role="menu" aria-label="Project">
        <h3 className="m-sheet__section">Project</h3>
        <SheetOption selected={!scope.projectId} onClick={() => onScope(without(scope, 'projectId'))} title="All projects" />
        {loose && <SheetOption selected={scope.projectId === NO_PROJECT} onClick={() => onScope({ ...scope, projectId: NO_PROJECT })} title="No project" />}
        {projects.map((project) => (
          <SheetOption
            key={project.id}
            selected={scope.projectId === project.id}
            onClick={() => onScope({ ...scope, projectId: project.id })}
            title={project.name}
          />
        ))}
      </div>
      {computers.length > 1 && (
        <div className="m-options" role="menu" aria-label="Computer">
          <h3 className="m-sheet__section">Computer</h3>
          <SheetOption selected={!scope.nodeId} onClick={() => onScope(without(scope, 'nodeId'))} title="All computers" />
          {computers.map((computer) => (
            <SheetOption key={computer.nodeId} selected={scope.nodeId === computer.nodeId} onClick={() => onScope({ ...scope, nodeId: computer.nodeId })} leading={<Monitor size={20} strokeWidth={1.75} />} title={computer.name} />
          ))}
        </div>
      )}
    </Sheet>
  )
}

export interface SidebarProps {
  lists: ComputerLists
  directory?: Directory
  tab: SidebarTab
  selectedId?: string
  /** The thread used last beside the open one, whose row is marked a little (lastThread.ts). */
  lastThread?: UsedThread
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
  /** The open bot's id. */
  selectedBotId?: string
  /** For lists merged from several computers: the computer of a row, by its id. Rows then name their computer. */
  computerOf?(id: string): RowComputer | undefined
  /**
   * Where a thread runs, also with one computer paired: what its row may change, and whether its status still counts.
   * Falls back to `computerOf`, which alone says what a row names.
   */
  threadComputerOf?(id: string): RowComputer | undefined
  /** `recent` orders the Threads tab by activity, for merged lists. */
  order?: 'desktop' | 'recent'
  /** Opens a thread's options (press and hold, right-click, or the context-menu key on a row). */
  onThreadOptions?(thread: ListThread): void
  /** The picked threads' keys while the Threads tab is in selection mode; undefined otherwise. */
  selection?: ReadonlySet<string>
  /** Picks or drops a thread in selection mode. */
  onToggleSelect?(thread: ListThread): void
  /** Starts selection mode with this thread picked (a held card); without it a held card opens its options. */
  onStartSelect?(thread: ListThread): void
  /** Swiping a Threads tab card to the left archives (or unarchives) it. */
  onSwipeArchive?(thread: ListThread): void
  /** Counts taps on the dock's + in the Groups tab, which makes or joins a Group. */
  addGroup?: number
  /** Signs in with Mousse ID, where that is what brings Groups to this phone. */
  onSignIn?(): void
  /** Each project's picture from its computer (merged project id → data URL). */
  projectIcons?: ReadonlyMap<string, string>
  /** Switches the Threads tab between the list and the projects (the search row's swap button). */
  onSwapView?(): void
  /** Reads the threads archived too long ago to be in the lists: Archived opened, or a search. Its identity changes when a computer connects. */
  onArchived?(): void
}

function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(timer)
  }, [ms])
  return now
}

export function Sidebar({ lists: given, directory, tab, selectedId, lastThread, onOpenThread, onOpenChat, onNewThread, onOpenBot, onBotOptions, onNewBot, canMakeBots, selectedBotId, computerOf, threadComputerOf, order = 'desktop', onThreadOptions, selection, onToggleSelect, onStartSelect, onSwipeArchive, addGroup = 0, onSignIn, projectIcons, onSwapView, onArchived }: SidebarProps) {
  const whereRuns = threadComputerOf ?? computerOf
  const lists = useMemo(() => withoutUnknownWork(given, (key) => whereRuns?.(key)?.offline === true), [given, whereRuns])
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<TriageFilter>('all')
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [settledOpen, setSettledOpen] = useState(false)
  const [hiddenOpen, setHiddenOpen] = useState(false)
  const [standaloneOpen, setStandaloneOpen] = useState(false)
  const [chatsCollapsed, setChatsCollapsed] = useState<Record<string, boolean>>(readChatsCollapsed)
  // The filter button's picks (ThreadFilterBar's Project and Computer): one project, one computer, or neither.
  const [scope, setScope] = useState<ThreadScope>({})
  const [filterOpen, setFilterOpen] = useState(false)
  // Group by status (the desktop's `threadFeedGroupByStatus`): the threads at work fold into a Working section.
  const [byStatus, setByStatus] = useState(savedGroupByStatus)
  const [workingOpen, setWorkingOpen] = useState(savedWorkingOpen)
  const now = useNow()
  const found = useMemo(() => sidebarModel(lists, query, order, now), [lists, query, order, now])
  const model = useMemo(() => scopedModel(found, scope), [found, scope])
  const loose = useMemo(() => [found.standalone, found.settled, found.hidden].some((threads) => threads.some((thread) => projectOf(found, thread) === NO_PROJECT)), [found])
  const places = useMemo((): ThreadPlaces => new Map([
    ...model.threads.map((thread) => [thread.id, 'listed'] as const),
    ...model.settled.map((thread) => [thread.id, 'archived'] as const),
    ...model.hidden.map((thread) => [thread.id, 'hidden'] as const),
  ]), [model])

  const searching = !!query.trim()
  // Back leaves a search before it leaves the app. With a thread or bot open beside the list, Back is theirs.
  useBackLayer(!!query && !selectedId && !selectedBotId, () => setQuery(''))
  const wantsArchived = tab === 'threads' && (settledOpen || searching)
  // The live lists leave out threads archived long ago, so they do not say when one of those is deleted: read again while they show.
  useEffect(() => {
    if (!wantsArchived || !onArchived) return
    onArchived()
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') onArchived() }, ARCHIVED_REFRESH_MS)
    return () => clearInterval(timer)
  }, [wantsArchived, onArchived])
  const needle = query.trim().toLowerCase()
  const toggleChatSection = (key: string) => {
    setChatsCollapsed((current) => {
      const next = { ...current, [key]: !current[key] }
      saveChatsCollapsed(next)
      return next
    })
  }
  const botsOpen = searching || !chatsCollapsed.bots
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
  // The Groups tab has a search once it lists something; reading the list again leaves it in place. Groups shown from
  // what was saved, while the list is read or when it could not be, count too: the search is above them from the first
  // frame, so the live list does not push the rows down under a finger on its way to a channel.
  const listsGroups = useRef(false)
  if (!directory || directory.status === 'ready' || directory.groups.length)
    listsGroups.current = !!directory?.groups.length || lists.chats.some((chat) => chat.kind === 'group')
  // Recent: direct chats, the latest first.
  const recent = model.direct
    .map((chat) => ({ at: chat.updatedAt, key: chat.id, row: () => <ChatRow key={chat.id} chat={chat} active={!!chat.threadId && chat.threadId === selectedId} computer={computerOf?.(chat.id)} onOpen={() => onOpenChat(chat)} /> }))
    .sort((a, b) => b.at - a.at)
  const [recentShown, setRecentShown] = useState(RECENT_PAGE)
  useEffect(() => setRecentShown(RECENT_PAGE), [tab, needle])
  const allProjects = useProjectPlaces(lists)
  const projects = allProjects.filter((project) => inScope(scope, project.id, project.id))
  // The computers the filter can pick: those the rows name (only when there are several).
  const computers = computerOf ? scopeComputers(lists.threads, computerOf) : []
  const scopeChips: { key: string; label: string; clear(): void }[] = [
    ...(scope.projectId ? [{ key: 'project', label: scope.projectId === NO_PROJECT ? 'No project' : model.projectNames.get(scope.projectId) ?? 'Project', clear: () => setScope((current) => without(current, 'projectId')) }] : []),
    ...(scope.nodeId ? [{ key: 'computer', label: computers.find((entry) => entry.nodeId === scope.nodeId)?.name ?? 'Computer', clear: () => setScope((current) => without(current, 'nodeId')) }] : []),
    ...(scope.botId
      ? [{ key: 'bot', label: lists.bots.find((bot) => bot.id === scope.botId)?.name ?? 'Bot', clear: () => setScope((current) => without(current, 'botId')) }]
      : scope.show === 'bots'
        ? [{ key: 'show', label: 'Bot threads', clear: () => setScope((current) => without(current, 'show')) }]
        : []),
  ]
  const changes = (id: string): boolean => !whereRuns?.(id)?.reads
  const rowActions = useRef<RowActions>(null as unknown as RowActions)
  rowActions.current = {
    open: (thread) => (!selection ? onOpenThread(thread) : changes(thread.id) && onToggleSelect?.(thread)),
    options: (thread) => onThreadOptions?.(thread),
    holdSelect: (thread) => onStartSelect?.(thread),
    swipe: (thread) => onSwipeArchive?.(thread),
  }
  const today = new Date(now).setHours(0, 0, 0, 0)
  const card = (thread: ListThread, showHidden = false) => {
    const computer = computerOf?.(thread.id)
    const writes = changes(thread.id)
    return <ThreadCard
      key={thread.id}
      thread={thread}
      projectName={thread.projectId ? model.projectNames.get(thread.projectId) : undefined}
      projectIcon={thread.projectId ? projectIcons?.get(thread.projectId) : undefined}
      status={lists.status[thread.id]}
      active={thread.id === selectedId}
      last={isLastThread(lastThread, thread)}
      now={showHidden || lists.status[thread.id]?.state === 'processing' ? now : today}
      computerName={computer?.name}
      computerSystem={computer?.system}
      computerOffline={computer?.offline}
      showHidden={showHidden}
      {...(selection ? { selected: selection.has(thread.id) } : {})}
      actions={rowActions}
      hasOptions={writes && !!onThreadOptions}
      holdSelects={writes && !!onStartSelect}
      swipes={writes && !!onSwipeArchive}
    />
  }
  const atWork = useMemo(() => threadsAtWork(lists), [lists])
  const counts = triageCounts(model.threads, lists.status)
  const filtered = filter === 'all' ? model.threads : model.threads.filter((thread) => triageMatches(lists.status[thread.id]?.state, filter, !!thread.openSecretRequests))
  // With Group by status on, All lists the threads free for a next task, and the ones at work (Working or Waiting, as
  // on the desktop) fold into a Working section under them, above Archived; a thread moves back up, to its place, once
  // its work ends. The Working and Waiting chips list them plainly. The open thread (beside the list on a wide screen)
  // stays in its section until another opens, so a send from it does not fold it away.
  const grouping = byStatus && filter === 'all'
  const lastWorking = useRef<ReadonlySet<string>>(new Set())
  const { feedRows, workingRows } = useMemo(() => {
    if (!grouping) return { feedRows: filtered, workingRows: [] as ListThread[] }
    const idle: ListThread[] = []
    const working: ListThread[] = []
    for (const thread of filtered) {
      const held = thread.id === selectedId
      ;((held ? lastWorking.current.has(thread.id) : atWork.has(thread.id)) ? working : idle).push(thread)
    }
    return { feedRows: idle, workingRows: working }
    // `filtered` is new each render; what it holds follows these.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [grouping, model, filter, atWork, selectedId, lists.status])
  useEffect(() => {
    lastWorking.current = new Set(workingRows.map((thread) => thread.id))
  }, [workingRows])
  const toggleWorking = () => setWorkingOpen((open) => {
    saveWorkingOpen(!open)
    return !open
  })
  const emptyLine = searching
    ? `No threads match “${query.trim()}”.`
    : filter === 'all' ? 'No threads yet.' : `No ${TRIAGE_LABELS[filter].toLowerCase()} threads.`
  const computerGroups = tab === 'groups' && model.groups.length > 0 && (
    <section aria-labelledby="computer-groups">
      <div className="m-section-heading bot-section-heading"><h2 id="computer-groups">On your computers</h2></div>
      <div className="m-chat-list">{model.groups.map((chat) => <ChatRow key={chat.id} chat={chat} active={!!chat.threadId && chat.threadId === selectedId} computer={computerOf?.(chat.id)} onOpen={() => onOpenChat(chat)} />)}</div>
    </section>
  )

  return (
    <div className="m-sidebar">
      {(tab !== 'groups' || searching || listsGroups.current) && (
        <div className="m-sidebar__top">
          <SearchField value={query} onChange={setQuery} placeholder={tab === 'chats' ? 'Search bots and chats' : tab === 'groups' ? 'Search Groups' : 'Search threads'} />
          {(tab === 'threads' || tab === 'projects') && (
            <>
              <button
                type="button"
                className={`m-sb-tool${scopeChips.length ? ' is-set' : ''}`}
                aria-label={scopeChips.length ? `Filter threads, ${scopeChips.map((chip) => chip.label).join(', ')}` : 'Filter threads'}
                aria-haspopup="dialog"
                aria-expanded={filterOpen}
                onClick={() => setFilterOpen(true)}
              >
                <FilterLines size={18} />
              </button>
              {onSwapView && (
                <button type="button" className="m-sb-tool" aria-label={tab === 'projects' ? 'Show as a list' : 'Show by project'} onClick={onSwapView}>
                  <ArrowLeftRight size={18} strokeWidth={1.9} />
                </button>
              )}
            </>
          )}
        </div>
      )}
      {(tab === 'threads' || tab === 'projects') && (
        <ThreadFilterSheet
          open={filterOpen}
          onClose={() => setFilterOpen(false)}
          scope={scope}
          onScope={(next) => { setScope(next); setFilterOpen(false); if (next.projectId === NO_PROJECT && scope.projectId !== NO_PROJECT) setStandaloneOpen(true) }}
          projects={allProjects}
          loose={loose || scope.projectId === NO_PROJECT}
          computers={computers}
          bots={lists.bots ?? []}
          {...(tab === 'threads' ? { byStatus, onByStatus: (on: boolean) => { setByStatus(on); saveGroupByStatus(on); setFilterOpen(false) } } : {})}
        />
      )}
      <RowMotion id={`m-sidebar-panel-${tab}`} labelledBy={`m-sidebar-tab-${dockTabOf(tab)}`} places={places} view={JSON.stringify([tab, filter, needle, scope, byStatus])}>
        {tab === 'projects' && scopeChips.length > 0 && <ScopeChips chips={scopeChips} />}
        {tab === 'projects' && (
          <>
            {projects.length === 0 && !((searching || scope.projectId === NO_PROJECT) && model.standalone.length) && <p className="m-sb-empty">{searching ? `No threads match “${query.trim()}”.` : scope.projectId === NO_PROJECT ? 'No threads.' : 'No projects yet.'}</p>}
            {projects.map((project) => {
              const threads = model.byProject.get(project.id) ?? []
              if (searching && !threads.length && !project.name.toLowerCase().includes(query.trim().toLowerCase())) return null
              return (
                <ProjectGroup
                  key={project.id}
                  project={project}
                  threads={threads}
                  empty={!project.cut && !found.byProject.has(project.id)}
                  none={found.byProject.has(project.id) ? 'No threads match the filter.' : project.cut ? 'No threads saved on this phone.' : 'No threads yet.'}
                  lists={lists}
                  selectedId={selectedId}
                  lastThread={lastThread}
                  computer={computerOf?.(project.id)}
                  expanded={searching || expanded.has(project.id)}
                  onToggle={() => toggle(project.id)}
                  actions={rowActions}
                  hasOptions={changes(project.id) && !!onThreadOptions}
                  {...(changes(project.id) ? { onNewThread } : {})}
                />
              )
            })}
            {model.standalone.length > 0 && (
              <Collapsible title="Recent chats" count={model.standalone.length} open={searching || standaloneOpen} onToggle={() => setStandaloneOpen((value) => !value)}>
                <div className="m-sb-children m-sb-children--flat">
                  {model.standalone.map((thread) => (
                    <ThreadRow key={thread.id} thread={thread} status={lists.status[thread.id]} active={thread.id === selectedId} last={isLastThread(lastThread, thread)} actions={rowActions} hasOptions={!!onThreadOptions && changes(thread.id)} />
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
                {scopeChips.map((chip) => (
                  <button key={chip.key} type="button" className="m-chip m-sb-scope-chip" aria-pressed="true" aria-label={`Clear filter: ${chip.label}`} onClick={chip.clear}>
                    {chip.label}
                    <X size={14} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                ))}
              </div>
            </div>
            {filtered.length === 0 && <p className="m-sb-empty">{emptyLine}</p>}
            <div className="m-sb-feed">{feedRows.map((thread) => card(thread))}</div>
            {workingRows.length > 0 && (
              <Collapsible
                title="Working"
                count={workingRows.length}
                open={searching || workingOpen}
                onToggle={toggleWorking}
                label={`Working · ${workingRows.length}`}
                icon={<Activity size={14} strokeWidth={1.75} aria-hidden="true" />}
              >
                <div className="m-sb-feed">{workingRows.map((thread) => card(thread))}</div>
              </Collapsible>
            )}
            {filter === 'all' && (model.settled.length > 0 || (onArchived && !searching)) && (
              <Collapsible title="Archived" count={model.settled.length || undefined} open={settledOpen} onToggle={() => setSettledOpen((value) => !value)}>
                {model.settled.length === 0 && <p className="m-sb-empty">No archived threads.</p>}
                <div className="m-sb-feed">{model.settled.map((thread) => card(thread))}</div>
              </Collapsible>
            )}
            {filter === 'all' && model.hidden.length > 0 && (
              <Collapsible title="Hidden" count={model.hidden.length} open={searching || hiddenOpen} onToggle={() => setHiddenOpen((value) => !value)}>
                <div className="m-sb-feed">{model.hidden.map((thread) => card(thread, true))}</div>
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
                  <Collapse open={botsOpen}>{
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
                        <p className="bot-empty-page__title">No bots yet</p>
                        <p className="bot-empty-page__body">
                          {canMakeBots ? 'The bots on your computers show here.' : 'Bots show here from the computers where you have Full.'}
                        </p>
                        {canMakeBots && onNewBot && (
                          <Button variant="primary" onClick={onNewBot}>New bot</Button>
                        )}
                      </div>
                    )
                  }
                  </Collapse>
                </section>
              </BotBoundary>
            )}
            {recent.length === 0 && !onOpenBot && (
              <p className="m-sb-empty">{searching ? `No chats match “${query.trim()}”.` : 'No chats yet. Start one with an agent on the computer.'}</p>
            )}
            {searching && recent.length + bots.length === 0 && onOpenBot && (
              <p className="m-sb-empty">{`No chats match “${query.trim()}”.`}</p>
            )}
            {recent.length > 0 && (
              <section aria-label="Recent">
                <FoldableChatHeading title="Recent" open={recentOpen} onToggle={() => toggleChatSection('recent')} />
                <Collapse open={recentOpen}>
                  <>
                    <div className="m-chat-list">{recent.slice(0, recentShown).map((entry) => entry.row())}</div>
                    {recent.length > recentShown && <MoreRows key={recentShown} onNear={() => setRecentShown((shown) => shown + RECENT_PAGE)} />}
                  </>
                </Collapse>
              </section>
            )}
          </>
        )}

        {tab === 'groups' && (
          <>
            {directory
              ? <GroupsTree key={JSON.stringify([directory.session.profileId, directory.session.sessionId])} directory={directory} needle={needle} add={addGroup} onSignIn={onSignIn}>{computerGroups}</GroupsTree>
              : <NoGroupsHere searching={searching} onSignIn={onSignIn}>{computerGroups}</NoGroupsHere>}
            {searching && !model.groups.length && (!directory || (directory.status === 'ready' && !matchingGroups(directory, needle).length)) && (
              <p className="m-sb-empty">{`No Groups match “${query.trim()}”.`}</p>
            )}
          </>
        )}
      </RowMotion>
    </div>
  )
}
