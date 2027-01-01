// Tool call rows, after the desktop's agent-elements tools: one quiet row per call (tool-row-base.tsx) with the
// tool's own icon (tool-icon.tsx), which pulses while the call runs and turns red when it fails. Commands, edits,
// searches and to-do lists are rows too; a plan keeps its card. Rows are not faded: they step back from the reply by
// size and the muted colour, as `.an-tool-chrome` does.
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AnsweredQuestion, ChatItem, ChatToolCall } from '../../connection/types'
import {
  baseName,
  bashCommand,
  bashOutput,
  bashOutputLines,
  commandLabel,
  diffStats,
  displayPath,
  editDiff,
  filePathOf,
  formatBytes,
  formatCommandDuration,
  formatElapsed,
  plainResultText,
  subagentDuration,
  subagentReport,
  subagentStarted,
  subagentState,
  type SubagentState,
  genericTitle,
  hunks,
  liveThoughtText,
  mcpArgs,
  mcpDisplayName,
  mcpTitle,
  outputText,
  searchLabels,
  searchResults,
  shortPath,
  thoughtHeadline,
  todosOf,
  toolState,
  truncate,
  type DiffLine,
  type ToolState,
} from './format'
import { languageForPath, useHighlight } from './useHighlight'
import {
  ThinkingIcon,
  Check,
  ChevronDown,
  ChevronRight,
  CircleX,
  Copy,
  Eye,
  FileText,
  GitBranch,
  MessageQuestion,
  MessageSquarePlus,
  MousseToolIcon,
  RowEdit,
  RowSearch,
  RowSubagent,
  RowTodo,
  RowWeb,
  Send,
  Sparkles,
  Terminal,
  Wrench,
  X,
  type TimelineIcon,
} from './icons'
import { ApprovalDetail } from './ApprovalDetail'
import { answeredApproval } from './approvalPrompt'
import { SentAttachments } from './SentFiles'
import { mousseToolLabels, mousseToolOf, mousseToolSubject, webSearchSites } from './mousseTools'
import { CodeBlock, Markdown } from './Markdown'
import { BoxedRowsContext, LiveRunBodyContext, RecoveredFailuresContext, useOfflineComputer, useTimelineActions } from './context'
import { copyText } from './actions'
import { ProviderIcon } from '../components/providerIcons'
import { Collapse } from '../components/Collapse'
import { GlideFold } from '../components/GlideFold'
import { Shine } from '../components/Shine'
import { useSubagentProviderId } from '../lib/subagentProvider'

/** A line's words, swept by a bright band while `active`. `children` draws them where they are more than the plain words. */
export function Shimmer({ active, words, children = words, className = '' }: { active: boolean; words: string; children?: ReactNode; className?: string }) {
  return <span className={`m-tl-shimmer${active ? ' m-tl-shimmer--active' : ''} ${className}`.trim()}>{children}{active && <Shine words={words} />}</span>
}

export function Spinner({ size = 14 }: { size?: number }) {
  return (
    <svg className="m-tl-spin" width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden>
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" strokeDasharray="28" strokeDashoffset="7" strokeLinecap="round" />
    </svg>
  )
}

// ---- Tool icons (tool-icon.tsx) ----

/** The icon of each tool the rows know by name (tool-icon.tsx, tool-registry.ts); anything else takes a wrench. */
const TOOL_ICONS: Record<string, TimelineIcon> = {
  Bash: Terminal,
  Read: Eye,
  Edit: RowEdit,
  NotebookEdit: RowEdit,
  Write: RowEdit,
  Grep: RowSearch,
  Glob: RowSearch,
  WebFetch: RowWeb,
  WebSearch: RowWeb,
  TodoWrite: RowTodo,
  ToolSearch: Wrench,
  Mcp: Wrench,
  Skill: Sparkles,
  Task: RowSubagent,
  Agent: RowSubagent,
  ExitPlanMode: Sparkles,
  PlanWrite: Sparkles,
  KillShell: CircleX,
  cloning: GitBranch,
  Question: MessageQuestion,
  QuickAction: Wrench,
  Mousse: MousseToolIcon,
}

/** The icon for a tool's normalized name, or `Mousse` (`toolIconKey`) for Mousse's own tools. */
export function toolIconFor(name: string | undefined): TimelineIcon {
  return (name && TOOL_ICONS[name]) || Wrench
}

export type ToolIconState = 'running' | 'done' | 'failed'

/**
 * A row's icon in its state: running, it pulses gently in steps (opacity only); done, it is still and dimmed;
 * failed, it takes the danger colour, or only leans toward it when the agent got past the failure.
 */
export function ToolStateIcon({ state, recovered = false, children }: { state: ToolIconState; recovered?: boolean; children: ReactNode }) {
  return (
    <span className="m-tl-icon" data-state={state === 'failed' && recovered ? 'recovered' : state} aria-hidden>
      {children}
    </span>
  )
}

export function ToolIcon({ name, state, size = 18 }: { name: string | undefined; state: ToolIconState; size?: number }) {
  const Icon = toolIconFor(name)
  return (
    <ToolStateIcon state={state}>
      <Icon size={size} />
    </ToolStateIcon>
  )
}

/** Whether this call's failure was one the agent got past. */
function useRecovered(id: string): boolean {
  return useContext(RecoveredFailuresContext).has(id)
}

interface RowProps {
  icon?: ReactNode
  label: string
  detail?: string
  /** The detail is code (a command, a file name). */
  detailMono?: boolean
  /** The detail is the file an edit changed: a step brighter than the row (edit-tool.tsx). */
  detailFile?: boolean
  /** The label's tooltip: its whole text when the row may cut it (a thought's headline). */
  labelTitle?: string
  animating?: boolean
  /** A failed call: the icon turns red, and the label too unless the agent got past it (`recovered`). */
  failed?: boolean
  recovered?: boolean
  /** The icon draws its own state (the thinking brain); otherwise it pulses, dims or reddens with the row. */
  plainIcon?: boolean
  /** Whether a running row's label shimmers (true by default). */
  shimmer?: boolean
  /** Short status after the detail (a failure count, an exit code); never cut. */
  badge?: ReactNode
  /** Children make the row expandable. */
  children?: ReactNode
  defaultOpen?: boolean
  /** Controlled open state, with `onToggle`. */
  open?: boolean
  onToggle?: () => void
  testId?: string
}

/** The desktop's ToolRowBase: icon, label, muted detail, a badge and an optional chevron. */
export function ToolRow({
  icon,
  label,
  detail,
  detailMono = false,
  detailFile = false,
  labelTitle,
  animating = false,
  failed = false,
  recovered = false,
  plainIcon = false,
  shimmer = true,
  badge,
  children,
  defaultOpen = false,
  open: controlled,
  onToggle,
  testId,
}: RowProps) {
  const [ownOpen, setOwnOpen] = useState(defaultOpen)
  const open = controlled ?? ownOpen
  const expandable = !!children
  const Fold = useContext(BoxedRowsContext) ? Collapse : GlideFold
  const loud = failed && !animating && !recovered
  const quiet = failed && !animating && recovered
  const header = (
    <>
      {icon &&
        (plainIcon ? (
          <span className="m-tl-icon">{icon}</span>
        ) : (
          <ToolStateIcon state={failed && !animating ? 'failed' : animating ? 'running' : 'done'} recovered={recovered}>
            {icon}
          </ToolStateIcon>
        ))}
      <Shimmer active={animating && shimmer} words={label} className={`m-tl-row__label${detail ? '' : ' m-tl-row__label--alone'}${loud ? ' m-tl-row__label--error' : ''}`}>
        <span title={labelTitle}>{label}</span>
      </Shimmer>
      {detail && <span className={`m-tl-row__detail${detailMono ? ' m-tl-mono' : ''}${detailFile ? ' m-tl-row__file' : ''}`} title={detail}>{detail}</span>}
      {quiet && <span className="m-tl-failed-mark" aria-label="failed">×</span>}
      {badge && <span className="m-tl-row__badge">{badge}</span>}
      {/* tool-icon.css .an-row-chevron-box: the chevron in an 18px box right after the row's words. */}
      {expandable && (
        <span className="m-tl-row__chevron-box" aria-hidden>
          <ChevronRight size={13} className="m-tl-row__chevron" />
        </span>
      )}
    </>
  )
  return (
    <div className="m-tl-chrome m-tl-row" data-open={open || undefined} data-animating={animating || undefined} data-failed={loud || undefined} data-testid={testId}>
      {expandable ? (
        <button
          type="button"
          className="m-tl-row__header"
          aria-expanded={open}
          onClick={() => (onToggle ? onToggle() : setOwnOpen((value) => !value))}
        >
          {header}
        </button>
      ) : (
        <div className="m-tl-row__header">{header}</div>
      )}
      {expandable && <Fold open={open}><div className="m-tl-row__body">{children}</div></Fold>}
    </div>
  )
}

function CopyIconButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      className="m-tl-out__copy"
      aria-label={copied ? 'Copied' : label}
      onClick={() => {
        void copyText(text).then((ok) => {
          if (!ok) return
          setCopied(true)
          setTimeout(() => setCopied(false), 2000)
        })
      }}
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
    </button>
  )
}

// ---- Thinking ----

/**
 * A thought as one still row (thinking-tool.tsx): the brain, pulsing while the thought is written, and its headline
 * (`thoughtHeadline`), the line the live row and a group show too; its latest paragraph is the tooltip. It opens to
 * the whole thought in a box capped at 175px: one being written opens at its newest words and follows them unless the
 * reader scrolled up in it; a finished one opens at its start. In the live row's open steps a thought being written
 * shows open, so it can be read as it grows.
 */
export function ThinkingRow({ item, live }: { item: ChatItem; live: boolean }) {
  const running = item.status === 'streaming' && live
  const heading = thoughtHeadline(item.text, { live: running })
  const inLiveRun = useContext(LiveRunBodyContext)
  const [open, setOpen] = useState(() => inLiveRun && running)
  const boxRef = useRef<HTMLDivElement | null>(null)
  // The box as state too: a thought that starts empty has none until its first words, and the box follows its
  // content from then on.
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  const setBoxRef = useCallback((element: HTMLDivElement | null) => {
    boxRef.current = element
    setBox(element)
  }, [])
  const atEndRef = useRef(true)
  // Each time it opens while it is written, its box goes to its newest words and follows them again. A finished
  // thought opens at its start.
  const wasOpen = useRef(open)
  useLayoutEffect(() => {
    const box = boxRef.current
    if (open && !wasOpen.current && box) {
      if (running) {
        atEndRef.current = true
        box.scrollTop = box.scrollHeight
      } else box.scrollTop = 0
    }
    wasOpen.current = open
  }, [open, running])
  // While it is written, its box keeps its newest words in view, unless the reader scrolled up in it.
  useLayoutEffect(() => {
    const box = boxRef.current
    if (box && running && atEndRef.current) box.scrollTop = box.scrollHeight
  }, [running, item.text])
  // The Markdown may draw new words after the text changed (it parses off the main thread), so the box also follows
  // its content's size while the thought is written and open.
  useEffect(() => {
    const content = box?.firstElementChild
    if (!open || !running || !box || !content || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (atEndRef.current) box.scrollTop = box.scrollHeight
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [open, running, box])
  return (
    <ToolRow
      icon={<ThinkingIcon size={18} active={running} />}
      plainIcon
      label={heading || 'Thinking'}
      labelTitle={liveThoughtText(item.text) || undefined}
      animating={running}
      // The brain pulses; a shimmering label would paint every frame (thinking-tool.tsx). The live row's headline is
      // the line that shimmers.
      shimmer={false}
      testId="tool-thinking"
      open={open}
      onToggle={() => setOpen((value) => !value)}
    >
      {item.text.trim() ? (
        <div
          ref={setBoxRef}
          className="m-tl-thought"
          onScroll={(event) => {
            const box = event.currentTarget
            atEndRef.current = box.scrollHeight - box.scrollTop - box.clientHeight < 4
          }}
        >
          <Markdown text={item.text} streaming={running} />
        </div>
      ) : undefined}
    </ToolRow>
  )
}

// ---- Bash (bash-tool.tsx) ----

/**
 * A command as one quiet row: the terminal icon, "Ran" and the command in mono, cut by the row's width. It opens to
 * the full command, the folder it ran in, its output in mono and an exit line (red when not 0).
 */
function BashRow({ tool, state, recovered }: { tool: ChatToolCall; state: ToolState; recovered: boolean }) {
  const command = bashCommand(tool)
  const summary = commandLabel(command)
  const result = bashOutput(tool)
  const { text } = result
  const interrupted = state === 'interrupted'
  const failed = state === 'error' || (state === 'done' && !result.ok)
  const running = state === 'running'
  const [open, setOpen] = useState(false)
  const verb = running ? 'Running' : interrupted ? 'Interrupted' : failed ? 'Failed' : 'Ran'
  const exitFailed = result.exitCode !== undefined && result.exitCode !== 0
  // While the command runs its output follows the tail, unless the reader scrolled up.
  const outputRef = useRef<HTMLDivElement>(null)
  const followRef = useRef(true)
  useEffect(() => {
    const element = outputRef.current
    if (element && running && followRef.current) element.scrollTop = element.scrollHeight
  }, [text, running, open])
  const hasBody = !!(command || text || result.cwd || result.truncated || result.exitCode !== undefined)
  return (
    <ToolRow
      testId="tool-bash"
      icon={<Terminal size={18} />}
      label={summary ? verb : `${verb} command`}
      detail={summary || undefined}
      detailMono
      animating={running}
      failed={failed}
      recovered={recovered}
      badge={exitFailed && !open && !recovered ? <span className="m-tl-row__exit">exit {result.exitCode}</span> : undefined}
      open={open}
      onToggle={() => setOpen((value) => !value)}
    >
      {hasBody ? (
        <div className="m-tl-out m-tl-mono">
          {command && (
            <div className="m-tl-out__row">
              <div className="m-tl-out__cmd">
                <span className="m-tl-out__prompt">$ </span>
                {command}
              </div>
              <CopyIconButton text={command} label="Copy command" />
            </div>
          )}
          {result.cwd && <div className="m-tl-out__meta">in {result.cwd}</div>}
          {result.truncated && (
            <div className="m-tl-out__meta m-tl-out__note">
              Earlier output not shown{result.bytes !== undefined ? ` (${formatBytes(result.bytes)} total)` : ''}
            </div>
          )}
          {text && (
            <div className="m-tl-out__row">
              <div
                ref={outputRef}
                className="m-tl-out__text"
                onScroll={(event) => {
                  const box = event.currentTarget
                  followRef.current = box.scrollHeight - box.scrollTop - box.clientHeight <= 8
                }}
              >
                {bashOutputLines(text.length > 20_000 ? text.slice(-20_000) : text).map((line, index) => (
                  <span key={index} className={line.failed ? 'm-tl-out__fail' : undefined}>
                    {index > 0 ? '\n' : ''}
                    {line.text}
                  </span>
                ))}
              </div>
              {!running && <CopyIconButton text={text} label="Copy output" />}
            </div>
          )}
          {(result.exitCode !== undefined || result.durationMs !== undefined || interrupted) && (
            <div className="m-tl-out__exit">
              {result.exitCode !== undefined && <span className={exitFailed ? 'm-tl-out__fail' : undefined}>exit {result.exitCode}</span>}
              {result.durationMs !== undefined && <span>{formatCommandDuration(result.durationMs)}</span>}
              {interrupted && <span className="m-tl-out__sans">Interrupted</span>}
            </div>
          )}
        </div>
      ) : undefined}
    </ToolRow>
  )
}

// ---- Edit / Write ----

function DiffView({ lines, path }: { lines: DiffLine[]; path: string }) {
  const language = languageForPath(path)
  const shown = useMemo(() => hunks(lines).slice(0, 2000), [lines])
  return (
    <div className="m-tl-diff" role="table" aria-label={`Changes to ${baseName(path)}`}>
      {shown.map((line, index) =>
        line === null ? (
          <div key={index} className="m-tl-diff__gap">⋯</div>
        ) : (
          <div key={index} className={`m-tl-diff__line m-tl-diff__line--${line.type}`}>
            <span className="m-tl-diff__sign">{line.type === 'add' ? '+' : line.type === 'remove' ? '−' : ' '}</span>
            <DiffText text={line.text} language={language} />
          </div>
        ),
      )}
    </div>
  )
}

function DiffText({ text, language }: { text: string; language?: string }) {
  const html = useHighlight(text, language)
  return html !== undefined ? <span className="m-tl-diff__text hljs" dangerouslySetInnerHTML={{ __html: html || ' ' }} /> : <span className="m-tl-diff__text">{text || ' '}</span>
}

export function DiffStat({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="m-tl-stat">
      {added > 0 && <span className="m-tl-stat__add">+{added}</span>}
      {removed > 0 && <span className="m-tl-stat__del">-{removed}</span>}
    </span>
  )
}

/** "Edited relay.ts +3 -1" as one row with the pencil (or new-file) icon, opening to its diff (edit-tool.tsx). */
function EditRow({ tool, state, recovered }: { tool: ChatToolCall; state: ToolState; recovered: boolean }) {
  const path = filePathOf(tool.input)
  const file = path ? baseName(path) : ''
  const lines = useMemo(() => editDiff(tool), [tool])
  const stats = diffStats(lines)
  const writing = tool.name === 'Write'
  const running = state === 'running'
  const failed = state === 'error'
  // A change stopped part way says so, as the desktop's edit row does ("Edit interrupted:").
  const interrupted = state === 'interrupted'
  const verb = running
    ? (writing ? 'Creating' : 'Editing')
    : failed
      ? (writing ? 'Failed to create' : 'Failed to edit')
      : interrupted
        ? (writing ? 'Create interrupted:' : 'Edit interrupted:')
        : writing ? 'Created' : 'Edited'
  const Icon = RowEdit
  return (
    <ToolRow
      testId="tool-edit"
      icon={<Icon size={18} />}
      label={verb}
      detail={file || undefined}
      detailMono
      detailFile
      animating={running}
      failed={failed}
      recovered={recovered}
      badge={!running && (stats.added > 0 || stats.removed > 0) ? <DiffStat {...stats} /> : undefined}
    >
      {lines.length ? (
        <div className="m-tl-out m-tl-out--diff">
          {path && <div className="m-tl-diff__path" title={path}>{shortPath(displayPath(path), 48)}</div>}
          <DiffView lines={lines} path={path} />
        </div>
      ) : undefined}
    </ToolRow>
  )
}

// ---- Search ----

function SearchRow({ tool, state, recovered }: { tool: ChatToolCall; state: ToolState; recovered: boolean }) {
  const running = state === 'running'
  const failed = state === 'error'
  const { count, lines } = searchResults(tool)
  const { done, detail } = searchLabels(tool, count)
  const query = (typeof tool.input?.query === 'string' ? tool.input.query : typeof tool.input?.pattern === 'string' ? tool.input.pattern : '').trim()
  const Icon = toolIconFor(tool.name)
  const label = running ? 'Searching...' : state === 'interrupted' ? 'Search interrupted' : failed ? `Failed ${tool.name === 'WebSearch' ? 'web search' : tool.name}` : done
  return (
    <ToolRow
      testId="tool-search"
      icon={<Icon size={18} />}
      label={label}
      // A failed row names the tool in its label, so its detail is the query alone.
      detail={failed && query ? `“${query}”` : detail}
      animating={running}
      failed={failed}
      recovered={recovered}
    >
      {lines.length ? (
        <ul className="m-tl-out m-tl-results">
          {lines.slice(0, 200).map((line, index) => (
            <li key={index} className="m-tl-results__item">{displayPath(line)}</li>
          ))}
        </ul>
      ) : undefined}
    </ToolRow>
  )
}

// ---- Todos (todo-tool.tsx) ----

/** A to-do list call as one row (what changed and how far the list is), open by default to the list. */
function TodoRow({ tool, state, recovered }: { tool: ChatToolCall; state: ToolState; recovered: boolean }) {
  const todos = todosOf(tool)
  const running = state === 'running'
  const failed = state === 'error'
  const done = todos.filter((todo) => todo.status === 'completed').length
  const creating = todos.length > 0 && todos.every((todo) => todo.status === 'pending')
  const label = running
    ? creating || !todos.length ? 'Creating to-do list' : 'Updating to-dos'
    : failed
      ? 'Failed to update to-dos'
      : creating
        ? 'Created to-do list'
        : 'Updated to-dos'
  return (
    <ToolRow
      testId="tool-todo"
      icon={<RowTodo size={18} />}
      label={label}
      detail={todos.length ? `${done} of ${todos.length} done` : undefined}
      animating={running}
      failed={failed}
      recovered={recovered}
      defaultOpen
    >
      {todos.length ? (
        <ul className="m-tl-todos__list">
          {todos.map((todo, index) => (
            <li key={index} className={`m-tl-todo m-tl-todo--${todo.status}`}>
              <span className="m-tl-todo__mark" aria-label={todo.status.replace('_', ' ')}>
                {todo.status === 'completed' ? <Check size={11} /> : todo.status === 'in_progress' ? <ChevronRight size={11} /> : null}
              </span>
              <span className="m-tl-todo__text">{todo.content}</span>
            </li>
          ))}
        </ul>
      ) : undefined}
    </ToolRow>
  )
}

/** A result shown as a plain block like a command's output: no header bar, no border (global.css an-tool-quiet-output). */
function QuietOutput({ tool }: { tool: ChatToolCall }) {
  const result = outputText(tool.output)
  if (!result.text) return null
  return <pre className="m-tl-out m-tl-mono m-tl-out__text m-tl-out--plain">{result.text}</pre>
}

interface CardProps {
  header: ReactNode
  children?: ReactNode
  error?: boolean
  animating?: boolean
  defaultOpen?: boolean
  testId?: string
  awaiting?: boolean
}

/** A bordered card with a header that toggles its body, for calls that stand on their own (quick actions). */
function ToolCard({ header, children, error = false, animating = false, defaultOpen = false, testId, awaiting = false }: CardProps) {
  const [open, setOpen] = useState(defaultOpen)
  const expandable = !!children
  return (
    <div
      className={`m-tl-chrome m-tl-card${error ? ' m-tl-card--error' : ''}`}
      data-open={open || undefined}
      data-animating={animating || undefined}
      data-awaiting={awaiting || undefined}
      data-testid={testId}
    >
      {expandable ? (
        <button type="button" className="m-tl-card__header" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
          {header}
          <ChevronRight size={14} className="m-tl-row__chevron" />
        </button>
      ) : (
        <div className="m-tl-card__header">{header}</div>
      )}
      {expandable && <Collapse open={open}><div className="m-tl-card__body"><BoxedRowsContext.Provider value>{children}</BoxedRowsContext.Provider></div></Collapse>}
    </div>
  )
}

function StatusMark({ state }: { state: ToolState }) {
  if (state === 'running') return <Spinner />
  if (state === 'error' || state === 'interrupted') return <X size={14} className={`m-tl-mark m-tl-mark--${state === 'error' ? 'error' : 'muted'}`} />
  return <Check size={14} className="m-tl-mark m-tl-mark--ok" />
}

// ---- Subagents (SubagentCard.tsx) ----

/** The time now, each second while `active`; undefined while its computer is out of reach, so nothing counts up. */
export function useNow(active: boolean): number | undefined {
  const offline = useOfflineComputer() !== undefined
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active || offline) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active, offline])
  return offline ? undefined : now
}

const SUBAGENT_TONES: Record<SubagentState, string> = { starting: 'running', working: 'running', done: 'done', failed: 'failed', interrupted: 'failed', limited: 'limited' }
const SUBAGENT_LABELS: Record<SubagentState, string> = { starting: 'Starting', working: 'Working', done: 'Done', failed: 'Failed', interrupted: 'Interrupted', limited: 'Hit a usage limit' }

/**
 * The provider's icon in a round chip, with a status dot on its corner. A runtime's own subagent runs on its thread's
 * provider, so it shows that provider's logo (the generic mark until the thread's model is known).
 */
function SubagentAvatar({ state }: { state?: SubagentState }) {
  const providerId = useSubagentProviderId()
  return (
    <span className="m-tl-sub__avatar" aria-hidden>
      <ProviderIcon providerId={providerId} size={14} />
      {state && <span className="m-tl-sub__dot" data-tone={SUBAGENT_TONES[state]} />}
    </span>
  )
}

/**
 * A runtime's own subagent (Claude Code's Task / Agent) as one compact row: the provider's icon with a status dot,
 * its name and type, one line of plain text (its state worth reading, then its result) and how long it ran. It has
 * no thread of its own, so a tap opens in place the whole report, as Markdown, and the calls it made.
 */
function SubagentRow({ item, tool, live, nested }: { item: ChatItem; tool: ChatToolCall; live: boolean; nested: ChatItem[] }) {
  const [open, setOpen] = useState(false)
  const state = subagentState(item, live)
  const running = state === 'working' || state === 'starting'
  const now = useNow(running && item.createdAt > 0)
  const input = tool.input ?? {}
  const title = (typeof input.description === 'string' && input.description.trim()) || 'Subagent'
  const kind = typeof input.subagent_type === 'string' ? input.subagent_type : ''
  const report = subagentReport(tool)
  const plain = plainResultText(report)
  // The avatar's dot says the state (its name is read): the line shows only what the subagent wrote.
  const text = state === 'limited' ? 'Hit a usage limit' : plain
  const duration = running ? (now !== undefined && item.createdAt > 0 ? now - item.createdAt : undefined) : subagentDuration(tool)
  const expandable = nested.length > 0 || !!report
  return (
    <div className="m-tl-sub" data-testid="tool-task" data-state={state}>
      <button
        type="button"
        className="m-tl-sub__row"
        aria-expanded={expandable ? open : undefined}
        aria-label={`${title}, ${SUBAGENT_LABELS[state]}`}
        disabled={!expandable}
        onClick={() => setOpen((value) => !value)}
      >
        <SubagentAvatar state={state} />
        <span className="m-tl-sub__body">
          <span className="m-tl-sub__head">
            <span className="m-tl-sub__title">{title}</span>
            {kind && <span className="m-tl-sub__kind">{kind}</span>}
          </span>
          {text && (
            <span className="m-tl-sub__line">
              {text && <span className="m-tl-sub__result">{text}</span>}
            </span>
          )}
        </span>
        {duration !== undefined && <span className="m-tl-sub__elapsed">{formatElapsed(duration)}</span>}
        {expandable && <ChevronDown size={14} className={`m-tl-sub__chevron${open ? ' m-tl-sub__chevron--open' : ''}`} />}
      </button>
      {expandable && open && (
        <div className="m-tl-sub__calls">
          {report && (
            <div className="m-tl-sub__full" data-tone={state === 'failed' ? 'failed' : undefined}>
              <Markdown text={report} />
            </div>
          )}
          {nested.map((child) => (
            <ToolItem key={child.id} item={child} live={live} />
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * Consecutive subagents. Two or more fold into one group headed by their icons, how many there are, a coloured count
 * of what they are doing and how long they have run, open while any still works. A single one stands alone.
 */
export function SubagentGroup({ items, live, nested }: { items: ChatItem[]; live: boolean; nested: Map<string, ChatItem[]> }) {
  const shown = items.filter(subagentStarted)
  const states = shown.map((item) => subagentState(item, live))
  const running = states.some((state) => state === 'working' || state === 'starting')
  const now = useNow(running)
  const [chosen, setChosen] = useState<boolean | null>(null)
  const rows = shown.map((item) => <ToolItem key={item.id} item={item} live={live} nested={nested.get(item.id)} />)
  if (shown.length < 2) return <div className="m-tl-subs">{rows}</div>
  const open = chosen ?? running
  const parts = (['running', 'failed', 'limited', 'done'] as const)
    .map((tone) => {
      const count = states.filter((state) => SUBAGENT_TONES[state] === tone).length
      return count ? { tone, text: `${count} ${tone === 'running' ? (now !== undefined ? 'working' : count === 1 ? 'was working' : 'were working') : tone === 'limited' ? 'hit a usage limit' : tone}` } : undefined
    })
    .filter((part): part is { tone: 'running' | 'failed' | 'limited' | 'done'; text: string } => !!part)
  const starts = shown.map((item) => item.createdAt).filter((at) => at > 0)
  const elapsed = running && now !== undefined && starts.length ? formatElapsed(now - Math.min(...starts)) : undefined
  return (
    <div className="m-tl-subs m-tl-subs--group" role="group" aria-label={[`${shown.length} subagents`, ...parts.map((part) => part.text)].join(' · ')}>
      <button type="button" className="m-tl-sub__row" aria-expanded={open} onClick={() => setChosen(!open)}>
        <span className="m-tl-subs__stack" aria-hidden>
          {shown.slice(0, 3).map((item) => (
            <SubagentAvatar key={item.id} />
          ))}
          {shown.length > 3 && <span className="m-tl-subs__more">+{shown.length - 3}</span>}
        </span>
        <span className="m-tl-sub__body">
          <span className="m-tl-sub__title">{shown.length} subagents</span>
          <span className="m-tl-sub__line">
            {parts.map((part, index) => (
              <span key={part.tone}>
                {index > 0 && '\u00a0·\u00a0'}
                <span className="m-tl-sub__note" data-tone={part.tone}>{part.text}</span>
              </span>
            ))}
          </span>
        </span>
        {elapsed && <span className="m-tl-sub__elapsed">{elapsed}</span>}
        <ChevronDown size={14} className={`m-tl-sub__chevron${open ? ' m-tl-sub__chevron--open' : ''}`} />
      </button>
      {open && <div className="m-tl-subs__rows">{rows}</div>}
    </div>
  )
}

// ---- MCP ----

function McpRow({ tool, state, recovered }: { tool: ChatToolCall; state: ToolState; recovered: boolean }) {
  const mousse = mousseToolOf(tool)
  const labels = mousse ? mousseToolLabels(mousse, tool.input) : undefined
  // A web search lists the sites it found, not the text it returned.
  const sites = mousse === 'web_search' && state !== 'error' ? webSearchSites(tool.output) : []
  const result = outputText(tool.output)
  if (state === 'interrupted')
    return (
      <div className="m-tl-chrome m-tl-row__interrupted" data-testid="tool-mcp">
        {labels ? `Stopped ${labels.running.charAt(0).toLowerCase()}${labels.running.slice(1)}` : `${mcpDisplayName(tool)} interrupted`}
      </div>
    )
  const label = labels ? (state === 'running' ? labels.running : state === 'error' ? labels.failed : labels.done) : mcpTitle(tool, state)
  // A Mousse tool names what it works on (a query, a URL, a title), not its arguments' keys.
  const detail = (mousse ? mousseToolSubject(mousse, tool.input) : undefined) ?? [mousse ? '' : tool.server, mcpArgs(tool.input)].filter(Boolean).join('  ')
  return (
    <ToolRow
      testId="tool-mcp"
      icon={mousse ? <MousseToolIcon size={18} /> : <Wrench size={18} />}
      label={label}
      detail={detail || undefined}
      animating={state === 'running'}
      failed={state === 'error'}
      recovered={recovered}
    >
      {sites.length ? (
        <ul className="m-tl-out m-tl-results" aria-label="Sites">
          {sites.map((site) => (
            <li key={site.url} className="m-tl-results__item m-tl-site" title={site.url}>
              <span className="m-tl-site__title">{site.title}</span>
              <span className="m-tl-site__host">{site.host}</span>
            </li>
          ))}
        </ul>
      ) : result.text && state !== 'running' ? <QuietOutput tool={tool} /> : undefined}
    </ToolRow>
  )
}

// ---- Quick actions ----

function QuickActionCard({ tool, state }: { tool: ChatToolCall; state: ToolState }) {
  const input = tool.input ?? {}
  const name = typeof input.label === 'string' && input.label.trim() ? input.label.trim() : 'Quick action'
  const payload = typeof input.payload === 'string' ? input.payload.trim() : ''
  const kind = input.kind
  const effect = kind === 'bash' ? 'is run in a new terminal tab' : kind === 'send-new-chat' ? 'is sent in new chat' : 'is sent in active chat'
  // What pressing it will do, as the desktop's quick action card marks it (quick-action-tool.tsx actionMeta).
  const KindIcon = kind === 'bash' ? Terminal : kind === 'send-new-chat' ? MessageSquarePlus : Send
  const rejected = /reject/i.test(typeof tool.output === 'string' ? tool.output : '')
  return (
    <ToolCard
      testId="tool-quick-action"
      error={state === 'error'}
      animating={state === 'running'}
      header={
        <>
          <KindIcon size={16} className="m-tl-card__icon" />
          <Shimmer active={state === 'running'} words="New quick action" className="m-tl-card__label" />
          <span className="m-tl-card__detail">{name}</span>
          {state === 'done' && (rejected ? <X size={14} className="m-tl-mark m-tl-mark--warn" /> : <Check size={14} className="m-tl-mark m-tl-mark--ok" />)}
          {state === 'error' && <StatusMark state="error" />}
        </>
      }
    >
      <div className="m-tl-qa">
        <div className="m-tl-qa__field"><span>Name</span> {name}</div>
        {payload && (kind === 'bash' ? <CodeBlock code={payload.slice(0, 4000)} language="bash" /> : <div className="m-tl-qa__payload">{payload.slice(0, 4000)}</div>)}
        <div className="m-tl-qa__effect">This action {effect}.</div>
      </div>
    </ToolCard>
  )
}

// ---- Question (the agent asked; answers go through the pending questions panel) ----

function QuestionRow({ tool }: { tool: ChatToolCall }) {
  const questions = Array.isArray(tool.input?.questions) ? tool.input.questions : []
  const first = questions.find((question): question is Record<string, unknown> => typeof question === 'object' && question !== null)
  const prompt = typeof first?.question === 'string' ? first.question : typeof first?.prompt === 'string' ? first.prompt : tool.summary
  return <ToolRow testId="tool-question" icon={<MessageQuestion size={18} />} label="Question" detail={truncate(prompt, 80)} />
}

// ---- What the person answered (answered-questions-tool.tsx) ----

/** The answer on one line: the options chosen, then the text typed instead. */
function answerLine(question: AnsweredQuestion): string {
  return [...question.chosen, ...(question.reply ? [question.reply.replace(/\s+/g, ' ')] : [])].join(', ')
}

/**
 * The person's answers as one quiet step of the agent's turn. An approval says what was decided and about what
 * ("Allowed once" and the command); a question names itself and its answer; several say how many. It opens to all of it.
 */
function AnswersRow({ item, tool }: { item: ChatItem; tool: ChatToolCall }) {
  const questions = (Array.isArray(tool.input?.questions) ? tool.input.questions : []) as AnsweredQuestion[]
  const images = item.images ?? []
  const first = questions[0]
  if (!first) return null
  const approval = questions.length === 1 ? answeredApproval(first) : undefined
  const one = answerLine(first) || (images.length ? (images.length === 1 ? '1 image' : `${images.length} images`) : 'No answer')
  return (
    <ToolRow
      testId="tool-answers"
      icon={<MessageQuestion size={18} />}
      label={approval ? approval.decision : questions.length === 1 ? first.prompt.trim().split('\n')[0] : `Answered ${questions.length} questions`}
      detail={approval ? approval.subject : questions.length === 1 ? `· ${one}` : undefined}
      detailMono={approval?.code}
    >
      <div className="m-tl-answers">
        {approval ? (
          <>
            <p className="m-tl-answers__prompt">{approval.prompt.title}</p>
            <ApprovalDetail prompt={approval.prompt} />
          </>
        ) : (
          questions.map((question, index) => (
            <div key={index}>
              <p className="m-tl-answers__prompt">{question.prompt}</p>
              {question.chosen.length > 0 && <p className="m-tl-answers__answer">{question.chosen.join(', ')}</p>}
              {question.reply && <p className="m-tl-answers__answer">{question.reply}</p>}
              {!question.chosen.length && !question.reply && !images.length && <p className="m-tl-answers__prompt">No answer</p>}
            </div>
          ))
        )}
        <SentAttachments messageId={item.id} images={images} files={[]} />
      </div>
    </ToolRow>
  )
}

// ---- Generic ----

function GenericRow({ tool, state, recovered }: { tool: ChatToolCall; state: ToolState; recovered: boolean }) {
  const { title, subtitle } = genericTitle(tool, state)
  const Icon = toolIconFor(tool.name)
  const result = tool.name === 'Read' ? { text: '' } : outputText(tool.output)
  return (
    <ToolRow
      testId="tool-generic"
      icon={<Icon size={18} />}
      label={state === 'interrupted' ? `${title} interrupted` : title}
      detail={subtitle}
      animating={state === 'running'}
      failed={state === 'error'}
      recovered={recovered}
    >
      {result.text ? <QuietOutput tool={tool} /> : undefined}
    </ToolRow>
  )
}

export interface ToolItemProps {
  item: ChatItem
  /** Whether the turn is still running, which decides running versus interrupted. */
  live: boolean
  nested?: ChatItem[]
}

/** One tool call, picked by its normalized name like the desktop's tool-renderer.tsx. */
export const ToolItem = memo(function ToolItem({ item, live, nested = [] }: ToolItemProps) {
  const recovered = useRecovered(item.id)
  if (item.kind === 'thinking') return <ThinkingRow item={item} live={live} />
  const tool = item.tool
  if (!tool) return null
  const state = toolState(item, live)
  switch (tool.name) {
    case 'Bash':
      return <BashRow tool={tool} state={state} recovered={recovered} />
    case 'Edit':
    case 'Write':
      return <EditRow tool={tool} state={state} recovered={recovered} />
    case 'Grep':
    case 'Glob':
    case 'WebSearch':
      return <SearchRow tool={tool} state={state} recovered={recovered} />
    case 'TodoWrite':
      return <TodoRow tool={tool} state={state} recovered={recovered} />
    case 'Task':
    case 'Agent':
      // Still starting: the turn's live line says so until it has a name.
      return subagentStarted(item) ? <SubagentRow item={item} tool={tool} live={live} nested={nested} /> : null
    case 'Mcp':
      return <McpRow tool={tool} state={state} recovered={recovered} />
    case 'QuickAction':
      return <QuickActionCard tool={tool} state={state} />
    case 'Question':
      return <QuestionRow tool={tool} />
    case 'QuestionAnswers':
      return <AnswersRow item={item} tool={tool} />
    case 'PlanWrite': {
      const plan = tool.input?.plan
      const markdown =
        (typeof plan === 'object' && plan !== null && typeof (plan as { summary?: unknown }).summary === 'string' ? (plan as { summary: string }).summary : '') ||
        (typeof tool.output === 'string' ? tool.output : '')
      const title = typeof plan === 'object' && plan !== null && typeof (plan as { title?: unknown }).title === 'string' ? (plan as { title: string }).title : 'Plan'
      if (markdown.trim()) return <PlanCard id={item.id} title={title} markdown={markdown} running={state === 'running'} />
      return <ToolRow icon={<Sparkles size={18} />} label={state === 'running' ? 'Creating plan' : 'Created plan'} animating={state === 'running'} />
    }
    default:
      return <GenericRow tool={tool} state={state} recovered={recovered} />
  }
})

/**
 * One still line for consecutive calls, titled with what they did ("Read 3 files and ran 2 commands"), closed until
 * tapped (tool-calls-group.tsx). Open, the rows sit in a box capped at about 18rem that scrolls on its own, with soft
 * edges where more rows are; while the turn runs it keeps its newest row in view.
 */
export function ToolGroup({ title, summary, icon, count, failed = 0, live, initialOpen = false, onOpenChange, children }: {
  title: string
  /** What the calls did, after a thought title: a short dim tag that is never cut (workGroupHeading). */
  summary?: string
  icon: ReactNode
  count: number
  failed?: number
  live: boolean
  /** Opens as it mounts: the live row's steps were open when its run became this group. */
  initialOpen?: boolean
  /** Tells the turn when it opens or closes, so the live row its work may become opens the same way. */
  onOpenChange?: (open: boolean) => void
  children: ReactNode
}) {
  const [open, setOpen] = useState(initialOpen)
  const scrollRef = useRef<HTMLDivElement>(null)
  const atEndRef = useRef(true)
  useEffect(() => {
    const box = scrollRef.current
    if (box && live && atEndRef.current) box.scrollTop = box.scrollHeight
  }, [count, live, open])
  return (
    <ToolRow
      testId="tool-group"
      icon={icon}
      plainIcon
      label={title || 'Tool calls'}
      // A thought's headline may be cut: its whole text is the tooltip.
      labelTitle={summary ? title : undefined}
      // Only failures the agent did not get past are named on the group line.
      badge={
        summary || failed > 0 ? (
          <>
            {summary && <span className="m-tl-row__summary">· {summary}</span>}
            {failed > 0 && <span className="m-tl-row__failed">{summary ? ' ' : ''}· {failed} failed</span>}
          </>
        ) : undefined
      }
      open={open}
      onToggle={() => {
        setOpen(!open)
        onOpenChange?.(!open)
      }}
    >
      <div
        ref={scrollRef}
        className="m-tl-group-scroll"
        onScroll={(event) => {
          const box = event.currentTarget
          atEndRef.current = box.scrollHeight - box.scrollTop - box.clientHeight < 4
        }}
      >
        <div className="m-tl-group"><BoxedRowsContext.Provider value>{children}</BoxedRowsContext.Provider></div>
      </div>
    </ToolRow>
  )
}

// ---- Plans (tools/plan-tool.tsx) ----

export function PlanCard({ id, title, markdown, running = false }: { id: string; title: string; markdown: string; running?: boolean }) {
  const { approvePlan, busy, approvedPlans } = useTimelineActions()
  const [expanded, setExpanded] = useState(false)
  const [sending, setSending] = useState(false)
  const [approvedHere, setApprovedHere] = useState(false)
  const approved = approvedHere || approvedPlans.has(id)
  const awaiting = !approved && !running
  return (
    <div className="m-tl-plan" data-testid="plan-card" data-awaiting={awaiting || undefined}>
      <div className="m-tl-plan__header">
        {running ? <Spinner /> : <FileText size={16} className="m-tl-card__icon" />}
        <span className="m-tl-plan__title">{title}</span>
        <span className="m-tl-plan__file">plan.md</span>
        <span className={`m-tl-plan__status${approved ? ' m-tl-plan__status--approved' : ''}`}>
          {running ? 'Writing…' : approved ? 'Approved' : 'Awaiting approval'}
        </span>
      </div>
      <div className={`m-tl-plan__body${expanded ? ' m-tl-plan__body--open' : ''}`}>
        <Markdown text={markdown} />
      </div>
      <div className="m-tl-plan__actions">
        <button type="button" className="m-tl-plan__toggle" onClick={() => setExpanded((value) => !value)}>
          {expanded ? 'Hide detailed plan' : 'Read detailed plan'}
        </button>
        {awaiting && approvePlan && (
          <button
            type="button"
            className="m-tl-plan__approve"
            disabled={busy || sending}
            onClick={() => {
              setSending(true)
              void approvePlan(markdown)
                .then(() => setApprovedHere(true))
                .finally(() => setSending(false))
            }}
          >
            {sending ? <Spinner /> : null}
            Approve
          </button>
        )}
      </div>
    </div>
  )
}
