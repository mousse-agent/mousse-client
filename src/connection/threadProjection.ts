// Turns a computer's signed thread display stream (`node.thread`) into the phone's chat items.
// The desktop writes a snapshot as thread.snapshot.begin, chunk… and end records, followed by
// thread.event records (see the desktop's ThreadStreamAdapter). Records arrive already
// read through the authenticated session.
import { equalBytes, fromB64url, fromUtf8 } from '../net/bytes'
import { sha256 } from '../net/crypto'
import type { StreamRecord } from '../net/session'
import type { ChatItem, PendingQuestions, RunPause, ThreadDisplayState, TurnPhase, TurnSetupStep } from './types'
import { foldItems, pendingQuestionsOf, toChatItem } from './timelineItems'

const KNOWN_PHASES = new Set<TurnPhase>(['idle', 'queued', 'thinking', 'streaming', 'tool_running', 'awaiting_input', 'finalizing', 'completed', 'stopped', 'failed', 'paused'])
const ACTIVE_PHASES = new Set<TurnPhase>(['queued', 'thinking', 'streaming', 'tool_running', 'finalizing'])
const SETUP_STEPS = new Set<TurnSetupStep>(['check', 'worktree', 'restore', 'snapshot'])

/** The setup step a turn state shows: step `preparing`, only while the turn is `queued` (not started yet). */
function setupStepOf(turn: Record<string, unknown>): TurnSetupStep | undefined {
  const what = turn.phase === 'queued' && isObject(turn.step) && turn.step.kind === 'preparing' ? turn.step.what : undefined
  return typeof what === 'string' && SETUP_STEPS.has(what as TurnSetupStep) ? (what as TurnSetupStep) : undefined
}
const CHUNK_BYTES = 32 * 1024
const SNAPSHOT_MAX_BYTES = 32 * 1024 * 1024

/** The desktop's ChatMessage (shared/types.ts), as far as the phone reads it. Every field is untrusted. */
export interface DesktopMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  timestamp: string
  turnId?: unknown
  kind?: unknown
  hidden?: boolean
  streaming?: boolean
  incomplete?: boolean
  error?: unknown
  images?: unknown
  /** Files the reply hands the person (`files_attach`). */
  handedFiles?: unknown
  thinking?: unknown
  planCard?: unknown
  contextHandoff?: unknown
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
  /** On the message that records the person's answers to the agent's questions and approvals: a step of its turn. */
  questionAnswers?: unknown
  toolCall?: { title?: string; summary?: string; toolName?: string; status?: string; details?: unknown; response?: unknown; input?: unknown }
  /** The tool row's typed item: its call's arguments, and a command's output (desktop's `AgentActivityItem`). */
  activity?: unknown
}

/**
 * What the signed records say about a thread at one stream position: never live deltas, pending
 * questions or phone-only items. The phone saves it to open the thread instantly next time, then
 * follows the stream from that position.
 */
export interface SettledThreadState {
  messages: DesktopMessage[]
  active: boolean
  phase?: TurnPhase
  turnStartedAt?: number
  turnError?: string
  runId?: string
  connectionFailed?: string
  /** The run is paused by a provider's usage limit. */
  pause?: RunPause
  /** Older messages of a long thread that are still on the computer. */
  earlier?: number
  /** Where to ask for them: the cursor `thread.messages` reads the page before. */
  earlierBefore?: string
}

interface PendingSnapshot {
  id: string
  bytes: number
  chunks: number
  hash: Uint8Array
  parts: Uint8Array[]
  received: number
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

export class ThreadProjection {
  private messages: DesktopMessage[] = []
  private pending?: PendingSnapshot
  private localItems: ChatItem[] = []
  /**
   * Messages now showing a live delta, with the version the records last gave (null when the
   * records have not mentioned the message yet). Saved state uses the record version.
   */
  private overlaid = new Map<string, DesktopMessage | null>()
  /** Items by message object, so unchanged messages keep the same item between updates. */
  private mapped = new WeakMap<DesktopMessage, ChatItem | null>()
  /** Whether the computer reports a running turn, as far as the stream has told us. */
  active = false
  phase?: TurnPhase
  turnStartedAt?: number
  turnError?: string
  /** The running turn's run (`turn.state`'s `turnId`), while one runs. */
  runId?: string
  /** The turn's setup step shown now (`turn.state`'s step `preparing`): only from the live stream, never saved. */
  setup?: TurnSetupStep
  /**
   * The computer names the run in a snapshot's `activeTurn.runId`, so its device link's Stop takes that run (`runId`):
   * a Stop then ends the run the phone saw, never one started since. An older computer never says so.
   */
  stopNamesRun = false
  questions: PendingQuestions[] = []
  connectionFailed?: string
  /** The run is paused by a provider's usage limit; set only while `phase` is `paused`. */
  pause?: RunPause
  /** Older messages of a long thread that are still on the computer (a snapshot carries the newest 8 MiB). */
  earlier = 0
  /** The cursor of the oldest message the phone has, for `thread.messages`; absent when the computer gave none. */
  earlierBefore?: string

  constructor(readonly threadId: string) {}

  /** Applies verified records in stream order. Returns whether the visible items changed. */
  apply(records: StreamRecord[]): boolean {
    let changed = false
    for (const record of records) changed = this.accept(record.envelope.type, record.envelope.body) || changed
    return changed
  }

  /** True between a snapshot's begin and end records: the state is not yet the records' state. */
  get midSnapshot(): boolean {
    return this.pending !== undefined
  }

  /** The state the records alone give, without live deltas, questions or phone-only items. */
  settled(): SettledThreadState {
    const messages = this.overlaid.size
      ? this.messages.flatMap((message) => {
          if (!this.overlaid.has(message.id)) return [message]
          const base = this.overlaid.get(message.id)
          return base ? [base] : []
        })
      : [...this.messages]
    return {
      messages,
      active: this.active,
      ...(this.phase ? { phase: this.phase } : {}),
      ...(this.turnStartedAt !== undefined ? { turnStartedAt: this.turnStartedAt } : {}),
      ...(this.turnError ? { turnError: this.turnError } : {}),
      ...(this.runId ? { runId: this.runId } : {}),
      ...(this.connectionFailed ? { connectionFailed: this.connectionFailed } : {}),
      ...(this.pause ? { pause: this.pause } : {}),
      ...(this.earlier ? { earlier: this.earlier } : {}),
      ...(this.earlier && this.earlierBefore ? { earlierBefore: this.earlierBefore } : {}),
    }
  }

  /**
   * Puts a page of older messages (`thread.messages`) in front of the ones the phone has. `before` is the cursor the
   * page was asked for: a page for a cursor the phone no longer starts at (a new snapshot came meanwhile) is dropped.
   * Returns whether anything visible changed.
   */
  prependEarlier(before: string, value: unknown): boolean {
    if (before !== this.earlierBefore || !isObject(value)) return false
    const page = messagesOf(value.messages)
    if (!page) return false
    const known = new Set(this.messages.map((message) => message.id))
    this.messages = [...page.filter((message) => !known.has(message.id)), ...this.messages]
    this.setEarlier(value.earlier)
    return true
  }

  /** Starts from saved state, before any record. Returns false when the state is unusable. */
  restore(value: unknown): boolean {
    if (!isObject(value)) return false
    const messages = messagesOf(value.messages)
    if (!messages) return false
    this.messages = messages
    this.overlaid.clear()
    this.localItems = []
    this.pending = undefined
    this.questions = []
    this.active = value.active === true
    this.phase = typeof value.phase === 'string' && KNOWN_PHASES.has(value.phase as TurnPhase) ? (value.phase as TurnPhase) : undefined
    this.turnStartedAt = typeof value.turnStartedAt === 'number' && Number.isFinite(value.turnStartedAt) ? value.turnStartedAt : undefined
    this.turnError = typeof value.turnError === 'string' && value.turnError ? value.turnError : undefined
    this.runId = this.active && typeof value.runId === 'string' && value.runId ? value.runId : undefined
    this.connectionFailed = typeof value.connectionFailed === 'string' && value.connectionFailed ? value.connectionFailed : undefined
    this.pause = this.phase === 'paused' ? runPauseOf(value.pause) : undefined
    this.earlier = earlierCount(value.earlier)
    this.earlierBefore = this.earlier && typeof value.earlierBefore === 'string' && value.earlierBefore ? value.earlierBefore : undefined
    return true
  }

  /**
   * The computer can no longer say whether a turn runs here (the thread could not be read again), so the
   * phone stops showing one: no "Running…", no Stop, no reply still being written. What was saved is kept.
   */
  stopRun(): void {
    this.messages = this.settled().messages.map((message) => (message.streaming ? { ...message, streaming: false } : message))
    this.overlaid.clear()
    this.active = false
    if (this.phase && (ACTIVE_PHASES.has(this.phase) || this.phase === 'awaiting_input')) this.phase = undefined
    this.turnStartedAt = undefined
    this.runId = undefined
  }

  /** Adds an item that exists only on this phone, such as a send that failed after it was dispatched. */
  addLocal(item: ChatItem): void {
    this.localItems.push(item)
  }

  items(): ChatItem[] {
    const items: ChatItem[] = []
    for (const message of this.messages) {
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
        ? `${count} earlier ${count === 1 ? 'message' : 'messages'}`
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
      ...(this.runId ? { runId: this.runId } : {}),
      ...(this.setup ? { setup: this.setup } : {}),
      questions: this.questions,
      ...(this.connectionFailed ? { connectionFailed: this.connectionFailed } : {}),
      ...(this.pause ? { pause: this.pause } : {}),
    }
  }

  /**
   * Applies a live delta the computer sent outside the signed stream: a reply still being written,
   * or the thread's pending questions. A streaming delta never replaces a finished message.
   * Returns whether anything visible changed.
   */
  applyDelta(value: unknown): boolean {
    if (!isObject(value) || value.threadId !== this.threadId || typeof value.type !== 'string' || !isObject(value.data)) return false
    const data = value.data
    if (data.threadId !== undefined && data.threadId !== this.threadId) return false
    switch (value.type) {
      case 'thread.message':
      case 'thread.message-updated': {
        if (!isMessage(data.message) || data.message.streaming !== true) return false
        const id = data.message.id
        const known = this.messages.find((entry) => entry.id === id)
        if (known && known.streaming !== true) return false
        if (!this.overlaid.has(id)) this.overlaid.set(id, known ?? null)
        return this.upsert(data.message)
      }
      case 'questions.updated': {
        const questions = pendingQuestionsOf(data.pending, this.threadId)
        if (!questions) return false
        this.questions = questions
        return true
      }
      default:
        return false
    }
  }

  /** Replaces the pending questions, for example after reading them again from the computer. */
  setQuestions(questions: PendingQuestions[]): void {
    this.questions = questions
  }

  private accept(type: string, body: unknown): boolean {
    if (!isObject(body) || body.threadId !== this.threadId) return false
    switch (type) {
      case 'thread.snapshot.begin':
        this.begin(body)
        return false
      case 'thread.snapshot.chunk':
        this.chunk(body)
        return false
      case 'thread.snapshot.end':
        return this.end(body)
      case 'thread.event':
        return typeof body.type === 'string' ? this.event(body.type, body.data) : false
      default:
        return false
    }
  }

  private begin(body: Record<string, unknown>): void {
    this.pending = undefined
    const { snapshot, totalBytes, chunks, sha256: hash } = body
    if (
      typeof snapshot !== 'string' ||
      !Number.isSafeInteger(totalBytes) ||
      (totalBytes as number) < 1 ||
      (totalBytes as number) > SNAPSHOT_MAX_BYTES ||
      chunks !== Math.ceil((totalBytes as number) / CHUNK_BYTES) ||
      typeof hash !== 'string'
    )
      return
    try {
      this.pending = { id: snapshot, bytes: totalBytes as number, chunks: chunks as number, hash: fromB64url(hash, 32), parts: [], received: 0 }
    } catch {
      this.pending = undefined
    }
  }

  private chunk(body: Record<string, unknown>): void {
    const held = this.pending
    if (!held) return
    if (body.snapshot !== held.id || body.index !== held.parts.length || typeof body.data !== 'string') {
      this.pending = undefined
      return
    }
    let bytes: Uint8Array
    try {
      bytes = fromB64url(body.data)
    } catch {
      this.pending = undefined
      return
    }
    if (bytes.length !== Math.min(CHUNK_BYTES, held.bytes - held.received)) {
      this.pending = undefined
      return
    }
    held.parts.push(bytes)
    held.received += bytes.length
  }

  private end(body: Record<string, unknown>): boolean {
    const held = this.pending
    this.pending = undefined
    if (!held || body.snapshot !== held.id || held.received !== held.bytes || held.parts.length !== held.chunks) return false
    const bytes = new Uint8Array(held.bytes)
    let offset = 0
    for (const part of held.parts) {
      bytes.set(part, offset)
      offset += part.length
    }
    if (!equalBytes(sha256(bytes), held.hash)) return false
    let value: unknown
    try {
      value = JSON.parse(fromUtf8(bytes))
    } catch {
      return false
    }
    if (!isObject(value)) return false
    const messages = messagesOf(value.messages)
    if (!messages) return false
    // A snapshot of a long thread starts part-way. Older messages the phone already has (pages it loaded, or ones an
    // earlier snapshot still carried) stay in front when the new one continues them, so the reader keeps their place.
    const shown = this.settled().messages
    const first = value.earlier !== undefined && messages.length ? shown.findIndex((message) => message.id === messages[0]!.id) : -1
    if (first > 0) this.messages = [...shown.slice(0, first), ...messages]
    else {
      this.messages = messages
      this.setEarlier(value.earlier)
    }
    this.overlaid.clear()
    this.localItems = []
    if (isObject(value.activeTurn)) this.active = value.activeTurn.active === true
    this.readPause(value)
    this.questions = pendingQuestionsOf(value.pendingQuestions, this.threadId) ?? []
    if (!this.active && this.phase && ACTIVE_PHASES.has(this.phase)) this.phase = undefined
    // The running turn's run, as the snapshot names it (`activeTurn.runId`; before that, its turn state).
    const named = isObject(value.activeTurn) && typeof value.activeTurn.runId === 'string' && value.activeTurn.runId ? value.activeTurn.runId : undefined
    if (named) this.stopNamesRun = true
    const turnId = isObject(value.turnState) ? value.turnState.turnId : undefined
    this.runId = this.active ? named ?? (typeof turnId === 'string' && turnId ? turnId : undefined) : undefined
    this.setup = isObject(value.turnState) ? setupStepOf(value.turnState) : undefined
    return true
  }

  private event(type: string, data: unknown): boolean {
    if (!isObject(data)) return false
    switch (type) {
      case 'thread.message':
      case 'thread.message-updated':
        if (!isMessage(data.message)) return false
        this.overlaid.delete(data.message.id)
        return this.upsert(data.message)
      case 'thread.messages': {
        const messages = messagesOf(data.messages)
        if (!messages) return false
        // The rows a turn added or changed (`partial`): each goes where it belongs, by its id or its time. They are
        // not the transcript, and may include an older row the phone does not hold (a steer the turn touched).
        if (data.partial === true) {
          let changed = false
          for (const message of messages) {
            this.overlaid.delete(message.id)
            changed = this.upsert(message) || changed
          }
          return changed
        }
        if (data.replace === true) {
          this.messages = messages
          this.overlaid.clear()
        } else {
          this.messages = this.merge(messages)
          for (const message of messages) this.overlaid.delete(message.id)
        }
        return true
      }
      case 'turn.started':
        this.active = true
        this.setup = undefined
        this.pause = undefined
        this.connectionFailed = undefined
        this.turnError = undefined
        return true
      case 'turn.completed':
        this.active = false
        this.setup = undefined
        this.pause = undefined
        this.phase = 'completed'
        this.runId = undefined
        return true
      case 'turn.interrupted':
      case 'turn.aborted':
        this.active = false
        this.setup = undefined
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
        this.pause = phase === 'paused' ? runPauseOf(data.pause) : undefined
        // The run a Steer may join: the computer names the running turn by its run.
        this.runId = this.active && typeof data.turnId === 'string' && data.turnId ? data.turnId : undefined
        // A turn still being set up says what it does once that takes a moment; any later state ends it.
        this.setup = setupStepOf(data)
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

  /**
   * A snapshot's usage-limit pause: `turnState` (its phase and pause, with the provider) when the computer sends it,
   * else `activeTurn.paused` (no provider). A snapshot with neither has no pause.
   */
  private readPause(value: Record<string, unknown>): void {
    const turn = isObject(value.turnState) ? value.turnState : undefined
    const fromTurn = turn?.phase === 'paused' ? runPauseOf(turn.pause) : undefined
    const fromActive = isObject(value.activeTurn) ? runPauseOf(value.activeTurn.paused) : undefined
    this.pause = fromTurn ?? fromActive
    if (this.pause) this.phase = 'paused'
    else if (this.phase === 'paused') this.phase = undefined
  }

  /** What is older than the phone's first message, from a snapshot's or a page's `earlier`. */
  private setEarlier(value: unknown): void {
    this.earlier = earlierCount(isObject(value) ? value.count : undefined)
    this.earlierBefore = this.earlier && isObject(value) && typeof value.before === 'string' && value.before ? value.before : undefined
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

  /** A full list without `replace` keeps messages that arrived after the list was taken. */
  private merge(messages: DesktopMessage[]): DesktopMessage[] {
    const ids = new Set(messages.map((message) => message.id))
    let lastKnown = -1
    this.messages.forEach((message, index) => {
      if (ids.has(message.id)) lastKnown = index
    })
    if (lastKnown < 0) return messages
    const tail = this.messages.slice(lastKnown + 1).filter((message) => !ids.has(message.id))
    return [...messages, ...tail]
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

/** A usage-limit pause as the computer sends it (ISO `until`), or as the phone saved it (ms); undefined when unusable. */
export function runPauseOf(value: unknown): RunPause | undefined {
  if (!isObject(value) || typeof value.runId !== 'string' || !value.runId) return undefined
  const until = typeof value.until === 'number' ? value.until : typeof value.until === 'string' ? Date.parse(value.until) : NaN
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
