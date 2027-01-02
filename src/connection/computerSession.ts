// A ComputerSession over a SessionLink: the phone's view of one computer, through the desktop's bridge RPCs
// (projects.list, threads.*, orchestrator.*) and the live views of its lists and threads (`liveViews.ts`).
import { SessionBots, type ComputerBots } from './bots'
import { SessionThreadActions, type ThreadActions } from './threadActions'
import { secretPlaceOf, SessionSecretRequests } from './secretRequests'
import { SessionThreadSecretShares, type ThreadSecretShares } from './threadSecretShares'
import { browseFolders, type FolderList } from './folders'
import { routedCall, SessionTerminals, type ThreadTerminals } from './terminals'
import { SessionFiles, type ThreadFiles } from './workspaceFiles'
import { SessionGitHub } from './github'
import { SessionThreadGit } from './threadGit'
import { SessionThreadPanels } from './threadPanels'
import { SessionQuickActions, type QuickActionsApi } from './quickActions'
import { SessionUsageLimits, type UsageLimitsApi } from './usageLimits'
import { SessionLinkPreviews, type LinkPreviewsApi } from './linkPreviews'
import { SessionGroupBots, type GroupBotsLink } from '../ui/groups/ownerComputer'
import { SessionBackground, type ThreadBackgroundApi, type ThreadNotes } from './backgroundWork'
import { newId } from '../net/canonical'
import { equalBytes, fromB64url, fromUtf8 } from '../net/bytes'
import { sha256 } from '../net/crypto'
import { endUpload, reportUpload } from './uploadProgress'
import { mayWrite, type Access } from '../net/accessByPerson'
import { checkCancelled, NetError } from '../net/errors'
import type { SessionLink } from '../net/session'
import type { LiveSubject } from '../net/live'
import { validateAppletSubmission } from './applets'
import { SessionAppletStates, type ThreadAppletStates } from './appletStates'
import { FollowedLists, parseLists } from './lists'
import { LiveViews } from './liveViews'
import { FollowedThread, REJOIN_PAGE_MESSAGES, type ItemsListener } from './followedThread'
import { queuedMessage } from './threadProjection'
import { sameQuotes, withQuoteNote } from './quoteSources'
import type { ThreadCacheScope } from './threadCache'
import type { BotChatCacheScope } from './botChatCache'
import { BotReadAhead } from './botReadAhead'
import { LeafComputerSpeech, type ComputerSpeech } from './speech'
import type { HeardPart } from './heardReply'
import { voiceAsksTo, type VoiceAsk, type VoiceValues } from './voiceAsk'
import type {
  ProjectBranches,
  ComposerOptions,
  ComputerSession,
  ContextUsage,
  ImageAttachment,
  ListChat,
  ListsHandlers,
  ListThread,
  LlmModelOption,
  LlmProviderOption,
  ModelChoice,
  NewThread,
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
  SteerWaitRef,
  SessionState,
  ThreadDetails,
  ThreadSummary,
} from './types'
import type { AppletSubmission } from './types'
import { canReorderQueued, isPermissionMode, isSteerNotReady, refusesNotReady, replyGone, SteerNotReadyError } from './types'
import { readMessageImage, readReplyImage, type ThreadPicture } from './threadPictures'
import { isThreadAttachmentPath, readAttachedFile } from './attachedFiles'
import { readHandedFile, readHandedFileStates, type HandedFilePiece, type HandedFileRef, type HandedFileState } from './handedFiles'
import { checkThreadFiles, NO_THREAD_FILES, sendFailure, threadFileName, threadFilesSupportOf, THREAD_SENT_FILES_KEY, type SendReceipt, type ThreadFilesSupport } from './threadFiles'
import { stagedFileOf, stagedFilesJsonOf } from '../net/engine/stagedFiles'

/** How long a reply may run before the phone stops waiting for its result. */
export const SEND_DEADLINE_MS = 6 * 60 * 60 * 1000
/** Errors within this window after sending are thrown to the caller; later ones land in the chat. */
const SEND_EARLY_WINDOW_MS = 1_500
/** Longer than the computer gives a compaction: it answers `threads.compact` once that ended. */
const COMPACT_DEADLINE_MS = 15 * 60 * 1000
/** How long the phone waits to learn whether a Stop the computer did not confirm left the turn running. */
export const STOP_CHECK_DEADLINE_MS = 10_000

/** Base64 characters per `attachments.stage` request; the computer accepts up to 48 KiB. */
export const IMAGE_CHUNK_CHARS = 48 * 1024
/** Largest image the computer accepts, in base64 characters. */
export const IMAGE_MAX_CHARS = 3 * 1024 * 1024

/**
 * The routed version from which each call takes `spoken` (mousse/src/shared/bridge/routed.ts): `orchestrator.send`
 * since 13 (`ROUTED_SEND_STEER_SINCE`), `queue.enqueue` since 6 (`ROUTED_QUEUE_SPOKEN_SINCE`). A computer below it refuses keys it does not know, so it is sent the message as typed.
 */
export const SPOKEN_SINCE: Readonly<Record<'orchestrator.send' | 'queue.enqueue', number>> = {
  'orchestrator.send': 13,
  'queue.enqueue': 6,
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

/** A model choice as the computer stores it (`modelOverride`, `defaultModel`): `{ instanceId, model, effort? }`. */
function choiceOf(value: unknown): ModelChoice | undefined {
  if (!isObject(value)) return undefined
  const { instanceId, model, effort } = value
  if (typeof instanceId !== 'string' || !instanceId || typeof model !== 'string' || !model) return undefined
  return { instanceId, model, ...(typeof effort === 'string' && effort ? { effort } : {}) }
}

function queueOf(value: unknown, method: string): QueuedMessage[] {
  if (!isObject(value) || !Array.isArray(value.items)) return badAnswer(method)
  return value.items.map(queuedMessage).filter((item): item is QueuedMessage => !!item)
}

/** A choice as the computer stores it, with its level apart from the model id. */
const wireModel = ({ instanceId, model, effort }: ModelChoice) => ({ instanceId, model, ...(effort ? { effort } : {}) })

/** Composer writes answer `{ ok: false, error }` for expected refusals; turn them into errors. */
/** What the computer said when it took a sent message: the run it started, or the message it queued instead. */
function receiptOf(value: unknown): SendReceipt {
  if (!isObject(value)) return {}
  const queued = isObject(value.queueItem) && typeof value.queueItem.content === 'string' ? value.queueItem.content : undefined
  return { ...(typeof value.runId === 'string' && value.runId ? { runId: value.runId } : {}), ...(queued ? { content: queued } : {}) }
}

/** Gets a thread's agent ready before voice chat's first words (desktop `thread.prepare`): changes nothing, so no key. */
const THREAD_PREPARE = 'thread.prepare'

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

/** Why Retry on a thread whose agent could not start did not go through, in plain words. */
export function retrySetupMessage(error: unknown): string {
  const code = isObject(error) && typeof error.code === 'string' ? error.code : ''
  if (code === 'nothing_to_retry') return 'This was already sent again.'
  if (code === 'forbidden') return 'This computer doesn’t let this phone send it again. Tap Retry in Mousse on the computer.'
  if (code === 'unknown_method' || code === 'not_found' || code === 'upgrade_required' || code === 'unsupported_version')
    return 'Update Mousse on the computer to send it again from this phone.'
  const line = error instanceof Error ? error.message.split('\n').map((part) => part.trim()).find(Boolean) : undefined
  return line ? `Could not send it again: ${line}` : 'Could not send it again. Try again.'
}

/** A routed call that answers nothing on success: its refusal, thrown with its code. */
function throwRefused(reply: unknown): void {
  if (!isObject(reply) || reply.ok !== false) return
  const error = isObject(reply.error) ? reply.error : {}
  throw new NetError(typeof error.code === 'string' ? error.code : 'internal', typeof error.message === 'string' ? error.message : '')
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
      modes: Array.isArray(provider.modes) ? provider.modes.filter(isPermissionMode) : [],
    }]
  })
  const named = <T extends { name: string }>(rows: unknown, map: (row: Record<string, unknown>) => T | undefined): T[] =>
    Array.isArray(rows) ? rows.flatMap((row) => (isObject(row) && typeof row.name === 'string' ? [map(row)].filter((entry): entry is T => !!entry) : [])) : []
  const defaultModel = choiceOf(value.defaultModel)
  const permission = isObject(value.permission) && isPermissionMode(value.permission.defaultMode)
    ? { defaultMode: value.permission.defaultMode }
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

/** Saved copies of this many recent threads are read into memory once the lists arrive. */
const WARM_THREADS = 8
/** The most a reply sent in parts (`reply.page`) may be: what the computer holds for one caller. */
const PAGED_REPLY_MAX_BYTES = 32 * 1024 * 1024

/** Standard base64, as `reply.page` sends it. */
function fromBase64(text: string): Uint8Array {
  return fromB64url(text.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''))
}

/** The page of a thread's messages before the cursor `before`. */
async function readOlder(leaf: Pick<SessionLink, 'rpc'>, threadId: string, before: string, limit?: number): Promise<unknown> {
  try {
    for (let from = before; ; ) {
      const params = { threadId, before: from, ...(limit ? { limit } : {}) }
      const page = await wholeReply(leaf, 'thread.messages', await leaf.rpc('thread.messages', params))
      // A page that held nothing a reader gets is empty, with more before it.
      const next = isObject(page) && Array.isArray(page.messages) && !page.messages.length && isObject(page.earlier) ? page.earlier.before : undefined
      if (typeof next !== 'string' || !next || next === from) return page
      from = next
    }
  } catch (error) {
    // A computer that predates paged reads refuses the method: say where the messages are.
    if (error instanceof NetError && (error.code === 'forbidden' || error.code === 'unknown_method' || error.code === 'not_found'))
      throw new Error('This computer cannot send older messages to the phone yet. Update Mousse on it, or read them there.')
    throw error
  }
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

const LISTS: LiveSubject = { kind: 'lists' }
const threadSubject = (threadId: string): LiveSubject => ({ kind: 'thread', threadId })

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
  /** Told the threads a reader's phone may read, whenever some may have gone. */
  onShared?: (threadIds: ReadonlySet<string>) => void
  /** The computer's live views, which outlive the session; its own without them. */
  views?: LiveViews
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
  readonly access?: Access
  readonly speech?: ComputerSpeech
  readonly bots?: ComputerBots
  readonly threadMenu?: ThreadActions
  readonly secretRequests?: SessionSecretRequests
  readonly secretShares?: ThreadSecretShares
  readonly terminals?: ThreadTerminals
  readonly files?: ThreadFiles
  readonly panels?: SessionThreadPanels
  readonly github?: SessionGitHub
  readonly git?: SessionThreadGit
  readonly applets?: ThreadAppletStates
  readonly quickActions?: QuickActionsApi
  readonly usageLimits?: UsageLimitsApi
  readonly linkPreviews?: LinkPreviewsApi
  readonly background?: ThreadBackgroundApi
  readonly groupBots?: GroupBotsLink
  private readonly leaf: SessionLink
  private readonly views: LiveViews
  private readonly threadAccessListeners = new Set<(threadId: string) => void>()
  /** What a thread message here may carry besides pictures, read once from `net.info`. */
  private filesInfo?: Promise<ThreadFilesSupport>
  /** Whether the computer lists `thread.prepare` among its phone methods (`net.info`); a failed read is not kept. */
  private prepareOffered?: Promise<boolean>
  /** Runs this phone started, by thread: the `orchestrator.send` RPC id that `orchestrator.abort` names. */
  private readonly runs = new Map<string, string>()
  /** {@link RealSessionOptions.routedStop}. */
  private readonly routedStop: boolean
  /** The computer does not let a phone call `queue.edit` (Mousse before it was exposed to devices). */
  private queueEditRefused = false
  private ended?: SessionEndReason
  private endedWith?: string
  private endedCode?: string
  /** The first `watchLists` started what the session itself does with the lists. */
  private listsUsed = false
  private readonly cache?: ThreadCacheScope

  constructor(private readonly options: RealSessionOptions) {
    this.nodeId = options.nodeId
    this.leaf = options.leaf
    this.routedStop = options.routedStop === true
    this.cache = options.threadCache
    this.views = options.views ?? new LiveViews()
    this.access = this.leaf.access
    // A reader's screens show without any of these.
    if (mayWrite(this.access)) {
      const notes: ThreadNotes = (threadId, listener) => this.views.hear(threadSubject(threadId), listener)
      this.speech = new LeafComputerSpeech((method, params, rpcOptions) => this.leaf.rpc(method, params, rpcOptions))
      this.bots = new SessionBots(
        (method, params, rpcOptions) => this.leaf.rpc(method, params, rpcOptions),
        options.botChatCache,
        this.views,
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
        (threadId, listener) => {
          const place = secretPlaceOf(threadId)
          return this.views.hear('botId' in place ? { kind: 'bot', botId: place.botId } : threadSubject(place.threadId), listener)
        },
      )
      this.secretShares = new SessionThreadSecretShares((method, params, rpcOptions) => this.leaf.rpc(method, params, rpcOptions))
      this.threadMenu = new SessionThreadActions((method, params, rpcOptions) => this.leaf.rpc(method, params, rpcOptions))
      this.terminals = new SessionTerminals(this.leaf, this.views)
      this.files = new SessionFiles(this.leaf)
      this.panels = new SessionThreadPanels(this.leaf)
      this.github = new SessionGitHub(this.leaf, notes)
      this.git = new SessionThreadGit(this.leaf)
      this.applets = new SessionAppletStates(this.leaf)
      // The phone method's reply may come in pages, put together here.
      this.quickActions = new SessionQuickActions(this.leaf, async (method, params) => wholeReply(this.leaf, method, await this.leaf.rpc(method, params)))
      this.usageLimits = new SessionUsageLimits(
        (method, params) => this.leaf.rpc(method, params),
        async (method, params) => wholeReply(this.leaf, method, await this.leaf.rpc(method, params)),
      )
      this.linkPreviews = new SessionLinkPreviews((method, params) => this.leaf.rpc(method, params))
      this.background = new SessionBackground(this.leaf, notes)
      this.groupBots = new SessionGroupBots(this.leaf)
    }
    const decide = (error?: Error) => {
      this.ended ??= options.endReason?.(error) ?? 'ended'
      // A drop with no words of its own says no more than that the connection was lost.
      if (!(error instanceof NetError && error.unsaid)) this.endedWith ??= shortMessage(error)
      if (this.endedCode === undefined && error instanceof NetError) this.endedCode = error.code
    }
    // State listeners run before close listeners, so the reason is set on the closing state change.
    this.leaf.onStateChange((state) => {
      if (state === 'closed') decide(this.leaf.closeReason)
    })
    this.leaf.onClose(() => options.onClose?.())
    this.views.attach(this.leaf)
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

  async archivedThreads(): Promise<ListThread[]> {
    const value = await this.leaf.rpc('threads.list', {})
    const lists = parseLists({ projects: [], threads: isObject(value) ? value.threads : undefined })
    return lists ? lists.threads.filter((thread) => thread.settled) : badAnswer('threads.list')
  }

  async projectBranches(projectId: string): Promise<ProjectBranches | null> {
    try {
      const reply = await routedCall(this.leaf, 'git.branches', { projectId })
      return projectBranches(reply)
    } catch {
      return null
    }
  }

  async createThread(input: NewThread): Promise<ThreadSummary> {
    // The computer names a thread from its first message only while it has its default name, which is
    // exactly "New Thread": any other name counts as one the person chose and is kept.
    const name = input.title?.trim() || DEFAULT_THREAD_NAME
    const value = await this.leaf.rpc(
      'threads.create',
      {
        name,
        ...(input.projectId ? { projectId: input.projectId, ...(input.worktreeEnabled ? { worktreeEnabled: true, ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}) } : {}) } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}),
      },
      { idem: input.clientRequestId ?? crypto.randomUUID() },
    )
    if (isObject(value) && value.kind === 'bridge.artifact.result.v1') {
      throw new NetError('upgrade_required', 'The computer created the thread, but your first message was not sent. Update Mousse on the computer before starting another thread from your phone.')
    }
    const thread = isObject(value) ? threadSummary(value.thread) : undefined
    if (!thread) return badAnswer('threads.create')
    return thread
  }

  async openProject(path: string): Promise<Project> {
    const value = await this.leaf.rpc('projects.open', { path }, { idem: crypto.randomUUID() })
    return (isObject(value) ? project(value.project) : undefined) ?? badAnswer('projects.open')
  }

  browseFolders(path?: string): Promise<FolderList> {
    return browseFolders(this.leaf, path)
  }

  openThread(threadId: string, onItems: ItemsListener): () => void {
    // A followed thread outlives this session: it reads over whichever link there is then.
    const { views, cache } = this
    const older = async (before: string) => {
      if (!views.current) throw new NetError('peer_offline')
      return readOlder(views.current, threadId, before, REJOIN_PAGE_MESSAGES)
    }
    const { model, release } = views.follow(threadSubject(threadId), () => new FollowedThread(threadId, cache, older))
    const stop = model.add((items, state) => {
      if (state?.accessError) this.notifyThreadAccessEnd(threadId)
      onItems(items, state)
    })
    return () => {
      stop()
      release()
    }
  }

  /** What an open thread shows now. */
  private followed(threadId: string): FollowedThread | undefined {
    return this.views.model(threadSubject(threadId))
  }

  private notifyThreadAccessEnd(threadId: string): void {
    for (const listener of this.threadAccessListeners) listener(threadId)
  }

  private withdrawThreadOnSendRefusal(threadId: string, error: unknown): boolean {
    // Admission can refuse sending while still allowing reads. Only an explicit missing thread ends this grant.
    if (!(error instanceof NetError) || error.code !== 'thread_not_found' || this.leaf.state === 'closed') return false
    const thread = this.followed(threadId)
    if (thread) thread.withdraw()
    else {
      this.cache?.remove(threadId)
      this.notifyThreadAccessEnd(threadId)
    }
    return true
  }

  async loadEarlier(threadId: string, options?: { limit?: number }): Promise<void> {
    await this.followed(threadId)?.loadEarlier((before) => readOlder(this.leaf, threadId, before, options?.limit))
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
    const expect = options.permissionMode ? { expect: { permissionMode: options.permissionMode } } : {}
    const call = this.leaf.rpc('orchestrator.send', { threadId, content: await this.threadContent(content, options.quoteNote), ...extras, ...expect }, { id, idem, deadlineMs: SEND_DEADLINE_MS, signal })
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
      throwRefused(await this.leaf.rpc(`routed.${method}`, { threadId, runId }, { idem: crypto.randomUUID() }))
    } catch (error) {
      throw new Error(pauseActionMessage(error, what))
    }
  }

  async retrySetup(threadId: string): Promise<void> {
    try {
      throwRefused(await this.leaf.rpc('routed.orchestrator.retrySetup', { threadId }, { idem: crypto.randomUUID() }))
    } catch (error) {
      throw new Error(retrySetupMessage(error))
    }
  }

  async abort(threadId: string): Promise<void> {
    const chat = this.chatOf(threadId)
    if (chat) return this.stopChat(chat)
    // The computer stops whatever runs in the thread, whoever started it. `run` names this phone's send when there is
    // one; the routed Stop drops it, and an older computer's bridge wants an id there, so a turn from elsewhere gets a fresh one.
    const own = this.runs.get(threadId)
    // The run the phone saw (this phone's own send's too), so a Stop that arrives after it ended never ends one since.
    const seen = this.followed(threadId)?.projection.runId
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
    this.followed(threadId)?.settle(requestId)
    return answerOutcomeOf(value)
  }

  async dismissQuestions(threadId: string, requestId: string): Promise<boolean> {
    const value = await this.leaf.rpc('orchestrator.dismissQuestions', { threadId, requestId }, { idem: crypto.randomUUID() })
    if (!isObject(value) || typeof value.ok !== 'boolean') return badAnswer('orchestrator.dismissQuestions')
    this.followed(threadId)?.settle(requestId)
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
    const { model, release } = this.views.follow(LISTS, () => new FollowedLists((kept) => {
      void this.cache?.retain((id) => kept.has(id))
      this.views.retainThreads(kept)
      if (!mayWrite(this.access)) this.options.onShared?.(kept)
    }))
    if (!this.listsUsed) {
      this.listsUsed = true
      this.useLists(model)
    }
    const stop = model.add(handlers)
    return () => {
      stop()
      release()
    }
  }

  /** While the session runs: reads the most recent threads' saved copies into memory, once, and keeps saved bot chats near their lists. */
  private useLists(lists: FollowedLists): void {
    const stops: Array<() => void> = []
    this.leaf.onClose(() => stops.forEach((stop) => stop()))
    const { cache } = this
    if (cache) {
      let warmed = false
      stops.push(
        lists.add({
          lists: ({ threads }) => {
            if (warmed) return
            warmed = true
            const recent = threads.filter((thread) => thread.started).sort((a, b) => b.updatedAt - a.updatedAt)
            void (async () => {
              for (const thread of recent.slice(0, WARM_THREADS)) await cache.read(thread.id).catch(() => undefined)
            })()
          },
        }),
      )
    }
    const { bots } = this
    if (bots?.saved) stops.push(lists.add(new BotReadAhead(bots, bots.saved, () => this.leaf.state === 'open').listener(() => lists.live, () => lists.current)))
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
      ...(thread.firstSendPending === true ? { firstSendPending: true } : {}),
    }
  }

  async setThreadModel(threadId: string, choice: ModelChoice): Promise<void> {
    refusal(await this.leaf.rpc('threads.setModel', { threadId, model: wireModel(choice) }, { idem: crypto.randomUUID() }))
  }

  async forkThread(threadId: string, { permissionMode, model, clientRequestId }: { permissionMode: PermissionMode; model?: ModelChoice; clientRequestId: string }): Promise<string> {
    const value = await this.leaf.rpc('thread.fork', { sourceThreadId: threadId, permissionMode, ...(model ? { model: wireModel(model) } : {}), clientRequestId }, { idem: clientRequestId })
    return isObject(value) && typeof value.threadId === 'string' && value.threadId ? value.threadId : badAnswer('thread.fork')
  }

  async steer(threadId: string, text: string, options: SteerOptions = {}): Promise<void | SteerQueued> {
    const content = text.trim()
    if (!content && !options.files?.length) throw new Error('Write the guidance first.')
    // Queued, then moved into the turn: tried again after a lost answer, its key finds the message already queued.
    const item = await this.enqueueItem(threadId, content, options)
    if (!item) return
    try {
      await this.steerQueued(threadId, item, options.runId, options.signal)
    } catch (error) {
      // The message is queued either way: a reply that has not started its turn yet takes it once it runs (the phone
      // tries again quietly), and any other refusal leaves it to go after the reply. It is never also failed back.
      return { itemId: item, notReady: isSteerNotReady(error), ...(replyGone(error) ? { gone: true as const } : {}) }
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
    const quoteNote = sameQuotes(current.content, text) ? current.quoteNote : undefined
    if (!this.queueEditRefused) {
      try {
        const value = await this.leaf.rpc('queue.edit', { threadId, itemId, content: await this.threadContent(text, quoteNote), ...(revision ? { expectedRevision: revision } : {}) }, { idem: crypto.randomUUID() })
        refusal(value)
        return { item: (isObject(value) ? queuedMessage(value.item) : undefined) ?? { ...current, content: text } }
      } catch (error) {
        if (!(error instanceof NetError && error.code === 'forbidden')) throw error
        this.queueEditRefused = true
      }
    }
    return this.replaceQueued(threadId, { ...current, quoteNote }, text, items.map((item) => item.id))
  }

  /**
   * An edit on a computer that does not let a phone edit: the new text is queued, the old message
   * removed (the copy goes again if that fails, so nothing is lost or doubled) and the copy moved to
   * the old one's place.
   */
  private async replaceQueued(threadId: string, current: QueuedMessage, text: string, order: string[]): Promise<QueueEditResult> {
    if (current.images?.length) throw new Error('This computer cannot edit a queued message with images. Remove it and send it again.')
    const copy = await this.enqueueItem(threadId, text, { ...(current.mode !== undefined ? { mode: current.mode } : {}), ...(current.quoteNote ? { quoteNote: current.quoteNote } : {}) })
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

  async sendSteersNow(threadId: string, { runId, waitRev }: SteerWaitRef): Promise<boolean> {
    // `ok: false` is no failure: the wait ended or changed before the tap arrived, and the thread shows what is so now.
    const answer = await this.leaf.rpc('queue.interrupt', { threadId, runId, waitRev }, { idem: crypto.randomUUID() })
    return isObject(answer) && answer.ok === true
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
    return readMessageImage((method, params) => this.pictureCall(method, params), threadId, { messageId }, index)
  }

  queuedImage(threadId: string, itemId: string, index: number): Promise<ThreadPicture> {
    return readMessageImage((method, params) => this.pictureCall(method, params), threadId, { queueItemId: itemId }, index)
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

  async readerApplet(threadId: string, messageId: string, fileId: string): Promise<AppletSubmission> {
    const value = await this.leaf.rpc('thread.handedFile', { threadId, messageId, fileId })
    return validateAppletSubmission({ ...(isObject(value) && isObject(value.applet) ? value.applet : {}), schemaVersion: 1 })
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

  /** The agent chat a thread belongs to: its messages are sent and stopped through the chat. */
  private chatOf(threadId: string): ListChat | undefined {
    return this.views.model<FollowedLists>(LISTS)?.current?.chats.find((chat) => chat.threadId === threadId && !chat.network)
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
    // The computer keeps it on the queue's item (`QueuedMessage.clientRequestId`); the older link does not take it.
    if (this.leaf.routedVersion) extras.requestId = idem
    checkCancelled(signal)
    let value: unknown
    try {
      value = await this.leaf.rpc('queue.enqueue', { threadId, content: await this.threadContent(content, options.quoteNote), ...extras }, { idem, signal })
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

  async compact(threadId: string, focus?: string): Promise<void> {
    // Only some agents can (Claude Code, Codex), and the computer's refusal for another doesn't say so.
    const usage = await this.leaf.rpc('orchestrator.contextUsage', { threadId }).catch(() => undefined)
    if (isObject(usage) && usage.canCompact === false) throw new NetError('unsupported', 'This thread’s agent can’t compact its context.')
    refusal(await this.leaf.rpc('threads.compact', { threadId, ...(focus ? { focus } : {}) }, { idem: crypto.randomUUID(), deadlineMs: COMPACT_DEADLINE_MS }))
  }

  async clearContext(threadId: string): Promise<void> {
    await this.requireRouted('threads.clearContext')
    refusal(await this.leaf.rpc('threads.clearContext', { threadId }, { idem: crypto.randomUUID() }))
  }

  async threadGoal(threadId: string, action: 'show' | 'set' | 'clear', text?: string, clientRequestId = crypto.randomUUID() as string): Promise<string | undefined> {
    await this.requireRouted('threads.goal')
    const value = await this.leaf.rpc('threads.goal', { threadId, action, ...(text !== undefined ? { text } : {}) }, { idem: clientRequestId })
    refusal(value)
    return isObject(value) && typeof value.text === 'string' && value.text ? value.text : undefined
  }

  async startSideChat(threadId: string, clientRequestId: string): Promise<string> {
    // Before version 2 the computer would make a plain fork of it instead.
    await this.requireRouted('thread.fork', 2)
    const value = await this.leaf.rpc('thread.fork', { sourceThreadId: threadId, sideChat: true, clientRequestId }, { idem: clientRequestId })
    return isObject(value) && typeof value.threadId === 'string' && value.threadId ? value.threadId : badAnswer('thread.fork')
  }

  /** Throws `upgrade_required` when the computer has no such call for other devices, or an older one. */
  private async requireRouted(method: string, version = 1): Promise<void> {
    if (!this.leaf.routedVersion || (await this.leaf.routedVersion(method)) < version) throw new NetError('upgrade_required', 'Update Mousse on this computer to do this from the phone.')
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

  /** queue.edit v3 keeps notes off older queue screens and out of the search index. */
  private async threadContent(content: string, note?: string): Promise<string> {
    if (!note || !this.leaf.routedVersion) return content
    const version = await this.leaf.routedVersion('queue.edit').catch(() => 0)
    return version >= 3 ? withQuoteNote(content, note) : content
  }

  /** An older computer has no row for the call (nor has a v1 link): it is never asked, so nothing is refused. */
  async noteHeard(threadId: string, parts: readonly HeardPart[]): Promise<void> {
    if (!this.leaf.routedVersion || (await this.leaf.routedVersion('threads.noteHeard')) < 1) return
    refusal(await this.leaf.rpc('threads.noteHeard', { threadId, parts }, { idem: crypto.randomUUID() }))
  }

  /**
   * Asks the computer to get the thread's agent ready for voice chat: nothing runs, no model is asked. Only a computer
   * that lists the call is asked (an older one, or one whose `net.info` cannot be read, is not); the computer's answer
   * says nothing the phone acts on, and its refusals come back as they are. With `current` false by the time `net.info`
   * is in (voice chat ended, or was refused meanwhile), nothing is sent.
   */
  async prepare(threadId: string, current?: () => boolean): Promise<void> {
    if (!(await this.offersPrepare().catch(() => false))) return
    // Checked right before the call, with nothing awaited in between.
    if (current && !current()) return
    await this.leaf.rpc(THREAD_PREPARE, { threadId })
  }

  private offersPrepare(): Promise<boolean> {
    const reading = (this.prepareOffered ??= (this.leaf.netInfo ? this.leaf.netInfo() : this.leaf.rpc('net.info', {})).then(
      (info) => isObject(info) && Array.isArray(info.remote) && info.remote.includes(THREAD_PREPARE),
      (error: unknown) => {
        if (this.prepareOffered === reading) this.prepareOffered = undefined
        throw error
      },
    ))
    return reading
  }

  onVoiceAsk(threadId: string, listener: (ask: VoiceAsk) => void): () => void {
    return this.views.hear(threadSubject(threadId), voiceAsksTo(listener))
  }

  async voiceAnswer(threadId: string, askId: string, values: VoiceValues): Promise<void> {
    refusal(await this.leaf.rpc('threads.voiceAnswer', { threadId, askId, values }, { idem: crypto.randomUUID() }))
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

  /** A send that failed after the phone stopped waiting: show it in the thread instead of dropping it. */
  private reportLate(threadId: string, error: unknown): void {
    if (error instanceof NetError && error.code === 'cancelled') return
    const message = error instanceof Error ? error.message : 'unknown error'
    this.followed(threadId)?.report(`The reply failed: ${message}`)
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
