// The phone's side of an engine connection: calls, subscriptions, blob reads and staged writes to one paired
// computer, on the labels desktop's `EngineClient` (`src/mms/netEngine/session/client.ts`) uses.
import { b64url, fromB64url, fromUtf8 } from '../bytes'
import { newId } from '../canonical'
import {
  checkProof,
  helloProofFields,
  newChallenge,
  proofTranscript,
  readHelloProof,
  readProof,
  type ProofRefusal,
  type ProofSelf,
  type ProofTranscript,
} from '../computerProof'
import { NetError } from '../errors'
import type { ComputerId } from '../ref'
import type { Envelope, StreamHead, StreamRecord, StreamSnapshot, SubscriptionHandlers } from '../session'
import { PIPE_PRIORITY, type EngineConnection, type EngineLabel, type EngineStream, type PipePriority } from './contract'
import { encodeMessage, MessageReader, type EngineMessage } from './frame'

export const ACCESS_CHANGES_FEATURE = 'access-changes'
export const ENGINE_FEATURES = ['one-way', ACCESS_CHANGES_FEATURE] as const

/**
 * What this app says of itself in its hello: the phone app's version and the platform it runs on, so the computer
 * shows it in its Devices list and to its bots. An older computer ignores both.
 */
export interface HelloAbout {
  version: string
  platform?: string
}
/**
 * What the hello's computer proof needs (desktop `docs/plans/computer-ids.md`, "Proving an id: the hello"), with this
 * phone as the initiator. Without it, or when `prepare` gives nothing, the hello is plain, as before proofs.
 */
export interface HelloProofPort {
  /** This phone's id and key, its endpoint, and its enrollment with `peer`; undefined to say a plain hello. */
  prepare(peer: string): Promise<{ self: ProofSelf; endpoint: string; enrollment: string; pinned?: ComputerId } | undefined>
  /**
   * Whether a plain answer from `peer` is refused: the pairing was proven before (under `enrollment`, or under any when
   * this phone could not read its enrollment). Read when the answer comes, since another hello may have pinned it.
   */
  requiresProof(peer: string, enrollment: string | undefined): boolean
  /** `peer` proved `computer`: pins it before this phone sends its own proof. */
  proven(peer: string, enrollment: string, computer: ComputerId): Promise<void>
  /** A check failed (for logs). */
  refused?(peer: string, reason: ProofRefusal): void
}

export interface HelloAnswer {
  name: string
  features: string[]
  role?: string
  /** The computer id the other side proved in this hello. */
  computer?: ComputerId
}

export const ENGINE_LIMITS = {
  helloDeadlineMs: 10_000,
  rpcDeadlineMs: 30_000,
  cancelDeadlineMs: 5_000,
  /** A blob read gives up after this long with no bytes, not after a fixed total: a large one on a slow link keeps going. */
  blobIdleMs: 60_000,
  /** However slowly bytes keep coming, a blob read ends after this long. */
  blobBudgetMs: 10 * 60_000,
  /** The largest blob read, as the computer serves them (desktop's `DEFAULT_MAX_BLOB_BYTES`). */
  maxBlobBytes: 25 * 1024 * 1024,
  uploadIdleMs: 60_000,
  snapshotIdleMs: 60_000,
  blobChunkBytes: 48 * 1024,
  /**
   * How much an upload writes before it waits for the native side to read it (`Channel.drained`). The native side reads
   * a stream's bytes only as fast as they go out; without the wait the phone read a large file and queued it in the
   * WebView all at once (over 20 MB of a 44 MB file), in long bursts that held up the page.
   */
  sendAheadBytes: 1024 * 1024,
  /**
   * A stream the computer refused unread (no room there for another yet) opens again after this wait, doubled at each
   * further refusal up to `refusedRetryMaxMs`, as the desktop's own client does (`refusedStreamRetryFirstMs`).
   */
  refusedRetryFirstMs: 50,
  refusedRetryMaxMs: 1_000,
  /**
   * How long an exchange keeps opening a stream the computer refuses unread before it says busy (`rate_limited`),
   * within its own deadline (desktop's `busyRetryMs`). Nothing ran there, so a short burst never shows as an error.
   */
  busyRetryMs: 30_000,
}

/** A bot call rides on the bot label (its own places and credit); every other on the thread one. */
export function isBotMethod(method: string | undefined): boolean {
  return method !== undefined && (method.startsWith('bots.') || method === 'bridge.bots.open' || method === 'bridge.bot.open')
}

const rpcLabel = (method: string | undefined): EngineLabel => (isBotMethod(method) ? 'mousse.botrpc' : 'mousse.rpc')

/** The numbers a refusal may name, kept in the error's `details`: a computer's free disk, or the limit a file went over. */
const ENGINE_ERROR_NUMBERS = ['freeBytes', 'limitBytes'] as const

/** An error as it crosses the engine: `{ code, reason? }`, and the numbers it names (beside them or in `details`). */
export function fromEngineError(error: unknown): NetError {
  const wire = error as { code?: unknown; reason?: unknown; message?: unknown; details?: unknown } | undefined
  const code = typeof wire?.code === 'string' ? wire.code : 'internal'
  const reason = typeof wire?.reason === 'string' && /^[a-z_]{1,64}$/.test(wire.reason) ? wire.reason : undefined
  const message = typeof wire?.message === 'string' && wire.message ? wire.message : reason ? `${code} (${reason})` : code
  const nested = typeof wire?.details === 'object' && wire.details !== null ? (wire.details as Record<string, unknown>) : {}
  const details: Record<string, number> = {}
  for (const key of ENGINE_ERROR_NUMBERS) {
    const value = (wire as Record<string, unknown> | undefined)?.[key] ?? nested[key]
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) details[key] = value
  }
  return new NetError(code, message, { ...(reason ? { reason } : {}), ...(Object.keys(details).length ? { details } : {}) })
}

/**
 * A stream the other side refused before reading it (all its places for streams are taken): the phone's pipe says
 * `refused`, and the engine's `RefusedStream` reset comes through the native pipe by its name.
 */
/** How long forgetting a computer waits until the computer heard it. */
const FORGOTTEN_HEARD_MS = 1_500
const REFUSED = new Set(['refused', 'refused_stream', 'RefusedStream'])

function linkLost(reason: string | undefined): NetError {
  // The computer removed this phone: final, never retried.
  if (reason === 'removed') return new NetError('revoked', 'This computer removed this phone.', { reason })
  return reason === 'unresponsive'
    ? new NetError('peer_offline', 'The other computer stopped answering.', { reason })
    : reason
      ? new NetError('peer_offline', `peer_offline (stream ended: ${reason})`)
      : new NetError('peer_offline')
}

/** Messages over one engine stream. */
export class Channel {
  private readonly reader = new MessageReader()
  private readonly listeners = new Set<(message: EngineMessage) => void>()
  private readonly byteListeners = new Set<() => void>()
  private readonly endListeners = new Set<(reason?: string) => void>()
  private ended = false
  private writable = true
  /** Bytes written since the native side last read all this stream wrote (`drained`). */
  private ahead = 0
  constructor(readonly stream: EngineStream) {
    stream.onData((bytes) => {
      for (const listener of [...this.byteListeners]) listener()
      let messages: EngineMessage[]
      try {
        messages = this.reader.push(bytes)
      } catch {
        this.reset('bad_message')
        return
      }
      for (const message of messages) for (const listener of [...this.listeners]) listener(message)
    })
    stream.onEnd((reason) => {
      if (reason !== undefined) this.writable = false
      if (this.ended) return
      this.ended = true
      for (const listener of [...this.endListeners]) listener(reason)
    })
  }
  send(header: EngineMessage['header'], parts: readonly Uint8Array[] = []): void {
    if (!this.writable) throw new NetError('peer_offline')
    const bytes = encodeMessage(header, parts)
    this.ahead += bytes.byteLength
    this.stream.write(bytes)
  }
  /**
   * Waits until the stream is open and, after every `sendAheadBytes` written, until the native side has read them: a
   * large upload is read from the file only as fast as it goes out, and the page gets a turn between.
   */
  async drained(): Promise<void> {
    await this.stream.ready?.()
    if (this.ahead < ENGINE_LIMITS.sendAheadBytes || !this.stream.drained) return
    this.ahead = 0
    await this.stream.drained()
  }
  onMessage(listener: (message: EngineMessage) => void): void {
    this.listeners.add(listener)
  }
  /** Called as bytes arrive, before they make up a whole message: a message that arrives slowly still shows progress. */
  onBytes(listener: () => void): void {
    this.byteListeners.add(listener)
  }
  onEnd(listener: (reason?: string) => void): void {
    this.endListeners.add(listener)
  }
  end(): void {
    if (!this.writable) return
    this.writable = false
    this.stream.end()
  }
  reset(reason?: string): void {
    this.writable = false
    this.stream.reset(reason)
  }
  isOpen(): boolean {
    return this.writable && !this.ended
  }
}

export interface EngineRpcOptions {
  id?: string
  idem?: string
  deadlineMs?: number
  signal?: AbortSignal
  onProgress?: (data: unknown) => void
}

export interface EngineSubscribeOptions {
  /** A bot stream (the bots feed, a bot's chat) rides on `mousse.botsub`. */
  lane?: 'bot'
  /** The stream's epoch, as its open reply gave it. A read starts there; without it, at the first epoch (1). */
  epoch?: number
}

export interface StagedBytes {
  byteLength: number
  chunks(): AsyncIterable<Uint8Array>
}

interface BlobHead {
  size: number
  mime: string
  name: string
}

export interface BotFileReadOptions {
  signal?: AbortSignal
  onProgress?: (received: number, size: number) => void
  accept?: (mime: string) => boolean
}

interface ExchangeOptions {
  deadlineMs: number
  signal?: AbortSignal
  onProgress?: (data: unknown) => void
  onMessage?: (message: EngineMessage) => void
  until?: string
  keepOpen?: boolean
  priority?: PipePriority
  idle?: boolean
  /**
   * With `idle`: count bytes that are not yet a whole message as progress too. Only for a read that has a total
   * budget of its own (`getBlob`): elsewhere a slow, incomplete message must not hold the exchange past its idle deadline.
   */
  idleOnBytes?: boolean
  after?: (channel: Channel) => void | Promise<void>
}

/** Parses an engine record: the pinned channel is the proof, so no signature check here. */
function recordsOf(stream: string, message: EngineMessage): StreamRecord[] {
  const rows = message.header.records
  if (!Array.isArray(rows) || message.parts.length !== rows.length * 2) throw new NetError('bad_request')
  return rows.map((row: { epoch: number; seq: number; recvTs: number }, index) => {
    const bytes = message.parts[index * 2]!
    let envelope: Envelope
    try {
      envelope = JSON.parse(fromUtf8(bytes)) as Envelope
    } catch {
      throw new NetError('bad_request', 'Unreadable stream envelope.')
    }
    if (!envelope || envelope.stream !== stream) throw new NetError('bad_request', 'Envelope does not belong to this stream.')
    return { epoch: Number(row.epoch), seq: Number(row.seq), recvTs: Number(row.recvTs), bytes, envelope }
  })
}

export class EngineClient {
  private readonly closedListeners = new Set<(error?: Error) => void>()
  private readonly running = new Set<(reason: string) => void>()
  private readonly subscriptions = new Set<LiveSubscription>()
  private closed = false
  private closeError?: Error

  constructor(readonly connection: EngineConnection) {
    connection.onClose((reason) => {
      for (const fail of [...this.running]) fail(reason)
      this.markClosed(linkLost(reason))
    })
  }

  get peer(): string {
    return this.connection.peer
  }

  state(): 'open' | 'closed' {
    return !this.closed && this.connection.isOpen() ? 'open' : 'closed'
  }

  get closeReason(): Error | undefined {
    return this.closeError
  }

  onClosed(listener: (error?: Error) => void): () => void {
    this.closedListeners.add(listener)
    return () => this.closedListeners.delete(listener)
  }

  close(reason = 'closed'): void {
    for (const subscription of [...this.subscriptions]) subscription.close()
    this.connection.close(reason)
    this.markClosed(new NetError('cancelled', 'Session closed.'))
  }

  /**
   * The `mousse.hello` exchange. With `proof`, this phone proves its computer id and checks the computer's: the hello
   * carries `computer`, `computerKey`, `challenge` and `enrollment`, the answer's proof is checked, then `hello.proof`
   * goes out and `hello.ok` comes back. A computer that answers plainly is an older build, and works as before, unless
   * it proved this pairing before: that is refused (never downgraded).
   */
  async hello(name: string, deadlineMs = ENGINE_LIMITS.helloDeadlineMs, about?: HelloAbout, proof?: HelloProofPort): Promise<HelloAnswer> {
    const startedAt = Date.now()
    const peer = this.connection.peer
    // One deadline for the whole hello, local work included: a slow store or a dropped link ends it in time.
    const left = (): number => Math.max(1, deadlineMs - (Date.now() - startedAt))
    let prepared: Awaited<ReturnType<HelloProofPort['prepare']>>
    try {
      prepared = proof ? await this.bounded(proof.prepare(peer), left()) : undefined
    } catch (error) {
      // Only an explicit undefined opts into a legacy hello. A failed local read must never look like a
      // downgrade by a pinned peer, or allow a candidate to become ready without checking its proof.
      if (error instanceof NetError) throw error
      throw new NetError('route_unreachable', 'This phone could not prepare its computer proof.')
    }
    const proving = prepared ? { ...prepared, challenge: newChallenge() } : undefined
    let channel: Channel | undefined
    const reply = await this.exchange(
      'mousse.hello',
      {
        t: 'hello',
        proto: 1,
        name,
        deviceKind: 'phone',
        features: [...ENGINE_FEATURES],
        ...(about ? { version: about.version, ...(about.platform ? { platform: about.platform } : {}) } : {}),
        ...(proving ? helloProofFields(proving.self, proving.challenge, proving.enrollment) : {}),
      },
      [],
      {
        deadlineMs: left(),
        until: 'hello',
        keepOpen: true,
        after: (opened) => {
          channel = opened
        },
      },
    )
    const refuse = (reason: ProofRefusal): never => {
      try {
        proof?.refused?.(peer, reason)
      } catch {
        /* Logging is best effort. */
      }
      channel?.reset('proof_refused')
      this.close(`proof_refused:${reason}`)
      throw new NetError('peer_key_mismatch', 'The computer did not prove its computer id.', { details: { reason } })
    }
    const answer = readHelloProof(reply.header)
    if (answer === 'malformed') return refuse('malformed')
    let computer: ComputerId | undefined
    if (proving && answer) {
      const transcript: ProofTranscript = {
        initiatorEndpoint: proving.endpoint,
        responderEndpoint: peer,
        initiatorComputer: proving.self.computer,
        responderComputer: answer.computer,
        initiatorChallenge: proving.challenge,
        responderChallenge: answer.challenge,
        initiatorEnrollment: fromB64url(proving.enrollment),
        responderEnrollment: answer.mine,
        initiatorYours: null,
        responderYours: answer.yours,
      }
      const signature = readProof(reply.header.proof)
      if (!signature) return refuse('malformed')
      const checked = checkProof({
        transcript,
        signer: 'responder',
        computerKey: answer.computerKey,
        proof: signature,
        self: proving.self.computer,
        ...(proving.pinned ? { pinned: proving.pinned } : {}),
      })
      if (!checked.ok) return refuse(checked.reason)
      // Pinned before this phone's proof goes out, as the desktop does: a later plain answer is then refused.
      try {
        await this.bounded(proof!.proven(peer, proving.enrollment, checked.computer), left())
      } catch (error) {
        channel?.reset('cancelled')
        this.close('hello_failed')
        throw error
      }
      await this.confirmProof(channel!, proving.self.sign(proofTranscript(transcript, 'initiator')), left())
      computer = checked.computer
    } else if (proof?.requiresProof(peer, prepared?.enrollment)) {
      // A plain answer (or a proof this phone did not ask for) on a pairing proven before.
      return refuse('proof_required')
    }
    const features = Array.isArray(reply.header.features)
      ? reply.header.features.filter((feature): feature is string => typeof feature === 'string')
      : []
    const role = typeof reply.header.role === 'string' && /^[a-z0-9-]{1,32}$/.test(reply.header.role) ? reply.header.role : undefined
    this.connection.markAppReady?.()
    return { name: String(reply.header.name ?? ''), features, ...(role ? { role } : {}), ...(computer ? { computer } : {}) }
  }

  /**
   * Says this phone forgot the computer, so that it takes the phone off its list, and waits at most `ms` until it was
   * heard. Never throws: a computer that didn't hear it lists the phone as offline until it is removed there.
   */
  async sayForgotten(ms = FORGOTTEN_HEARD_MS): Promise<void> {
    if (this.state() !== 'open') return
    let channel: Channel | undefined
    try {
      channel = new Channel(this.connection.open('mousse.hello'))
      const said = channel
      const heard = new Promise<void>((resolve) => {
        said.onMessage(({ header }) => { if (header.t === 'access.heard') resolve() })
        said.onEnd(() => resolve())
      })
      said.send({ t: 'access.state', granted: false, uses: false })
      await this.bounded(heard, ms)
    } catch {
      // The connection went, or no answer came in time.
    } finally {
      channel?.end()
    }
  }

  watchAccessChanges(changed: () => void, ended: () => void): () => void {
    const channel = new Channel(this.connection.open('mousse.hello'))
    let live = true
    channel.onMessage(({ header }) => {
      if (live && header.t === 'access.changed') changed()
    })
    channel.onEnd(() => {
      if (!live) return
      live = false
      channel.end()
      ended()
    })
    try {
      channel.send({ t: 'access.watch' })
    } catch (error) {
      live = false
      channel.reset('cancelled')
      throw error
    }
    return () => {
      live = false
      channel.end()
    }
  }

  /** `work`, or `deadline_exceeded` after `ms`, or the link's loss if the connection closes first. */
  private bounded<T>(work: Promise<T>, ms: number): Promise<T> {
    if (this.state() !== 'open') return Promise.reject(this.closeError ?? new NetError('peer_offline'))
    return new Promise<T>((resolve, reject) => {
      const lost = (reason: string): void => done(linkLost(reason))
      const timer = setTimeout(() => done(new NetError('deadline_exceeded')), ms)
      let settled = false
      const done = (error?: Error, value?: T): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.running.delete(lost)
        if (error) reject(error)
        else resolve(value as T)
      }
      this.running.add(lost)
      work.then((value) => done(undefined, value), (error: unknown) => done(error instanceof Error ? error : new NetError('internal')))
    })
  }

  /** Sends this phone's `hello.proof` on the hello's channel and waits for `hello.ok`. */
  private confirmProof(channel: Channel, signature: Uint8Array, deadlineMs: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false
      const finish = (error?: Error): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.running.delete(lost)
        if (!error) return resolve()
        if (channel.isOpen()) channel.reset(error instanceof NetError ? error.code : 'internal')
        reject(error)
      }
      const lost = (reason: string): void => finish(linkLost(reason))
      this.running.add(lost)
      const timer = setTimeout(() => finish(new NetError('deadline_exceeded')), deadlineMs)
      channel.onMessage((message) => {
        if (message.header.t === 'hello.ok') finish()
        else if (message.header.t === 'error') finish(fromEngineError(message.header.error))
      })
      channel.onEnd((reason) => finish(linkLost(reason)))
      try {
        channel.send({ t: 'hello.proof', proof: b64url(signature) })
      } catch {
        finish(new NetError('peer_offline'))
      }
    })
  }

  rpc(method: string, params: unknown, options: EngineRpcOptions = {}): Promise<unknown> {
    const deadlineMs = options.deadlineMs ?? ENGINE_LIMITS.rpcDeadlineMs
    return this.exchange(
      rpcLabel(method),
      {
        t: 'call',
        id: options.id ?? newId('rpc'),
        ...(options.idem === undefined ? {} : { idem: options.idem }),
        method,
        params: params ?? null,
        deadline: deadlineMs,
      },
      [],
      { ...options, deadlineMs },
    ).then((reply) => reply.header.result)
  }

  /** The result of an earlier call by its id; `method` puts a bot call's ask on the bot label. */
  rpcResult(id: string, options: { deadlineMs?: number; signal?: AbortSignal; method?: string } = {}): Promise<unknown> {
    const deadlineMs = options.deadlineMs ?? ENGINE_LIMITS.rpcDeadlineMs
    return this.exchange(rpcLabel(options.method), { t: 'result.get', id, deadline: deadlineMs }, [], {
      deadlineMs,
      ...(options.signal ? { signal: options.signal } : {}),
    }).then((reply) => reply.header.result)
  }

  async rpcCancel(id: string, method?: string): Promise<void> {
    const deadlineMs = ENGINE_LIMITS.cancelDeadlineMs
    await this.exchange(rpcLabel(method), { t: 'cancel', id, deadline: deadlineMs }, [], { deadlineMs })
  }

  /**
   * Reads a blob whole. It gives up after a minute with no bytes and after ten minutes in all, and refuses one larger
   * than the computer serves or one that sends more bytes than it said it has.
   */
  getBlob(stream: string, blob: string, options: { signal?: AbortSignal } = {}): Promise<Uint8Array> {
    return this.readBulk({ t: 'get', stream, blob }, ENGINE_LIMITS.maxBlobBytes, options.signal).then((read) => read.bytes)
  }

  /**
   * A paged routed reply read whole on the bulk lane (`mousse.blob` `{ t: 'reply', id }`), from a computer whose
   * `net.info` says `replyBlob`: one stream for the bytes `routed.page` carries a page per call. The caller checks them
   * against the paged reply's length and hash. One the computer no longer holds is refused `stream_unknown`
   * (`reply_expired`).
   */
  getHeldReply(id: string, maxBytes: number, options: { signal?: AbortSignal } = {}): Promise<Uint8Array> {
    return this.readBulk({ t: 'reply', id }, maxBytes, options.signal).then((read) => read.bytes)
  }

  /**
   * A bot's file read whole on the bulk lane (`mousse.blob` `{ t: 'botFile', botId, path }`), from a computer whose
   * `net.info` says `botFileBlob`. One larger than `maxBytes` is refused `too_large` at the header; `accept` checks the
   * type there too. Neither reads on.
   */
  async getBotFile(
    botId: string,
    path: string,
    maxBytes: number,
    options: BotFileReadOptions = {},
  ): Promise<{ bytes: Uint8Array; mime: string; name: string }> {
    const read = await this.readBulk({ t: 'botFile', botId, path }, maxBytes, options.signal, {
      tooLarge: true,
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
      ...(options.accept
        ? {
            check: (head: BlobHead) => {
              if (!options.accept!(head.mime)) throw new Error('This file can’t be shown here.')
            },
          }
        : {}),
    })
    return { bytes: read.bytes, mime: read.mime, name: read.name }
  }

  /** A `mousse.blob` read: `blob` with the size, the bytes, then `done`; at most `maxBytes`, within the blob limits. */
  private async readBulk(
    header: EngineMessage['header'],
    maxBytes: number,
    signal?: AbortSignal,
    extra: { onProgress?: (received: number, size: number) => void; check?: (head: BlobHead) => void; tooLarge?: boolean } = {},
  ): Promise<BlobHead & { bytes: Uint8Array }> {
    const options = { signal }
    let mime = ''
    let name = ''
    // The bytes go straight into one buffer of the size the computer names (within `maxBytes`): how it cuts them into
    // messages never costs the phone more than the file itself.
    let out = new Uint8Array(0)
    let size = -1
    let received = 0
    const budget = new AbortController()
    let spent = false
    const timer = setTimeout(() => {
      spent = true
      budget.abort()
    }, ENGINE_LIMITS.blobBudgetMs)
    const stop = (): void => budget.abort()
    options.signal?.addEventListener('abort', stop, { once: true })
    if (options.signal?.aborted) budget.abort()
    try {
      await this.exchange('mousse.blob', header, [], {
        deadlineMs: ENGINE_LIMITS.blobIdleMs,
        idle: true,
        idleOnBytes: true,
        signal: budget.signal,
        priority: PIPE_PRIORITY.BULK,
        until: 'done',
        onMessage: (message) => {
          if (message.header.t === 'blob') {
            const bytes = Number(message.header.bytes)
            if (size >= 0 || !Number.isSafeInteger(bytes) || bytes < 0) throw new NetError('bad_request')
            if (bytes > maxBytes) throw new NetError(extra.tooLarge ? 'too_large' : 'bad_request')
            size = bytes
            mime = typeof message.header.mime === 'string' ? message.header.mime : ''
            name = typeof message.header.name === 'string' ? message.header.name : ''
            extra.check?.({ size, mime, name })
            out = new Uint8Array(size)
          } else if (message.header.t === 'bytes' && message.parts[0]) {
            const part = message.parts[0]
            if (size < 0 || received + part.byteLength > size) throw new NetError('bad_request')
            // An empty one carries nothing and is not kept.
            if (!part.byteLength) return
            out.set(part, received)
            received += part.byteLength
            try {
              extra.onProgress?.(received, size)
            } catch {
              /* A progress listener does not end the read. */
            }
          }
        },
      })
    } catch (error) {
      throw spent && error instanceof NetError && error.code === 'cancelled' ? new NetError('deadline_exceeded') : error
    } finally {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', stop)
    }
    if (received !== size) throw new NetError('bad_request')
    return { bytes: out, size: received, mime, name }
  }

  /**
   * Sends the bytes of a staged value (`routed.send.open` / `routed.stage.open`) from `offset` on the bulk lane.
   * Answers how much the other computer holds at the end.
   */
  async putStaged(
    stage: string,
    offset: number,
    bytes: Uint8Array | StagedBytes,
    options: { signal?: AbortSignal; onHeld?: (received: number) => void } = {},
  ): Promise<number> {
    const reply = await this.exchange('mousse.put', { t: 'stage.put', stage, offset, bytes: bytes.byteLength }, [], {
      deadlineMs: ENGINE_LIMITS.uploadIdleMs,
      idle: true,
      priority: PIPE_PRIORITY.BULK,
      ...(options.signal ? { signal: options.signal } : {}),
      until: 'stored',
      onMessage: (message) => {
        if (message.header.t === 'held') options.onHeld?.(Number(message.header.received))
      },
      after: async (channel) => {
        const chunk = ENGINE_LIMITS.blobChunkBytes
        let sent = 0
        for await (const read of ArrayBuffer.isView(bytes) ? [bytes] : bytes.chunks()) {
          if (!channel.isOpen()) return
          for (let at = 0; at < read.byteLength; at += chunk) {
            const part = read.subarray(at, at + chunk)
            sent += part.byteLength
            if (sent > bytes.byteLength) throw new NetError('bad_request')
            channel.send({ t: 'bytes' }, [part])
            await channel.drained()
            if (!channel.isOpen()) return
          }
        }
        if (!channel.isOpen()) return
        if (sent !== bytes.byteLength) throw new NetError('bad_request')
        channel.send({ t: 'commit' })
      },
    })
    const received = Number(reply.header.received)
    if (!Number.isSafeInteger(received)) throw new NetError('bad_request')
    return received
  }

  /** Follows `stream` after `after`; returns the unsubscribe. */
  subscribe(stream: string, after: StreamHead, handlers: SubscriptionHandlers, options: EngineSubscribeOptions = {}): () => void {
    if (this.state() !== 'open') throw this.closeError ?? new NetError('peer_offline')
    const subscription = new LiveSubscription(this, stream, after, handlers, options.lane === 'bot' ? 'mousse.botsub' : 'mousse.sub', () =>
      this.subscriptions.delete(subscription),
    )
    this.subscriptions.add(subscription)
    subscription.start()
    return () => subscription.close()
  }

  /**
   * Reads a stream's whole current state on a sub stream. A computer accepts only `subscribe` first there, so this
   * subscribes from the start: the replay up to `caughtUp` is the state. When the computer no longer keeps the full
   * history it answers `snapshotRequired`, and `snapshot.get` on the same stream reads its snapshot instead.
   */
  snapshot(stream: string, options: EngineSubscribeOptions = {}): Promise<StreamSnapshot> {
    let target: StreamHead | undefined
    let records: StreamRecord[] = []
    let mode: 'replay' | 'snapshot' = 'replay'
    let channel: Channel | undefined
    const head = (value: unknown): StreamHead => {
      const h = value as StreamHead | undefined
      if (!h || typeof h.epoch !== 'number' || typeof h.seq !== 'number') throw new NetError('bad_request')
      return { epoch: h.epoch, seq: h.seq }
    }
    const finish = (): never => {
      try {
        channel?.send({ t: 'unsubscribe' })
      } catch {
        /* The stream ends next anyway. */
      }
      throw new SnapshotDone()
    }
    return this.exchange(
      options.lane === 'bot' ? 'mousse.botsub' : 'mousse.sub',
      // Epochs start at 1 and a computer refuses 0. A stream on a later epoch answers `snapshotRequired`.
      { t: 'subscribe', stream, after: { epoch: Number.isSafeInteger(options.epoch) && options.epoch! >= 1 ? options.epoch! : 1, seq: 0 } },
      [],
      {
        deadlineMs: ENGINE_LIMITS.snapshotIdleMs,
        idle: true,
        until: 'snapshot.done',
        after: (opened) => {
          channel = opened
        },
        onMessage: (message) => {
          const h = message.header
          switch (h.t) {
            case 'subscribed':
              if (mode !== 'replay') return
              target = head(h.head)
              if (target.seq === 0) finish()
              return
            case 'records':
              if (mode === 'replay') records.push(...recordsOf(stream, message))
              return
            case 'caughtUp':
              if (mode === 'replay' && target) finish()
              return
            case 'snapshotRequired':
              mode = 'snapshot'
              target = undefined
              records = []
              channel?.send({ t: 'snapshot.get', stream })
              return
            case 'snapshot': {
              const at = head(h.target)
              if (target && (target.epoch !== at.epoch || target.seq !== at.seq))
                throw new NetError('bad_request', 'Snapshot target changed mid-transfer.')
              target = at
              records.push(...recordsOf(stream, message))
              if (h.done === true) finish()
              return
            }
            default:
              return
          }
        },
      },
    ).then(() => {
      if (!target) throw new NetError('bad_request', 'A snapshot without a target.')
      return { target, records }
    })
  }

  /** @internal */
  open(label: EngineLabel, priority?: PipePriority): Channel {
    return new Channel(this.connection.open(label, priority === undefined ? {} : { priority }))
  }

  private markClosed(error: Error): void {
    if (this.closed) return
    this.closed = true
    this.closeError = error
    for (const listener of [...this.closedListeners]) {
      try {
        listener(error)
      } catch {
        /* Independent listeners. */
      }
    }
  }

  /** Opens a stream, sends one request and waits for its answer (`result`, or the message named in `until`). */
  private exchange(label: EngineLabel, header: EngineMessage['header'], parts: Uint8Array[], options: ExchangeOptions): Promise<EngineMessage> {
    if (this.state() !== 'open') return Promise.reject(this.closeError ?? new NetError('peer_offline'))
    if (options.signal?.aborted) return Promise.reject(new NetError('cancelled'))
    return new Promise<EngineMessage>((resolve, reject) => {
      let channel: Channel | undefined
      let settled = false
      const startedAt = Date.now()
      // How often the computer refused the stream unread, since when, and whether the exchange waits to open it again.
      let refusals = 0
      let firstRefusal: number | undefined
      let waitingToReopen = false
      let reopen: ReturnType<typeof setTimeout> | undefined
      const lost = (reason: string): void => finish(linkLost(reason))
      this.running.add(lost)
      const finish = (error: Error | undefined, message?: EngineMessage): void => {
        if (settled) return
        settled = true
        this.running.delete(lost)
        clearTimeout(timer)
        clearTimeout(reopen)
        options.signal?.removeEventListener('abort', abort)
        if (error) {
          if (channel?.isOpen()) channel.reset(error instanceof NetError ? error.code : 'internal')
          reject(error)
        } else {
          if (!options.keepOpen) channel?.end()
          resolve(message!)
        }
      }
      const abort = (): void => finish(new NetError('cancelled'))
      // Still refused when its time is up: busy, not slow, and nothing ran there.
      const expire = (): void => finish(waitingToReopen ? new NetError('rate_limited') : new NetError('deadline_exceeded'))
      let timer = setTimeout(expire, options.deadlineMs)
      options.signal?.addEventListener('abort', abort, { once: true })
      const failed = (error: unknown): void => finish(error instanceof Error ? error : new NetError('internal'))
      const open = (): void => {
        waitingToReopen = false
        let opened: Channel
        try {
          opened = this.open(label, options.priority)
        } catch (error) {
          return failed(error)
        }
        channel = opened
        let answered = false
        // An idle deadline counts from the last whole message, or with `idleOnBytes` from the last bytes that came.
        if (options.idle && options.idleOnBytes)
          opened.onBytes(() => {
            if (settled || opened !== channel) return
            clearTimeout(timer)
            timer = setTimeout(expire, options.deadlineMs)
          })
        opened.onEnd((reason) => {
          if (settled || opened !== channel) return
          // Refused before anything came back (no room there for another stream yet): the link is fine and nothing ran,
          // so the same request opens again after a short wait that grows, quietly, for at most `busyRetryMs` from the
          // first refusal and within the exchange's deadline. Still refused then: busy.
          if (!answered && reason !== undefined && REFUSED.has(reason) && this.state() === 'open') {
            const now = Date.now()
            // The window starts at the refusal, not at the open: a refusal that came late still gets its retries.
            firstRefusal ??= now
            const until = Math.min(firstRefusal + ENGINE_LIMITS.busyRetryMs, startedAt + options.deadlineMs)
            const wait = Math.min(ENGINE_LIMITS.refusedRetryMaxMs, ENGINE_LIMITS.refusedRetryFirstMs * 2 ** refusals++)
            // No time for another try before either limit: busy now, not a last open the limits would cut short.
            if (now + wait >= until) return finish(new NetError('rate_limited'))
            waitingToReopen = true
            reopen = setTimeout(() => {
              if (settled) return
              // A wait that ran late (the phone asleep, a busy page) opens nothing past the limits.
              if (Date.now() >= until) return finish(new NetError('rate_limited'))
              open()
            }, wait)
            return
          }
          finish(reason !== undefined && REFUSED.has(reason) ? new NetError('rate_limited') : linkLost(reason))
        })
        opened.onMessage((message) => {
          if (settled || opened !== channel) return
          answered = true
          if (options.idle) {
            clearTimeout(timer)
            timer = setTimeout(expire, options.deadlineMs)
          }
          const t = message.header.t
          if (t === 'error') return finish(fromEngineError(message.header.error))
          // A sub stream that the computer ends with an error (a refused read) says why before it closes.
          if (t === 'end' && message.header.error) return finish(fromEngineError(message.header.error))
          if (t === 'progress') {
            try {
              options.onProgress?.(message.header.data)
            } catch {
              /* A progress listener does not end the call. */
            }
            return
          }
          if (t === (options.until ?? 'result')) return finish(undefined, message)
          try {
            options.onMessage?.(message)
          } catch (error) {
            if (error instanceof SnapshotDone) return finish(undefined, message)
            failed(error)
          }
        })
        try {
          opened.send(header, parts)
        } catch (error) {
          return failed(error)
        }
        // What follows on a stream since refused (waiting to open again, or opened again) no longer decides the exchange.
        void Promise.resolve(options.after?.(opened)).catch((error: unknown) => {
          if (opened === channel && opened.isOpen()) failed(error)
        })
      }
      open()
    })
  }
}

/** Ends a snapshot read at its last chunk without an extra message. */
class SnapshotDone extends Error {}

class LiveSubscription {
  private channel?: Channel
  private stopped = false
  private readonly offClosed: () => void
  constructor(
    private readonly client: EngineClient,
    readonly stream: string,
    private after: StreamHead,
    private readonly handlers: SubscriptionHandlers,
    private readonly label: EngineLabel,
    private readonly gone: () => void,
  ) {
    this.offClosed = client.onClosed((error) => this.fail(error ?? new NetError('peer_offline')))
  }

  start(): void {
    const channel = this.client.open(this.label)
    this.channel = channel
    channel.onEnd((reason) => {
      if (this.channel !== channel) return
      this.fail(
        reason === undefined
          ? new NetError('cancelled')
          : REFUSED.has(reason)
            ? new NetError('rate_limited')
            : linkLost(reason),
      )
    })
    channel.onMessage((message) => this.handle(message))
    channel.send({ t: 'subscribe', stream: this.stream, after: this.after })
  }

  close(): void {
    if (this.stopped) return
    this.stopped = true
    this.offClosed()
    this.gone()
    const channel = this.channel
    if (!channel?.isOpen()) return
    try {
      channel.send({ t: 'unsubscribe' })
      channel.end()
    } catch {
      channel.reset('cancelled')
    }
  }

  private fail(error: Error): void {
    if (this.stopped) return
    this.stopped = true
    this.offClosed()
    this.gone()
    if (this.channel?.isOpen()) this.channel.reset(error instanceof NetError ? error.code : 'internal')
    this.handlers.ended?.(error)
  }

  private handle(message: EngineMessage): void {
    if (this.stopped) return
    const h = message.header
    try {
      switch (h.t) {
        case 'subscribed':
          return this.handlers.subscribed?.(h.head as StreamHead)
        case 'records': {
          const records = recordsOf(this.stream, message)
          const last = records.at(-1)
          if (last) this.after = { epoch: last.epoch, seq: last.seq }
          return this.handlers.records(records, h.replay === true)
        }
        case 'caughtUp':
          return this.handlers.caughtUp?.()
        case 'snapshotRequired': {
          const handler = this.handlers.snapshotRequired
          this.close()
          return handler?.(typeof h.reason === 'string' ? h.reason : 'snapshot_required', h.head as StreamHead)
        }
        case 'delta':
          return this.handlers.delta?.(h.data)
        case 'end':
        case 'error':
          return this.fail(fromEngineError(h.error))
        default:
          throw new NetError('bad_request', `Unexpected ${h.t} on a subscription.`)
      }
    } catch (error) {
      this.fail(error instanceof Error ? error : new NetError('internal'))
    }
  }
}
