import type { BotFileReadOptions, LiveViewHandlers } from './engine/client'
import type { ThreadViewHandlers, ThreadViewStream } from './engine/threadView'
import type { Access } from './accessByPerson'
import type { LiveSubject } from './live'
import type { LiveOpened } from './liveReader'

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
  /** Follows a live view of the computer on this link (`LiveReader`); throws while the link is not open. */
  view(subject: LiveSubject, handlers: LiveViewHandlers): LiveOpened
  close(error?: Error): void
  /** What the computer's owner gave whoever holds this phone; undefined when the computer does not say. */
  readonly access?: Access
  /** Told of it soon after the link opened, and each time it changes. */
  onAccessChange?(listener: (access: Access | undefined) => void): () => void
  /** Tells the computer that this phone forgot it (an engine link), and whether it heard. Never throws. */
  sayForgotten?(): Promise<boolean>
  /**
   * Sends a call's large values ahead of it (an engine link: `routed.send.open`, then the bytes on the bulk lane) and
   * answers the ids the call names them by (`stagedValues`). Absent on a link that stages images with `attachments.stage`.
   */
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
   * for the call (never received, or still running there; an engine link waits up to `deadlineMs` for one that runs).
   */
  rpcResult?(id: string, method: string, deadlineMs?: number): Promise<unknown>
  /**
   * A bot's file read whole in one stream on the bulk lane (`mousse.blob` `botFile`), from a computer whose `net.info`
   * says `botFileBlob`. Refused `rate_limited` while two such reads already run; `too_large` past `maxBytes`.
   */
  readBotFile?(botId: string, path: string, maxBytes: number, options?: BotFileReadOptions): Promise<{ bytes: Uint8Array; mime: string; name: string }>
}
