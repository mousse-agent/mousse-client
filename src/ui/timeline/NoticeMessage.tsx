// What Mousse told the agent (a subagent's result, a note, a wake-up, a monitor's report, a watched thread's end) and
// the messages other threads' agents wrote. Like the desktop (tools/SubagentNotice.tsx and agent-message-row.tsx):
// both are quiet rows, never a bubble of yours; each row says what it is by its icon,
// names who or what it is about, and opens in place on the quoted text, with the thread it is about one tap away.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ChatAgentOrigin } from '../../connection/mousseNotices'
import type { ChatItem } from '../../connection/types'
import { parseMousseLink, threadLink } from '../lib/mousseLinks'
import { MousseLinkChip } from '../links/MousseLinks'
import { Activity, Clock, MessagesSquare } from '../components/icons'
import { Bell, Bot, ChevronDown, Info, MessageSquare, Terminal } from './icons'
import { Markdown } from './Markdown'
import { foldRepeats, noticeRows, type NoticeIcon, type NoticePart, type NoticeRow } from './mousseContent'
import '../theme/notices.css'
import { GlideFold } from '../components/GlideFold'
import { ProviderIcon } from '../components/providerIcons'
import { useListedSubagentProviderId } from '../lib/subagentProvider'

/** Most rows a notice shows before "N more", as on the desktop. */
const NOTICE_ROWS = 5
/** A row's open body folds past this height. */
const BODY_FOLD = 320

const ICONS: Record<NoticeIcon, ReactNode> = {
  subagent: <Bot size={16} />,
  wake: <Bell size={16} />,
  note: <MessageSquare size={16} />,
  thread: <MessagesSquare size={16} />,
  monitor: <Activity size={16} />,
  command: <Terminal size={16} />,
  hold: <Clock size={16} />,
  task: <Terminal size={16} />,
  info: <Info size={16} />,
}

/** A thread a notice or an agent's message is about, as a chip that opens it (or says why it cannot). */
function ThreadChip({ threadId, computer, label }: { threadId: string; computer?: string; label?: string }) {
  const link = threadLink(threadId, computer)
  if (!link) return label ? <span>{label}</span> : null
  return <MousseLinkChip link={link} label={label} fallback={label ? <span>{label}</span> : null} />
}

/** Quoted text a notice carries: who it is from in small type, then the words, set apart by a rule. */
function Quoted({ part, caption }: { part: NoticePart; caption: boolean }) {
  if (part.type === 'text') return <div className="m-notice__words"><Markdown text={part.text} /></div>
  return (
    <figure className="m-notice__quote" data-relayed={part.type === 'relayed' || undefined}>
      {caption && <figcaption className="m-notice__from">{part.from}</figcaption>}
      <div className="m-notice__words"><Markdown text={part.text} /></div>
    </figure>
  )
}

/** A row's open body: its quoted text, folded when long, and the thread it is about. */
function NoticeBody({ row }: { row: NoticeRow }) {
  const ref = useRef<HTMLDivElement>(null)
  const [tall, setTall] = useState(false)
  const [all, setAll] = useState(false)
  useLayoutEffect(() => {
    const element = ref.current
    if (element) setTall(element.scrollHeight > BODY_FOLD + 48)
  }, [row])
  const quoted = row.body.filter((part) => part.type !== 'text').length
  const caption = quoted > 1 || row.body.some((part) => part.type === 'text')
  return (
    <div className="m-notice__body">
      {(row.body.length > 0 || row.output) && (
        <div ref={ref} className={`m-notice__content${tall && !all ? ' m-notice__content--folded' : ''}`}>
          {row.body.map((part, index) => <Quoted key={index} part={part} caption={caption} />)}
          {row.output && <pre className="m-notice__output">{row.output}</pre>}
        </div>
      )}
      {tall && (
        <button type="button" className="m-notice__more" aria-expanded={all} onClick={() => setAll((open) => !open)}>
          {all ? 'Show less' : 'Show all'}
        </button>
      )}
      {row.threadId && (
        <div className="m-notice__open">
          <ThreadChip threadId={row.threadId} label={row.name.replace(/^[^“]*“|”$/g, '')} />
        </div>
      )}
    </div>
  )
}

/**
 * A row's icon: a subagent's provider logo where the thread's list of subagents names it, with a dot for a failure or a
 * question (the colour the robot took), else the icon of the row's kind.
 */
function NoticeMark({ row }: { row: NoticeRow }) {
  const logo = useListedSubagentProviderId(row.icon === 'subagent' ? row.threadId : undefined)
  return (
    <span className="m-notice__icon" data-tone={row.tone} data-logo={logo ? '' : undefined} aria-hidden>
      {logo ? <ProviderIcon providerId={logo} size={16} /> : ICONS[row.icon]}
      {logo && (row.tone === 'failed' || row.tone === 'asking') && <span className="m-notice__dot" data-tone={row.tone} />}
    </span>
  )
}

/** The quiet row that opens in place on what it stands for (`children`): a notice, an agent's message, several of them. */
function OpenableRow({ mark, text, label, open, onToggle, children }: { mark: ReactNode; text: ReactNode; label?: string; open: boolean; onToggle?: () => void; children: ReactNode }) {
  return (
    <div className="m-notice__item" data-open={open || undefined}>
      <button type="button" className="m-notice__row" aria-expanded={onToggle ? open : undefined} aria-label={label} disabled={!onToggle} onClick={onToggle}>
        {mark}
        <span className="m-notice__text">{text}</span>
        {onToggle && <ChevronDown size={14} className="m-notice__chevron" aria-hidden />}
      </button>
      <GlideFold open={open}>{children}</GlideFold>
    </div>
  )
}

function NoticeRowView({ row }: { row: NoticeRow }) {
  const [open, setOpen] = useState(false)
  const opens = row.body.length > 0 || !!row.output || !!row.threadId
  const label = [row.kindLabel, row.name, row.detail, row.partial ? 'partial' : '', row.repeats ? `${row.repeats} times` : ''].filter(Boolean).join(', ')
  return (
    <OpenableRow
      mark={<NoticeMark row={row} />}
      text={(
        <>
          <span className="m-notice__name">{row.name}</span>
          {row.detail && <span className="m-notice__detail"> {row.detail}</span>}
          {row.partial && <span className="m-notice__detail"> · partial</span>}
          {row.repeats && row.repeats > 1 && <span className="m-notice__detail"> ×{row.repeats}</span>}
        </>
      )}
      label={label}
      open={open}
      onToggle={opens ? () => setOpen((value) => !value) : undefined}
    >
      <NoticeBody row={row} />
    </OpenableRow>
  )
}

/** A notice message: one quiet row per thing it reports. */
export const NoticeMessage = memo(function NoticeMessage({ item }: { item: ChatItem }) {
  const rows = useMemo(() => foldRepeats(noticeRows(item.notice, item.text)), [item.notice, item.text])
  const [all, setAll] = useState(false)
  if (!rows.length) return null
  const shown = all ? rows : rows.slice(0, NOTICE_ROWS)
  // A notice of subagent results only (each row a subagent's outcome): results that follow one another read as one list.
  const results = rows.every((row) => row.icon === 'subagent')
  return (
    <div className="m-tl-notice" role="note" aria-label="Notice from Mousse" data-testid="chat-item" data-role="notice" data-results={results || undefined} data-item-id={item.id}>
      {shown.map((entry) => <NoticeRowView key={entry.key} row={entry} />)}
      {rows.length > shown.length && (
        <button type="button" className="m-notice__more" onClick={() => setAll(true)}>
          {rows.length - shown.length} more
        </button>
      )}
    </div>
  )
})

/** Whether a user-role item is a notice from Mousse rather than a message. */
export function isNoticeItem(item: ChatItem): boolean {
  return !!item.notice || /^\s*<mousse_notice(?![\w-])/i.test(item.text)
}

/** Who sent an agent's message: the bot, or `Agent “<its thread>”`, as on the desktop. */
function senderName(agent: ChatAgentOrigin): string {
  return agent.bot ?? (agent.title ? `Agent “${agent.title}”` : 'Agent')
}

const AGENT_MARK = <span className="m-notice__icon" aria-hidden><MessageSquare size={16} /></span>

/**
 * A message another thread's agent or a bot sent into this one (the desktop's agent-message-row.tsx): one line, who sent
 * it and the start of its words, that opens in place on the whole message (`children`) and its thread. `reveal` opens it
 * too: the view was sent to it, or its words are being picked. `after`: what stands at the line's end.
 */
export function AgentMessageRow({ agent, preview, reveal, after, children }: { agent: ChatAgentOrigin; preview: string; reveal?: unknown; after?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  useEffect(() => { if (reveal) setOpen(true) }, [reveal])
  return (
    <div className="m-tl-notice m-agent-message" role="note" aria-label="Message from an agent">
      <OpenableRow
        mark={AGENT_MARK}
        text={<><span className="m-notice__name">{senderName(agent)}</span> <span className="m-notice__detail">{preview}</span></>}
        open={open}
        onToggle={() => setOpen((value) => !value)}
      >
        <div className="m-notice__body">
          {children}
          {agent.threadId && <div className="m-notice__open"><ThreadChip threadId={agent.threadId} computer={agent.computer} label={agent.title ?? agent.bot} /></div>}
        </div>
      </OpenableRow>
      {after}
    </div>
  )
}

/** Several agents' messages in a row, behind one line that says how many and from whom; it opens on each one's own line. */
export function AgentMessageGroup({ agents, reveal, children }: { agents: readonly ChatAgentOrigin[]; reveal?: unknown; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  useEffect(() => { if (reveal) setOpen(true) }, [reveal])
  const senders = new Set(agents.map((agent) => agent.threadId ?? senderName(agent))).size
  return (
    <div className="m-tl-notice m-agent-message">
      <OpenableRow
        mark={AGENT_MARK}
        text={<span className="m-notice__name">{agents.length} messages from {senders === 1 ? senderName(agents[0]!) : `${senders} senders`}</span>}
        open={open}
        onToggle={() => setOpen((value) => !value)}
      >
        <div className="m-agent-message__items">{children}</div>
      </OpenableRow>
    </div>
  )
}

const THREAD_LINK = /mousse:\/\/thread\/[\w-]+(?::[\w-]+)?\/?/gi

/** Plain message text with each `mousse://thread/…` link as a chip that opens that thread in the app. */
export function ThreadLinkText({ text }: { text: string }) {
  if (!/mousse:\/\/thread\//i.test(text)) return <>{text}</>
  const out: ReactNode[] = []
  let at = 0
  for (const match of text.matchAll(THREAD_LINK)) {
    const link = parseMousseLink(match[0])
    if (!link) continue
    out.push(text.slice(at, match.index))
    out.push(<MousseLinkChip key={match.index} link={link} fallback={match[0]} />)
    at = match.index! + match[0].length
  }
  out.push(text.slice(at))
  return <>{out}</>
}

const NAMED_THREAD = /«([^»\n]{1,200})» \(((?:nod_[0-9a-z]{26}:)?[\w-]{8,200})\)/g

/**
 * One of Mousse's own lines in the thread ("Changed by an agent in thread «Reply images» (ecc23b99-…): sent a note"):
 * the thread it names, title and id, becomes a chip that opens it; links in it too.
 */
export function SystemLineText({ text }: { text: string }) {
  if (!text.includes('«') && !/mousse:\/\/thread\//i.test(text)) return <>{text}</>
  const out: ReactNode[] = []
  let at = 0
  for (const match of text.matchAll(NAMED_THREAD)) {
    out.push(<ThreadLinkText key={`t${at}`} text={text.slice(at, match.index)} />)
    out.push(<ThreadChip key={match.index} threadId={match[2]!} label={match[1]} />)
    at = match.index! + match[0].length
  }
  out.push(<ThreadLinkText key={`t${at}`} text={text.slice(at)} />)
  return <>{out}</>
}
