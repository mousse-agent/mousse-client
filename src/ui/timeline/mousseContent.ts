// Mousse's own blocks in a message's text, and how the transcript names what a notice reports. The block format is the
// desktop's (mousse/src/shared/mousseContext.ts): `<mousse_notice kind="…" ref="…">` with Mousse's words, outside text
// nested as `<quoted from="…">` and a person's words as `<mousse_message from="…">`. Quoted text inside has this
// family's own tags broken (`<` became `‹`), so a block cannot end early. The row names follow
// mousse/src/renderer/chat/adapters/subagentNotice.ts and settleNotice.ts.
import type { BackgroundNoticeItem, ChatNotice, MonitorEnd, SettleNoticeItem, SubagentNoticeItem } from '../../connection/mousseNotices'

/** One part of a notice: Mousse's words, outside text it quotes, or a person's words it relays. */
export type NoticePart = { type: 'text'; text: string } | { type: 'quoted'; from: string; text: string } | { type: 'relayed'; from: string; text: string }

/** A `<mousse_notice>` block read from text. */
export interface ParsedNotice {
  kind: string
  ref?: string
  parts: NoticePart[]
}

const NOTICE_OPEN = /<mousse_notice(\s[^>]*)?>/gi
const NOTICE_CLOSE = '</mousse_notice>'
const INNER = /<(quoted|mousse_message)(\s[^>]*)?>\n?([\s\S]*?)\n?<\/\1>/gi

function attribute(attrs: string | undefined, name: string): string | undefined {
  const match = attrs?.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`, 'i'))
  return match?.[1]?.trim() || undefined
}

/** Mousse's words, quoted text and relayed words of one block's body, in order. */
export function noticeParts(body: string): NoticePart[] {
  const parts: NoticePart[] = []
  const pushText = (value: string) => {
    const text = value.replace(/\n{3,}/g, '\n\n').trim()
    if (text) parts.push({ type: 'text', text })
  }
  let at = 0
  for (const match of body.matchAll(INNER)) {
    pushText(body.slice(at, match.index))
    const from = attribute(match[2], 'from') ?? (match[1]!.toLowerCase() === 'quoted' ? 'outside' : 'someone')
    const text = match[3]!.replace(/^\n+|\s+$/g, '')
    if (text) parts.push({ type: match[1]!.toLowerCase() === 'quoted' ? 'quoted' : 'relayed', from, text })
    at = match.index! + match[0].length
  }
  pushText(body.slice(at))
  return parts
}

/** Whether a message's text is one or more notices Mousse wrote, rather than a person's words. */
export function isNoticeText(text: string): boolean {
  return /^<mousse_notice(?![\w-])/i.test(text.trimStart())
}

/**
 * The notices in a message's text, and whatever text stands outside them. A block that is never closed runs to the
 * end of the text (a reply cut while it streamed).
 */
export function parseNotices(text: string): { notices: ParsedNotice[]; rest: string } {
  const notices: ParsedNotice[] = []
  let rest = ''
  let at = 0
  NOTICE_OPEN.lastIndex = 0
  for (let match = NOTICE_OPEN.exec(text); match; match = NOTICE_OPEN.exec(text)) {
    rest += text.slice(at, match.index)
    const start = match.index + match[0].length
    const close = text.indexOf(NOTICE_CLOSE, start)
    const end = close < 0 ? text.length : close
    const kind = attribute(match[1], 'kind') ?? 'notice'
    const ref = attribute(match[1], 'ref')
    notices.push({ kind, ...(ref ? { ref } : {}), parts: noticeParts(text.slice(start, end)) })
    at = close < 0 ? text.length : close + NOTICE_CLOSE.length
    NOTICE_OPEN.lastIndex = at
  }
  rest += text.slice(at)
  return { notices, rest: rest.trim() }
}

// ---- How the rows read ----

export type NoticeTone = 'done' | 'failed' | 'stopped' | 'asking'
export type NoticeIcon = 'subagent' | 'wake' | 'note' | 'thread' | 'monitor' | 'command' | 'hold' | 'task' | 'info'

/** One quiet row of a notice, and what it opens on. */
export interface NoticeRow {
  key: string
  icon: NoticeIcon
  /** What the icon says, for screen readers: the row's kind is never a visible word. */
  kindLabel: string
  tone: NoticeTone
  name: string
  detail: string
  /** "· partial": the whole result is not in the notice. */
  partial?: boolean
  /** ×N: identical rows it stands for. */
  repeats?: number
  /** A thread the row is about, which its open body offers to open. */
  threadId?: string
  /** What the row opens on. */
  body: NoticePart[]
  /** Command output: shown as preformatted lines. */
  output?: string
}

const clean = (value: string | null | undefined): string => value?.replace(/\s+/g, ' ').trim() ?? ''

/** How a subagent's notice reads: "finished", "failed", "asked a question". */
export function noticeOutcome(item: Pick<SubagentNoticeItem, 'runStatus' | 'event'>): { verb: string; tone: NoticeTone } {
  if (item.event === 'question') return { verb: 'asked a question', tone: 'asking' }
  if (item.event === 'stopped') return { verb: 'was stopped', tone: 'stopped' }
  switch (item.runStatus) {
    case 'completed':
      return { verb: 'finished', tone: 'done' }
    case 'failed':
    case 'uncertain':
      return { verb: 'failed', tone: 'failed' }
    case 'cancelled':
      return { verb: 'was stopped', tone: 'stopped' }
    case 'interrupted':
      return { verb: 'was interrupted', tone: 'stopped' }
    default:
      return { verb: `ended (${item.runStatus})`, tone: 'stopped' }
  }
}

/** How a monitor's end reads: "finished", "exited with code 3", "timed out after 10 min". */
export function monitorEndWords(end: MonitorEnd): { words: string; tone: NoticeTone } {
  switch (end.reason) {
    case 'exit':
      if (end.signal) return { words: `ended by ${end.signal}`, tone: 'stopped' }
      return end.code === 0 ? { words: 'finished', tone: 'done' } : { words: `exited with code ${end.code ?? 'unknown'}`, tone: 'failed' }
    case 'closed':
      return { words: `connection closed (${end.code}${end.detail ? `, ${end.detail}` : ''})`, tone: end.code === 1000 ? 'done' : 'stopped' }
    case 'failed':
      return { words: 'could not run', tone: 'failed' }
    case 'timeout':
      return { words: `timed out after ${end.minutes} min`, tone: 'stopped' }
    case 'chatty':
      return { words: 'stopped: too much output', tone: 'failed' }
    case 'stopped':
      return { words: 'stopped by you', tone: 'stopped' }
    case 'thread_stopped':
      return { words: 'stopped with the thread', tone: 'stopped' }
    case 'restart':
      return { words: 'ended when Mousse restarted', tone: 'stopped' }
  }
}

const MONITOR_WORDS = { command: 'Monitor', url: 'Monitor', background: 'Command', keep_working: 'Waiting' } as const
const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`

/**
 * A monitor's row: its description ("Build") and "3 new lines · finished". Its icon says whether it is a monitor, a
 * command or a hold, so the name says that only when there is no description.
 */
export function monitorLine(item: Pick<SubagentNoticeItem, 'title' | 'monitor'>): { name: string; detail: string; tone: NoticeTone } {
  const monitor = item.monitor
  const name = clean(item.title) || (monitor ? MONITOR_WORDS[monitor.kind] : 'Monitor')
  const count = (monitor?.lines.length ?? 0) + (monitor?.dropped ?? 0)
  const lines = count ? plural(count, 'new line', 'new lines') : ''
  if (!monitor?.end) return { name, detail: lines || 'reported', tone: 'done' }
  const { words, tone } = monitorEndWords(monitor.end)
  return { name, detail: lines ? `${lines} · ${words}` : words, tone }
}

const NOTE_FROM = { parent: 'Parent', ancestor: 'Agent above', subagent: 'Subagent', sibling: 'Sibling subagent', bot: 'Bot', relay: 'Mousse' } as Record<string, string>

/** A note's sender: "Parent “Port the app”". */
export function noteName(item: Pick<SubagentNoticeItem, 'title' | 'note'>): string {
  const who = (item.note && NOTE_FROM[item.note.from]) || 'Agent'
  const title = clean(item.title)
  return title ? `${who} “${title}”` : who
}

/** How a settle notice reads: what happened in the thread the agent's message went to. */
export function settleOutcome(item: Pick<SettleNoticeItem, 'event' | 'status'>): { verb: string; tone: NoticeTone } {
  if (item.event === 'needs_input') return { verb: 'is waiting for a person', tone: 'asking' }
  if (item.event === 'expired') return { verb: 'is still working; no longer watched', tone: 'asking' }
  switch (item.status) {
    case 'completed':
      return { verb: 'finished', tone: 'done' }
    case 'failed':
    case 'uncertain':
      return { verb: 'failed', tone: 'failed' }
    case 'interrupted':
      return { verb: 'was stopped', tone: 'stopped' }
    case 'cancelled':
      return { verb: 'was cancelled', tone: 'stopped' }
    case 'removed':
      return { verb: 'never ran your message', tone: 'stopped' }
    case 'deleted':
      return { verb: 'was deleted', tone: 'stopped' }
    case 'unreachable':
      return { verb: 'can no longer be followed from here', tone: 'stopped' }
    default:
      return { verb: `ended (${item.status ?? 'unknown'})`, tone: 'stopped' }
  }
}

const quotedOnly = (notice: ParsedNotice | undefined): NoticePart[] => notice?.parts.filter((part) => part.type !== 'text') ?? []

/** The block kinds each structured item is written as. */
const ITEM_KINDS = {
  result: /^(?:subagent_|bot_subagent)/,
  note: /^(?:agent_note|thread_message|bot_message|owner_bot_message|bot_news)$/,
  wake: /^(?:thread_wake|bot_wake)$/,
  monitor: /^(?:monitor_event|work_wait)$/,
  settle: /^thread_watch$/,
}

/** Takes the parsed block a structured item is about: of its kind, by its ref, else the next one of its kind not taken. */
function taker(notices: ParsedNotice[]) {
  const taken = new Set<number>()
  return (kind: keyof typeof ITEM_KINDS, refs: (string | undefined)[]): ParsedNotice | undefined => {
    const free = (notice: ParsedNotice, at: number) => !taken.has(at) && ITEM_KINDS[kind].test(notice.kind)
    let index = notices.findIndex((notice, at) => free(notice, at) && notice.ref !== undefined && refs.includes(notice.ref))
    if (index < 0) index = notices.findIndex(free)
    if (index < 0) return undefined
    taken.add(index)
    return notices[index]
  }
}

const KIND_LABEL: Record<NoticeIcon, string> = {
  subagent: 'Subagent',
  wake: 'Wake-up',
  note: 'Note',
  thread: 'Thread',
  monitor: 'Monitor',
  command: 'Background command',
  hold: 'Waiting',
  task: 'Background task',
  info: 'Notice from Mousse',
}

const row = (fields: Omit<NoticeRow, 'kindLabel'>): NoticeRow => ({ ...fields, kindLabel: KIND_LABEL[fields.icon] })

function subagentRow(item: SubagentNoticeItem, notice: ParsedNotice | undefined, index: number): NoticeRow {
  const key = `${item.event ?? 'result'}:${item.delegationId || item.childThreadId}:${index}`
  if (item.event === 'note') {
    const text = item.note?.text.trim()
    return row({ key, icon: 'note', tone: 'done', name: noteName(item), detail: 'sent a note', threadId: item.childThreadId || undefined, body: text ? [{ type: 'quoted', from: 'note', text }] : quotedOnly(notice) })
  }
  if (item.event === 'wake') {
    const what = clean(item.title).replace(/^Following up(?: · )?/, '')
    const brief = item.wake?.brief.trim()
    // The bell says it is a wake-up; the row names what happened.
    return row({ key, icon: 'wake', tone: 'done', name: what || 'Wake-up', detail: what ? '' : 'due', body: [...(brief ? [{ type: 'text' as const, text: brief }] : []), ...quotedOnly(notice)] })
  }
  if (item.event === 'monitor') {
    const line = monitorLine(item)
    const monitor = item.monitor
    const output = [...(monitor?.lines ?? []), ...(monitor?.dropped ? [`… ${monitor.dropped} more not shown`] : []), ...(monitor?.tail ? [monitor.tail.replace(/\s+$/, '')] : [])].join('\n')
    const icon: NoticeIcon = monitor?.kind === 'background' ? 'command' : monitor?.kind === 'keep_working' ? 'hold' : 'monitor'
    return row({ key, icon, tone: line.tone, name: line.name, detail: line.detail, body: [], ...(output ? { output } : {}) })
  }
  const { verb, tone } = noticeOutcome(item)
  return row({
    key,
    icon: 'subagent',
    tone,
    name: clean(item.title) || 'Subagent',
    detail: verb,
    ...(item.fullyShown ? {} : { partial: true }),
    threadId: item.childThreadId,
    body: quotedOnly(notice),
  })
}

function settleRow(item: SettleNoticeItem, notice: ParsedNotice | undefined): NoticeRow {
  const { verb, tone } = settleOutcome(item)
  return row({ key: `${item.watchId}:${item.event}`, icon: 'thread', tone, name: clean(item.title) || 'Untitled thread', detail: verb, ...(item.cut ? { partial: true } : {}), threadId: item.threadId, body: quotedOnly(notice) })
}

function backgroundRow(item: BackgroundNoticeItem, text: string, only: boolean): NoticeRow {
  return row({ key: item.taskId, icon: 'task', tone: 'done', name: clean(item.description) || 'Background task', detail: 'finished', body: only && text.trim() ? [{ type: 'text', text: text.trim() }] : [] })
}

const KIND_ICONS: Record<string, NoticeIcon> = {
  subagent_result: 'subagent',
  subagent_question: 'subagent',
  subagent_stopped: 'subagent',
  subagent_lacks: 'subagent',
  bot_subagent: 'subagent',
  thread_wake: 'wake',
  bot_wake: 'wake',
  agent_note: 'note',
  thread_message: 'note',
  bot_message: 'note',
  owner_bot_message: 'note',
  thread_watch: 'thread',
  monitor_event: 'monitor',
  work_wait: 'hold',
}

const THREAD_ID = /\b(?:nod_[0-9a-z]{26}:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/

/** A notice read from its text alone (an older computer, or a kind with no structured form): its first line names it. */
function textRow(notice: ParsedNotice, index: number): NoticeRow {
  const icon = KIND_ICONS[notice.kind] ?? 'info'
  const leadAt = notice.parts.findIndex((part) => part.type === 'text')
  const lead = leadAt < 0 ? '' : notice.parts[leadAt]!.text
  const first = lead.split('\n')[0]!
  const threadId = first.match(THREAD_ID)?.[0]
  // "(thread 1234…)" and "(mousse://thread/…)" say which thread: the open body offers it instead.
  const name = first.replace(/\s*\((?:thread |mousse:\/\/thread\/)[^)]*\)/g, '').replace(/[.:]\s*$/, '').trim()
  const tone: NoticeTone = /\bfailed\b/i.test(first) ? 'failed' : /\b(?:stopped|interrupted|cancelled)\b/i.test(first) ? 'stopped' : /\b(?:question|waiting|waits)\b/i.test(first) ? 'asking' : 'done'
  const body = notice.parts.filter((_, at) => at !== leadAt)
  if (leadAt >= 0 && lead.includes('\n')) body.splice(leadAt, 0, { type: 'text', text: lead.slice(first.length).trim() })
  return row({ key: `${notice.kind}:${notice.ref ?? ''}:${index}`, icon, tone, name: clean(name) || 'Notice from Mousse', detail: '', ...(threadId ? { threadId } : {}), body: body.filter((part) => part.text.trim()) })
}

/**
 * The rows a notice message shows: from the structured items the computer carried with it when there are any (each
 * opening on the quoted text of its block), else from the blocks in its text.
 */
export function noticeRows(notice: ChatNotice | undefined, text: string): NoticeRow[] {
  const { notices, rest } = parseNotices(text)
  if (!notice) return notices.map(textRow)
  const take = taker(notices)
  const rows: NoticeRow[] = []
  notice.subagent?.forEach((item, index) => {
    const kind = item.event === 'note' || item.event === 'wake' || item.event === 'monitor' ? item.event : 'result'
    rows.push(subagentRow(item, take(kind, [item.delegationId, item.childThreadId, item.requestId]), index))
  })
  notice.settle?.forEach((item) => rows.push(settleRow(item, take('settle', [item.runId, item.threadId, item.watchId]))))
  const background = notice.background ?? []
  background.forEach((item) => rows.push(backgroundRow(item, notices.length ? rest : text, background.length === 1 && !rows.length)))
  return rows
}

/**
 * Folds rows that say the same thing ("Command “Watch” finished" ten times) into the last of them, counting them,
 * as the desktop does for monitor reports.
 */
export function foldRepeats(rows: NoticeRow[]): NoticeRow[] {
  const out: NoticeRow[] = []
  for (const next of rows) {
    const same = out.findIndex((kept) => (kept.icon === 'monitor' || kept.icon === 'command' || kept.icon === 'hold') && kept.icon === next.icon && kept.name === next.name && kept.detail === next.detail && kept.tone === next.tone)
    if (same < 0) out.push(next)
    else out[same] = { ...next, repeats: (out[same]!.repeats ?? 1) + 1 }
  }
  return out
}
