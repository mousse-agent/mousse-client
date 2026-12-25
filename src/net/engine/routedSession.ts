// A `SessionLink` over an engine pairing: `RealComputerSession`'s v1 calls are sent as the routed rows desktop's
// engine owner serves (`ENGINE_OWNER_METHODS`), and routed replies are unwrapped (and reassembled when paged).
import { fromB64url, fromUtf8, equalBytes, utf8 } from '../bytes'
import { newId } from '../canonical'
import { sha256 } from '../crypto'
import { checkCancelled, NetError } from '../errors'
import type { LiveSubject } from '../live'
import type { LiveOpened } from '../liveReader'
import type { RpcOptions, SessionLink, SessionState, StagedValue } from '../session'
import type { BotFileReadOptions, EngineClient, LiveViewHandlers } from './client'
import { ThreadViewStream, type ThreadViewHandlers } from './threadView'
import { Gate } from '../gate'
import type { ComputerId } from '../ref'

/**
 * Pages of a paged routed reply fetched at once. A page is 45 KiB: eight cover a relay's round trip at its usual
 * speed, so a large reply (a picture's piece, a long history page) comes about as fast as the link allows.
 */
export const PAGE_CONCURRENCY = 8
/** `net.info`'s `replyBlob` from which a paged reply is read whole (`mousse.blob` `{ t: 'reply', id }`). */
export const REPLY_BLOB_VERSION = 1
/** Paged replies read whole at once over one link: the computer takes 2 per caller (`routedReplyReadsPerCaller`). */
export const WHOLE_REPLIES_IN_FLIGHT = 2
/** Bot files read whole at once per device, as the computer serves them. */
export const BOT_FILE_READS_IN_FLIGHT = 2
/** Pages fetched at once over every paged reply of one link: well within the calls a computer takes at once. */
export const PAGES_IN_FLIGHT = 8
export const PAGED_REPLY_MAX_BYTES = 32 * 1024 * 1024
const MAX_PAGES = 4096

/** The key of a routed call that names the values sent ahead of it: `{ stagedValues: { images: 'stg_…' } }`. */
export const ROUTED_STAGED_KEY = 'stagedValues'
/** The largest value one send may carry, and the most values one call may name (desktop's `routed.ts`). */
export const ROUTED_STAGE_ITEM_BYTES = 25 * 1024 * 1024
export const ROUTED_STAGED_MAX_PER_CALL = 4
/** The routed row version from which a call may name staged values. */
const STAGED_SINCE = 2
/** How many times a send is opened again after the computer lost track of its bytes. */
const SEND_ROUNDS = 3
const STAGE_ID = /^stg_[0-9a-f]{32}$/

const hexOf = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

/** The id of one send: the same for every attempt of the same request (`idem`), as the desktop derives it. */
export function sendIdOf(method: string, idem: string): string {
  return `snd_${hexOf(sha256(utf8(`${method}\n${idem}`))).slice(0, 32)}`
}

/** A staged value as the computer reads it back: the JSON text of the value, and its size and digest. */
export function stagedValueOf(value: unknown): StagedValue & { bytes: Uint8Array } {
  return stagedBytesOf(utf8(JSON.stringify(value)))
}

/**
 * One value of a send: its size and digest as the computer checks them, and its bytes from an offset, a piece at a
 * time. A file's bytes are read from the phone's storage only while they go up (`stagedFileOf`), so no file is ever
 * in memory whole, however large.
 */
export type { StagedValue }

/** Bytes already in memory as a value of a send. */
export function stagedBytesOf(bytes: Uint8Array): StagedValue & { bytes: Uint8Array } {
  return {
    bytes,
    size: bytes.byteLength,
    blob: `blb_${hexOf(sha256(bytes))}`,
    chunks: async function* (from) {
      yield bytes.subarray(from)
    },
  }
}

/** Whether a value of `stageValues` is a value of a send already (a file), rather than JSON to send as its text. */
export function isStagedValue(value: unknown): value is StagedValue {
  const staged = value as Partial<StagedValue> | null
  return typeof staged === 'object' && staged !== null && typeof staged.chunks === 'function' && typeof staged.blob === 'string' && Number.isSafeInteger(staged.size)
}

/** The digest the computer checks a value's bytes against (`blb_` and their SHA-256). */
export function blobIdOf(bytes: Uint8Array): string {
  return `blb_${hexOf(sha256(bytes))}`
}

/** A write the computer took no part of, or found damaged: opening the send again says where it stands. */
function bytesLost(error: unknown): boolean {
  if (!(error instanceof NetError)) return false
  if (error.code === 'conflict') return ['stage_corrupt', 'stage_offset', 'stage_not_found'].includes(error.reason ?? '')
  return false
}

/** Methods the engine owner serves as themselves (no routed twin). */
const PASSTHROUGH_EXACT = new Set(['net.info', 'bridge.access.mine', 'bridge.dispatch'])
const PASSTHROUGH_PREFIXES = ['bots.', 'speech.']

export function isPassthroughMethod(method: string): boolean {
  return PASSTHROUGH_EXACT.has(method) || PASSTHROUGH_PREFIXES.some((prefix) => method.startsWith(prefix))
}

export interface RoutedCall {
  method: string
  params: unknown
  /** Whether the reply is a routed `{ ok, result | error | paged }` to unwrap. */
  routed: boolean
}

const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {}

/** What a v1 call is sent as to an engine owner. */
export function routedCall(method: string, params: unknown, options: RpcOptions = {}): RoutedCall {
  if (isPassthroughMethod(method)) return { method, params, routed: false }
  switch (method) {
    case 'reply.page':
      return { method: 'routed.page', params, routed: true }
    case 'usage.history': {
      const { agent, ...rest } = obj(params)
      return { method: 'routed.usage.history', params: agent === undefined ? rest : { ...rest, provider: agent }, routed: true }
    }
    // v1's `run` names a v1 send the engine owner never saw: the routed steer and Stop act on the current run.
    case 'orchestrator.steer':
    case 'orchestrator.abort': {
      const { run: _run, ...rest } = obj(params)
      return { method: `routed.${method}`, params: rest, routed: true }
    }
    case 'orchestrator.send': {
      const sent = obj(params)
      if (options.id && sent.clientRequestId === undefined) sent.clientRequestId = options.id
      return { method: 'routed.orchestrator.send', params: sent, routed: true }
    }
    default:
      return { method: method.startsWith('routed.') ? method : `routed.${method}`, params: params ?? {}, routed: true }
  }
}

interface Paged {
  id: string
  bytes: number
  pages: number
  sha256: string
}

function refusal(error: unknown): NetError {
  const { code, message, reason, details } = obj(error)
  const word = typeof code === 'string' && /^[a-z_]{1,64}$/.test(code) ? code : 'bad_request'
  // Why a refusal happened when the computer says (a `forbidden` one's `capability`, `work_off`), else its code.
  const why = typeof reason === 'string' && /^[a-z_]{1,64}$/.test(reason) ? reason : word
  // The file a refused message names (`file_unsupported`, `file_too_large`), so the phone can point at it, and what an
  // archive would stop (`thread_busy`), so it can say so.
  const { file, blockers } = obj(details)
  const kept = {
    ...(typeof file === 'string' && file.length <= 1024 ? { file } : {}),
    ...(Array.isArray(blockers) ? { blockers } : {}),
  }
  return new NetError(word, typeof message === 'string' && message.trim() ? message : word, { reason: why, ...(Object.keys(kept).length ? { details: kept } : {}) })
}

function pagedOf(value: Record<string, unknown>): Paged | undefined {
  const paged = obj(value.paged)
  if (value.ok !== true || value.paged === undefined) return undefined
  const { id, bytes, pages, sha256: hash } = paged
  if (
    typeof id !== 'string' ||
    typeof hash !== 'string' ||
    !/^[0-9a-f]{64}$/.test(hash) ||
    !Number.isSafeInteger(bytes) ||
    (bytes as number) < 1 ||
    (bytes as number) > PAGED_REPLY_MAX_BYTES ||
    !Number.isSafeInteger(pages) ||
    (pages as number) < 1 ||
    (pages as number) > MAX_PAGES
  )
    throw new NetError('bad_request', 'A paged reply is not readable.')
  return { id, bytes: bytes as number, pages: pages as number, sha256: hash }
}

/**
 * Puts a paged reply back together, fetching `PAGE_CONCURRENCY` pages at a time, and checks its length and hash.
 * A failure is thrown, never a partial reply.
 */
export async function reassemblePaged(paged: Paged, fetchPage: (id: string, index: number) => Promise<unknown>): Promise<unknown> {
  const parts: Uint8Array[] = new Array(paged.pages)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < paged.pages) {
      const index = next++
      const page = obj(await fetchPage(paged.id, index))
      if (page.index !== index || typeof page.data !== 'string') throw new NetError('bad_request', 'A page came out of order.')
      parts[index] = fromBase64(page.data)
    }
  }
  await Promise.all(Array.from({ length: Math.min(PAGE_CONCURRENCY, paged.pages) }, worker))
  const received = parts.reduce((sum, part) => sum + part.byteLength, 0)
  if (received !== paged.bytes) throw new NetError('bad_request', 'A paged reply has the wrong length.')
  const whole = new Uint8Array(received)
  let at = 0
  for (const part of parts) {
    whole.set(part, at)
    at += part.byteLength
  }
  return wholePaged(paged, whole)
}

/** What a paged reply's bytes hold, read whole or put together from its pages: checked against its length and hash. */
export function wholePaged(paged: Paged, whole: Uint8Array): unknown {
  if (whole.byteLength !== paged.bytes) throw new NetError('bad_request', 'A paged reply has the wrong length.')
  const expected = new Uint8Array((paged.sha256.match(/../g) ?? []).map((pair) => parseInt(pair, 16)))
  if (!equalBytes(sha256(whole), expected)) throw new NetError('bad_request', 'A paged reply does not match its hash.')
  try {
    return JSON.parse(fromUtf8(whole))
  } catch {
    throw new NetError('bad_request', 'A paged reply is not readable.')
  }
}

/**
 * A paged reply read whole on the bulk lane when `readWhole` is given (the computer says `replyBlob`), else page by
 * page. A whole read that fails for any reason but a cancel (its bytes not matching included) is read in pages: a computer that turned out not to serve
 * it, or a stream cut short, still answers, and one no longer held is refused as its pages are (desktop's
 * `readPagedReply`).
 */
export async function readPaged(
  paged: Paged,
  fetchPage: (id: string, index: number) => Promise<unknown>,
  readWhole?: (id: string) => Promise<Uint8Array>,
): Promise<unknown> {
  if (readWhole) {
    try {
      // Bytes that don't match the reply's length or hash are read again in pages too.
      return wholePaged(paged, await readWhole(paged.id))
    } catch (error) {
      if ((error instanceof NetError && error.code === 'cancelled') || (error instanceof Error && error.name === 'AbortError')) throw error
    }
  }
  return reassemblePaged(paged, fetchPage)
}

function fromBase64(data: string): Uint8Array {
  return fromB64url(data.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''))
}

export interface RoutedSessionOptions {
  accessChanges?: boolean
  /** The computer id the computer proved in this session's hello; absent for a computer that proves none yet. */
  computer?: ComputerId
}

export class RoutedSessionLink implements SessionLink {
  private stateValue: SessionState
  private closeError?: Error
  private readonly stateListeners = new Set<(state: SessionState) => void>()
  private readonly closeListeners = new Set<(error?: Error) => void>()
  /** The computer's `net.info`, read once for the routed versions a call's keys need. */
  private info?: Promise<Record<string, unknown>>
  /** `info` once it has answered. */
  private infoKnown?: Record<string, unknown>
  private readonly accessChanges: boolean
  private access?: Promise<unknown>
  /** Pages of paged replies being fetched, over every reply. */
  private readonly pages = new Gate(PAGES_IN_FLIGHT)
  /** Paged replies being read whole; a third, rather than wait behind them or be refused for room, is read in pages. */
  private readonly wholeReads = new Gate(WHOLE_REPLIES_IN_FLIGHT)
  /** Bot files read whole; the computer serves two at once per device, so a third is refused here at once. */
  private readonly botFileReads = new Gate(BOT_FILE_READS_IN_FLIGHT)
  /** The computer id this session's computer proved (see `RoutedSessionOptions.computer`). */
  readonly computer?: ComputerId

  constructor(
    readonly client: EngineClient,
    options: RoutedSessionOptions = {},
  ) {
    if (options.computer) this.computer = options.computer
    this.accessChanges = options.accessChanges === true
    this.stateValue = client.state() === 'open' ? 'open' : 'closed'
    client.onClosed((error) => this.fail(error ?? new NetError('peer_offline')))
  }

  get state(): SessionState {
    return this.stateValue
  }

  get closeReason(): Error | undefined {
    return this.stateValue === 'closed' ? this.closeError : undefined
  }

  onStateChange(listener: (state: SessionState) => void): () => void {
    this.stateListeners.add(listener)
    return () => this.stateListeners.delete(listener)
  }

  onClose(listener: (error?: Error) => void): () => void {
    this.closeListeners.add(listener)
    if (this.stateValue === 'closed') queueMicrotask(() => listener(this.closeError))
    return () => this.closeListeners.delete(listener)
  }

  onAccessChange(listener: (mine: unknown) => void): () => void {
    if (!this.accessChanges || this.stateValue !== 'open') return () => undefined
    try {
      const stop = this.client.watchAccessChanges(() => {
        const read = this.client.rpc('bridge.access.mine', {})
        this.access = read
        void read.then(
          (mine) => { if (this.access === read && this.stateValue === 'open') listener(mine) },
          () => {
            if (this.access !== read) return
            this.access = undefined
            // It changed all the same: only what to is not known.
            if (this.stateValue === 'open') listener(undefined)
          },
        )
      }, () => { this.access = undefined })
      return () => {
        this.access = undefined
        stop()
      }
    } catch {
      return () => undefined
    }
  }

  sayForgotten(): Promise<boolean> {
    return this.client.sayForgotten()
  }

  async rpc(method: string, params: unknown, options: RpcOptions = {}): Promise<unknown> {
    if (this.stateValue !== 'open') throw this.closeError ?? new NetError('peer_offline')
    if (method === 'bridge.access.mine' && this.access) return this.access
    const call = routedCall(method, params, options)
    const value = await this.client.rpc(call.method, call.params, options)
    return call.routed ? this.unwrap(value, options.signal) : value
  }

  /**
   * An earlier call's result by its id (`result.get`), without sending its params again. Only a call that goes as itself
   * (a bot call) is asked for so; a routed call's reply would need its routed twin's id.
   */
  async rpcResult(id: string, method: string): Promise<unknown> {
    if (this.stateValue !== 'open') throw this.closeError ?? new NetError('peer_offline')
    if (!isPassthroughMethod(method)) throw new NetError('outcome_uncertain')
    return this.client.rpcResult(id, { method })
  }

  /** A bot's file in one stream (`mousse.blob` `botFile`); a third at once is refused `rate_limited`. */
  readBotFile(botId: string, path: string, maxBytes: number, options: BotFileReadOptions = {}): Promise<{ bytes: Uint8Array; mime: string; name: string }> {
    if (this.stateValue !== 'open') return Promise.reject(this.closeError ?? new NetError('peer_offline'))
    return this.botFileReads.tryRun(() => this.client.getBotFile(botId, path, maxBytes, options)) ?? Promise.reject(new NetError('rate_limited'))
  }

  /**
   * Sends `values` ahead of a call to `method` as one send, the way desktop's routed client does: `routed.send.open`
   * with each value's size and digest, the bytes of what the computer does not hold yet on the bulk lane
   * (`stage.put` on `mousse.put`), then answers the ids the call names in `stagedValues`. `idem` is the call's own, so
   * a retry of the same request finds the bytes already there. A value is sent as its JSON text, or as it is when it
   * is a value of a send already (`isStagedValue`: a file's value, read a piece at a time).
   */
  async stageValues(method: string, values: Record<string, unknown>, idem: string, onProgress?: (sent: number, total: number) => void, signal?: AbortSignal): Promise<Record<string, string>> {
    return (await this.sendValues(method, values, [], idem, onProgress, signal)).named
  }

  /**
   * `stageValues` with more values in the same send, each sent as it is and named by the call itself rather than in
   * `stagedValues` (a thread message's files as raw bytes, named in `sentFiles`). Answers the ids of both.
   */
  async sendValues(
    method: string,
    values: Record<string, unknown>,
    raw: readonly StagedValue[],
    idem: string,
    onProgress?: (sent: number, total: number) => void,
    signal?: AbortSignal,
  ): Promise<{ named: Record<string, string>; raw: string[] }> {
    if (this.stateValue !== 'open') throw this.closeError ?? new NetError('peer_offline')
    const keys = Object.keys(values)
    if ((!keys.length && !raw.length) || keys.length > ROUTED_STAGED_MAX_PER_CALL) throw new NetError('bad_request', 'Nothing to send ahead.')
    await this.requireStaging(method)
    checkCancelled(signal)
    // Pictures alone keep their own words; a message with files says attachments.
    const what = keys.includes('files') || raw.length ? { all: 'attachments', one: 'attachment' } : { all: 'images', one: 'image' }
    const staged = keys.map((key) => {
      const value = values[key]
      if (isStagedValue(value)) return value
      // A value made here as JSON (pictures) is in memory: it keeps to what one value may hold everywhere. A file's
      // value was checked against what this computer takes, which says so for itself.
      const json = stagedValueOf(value)
      if (json.size > ROUTED_STAGE_ITEM_BYTES) throw new NetError('too_large', `These ${what.all} are larger together than one message may carry.`)
      return json
    })
    const send = sendIdOf(method, idem)
    const stages = await this.sendStaged(
      [...staged, ...raw],
      (items) => this.client.rpc('routed.send.open', { send, method, items }, { id: newId('rpc'), idem: `${send}:open:${newId('rpc')}`, signal }).then((value) => this.unwrap(value, signal)),
      what.one,
      onProgress,
      signal,
    )
    return { named: Object.fromEntries(keys.map((key, index) => [key, stages[index]!])), raw: stages.slice(keys.length) }
  }

  /**
   * Sends the bytes of `values` as one send that `open` opens (`routed.send.open`, or `bots.send.open` for a bot's
   * files): each opening answers what the computer holds of each value, and only the rest goes, on the bulk lane
   * (`stage.put` on `mousse.put`) as one stream per value, never a call per part. Answers each value's stage id.
   */
  async sendStaged(
    values: readonly StagedValue[],
    open: (items: Array<{ size: number; blob: string }>) => Promise<unknown>,
    one: string,
    onProgress?: (sent: number, total: number) => void,
    signal?: AbortSignal,
  ): Promise<string[]> {
    if (this.stateValue !== 'open') throw this.closeError ?? new NetError('peer_offline')
    const items = values.map(({ size, blob }) => ({ size, blob }))
    for (let round = 1; ; round++) {
      checkCancelled(signal)
      // Each opening is a request of its own: its answer is where the send stands now.
      const opened = obj(await open(items))
      checkCancelled(signal)
      const answered = Array.isArray(opened.items) ? opened.items.map(obj) : []
      if (
        (opened.state !== 'receiving' && opened.state !== 'complete' && opened.state !== 'accepted') ||
        answered.length !== items.length ||
        answered.some(
          (item, index) =>
            typeof item.stage !== 'string' ||
            !STAGE_ID.test(item.stage) ||
            !Number.isSafeInteger(item.received) ||
            (item.received as number) < 0 ||
            (item.received as number) > items[index]!.size,
        )
      )
        throw new NetError('bad_request', 'The computer sent an unexpected answer when the send was opened.')
      const stages = answered.map((item) => item.stage as string)
      // How far the whole send has come: what the computer holds of each value, as it says so.
      const total = values.reduce((sum, value) => sum + value.size, 0)
      const holds = answered.map((item, index) => (opened.state === 'accepted' ? values[index]!.size : (item.received as number)))
      const report = () => onProgress?.(holds.reduce((sum, value) => sum + value, 0), total)
      report()
      try {
        if (opened.state !== 'accepted')
          for (const [index, value] of values.entries()) {
            const from = answered[index]!.received as number
            if (from >= value.size) continue
            // The bytes from where the computer stands, read a piece at a time as they go: never the whole value.
            const held = await this.client.putStaged(stages[index]!, from, { byteLength: value.size - from, chunks: () => value.chunks(from) }, {
              signal,
              // Only what the computer says it holds counts: bytes written out of this phone may still be on their way.
              // A resumed value starts from what the computer already had (`from`).
              onHeld: (received) => { holds[index] = Math.max(from, Math.min(value.size, received)); report() },
            })
            holds[index] = held
            report()
            if (held !== value.size) throw new NetError('bad_request', `The computer did not keep the whole ${one}.`)
          }
      } catch (error) {
        if (round < SEND_ROUNDS && bytesLost(error)) continue
        throw error
      }
      return stages
    }
  }

  /** A live view of a thread agent's browser: its own stream to the computer, opened now. */
  openThreadView(threadId: string, watchId: string, handlers: ThreadViewHandlers): ThreadViewStream {
    if (this.stateValue !== 'open') throw this.closeError ?? new NetError('peer_offline')
    return new ThreadViewStream(this.client, threadId, watchId, handlers)
  }

  /** A live view of a bot's browser: a `mousse.botview` stream of its own to the bot's computer, opened now. */
  openBotView(botId: string, watchId: string, handlers: ThreadViewHandlers): ThreadViewStream {
    if (this.stateValue !== 'open') throw this.closeError ?? new NetError('peer_offline')
    return new ThreadViewStream(this.client, botId, watchId, handlers, { target: 'bot' })
  }

  async routedVersion(method: string): Promise<number> {
    const routed = obj((await this.netInfo()).routed)
    return typeof routed[method] === 'number' && Number.isFinite(routed[method]) ? (routed[method] as number) : 0
  }

  /**
   * Whether the computer reads a paged reply whole on the bulk lane (`net.info`'s `replyBlob`), from an answer already
   * in: a reply is never held up for the check. Until it is in (it is asked for here) the reply is read in pages.
   */
  private replyBlobVersion(): number {
    if (!this.infoKnown) {
      void this.netInfo().catch(() => undefined)
      return 0
    }
    const version = this.infoKnown.replyBlob
    return Number.isSafeInteger(version) ? (version as number) : 0
  }

  /** The computer's `net.info`, read once; a failed read is tried again next time. */
  async netInfo(): Promise<Record<string, unknown>> {
    const reading = (this.info ??= this.client.rpc('net.info', {}).then(obj))
    try {
      return (this.infoKnown = await reading)
    } catch (error) {
      if (this.info === reading) this.info = undefined
      throw error
    }
  }

  /** Refuses, in plain words, a computer that does not take values sent ahead of `method`. */
  private async requireStaging(method: string): Promise<void> {
    if ((await this.routedVersion('send.open')) < 1 || (await this.routedVersion(method)) < STAGED_SINCE)
      throw new NetError('profile_unsupported', 'Update Mousse on this computer to send images from the phone.', { reason: 'not_supported' })
  }

  /**
   * A durable call's result too large for one RPC reply (over 63 KB, or too many nodes) comes as a pointer to a
   * request artifact the computer published for this caller (desktop's `BridgeArtifacts.prepareResult`): its blob is
   * the canonical JSON of the routed reply. It is fetched, checked against its digest and read as that reply.
   */
  private async resolveArtifact(value: unknown, signal?: AbortSignal): Promise<unknown> {
    const result = obj(value)
    if (result.kind !== 'bridge.artifact.result.v1') return value
    const ref = obj(result.artifact)
    const { stream, blob } = ref
    if (typeof stream !== 'string' || typeof blob !== 'string' || !/^blb_[0-9a-f]{64}$/.test(blob))
      throw new NetError('bad_request', 'The computer sent an unreadable reply.')
    const bytes = await this.client.getBlob(stream, blob, signal ? { signal } : {})
    if (`blb_${hexOf(sha256(bytes))}` !== blob) throw new NetError('bad_request', 'The computer sent a damaged reply.')
    try {
      return JSON.parse(fromUtf8(bytes)) as unknown
    } catch {
      throw new NetError('bad_request', 'The computer sent an unreadable reply.')
    }
  }

  /** A routed reply's result: one sent as an artifact or paged is fetched and checked, a refusal thrown. */
  async unwrap(value: unknown, signal?: AbortSignal): Promise<unknown> {
    value = await this.resolveArtifact(value, signal)
    let reply = obj(value)
    if (value === null || typeof value !== 'object') throw new NetError('bad_request', 'Not a routed reply.')
    const paged = pagedOf(reply)
    if (paged) {
      // Whole in one stream from a computer that serves that; else, or when that fails, page by page.
      const whole = this.replyBlobVersion() >= REPLY_BLOB_VERSION
        ? (id: string) =>
            this.wholeReads.tryRun(() => this.client.getHeldReply(id, paged.bytes, signal ? { signal } : {})) ??
            Promise.reject(new NetError('rate_limited'))
        : undefined
      reply = obj(
        await readPaged(
          paged,
          async (id, index) => {
            const page = obj(await this.pages.run(() => this.client.rpc('routed.page', { id, index }, { id: newId('rpc'), ...(signal ? { signal } : {}) })))
            if (page.ok !== true) throw refusal(page.error)
            return page.result
          },
          whole,
        ),
      )
    }
    if (reply.ok === true) return reply.result
    if (reply.ok === false) throw refusal(reply.error)
    throw new NetError('bad_request', 'Not a routed reply.')
  }

  view(subject: LiveSubject, handlers: LiveViewHandlers): LiveOpened {
    if (this.stateValue !== 'open') throw this.closeError ?? new NetError('peer_offline')
    return this.client.view(subject, handlers)
  }

  close(error?: Error): void {
    this.fail(error ?? new NetError('cancelled', 'Session closed.'))
    this.client.close('closed')
  }

  private fail(error: Error): void {
    if (this.stateValue === 'closed') return
    this.stateValue = 'closed'
    this.closeError = error
    for (const listener of [...this.stateListeners]) listener('closed')
    for (const listener of [...this.closeListeners]) listener(error)
  }
}
