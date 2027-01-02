// Turns a thread's live view (`net/liveReader.ts`) into the phone's chat items: the thread as the computer's own window
// has it, then the same events that window gets.
import type { LiveChange } from '../net/live'
import type { ChatItem, ChatMode, PendingQuestions, QueuedMessage, RunPause, SteerWait, ThreadDisplayState, TurnPhase, TurnSetupStep, TurnStep } from './types'
import { sentByAgent } from './mousseNotices'
import { splitQuoteNote } from './quoteSources'
import { foldItems, imagesOf, pendingQuestionsOf, toChatItem } from './timelineItems'

const KNOWN_PHASES = new Set<TurnPhase>(['idle', 'queued', 'thinking', 'streaming', 'tool_running', 'awaiting_input', 'finalizing', 'completed', 'stopped', 'failed', 'paused'])
const ACTIVE_PHASES = new Set<TurnPhase>(['queued', 'thinking', 'streaming', 'tool_running', 'finalizing'])
const SETUP_STEPS = new Set<TurnSetupStep>(['folder', 'check', 'worktree', 'restore', 'snapshot'])

/** The setup step a turn state shows: step `preparing`, only while the turn is `queued` (not started yet). */
function setupStepOf(turn: Record<string, unknown>): TurnSetupStep | undefined {
  const what = turn.phase === 'queued' && isObject(turn.step) && turn.step.kind === 'preparing' ? turn.step.what : undefined
  return typeof what === 'string' && SETUP_STEPS.has(what as TurnSetupStep) ? (what as TurnSetupStep) : undefined
}

/** When the phone first saw each retry, by thread and by the state that said it (its `updatedAt`), kept longer than any wait. */
const retriesSeen = new Map<string, number>()
const RETRY_KEPT_MS = 10 * 60_000

/**
 * The step a running turn's state shows. A retry's wait is sent as a duration, so the phone counts it down on its own
 * clock from when it first saw that state: the same one read again (the thread opened anew) does not start over.
 */
function turnStepOf(turn: Record<string, unknown>, threadId: string, now = Date.now()): TurnStep | undefined {
  const step = isObject(turn.step) ? turn.step : {}
  if (step.kind === 'starting' || step.kind === 'waiting' || step.kind === 'reasoning') return { kind: step.kind }
  if (step.kind === 'command') return { kind: 'command', command: typeof step.command === 'string' ? step.command : '' }
  if (step.kind !== 'retrying') return undefined
  if (typeof step.delayMs !== 'number' || !(step.delayMs > 0 && step.delayMs <= RETRY_KEPT_MS)) return { kind: 'retrying' }
  for (const [key, at] of retriesSeen) if (now - at > RETRY_KEPT_MS) retriesSeen.delete(key)
  const key = JSON.stringify([threadId, turn.updatedAt, step])
  const seen = retriesSeen.get(key) ?? now
  retriesSeen.set(key, seen)
  return { kind: 'retrying', until: seen + step.delayMs }
}

const STEER_WAITS = new Set<SteerWait['kind']>(['tool', 'approval', 'compaction', 'turn_end'])

const idsOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string' && !!id) : [])

/** What a turn state's waiting steers wait for; undefined when none waits, or for a reason this app does not know. */
function steerWaitOf(value: unknown): SteerWait | undefined {
  if (!isObject(value) || !isObject(value.reason)) return undefined
  const kind = value.reason.kind as SteerWait['kind']
  const messageIds = idsOf(value.messageIds)
  if (!messageIds.length || !STEER_WAITS.has(kind)) return undefined
  const calls: unknown[] = kind === 'tool' && Array.isArray(value.reason.calls) ? value.reason.calls : []
  const tools = calls.map((call) => {
    const detail = isObject(call) && typeof call.detail === 'string' ? call.detail.trim().split('\n')[0] : ''
    return { name: isObject(call) && typeof call.name === 'string' ? call.name : '', ...(detail ? { detail } : {}) }
  })
  const since = typeof value.since === 'string' ? Date.parse(value.since) : NaN
  const { runId, waitRev } = value
  const sendNow = value.reason.interruptible === true && typeof runId === 'string' && runId && typeof waitRev === 'number' ? { runId, waitRev } : undefined
  return { messageIds, kind, tools, ...(Number.isFinite(since) ? { since } : {}), ...(sendNow ? { sendNow } : {}) }
}

/** The desktop's ChatMessage (shared/types.ts), as far as the phone reads it. Every field is untrusted. */
export interface DesktopMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  timestamp: string
  /** When a reply stopped streaming; `timestamp` is when it started. */
  completedAt?: unknown
  turnId?: unknown
  kind?: unknown
  hidden?: boolean
  streaming?: boolean
  incomplete?: boolean
  error?: unknown
  images?: unknown
  /** Files the reply hands the person (`files_attach`). */
  handedFiles?: unknown
  /** What the computer keeps of the picture files the reply shows, with their sizes. */
  shownPictures?: unknown
  /** What a reader is given in place of `images` and `handedFiles` (`ReaderAttachment`). */
  attachments?: unknown
  thinking?: unknown
  planCard?: unknown
  contextHandoff?: unknown
  /** On a compaction's row: whether a person started it (`{ manual?, kept? }`). */
  compaction?: unknown
  /** On a user message: the model its turn ran (`{ provider, model, effort, name }`). */
  modelSelection?: unknown
  responseMetadata?: unknown
  presentationParts?: unknown
  /** On the line a Stop, a restart or a crash wrote as it cut a turn off: why it ended. */
  turnEnd?: unknown
  /** On a user message sent into a reply already running (Steer). */
  steered?: unknown
  /** On a steered message that is the copy of a queued message: that queue item's id. */
  steerItemId?: unknown
  queueItemId?: unknown
  /** Mousse's notices carried with the message (src/connection/mousseNotices.ts), and who sent it when an agent did. */
  subagentNotice?: unknown
  settleNotice?: unknown
  backgroundNotice?: unknown
  origin?: unknown
  /** On Mousse's line of secrets the person shared (`/secform`), and of an owner's answer a bot relayed: those show. */
  secretShare?: unknown
  ownerRelay?: unknown
  /** On a line of Mousse's own written for the agent (what changed on a watched pull request): what the person reads of it. */
  noticeLine?: unknown
  /** On the message that records the person's answers to the agent's questions and approvals: a step of its turn. */
  questionAnswers?: unknown
  /** With `questionAnswers`: when the agent asked, if it waited for them. */
  askedAt?: unknown
  toolCall?: { title?: string; summary?: string; toolName?: string; status?: string; details?: unknown; response?: unknown; input?: unknown }
  /** The tool row's typed item: its call's arguments, and a command's output (desktop's `AgentActivityItem`). */
  activity?: unknown
}

/** What the phone saves of a thread: its newest page, to show before the computer answers. Never what it does now. */
export interface SavedThreadState {
  messages: DesktopMessage[]
  /** Older messages of a long thread that are still on the computer. */
  earlier?: number
  /** Where to ask for them: the cursor `thread.messages` reads the page before. */
  earlierBefore?: string
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function isMessage(value: unknown): value is DesktopMessage {
  return (
    isObject(value) &&
    typeof value.id === 'string' &&
    !!value.id &&
    (value.role === 'user' || value.role === 'assistant' || value.role === 'system') &&
    typeof value.content === 'string'
  )
}

function messagesOf(value: unknown): DesktopMessage[] | undefined {
  return Array.isArray(value) ? value.filter(isMessage) : undefined
}

/** Maps one desktop message to a chat item; hidden or empty messages map to nothing. */
export function chatItem(message: DesktopMessage): ChatItem | undefined {
  return toChatItem(message)
}

function chatMode(value: unknown): ChatMode | undefined {
  if (typeof value === 'string' && value) return value
  if (isObject(value) && value.type === 'skill' && typeof value.skillId === 'string') return { type: 'skill', skillId: value.skillId }
  return undefined
}

/** One message of a thread's queue, as the computer lists it. */
export function queuedMessage(value: unknown): QueuedMessage | undefined {
  if (!isObject(value) || typeof value.id !== 'string' || typeof value.content !== 'string') return undefined
  const mode = chatMode(value.mode)
  const at = typeof value.enqueuedAt === 'string' ? Date.parse(value.enqueuedAt) : NaN
  const sent = sentByAgent(value.content, value.origin)
  const images = imagesOf(value.images)
  const { content, note } = splitQuoteNote(value.content)
  return {
    id: value.id,
    content,
    ...(note ? { quoteNote: note } : {}),
    ...(sent?.origin ? { agent: sent.origin } : {}),
    ...(sent ? { agentWords: sent.words } : {}),
    ...(mode ? { mode } : {}),
    ...(images.length ? { images } : {}),
    ...(typeof value.clientRequestId === 'string' && value.clientRequestId ? { clientRequestId: value.clientRequestId } : {}),
    enqueuedAt: Number.isFinite(at) ? at : 0,
    intent: typeof value.intent === 'string' ? value.intent : 'normal',
    state: typeof value.state === 'string' ? value.state : 'pending',
    ...(value.heldAfterStop === true ? { heldAfterStop: true as const } : {}),
  }
}

const queueOf = (value: unknown): QueuedMessage[] | undefined =>
  Array.isArray(value) ? value.map(queuedMessage).filter((item): item is QueuedMessage => !!item) : undefined

export class ThreadProjection {
  private messages: DesktopMessage[] = []
  private localItems: ChatItem[] = []
  /** Items by message object, so unchanged messages keep the same item between updates. */
  private mapped = new WeakMap<DesktopMessage, ChatItem | null>()
  /** Whether the computer reports a running turn. */
  active = false
  phase?: TurnPhase
  turnStartedAt?: number
  turnError?: string
  /** The run that failed, while `phase` is `failed`. */
  failedRunId?: string
  /** The running turn's run (`turn.state`'s `turnId`), while one runs. */
  runId?: string
  /** The turn's setup step shown now (`turn.state`'s step `preparing`). */
  setup?: TurnSetupStep
  /** What the running turn does that its phase does not say (`turn.state`'s other steps). */
  step?: TurnStep
  /** What the turn's waiting steers wait for, and the steers its agent has and has not answered yet. */
  steerWait?: SteerWait
  steersTaken?: string[]
  questions: PendingQuestions[] = []
  /** The messages waiting for the turn to end; undefined until the computer said. */
  queue?: QueuedMessage[]
  connectionFailed?: string
  /** The run is paused by a provider's usage limit; set only while `phase` is `paused`. */
  pause?: RunPause
  /** Older messages of a long thread that are still on the computer. */
  earlier = 0
  /** The cursor of the oldest message the phone has, for `thread.messages`; absent when the computer gave none. */
  earlierBefore?: string
  /** The first message of the newest page the computer gave, and what was older than it: what is saved starts there. */
  private page: { first?: string; earlier: number; before?: string } = { earlier: 0 }
  /**
   * What the phone held when the computer's whole state started after all of it, and what was older than that: it shows
   * in front of `messages` until the pages between are read and the two meet (`prependEarlier`).
   */
  private apart?: { messages: DesktopMessage[]; earlier: number; before?: string }

  constructor(readonly threadId: string) {}

  /** The newest page and what came since, to show the thread next time before the computer answers. */
  saved(): SavedThreadState {
    const { first, earlier, before } = this.page
    const from = first === undefined ? 0 : Math.max(0, this.messages.findIndex((message) => message.id === first))
    return { messages: this.messages.slice(from), ...(earlier ? { earlier, ...(before ? { earlierBefore: before } : {}) } : {}) }
  }

  /** Shows a saved thread, until the computer's own state replaces it. Returns false when it is unusable. */
  restore(value: unknown): boolean {
    if (!isObject(value)) return false
    const messages = messagesOf(value.messages)
    if (!messages) return false
    // A reply saved half written is not being written now, as far as the phone knows.
    this.messages = messages.map((message) => (message.streaming ? { ...message, streaming: false } : message))
    this.setEarlier({ count: value.earlier, before: value.earlierBefore })
    this.page = { first: messages[0]?.id, earlier: this.earlier, before: this.earlierBefore }
    return true
  }

  /** Takes the whole thread as the computer has it now. Throws when it is not one. */
  replace(value: unknown): void {
    const messages = isObject(value) ? messagesOf(value.messages) : undefined
    if (!isObject(value) || !messages) throw new Error('The computer sent an unreadable thread.')
    // A long thread starts part-way. Older messages the phone already has (pages it loaded, or ones an earlier state
    // still carried) stay in front when the new one continues them, so the reader keeps their place.
    const first = value.earlier !== undefined && messages.length ? this.messages.findIndex((message) => message.id === messages[0]!.id) : -1
    const held = first > 0 ? { count: this.earlier, before: this.earlierBefore } : undefined
    // It starts after all the phone has (a long time away from a busy thread): what the phone has stays in front, so
    // what the reader reads is not taken away.
    const known = new Set(messages.map((message) => message.id))
    if (this.messages.length && value.earlier !== undefined && messages.length && !this.messages.some((message) => known.has(message.id)))
      this.apart ??= { messages: this.messages, earlier: this.earlier, before: this.earlierBefore }
    else if (value.earlier === undefined) this.apart = undefined
    this.setEarlier(value.earlier)
    this.page = { first: messages[0]?.id, earlier: this.earlier, before: this.earlierBefore }
    if (held) this.setEarlier(held)
    this.messages = first > 0 ? [...this.messages.slice(0, first), ...messages] : messages
    this.meet()
    this.localItems = []
    this.questions = pendingQuestionsOf(value.pendingQuestions, this.threadId) ?? []
    this.queue = queueOf(value.queue) ?? []
    this.connectionFailed = undefined
    this.change({ type: 'turn.state', data: { phase: 'idle', ...(isObject(value.turnState) ? value.turnState : {}) } })
    this.working(value)
    // Whether a turn runs, and the run a Stop then ends.
    const turn = isObject(value.activeTurn) ? value.activeTurn : {}
    if (typeof turn.active === 'boolean') this.active = turn.active
    if (!this.active) {
      this.runId = undefined
      if (this.phase && ACTIVE_PHASES.has(this.phase)) this.phase = undefined
    } else if (typeof turn.runId === 'string' && turn.runId) this.runId = turn.runId
  }

  /**
   * Puts a page of older messages (`thread.messages`) in front of the ones the phone has. `before` is the cursor the
   * page was asked for: a page for a cursor the phone no longer starts at (a new state came meanwhile) is dropped.
   * Returns whether anything visible changed.
   */
  prependEarlier(before: string, value: unknown): boolean {
    if (before !== this.earlierBefore || !isObject(value)) return false
    const page = messagesOf(value.messages)
    if (!page) return false
    const known = new Set(this.messages.map((message) => message.id))
    this.messages = [...page.filter((message) => !known.has(message.id)), ...this.messages]
    this.setEarlier(value.earlier)
    this.meet()
    return true
  }

  /** Whether messages are missing between what the phone held and what the computer gave since. */
  get broken(): boolean {
    return this.apart !== undefined
  }

  /** Lets go of what is before the missing messages. */
  dropApart(): void {
    this.apart = undefined
  }

  /** Joins what the phone held to the messages read since, once they reach it or nothing older is left to read. */
  private meet(): void {
    const { apart } = this
    if (!apart) return
    const known = new Set(this.messages.map((message) => message.id))
    if (this.earlierBefore && !apart.messages.some((message) => known.has(message.id))) return
    this.apart = undefined
    const at = apart.messages.findIndex((message) => message.id === this.messages[0]?.id)
    if (at < 0) return
    this.messages = [...apart.messages.slice(0, at), ...this.messages]
    this.setEarlier({ count: apart.earlier, before: apart.before })
  }

  /** Adds an item that exists only on this phone, such as a send that failed after it was dispatched. */
  addLocal(item: ChatItem): void {
    this.localItems.push(item)
  }

  items(): ChatItem[] {
    const items: ChatItem[] = []
    for (const message of this.apart ? [...this.apart.messages, ...this.messages] : this.messages) {
      let item = this.mapped.get(message)
      if (item === undefined) {
        item = toChatItem(message) ?? null
        this.mapped.set(message, item)
      }
      if (item) items.push(item)
    }
    const folded = foldItems(items)
    const shown = this.localItems.length ? [...folded, ...this.localItems].sort((a, b) => a.createdAt - b.createdAt) : folded
    if (!this.earlier) return shown
    const count = this.earlier
    const note: ChatItem = {
      id: 'local-earlier',
      role: 'system',
      // The computer gives older pages when it knows `thread.messages`; the thread view loads them as the reader scrolls up.
      text: this.earlierBefore
        ? `${count === 1 ? 'Earlier' : `${count} earlier`} messages`
        : `${count} earlier ${count === 1 ? 'message is' : 'messages are'} on the computer.`,
      createdAt: (shown[0]?.createdAt ?? 1) - 1,
    }
    return [note, ...shown]
  }

  state(): ThreadDisplayState {
    return {
      ...(this.earlier ? { earlier: { count: this.earlier, loadable: this.earlierBefore !== undefined } } : {}),
      ...(this.phase ? { phase: this.phase } : {}),
      ...(this.turnStartedAt !== undefined ? { turnStartedAt: this.turnStartedAt } : {}),
      ...(this.turnError ? { turnError: this.turnError } : {}),
      ...(this.phase === 'failed' && this.failedRunId ? { failedRunId: this.failedRunId } : {}),
      ...(this.runId ? { runId: this.runId } : {}),
      ...(this.setup ? { setup: this.setup } : {}),
      ...(this.step ? { step: this.step } : {}),
      ...(this.steerWait ? { steerWait: this.steerWait } : {}),
      ...(this.steersTaken ? { steersTaken: this.steersTaken } : {}),
      questions: this.questions,
      ...(this.queue ? { queue: this.queue } : {}),
      ...(this.connectionFailed ? { connectionFailed: this.connectionFailed } : {}),
      ...(this.pause ? { pause: this.pause } : {}),
    }
  }

  /** Of a turn, a reader is told only that the thread is working. */
  private working({ thread }: Record<string, unknown>): boolean {
    if (!isObject(thread) || typeof thread.working !== 'boolean' || thread.working === this.active) return false
    this.active = thread.working
    this.phase = thread.working ? 'thinking' : undefined
    return true
  }

  /** Applies one change of the view. Returns whether anything visible changed. */
  change({ type, data }: LiveChange): boolean {
    if (!isObject(data)) return false
    switch (type) {
      case 'thread.message':
      case 'thread.message-updated':
        return isMessage(data.message) && this.upsert(data.message)
      case 'thread.metadata':
        return this.working(data)
      case 'questions.updated': {
        const questions = pendingQuestionsOf(data.pending, this.threadId)
        if (questions) this.questions = questions
        return !!questions
      }
      case 'queue.updated': {
        const queue = queueOf(data.items)
        if (queue) this.queue = queue
        return !!queue
      }
      case 'turn.started':
        this.active = true
        this.setup = undefined
        this.step = undefined
        this.steerWait = undefined
        this.steersTaken = undefined
        this.pause = undefined
        this.connectionFailed = undefined
        this.turnError = undefined
        return true
      case 'turn.completed':
        this.active = false
        this.setup = undefined
        this.step = undefined
        this.steerWait = undefined
        this.steersTaken = undefined
        this.pause = undefined
        this.phase = 'completed'
        this.runId = undefined
        return true
      case 'turn.interrupted':
      case 'turn.aborted':
        this.active = false
        this.setup = undefined
        this.step = undefined
        this.steerWait = undefined
        this.steersTaken = undefined
        this.pause = undefined
        this.phase = 'stopped'
        this.runId = undefined
        return true
      case 'turn.state': {
        if (typeof data.phase !== 'string') return false
        const phase = data.phase as TurnPhase
        this.phase = KNOWN_PHASES.has(phase) ? phase : undefined
        this.active = ACTIVE_PHASES.has(phase) || phase === 'awaiting_input'
        const started = typeof data.startedAt === 'string' ? Date.parse(data.startedAt) : NaN
        this.turnStartedAt = this.active && Number.isFinite(started) ? started : undefined
        this.turnError = phase === 'failed' && typeof data.error === 'string' ? data.error : undefined
        this.failedRunId = phase === 'failed' && typeof data.turnId === 'string' && data.turnId ? data.turnId : undefined
        this.pause = phase === 'paused' ? runPauseOf(data.pause) : undefined
        // The run a Steer may join: the computer names the running turn by its run.
        this.runId = this.active && typeof data.turnId === 'string' && data.turnId ? data.turnId : undefined
        // A turn still being set up says what it does once that takes a moment; any later state ends it.
        this.setup = setupStepOf(data)
        this.step = this.active ? turnStepOf(data, this.threadId) : undefined
        this.steerWait = this.active ? steerWaitOf(data.steerWait) : undefined
        this.steersTaken = this.active && idsOf(data.steersTaken).length ? idsOf(data.steersTaken) : undefined
        return true
      }
      case 'connection.failed': {
        const error = isObject(data.error) && typeof data.error.message === 'string' ? data.error.message : ''
        this.connectionFailed = error || 'The computer could not reach its model provider.'
        return true
      }
      default:
        return false
    }
  }

  /** What is older than the phone's first message, from a state's or a page's `earlier`. */
  private setEarlier(value: unknown): void {
    const { count, before } = isObject(value) ? value : {}
    this.earlierBefore = typeof before === 'string' && before ? before : undefined
    // A reader isn't told how many there are.
    this.earlier = count === undefined && this.earlierBefore ? 1 : earlierCount(count)
    if (!this.earlier) this.earlierBefore = undefined
  }

  /**
   * Puts a message where it belongs. A known one is replaced in place, or moved when its time changed (the computer
   * re-times a held steer so it reads after the rows written since). A new one goes after the last row no newer than
   * it: at the end for what was just written, as the desktop orders rows by time. One older than every row the phone
   * holds, while older pages are still on the computer, belongs to those pages: it is left for them to bring.
   */
  private upsert(message: DesktopMessage): boolean {
    const index = this.messages.findIndex((entry) => entry.id === message.id)
    const at = messageTime(message)
    if (index >= 0) {
      if (at === undefined || messageTime(this.messages[index]!) === at) {
        this.messages = this.messages.map((entry, i) => (i === index ? message : entry))
        return true
      }
      const rest = this.messages.filter((_, i) => i !== index)
      this.messages = placeByTime(rest, message, at)
      return true
    }
    const first = this.messages[0]
    const firstAt = first ? messageTime(first) : undefined
    if (this.earlier > 0 && at !== undefined && firstAt !== undefined && at < firstAt) return false
    this.messages = at === undefined ? [...this.messages, message] : placeByTime(this.messages, message, at)
    return true
  }
}

/** A message's time (ms), or undefined when it has none the phone can read. */
function messageTime(message: DesktopMessage): number | undefined {
  const at = Date.parse(message.timestamp)
  return Number.isFinite(at) ? at : undefined
}

/** `messages` with `message` after the last row no newer than `at` (rows without a time count as older). */
function placeByTime(messages: readonly DesktopMessage[], message: DesktopMessage, at: number): DesktopMessage[] {
  let index = messages.length
  while (index > 0) {
    const before = messageTime(messages[index - 1]!)
    if (before === undefined || before <= at) break
    index -= 1
  }
  return [...messages.slice(0, index), message, ...messages.slice(index)]
}

function earlierCount(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0
}

/** A usage-limit pause as the computer sends it; undefined when unusable. */
function runPauseOf(value: unknown): RunPause | undefined {
  if (!isObject(value) || typeof value.runId !== 'string' || !value.runId) return undefined
  const until = typeof value.until === 'string' ? Date.parse(value.until) : NaN
  if (!Number.isFinite(until)) return undefined
  const text = (field: unknown) => (typeof field === 'string' && field ? field.slice(0, 64) : undefined)
  const provider = text(value.provider)
  const limitKind = text(value.limitKind)
  return {
    runId: value.runId,
    until,
    estimated: value.estimated === true,
    autoResume: value.autoResume === true,
    ...(value.stale === true ? { stale: true as const } : {}),
    ...(value.again === true ? { again: true as const } : {}),
    ...(provider ? { provider } : {}),
    ...(limitKind ? { limitKind } : {}),
  }
}
