// A `SessionLink` over an engine pairing: `RealComputerSession`'s v1 calls are sent as the routed rows desktop's
// engine owner serves (`ENGINE_OWNER_METHODS`), and routed replies are unwrapped (and reassembled when paged).
import { fromB64url, fromUtf8, equalBytes } from '../bytes'
import { newId } from '../canonical'
import { sha256 } from '../crypto'
import { NetError } from '../errors'
import type {
  LeafSessionState,
  RpcOptions,
  SessionLink,
  StreamHead,
  StreamRecord,
  StreamSnapshot,
  SubscriptionHandlers,
} from '../session'
import type { EngineClient } from './client'

/** How long a thread's subscription is kept warm after the screen leaves it. */
export const WARM_LEASE_MS = 4 * 60_000
/** A warm lease that buffers more than this is dropped (the next visit reads normally). */
export const WARM_LEASE_MAX_RECORDS = 2048
/** Pages of a paged routed reply fetched at once. */
export const PAGE_CONCURRENCY = 4
export const PAGED_REPLY_MAX_BYTES = 32 * 1024 * 1024
const MAX_PAGES = 4096

/** Methods the engine owner serves as themselves (no routed twin). */
const PASSTHROUGH_EXACT = new Set(['bridge.bots.open', 'bridge.bot.open', 'net.info', 'bridge.access.mine', 'bridge.dispatch'])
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
    case 'bridge.lists.open':
      return { method: 'routed.stream.open', params: { kind: 'lists' }, routed: true }
    case 'bridge.thread.open':
      return { method: 'routed.stream.open', params: { kind: 'thread', threadId: obj(params).threadId }, routed: true }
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
  const { code, message } = obj(error)
  const word = typeof code === 'string' && /^[a-z_]{1,64}$/.test(code) ? code : 'bad_request'
  return new NetError(word, typeof message === 'string' && message.trim() ? message : word, { reason: word })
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
  const expected = new Uint8Array((paged.sha256.match(/../g) ?? []).map((pair) => parseInt(pair, 16)))
  if (!equalBytes(sha256(whole), expected)) throw new NetError('bad_request', 'A paged reply does not match its hash.')
  try {
    return JSON.parse(fromUtf8(whole))
  } catch {
    throw new NetError('bad_request', 'A paged reply is not readable.')
  }
}

function fromBase64(data: string): Uint8Array {
  return fromB64url(data.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''))
}

interface Lease {
  stream: string
  unsubscribe: () => void
  /** Who gets what arrives; undefined while the lease is warm (nobody on screen). */
  handlers?: SubscriptionHandlers
  /** Where the warm period started: records after it are buffered. */
  from: StreamHead
  buffered: StreamRecord[]
  caughtUp: boolean
  ended?: Error
  timer?: ReturnType<typeof setTimeout>
}

const after = (record: { epoch: number; seq: number }, head: StreamHead): boolean =>
  record.epoch > head.epoch || (record.epoch === head.epoch && record.seq > head.seq)

export interface RoutedSessionOptions {
  warmLeaseMs?: number
}

export class RoutedSessionLink implements SessionLink {
  private stateValue: LeafSessionState
  private closeError?: Error
  private readonly stateListeners = new Set<(state: LeafSessionState) => void>()
  private readonly closeListeners = new Set<(error?: Error) => void>()
  private readonly leases = new Map<string, Lease>()
  /** Streams a bot open named: they ride the bot lane. */
  private readonly botStreams = new Set<string>()
  /** Each opened stream's epoch, from its open reply: a snapshot read starts there. */
  private readonly epochs = new Map<string, number>()
  private readonly warmLeaseMs: number

  constructor(
    readonly client: EngineClient,
    options: RoutedSessionOptions = {},
  ) {
    this.warmLeaseMs = options.warmLeaseMs ?? WARM_LEASE_MS
    this.stateValue = client.state() === 'open' ? 'open' : 'closed'
    client.onClosed((error) => this.fail(error ?? new NetError('peer_offline')))
  }

  get state(): LeafSessionState {
    return this.stateValue
  }

  get closeReason(): Error | undefined {
    return this.stateValue === 'closed' ? this.closeError : undefined
  }

  onStateChange(listener: (state: LeafSessionState) => void): () => void {
    this.stateListeners.add(listener)
    return () => this.stateListeners.delete(listener)
  }

  onClose(listener: (error?: Error) => void): () => void {
    this.closeListeners.add(listener)
    if (this.stateValue === 'closed') queueMicrotask(() => listener(this.closeError))
    return () => this.closeListeners.delete(listener)
  }

  async rpc(method: string, params: unknown, options: RpcOptions = {}): Promise<unknown> {
    if (this.stateValue !== 'open') throw this.closeError ?? new NetError('peer_offline')
    const call = routedCall(method, params, options)
    const value = await this.client.rpc(call.method, call.params, options)
    if (!call.routed) {
      if (method === 'bridge.bots.open' || method === 'bridge.bot.open') {
        this.noteBotStream(value)
        this.noteEpoch(value)
      }
      return value
    }
    const result = await this.unwrap(value, options.signal)
    if (call.method === 'routed.stream.open') this.noteEpoch(result)
    return result
  }

  /** A routed reply's result: a paged one is fetched and checked, a refusal thrown. */
  async unwrap(value: unknown, signal?: AbortSignal): Promise<unknown> {
    let reply = obj(value)
    if (value === null || typeof value !== 'object') throw new NetError('bad_request', 'Not a routed reply.')
    const paged = pagedOf(reply)
    if (paged) {
      reply = obj(
        await reassemblePaged(paged, async (id, index) => {
          const page = obj(await this.client.rpc('routed.page', { id, index }, { id: newId('rpc'), ...(signal ? { signal } : {}) }))
          if (page.ok !== true) throw refusal(page.error)
          return page.result
        }),
      )
    }
    if (reply.ok === true) return reply.result
    if (reply.ok === false) throw refusal(reply.error)
    throw new NetError('bad_request', 'Not a routed reply.')
  }

  subscribe(stream: string, from: StreamHead, handlers: SubscriptionHandlers): () => void {
    if (this.stateValue !== 'open') throw this.closeError ?? new NetError('peer_offline')
    const warm = this.leases.get(stream)
    if (warm && !warm.handlers && !warm.ended && warm.from.epoch === from.epoch && warm.from.seq <= from.seq) {
      clearTimeout(warm.timer)
      warm.timer = undefined
      warm.handlers = handlers
      const missed = warm.buffered.filter((record) => after(record, from))
      warm.buffered = []
      if (missed.length) handlers.records(missed, true)
      if (warm.caughtUp) handlers.caughtUp?.()
      return this.release(warm, handlers)
    }
    if (warm) this.drop(warm)
    const lease: Lease = { stream, unsubscribe: () => {}, handlers, from, buffered: [], caughtUp: false }
    this.leases.set(stream, lease)
    try {
      lease.unsubscribe = this.client.subscribe(
        stream,
        from,
        {
          subscribed: (head) => lease.handlers?.subscribed?.(head),
          records: (records, replay) => {
            const last = records.at(-1)
            if (!lease.handlers) {
              lease.buffered.push(...records)
              if (lease.buffered.length > WARM_LEASE_MAX_RECORDS) this.drop(lease)
              return
            }
            if (last) lease.from = { epoch: last.epoch, seq: last.seq }
            lease.handlers.records(records, replay)
          },
          caughtUp: () => {
            lease.caughtUp = true
            lease.handlers?.caughtUp?.()
          },
          snapshotRequired: (reason, head) => {
            const target = lease.handlers
            this.forget(lease)
            target?.snapshotRequired?.(reason, head)
          },
          ended: (error) => {
            lease.ended = error
            const target = lease.handlers
            this.forget(lease)
            target?.ended?.(error)
          },
          delta: (data) => lease.handlers?.delta?.(data),
        },
        this.botStreams.has(stream) ? { lane: 'bot' } : {},
      )
    } catch (error) {
      this.forget(lease)
      throw error
    }
    return this.release(lease, handlers)
  }

  snapshot(stream: string): Promise<StreamSnapshot> {
    if (this.stateValue !== 'open') return Promise.reject(this.closeError ?? new NetError('peer_offline'))
    const epoch = this.epochs.get(stream)
    return this.client.snapshot(stream, { ...(this.botStreams.has(stream) ? { lane: 'bot' as const } : {}), ...(epoch === undefined ? {} : { epoch }) })
  }

  /** Whether `stream` is held warm (nobody on screen, still following). */
  isWarm(stream: string): boolean {
    const lease = this.leases.get(stream)
    return Boolean(lease && !lease.handlers && !lease.ended)
  }

  close(error?: Error): void {
    this.fail(error ?? new NetError('cancelled', 'Session closed.'))
    this.client.close('closed')
  }

  /** The unsubscribe handed out: the subscription goes warm instead of closing. */
  private release(lease: Lease, handlers: SubscriptionHandlers): () => void {
    return () => {
      if (lease.handlers !== handlers || this.leases.get(lease.stream) !== lease) return
      lease.handlers = undefined
      lease.buffered = []
      if (this.stateValue !== 'open' || lease.ended) return this.drop(lease)
      lease.timer = setTimeout(() => this.drop(lease), this.warmLeaseMs)
    }
  }

  private forget(lease: Lease): void {
    clearTimeout(lease.timer)
    if (this.leases.get(lease.stream) === lease) this.leases.delete(lease.stream)
  }

  private drop(lease: Lease): void {
    this.forget(lease)
    lease.handlers = undefined
    lease.unsubscribe()
  }

  private noteEpoch(value: unknown): void {
    const reply = obj(value)
    const id = obj(reply.descriptor).id ?? reply.stream
    const epoch = obj(reply.head).epoch
    if (typeof id === 'string' && id && Number.isSafeInteger(epoch) && (epoch as number) >= 1) this.epochs.set(id, epoch as number)
  }

  private noteBotStream(value: unknown): void {
    const reply = obj(value)
    const descriptor = obj(reply.descriptor)
    for (const id of [descriptor.id, reply.stream])
      if (typeof id === 'string' && id) this.botStreams.add(id)
  }

  private fail(error: Error): void {
    if (this.stateValue === 'closed') return
    this.stateValue = 'closed'
    this.closeError = error
    for (const lease of [...this.leases.values()]) {
      const target = lease.handlers
      this.drop(lease)
      target?.ended?.(error)
    }
    for (const listener of [...this.stateListeners]) listener('closed')
    for (const listener of [...this.closeListeners]) listener(error)
  }
}
