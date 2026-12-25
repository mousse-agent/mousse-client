// A thread's secret requests, answered from the phone. An agent's `secret_request` asks the person for a secret; the
// computer that runs the thread keeps a private request for it, and its card takes the value there (mousse
// `src/shared/secretRequests.ts`, `SecretRequestCard.tsx`). A computer that offers phones the calls (`net.info`
// `remote`) lets this phone read a thread's open requests and answer them:
//
// - `secrets.requests.list` `{ threadId }` → `{ requests: SecretRequestView[] }`, never a value;
// - `secrets.requests.answer` `{ threadId, requestId, value, keep }` → `{ ok: true, name }`;
// - `secrets.requests.decline` `{ threadId, requestId }` → `{ ok: true }`;
// - `secrets.requests.useSaved` `{ threadId, requestId }` → `{ ok: true, name }`.
//
// A bot's go by its own calls, `bots.secrets.requests.*` with `{ botId, window: 'person' }` in place of `{ threadId }`,
// whichever of its turns asked. Here a bot stands where a thread id does as its `botSecretPlace`; only the calls
// themselves tell the two apart.
//
// A refusal comes back as `{ ok: false, code, error }` (`not_found`: the request no longer waits; `invalid`: the value
// can't be kept), in words that never repeat the value. A computer that does not offer the calls shows where to answer
// instead: on the computer.
//
// The value travels once per try, over the session's encrypted link, and lives only in the card's box until Save and
// in the sender's try until it settles (`SecretAnswerSender`). It is never put in a thread item, a status, a toast, a
// log or an error. Every try of one answer carries one idempotency key, so the computer takes it once. A try whose
// answer was lost asks for the result by that key first, without the value (`rpcResult`), and sends it again under the
// same key only when the computer can't say.
import { answerDelay } from './answerSender'
import type { ThreadNotes } from './backgroundWork'
import { BOT_PERSON_KEY, DEFAULT_SECFORM_EXPIRY, parseSecretShare } from './botSecrets'
import { VIEW_LIVE } from './liveViews'
// The key is also the call's id, so it must be a wire rpc id (`rpc_…`): a computer refuses any other as bad_request.
import { newId } from '../net/canonical'
import { isLinkDown, type ChatItem } from './types'
import { mousseToolOf } from '../ui/timeline/mousseTools'

/** How long a secret given in a thread is kept: this thread only, 24 hours, or saved in Settings for reuse. */
export type SecretKeep = 'thread' | 'day' | 'saved'

export const SECRET_KEEPS: readonly SecretKeep[] = ['thread', 'day', 'saved']

/** What the card selects first, as the desktop's does. */
export const DEFAULT_SECRET_KEEP: SecretKeep = 'day'

/**
 * How long a `day` secret is kept before the computer deletes it (the desktop's `SECRET_DAY_MS`). The computer sends no
 * duration with a request, so the phone's sheet says this one.
 */
export const SECRET_DAY_MS = 24 * 60 * 60 * 1000

/** A keep time in plain words: "24 hours", "1 hour", "7 days". */
export function keepDurationText(ms: number): string {
  const hours = Math.round(ms / 3_600_000)
  if (hours >= 48 && hours % 24 === 0) return `${hours / 24} days`
  return hours === 1 ? '1 hour' : `${hours} hours`
}

/** The shortest value the computer keeps (the desktop's `MIN_SECRET_VALUE_LENGTH`). */
export const MIN_SECRET_VALUE_LENGTH = 4

/** The largest value the computer keeps (the desktop's `MAX_KEY_VALUE_BYTES`). */
export const MAX_SECRET_VALUE_BYTES = 16 * 1024

const BOT_PLACE = 'bot:'

/** Where a bot's secret requests are asked for and answered, in place of a thread id. */
export const botSecretPlace = (botId: string): string => `${BOT_PLACE}${botId}`

/** The thread or the bot a place names, as the calls take it. */
export const secretPlaceOf = (place: string): { threadId: string } | { botId: string } =>
  place.startsWith(BOT_PLACE) ? { botId: place.slice(BOT_PLACE.length) } : { threadId: place }

/** The calls, as the computer names them. */
export const SECRET_REQUEST_METHODS = {
  list: 'secrets.requests.list',
  answer: 'secrets.requests.answer',
  decline: 'secrets.requests.decline',
  useSaved: 'secrets.requests.useSaved',
} as const

/** The call for a place: a thread's, or the bot's own. */
const placeMethod = (place: string, call: keyof typeof SECRET_REQUEST_METHODS): string =>
  'botId' in secretPlaceOf(place) ? `bots.${SECRET_REQUEST_METHODS[call]}` : SECRET_REQUEST_METHODS[call]

/** What a call names of a place. A bot's says it comes from a person, as its other secret calls do. */
const placeParams = (place: string): Record<string, unknown> => {
  const named = secretPlaceOf(place)
  return 'botId' in named ? { ...named, [BOT_PERSON_KEY]: 'person' } : named
}

/** Shares a key pasted into a thread's composer with that thread: `{ threadId, fields, values, expiry }` → `{ share }`. */
export const SHARE_SECRET_METHOD = 'secrets.share'

/** What a request is bound to: a service the secret may only be read from, or a site it signs in to. */
export interface SecretBindingView {
  host: string
  service?: string
  signIn?: true
}

/** One open request, as the card shows it. Never holds a value. */
export interface SecretRequestView {
  requestId: string
  threadId: string
  /** What the agent asks for, e.g. "Resend API key". */
  label: string
  /** Why the agent needs it. */
  reason: string
  /** Where to create it (http or https only). */
  link?: string
  /** What it should look like, e.g. "starts with re_". */
  format?: string
  /** The name it is kept under. */
  name: string
  /** A saved secret already has this name: the card offers to use it instead. */
  savedExists: boolean
  /** The agent stopped waiting for it (its turn ended); the computer still takes an answer. */
  detached?: true
  binding?: SecretBindingView
  createdAt?: string
}

/** A `secret_request` of a computer that takes no answer from a phone: the card says where to answer it. */
export interface SecretRequestElsewhere {
  /** The tool call's item id. */
  id: string
  label: string
}

/** What the person answered on a card, or a key pasted in the composer shared with the thread (`share`). Only `value` and `share` carry a secret. */
export type SecretChoice = { kind: 'value'; value: string; keep: SecretKeep } | { kind: 'share'; name: string; value: string } | { kind: 'use_saved' } | { kind: 'decline' }

/** The secret a choice carries, if any. */
export const secretOfChoice = (choice: SecretChoice): string | undefined => ('value' in choice ? choice.value : undefined)

export interface SecretAnswer {
  threadId: string
  requestId: string
  choice: SecretChoice
}

/** The computer's answer to one try: kept (under `name`), or refused in words that never repeat the value. */
export type SecretReply = { ok: true; name?: string } | { ok: false; code: string; message?: string }

/** How an answer ended. Never holds a value. */
export type SecretAnswerOutcome =
  | { ok: true; kind: SecretChoice['kind']; name?: string }
  /** The request no longer waits: answered elsewhere, or its turn ended. */
  | { ok: false; reason: 'closed' }
  /** The computer refused it: nothing was kept. `message` never repeats the value. */
  | { ok: false; reason: 'refused'; message: string }
  /** The computer could not be reached in time: nothing was sent, or nothing arrived. */
  | { ok: false; reason: 'not_sent'; delay: 'offline' | 'busy' | 'slow' }
  /** The answer may have reached the computer, but it did not confirm it in time. */
  | { ok: false; reason: 'uncertain' }
  /** This computer takes no secret from a phone: it is answered on the computer. */
  | { ok: false; reason: 'answer_on_computer' }

/** What a card shows of its answer: on its way, or how it ended. */
export interface SecretAnswerStatus {
  sending: boolean
  /** Still being sent after `quietMs`, and why it has not got through yet: the card says so calmly. */
  delay?: 'offline' | 'busy' | 'slow'
  outcome?: SecretAnswerOutcome
}

/** Whether a computer offers phones the calls: undefined while it could not be read. */
export interface SecretRequestSupport {
  offered: boolean
  useSaved: boolean
  /** Whether this phone may share a key pasted in the composer with the thread (`secrets.share`). */
  share?: boolean
}

/** The words a refusal says when its own words would repeat the value, or say nothing. */
export const SECRET_NOT_SAVED = 'The secret could not be saved. Nothing was stored.'

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined)

/** Why a typed value can't be kept, or undefined when it can. Never repeats the value (the desktop's check). */
export function secretValueProblem(value: string): string | undefined {
  if (value.length === 0) return 'Enter the secret.'
  if (value.length < MIN_SECRET_VALUE_LENGTH) return `A secret is at least ${MIN_SECRET_VALUE_LENGTH} characters.`
  if (value.includes('\u0000')) return 'A secret cannot hold a NUL character.'
  if (new TextEncoder().encode(value).length > MAX_SECRET_VALUE_BYTES) return 'A secret holds at most 16 KB.'
  return undefined
}

export function secretKeepLabel(keep: SecretKeep): string {
  return keep === 'thread' ? 'This thread only' : keep === 'day' ? '24 hours' : 'Save in Settings'
}

/** The card's one line on where the value is kept and for how long, about the computer by name. */
export function secretKeepLine(keep: SecretKeep, computerName?: string, bound?: string): string {
  const where = computerName?.trim() || 'the computer'
  const access = bound ? `${bound} never sees it.` : 'The agent can use it but never shows it in the chat.'
  switch (keep) {
    case 'thread':
      return `Kept on ${where} for this thread only, and deleted with the thread. ${access}`
    case 'day':
      return `Kept on ${where} for 24 hours, then deleted. ${access}`
    case 'saved':
      return `Kept on ${where} until you remove it in Settings → Agents → Secrets. ${access}`
  }
}

/** A link a card may open: http or https only. */
export function safeSecretLink(link: unknown): string | undefined {
  if (typeof link !== 'string' || link.length > 2048) return undefined
  try {
    const url = new URL(link)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : undefined
  } catch {
    return undefined
  }
}

/** One request of a `secrets.requests.list` reply, or undefined for one this phone can't show. Drops anything else. */
export function parseSecretRequest(value: unknown, threadId: string): SecretRequestView | undefined {
  if (!isObject(value)) return undefined
  const requestId = text(value.requestId)
  const name = text(value.name)
  if (!requestId || !name) return undefined
  // A bot's requests name the thread of its chat on the computer; asked for by the bot, all of them are its own.
  if (value.threadId !== undefined && value.threadId !== threadId && 'threadId' in secretPlaceOf(threadId)) return undefined
  const binding = isObject(value.binding) && text(value.binding.host)
    ? {
        host: text(value.binding.host)!,
        ...(text(value.binding.service) ? { service: text(value.binding.service)! } : {}),
        ...(value.binding.signIn === true ? { signIn: true as const } : {}),
      }
    : undefined
  const link = safeSecretLink(value.link)
  return {
    requestId,
    threadId,
    label: text(value.label) ?? name,
    reason: text(value.reason) ?? '',
    ...(link ? { link } : {}),
    ...(text(value.format) ? { format: text(value.format)! } : {}),
    name,
    savedExists: value.savedExists === true,
    ...(value.detached === true ? { detached: true as const } : {}),
    ...(binding ? { binding } : {}),
    ...(text(value.createdAt) ? { createdAt: text(value.createdAt)! } : {}),
  }
}

/** The requests a `secrets.requests.list` reply holds. */
export function secretRequestsOf(reply: unknown, threadId: string): SecretRequestView[] {
  const requests = isObject(reply) && Array.isArray(reply.requests) ? reply.requests : undefined
  if (!requests) throw new Error('The computer sent an unexpected answer to secrets.requests.list.')
  return requests.flatMap((entry) => parseSecretRequest(entry, threadId) ?? [])
}

/**
 * The computer's answer to an answer, decline or use-saved call. A reply without `ok` that names the secret is taken
 * as kept (the computer's own window gets `{ name }`); anything else this phone can't read says nothing certain.
 */
export function secretReplyOf(reply: unknown): SecretReply | undefined {
  if (!isObject(reply)) return undefined
  if (reply.ok === false) {
    const code = text(reply.code) ?? 'refused'
    const message = text(reply.error) ?? text(reply.message)
    return { ok: false, code, ...(message ? { message } : {}) }
  }
  if (reply.ok === true || text(reply.name)) return { ok: true, ...(text(reply.name) ? { name: text(reply.name)! } : {}) }
  return undefined
}

/** The answer to a shared key: the name it is kept under. */
function shareReplyOf(reply: unknown): SecretReply | undefined {
  const name = isObject(reply) ? parseSecretShare(reply.share)?.names[0] : undefined
  return name ? { ok: true, name } : undefined
}

/**
 * Words safe to show for an error or refusal: any whose words would repeat the value (or a part of it four characters
 * or longer) say `SECRET_NOT_SAVED` instead.
 */
export function withoutSecret(message: string | undefined, value: string | undefined): string {
  const words = message?.trim()
  if (!words) return SECRET_NOT_SAVED
  if (!value) return words
  if (words.includes(value)) return SECRET_NOT_SAVED
  // A refusal may quote a piece of what was typed (a prefix, a line).
  for (const piece of value.split(/\s+/)) if (piece.length >= MIN_SECRET_VALUE_LENGTH && words.includes(piece)) return SECRET_NOT_SAVED
  return words
}

/** Codes that say the computer will not take this from a phone: it is answered on the computer. */
const NOT_FROM_PHONE = new Set(['unknown_method', 'forbidden', 'method_not_found'])
/** Codes that say the request no longer waits there. */
const CLOSED = new Set(['not_found', 'stream_unknown', 'gone', 'expired', 'already_answered'])

/** How a reply ends an answer. `value` is the answer's own, kept out of the words. */
export function secretOutcomeOf(reply: SecretReply, choice: SecretChoice): SecretAnswerOutcome {
  if (reply.ok) return { ok: true, kind: choice.kind, ...(reply.name ? { name: reply.name } : {}) }
  if (CLOSED.has(reply.code)) return { ok: false, reason: 'closed' }
  if (NOT_FROM_PHONE.has(reply.code)) return { ok: false, reason: 'answer_on_computer' }
  return { ok: false, reason: 'refused', message: withoutSecret(reply.message, secretOfChoice(choice)) }
}

/** A thrown error that is the computer's refusal, as a reply; undefined for one that only says it did not get there. */
export function secretRefusalOf(error: unknown): SecretReply | undefined {
  if (answerDelay(error)) return undefined
  const code = (error as { code?: unknown } | undefined)?.code
  const message = error instanceof Error ? error.message : undefined
  return { ok: false, code: typeof code === 'string' && code ? code : 'refused', ...(message ? { message } : {}) }
}

/** Whether a tool call item is a `secret_request`, however its runtime named it. */
export function isSecretRequestCall(item: ChatItem): boolean {
  if (item.role !== 'tool' && item.kind !== 'tool') return false
  if (mousseToolOf(item.tool) === 'secret_request') return true
  const raw = (item.tool?.rawName ?? item.toolName ?? '').split('__').pop()?.split('.').pop()
  return raw === 'secret_request' && (item.tool?.server === 'mousse' || /mousse/.test(item.toolName ?? ''))
}

/**
 * The `secret_request` calls of the newest turn still waiting for the person: the items after the last message of the
 * person whose call has not ended. An older turn's request is never shown again.
 */
export function waitingSecretCalls(items: readonly ChatItem[]): SecretRequestElsewhere[] {
  const out: SecretRequestElsewhere[] = []
  for (let at = items.length - 1; at >= 0; at--) {
    const item = items[at]!
    if (item.role === 'user') break
    if (!isSecretRequestCall(item) || item.status !== 'streaming' || item.tool?.interrupted) continue
    const input = item.tool?.input ?? {}
    out.unshift({ id: item.id, label: text(input.label) ?? 'a secret' })
  }
  return out
}

type Rpc = (method: string, params: Record<string, unknown>, options?: { id?: string; idem?: string; replay?: boolean; signal?: AbortSignal; notAfter?: number }) => Promise<unknown>
type RpcResult = (id: string, method: string) => Promise<unknown>

/** One try of an answer: its key, whether an earlier try may have reached the computer, and when it must not go. */
export interface SecretTry {
  key: string
  /** An earlier try may have got there: ask for its result by the key before sending the value again. */
  sentBefore: boolean
  /** Called once the try is about to go to the computer: a try stopped after this may have got there. */
  onSent?(): void
  signal?: AbortSignal
  notAfter?: number
}

/** The calls a session offers for a thread's secret requests. */
export interface SecretRequestsApi {
  /** Whether the computer offers phones these calls for a thread or a bot, read once per session from its `net.info`. */
  support(threadId: string): Promise<SecretRequestSupport | undefined>
  /** The thread's open requests. Throws when they can't be read. */
  list(threadId: string): Promise<SecretRequestView[]>
  /**
   * One try of an answer. Resolves with the computer's answer (a refusal too); throws only when it did not get there
   * or its outcome is unknown.
   */
  send(answer: SecretAnswer, attempt: SecretTry): Promise<SecretReply>
  /**
   * Calls `listener` whenever the thread's requests may have changed: one opened or ended on any device, or its live
   * view caught up. Only while the thread is open. Returns the stop.
   */
  watch?(threadId: string, listener: () => void): () => void
}

/** The notice on a thread's live view when its secret requests open or end. */
export const SECRET_REQUESTS_CHANGED = 'secrets.requests.changed'

const methodOf = ({ threadId, choice }: SecretAnswer): string =>
  choice.kind === 'share' ? SHARE_SECRET_METHOD : placeMethod(threadId, choice.kind === 'value' ? 'answer' : choice.kind === 'use_saved' ? 'useSaved' : 'decline')

/** `secrets.requests.*`, and a bot's `bots.secrets.requests.*`, over a computer session. */
export class SessionSecretRequests implements SecretRequestsApi {
  private supported?: Promise<{ thread: SecretRequestSupport; bot: SecretRequestSupport } | undefined>

  constructor(
    private readonly rpc: Rpc,
    private readonly rpcResult?: RpcResult,
    private readonly notes?: ThreadNotes,
  ) {}

  watch(threadId: string, listener: () => void): () => void {
    return this.notes?.(threadId, (note) => { if (note.type === SECRET_REQUESTS_CHANGED || note.type === VIEW_LIVE) listener() }) ?? (() => undefined)
  }

  async support(threadId: string): Promise<SecretRequestSupport | undefined> {
    const found = await this.readSupport()
    return 'botId' in secretPlaceOf(threadId) ? found?.bot : found?.thread
  }

  private readSupport(): NonNullable<typeof this.supported> {
    const none = { thread: { offered: false, useSaved: false }, bot: { offered: false, useSaved: false } }
    // `net.info` lists the calls whether or not this phone may work on threads there, which sharing a secret needs. A
    // computer that does not say lets the phone try, and says why if not.
    const mine = this.supported ? undefined : this.rpc('bridge.access.mine', {}).catch(() => undefined)
    this.supported ??= this.rpc('net.info', {}).then(
      async (info) => {
        if (!isObject(info) || !Array.isArray(info.remote)) {
          // A reply without its method list says nothing either way: read it again next time.
          if (!isObject(info)) this.supported = undefined
          return isObject(info) ? none : undefined
        }
        const access = await mine
        const methods = new Set(info.remote.filter((entry): entry is string => typeof entry === 'string'))
        const offered = methods.has(SECRET_REQUEST_METHODS.list) && methods.has(SECRET_REQUEST_METHODS.answer) && methods.has(SECRET_REQUEST_METHODS.decline)
        // The bot calls come together, and are listed with the computer's other bot calls.
        const bots = isObject(info.bots) && `bots.${SECRET_REQUEST_METHODS.list}` in info.bots
        const bot = { offered: bots, useSaved: bots }
        return { bot, thread: { offered, useSaved: offered && methods.has(SECRET_REQUEST_METHODS.useSaved), share: isObject(info.routed) && SHARE_SECRET_METHOD in info.routed && !(isObject(access) && access.work === false) } }
      },
      (error: unknown) => {
        // A computer from before net.info refuses it: an older one, without these calls. Anything else is asked again.
        if ((error as { code?: unknown } | undefined)?.code === 'forbidden') return none
        this.supported = undefined
        return undefined
      },
    )
    return this.supported
  }

  /** What this phone may do there changed: asked again. */
  invalidateAccess(): void {
    this.supported = undefined
  }

  async list(threadId: string): Promise<SecretRequestView[]> {
    return secretRequestsOf(await this.rpc(placeMethod(threadId, 'list'), placeParams(threadId)), threadId)
  }

  async send(answer: SecretAnswer, attempt: SecretTry): Promise<SecretReply> {
    const method = methodOf(answer)
    const replyOf = answer.choice.kind === 'share' ? shareReplyOf : secretReplyOf
    if (attempt.sentBefore && this.rpcResult) {
      // The first try may have been taken: its result, by its key, without the value. A computer that can't say
      // (no result kept yet, or none at all) is sent the answer again under the same key.
      try {
        const found = replyOf(await this.rpcResult(attempt.key, method))
        if (found) return found
      } catch (error) {
        if (isLinkDown(error)) throw error
      }
    }
    // A pasted key belongs to the thread, not to a request: its call names no request.
    const params: Record<string, unknown> = answer.choice.kind === 'share'
      ? { threadId: answer.threadId, fields: [{ name: answer.choice.name }], values: [answer.choice.value], expiry: DEFAULT_SECFORM_EXPIRY }
      : { ...placeParams(answer.threadId), requestId: answer.requestId }
    if (answer.choice.kind === 'value') {
      params.value = answer.choice.value
      params.keep = answer.choice.keep
    }
    let reply: unknown
    try {
      reply = await this.rpc(method, params, {
        id: attempt.key,
        idem: attempt.key,
        // A path lost on the way does not send the value again by itself: the next try asks for the result first.
        replay: false,
        ...(attempt.signal ? { signal: attempt.signal } : {}),
        ...(attempt.notAfter !== undefined ? { notAfter: attempt.notAfter } : {}),
      })
    } catch (error) {
      const refusal = secretRefusalOf(error)
      if (refusal) return refusal
      throw error
    }
    const parsed = replyOf(reply)
    // An answer this phone can't read may still mean it was kept: the next try asks for it by its key.
    if (!parsed) throw Object.assign(new Error('The computer sent an unexpected answer.'), { code: 'outcome_uncertain' })
    return parsed
  }
}

/** How long a tap only shows "Sending…" before the card says why it has not got through yet (`ANSWER_QUIET_MS`). */
export const SECRET_ANSWER_QUIET_MS = 45_000
/** How long an answer goes on being tried before the card says it did not get through (`ANSWER_KEEP_TRYING_MS`). */
export const SECRET_ANSWER_WINDOW_MS = 30 * 60_000

export interface SecretAnswerSenderOptions {
  /** One try. Throws what the link threw when it did not get there or its outcome is unknown. */
  attempt(answer: SecretAnswer, attempt: SecretTry & { urgent: boolean }): Promise<SecretReply>
  /** How long to keep trying, from the tap. */
  windowMs?: number
  /** How long the card only says "Sending…". */
  quietMs?: number
  /** Why an answer cannot go right now whatever its last try said, such as `offline` while the link is down. */
  delayNow?(): 'offline' | 'busy' | 'slow' | undefined
  firstWaitMs?: number
  maxWaitMs?: number
  /** A fresh key for a new answer. */
  newKey?(): string
}

interface Sending {
  threadId: string
  withdrawn: AbortController
  promise: Promise<SecretAnswerOutcome>
  wake?: () => void
}

const NO_STATUS: Readonly<Record<string, SecretAnswerStatus>> = Object.freeze({})

/**
 * Sends answers to secret requests for one computer, so one keeps going while its thread reconnects or is closed. Each
 * answer has one key for every try; the tries go on quietly, with backoff, for `windowMs` from the tap, then the card
 * is told calmly that it did not get through. Nothing here keeps a value once its answer settles, and no status holds
 * one.
 */
export class SecretAnswerSender {
  private readonly sending = new Map<string, Sending>()
  private statuses: Readonly<Record<string, SecretAnswerStatus>> = NO_STATUS
  private readonly listeners = new Set<() => void>()
  private readonly settledListeners = new Set<(answer: { threadId: string; requestId: string; outcome: SecretAnswerOutcome }) => void>()

  constructor(private readonly options: SecretAnswerSenderOptions) {}

  /** Every request's status, by request id: the same object until something changes, for useSyncExternalStore. */
  readonly snapshot = (): Readonly<Record<string, SecretAnswerStatus>> => this.statuses

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Follows every answer's end, for the screen to read the thread's requests again. Never told a value. */
  onSettled(listener: (answer: { threadId: string; requestId: string; outcome: SecretAnswerOutcome }) => void): () => void {
    this.settledListeners.add(listener)
    return () => { this.settledListeners.delete(listener) }
  }

  /** Sends an answer; while one to the same request is on its way, a tap tries it again at once and waits for it. */
  send(answer: SecretAnswer): Promise<SecretAnswerOutcome> {
    const current = this.sending.get(answer.requestId)
    if (current) {
      current.wake?.()
      return current.promise
    }
    const entry = { threadId: answer.threadId, withdrawn: new AbortController() } as Sending
    entry.promise = this.run(answer, this.options.newKey?.() ?? newId('rpc'), entry)
    this.sending.set(answer.requestId, entry)
    this.setStatus(answer.requestId, { sending: true })
    return entry.promise
  }

  /** Forgets a request's status (its card closed): what a later card shows starts fresh. */
  forget(requestId: string): void {
    if (this.sending.has(requestId)) return
    this.setStatus(requestId, undefined)
  }

  /** Stops every answer still being sent (the computer removed this phone, or the account changed). */
  cancelAll(): void {
    for (const entry of this.sending.values()) {
      entry.withdrawn.abort()
      entry.wake?.()
    }
    this.statuses = NO_STATUS
    this.emit()
  }

  /** How many answers are on their way. */
  pending(): number {
    return this.sending.size
  }

  private async run(answer: SecretAnswer, key: string, entry: Sending): Promise<SecretAnswerOutcome> {
    const windowMs = this.options.windowMs ?? SECRET_ANSWER_WINDOW_MS
    const startedAt = Date.now()
    const notAfter = startedAt + windowMs
    let sentBefore = false
    let delay: 'offline' | 'busy' | 'slow' = 'offline'
    let failedOnce = false
    let quiet = true
    const tellDelay = () => {
      if (quiet || this.sending.get(answer.requestId) !== entry) return
      const now = this.options.delayNow?.()
      if (now) delay = now
      if (failedOnce || now) this.setStatus(answer.requestId, { sending: true, delay })
    }
    const quietTimer = setTimeout(() => {
      quiet = false
      tellDelay()
    }, this.options.quietMs ?? SECRET_ANSWER_QUIET_MS)
    // Out of time, a try still waiting for its path stops too: nothing goes after the window, even after a sleep.
    const deadline = setTimeout(() => {
      entry.withdrawn.abort()
      entry.wake?.()
    }, windowMs)
    let outcome: SecretAnswerOutcome | undefined
    try {
      for (let tries = 0; !outcome; tries += 1) {
        if (entry.withdrawn.signal.aborted || Date.now() >= notAfter) break
        try {
          const reply = await this.options.attempt(answer, { key, sentBefore, urgent: tries === 0, signal: entry.withdrawn.signal, notAfter, onSent: () => { sentBefore = true } })
          outcome = secretOutcomeOf(reply, answer.choice)
          break
        } catch (error) {
          // A try that waited for the link sent nothing; any other may have got there.
          if (!isLinkDown(error) && (error as { code?: unknown } | undefined)?.code !== 'cancelled') sentBefore = true
          const why = answerDelay(error)
          if (!why) {
            outcome = { ok: false, reason: 'refused', message: withoutSecret(error instanceof Error ? error.message : undefined, secretOfChoice(answer.choice)) }
            break
          }
          delay = why
          failedOnce = true
          tellDelay()
        }
        const pause = Math.min(this.options.maxWaitMs ?? 8_000, (this.options.firstWaitMs ?? 500) * 2 ** Math.min(tries, 8))
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, pause)
          entry.wake = () => {
            clearTimeout(timer)
            resolve()
          }
        })
        entry.wake = undefined
      }
    } finally {
      clearTimeout(deadline)
      clearTimeout(quietTimer)
    }
    // Out of time: one that may have got there is not called unsent.
    outcome ??= sentBefore ? { ok: false, reason: 'uncertain' } : { ok: false, reason: 'not_sent', delay }
    if (this.sending.get(answer.requestId) === entry) this.sending.delete(answer.requestId)
    // Withdrawn by `cancelAll`: nothing is said.
    if (!entry.withdrawn.signal.aborted || Date.now() >= notAfter) this.setStatus(answer.requestId, { sending: false, outcome })
    for (const listener of [...this.settledListeners]) listener({ threadId: answer.threadId, requestId: answer.requestId, outcome })
    return outcome
  }

  private setStatus(requestId: string, status: SecretAnswerStatus | undefined): void {
    if (!status && !(requestId in this.statuses)) return
    const { [requestId]: _old, ...rest } = this.statuses
    this.statuses = status ? { ...rest, [requestId]: status } : rest
    this.emit()
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }
}
