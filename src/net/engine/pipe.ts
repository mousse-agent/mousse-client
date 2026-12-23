// The loopback binary WebSocket between the native `mousse-net` transport and this app (data plane). One socket
// multiplexes every engine stream of every paired computer; see `docs/mousse-net-bridge-contract.md` for the frames.
import { NetError } from '../errors'
import {
  PIPE_CONN_STATE,
  PIPE_OP,
  PIPE_PATH_KIND,
  PIPE_PRIORITY,
  PIPE_PROTOCOL_VERSION,
  type AccountDevice,
  type BytePathEndpoint,
  type EngineConnection,
  type EngineLabel,
  type EngineStream,
  type PipeConnState,
  type PipePathKind,
  type PipePriority,
  type PeerSnapshot,
  type RouteEdit,
  type AddRouteKind,
} from './contract'

export type PipeFrame =
  | { op: typeof PIPE_OP.OPEN_STREAM; streamId: number; priority: PipePriority; peer: string; label: string }
  | { op: typeof PIPE_OP.OPEN_STREAM_AT; streamId: number; priority: PipePriority; peer: string; label: string; generation: string }
  | { op: typeof PIPE_OP.WATCH_PEERS }
  | { op: typeof PIPE_OP.PEER_SNAPSHOT; snapshot: PeerSnapshot }
  | { op: typeof PIPE_OP.CONTROL; command: string }
  | { op: typeof PIPE_OP.CONTROL_RESULT; request: number; ok: boolean; data: Uint8Array }
  | { op: typeof PIPE_OP.STREAM_DATA; streamId: number; data: Uint8Array }
  | { op: typeof PIPE_OP.STREAM_FIN; streamId: number }
  | { op: typeof PIPE_OP.STREAM_RESET; streamId: number; reason: string }
  | { op: typeof PIPE_OP.STREAM_OPENED; streamId: number; ok: boolean; error: string }
  | { op: typeof PIPE_OP.CONN_STATE; state: PipeConnState; path: PipePathKind; peer: string; connId: string }
  | { op: typeof PIPE_OP.PING; seq: bigint }
  | { op: typeof PIPE_OP.PONG; seq: bigint }

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

class Writer {
  private readonly chunks: number[] = []
  private readonly blobs: Array<[number, Uint8Array]> = []
  private length = 0
  u8(value: number): this {
    this.chunks.push(value & 0xff)
    this.length += 1
    return this
  }
  u16(value: number): this {
    if (value > 0xffff) throw new NetError('too_large')
    return this.u8(value >>> 8).u8(value)
  }
  u32(value: number): this {
    return this.u8(value >>> 24).u8(value >>> 16).u8(value >>> 8).u8(value)
  }
  u64(value: bigint): this {
    for (let shift = 56n; shift >= 0n; shift -= 8n) this.u8(Number((value >> shift) & 0xffn))
    return this
  }
  str16(value: string): this {
    const bytes = encoder.encode(value)
    this.u16(bytes.byteLength)
    return this.raw(bytes)
  }
  raw(bytes: Uint8Array): this {
    this.blobs.push([this.chunks.length, bytes])
    this.length += bytes.byteLength
    return this
  }
  done(): Uint8Array {
    const out = new Uint8Array(this.length)
    let at = 0
    let blob = 0
    for (let index = 0; index <= this.chunks.length; index++) {
      while (blob < this.blobs.length && this.blobs[blob]![0] === index) {
        const bytes = this.blobs[blob++]![1]
        out.set(bytes, at)
        at += bytes.byteLength
      }
      if (index < this.chunks.length) out[at++] = this.chunks[index]!
    }
    return out
  }
}

class Reader {
  private at = 0
  private readonly view: DataView
  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }
  private need(count: number): void {
    if (this.at + count > this.bytes.byteLength) throw new NetError('bad_request', 'Truncated pipe frame.')
  }
  u8(): number {
    this.need(1)
    return this.view.getUint8(this.at++)
  }
  u16(): number {
    this.need(2)
    const value = this.view.getUint16(this.at, false)
    this.at += 2
    return value
  }
  u32(): number {
    this.need(4)
    const value = this.view.getUint32(this.at, false)
    this.at += 4
    return value
  }
  u64(): bigint {
    this.need(8)
    const value = this.view.getBigUint64(this.at, false)
    this.at += 8
    return value
  }
  str16(): string {
    const length = this.u16()
    this.need(length)
    const value = decoder.decode(this.bytes.subarray(this.at, this.at + length))
    this.at += length
    return value
  }
  rest(): Uint8Array {
    const value = this.bytes.slice(this.at)
    this.at = this.bytes.byteLength
    return value
  }
  end(): void {
    if (this.at !== this.bytes.byteLength) throw new NetError('bad_request', 'Trailing bytes in pipe frame.')
  }
}

export function encodePipeFrame(frame: PipeFrame): Uint8Array {
  const w = new Writer().u8(PIPE_PROTOCOL_VERSION).u8(frame.op)
  switch (frame.op) {
    case PIPE_OP.OPEN_STREAM:
      return w.u32(frame.streamId).u8(frame.priority).str16(frame.peer).str16(frame.label).done()
    case PIPE_OP.OPEN_STREAM_AT:
      return w.u32(frame.streamId).u8(frame.priority).str16(frame.peer).str16(frame.label).str16(frame.generation).done()
    case PIPE_OP.WATCH_PEERS:
      return w.done()
    case PIPE_OP.PEER_SNAPSHOT:
      return w.raw(encoder.encode(JSON.stringify(frame.snapshot))).done()
    case PIPE_OP.CONTROL:
      return w.str16(frame.command).done()
    case PIPE_OP.CONTROL_RESULT:
      return w.u32(frame.request).u8(frame.ok ? 1 : 0).raw(frame.data).done()
    case PIPE_OP.STREAM_DATA:
      return w.u32(frame.streamId).raw(frame.data).done()
    case PIPE_OP.STREAM_FIN:
      return w.u32(frame.streamId).done()
    case PIPE_OP.STREAM_RESET:
      return w.u32(frame.streamId).str16(frame.reason).done()
    case PIPE_OP.STREAM_OPENED:
      return w.u32(frame.streamId).u8(frame.ok ? 1 : 0).str16(frame.error).done()
    case PIPE_OP.CONN_STATE:
      return w.u8(frame.state).u8(frame.path).str16(frame.peer).str16(frame.connId).done()
    case PIPE_OP.PING:
    case PIPE_OP.PONG:
      return w.u64(frame.seq).done()
  }
}

export function decodePipeFrame(bytes: Uint8Array): PipeFrame {
  const r = new Reader(bytes)
  if (r.u8() !== PIPE_PROTOCOL_VERSION) throw new NetError('incompatible_peer', 'Unknown pipe frame version.')
  const op = r.u8()
  let frame: PipeFrame
  switch (op) {
    case PIPE_OP.OPEN_STREAM: {
      const streamId = r.u32()
      const priority = r.u8()
      if (priority !== PIPE_PRIORITY.INTERACTIVE && priority !== PIPE_PRIORITY.BULK) throw new NetError('bad_request')
      frame = { op, streamId, priority, peer: r.str16(), label: r.str16() }
      break
    }
    case PIPE_OP.STREAM_DATA:
      return { op, streamId: r.u32(), data: r.rest() }
    case PIPE_OP.STREAM_FIN:
      frame = { op, streamId: r.u32() }
      break
    case PIPE_OP.STREAM_RESET:
      frame = { op, streamId: r.u32(), reason: r.str16() }
      break
    case PIPE_OP.STREAM_OPENED:
      frame = { op, streamId: r.u32(), ok: r.u8() === 1, error: r.str16() }
      break
    case PIPE_OP.CONN_STATE: {
      const state = r.u8()
      const path = r.u8()
      if (state > PIPE_CONN_STATE.REMOVED || path > PIPE_PATH_KIND.RELAY) throw new NetError('bad_request')
      frame = { op, state: state as PipeConnState, path: path as PipePathKind, peer: r.str16(), connId: r.str16() }
      break
    }
    case PIPE_OP.OPEN_STREAM_AT: {
      const streamId = r.u32()
      const priority = r.u8()
      if (priority > PIPE_PRIORITY.BULK) throw new NetError('bad_request')
      frame = { op, streamId, priority: priority as PipePriority, peer: r.str16(), label: r.str16(), generation: r.str16() }
      break
    }
    case PIPE_OP.WATCH_PEERS:
      frame = { op }
      break
    case PIPE_OP.PEER_SNAPSHOT:
      frame = { op, snapshot: JSON.parse(decoder.decode(r.rest())) as PeerSnapshot }
      break
    case PIPE_OP.CONTROL:
      frame = { op, command: r.str16() }
      break
    case PIPE_OP.CONTROL_RESULT:
      frame = { op, request: r.u32(), ok: r.u8() === 1, data: r.rest() }
      break
    case PIPE_OP.PING:
    case PIPE_OP.PONG:
      frame = { op, seq: r.u64() }
      break
    default:
      throw new NetError('bad_request', `Unknown pipe op ${op}.`)
  }
  r.end()
  return frame
}

/** The part of a WebSocket the pipe uses, so tests can inject one. */
export interface PipeSocket {
  binaryType: string
  readonly readyState: number
  send(data: Uint8Array): void
  close(code?: number, reason?: string): void
  onopen: ((event: unknown) => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: ((event: { code?: number; reason?: string }) => void) | null
  onerror: ((event: unknown) => void) | null
}

export type PipeSocketFactory = (url: string) => PipeSocket

export interface ConnStateEvent {
  peer: string
  connId: string
  state: PipeConnState
  path: PipePathKind
}

export interface LoopbackPipeOptions {
  supervise?: boolean
  webSocketFactory?: PipeSocketFactory
  /** How long the socket may take to open; 3 s by default. */
  connectTimeoutMs?: number
}

const PIPE_CONNECT_MS = 3_000

const WS_OPEN = 1

/**
 * The data-plane client: one loopback socket carrying every stream. `connection(peer)` hands out the current
 * connection of a paired computer; a path switch (new `connId`) closes the old one and makes a new one.
 */
export class LoopbackPipeClient {
  private socket?: PipeSocket
  private readonly streams = new Map<number, PipeStream>()
  private readonly connections = new Map<string, PipeConnection>()
  private readonly states = new Map<string, ConnStateEvent>()
  private readonly stateListeners = new Set<(event: ConnStateEvent) => void>()
  private readonly closeListeners = new Set<(reason: string) => void>()
  private readonly pings = new Map<bigint, () => void>()
  /** Pings sent by `drained`, by their seq. */
  private readonly drains = new Map<bigint, () => void>()
  private snapshot?: PeerSnapshot
  private readonly snapshotListeners = new Set<(state: PeerSnapshot) => void>()
  private readonly controls = new Map<number, (ok: boolean, data?: Uint8Array) => void>()
  private nextControl = 1
  private nextStream = 1
  private nextPing = 1n
  private closed = false

  constructor(
    private readonly endpoint: BytePathEndpoint,
    private readonly options: LoopbackPipeOptions = {},
  ) {}

  /** Opens the loopback socket; resolves once it is open, and when supervised once the engine's first list is here. */
  connect(): Promise<void> {
    if (this.socket) return Promise.reject(new NetError('conflict', 'Already connected.'))
    const factory = this.options.webSocketFactory ?? ((url: string) => new WebSocket(url) as unknown as PipeSocket)
    const separator = this.endpoint.url.includes('?') ? '&' : '?'
    const socket = factory(`${this.endpoint.url}${separator}t=${encodeURIComponent(this.endpoint.token)}`)
    socket.binaryType = 'arraybuffer'
    this.socket = socket
    return new Promise<void>((resolve, reject) => {
      let ready = false
      // A socket that never opens (a frozen WebView, an engine that is not up) must not hang its caller.
      const timer = setTimeout(() => {
        if (ready) return
        reject(new NetError('route_unreachable', 'The loopback pipe did not open in time.'))
        this.close('connect_timeout')
      }, this.options.connectTimeoutMs ?? PIPE_CONNECT_MS)
      const done = () => {
        clearTimeout(timer)
        ready = true
        resolve()
      }
      socket.onopen = () => {
        if (!this.options.supervise) return done()
        this.onPeerSnapshot(done)
        this.send({ op: PIPE_OP.WATCH_PEERS })
      }
      socket.onerror = () => {
        clearTimeout(timer)
        if (!ready) reject(new NetError('route_unreachable', 'The loopback pipe did not open.'))
      }
      socket.onclose = (event) => {
        clearTimeout(timer)
        if (!ready) reject(new NetError('route_unreachable', 'The loopback pipe did not open.'))
        this.teardown(event.reason || 'pipe_closed')
      }
      socket.onmessage = (event) => {
        const data = event.data
        const bytes = data instanceof Uint8Array ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : undefined
        if (!bytes) return
        try {
          this.receive(decodePipeFrame(bytes))
        } catch {
          this.close('bad_frame')
        }
      }
    })
  }

  isOpen(): boolean {
    return !this.closed && this.socket?.readyState === WS_OPEN
  }

  /** The current connection to `peer`, while the engine says it is connected. */
  connection(peer: string): EngineConnection | undefined {
    const existing = this.connections.get(peer)
    if (existing?.isOpen() || !this.isOpen()) return existing
    // The app closed its use of this connection, but the engine still has it: the engine sends no new
    // CONN_STATE for an unchanged connection, so hand out a fresh view of it here.
    const state = this.states.get(peer)
    if (state?.state !== PIPE_CONN_STATE.CONNECTED) return existing
    const fresh = new PipeConnection(this, peer, state.connId)
    this.connections.set(peer, fresh)
    return fresh
  }

  /** The last `CONN_STATE` the engine sent for `peer`. */
  connState(peer: string): ConnStateEvent | undefined {
    return this.states.get(peer)
  }

  onConnState(listener: (event: ConnStateEvent) => void): () => void {
    this.stateListeners.add(listener)
    return () => this.stateListeners.delete(listener)
  }

  onPeerSnapshot(listener: (state: PeerSnapshot) => void): () => void {
    this.snapshotListeners.add(listener)
    if (this.snapshot) listener(this.snapshot)
    return () => this.snapshotListeners.delete(listener)
  }

  /** A session whose streams stay bound to the published generation. */
  connectionAt(identity: string, generation: string): EngineConnection {
    const active = this.snapshot?.computers.find((peer) => peer.identity === identity)
    const conn = this.connection(identity)
    if (!conn?.isOpen() || conn.id !== generation || active?.generation !== generation) {
      throw new NetError('peer_offline', 'The computer changed connection while opening.')
    }
    return conn
  }

  candidate(identity: string, generation: string): EngineConnection {
    return new PipeConnection(this, identity, generation)
  }

  async editRoute(identity: string, id: string, edit: RouteEdit): Promise<void> {
    await this.controlRequest({ op: 'route', identity, id, edit })
  }

  async addRoute(identity: string, kind: AddRouteKind, address: string): Promise<void> {
    await this.controlRequest({ op: 'route_add', identity, kind, address })
  }

  async accountDescriptors(): Promise<AccountDevice[]> {
    const data = await this.controlRequest({ op: 'descriptors' })
    return JSON.parse(decoder.decode(data)) as AccountDevice[]
  }

  private controlRequest(command: Record<string, string>): Promise<Uint8Array> {
    if (!this.snapshot) return Promise.reject(new NetError('route_unreachable', 'The local engine is unavailable.'))
    const request = this.nextControl++
    return new Promise((resolve, reject) => {
      const settle = (ok: boolean, data?: Uint8Array) => {
        clearTimeout(timer)
        this.controls.delete(request)
        if (ok) resolve(data ?? new Uint8Array())
        else reject(new NetError('route_unreachable', data?.length ? decoder.decode(data) : 'The local engine did not accept the request.'))
      }
      const timer = setTimeout(() => settle(false), PIPE_CONNECT_MS)
      this.controls.set(request, settle)
      try {
        this.send({ op: PIPE_OP.CONTROL, command: JSON.stringify({ ...command, request }) })
      } catch {
        settle(false)
      }
    })
  }

  retryPeer(identity: string): void {
    if (this.snapshot && this.isOpen()) {
      this.send({ op: PIPE_OP.CONTROL, command: JSON.stringify({ op: 'retry', identity }) })
    }
  }

  /** The person was shown the notice `id`: the engine drops it. */
  noticeSeen(id: string): void {
    if (this.snapshot && this.isOpen()) {
      this.send({ op: PIPE_OP.CONTROL, command: JSON.stringify({ op: 'notice_seen', id }) })
    }
  }

  appReady(identity: string, generation: string): void {
    if (this.snapshot && this.isOpen()) {
      this.send({ op: PIPE_OP.CONTROL, command: JSON.stringify({ op: 'ready', identity, generation }) })
    }
  }

  onClose(listener: (reason: string) => void): () => void {
    this.closeListeners.add(listener)
    return () => this.closeListeners.delete(listener)
  }

  /** Round trip over the pipe in milliseconds. */
  ping(timeoutMs = 5_000): Promise<number> {
    if (!this.isOpen()) return Promise.reject(new NetError('peer_offline'))
    const seq = this.nextPing++
    const started = performance.now()
    return new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pings.delete(seq)
        reject(new NetError('deadline_exceeded'))
      }, timeoutMs)
      this.pings.set(seq, () => {
        clearTimeout(timer)
        resolve(performance.now() - started)
      })
      this.send({ op: PIPE_OP.PING, seq })
    })
  }

  /**
   * Resolves once the native side has read everything written to the socket before this call: it answers a ping only
   * after reading what came before it, and it reads a stream's bytes only as fast as they go out. No timer: an upload
   * goes on with the app in the background, where timers wait. At once when the pipe is closed, or when it closes.
   */
  drained(): Promise<void> {
    if (!this.isOpen()) return Promise.resolve()
    const seq = this.nextPing++
    return new Promise<void>((resolve) => {
      this.drains.set(seq, resolve)
      this.send({ op: PIPE_OP.PING, seq })
    })
  }

  close(reason = 'closed'): void {
    if (this.closed) return
    try {
      this.socket?.close(1000, reason)
    } catch {
      /* Already closing. */
    }
    this.teardown(reason)
  }

  /** @internal */
  send(frame: PipeFrame): void {
    if (!this.isOpen()) throw new NetError('peer_offline')
    this.socket!.send(encodePipeFrame(frame))
  }

  /** @internal */
  openStream(connection: PipeConnection, label: EngineLabel, priority: PipePriority): PipeStream {
    if (!this.isOpen()) throw new NetError('peer_offline')
    const id = this.nextStream
    this.nextStream = this.nextStream >= 0xffffffff ? 1 : this.nextStream + 1
    const stream = new PipeStream(this, connection, id, label)
    this.streams.set(id, stream)
    const frame = { streamId: id, priority, peer: connection.peer, label }
    this.send(this.snapshot
      ? { ...frame, op: PIPE_OP.OPEN_STREAM_AT, generation: connection.id }
      : { ...frame, op: PIPE_OP.OPEN_STREAM })
    return stream
  }

  /** @internal */
  forget(id: number): void {
    this.streams.delete(id)
  }

  private receive(frame: PipeFrame): void {
    switch (frame.op) {
      case PIPE_OP.STREAM_DATA:
        return this.streams.get(frame.streamId)?.remoteData(frame.data)
      case PIPE_OP.STREAM_FIN:
        return this.streams.get(frame.streamId)?.remoteEnd(undefined)
      case PIPE_OP.STREAM_RESET:
        return this.streams.get(frame.streamId)?.remoteEnd(frame.reason || 'reset')
      case PIPE_OP.STREAM_OPENED:
        return this.streams.get(frame.streamId)?.opened(frame.ok, frame.error)
      case PIPE_OP.CONN_STATE:
        if (!this.snapshot) this.connState_(frame)
        return
      case PIPE_OP.PEER_SNAPSHOT:
        this.snapshot = frame.snapshot
        this.applyPeerConnections(frame.snapshot)
        for (const listener of this.snapshotListeners) listener(frame.snapshot)
        return
      case PIPE_OP.CONTROL_RESULT:
        return this.controls.get(frame.request)?.(frame.ok, frame.data)
      case PIPE_OP.CONTROL:
      case PIPE_OP.WATCH_PEERS:
        return
      case PIPE_OP.PING:
        return this.send({ op: PIPE_OP.PONG, seq: frame.seq })
      case PIPE_OP.PONG: {
        const done = this.pings.get(frame.seq) ?? this.drains.get(frame.seq)
        this.pings.delete(frame.seq)
        this.drains.delete(frame.seq)
        return done?.()
      }
      case PIPE_OP.OPEN_STREAM:
      case PIPE_OP.OPEN_STREAM_AT:
        // The phone serves no streams; refuse one the engine opens toward it.
        return this.send({ op: PIPE_OP.STREAM_RESET, streamId: frame.streamId, reason: 'refused' })
    }
  }

  private applyPeerConnections(snapshot: PeerSnapshot): void {
    const removed = new Set(this.states.keys())
    for (const peer of snapshot.computers) {
      removed.delete(peer.identity)
      const state = peer.state === 'connected' ? PIPE_CONN_STATE.CONNECTED
        : peer.state === 'connecting' ? PIPE_CONN_STATE.CONNECTING : PIPE_CONN_STATE.OFFLINE
      const path = peer.path === 'relay' ? PIPE_PATH_KIND.RELAY : peer.path ? PIPE_PATH_KIND.DIRECT : PIPE_PATH_KIND.NONE
      const before = this.states.get(peer.identity)
      const connId = peer.generation ?? ''
      if (before?.state === state && before.path === path && before.connId === connId) continue
      this.connState_({ op: PIPE_OP.CONN_STATE, peer: peer.identity, connId, state, path })
    }
    for (const peer of removed) {
      this.connState_({ op: PIPE_OP.CONN_STATE, peer, connId: '', state: PIPE_CONN_STATE.REMOVED, path: PIPE_PATH_KIND.NONE })
    }
  }

  private connState_(frame: Extract<PipeFrame, { op: typeof PIPE_OP.CONN_STATE }>): void {
    const event: ConnStateEvent = { peer: frame.peer, connId: frame.connId, state: frame.state, path: frame.path }
    const existing = this.connections.get(frame.peer)
    if (frame.state === PIPE_CONN_STATE.CONNECTED) {
      if (existing?.isOpen() && !this.snapshot) {
        if (existing.id !== frame.connId) existing.switchedTo(frame.connId)
      } else if (!existing?.isOpen() || existing.id !== frame.connId) {
        this.connections.set(frame.peer, new PipeConnection(this, frame.peer, frame.connId))
        existing?.closeWith('path_replaced')
      }
    } else if (existing) {
      this.connections.delete(frame.peer)
      existing.closeWith(frame.state === PIPE_CONN_STATE.REMOVED ? 'removed' : 'offline')
    }
    if (frame.state === PIPE_CONN_STATE.REMOVED) this.states.delete(frame.peer)
    else this.states.set(frame.peer, event)
    for (const listener of [...this.stateListeners]) {
      try {
        listener(event)
      } catch {
        /* Independent listeners. */
      }
    }
  }

  private teardown(reason: string): void {
    if (this.closed) return
    this.closed = true
    for (const connection of [...this.connections.values()]) connection.closeWith(reason)
    this.connections.clear()
    for (const stream of [...this.streams.values()]) stream.remoteEnd(reason)
    this.streams.clear()
    this.pings.clear()
    for (const done of this.drains.values()) done()
    this.drains.clear()
    for (const settle of this.controls.values()) settle(false)
    for (const listener of [...this.closeListeners]) listener(reason)
  }
}

/** One computer's connection as the engine reported it (`CONN_STATE` connected with this `connId`). */
export class PipeConnection implements EngineConnection {
  private readonly streams = new Set<PipeStream>()
  private readonly closeListeners = new Set<(reason: string) => void>()
  private closedReason?: string
  private currentId: string
  constructor(
    private readonly pipe: LoopbackPipeClient,
    readonly peer: string,
    id: string,
  ) {
    this.currentId = id
  }

  /** The engine's id for the computer's current path; it changes on a path switch. */
  get id(): string {
    return this.currentId
  }

  markAppReady(): void {
    this.pipe.appReady(this.peer, this.id)
  }

  /** @internal The engine moved the computer to another path (`CONN_STATE` connected with a new `connId`). */
  switchedTo(id: string): void {
    this.currentId = id
  }

  open(label: EngineLabel, options: { priority?: PipePriority } = {}): EngineStream {
    if (!this.isOpen()) throw new NetError('peer_offline')
    const stream = this.pipe.openStream(this, label, options.priority ?? PIPE_PRIORITY.INTERACTIVE)
    this.streams.add(stream)
    return stream
  }

  onClose(listener: (reason: string) => void): void {
    if (this.closedReason !== undefined) {
      const reason = this.closedReason
      queueMicrotask(() => listener(reason))
    } else this.closeListeners.add(listener)
  }

  /** Ends this app's use of the connection: its streams are reset. The engine keeps the connection itself. */
  close(reason: string): void {
    for (const stream of [...this.streams]) stream.reset(reason)
    this.closeWith(reason)
  }

  isOpen(): boolean {
    return this.closedReason === undefined && this.pipe.isOpen()
  }

  /** @internal */
  dropStream(stream: PipeStream): void {
    this.streams.delete(stream)
  }

  /** @internal */
  closeWith(reason: string): void {
    if (this.closedReason !== undefined) return
    this.closedReason = reason
    for (const stream of [...this.streams]) stream.remoteEnd(reason)
    this.streams.clear()
    for (const listener of [...this.closeListeners]) {
      try {
        listener(reason)
      } catch {
        /* Independent listeners. */
      }
    }
    this.closeListeners.clear()
  }
}

/** One stream over the pipe. Writes made before the engine answers `STREAM_OPENED` wait for it. */
export class PipeStream implements EngineStream {
  private readonly dataListeners = new Set<(bytes: Uint8Array) => void>()
  private readonly endListeners = new Set<(reason?: string) => void>()
  private state: 'opening' | 'open' | 'failed' = 'opening'
  private readonly queued: PipeFrame[] = []
  private localDone = false
  private remoteDone = false
  private readonly readyPromise: Promise<void>
  private resolveReady!: () => void
  private rejectReady!: (error: Error) => void

  constructor(
    private readonly pipe: LoopbackPipeClient,
    private readonly connection: PipeConnection,
    readonly id: number,
    readonly label: EngineLabel,
  ) {
    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve
      this.rejectReady = reject
    })
    this.readyPromise.catch(() => {})
  }

  ready(): Promise<void> {
    return this.readyPromise
  }

  drained(): Promise<void> {
    return this.pipe.drained()
  }

  write(bytes: Uint8Array): void {
    if (this.localDone) throw new NetError('peer_offline')
    this.emit({ op: PIPE_OP.STREAM_DATA, streamId: this.id, data: bytes })
  }

  end(): void {
    if (this.localDone) return
    this.localDone = true
    this.emit({ op: PIPE_OP.STREAM_FIN, streamId: this.id })
    this.maybeForget()
  }

  reset(reason = 'cancelled'): void {
    const wasDone = this.localDone && this.remoteDone
    this.localDone = true
    if (!wasDone && this.state !== 'failed') {
      try {
        this.pipe.send({ op: PIPE_OP.STREAM_RESET, streamId: this.id, reason })
      } catch {
        /* The pipe is gone; nothing to tell. */
      }
    }
    this.queued.length = 0
    this.remoteEnd(reason)
  }

  onData(listener: (bytes: Uint8Array) => void): void {
    this.dataListeners.add(listener)
  }

  onEnd(listener: (reason?: string) => void): void {
    this.endListeners.add(listener)
  }

  /** @internal */
  opened(ok: boolean, error: string): void {
    if (this.state !== 'opening') return
    if (!ok) {
      this.state = 'failed'
      this.queued.length = 0
      this.rejectReady(new NetError('peer_offline', error || 'refused'))
      this.localDone = true
      this.remoteEnd(error || 'refused')
      return
    }
    this.state = 'open'
    for (const frame of this.queued.splice(0)) this.pipe.send(frame)
    this.resolveReady()
  }

  /** @internal */
  remoteData(bytes: Uint8Array): void {
    if (this.remoteDone) return
    for (const listener of [...this.dataListeners]) listener(bytes)
  }

  /** @internal FIN (no reason) or reset (a reason). */
  remoteEnd(reason: string | undefined): void {
    if (this.remoteDone) return
    this.remoteDone = true
    if (reason !== undefined) {
      this.localDone = true
      this.queued.length = 0
      if (this.state === 'opening') {
        this.state = 'failed'
        this.rejectReady(new NetError('peer_offline', reason))
      }
    }
    for (const listener of [...this.endListeners]) {
      try {
        listener(reason)
      } catch {
        /* Independent listeners. */
      }
    }
    this.maybeForget()
  }

  private emit(frame: PipeFrame): void {
    if (this.state === 'opening') this.queued.push(frame)
    else if (this.state === 'open') this.pipe.send(frame)
  }

  private maybeForget(): void {
    if (!this.localDone || !this.remoteDone) return
    this.pipe.forget(this.id)
    this.connection.dropStream(this)
  }
}
