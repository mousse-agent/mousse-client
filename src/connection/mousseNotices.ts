// What Mousse wrote into a thread that no person typed, as the computer carries it structured on the message
// (mousse/src/shared/types.ts ChatMessage: `subagentNotice`, `settleNotice`, `backgroundNotice`, `origin`). The
// message text is what the model reads; the transcript draws these instead (src/ui/timeline/NoticeMessage.tsx).

/** How a monitor, a background command or a hold ended (mousse/src/shared/backgroundWork.ts MonitorEnd). */
export type MonitorEnd =
  | { reason: 'exit'; code: number | null; signal?: string }
  | { reason: 'closed'; code: number; detail?: string }
  | { reason: 'failed'; message?: string }
  | { reason: 'timeout'; minutes: number }
  | { reason: 'chatty'; limit?: string }
  | { reason: 'stopped' }
  | { reason: 'thread_stopped' }
  | { reason: 'restart' }

export type MonitorKind = 'command' | 'url' | 'background' | 'keep_working'

/** One thing a notice reports about a subagent, a note, a monitor or a wake-up (mousse/src/shared/subagents.ts). */
export interface SubagentNoticeItem {
  delegationId: string
  childThreadId: string
  title: string | null
  runStatus: string
  fullyShown: boolean
  event?: 'question' | 'stopped' | 'note' | 'monitor' | 'wake'
  requestId?: string
  note?: { from: string; text: string }
  monitor?: { kind: MonitorKind; lines: string[]; dropped?: number; end?: MonitorEnd; tail?: string }
  wake?: { brief: string }
}

/** What happened to work this thread's agent asked to hear about (mousse/src/shared/settleNotice.ts). */
export interface SettleNoticeItem {
  watchId: string
  threadId: string
  title: string | null
  event: 'needs_input' | 'ended' | 'expired'
  status?: string
  runId?: string
  cut?: boolean
}

/** A provider's background task that finished (mousse/src/shared/subagents.ts BackgroundTaskNoticeItem). */
export interface BackgroundNoticeItem {
  taskId: string
  description?: string
}

/** A notice message: Mousse wrote it for the agent; the transcript shows quiet rows instead of a bubble. */
export interface ChatNotice {
  subagent?: SubagentNoticeItem[]
  settle?: SettleNoticeItem[]
  background?: BackgroundNoticeItem[]
}

/** The agent or bot that sent a message into this thread (mousse/src/shared/types.ts AgentOrigin). */
export interface ChatAgentOrigin {
  /** Its thread: `<id>` on this computer, or `<node>:<id>` on another of the person's computers. */
  threadId?: string
  /** That other computer's id, the same on every device: `<node>` is only what the computer of this thread calls it. */
  computer?: string
  /** Its thread's title when it sent. */
  title?: string
  /** A personal bot's name, when a bot sent it. */
  bot?: string
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown, max = 4096): string | undefined => (typeof value === 'string' && value.length <= max ? value : undefined)
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string').slice(0, 200) : [])

const EVENTS = new Set(['question', 'stopped', 'note', 'monitor', 'wake'])
const MONITOR_KINDS = new Set(['command', 'url', 'background', 'keep_working'])
const END_REASONS = new Set(['exit', 'closed', 'failed', 'timeout', 'chatty', 'stopped', 'thread_stopped', 'restart'])

function monitorOf(value: unknown): SubagentNoticeItem['monitor'] {
  if (!isObject(value)) return undefined
  const kind = MONITOR_KINDS.has(value.kind as string) ? (value.kind as MonitorKind) : 'command'
  const end = isObject(value.end) && END_REASONS.has(value.end.reason as string) ? (value.end as MonitorEnd) : undefined
  const dropped = typeof value.dropped === 'number' && value.dropped > 0 ? value.dropped : undefined
  const tail = text(value.tail, 20_000)
  return { kind, lines: strings(value.lines), ...(dropped ? { dropped } : {}), ...(end ? { end } : {}), ...(tail ? { tail } : {}) }
}

function subagentItem(value: unknown): SubagentNoticeItem | undefined {
  if (!isObject(value) || typeof value.delegationId !== 'string' || typeof value.childThreadId !== 'string' || typeof value.runStatus !== 'string') return undefined
  // The answers to a question the agent asked without waiting: their row was recorded when the person answered.
  if (value.event === 'answer') return undefined
  const event = EVENTS.has(value.event as string) ? (value.event as SubagentNoticeItem['event']) : undefined
  const note = isObject(value.note) && typeof value.note.text === 'string' ? { from: text(value.note.from, 40) ?? 'agent', text: value.note.text } : undefined
  const monitor = event === 'monitor' ? monitorOf(value.monitor) : undefined
  const wake = isObject(value.wake) && typeof value.wake.brief === 'string' ? { brief: value.wake.brief } : undefined
  return {
    delegationId: value.delegationId,
    childThreadId: value.childThreadId,
    title: text(value.title, 512) ?? null,
    runStatus: value.runStatus,
    fullyShown: value.fullyShown !== false,
    ...(event ? { event } : {}),
    ...(text(value.requestId, 200) ? { requestId: text(value.requestId, 200) } : {}),
    ...(note ? { note } : {}),
    ...(monitor ? { monitor } : {}),
    ...(wake ? { wake } : {}),
  }
}

function settleItem(value: unknown): SettleNoticeItem | undefined {
  if (!isObject(value) || typeof value.watchId !== 'string' || typeof value.threadId !== 'string') return undefined
  if (value.event !== 'needs_input' && value.event !== 'ended' && value.event !== 'expired') return undefined
  return {
    watchId: value.watchId,
    threadId: value.threadId,
    title: text(value.title, 512) ?? null,
    event: value.event,
    ...(text(value.status, 40) ? { status: text(value.status, 40) } : {}),
    ...(text(value.runId, 200) ? { runId: text(value.runId, 200) } : {}),
    ...(value.cut === true ? { cut: true } : {}),
  }
}

function backgroundItem(value: unknown): BackgroundNoticeItem | undefined {
  if (!isObject(value) || typeof value.taskId !== 'string') return undefined
  const description = text(value.description, 512)
  return { taskId: value.taskId, ...(description ? { description } : {}) }
}

function list<T>(value: unknown, read: (entry: unknown) => T | undefined): T[] {
  if (!Array.isArray(value)) return []
  return value.slice(0, 100).flatMap((entry) => read(entry) ?? [])
}

/**
 * What a message tells the agent from Mousse, read from the structured payload; undefined for anything else. `answers`
 * says the message carried only answers to the agent's own questions, which the transcript does not show again.
 */
export function noticeOf(message: { subagentNotice?: unknown; settleNotice?: unknown; backgroundNotice?: unknown }): ChatNotice | 'answers' | undefined {
  const subagent = list(message.subagentNotice, subagentItem)
  const settle = list(message.settleNotice, settleItem)
  const background = list(message.backgroundNotice, backgroundItem)
  if (!subagent.length && !settle.length && !background.length)
    return Array.isArray(message.subagentNotice) && message.subagentNotice.length ? 'answers' : undefined
  return {
    ...(subagent.length ? { subagent } : {}),
    ...(settle.length ? { settle } : {}),
    ...(background.length ? { background } : {}),
  }
}

/** The agent behind a message another thread's agent (or a bot) sent; undefined for anyone else. */
export function agentOriginOf(value: unknown): ChatAgentOrigin | undefined {
  if (!isObject(value) || value.kind !== 'agent') return undefined
  const from = isObject(value.from) ? value.from : undefined
  const node = from ? text(from.node, 200) : undefined
  const remote = from ? text(from.thread, 200) : undefined
  const threadId = node && remote ? `${node}:${remote}` : text(value.threadId, 300)
  const computer = from ? text(from.computer, 40) : undefined
  const title = (from ? text(from.title, 512) : undefined) || text(value.title, 512)
  const bot = isObject(value.bot) ? text(value.bot.name, 200) : undefined
  if (!threadId && !title && !bot) return undefined
  return { ...(threadId ? { threadId } : {}), ...(computer ? { computer } : {}), ...(title ? { title } : {}), ...(bot ? { bot } : {}) }
}

/** Starts and ends a personal bot's message into its owner's thread (mousse/src/shared/agentMessageWords.ts). */
const BOT_MESSAGE_PREFIX = '[Message from your bot'
const BOT_MESSAGE_END = '[End of message from your bot]'

/**
 * The words an agent wrote, without the header and closing line Mousse wrote around them for the model
 * (`AgentOrigin.body`: lengths from each end). The whole text when the lengths are missing or do not fit.
 */
export function agentMessageWords(content: string, origin: unknown): string {
  if (!isObject(origin) || origin.kind !== 'agent') return content
  let body = isObject(origin.body) ? origin.body : undefined
  if (!body && content.startsWith(BOT_MESSAGE_PREFIX) && content.endsWith(`\n\n${BOT_MESSAGE_END}`)) {
    const at = content.indexOf(']\n\n', BOT_MESSAGE_PREFIX.length)
    if (at >= 0) body = { head: at + 3, tail: BOT_MESSAGE_END.length + 2 }
  }
  const head = body?.head
  const tail = body?.tail
  if (typeof head !== 'number' || typeof tail !== 'number' || !Number.isSafeInteger(head) || !Number.isSafeInteger(tail) || head < 0 || tail < 0) return content
  const end = content.length - tail
  return head <= end ? content.slice(head, end) : content
}

/** Another agent's answer as Mousse adds it to an agent's message: one line of Mousse's, then the answer quoted whole. */
const ADDED_ANSWER = /^<mousse_notice kind="subagent_result"[^>\n]*>\n([^\n]*)\n\n<quoted from="[^"\n]*">\n([\s\S]*?)\n<\/quoted>\n<\/mousse_notice>$/gm

/** An agent's message as a person reads it (mousse/src/shared/mousseContext.ts): the answers added to it keep every word and lose their tags. */
export function withoutAnswerTags(text: string): string {
  return text.replace(ADDED_ANSWER, '$1\n\n$2')
}

/** Mousse's guidance before a review's question: no quote follows the phrase, so it is never part of the parent's title. */
const REVIEW_GUIDANCE = /^You are a subagent(?: of ".*")?, started by the user with a copy of that thread's conversation\.[^"\n]*\n\n$/

/**
 * Whether a person wrote these words: the question of a review they started from the app. Its origin is the thread it was
 * forked from, not a sender. A later task an agent gives the same review has no such guidance and stays that agent's.
 * The same rule as the desktop's (mousse/src/shared/agentMessageWords.ts `isPersonsReviewQuestion`).
 */
function isPersonsReviewQuestion(content: string, origin: Record<string, unknown>): boolean {
  const head = isObject(origin.body) ? origin.body.head : undefined
  return origin.kind === 'agent' && typeof head === 'number' && REVIEW_GUIDANCE.test(content.slice(0, head))
}

/**
 * Who another thread's agent's message is from, and its words alone; undefined for a person's. The question of a review
 * a person started has its words and no sender.
 */
export function sentByAgent(content: string, origin: unknown): { origin?: ChatAgentOrigin; words: string } | undefined {
  if (!isObject(origin)) return parseAgentMessage(content)
  if (isPersonsReviewQuestion(content, origin)) return { words: agentMessageWords(content, origin) }
  const agent = agentOriginOf(origin)
  return agent && { origin: agent, words: withoutAnswerTags(agentMessageWords(content, origin)) }
}

/**
 * An agent's message stored without its origin (older computers): the header Mousse wrote names the sending thread;
 * the words run to the closing line. Undefined when the text is not one.
 */
export function parseAgentMessage(text: string): { origin: ChatAgentOrigin; words: string } | undefined {
  const head = /^\[Message from an agent in thread "([^"\n]*)" \(([^)\s]+)\)[^\n]*\]\n+/.exec(text)
  if (!head) return undefined
  let words = text.slice(head[0].length)
  const end = words.lastIndexOf('[End of message from an agent]')
  if (end >= 0) words = words.slice(0, end)
  return { origin: { threadId: head[2]!, ...(head[1] ? { title: head[1] } : {}) }, words: words.trim() }
}
