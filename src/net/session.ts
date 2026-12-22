import type { BotFileReadOptions } from './engine/client'
import type { ThreadViewHandlers, ThreadViewStream } from './engine/threadView'

export interface StreamHead {
  epoch: number
  seq: number
}

export interface StreamRecord {
  seq: number
  epoch: number
  recvTs: number
  bytes: Uint8Array
  envelope: Envelope
}

export interface Envelope {
  v: number
  minor: number
  id: string
  stream: string
  type: string
  crit: boolean
  author: { user: string; node: string; keyEpoch: number }
  ts: number
  body: unknown
}

export interface SubscriptionHandlers {
  subscribed?(head: StreamHead): void
  records(records: StreamRecord[], replay: boolean): void
  caughtUp?(): void
  snapshotRequired?(reason: string, head: StreamHead): void
  /** The subscription ended: an error from the computer, or the session closed. */
  ended?(error: Error): void
  /** An unsigned, never-stored `delta` the computer sent over this authenticated session for the stream. */
  delta?(data: unknown): void
}

export interface RpcOptions {
  idem?: string
  deadlineMs?: number
  signal?: AbortSignal
  /**
   * The time (ms since the epoch) after which the call is not sent, nor sent again on another path (`PathSession`): a
   * call that waited for a path past it fails `cancelled`, also when the phone slept through it.
   */
  notAfter?: number
  onProgress?: (data: unknown) => void
  /** Reuse an id, for example to collect a result after reconnecting. */
  id?: string
  /**
   * False: a path lost before the answer does not send the call again by itself (`PathSession`); its result is asked
   * for by id instead (`rpcResult`). For a call whose params must travel once, such as secret values.
   */
  replay?: boolean
}

/** A complete stream snapshot: every retained record through `target`. */
export interface StreamSnapshot {
  target: StreamHead
  records: StreamRecord[]
}

export type SessionState = 'connecting' | 'open' | 'closed'

/** A value of a send: its size and digest, and its bytes from an offset, a piece at a time (`RoutedSession`). */
export interface StagedValue {
  size: number
  blob: string
  chunks(from: number): AsyncIterable<Uint8Array>
}

/** What the phone's computer view needs from its session. */
export interface SessionLink {
  readonly state: SessionState
  readonly closeReason?: Error
  onStateChange(listener: (state: SessionState) => void): () => void
  onClose(listener: (error?: Error) => void): () => void
  rpc(method: string, params: unknown, options?: RpcOptions): Promise<unknown>
  subscribe(stream: string, after: StreamHead, handlers: SubscriptionHandlers): () => void
  snapshot(stream: string): Promise<StreamSnapshot>
  close(error?: Error): void
  /**
   * Sends a call's large values ahead of it (an engine link: `routed.send.open`, then the bytes on the bulk lane) and
   * answers the ids the call names them by (`stagedValues`). Absent on a link that stages images with `attachments.stage`.
   */
  readonly generation?: string
  onAccessChange?(listener: (mine: unknown) => void): () => void
  /** Tells the computer that this phone forgot it (an engine link). Never throws. */
  sayForgotten?(): Promise<void>
  stageValues?(method: string, values: Record<string, unknown>, idem: string, onProgress?: (sent: number, total: number) => void, signal?: AbortSignal): Promise<Record<string, string>>
  /**
   * `stageValues` with more values in the same send (`raw`), sent as they are and named by the call itself (a thread
   * message's files as raw bytes, in `sentFiles`): answers the ids of both. Absent on a link without the bulk lane.
   */
  sendValues?(
    method: string,
    values: Record<string, unknown>,
    raw: ReadonlyArray<StagedValue>,
    idem: string,
    onProgress?: (sent: number, total: number) => void,
    signal?: AbortSignal,
  ): Promise<{ named: Record<string, string>; raw: string[] }>
  /**
   * Sends raw values (a bot's files) as one send that `open` opens, the bytes on the bulk lane, and answers each one's
   * stage id (`RoutedSession.sendStaged`). Absent on a link without the bulk lane.
   */
  sendStaged?(
    values: ReadonlyArray<StagedValue>,
    open: (items: Array<{ size: number; blob: string }>) => Promise<unknown>,
    one: string,
    onProgress?: (sent: number, total: number) => void,
    signal?: AbortSignal,
  ): Promise<string[]>
  /** The computer's `net.info`, read once for the link (an engine link); absent where each caller reads it. */
  netInfo?(): Promise<Record<string, unknown>>
  /**
   * Closes every thread stream the phone holds on the computer but has not on screen, to make room after a refusal
   * for room (`rate_limited`). Absent, or a no-op, where threads have no private streams.
   */
  releaseHeldThreads?(): Promise<void>
  /**
   * The screen left a thread (its last watcher went). A thread counts as on screen from the start of its open until
   * this is called; subscriptions do not decide it. Absent where threads have no private streams.
   */
  threadLeft?(threadId: string): void
  /**
   * Opens a live view of a thread agent's browser (an engine link: a view stream of its own, `ThreadViewStream`).
   * Absent on a link that has none.
   */
  openThreadView?(threadId: string, watchId: string, handlers: ThreadViewHandlers): ThreadViewStream
  /** Opens a live view of a bot's browser (a `mousse.botview` stream of its own). Absent on a link that has none. */
  openBotView?(botId: string, watchId: string, handlers: ThreadViewHandlers): ThreadViewStream
  /**
   * The version of a routed method the computer offers (its `net.info` `routed`), 0 for none: what keys a call may
   * carry. Absent on a link that is not routed (v1), whose computer's versions the phone cannot read.
   */
  routedVersion?(method: string): Promise<number>
  /**
   * The settled result of an earlier call by its request id (`rpc.result.get`; an engine link's `result.get`), without
   * sending its params again. `method` is the call's. The computer answers `outcome_uncertain` when it can't account
   * for the call (never received, or still running).
   */
  rpcResult?(id: string, method: string): Promise<unknown>
  /**
   * A bot's file read whole in one stream on the bulk lane (`mousse.blob` `botFile`), from a computer whose `net.info`
   * says `botFileBlob`. Refused `rate_limited` while two such reads already run; `too_large` past `maxBytes`.
   */
  readBotFile?(botId: string, path: string, maxBytes: number, options?: BotFileReadOptions): Promise<{ bytes: Uint8Array; mime: string; name: string }>
}
