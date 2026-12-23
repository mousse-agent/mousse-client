// A ComputerSession over a SessionLink: the phone's view of one computer, through the desktop's
// bridge RPCs (projects.list, threads.*, orchestrator.*, bridge.thread.open) and its signed thread
// display stream.
import { SessionBots, type ComputerBots } from './bots'
import { SessionThreadActions, type ThreadActions } from './threadActions'
import { SessionSecretRequests } from './secretRequests'
import { routedCall, SessionTerminals, type ThreadTerminals } from './terminals'
import { SessionFiles, type ThreadFiles } from './workspaceFiles'
import { SessionThreadPanels } from './threadPanels'
import { SessionQuickActions, type QuickActionsApi } from './quickActions'
import { SessionUsageLimits, type UsageLimitsApi } from './usageLimits'
import { SessionBackground, STREAM_OPENED, type ThreadBackgroundApi, type ThreadNote } from './backgroundWork'
import { newId } from '../net/canonical'
import { equalBytes, fromB64url, fromUtf8 } from '../net/bytes'
import { sha256 } from '../net/crypto'
import { endUpload, reportUpload } from './uploadProgress'
import { checkCancelled, NetError } from '../net/errors'
import type { SessionLink, StreamHead, StreamRecord } from '../net/session'
import { ListsWatch } from './lists'
import { ThreadProjection } from './threadProjection'
import { withRelease } from './threadOpening'
import type { CachedThread, ThreadCacheScope } from './threadCache'
import { markThreadOpen } from '../perf/threadOpen'
import type { BotChatCacheScope } from './botChatCache'
import { BotReadAhead } from './botReadAhead'
import { LeafComputerSpeech, type ComputerSpeech } from './speech'
import type {
  ProjectBranches,
  ChatItem,
  ChatMode,
  ComposerOptions,
  ComputerSession,
  ContextUsage,
  ImageAttachment,
  ComputerLists,
  ListChat,
  ListThread,
  ListsHandlers,
  LlmModelOption,
  LlmProviderOption,
  ModelChoice,
  OpenProjectResult,
  PermissionMode,
  Project,
  AnswerCallOptions,
  QuestionAnswerOutcome,
  QuestionAnswers,
  QueuedMessage,
  QueueEditResult,
  SendOptions,
  SessionEndReason,
  SteerOptions,
  SteerQueued,
  SessionState,
  ThreadDetails,
  ThreadDisplayState,
  ThreadOpening,
  ThreadSummary,
} from './types'
import { sentByAgent } from './mousseNotices'
import { canReorderQueued, isSteerNotReady, refusesNotReady, SteerNotReadyError } from './types'
import { pendingQuestionsOf } from './timelineItems'
import { readMessageImage, readReplyImage, type ThreadPicture } from './threadPictures'
import { isThreadAttachmentPath, readAttachedFile } from './attachedFiles'
import { readHandedFile, readHandedFileStates, type HandedFilePiece, type HandedFileRef, type HandedFileState } from './handedFiles'
import { checkThreadFiles, NO_THREAD_FILES, sendFailure, threadFileName, threadFilesSupportOf, THREAD_SENT_FILES_KEY, type SendReceipt, type ThreadFilesSupport } from './threadFiles'
import { stagedFileOf, stagedFilesJsonOf } from '../net/engine/stagedFiles'

/** How long a reply may run before the phone stops waiting for its result. */
export const SEND_DEADLINE_MS = 6 * 60 * 60 * 1000
/** Errors within this window after sending are thrown to the caller; later ones land in the chat. */
const SEND_EARLY_WINDOW_MS = 1_500
/** How long the phone waits to learn whether a Stop the computer did not confirm left the turn running. */
export const STOP_CHECK_DEADLINE_MS = 10_000
/** How long a Stop waits to learn whether the computer takes the run the phone saw (`net.info`), before it goes without. */
export const NAMED_STOP_ASK_MS = 2_000
const SEARCH_LIMIT = 50
/** Base64 characters per `attachments.stage` request; the computer accepts up to 48 KiB. */
export const IMAGE_CHUNK_CHARS = 48 * 1024
/** Largest image the computer accepts, in base64 characters. */
export const IMAGE_MAX_CHARS = 3 * 1024 * 1024

/**
 * The routed version from which each call takes `spoken` (mousse/src/shared/bridge/routed.ts): `orchestrator.send`
 * since 13 (`ROUTED_SEND_STEER_SINCE`), `queue.enqueue` since 6 (`ROUTED_QUEUE_SPOKEN_SINCE`), `orchestrator.steer`
 * since 4. A computer below it refuses keys it does not know, so it is sent the message as typed.
 */
export const SPOKEN_SINCE: Readonly<Record<'orchestrator.send' | 'queue.enqueue' | 'orchestrator.steer', number>> = {
  'orchestrator.send': 13,
  'queue.enqueue': 6,
  'orchestrator.steer': 4,
}

/** The longest close message shown to the user. */
const END_MESSAGE_MAX = 160

/** The close error's message as one short line of plain text. */
function shortMessage(error?: Error): string | undefined {
  const text = error?.message?.replace(/\s+/g, ' ').trim()
  if (!text) return undefined
  return text.length > END_MESSAGE_MAX ? `${text.slice(0, END_MESSAGE_MAX - 1)}…` : text
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** What the computer said of an answer: taken, or why not (`already_answered`, with what and from where). */
function answerOutcomeOf(value: Record<string, unknown>): QuestionAnswerOutcome {
  if (value.ok === true) return { ok: true }
  const reason = value.reason === 'already_answered' || value.reason === 'cancelled' || value.reason === 'expired' ? value.reason : undefined
  const by = isObject(value.answeredBy) ? value.answeredBy : undefined
  return {
    ok: false,
    ...(reason ? { reason } : {}),
    ...(value.decision === 'allow' || value.decision === 'reject' ? { decision: value.decision } : {}),
    ...(by?.kind === 'agent' ? { answeredBy: { kind: 'agent' as const } } : {}),
    ...(by?.kind === 'user' ? { answeredBy: { kind: 'user' as const, ...(typeof by.via === 'string' ? { via: by.via } : {}) } } : {}),
  }
}

function badAnswer(method: string): never {
  throw new NetError('bad_request', `The computer sent an unexpected answer to ${method}.`)
}

function project(value: unknown): Project | undefined {
  if (!isObject(value) || typeof value.id !== 'string' || !value.id) return undefined
  return {
    id: value.id,
    name: typeof value.name === 'string' && value.name ? value.name : value.id,
    ...(typeof value.path === 'string' && value.path ? { path: value.path } : {}),
  }
}

const PERMISSION_MODES: readonly PermissionMode[] = ['ask', 'accept_edits', 'auto', 'full']

function isPermissionMode(value: unknown): value is PermissionMode {
  return typeof value === 'string' && (PERMISSION_MODES as readonly string[]).includes(value)
}

function threadSummary(value: unknown): ThreadSummary | undefined {
  if (!isObject(value) || typeof value.id !== 'string' || !value.id) return undefined
  const updatedAt = typeof value.updatedAt === 'string' ? Date.parse(value.updatedAt) : typeof value.updatedAt === 'number' ? value.updatedAt : NaN
  return {
    id: value.id,
    ...(typeof value.projectId === 'string' && value.projectId ? { projectId: value.projectId } : {}),
    title: typeof value.name === 'string' && value.name.trim() ? value.name : 'Untitled thread',
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
    pinned: !!value.pinnedAt,
    settled: !!value.archivedAt || !!value.settledAt,
  }
}

function threadsOf(value: unknown, method: string): ThreadSummary[] {
  if (!isObject(value) || !Array.isArray(value.threads)) return badAnswer(method)
  return value.threads.map(threadSummary).filter((thread): thread is ThreadSummary => !!thread)
}

/** A model choice as the computer stores it (`modelOverride`, `defaultModel`): `{ instanceId, model, effort? }`. */
function choiceOf(value: unknown): ModelChoice | undefined {
  if (!isObject(value)) return undefined
  const { instanceId, model, effort } = value
  if (typeof instanceId !== 'string' || !instanceId || typeof model !== 'string' || !model) return undefined
  return { instanceId, model, ...(typeof effort === 'string' && effort ? { effort } : {}) }
}

function chatMode(value: unknown): ChatMode | undefined {
  if (typeof value === 'string' && value) return value
  if (isObject(value) && value.type === 'skill' && typeof value.skillId === 'string') return { type: 'skill', skillId: value.skillId }
  return undefined
}

function queued(value: unknown): QueuedMessage | undefined {
  if (!isObject(value) || typeof value.id !== 'string' || typeof value.content !== 'string') return undefined
  const mode = chatMode(value.mode)
  const at = typeof value.enqueuedAt === 'string' ? Date.parse(value.enqueuedAt) : NaN
  const sent = sentByAgent(value.content, value.origin)
  return {
    id: value.id,
    content: value.content,
    ...(sent ? { agent: sent.origin, agentWords: sent.words } : {}),
    ...(mode ? { mode } : {}),
    imageCount: Array.isArray(value.images) ? value.images.length : 0,
    enqueuedAt: Number.isFinite(at) ? at : 0,
    intent: typeof value.intent === 'string' ? value.intent : 'normal',
    state: typeof value.state === 'string' ? value.state : 'pending',
  }
}

function queueOf(value: unknown, method: string): QueuedMessage[] {
  if (!isObject(value) || !Array.isArray(value.items)) return badAnswer(method)
  return value.items.map(queued).filter((item): item is QueuedMessage => !!item)
}

/** Composer writes answer `{ ok: false, error }` for expected refusals; turn them into errors. */
/** What the computer said when it took a sent message: the run it started, or the message it queued instead. */
function receiptOf(value: unknown): SendReceipt {
  if (!isObject(value)) return {}
  const queued = isObject(value.queueItem) && typeof value.queueItem.content === 'string' ? value.queueItem.content : undefined
  return { ...(typeof value.runId === 'string' && value.runId ? { runId: value.runId } : {}), ...(queued ? { content: queued } : {}) }
}

function refusal(value: unknown): void {
  if (!isObject(value) || value.ok !== false) return
  if (refusesNotReady(value.code ?? value.reason, value.error)) throw new SteerNotReadyError()
  throw new Error(plainRefusal(value.error))
}

/** Refusals that say the reply ended or paused, or the message already left the queue: callers stay quiet on them. */
const REPLY_GONE = new Set(['run_not_active', 'run_paused', 'queue_item_not_found'])

/** A promote's refusal, keeping the computer's code when it says the reply is gone (an envelope's `code`). */
function withReplyGoneCode(error: unknown, answer: unknown): unknown {
  const code = isObject(answer) && typeof answer.code === 'string' ? answer.code : undefined
  if (!code || !REPLY_GONE.has(code) || !(error instanceof Error) || 'code' in error) return error
  return Object.assign(error, { code })
}

/** A refusal's words for a person: the computer's own, unless they name its internal ids (a run, an ordinal). */
function plainRefusal(text: unknown): string {
  if (typeof text !== 'string' || !text.trim() || /\brun:|:ordinal:\d/.test(text)) return 'The computer refused the request.'
  return text
}

/** What Try now or Cancel on a paused run says when it fails. A run that is no longer paused is the usual cause. */
export function pauseActionMessage(error: unknown, what: string): string {
  const code = isObject(error) && typeof error.code === 'string' ? error.code : ''
  if (code === 'conflict') return 'This run is no longer paused.'
  if (code === 'forbidden') return `This computer doesn’t let this phone ${what}. Do it in Mousse on the computer.`
  if (code === 'unknown_method' || code === 'not_found' || code === 'upgrade_required' || code === 'unsupported_version')
    return `Update Mousse on the computer to ${what} from this phone.`
  const line = error instanceof Error ? error.message.split('\n').map((part) => part.trim()).find(Boolean) : undefined
  return line ? `Could not ${what}: ${line}` : `Could not ${what}. Try again.`
}

function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : undefined
}

function composerOptionsOf(value: unknown): ComposerOptions {
  if (!isObject(value) || !Array.isArray(value.providers)) return badAnswer('composer.options')
  // An account is known by its instance alone: a row that names none can't be chosen.
  const providers = value.providers.flatMap((provider): LlmProviderOption[] => {
    if (!isObject(provider) || typeof provider.id !== 'string' || typeof provider.instanceId !== 'string' || !provider.instanceId || !Array.isArray(provider.models)) return []
    const models = provider.models.flatMap((model): LlmModelOption[] => {
      if (!isObject(model) || typeof model.id !== 'string' || !model.id) return []
      return [{
        id: model.id,
        label: typeof model.label === 'string' && model.label ? model.label : model.id,
        efforts: (stringList(model.efforts) ?? []).filter((effort) => effort && effort !== 'off'),
        ...(typeof model.defaultEffort === 'string' && model.defaultEffort ? { defaultEffort: model.defaultEffort } : {}),
        ...(model.thinkingOff === false ? { thinkingOff: false as const } : {}),
        ...(model.speed === 'fast' || model.speed === 'slow' ? { speed: model.speed } : {}),
      }]
    })
    return [{
      id: provider.id,
      instanceId: provider.instanceId,
      label: typeof provider.label === 'string' && provider.label ? provider.label : provider.id,
      models,
    }]
  })
  const named = <T extends { name: string }>(rows: unknown, map: (row: Record<string, unknown>) => T | undefined): T[] =>
    Array.isArray(rows) ? rows.flatMap((row) => (isObject(row) && typeof row.name === 'string' ? [map(row)].filter((entry): entry is T => !!entry) : [])) : []
  const defaultModel = choiceOf(value.defaultModel)
  const permission = isObject(value.permission) && isPermissionMode(value.permission.defaultMode)
    ? { defaultMode: value.permission.defaultMode, ...(isPermissionMode(value.permission.limit) ? { limit: value.permission.limit } : {}) }
    : undefined
  return {
    providers,
    ...(defaultModel ? { defaultModel } : {}),
    modes: stringList(value.modes) ?? ['plan', 'agent', 'build'],
    skills: named(value.skills, (row) =>
      typeof row.id === 'string' ? { id: row.id, name: row.name as string, description: typeof row.description === 'string' ? row.description : '' } : undefined),
    commands: named(value.commands, (row) => ({
      name: row.name as string,
      description: typeof row.description === 'string' ? row.description : '',
      ...(stringList(row.aliases) ? { aliases: stringList(row.aliases) } : {}),
      ...(typeof row.argsHint === 'string' ? { argsHint: row.argsHint } : {}),
    })),
    ...(permission ? { permission } : {}),
  }
}

/** An upload id: letters, digits, `_` and `-`, as the computer requires. */
const uploadId = (): string => newId('rpc')

function isHead(value: unknown): value is StreamHead {
  return isObject(value) && Number.isSafeInteger(value.epoch) && Number.isSafeInteger(value.seq)
}

type ItemsListener = (items: ChatItem[], state?: ThreadDisplayState) => void

/** Saved copies of this many recent threads are read into memory once the lists arrive. */
const WARM_THREADS = 8
/** Shared thread streams only: on a direct path, this many recent threads are brought up to date in the background. */
export const PREFETCH_THREADS = 3
/** When to look for a direct path again, after the lists arrive over the relay. */
const PREFETCH_CHECKS_MS = [5_000, 15_000]
const PREFETCH_TIMEOUT_MS = 10_000
/** A thread is read ahead at most this often. */
const READ_AHEAD_EVERY_MS = 3 * 60_000

/** The longest an open waits for the phone's storage before asking the computer instead. */
const SAVED_READ_TIMEOUT_MS = 400
/** How long after the last change a followed thread is saved. */
export const THREAD_SAVE_DELAY_MS = 1_000
/** Codes that mean the thread is gone from the computer, so its saved copy is too. */
const GONE = new Set(['not_found', 'thread_not_found', 'stream_unknown'])
/** Waits before each quiet retry of an open the computer turned away for now (`rate_limited`); the last one repeats. */
export const CATCH_UP_RETRY_MS = [1_000, 3_000, 10_000, 30_000]
/** An on-screen thread whose stream ended opens again at most this many times a window, then says it stopped updating. */
export const REOPENS_PER_WINDOW = 3
export const REOPEN_WINDOW_MS = 60_000
/** The most a reply sent in parts (`reply.page`) may be: what the computer holds for one caller. */
const PAGED_REPLY_MAX_BYTES = 32 * 1024 * 1024

/** Standard base64, as `reply.page` sends it. */
function fromBase64(text: string): Uint8Array {
  return fromB64url(text.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''))
}

/**
 * A reply as the computer meant it. One too large for an RPC reply comes as `{ paged: { id, bytes, pages, sha256 } }`;
 * its parts are fetched with `reply.page` and checked against the length and the hash. A failure throws.
 */
export async function wholeReply(leaf: Pick<SessionLink, 'rpc'>, method: string, reply: unknown): Promise<unknown> {
  if (!isObject(reply) || !isObject(reply.paged)) return reply
  const { id, bytes, pages, sha256: hash } = reply.paged
  if (
    typeof id !== 'string' ||
    typeof hash !== 'string' ||
    !/^[0-9a-f]{64}$/.test(hash) ||
    !Number.isSafeInteger(bytes) ||
    (bytes as number) < 1 ||
    (bytes as number) > PAGED_REPLY_MAX_BYTES ||
    !Number.isSafeInteger(pages) ||
    (pages as number) < 1 ||
    (pages as number) > 4096
  )
    badAnswer(method)
  const whole = new Uint8Array(bytes as number)
  let received = 0
  for (let index = 0; index < (pages as number); index++) {
    const part = await leaf.rpc('reply.page', { id, index })
    if (!isObject(part) || part.index !== index || typeof part.data !== 'string') badAnswer(method)
    const data = fromBase64(part.data)
    if (received + data.length > whole.length) badAnswer(method)
    whole.set(data, received)
    received += data.length
  }
  const expected = new Uint8Array((hash.match(/../g) ?? []).map((pair) => parseInt(pair, 16)))
  if (received !== whole.length || !equalBytes(sha256(whole), expected)) badAnswer(method)
  try {
    return JSON.parse(fromUtf8(whole))
  } catch {
    return badAnswer(method)
  }
}

const atOrBefore = (record: { epoch: number; seq: number }, head: StreamHead) =>
  record.epoch < head.epoch || (record.epoch === head.epoch && record.seq <= head.seq)
/** Live records held past a gap while the replay catches up; more than this reads the thread again. */
const EARLY_MAX_RECORDS = 1_000

/** An error's message as a clause inside a sentence: without its own closing full stop. */
function reason(error: unknown): string {
  const text = error instanceof Error ? error.message.trim() : ''
  return text.replace(/[.!?]+$/, '') || 'unknown error'
}

/** One thread's display stream, shared by every open view of that thread. */
class ThreadWatch {
  readonly projection: ThreadProjection
  /** Settles once the thread is current (its snapshot applied, or the resumed stream caught up), or given up. */
  readonly ready: Promise<void>
  private markReady!: () => void
  private readonly listeners = new Set<ItemsListener>()
  private stream?: string
  /** The last record applied; the projection's state is current through it. */
  private head?: StreamHead
  /** The saved copy the projection started from, until the stream confirms or replaces it. */
  private seed?: CachedThread
  private unsubscribe?: () => void
  private resyncing?: Promise<void>
  /** Records past a gap, by sequence: live ones can overtake the replay that fills it. */
  private early = new Map<number, StreamRecord>()
  /** The subscription finished its replay; a gap now means the computer skipped records. */
  private caught = false
  private saveTimer?: ReturnType<typeof setTimeout>
  private loadingEarlier?: Promise<void>
  private dirty = false
  private closed = false
  /** Streams lost with their path lately, the last one when, and the wait before following on again. */
  private losses = 0
  private lastLossAt = 0
  private refollowTimer?: ReturnType<typeof setTimeout>
  /** Question lists the stream sent (a delta or a snapshot), and pending-question reads started. */
  private questionRevision = 0
  private questionReads = 0
  /** Listeners may be shown the projection: a saved copy or a snapshot is in it. */
  private shown = false
  /** The computer turned the open away for now; it is tried again quietly. */
  private catchingUp = false
  private fromCache = false
  private accessError?: string
  /** Ends the wait before the next quiet retry: a reconnect, or leaving the thread. */
  private wake?: () => void
  /** When the stream was opened again lately, after it ended under the thread. */
  private reopens: number[] = []
  /** Capacity refusals in a row; the wait before the next try grows with it. A live subscription starts it again. */
  private capacityTries = 0
  /** A stream end that came while a recovery ran: handled once that recovery settles. */
  private missed?: { error: unknown }

  constructor(
    private readonly leaf: SessionLink,
    readonly threadId: string,
    private readonly cache?: ThreadCacheScope,
    /** Gets the notes the stream carries besides the transcript, and when it (re)opens (`STREAM_OPENED`). */
    private readonly onNote?: (note: ThreadNote) => void,
    /**
     * The stream is this phone's own (`privateThreadStreams`), which the computer may drop at any time: a stream that
     * ends opens the thread again. A shared stream reads its snapshot again instead.
     */
    private readonly fresh = false,
    private readonly onAccessEnd?: () => void,
  ) {
    this.projection = new ThreadProjection(threadId)
    this.ready = new Promise<void>((resolve) => (this.markReady = resolve))
  }

  get size(): number {
    return this.listeners.size
  }

  /** Starts from a saved copy, so listeners see it before the computer answers. */
  restore(entry: CachedThread): boolean {
    if (!this.projection.restore(entry.state)) return false
    this.seed = entry
    this.stream = entry.stream
    this.head = { ...entry.head }
    this.shown = true
    this.fromCache = true
    return true
  }

  /**
   * Opens the thread. A capacity refusal (`rate_limited`) keeps what shows, marks it catching up and tries again after
   * {@link CATCH_UP_RETRY_MS}, at once on a reconnect, until it opens or the thread is left. Other errors throw.
   */
  start(): Promise<void> {
    return this.openQuietly(false)
  }

  private async openQuietly(reopen: boolean): Promise<void> {
    while (!this.closed) {
      try {
        // Catching up ends once the live subscription caught up, which the computer may still refuse for room.
        await this.open(reopen)
        return
      } catch (raw) {
        if (this.closed) return
        const read = raw instanceof StreamReadFailed
        const error = read ? raw.failure : raw
        if (isCapacity(error)) {
          await this.backOff()
          continue
        }
        // The computer or its path is out of reach for now: keep what shows and try again quietly, also on Retry.
        if (isTransient(error)) {
          await this.backOff(false)
          continue
        }
        // The first snapshot of a stream the computer no longer serves this phone: open again, within the budget.
        if (read && this.fresh && isBareForbidden(error) && this.spendReopen()) {
          reopen = true
          continue
        }
        // A final error: nothing is catching up any more.
        this.setCatchingUp(false)
        throw error
      }
    }
  }

  /**
   * The computer has no room for this stream now: make room (it may still hold streams of threads this phone left),
   * show the thread as catching up, and wait {@link CATCH_UP_RETRY_MS} before the next try.
   */
  private async backOff(capacity = true): Promise<void> {
    if (capacity) {
      void Promise.resolve()
        .then(() => (this.leaf as { releaseHeldThreads?(): unknown }).releaseHeldThreads?.())
        .catch(() => undefined)
    }
    this.setCatchingUp(true)
    const tries = this.capacityTries++
    await this.retryWait(CATCH_UP_RETRY_MS[Math.min(tries, CATCH_UP_RETRY_MS.length - 1)]!)
  }

  /** Counts one reopen of the stream; false once {@link REOPENS_PER_WINDOW} were spent in the window. */
  private spendReopen(): boolean {
    const now = Date.now()
    this.reopens = this.reopens.filter((at) => now - at < REOPEN_WINDOW_MS)
    if (this.reopens.length >= REOPENS_PER_WINDOW) return false
    this.reopens.push(now)
    return true
  }

  /** Ends the wait before the next quiet retry now (the person tapped Retry). */
  retryNow(): void {
    this.wake?.()
  }

  /** Resolves after `ms` (also while the link is still connecting), at once when it opens again, or when the thread is left. */
  private retryWait(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const done = () => {
        clearTimeout(timer)
        stop()
        if (this.wake === done) this.wake = undefined
        resolve()
      }
      const stop = this.leaf.onStateChange((state) => {
        if (state === 'open') done()
      })
      this.wake = done
      // Always bounded: a link that stays `connecting` must not hold the retry forever.
      timer = setTimeout(done, ms)
    })
  }

  private setCatchingUp(value: boolean): void {
    if (this.catchingUp === value) return
    this.catchingUp = value
    this.emit()
  }

  /**
   * `bridge.thread.open`, then follows on from the saved copy (or, on a reopen, from what shows) when the computer's
   * stream continues it, or reads the snapshot.
   */
  private async open(reopen = false): Promise<void> {
    let opened: unknown
    try {
      opened = await this.leaf.rpc('bridge.thread.open', { threadId: this.threadId })
      markThreadOpen(this.threadId, 'open')
    } catch (error) {
      if (!this.closed && error instanceof NetError && GONE.has(error.code)) this.cache?.remove(this.threadId)
      throw error
    }
    if (this.closed) return
    if (!isObject(opened) || !isObject(opened.descriptor) || typeof opened.descriptor.id !== 'string' || !opened.descriptor.id)
      badAnswer('bridge.thread.open')
    const stream = opened.descriptor.id as string
    const head = isHead(opened.head) ? opened.head : undefined
    const seed = reopen && this.stream && this.head ? { stream: this.stream } : this.seed
    this.seed = undefined
    // The saved copy is current through its position. Follow on from there unless the computer
    // started a new generation of the stream (it restarted) or holds fewer records than the copy.
    if (seed && seed.stream === stream && this.head && (!head || (head.epoch === this.head.epoch && head.seq >= this.head.seq))) {
      this.stream = stream
      this.follow(this.head, true)
      this.onNote?.({ type: STREAM_OPENED })
      void this.readQuestions()
      return
    }
    this.stream = stream
    try {
      await this.load()
    } catch (error) {
      throw new StreamReadFailed(error)
    }
  }

  /** Adds a listener; it is called at once when there is something to show (a saved copy, a snapshot, catching up). */
  add(listener: ItemsListener): void {
    if (this.accessError) {
      listener([], { questions: [], accessError: this.accessError })
      return
    }
    this.listeners.add(listener)
    if (this.shown || this.catchingUp) listener(this.projection.items(), this.displayState())
  }

  private displayState() {
    const state = this.projection.state()
    return { ...state, ...(this.catchingUp ? { catchingUp: true, retry: () => this.retryNow() } : {}), ...(this.fromCache ? { fromCache: true } : {}) }
  }

  remove(listener: ItemsListener): void {
    this.listeners.delete(listener)
  }

  emit(): void {
    const items = this.projection.items()
    const state = this.displayState()
    for (const listener of this.listeners) listener(items, state)
  }

  /**
   * The thread can no longer be followed: what was saved stays as it was, and the copy on screen stops
   * showing a running turn it cannot confirm, then says why.
   */
  giveUp(text: string): void {
    this.markReady()
    this.setCatchingUp(false)
    this.save()
    this.projection.stopRun()
    this.report(text)
  }

  withdraw(error: unknown): void {
    if (this.closed) return
    this.dirty = false
    this.cache?.remove(this.threadId)
    this.accessError = reason(error)
    this.onAccessEnd?.()
    for (const listener of [...this.listeners]) listener([], { questions: [], accessError: this.accessError })
    this.close()
  }

  /** Shows a phone-only error line, for example when the thread could not be read. */
  report(text: string): void {
    this.projection.addLocal({ id: `local-${newId('rpc')}`, role: 'system', text, createdAt: Date.now(), status: 'error' })
    this.emit()
  }

  close(): void {
    if (this.closed) return
    this.save()
    this.closed = true
    clearTimeout(this.refollowTimer)
    this.refollowTimer = undefined
    this.wake?.()
    this.markReady()
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.listeners.clear()
    // The transport counts the thread as on screen from the start of its open until now.
    try {
      ;(this.leaf as { threadLeft?(threadId: string): unknown }).threadLeft?.(this.threadId)
    } catch {
      // Only a hint to the link.
    }
  }

  /** Reads the snapshot, then follows the stream from the snapshot's end. */
  private async load(): Promise<void> {
    const stream = this.stream!
    const snapshot = await this.leaf.snapshot(stream)
    if (this.closed) return
    if (!isHead(snapshot.target)) badAnswer('snapshot.get')
    // A saved copy on screen is replaced in one step: the snapshot's end record swaps every message.
    markThreadOpen(this.threadId, 'firstRecord', 'computer')
    const changed = this.projection.apply(snapshot.records)
    this.questionRevision += 1
    markThreadOpen(this.threadId, 'caughtUp')
    this.head = { epoch: snapshot.target.epoch, seq: snapshot.target.seq }
    this.changed()
    const first = !this.shown
    this.shown = true
    const restored = this.fromCache
    this.fromCache = false
    if (changed || first || restored) this.emit()
    // A listener may have left the thread in the emit (the Actions panel's first-message check does).
    if (this.closed) return
    this.markReady()
    this.follow(this.head, false)
    this.onNote?.({ type: STREAM_OPENED })
  }

  private follow(after: StreamHead, resumed: boolean): void {
    if (this.closed) return
    const stream = this.stream!
    this.early.clear()
    this.caught = false
    this.unsubscribe = this.leaf.subscribe(stream, after, {
      records: (records) => this.receive(records),
      delta: (data) => {
        if (isObject(data) && data.type === 'questions.updated') this.questionRevision += 1
        if (this.projection.applyDelta(data)) this.emit()
        else if (this.onNote && isObject(data) && data.threadId === this.threadId && typeof data.type === 'string') this.onNote({ type: data.type, data: data.data })
      },
      caughtUp: () => {
        this.caught = true
        this.capacityTries = 0
        markThreadOpen(this.threadId, 'caughtUp')
        // A gap the replay did not fill: records are missing, so the state cannot follow on.
        if (this.early.size) return this.resync()
        const changed = this.fromCache || this.catchingUp
        this.fromCache = false
        this.catchingUp = false
        if (changed) this.emit()
        if (resumed) this.markReady()
      },
      snapshotRequired: () => this.resync(),
      ended: (error) => {
        this.unsubscribe = undefined
        if (this.closed || this.leaf.state !== 'open') return
        // Only this stream's path went away (for example the relay leg retired after a direct path took over) while
        // the computer is still connected: follow on from the last record on the current path, with nothing shown.
        if (this.head && isPathLoss(error)) return this.pathLost(error)
        // A shared stream reads its snapshot again.
        if (!this.fresh) return this.resync()
        // A refusal by the computer's policy is final; any other end opens the thread again.
        if (isThreadAccessError(error) && !isBareForbidden(error)) return this.withdraw(error)
        this.reopen(error)
      },
    })
  }

  /**
   * A stream lost with its path follows on at once a few times, then after a growing wait; a stream that keeps
   * being lost says the thread stopped updating. The count starts again once the stream ran for a while.
   */
  private pathLost(error: Error): void {
    const now = Date.now()
    if (now - this.lastLossAt > PATH_HEALTHY_MS) this.losses = 0
    this.lastLossAt = now
    this.losses += 1
    if (this.losses <= PATH_QUICK_FOLLOWS) return this.refollow()
    const slow = this.losses - PATH_QUICK_FOLLOWS
    if (slow > PATH_SLOW_FOLLOWS) {
      return this.giveUp(`This thread stopped updating: ${reason(error)}. Open it again to reload.`)
    }
    clearTimeout(this.refollowTimer)
    this.refollowTimer = setTimeout(() => {
      this.refollowTimer = undefined
      this.refollow()
    }, PATH_RETRY_MS * 2 ** (slow - 1))
  }

  /** Follows the stream again from the last applied record; a stream that cannot be followed reads the thread again. */
  private refollow(): void {
    if (this.closed || this.resyncing || this.unsubscribe || this.leaf.state !== 'open') return
    try {
      // Resumed: a watch still waiting to be ready (a restored copy lost before it caught up) gets ready on catch-up.
      this.follow(this.head!, true)
      // What the stream carries changed meanwhile unseen (background work, for one): whoever follows reads it again.
      this.onNote?.({ type: STREAM_OPENED })
      // A question asked meanwhile came only as a live delta on the lost stream: read the pending ones again.
      void this.readQuestions()
    } catch {
      this.resync()
    }
  }

  /** Applies records in stream order, exactly once; a record the stream skipped reads the thread again. */
  private receive(records: StreamRecord[]): void {
    if (records.length) markThreadOpen(this.threadId, 'firstRecord')
    let head = this.head!
    const ready: StreamRecord[] = []
    for (const record of records) {
      if (atOrBefore(record, head) || this.early.has(record.seq)) continue
      // A new generation (the computer restarted) cannot follow on from this one.
      if (record.epoch !== head.epoch) return this.resync()
      if (record.seq !== head.seq + 1) {
        this.early.set(record.seq, record)
        continue
      }
      ready.push(record)
      head = { epoch: record.epoch, seq: record.seq }
      for (let next = this.early.get(head.seq + 1); next; next = this.early.get(head.seq + 1)) {
        this.early.delete(next.seq)
        ready.push(next)
        head = { epoch: next.epoch, seq: next.seq }
      }
    }
    if (ready.length) {
      // A snapshot the stream sends carries the question list too.
      if (ready.some((record) => record.envelope.type === 'thread.snapshot.end')) this.questionRevision += 1
      const changed = this.projection.apply(ready)
      this.head = head
      this.changed()
      if (changed) this.emit()
    }
    if (this.early.size && (this.caught || this.early.size > EARLY_MAX_RECORDS)) this.resync()
  }

  /** Drops an answered request at once: a read that began before cannot bring it back. */
  settle(requestId: string): void {
    this.questionReads += 1
    this.projection.setQuestions(this.projection.questions.filter((entry) => entry.requestId !== requestId))
    this.emit()
  }

  /** Reads the pending questions again (a resumed thread missed the snapshot that carries them); the latest read wins. */
  async readQuestions(): Promise<void> {
    // The answer must not undo a newer list: one the stream sent while the read was on its way wins, and so does a
    // read started later.
    const revision = this.questionRevision
    const read = ++this.questionReads
    try {
      const value = await this.leaf.rpc('orchestrator.pendingQuestions', { threadId: this.threadId })
      const pending = isObject(value) ? pendingQuestionsOf(value.pending, this.threadId) : undefined
      if (!pending || this.closed || this.questionRevision !== revision || this.questionReads !== read) return
      this.projection.setQuestions(pending)
      this.emit()
    } catch {
      // Older computers refuse; the live questions delta still arrives.
    }
  }

  private resync(attempt = 0): void {
    if (this.closed || this.resyncing) return
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.early.clear()
    let next: (() => void) | undefined
    this.recovering(
      this.load().catch((error: unknown) => {
        if (this.closed) return
        // A read lost with its path while the computer stays connected is read again on the current path.
        if (isPathLoss(error) && this.leaf.state === 'open' && attempt < PATH_LOSS_RETRIES) {
          next = () => this.resync(attempt + 1)
          return
        }
        // This phone's stream the computer dropped or has no room for: open the thread again.
        if (this.fresh && (isCapacity(error) || isBareForbidden(error))) {
          next = () => this.reopen(error)
          return
        }
        if (isThreadAccessError(error)) this.withdraw(error)
        else this.giveUp(`This thread stopped updating: ${reason(error)}. Open it again to reload.`)
      }),
      () => next?.(),
    )
  }

  /**
   * The stream ended under the thread: open the thread again (`bridge.thread.open`), which the computer answers with a
   * replay or a snapshot. A capacity refusal waits as an open's does and costs nothing; other ends may reopen at most
   * {@link REOPENS_PER_WINDOW} times a window, then the thread says it stopped updating.
   */
  private reopen(error?: unknown): void {
    if (this.closed) return
    if (this.resyncing) {
      this.missed = { error }
      return
    }
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.early.clear()
    const capacity = isCapacity(error)
    if (!capacity && !this.spendReopen()) {
      if (isThreadAccessError(error) && !isBareForbidden(error)) return this.withdraw(error)
      return this.giveUp(`This thread stopped updating: ${reason(error)}. Open it again to reload.`)
    }
    this.recovering(
      (async () => {
        if (capacity) await this.backOff()
        await this.openQuietly(true)
      })().catch((failure: unknown) => {
        if (this.closed) return
        if (isThreadAccessError(failure)) this.withdraw(failure)
        else this.giveUp(`This thread stopped updating: ${reason(failure)}. Open it again to reload.`)
      }),
    )
  }

  /** Marks a recovery in flight; once it settles, runs `then` and a stream end that came meanwhile. */
  private recovering(work: Promise<void>, then?: () => void): void {
    const running = work.finally(() => {
      if (this.resyncing === running) this.resyncing = undefined
      then?.()
      const missed = this.missed
      this.missed = undefined
      if (missed && !this.resyncing) this.reopen(missed.error)
    })
    this.resyncing = running
  }

  /**
   * Reads the page of messages before the oldest one the phone has, and puts it in front. One read at a time; a page
   * that arrives after a new snapshot moved the start is dropped. Resolves once the page is shown. `limit` asks for a
   * bigger page (finding a quoted message far back); without it the computer sends its default.
   */
  loadEarlier(options: { limit?: number } = {}): Promise<void> {
    if (this.loadingEarlier) return this.loadingEarlier
    const before = this.projection.earlierBefore
    if (!before || this.closed) return Promise.resolve()
    const loading = (async () => {
      let page: unknown
      try {
        page = await wholeReply(this.leaf, 'thread.messages', await this.leaf.rpc('thread.messages', { threadId: this.threadId, before, ...(options.limit ? { limit: options.limit } : {}) }))
      } catch (error) {
        // A computer that predates paged reads refuses the method: say where the messages are.
        if (error instanceof NetError && (error.code === 'forbidden' || error.code === 'unknown_method' || error.code === 'not_found'))
          throw new Error('This computer cannot send older messages to the phone yet. Update Mousse on it, or read them there.')
        throw error
      }
      if (this.closed || !this.projection.prependEarlier(before, page)) return
      this.changed()
      this.emit()
    })()
    this.loadingEarlier = loading
    return loading.finally(() => {
      if (this.loadingEarlier === loading) this.loadingEarlier = undefined
    })
  }

  /** The records moved the state on: save it soon. */
  private changed(): void {
    if (!this.cache || this.closed) return
    this.dirty = true
    if (this.saveTimer !== undefined) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined
      this.save()
    }, THREAD_SAVE_DELAY_MS)
  }

  private save(): void {
    clearTimeout(this.saveTimer)
    this.saveTimer = undefined
    // Half a snapshot is not a state the stream can resume from; the snapshot's end saves again.
    if (!this.dirty || !this.cache || !this.stream || !this.head || this.projection.midSnapshot) return
    this.dirty = false
    this.cache.write(this.threadId, { stream: this.stream, head: { ...this.head }, state: this.projection.settled(), savedAt: Date.now() })
  }
}

/** Times a thread read lost with its path is tried again before the thread says it stopped updating. */
const PATH_LOSS_RETRIES = 2
/** Streams lost with their path that follow on at once, then after a wait doubling from `PATH_RETRY_MS`. */
const PATH_QUICK_FOLLOWS = 2
const PATH_SLOW_FOLLOWS = 3
export const PATH_RETRY_MS = 1_000
/** A stream that ran this long since its last loss starts the count again. */
export const PATH_HEALTHY_MS = 30_000

/**
 * A `forbidden` the computer gave a reason for (`blocked`, `setting_off`, ...): its policy, which a reopen won't change.
 * A routed refusal names its code as the reason when it gives none of its own.
 */
function isPolicyRefusal(error: unknown): boolean {
  return error instanceof NetError && error.code === 'forbidden' && !!error.reason && error.reason !== 'forbidden'
}

/** A `forbidden` with no policy behind it: the computer no longer serves this stream to this phone. */
function isBareForbidden(error: unknown): boolean {
  return error instanceof NetError && error.code === 'forbidden' && !isPolicyRefusal(error)
}

/** The computer or the path to it did not answer in time; worth a quiet retry. */
function isTransient(error: unknown): boolean {
  return error instanceof NetError && (error.code === 'deadline_exceeded' || error.code === 'peer_offline' || error.code === 'route_unreachable')
}

const THREAD_ACCESS_ERRORS = new Set(['forbidden', 'revoked', 'not_member', 'not_enrolled', 'disabled', 'not_found', 'thread_not_found'])

/** A refusal on the thread itself, after stream recovery has had its chance. */
function isThreadAccessError(error: unknown): boolean {
  return error instanceof NetError && THREAD_ACCESS_ERRORS.has(error.code)
}

/** The computer has no room for another stream now (`rate_limited`). */
function isCapacity(error: unknown): boolean {
  return error instanceof NetError && error.code === 'rate_limited'
}

/** A thread's open failed reading the stream it was given, not on `bridge.thread.open` itself. */
class StreamReadFailed extends Error {
  constructor(readonly failure: unknown) {
    super(failure instanceof Error ? failure.message : 'The thread could not be read.')
  }
}

/** The stream or read was lost with the path it ran on (`peer_offline`), not refused by the computer. */
function isPathLoss(error: unknown): boolean {
  return error instanceof NetError && error.code === 'peer_offline'
}

interface WatchEntry {
  watch: ThreadWatch
  /** Until the watch can take listeners: reading the saved copy, or the first snapshot. */
  opening?: Promise<unknown>
  /** The watch started from a saved copy. */
  restored: boolean
  /** Views holding the thread, counted from the start of their open. */
  holders: number
}

export interface RealSessionOptions {
  nodeId: string
  leaf: SessionLink
  /** Called once when the session closes, for example to stop registration renewal. */
  onClose?: () => void
  /** Why the session closed; asked once, before state listeners learn of the close. */
  endReason?: (error?: Error) => SessionEndReason
  /** Saved thread contents for this account and computer; without it every thread opens from the computer. */
  threadCache?: ThreadCacheScope
  /** Saved bot chats for this account and computer; without it every bot chat opens from the computer. */
  botChatCache?: BotChatCacheScope
  /**
   * A thread's stream is this phone's own (an engine link's `routed.stream.open`), which carries what the thread runs
   * in the background as it changes; otherwise that is read again every few seconds.
   */
  privateThreadStreams?: boolean
  /**
   * The link carries routed calls (an engine link): a Stop's `ok` says whether anything was running or waiting, so
   * `ok: false` needs no second look. An older computer's bridge also answers `ok: false` to a Stop it refused.
   */
  routedStop?: boolean
}

/** The desktop's default name for a new thread (mousse/src/shared/threadTitle.ts). */
export const DEFAULT_THREAD_NAME = 'New Thread'

export class RealComputerSession implements ComputerSession {
  readonly nodeId: string
  readonly speech: ComputerSpeech
  readonly bots: ComputerBots
  readonly threadMenu: ThreadActions
  readonly secretRequests: SessionSecretRequests
  readonly terminals: ThreadTerminals
  readonly files: ThreadFiles
  readonly panels: SessionThreadPanels
  readonly quickActions: QuickActionsApi
  readonly usageLimits: UsageLimitsApi
  readonly background: ThreadBackgroundApi
  private readonly leaf: SessionLink
  /** Follows an open thread's stream notes; returns the stop. */
  private followNotes(threadId: string, listener: (note: ThreadNote) => void): () => void {
    let listeners = this.noteListeners.get(threadId)
    if (!listeners) this.noteListeners.set(threadId, (listeners = new Set()))
    listeners.add(listener)
    return () => {
      listeners!.delete(listener)
      if (!listeners!.size && this.noteListeners.get(threadId) === listeners) this.noteListeners.delete(threadId)
    }
  }

  /** Who listens to each thread's stream notes (ThreadWatch `onNote`). */
  private readonly noteListeners = new Map<string, Set<(note: ThreadNote) => void>>()
  private readonly watches = new Map<string, WatchEntry>()
  private readonly threadAccessListeners = new Set<(threadId: string) => void>()
  /** What a thread message here may carry besides pictures, read once from `net.info`. */
  private filesInfo?: Promise<ThreadFilesSupport>
  /** Runs this phone started, by thread: the `orchestrator.send` RPC id that `orchestrator.abort` and `orchestrator.steer` name. */
  private readonly runs = new Map<string, string>()
  /** {@link RealSessionOptions.routedStop}. */
  private readonly routedStop: boolean
  /** The computer does not let a phone call `queue.edit` (Mousse before it was exposed to devices). */
  private queueEditRefused = false
  private ended?: SessionEndReason
  private endedWith?: string
  private endedCode?: string
  private lists?: ListsWatch
  private botAccessOff = false
  private readonly cache?: ThreadCacheScope
  private warmed = false
  /** {@link RealSessionOptions.privateThreadStreams}. */
  private readonly privateStreams: boolean
  private prefetching = false
  /** When each thread was last read ahead, ms. */
  private readonly readAheadAt = new Map<string, number>()
  private prefetchChecks = 0
  private prefetchTimer?: ReturnType<typeof setTimeout>
  private prefetchList: ListThread[] = []

  constructor(options: RealSessionOptions) {
    this.nodeId = options.nodeId
    this.leaf = options.leaf
    this.routedStop = options.routedStop === true
    this.cache = options.threadCache
    this.privateStreams = options.privateThreadStreams === true
    this.speech = new LeafComputerSpeech((method, params, rpcOptions) => this.leaf.rpc(method, params, rpcOptions))
    this.bots = new SessionBots(
      (method, params, rpcOptions) => this.leaf.rpc(method, params, rpcOptions),
      options.botChatCache,
      (stream) => this.leaf.snapshot(stream),
      // A call's result by its id, without its params (`/secform`'s lost answers): a link without it can't tell.
      (id, method) => (this.leaf.rpcResult ? this.leaf.rpcResult(id, method) : Promise.reject(new NetError('outcome_uncertain'))),
      // A message's files to a bot go as one send on the bulk lane where the link has it (`bots.send.open`).
      this.leaf.sendStaged ? (values, open, one, onProgress) => this.leaf.sendStaged!(values, open, one, onProgress) : undefined,
      // A bot's file read for the person goes as one stream on the bulk lane where the link has it (`mousse.blob`).
      this.leaf.readBotFile ? (botId, path, maxBytes, readOptions) => this.leaf.readBotFile!(botId, path, maxBytes, readOptions) : undefined,
      // A bot's browser's pictures come on a view stream of their own (`mousse.botview`) where the link has one.
      this.leaf.openBotView ? (botId, watchId, handlers) => this.leaf.openBotView!(botId, watchId, handlers) : undefined,
    )
    this.secretRequests = new SessionSecretRequests(
      (method, params, rpcOptions) => this.leaf.rpc(method, params, rpcOptions),
      this.leaf.rpcResult ? (id, method) => this.leaf.rpcResult!(id, method) : undefined,
      (threadId, listener) => this.followNotes(threadId, listener),
    )
    this.threadMenu = new SessionThreadActions((method, params, rpcOptions) => this.leaf.rpc(method, params, rpcOptions))
    this.terminals = new SessionTerminals(this.leaf)
    this.files = new SessionFiles(this.leaf)
    this.panels = new SessionThreadPanels(this.leaf)
    // The phone method's reply may come in pages, put together here.
    this.quickActions = new SessionQuickActions(this.leaf, async (method, params) => wholeReply(this.leaf, method, await this.leaf.rpc(method, params)))
    this.usageLimits = new SessionUsageLimits(
      (method, params) => this.leaf.rpc(method, params),
      async (method, params) => wholeReply(this.leaf, method, await this.leaf.rpc(method, params)),
    )
    this.background = new SessionBackground(this.leaf, {
      live: options.privateThreadStreams === true,
      notes: (threadId, listener) => this.followNotes(threadId, listener),
    })
    const stopAccess = this.leaf.onAccessChange?.((mine) => {
      this.panels.invalidateAccess()
      this.botAccessOff = isObject(mine) && mine.bots === 'off'
      const saved = this.bots.saved
      if (this.botAccessOff && saved) void saved.refused(saved.begin())
      this.lists?.refreshBotAccess(this.botAccessOff)
    })
    const decide = (error?: Error) => {
      this.ended ??= options.endReason?.(error) ?? 'ended'
      this.endedWith ??= shortMessage(error)
      if (this.endedCode === undefined && error instanceof NetError) this.endedCode = error.code
    }
    // State listeners run before close listeners, so the reason is set on the closing state change.
    this.leaf.onStateChange((state) => {
      if (state === 'closed') decide(this.leaf.closeReason)
    })
    this.leaf.onClose(() => {
      stopAccess?.()
      this.lists?.close()
      clearTimeout(this.prefetchTimer)
      for (const entry of this.watches.values()) entry.watch.close()
      this.watches.clear()
      options.onClose?.()
    })
  }

  state(): SessionState {
    return this.leaf.state
  }

  onStateChange(listener: (state: SessionState) => void): () => void {
    return this.leaf.onStateChange(listener)
  }

  onThreadAccessEnd(listener: (threadId: string) => void): () => void {
    this.threadAccessListeners.add(listener)
    return () => { this.threadAccessListeners.delete(listener) }
  }

  endReason(): SessionEndReason | undefined {
    return this.ended
  }

  endMessage(): string | undefined {
    return this.endedWith
  }

  endCode(): string | undefined {
    return this.endedCode
  }

  async listProjects(): Promise<Project[]> {
    const value = await this.leaf.rpc('projects.list', {})
    if (!isObject(value) || !Array.isArray(value.projects)) return badAnswer('projects.list')
    return value.projects.map(project).filter((entry): entry is Project => !!entry)
  }

  async projectIcon(projectId: string): Promise<string | null> {
    try {
      const value = await this.leaf.rpc('projects.icon', { projectId })
      const url = isObject(value) && isObject(value.icon) ? value.icon.dataUrl : undefined
      // Only a picture: an <img> shows it, and nothing else of the answer is used.
      return typeof url === 'string' && /^data:image\/(png|jpeg|gif|webp|svg\+xml|x-icon|vnd\.microsoft\.icon);base64,/i.test(url) && url.length < 1_500_000 ? url : null
    } catch {
      return null
    }
  }

  async listThreads(filter: { projectId?: string; query?: string } = {}): Promise<ThreadSummary[]> {
    const listParams = filter.projectId ? { projectId: filter.projectId } : {}
    const query = filter.query?.trim()
    if (!query) {
      const threads = threadsOf(await this.leaf.rpc('threads.list', listParams), 'threads.list')
      return threads.sort((a, b) => b.updatedAt - a.updatedAt)
    }
    const [found, listed] = await Promise.all([
      this.leaf.rpc('threads.search', { query, limit: SEARCH_LIMIT }),
      this.leaf.rpc('threads.list', listParams),
    ])
    if (!isObject(found) || !Array.isArray(found.results)) return badAnswer('threads.search')
    const byId = new Map(threadsOf(listed, 'threads.list').map((thread) => [thread.id, thread]))
    const out: ThreadSummary[] = []
    const seen = new Set<string>()
    for (const result of found.results) {
      if (!isObject(result) || typeof result.threadId !== 'string' || seen.has(result.threadId)) continue
      const thread = byId.get(result.threadId)
      if (!thread) continue
      seen.add(thread.id)
      out.push(thread)
    }
    return out
  }

  async projectBranches(projectId: string): Promise<ProjectBranches | null> {
    try {
      const reply = await routedCall(this.leaf, 'git.branches', { projectId })
      return projectBranches(reply)
    } catch {
      return null
    }
  }

  async createThread(input: { projectId: string; title?: string; worktreeEnabled?: boolean; baseBranch?: string; clientRequestId?: string }): Promise<ThreadSummary> {
    // The computer names a thread from its first message only while it has its default name, which is
    // exactly "New Thread": any other name counts as one the person chose and is kept.
    const name = input.title?.trim() || DEFAULT_THREAD_NAME
    const value = await this.leaf.rpc(
      'threads.create',
      { name, ...(input.projectId ? { projectId: input.projectId, ...(input.worktreeEnabled ? { worktreeEnabled: true, ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}) } : {}) } : {}) },
      { idem: input.clientRequestId ?? crypto.randomUUID() },
    )
    if (isObject(value) && value.kind === 'bridge.artifact.result.v1') {
      throw new NetError('upgrade_required', 'The computer created the thread, but your first message was not sent. Update Mousse on the computer before starting another thread from your phone.')
    }
    const thread = isObject(value) ? threadSummary(value.thread) : undefined
    if (!thread) return badAnswer('threads.create')
    return thread
  }

  async openProject(path: string): Promise<OpenProjectResult> {
    const value = await this.leaf.rpc('projects.open', { path }, { idem: crypto.randomUUID() })
    if (isObject(value) && value.ok === true) {
      const opened = project(value.project)
      if (opened) return { ok: true, project: opened }
    }
    const error = isObject(value) && typeof value.error === 'string' && value.error ? value.error : 'The computer did not open the folder.'
    return { ok: false, error }
  }

  /**
   * A thread saved on this phone shows at once, before the computer answers, and then follows the
   * stream from the saved position. Others wait for the computer's snapshot. A thread already open
   * or kept in memory calls `onItems` before this returns.
   */
  openThread(threadId: string, onItems: ItemsListener): ThreadOpening {
    const entry = this.watches.get(threadId) ?? this.watchThread(threadId)
    const { watch } = entry
    entry.holders += 1
    watch.add(onItems)
    let done = false
    // Leaving at any time, also during the open or its quiet retries, stops them once no view is left.
    const release = () => {
      if (done) return
      done = true
      watch.remove(onItems)
      entry.holders -= 1
      if (entry.holders === 0 && this.watches.get(threadId) === entry) {
        this.watches.delete(threadId)
        watch.close()
      }
    }
    const opened = (entry.opening ?? Promise.resolve()).then(
      () => release,
      (error: unknown) => {
        if (done) return release
        throw error
      },
    )
    return withRelease(opened, release)
  }

  /** Starts following a thread, from its saved copy when the phone has one. */
  private watchThread(threadId: string): WatchEntry {
    const watch = new ThreadWatch(
      this.leaf,
      threadId,
      this.cache,
      (note) => {
        for (const listener of [...(this.noteListeners.get(threadId) ?? [])]) listener(note)
      },
      this.privateStreams,
      () => {
        if (this.watches.get(threadId) === entry) this.watches.delete(threadId)
        this.notifyThreadAccessEnd(threadId)
      },
    )
    const entry: WatchEntry = { watch, restored: false, holders: 0 }
    this.watches.set(threadId, entry)
    const fail = (error: unknown) => {
      if (this.watches.get(threadId) === entry) this.watches.delete(threadId)
      if (isThreadAccessError(error)) return watch.withdraw(error)
      // A saved copy stays on screen with a note; without one the open itself fails.
      if (entry.restored && watch.size) watch.giveUp(`Could not update this thread: ${reason(error)}. Open it again to retry.`)
      watch.close()
    }
    const restore = (saved: CachedThread | undefined, from: 'memory' | 'saved'): boolean => {
      entry.restored = !!saved && watch.restore(saved)
      if (entry.restored) markThreadOpen(threadId, 'saved', from)
      if (entry.restored) watch.start().catch(fail)
      return entry.restored
    }
    // Memory first, without waiting, so a recent thread draws on the first frame.
    if (restore(this.cache?.peek(threadId), 'memory')) return entry
    const opening = this.savedCopy(threadId).then((saved) => (restore(saved, 'saved') ? undefined : watch.start()))
    entry.opening = opening
    opening.then(
      () => {
        if (entry.opening === opening) entry.opening = undefined
      },
      fail,
    )
    return entry
  }

  private notifyThreadAccessEnd(threadId: string): void {
    for (const listener of this.threadAccessListeners) listener(threadId)
  }

  private withdrawThreadOnSendRefusal(threadId: string, error: unknown): boolean {
    // Admission can refuse sending while still allowing reads. Only an explicit missing thread ends this grant.
    if (!(error instanceof NetError) || error.code !== 'thread_not_found' || this.leaf.state === 'closed') return false
    const entry = this.watches.get(threadId)
    if (entry) entry.watch.withdraw(error)
    else {
      this.cache?.remove(threadId)
      this.notifyThreadAccessEnd(threadId)
    }
    return true
  }

  /** The saved copy from the phone's storage, unless reading it takes longer than asking the computer would. */
  private savedCopy(threadId: string): Promise<CachedThread | undefined> {
    if (!this.cache) return Promise.resolve(undefined)
    let timer: ReturnType<typeof setTimeout> | undefined
    return Promise.race([
      this.cache.read(threadId).catch(() => undefined),
      new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), SAVED_READ_TIMEOUT_MS))),
    ]).finally(() => clearTimeout(timer))
  }

  async loadEarlier(threadId: string, options?: { limit?: number }): Promise<void> {
    await this.watches.get(threadId)?.watch.loadEarlier(options)
  }

  async send(threadId: string, text: string, options: SendOptions = {}): Promise<void> {
    const { signal } = options
    checkCancelled(signal)
    const content = text.trim()
    // Files alone are a message: the computer adds the line naming them.
    if (!content && !options.files?.length) throw new Error('Write a message first.')
    const chat = this.chatOf(threadId)
    if (chat) return this.sendChat(chat, content, options.clientRequestId, signal)
    if (this.runs.has(threadId)) throw new Error('A reply is already running in this thread.')
    const id = options.waitForAcceptance && options.clientRequestId ? options.clientRequestId : newId('rpc')
    this.runs.set(threadId, id)
    const idem = options.clientRequestId ?? crypto.randomUUID()
    let extras: Record<string, unknown>
    try {
      extras = await this.chatExtras(options, 'orchestrator.send', idem)
      checkCancelled(signal)
    } catch (error) {
      if (this.runs.get(threadId) === id) this.runs.delete(threadId)
      throw error
    }
    const call = this.leaf.rpc('orchestrator.send', { threadId, content, ...extras }, { id, idem, deadlineMs: SEND_DEADLINE_MS, signal })
    let early = true
    const settled = call.then(
      (value) => {
        checkCancelled(signal)
        // A turn the computer refused (for example, another turn holds the thread) answers with an error.
        if (!isObject(value) || typeof value.error !== 'string' || !value.error) {
          options.accepted?.(receiptOf(value))
          return
        }
        const refused = new Error(value.error)
        if (early) throw refused
        this.reportLate(threadId, refused)
      },
      (error: unknown) => {
        if (signal?.aborted || this.withdrawThreadOnSendRefusal(threadId, error)) throw error
        // A message with files gone after it went out: unless the computer refused it, it may have arrived.
        if (early) throw options.files?.length ? sendFailure(error) : error
        this.reportLate(threadId, error)
      },
    )
    void settled
      .catch(() => undefined)
      .finally(() => {
        if (this.runs.get(threadId) === id) this.runs.delete(threadId)
      })
    // Routed sends answer at admission, so a lost answer reaches the outbox. Older links can take the whole turn to
    // answer. Files on an engine link also wait for admission so a refusal reaches the composer.
    const untilAdmitted = (this.routedStop && options.waitForAcceptance) || (typeof this.leaf.stageValues === 'function' && !!options.files?.length)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await (untilAdmitted ? settled : Promise.race([settled, new Promise<void>((resolve) => (timer = setTimeout(resolve, SEND_EARLY_WINDOW_MS)))]))
    } finally {
      clearTimeout(timer)
      early = false
    }
  }

  resumePausedRun(threadId: string, runId: string): Promise<void> {
    return this.pauseAction('runs.resumeNow', threadId, runId, 'continue the run')
  }

  cancelPausedRun(threadId: string, runId: string): Promise<void> {
    return this.pauseAction('runs.cancelPause', threadId, runId, 'cancel the run')
  }

  /** Try now or Cancel on a run a usage limit paused, through the computer's routed rows (they answer nothing on success). */
  private async pauseAction(method: 'runs.resumeNow' | 'runs.cancelPause', threadId: string, runId: string, what: string): Promise<void> {
    try {
      const reply = await this.leaf.rpc(`routed.${method}`, { threadId, runId }, { idem: crypto.randomUUID() })
      if (isObject(reply) && reply.ok === false) {
        const error = isObject(reply.error) ? reply.error : {}
        throw new NetError(typeof error.code === 'string' ? error.code : 'internal', typeof error.message === 'string' ? error.message : '')
      }
    } catch (error) {
      throw new Error(pauseActionMessage(error, what))
    }
  }

  /** `net.info`'s answer to whether this computer takes a Stop of a named run; a failed read is asked again next time. */
  private namedStop?: Promise<boolean>

  /**
   * Whether this computer says its Stop takes the run the phone saw (`net.info`'s `stopRun`). A Stop waits at most
   * {@link NAMED_STOP_ASK_MS} for the answer, which is kept for the next one; one that can't be read counts as no.
   */
  private async takesNamedStop(): Promise<boolean> {
    const asked = (this.namedStop ??= this.leaf.rpc('net.info', {}, { deadlineMs: STOP_CHECK_DEADLINE_MS }).then((value) => isObject(value) && typeof value.stopRun === 'number' && value.stopRun >= 1))
    asked.catch(() => { if (this.namedStop === asked) this.namedStop = undefined })
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([asked, new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), NAMED_STOP_ASK_MS)))])
    } catch {
      return false
    } finally {
      clearTimeout(timer)
    }
  }

  async abort(threadId: string): Promise<void> {
    const chat = this.chatOf(threadId)
    if (chat) return this.stopChat(chat)
    // The computer stops whatever runs in the thread, whoever started it. `run` names this phone's send when there is
    // one; the routed Stop drops it, and an older computer's bridge wants an id there, so a turn from elsewhere gets a fresh one.
    const own = this.runs.get(threadId)
    // The run the phone saw (this phone's own send's too), so a Stop that arrives after it ended never ends one started
    // since: sent to a computer that says it takes it (`net.info`'s `stopRun`, or a snapshot that named the run). An older
    // computer's routed Stop takes it too, except for a run still being set up, which it refuses; its bridge takes none.
    const projection = this.watches.get(threadId)?.watch.projection
    const observed = projection?.runId
    const seen = observed && (projection.stopNamesRun || (this.routedStop && projection.phase !== 'queued') || (await this.takesNamedStop())) ? observed : undefined
    let value: unknown
    try {
      value = await this.leaf.rpc('orchestrator.abort', { threadId, run: own ?? newId('rpc'), ...(seen ? { runId: seen } : {}) }, { idem: crypto.randomUUID() })
    } catch (error) {
      // An older computer's bridge refuses with no reason both a Stop of another device's send and a phone without
      // the chat grant: say what to do in either case rather than show a bare refusal.
      if (!own && error instanceof NetError && error.code === 'forbidden' && !error.reason)
        throw new Error('The computer didn’t let this phone stop this reply. Stop it on the device that sent it, or in Mousse on the computer.')
      throw error
    }
    // A routed Stop's `ok: false` means nothing was running or waiting (the reply already ended), or that the thread
    // mirrors a native helper its runtime cannot stop on its own; the answer says which only on the computer, and a
    // status check would not tell them apart, so it is taken as final.
    if ((this.routedStop && !seen) || !isObject(value) || value.ok !== false) return
    // The run the phone saw had ended, or, from an older computer's bridge, it kept a turn it does not let other devices
    // end: ask whether a turn still runs (`running` covers one it is still setting up) rather than show it stopped.
    // One timer bounds the whole check: a lost path's retry and its wait for the path to come back have no limit of their own.
    const giveUp = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const status = await Promise.race([
      this.leaf.rpc('orchestrator.isTurnActive', { threadId }, { deadlineMs: STOP_CHECK_DEADLINE_MS, signal: giveUp.signal }).catch(() => undefined),
      new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), STOP_CHECK_DEADLINE_MS))),
    ]).finally(() => {
      clearTimeout(timer)
      giveUp.abort()
    })
    if (!isObject(status) || typeof status.active !== 'boolean')
      throw new Error('The computer didn’t confirm this reply stopped. Check it in Mousse on the computer.')
    if (status.active || status.running === true)
      throw new Error(seen ? 'That reply ended, and another one started before the Stop arrived. Tap Stop again to stop it.' : 'A reply is still running in this thread. Stop it in Mousse on the computer.')
  }

  async answerQuestions(threadId: string, requestId: string, answers: QuestionAnswers, options: AnswerCallOptions = {}): Promise<QuestionAnswerOutcome> {
    const { key, signal, notAfter } = options
    const value = await this.leaf.rpc('orchestrator.answerQuestions', { threadId, requestId, answers }, {
      idem: key ?? crypto.randomUUID(),
      ...(signal ? { signal } : {}),
      ...(notAfter !== undefined ? { notAfter } : {}),
    })
    if (!isObject(value) || typeof value.ok !== 'boolean') return badAnswer('orchestrator.answerQuestions')
    await this.settleQuestions(threadId, requestId)
    return answerOutcomeOf(value)
  }

  async dismissQuestions(threadId: string, requestId: string): Promise<boolean> {
    const value = await this.leaf.rpc('orchestrator.dismissQuestions', { threadId, requestId }, { idem: crypto.randomUUID() })
    if (!isObject(value) || typeof value.ok !== 'boolean') return badAnswer('orchestrator.dismissQuestions')
    await this.settleQuestions(threadId, requestId)
    return value.ok
  }

  async isTurnActive(threadId: string): Promise<boolean> {
    const chat = this.chatOf(threadId)
    if (chat) return chat.run?.state === 'running'
    const value = await this.leaf.rpc('orchestrator.isTurnActive', { threadId })
    if (!isObject(value) || typeof value.active !== 'boolean') return badAnswer('orchestrator.isTurnActive')
    return value.active
  }

  watchLists(handlers: ListsHandlers): () => void {
    if (!this.lists) {
      this.lists = new ListsWatch(this.leaf)
      if (this.botAccessOff) this.lists.refreshBotAccess(true)
      else this.lists.start()
      if (this.cache) this.lists.add({ lists: (lists) => this.prefetch(lists), state: () => undefined })
      const saved = this.bots.saved
      if (saved) {
        const lists = this.lists
        this.lists.add(new BotReadAhead(this.bots, saved, () => this.leaf.state === 'open').listener(() => lists.state, () => lists.current))
      }
    }
    return this.lists.add({ lists: handlers.lists, state: (state, error) => handlers.state?.(state, error) })
  }

  async composerOptions(scope: { threadId?: string; projectId?: string } = {}): Promise<ComposerOptions> {
    const params = scope.threadId ? { threadId: scope.threadId } : scope.projectId ? { projectId: scope.projectId } : {}
    return composerOptionsOf(await this.leaf.rpc('composer.options', params))
  }

  async getThread(threadId: string): Promise<ThreadDetails> {
    const value = await this.leaf.rpc('threads.get', { threadId })
    const thread = isObject(value) && isObject(value.thread) ? value.thread : undefined
    if (!thread || thread.id !== threadId) return badAnswer('threads.get')
    const model = choiceOf(thread.modelOverride)
    return {
      id: threadId,
      ...(typeof thread.projectId === 'string' && thread.projectId ? { projectId: thread.projectId } : {}),
      ...(model ? { model } : {}),
      ...(isPermissionMode(thread.permissionMode) ? { permissionMode: thread.permissionMode } : {}),
    }
  }

  /** `threads.setModel`: the choice as the computer stores it, with its level apart from the model id. */
  async setThreadModel(threadId: string, choice: ModelChoice): Promise<void> {
    const model = { instanceId: choice.instanceId, model: choice.model, ...(choice.effort ? { effort: choice.effort } : {}) }
    refusal(await this.leaf.rpc('threads.setModel', { threadId, model }, { idem: crypto.randomUUID() }))
  }

  /** The thread's access, as the desktop's `threads.setPermissionMode` (its param is `mode`). */
  async setThreadPermissionMode(threadId: string, mode: PermissionMode): Promise<void> {
    refusal(await this.leaf.rpc('threads.setPermissionMode', { threadId, mode }, { idem: crypto.randomUUID() }))
  }

  async steer(threadId: string, text: string, options: SteerOptions = {}): Promise<void | SteerQueued> {
    const content = text.trim()
    if (!content) throw new Error('Write the guidance first.')
    const run = this.runs.get(threadId)
    if (run) {
      const spoken = options.spoken && (await this.takesSpoken('orchestrator.steer')) ? { spoken: true } : {}
      const value = await this.leaf.rpc('orchestrator.steer', { threadId, run, text: content, ...spoken }, { idem: crypto.randomUUID() })
      if (isObject(value) && value.ok === true) return
    }
    // A turn this phone did not start: queue the text, then move it into that turn. A spoken steer stays spoken.
    const item = await this.enqueueItem(threadId, content, options.spoken ? { spoken: true } : {})
    if (!item) return
    try {
      await this.steerQueued(threadId, item)
    } catch (error) {
      // The message is queued either way: a reply that has not started its turn yet takes it once it runs (the phone
      // tries again quietly), and any other refusal leaves it to go after the reply. It is never also failed back.
      return { itemId: item, notReady: isSteerNotReady(error) }
    }
  }

  async enqueue(threadId: string, text: string, options: SendOptions = {}): Promise<string | void> {
    checkCancelled(options.signal)
    const content = text.trim()
    if (!content && !options.files?.length) throw new Error('Write a message first.')
    // Agent chats run one reply at a time and have no queue.
    const chat = this.chatOf(threadId)
    if (chat) return this.sendChat(chat, content, options.clientRequestId, options.signal)
    return this.enqueueItem(threadId, content, options)
  }

  threadFiles(): Promise<ThreadFilesSupport> {
    const reading = (this.filesInfo ??= (this.leaf.netInfo ? this.leaf.netInfo() : this.leaf.rpc('net.info', {})).then(
      (value) => threadFilesSupportOf(value, typeof this.leaf.stageValues === 'function'),
      (error: unknown) => {
        // A computer from before net.info refuses it: an older one, which takes pictures only. Any other failure says
        // nothing about the computer; it is asked again next time.
        if (error instanceof NetError && error.code === 'forbidden') return NO_THREAD_FILES
        if (this.filesInfo === reading) this.filesInfo = undefined
        throw error
      },
    ))
    return reading
  }

  async listQueue(threadId: string): Promise<QueuedMessage[]> {
    return queueOf(await this.leaf.rpc('queue.list', { threadId }), 'queue.list')
  }

  async removeQueued(threadId: string, itemId: string): Promise<void> {
    refusal(await this.leaf.rpc('queue.remove', { threadId, itemId }, { idem: crypto.randomUUID() }))
  }

  async reorderQueue(threadId: string, orderedIds: string[]): Promise<void> {
    refusal(await this.leaf.rpc('queue.reorder', { threadId, orderedIds }, { idem: crypto.randomUUID() }))
  }

  async editQueued(threadId: string, itemId: string, content: string, expectedContent?: string): Promise<QueueEditResult> {
    const text = content.trim()
    if (!text) throw new Error('Write a message first.')
    // Read the message with the queue's revision, so text changed elsewhere is not overwritten.
    const listed = await this.leaf.rpc('queue.list', { threadId })
    const items = queueOf(listed, 'queue.list')
    const revision = isObject(listed) && typeof listed.revision === 'string' ? listed.revision : undefined
    const current = items.find((item) => item.id === itemId)
    if (!current || current.state !== 'pending') throw new Error('This message already started or is no longer queued.')
    if (expectedContent !== undefined && current.content !== expectedContent) return { item: current, changed: true }
    if (current.content === text) return { item: current }
    if (!this.queueEditRefused) {
      try {
        const value = await this.leaf.rpc('queue.edit', { threadId, itemId, content: text, ...(revision ? { expectedRevision: revision } : {}) }, { idem: crypto.randomUUID() })
        refusal(value)
        return { item: (isObject(value) ? queued(value.item) : undefined) ?? { ...current, content: text } }
      } catch (error) {
        if (!(error instanceof NetError && error.code === 'forbidden')) throw error
        this.queueEditRefused = true
      }
    }
    return this.replaceQueued(threadId, current, text, items.map((item) => item.id))
  }

  /**
   * An edit on a computer that does not let a phone edit: the new text is queued, the old message
   * removed (the copy goes again if that fails, so nothing is lost or doubled) and the copy moved to
   * the old one's place.
   */
  private async replaceQueued(threadId: string, current: QueuedMessage, text: string, order: string[]): Promise<QueueEditResult> {
    if (current.imageCount > 0) throw new Error('This computer cannot edit a queued message with images. Remove it and send it again.')
    const copy = await this.enqueueItem(threadId, text, current.mode !== undefined ? { mode: current.mode } : {})
    if (!copy) return badAnswer('queue.enqueue')
    try {
      await this.removeQueued(threadId, current.id)
    } catch (error) {
      await this.removeQueued(threadId, copy).catch(() => undefined)
      throw error
    }
    const now = (await this.listQueue(threadId)).filter(canReorderQueued).map((item) => item.id)
    const after = order.slice(order.indexOf(current.id) + 1).find((id) => id !== copy && now.includes(id))
    const ids = now.filter((id) => id !== copy)
    ids.splice(after ? ids.indexOf(after) : ids.length, 0, copy)
    if (ids.join('\n') !== now.join('\n')) await this.reorderQueue(threadId, ids).catch(() => undefined)
    return { item: { ...current, id: copy, content: text } }
  }

  async steerQueued(threadId: string, itemId: string, expectedRunId?: string, signal?: AbortSignal): Promise<void> {
    let answer: unknown
    try {
      answer = await this.leaf.rpc('queue.promoteToSteer', { threadId, itemId, ...(expectedRunId ? { expectedRunId } : {}) }, { idem: crypto.randomUUID(), signal })
      refusal(answer)
    } catch (error) {
      if (signal?.aborted) return
      // The computer may have started the message on its own before the promote reached it (or it left the queue
      // otherwise): it was delivered, and sending it again would send it twice. Only a message still waiting there
      // was refused; when the queue cannot be read, the refusal stands.
      if (await this.stillQueued(threadId, itemId, answer).catch(() => true)) throw withReplyGoneCode(error, answer)
    }
  }

  async resolveUncertain(threadId: string, itemId: string, action: 'resend' | 'dismiss'): Promise<void> {
    const clientRequestId = crypto.randomUUID()
    refusal(await this.leaf.rpc('queue.resolveUncertain', { threadId, itemId, action, clientRequestId }, { idem: clientRequestId }))
  }

  /** Whether `itemId` still waits in the thread's queue: from a promote's answer when it lists the queue, else read again. */
  private async stillQueued(threadId: string, itemId: string, answer: unknown): Promise<boolean> {
    const items = isObject(answer) && Array.isArray(answer.items) ? queueOf(answer, 'queue.promoteToSteer') : await this.listQueue(threadId)
    return items.some((item) => item.id === itemId && item.state === 'pending')
  }

  async contextUsage(threadId: string): Promise<ContextUsage | undefined> {
    const value = await this.leaf.rpc('orchestrator.contextUsage', { threadId })
    if (!isObject(value) || typeof value.percent !== 'number' || typeof value.used !== 'number' || typeof value.limit !== 'number') return undefined
    return {
      percent: value.percent,
      used: value.used,
      limit: value.limit,
      modelName: typeof value.modelName === 'string' ? value.modelName : null,
      categories: Array.isArray(value.categories)
        ? value.categories.flatMap((row) =>
            isObject(row) && typeof row.label === 'string' && typeof row.tokens === 'number'
              ? [{ label: row.label, color: typeof row.color === 'string' ? row.color : 'currentColor', tokens: row.tokens }]
              : [])
        : [],
    }
  }

  replyImage(threadId: string, messageId: string, src: string): Promise<ThreadPicture> {
    return readReplyImage((method, params) => this.pictureCall(method, params), threadId, messageId, src)
  }

  messageImage(threadId: string, messageId: string, index: number): Promise<ThreadPicture> {
    return readMessageImage((method, params) => this.pictureCall(method, params), threadId, messageId, index)
  }

  handedFile(
    threadId: string,
    messageId: string,
    file: Pick<HandedFileRef, 'id' | 'size'>,
    sink: (piece: HandedFilePiece) => Promise<void> | void,
    signal?: AbortSignal,
  ): Promise<{ size: number; mimeType: string }> {
    return readHandedFile((method, params) => this.pictureCall(method, params), threadId, messageId, file, sink, signal)
  }

  handedFileStates(threadId: string, messageId: string): Promise<Map<string, HandedFileState>> {
    return readHandedFileStates((method, params) => this.pictureCall(method, params), threadId, messageId)
  }

  async attachedFile(
    threadId: string,
    path: string,
    sink: (piece: HandedFilePiece) => Promise<void> | void,
    signal?: AbortSignal,
  ): Promise<{ size: number; mimeType: string }> {
    // Only a file the thread's attachment folder keeps: the computer is never asked for any other path.
    if (!isThreadAttachmentPath(threadId, path)) throw new NetError('not_attached_file', 'This file is not in the thread’s attachments.')
    const { size, mimeType } = await readAttachedFile((method, params) => this.pictureCall(method, params), threadId, path, sink, signal)
    return { size, mimeType }
  }

  /** A picture read, whole even when the computer pages its answer. */
  private async pictureCall(method: string, params: Record<string, unknown>): Promise<unknown> {
    return wholeReply(this.leaf, method, await this.leaf.rpc(method, params))
  }

  close(): void {
    this.leaf.close()
  }

  /**
   * Gets the most recent threads ready to open at once: saved copies are read into memory. On a shared stream (not this
   * phone's own) and a direct path, the newest few are also brought up to date from the computer, one at a time; this
   * phone's own streams open a thread over the network only while it is on screen.
   */
  private prefetch(lists: ComputerLists): void {
    const recent = [...lists.threads].filter((thread) => thread.started).sort((a, b) => b.updatedAt - a.updatedAt)
    if (!this.warmed) {
      this.warmed = true
      const cache = this.cache!
      void (async () => {
        for (const thread of recent.slice(0, WARM_THREADS)) await cache.read(thread.id).catch(() => undefined)
      })()
    }
    if (this.privateStreams) return
    this.prefetchList = recent.slice(0, PREFETCH_THREADS)
    if (this.prefetching || this.leaf.state !== 'open') return
    this.prefetching = true
    void (async () => {
      try {
        // The path moves to direct a few seconds after opening, when it can; look again then.
        if ((await this.readAheadPath()) !== 'direct') {
          if (this.prefetchChecks < PREFETCH_CHECKS_MS.length && this.prefetchTimer === undefined) {
            this.prefetchTimer = setTimeout(() => {
              this.prefetchTimer = undefined
              if (this.lists?.current) this.prefetch(this.lists.current)
            }, PREFETCH_CHECKS_MS[this.prefetchChecks++])
          }
          return
        }
        for (const thread of this.prefetchList) {
          if (this.leaf.state !== 'open') break
          if (this.watches.has(thread.id)) continue
          // Each thread at most every few minutes, and only when the list says it changed since it was saved.
          const last = this.readAheadAt.get(thread.id)
          if (last !== undefined && Date.now() - last < READ_AHEAD_EVERY_MS) continue
          const saved = await this.cache!.read(thread.id)
          if (saved && saved.savedAt >= thread.updatedAt) continue
          this.readAheadAt.set(thread.id, Date.now())
          try {
            const stop = await this.openThread(thread.id, () => undefined)
            const watch = this.watches.get(thread.id)?.watch
            let timer: ReturnType<typeof setTimeout> | undefined
            await Promise.race([watch?.ready, new Promise<void>((resolve) => (timer = setTimeout(resolve, PREFETCH_TIMEOUT_MS)))])
            clearTimeout(timer)
            stop()
          } catch {
            // Prefetching is a convenience; opening the thread tries again.
          }
        }
      } finally {
        this.prefetching = false
      }
    })()
  }

  /** The path the session runs on now: read ahead only where bytes are cheap. */
  private readAheadPath(): string | undefined {
    return (this.leaf as { path?: string }).path
  }

  /** The agent chat a thread belongs to: its messages are sent and stopped through the chat. */
  private chatOf(threadId: string): ListChat | undefined {
    return this.lists?.current?.chats.find((chat) => chat.threadId === threadId && !chat.network)
  }

  private async sendChat(chat: ListChat, text: string, idem: string = crypto.randomUUID(), signal?: AbortSignal): Promise<void> {
    if (chat.run?.state === 'running') throw new Error('Wait for this reply, or stop it first.')
    await this.leaf.rpc('chats.send', { chatId: chat.id, text }, { idem, signal })
  }

  private async stopChat(chat: ListChat): Promise<void> {
    if (!chat.run || chat.run.state !== 'running') return
    await this.leaf.rpc('chats.cancel', { chatId: chat.id, runId: chat.run.id }, { idem: crypto.randomUUID() })
  }

  private async enqueueItem(threadId: string, content: string, options: SendOptions): Promise<string | undefined> {
    const { signal } = options
    const idem = options.clientRequestId ?? crypto.randomUUID()
    const extras = await this.chatExtras(options, 'queue.enqueue', idem)
    checkCancelled(signal)
    let value: unknown
    try {
      value = await this.leaf.rpc('queue.enqueue', { threadId, content, ...extras }, { idem, signal })
    } catch (error) {
      if (signal?.aborted || this.withdrawThreadOnSendRefusal(threadId, error)) throw error
      throw options.files?.length ? sendFailure(error) : error
    }
    checkCancelled(signal)
    refusal(value)
    const item = isObject(value) && isObject(value.item) ? value.item : undefined
    if (item) options.accepted?.({ ...(typeof item.content === 'string' ? { content: item.content } : {}) })
    return typeof item?.id === 'string' ? item.id : undefined
  }

  /**
   * The mode, images and files a send or queued message carries. An engine link sends the images ahead as one staged
   * value (`images`, named in `stagedValues`); the older link stages each with `attachments.stage` and names its ids.
   * Files go only on an engine link, staged with the images (`files`), once checked against what the computer takes:
   * a computer too old for them, or for a video among them, is never sent one.
   */
  private async chatExtras(options: SendOptions, method: 'orchestrator.send' | 'queue.enqueue', idem: string): Promise<Record<string, unknown>> {
    checkCancelled(options.signal)
    if (!options.files?.length && !options.images?.length) return this.chatExtrasOf(options, method, idem)
    // How far the bytes have gone up is kept by the send's key too, so leaving the app keeps the send going
    // (`uploadKeepAlive`) and its notification shows how far it has come.
    const onProgress = (sent: number, total: number) => {
      if (options.signal?.aborted) return
      reportUpload(idem, sent, total)
      options.onProgress?.(sent, total)
    }
    // Counted from the start: a large file is read once for its digest before its first byte goes up, and the app
    // keeps running meanwhile too.
    const files = (options.files ?? []).reduce((sum, file) => sum + file.size, 0)
    reportUpload(idem, 0, files + (options.images ?? []).reduce((sum, image) => sum + image.data.length, 0))
    try {
      return await this.chatExtrasOf({ ...options, onProgress }, method, idem)
    } finally {
      endUpload(idem)
    }
  }

  private async chatExtrasOf(options: SendOptions, method: 'orchestrator.send' | 'queue.enqueue', idem: string): Promise<Record<string, unknown>> {
    const { signal } = options
    const extras: Record<string, unknown> = {}
    if (options.mode !== undefined) extras.mode = options.mode
    if (options.spoken && (await this.takesSpoken(method))) extras.spoken = true
    checkCancelled(signal)
    if (options.files?.length) {
      const support = await this.threadFiles()
      checkCancelled(signal)
      checkThreadFiles(options.files, support)
      if (!this.leaf.stageValues) throw new NetError('upgrade_required', 'Update Mousse on this computer to send files from the phone.')
      const images = options.images?.length ? { images: this.stagedImages(options.images) } : {}
      // Each file is read a piece at a time, for its digest and again as it goes up: never whole, never base64 at once.
      const changed = (file: { name: string }) => new Error(`${threadFileName(file)} changed or can’t be read on this phone. Attach it again.`)
      if (support.sentFiles && this.leaf.sendValues) {
        // Raw bytes, one value of the send per file, named in `sentFiles`.
        const values = []
        for (const file of options.files) values.push(await stagedFileOf(file, { changed: () => changed(file), signal }))
        const { named, raw } = await this.leaf.sendValues(method, images, values, idem, options.onProgress, signal)
        if (Object.keys(named).length) extras.stagedValues = named
        extras[THREAD_SENT_FILES_KEY] = options.files.map((file, index) => ({ name: threadFileName(file), stage: raw[index]! }))
      } else {
        // An older computer: the `files` value, its JSON text (base64 within) made as it goes.
        const picked = options.files
        const files = await stagedFilesJsonOf(picked.map((file) => ({ file, name: threadFileName(file) })), (index) => changed(picked[index]!), signal)
        extras.stagedValues = await this.leaf.stageValues(method, { ...images, files }, idem, options.onProgress, signal)
      }
    } else if (options.images?.length && this.leaf.stageValues) {
      extras.stagedValues = await this.leaf.stageValues(method, { images: this.stagedImages(options.images) }, idem, options.onProgress, signal)
    } else if (options.images?.length) {
      const ids: string[] = []
      const total = options.images.reduce((sum, image) => sum + image.data.length, 0)
      let before = 0
      options.onProgress?.(0, total)
      for (const image of options.images) {
        const done = before
        ids.push(await this.stageImage(image, (sent) => options.onProgress?.(done + sent, total), signal))
        before += image.data.length
      }
      extras.attachments = ids
    }
    return extras
  }

  /**
   * Whether the computer takes `spoken` on `method`: a routed link whose computer offers the call at SPOKEN_SINCE or
   * later. Never on a v1 link, whose computer's version the phone cannot read, nor when net.info cannot be read.
   */
  private async takesSpoken(method: keyof typeof SPOKEN_SINCE): Promise<boolean> {
    if (!this.leaf.routedVersion) return false
    const version = await this.leaf.routedVersion(method).catch(() => 0)
    return version >= SPOKEN_SINCE[method]
  }

  /** The images as the routed send's staged `images` value. */
  private stagedImages(images: readonly ImageAttachment[]): Array<{ name: string; mimeType: string; data: string }> {
    for (const image of images) if (image.data.length > IMAGE_MAX_CHARS) throw new Error(`${image.name} is too large to send.`)
    return images.map((image) => ({ name: image.name.slice(0, 512) || 'image', mimeType: image.mimeType, data: image.data }))
  }

  /** Uploads one image in chunks the computer reassembles; returns the id a send names. */
  private async stageImage(image: ImageAttachment, onSent?: (sent: number) => void, signal?: AbortSignal): Promise<string> {
    if (image.data.length > IMAGE_MAX_CHARS) throw new Error(`${image.name} is too large to send.`)
    const upload = uploadId()
    const total = Math.max(1, Math.ceil(image.data.length / IMAGE_CHUNK_CHARS))
    for (let index = 0; index < total; index++) {
      const data = image.data.slice(index * IMAGE_CHUNK_CHARS, (index + 1) * IMAGE_CHUNK_CHARS)
      const value = await this.leaf.rpc(
        'attachments.stage',
        { upload, index, total, name: image.name.slice(0, 512) || 'image', mimeType: image.mimeType, data },
        { idem: crypto.randomUUID(), signal },
      )
      refusal(value)
      onSent?.(Math.min(image.data.length, (index + 1) * IMAGE_CHUNK_CHARS))
    }
    return upload
  }

  /** Drops an answered request at once, then reads the thread's pending questions again. */
  private async settleQuestions(threadId: string, requestId: string): Promise<void> {
    const entry = this.watches.get(threadId)
    await entry?.opening?.catch(() => undefined)
    const watch = entry?.watch
    if (!watch || this.watches.get(threadId) !== entry) return
    watch.settle(requestId)
    await watch.readQuestions()
  }

  /** A send that failed after the phone stopped waiting: show it in the thread instead of dropping it. */
  private reportLate(threadId: string, error: unknown): void {
    if (error instanceof NetError && error.code === 'cancelled') return
    const message = error instanceof Error ? error.message : 'unknown error'
    const entry = this.watches.get(threadId)
    if (!entry) return
    void (entry.opening ?? Promise.resolve()).then(
      () => entry.watch.report(`The reply failed: ${message}`),
      () => undefined,
    )
  }
}

/**
 * Reads a `git.branches` answer: local branches only, as the desktop's picker (localBranchNames) shows them. The computer
 * sends its branch info under `branches` (`{ branches: { current, branches } }`, as its window reads it); the info alone
 * is read too.
 */
export function projectBranches(answer: unknown): ProjectBranches | null {
  const value = isObject(answer) && isObject(answer.branches) ? answer.branches : answer
  if (!isObject(value) || !Array.isArray(value.branches)) return null
  const current = typeof value.current === 'string' && value.current ? value.current : null
  const branches = value.branches.filter((name): name is string =>
    typeof name === 'string' && !!name && !name.startsWith('remotes/') && !name.toLowerCase().startsWith('mousse/'))
  return { current, branches }
}
