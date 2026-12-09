// One live view of a thread agent's browser on an engine pairing, as desktop's own viewer of another computer's thread
// browser speaks it (`src/mms/bridge/routed/remoteViews.ts`, served by `src/mms/bridge/remote/RemoteThreadBrowsers.ts`).
//
// - The view is a `mousse.rpc` stream on the bulk lane whose first message is a watch (`browser.watch`); the same watch
//   sent again renews it (or changes its size). Each watch is answered in order: `view` with the browser's state, or
//   `error` with why it was refused (the stream then ends).
// - Pictures come as updates: a head (`update` with the picture's metadata, `pieces` and its number `n`) that carries
//   the first part, then one `part` message for each further part, back to back. Any other message means the picture in
//   progress is not whole, and it is dropped. Each whole picture is acked (`{ t: 'ack', n }`): the computer keeps a few
//   on their way on a fast link and one on a slow one.
// - Only view: nothing here takes the browser over or sends it input.
import { NetError } from '../errors'
import { fromEngineError, type Channel, type EngineClient } from './client'
import { PIPE_PRIORITY } from './contract'
import type { EngineMessage } from './frame'

/** How often a view renews its watch; the computer drops one not renewed for three times this. */
export const THREAD_VIEW_RENEW_MS = 5_000
/** How long a watch waits for the computer's answer before the stream is given up. */
export const THREAD_VIEW_ANSWER_MS = 10_000
/** How long a closed view waits for the computer to end its half before the stream is reset. */
export const THREAD_VIEW_LINGER_MS = 5_000
/** One part of a picture on the stream, as the computer cuts them. */
export const THREAD_VIEW_PART_BYTES = 48 * 1024
/** The largest picture taken in (the desktop viewer's own cap), and so the most parts a head may say. */
export const THREAD_VIEW_MAX_PICTURE_BYTES = Math.floor(((1024 * 1024 - 64 * 1024) * 3) / 4)
const MAX_PARTS = Math.ceil(THREAD_VIEW_MAX_PICTURE_BYTES / THREAD_VIEW_PART_BYTES)

/** Ends that are the computer's refusal: the view is not opened again. */
export const THREAD_VIEW_REFUSALS: ReadonlySet<string> = new Set(['forbidden', 'stream_unknown', 'not_supported', 'bad_request', 'incompatible_peer'])

/** What a watch asks: the picture's width in pixels and pictures a second. */
export interface ThreadViewNeed {
  width: number
  fps: number
}

/** A whole picture of the followed tab: a JPEG, its size in pixels, and what its head said of it. */
export interface ThreadViewPicture {
  bytes: Uint8Array
  /** Its media type: a JPEG. */
  type: string
  width: number
  height: number
  /** When it was taken (ms since the epoch). */
  at: number
  pageKey?: string
}

export interface ThreadViewHandlers {
  /**
   * A watch's answer (the browser's state), heard in the stream's order with the updates around it. The promise `watch`
   * returns settles after: an update read just after the answer is heard after it here, never before.
   */
  answer(browser: Record<string, unknown>): void
  /** An update of the browser (`WatchedBrowserUpdate` without its picture), and its picture when it has one. */
  update(event: Record<string, unknown>, picture?: ThreadViewPicture): void
  /** The stream ended without `close`: the computer refused it (`THREAD_VIEW_REFUSALS`) or it was lost. */
  ended(error: NetError): void
}

export interface ThreadViewOptions {
  answerMs?: number
  lingerMs?: number
}

interface Answer {
  resolve(browser: Record<string, unknown>): void
  reject(error: unknown): void
  timer: ReturnType<typeof setTimeout>
}

interface Assembling {
  event: Record<string, unknown>
  n?: number
  left: number
  bytes: number
  parts: Uint8Array[]
}

const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
const finite = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

export class ThreadViewStream {
  private readonly channel: Channel
  private readonly answers: Answer[] = []
  private assembling?: Assembling
  private ended = false
  private closing = false
  /** Why the computer ended the view, when it said (`error`, `end`). */
  private endReason?: string
  /** The computer's refusal of a watch, as it worded it. */
  private refusal?: NetError
  private readonly offClosed: () => void

  constructor(
    client: EngineClient,
    readonly threadId: string,
    readonly watchId: string,
    private readonly handlers: ThreadViewHandlers,
    private readonly options: ThreadViewOptions = {},
  ) {
    if (client.state() !== 'open') throw client.closeReason ?? new NetError('peer_offline')
    this.channel = client.open('mousse.rpc', PIPE_PRIORITY.BULK)
    this.channel.onMessage((message) => this.heard(message))
    this.channel.onEnd((reason) => this.end(this.endReason ?? reason))
    this.offClosed = client.onClosed(() => this.end('peer_offline'))
  }

  get open(): boolean {
    return !this.ended
  }

  /** Sends the watch, first or renewed: answers the browser's state as the computer says it. */
  watch(need: ThreadViewNeed): Promise<Record<string, unknown>> {
    if (this.ended) return Promise.reject(this.errorOf(this.endReason))
    return new Promise((resolve, reject) => {
      // No answer in time: the stream is given up. Answers come in order, so a late one would answer the next watch.
      const timer = setTimeout(() => {
        this.endReason ??= 'deadline_exceeded'
        this.channel.reset('cancelled')
        this.end('deadline_exceeded')
      }, this.options.answerMs ?? THREAD_VIEW_ANSWER_MS)
      this.answers.push({ resolve, reject, timer })
      try {
        this.channel.send({
          t: 'browser.watch',
          threadId: this.threadId,
          watchId: this.watchId,
          width: Math.max(1, Math.round(need.width)),
          fps: Math.max(1, Math.round(need.fps)),
          acks: 1,
        })
      } catch {
        this.end('peer_offline')
      }
    })
  }

  /** Stops watching: this side ends its half, and resets the stream if the computer never ends its own. */
  close(): void {
    if (this.ended) return
    this.closing = true
    const channel = this.channel
    let peerEnded = false
    const timer = setTimeout(() => {
      if (!peerEnded) channel.reset('cancelled')
    }, this.options.lingerMs ?? THREAD_VIEW_LINGER_MS)
    channel.onEnd(() => {
      peerEnded = true
      clearTimeout(timer)
    })
    try {
      channel.end()
    } catch {
      clearTimeout(timer)
      channel.reset('cancelled')
    }
    this.end('cancelled')
  }

  private heard(message: EngineMessage): void {
    if (this.ended) return
    const header = message.header
    // A picture's parts come right after its head: any other message means the one in progress is not whole.
    if (header.t !== 'part') this.assembling = undefined
    switch (header.t) {
      case 'view': {
        const answer = this.answers.shift()
        if (answer) {
          clearTimeout(answer.timer)
          const browser = obj(header.browser)
          try {
            this.handlers.answer(browser)
          } catch {
            // A listener's failure does not end the view.
          }
          answer.resolve(browser)
        }
        return
      }
      case 'error': {
        const error = fromEngineError(header.error)
        this.endReason ??= error.code
        this.refusal ??= error
        const answer = this.answers.shift()
        if (answer) {
          clearTimeout(answer.timer)
          answer.reject(error)
        }
        return
      }
      case 'update': {
        const event = obj(header.event)
        const pieces = header.pieces
        if (typeof pieces !== 'number' || pieces < 1 || !header.event || !event.frame) {
          const { frame: _frame, ...rest } = event
          this.deliver(rest)
          return
        }
        if (!Number.isInteger(pieces) || pieces > MAX_PARTS || !message.parts[0]) return
        this.assembling = { event, ...(typeof header.n === 'number' ? { n: header.n } : {}), left: pieces, bytes: 0, parts: [] }
        this.add(message.parts[0])
        return
      }
      case 'part':
        if (!this.assembling) return
        if (!message.parts[0]) {
          this.assembling = undefined
          return
        }
        this.add(message.parts[0])
        return
      case 'end':
        this.endReason = typeof header.reason === 'string' ? header.reason : this.endReason
        return
      default:
        return
    }
  }

  private add(part: Uint8Array): void {
    const current = this.assembling!
    current.bytes += part.byteLength
    if (current.bytes > THREAD_VIEW_MAX_PICTURE_BYTES) {
      this.assembling = undefined
      return
    }
    current.parts.push(part)
    current.left -= 1
    if (current.left > 0) return
    this.assembling = undefined
    // Received whole: the computer may send the next.
    if (current.n !== undefined) {
      try {
        this.channel.send({ t: 'ack', n: current.n })
      } catch {
        // The stream ended: its end says so.
      }
    }
    const bytes = new Uint8Array(current.bytes)
    let at = 0
    for (const each of current.parts) {
      bytes.set(each, at)
      at += each.byteLength
    }
    const { frame, ...event } = current.event
    const meta = obj(frame)
    this.deliver(event, {
      bytes,
      // The computer's pictures are JPEGs (`WatchedBrowserFrame.mimeType`).
      type: 'image/jpeg',
      width: finite(meta.width),
      height: finite(meta.height),
      at: finite(meta.at),
      ...(typeof meta.pageKey === 'string' ? { pageKey: meta.pageKey } : {}),
    })
  }

  private deliver(event: Record<string, unknown>, picture?: ThreadViewPicture): void {
    try {
      this.handlers.update(event, picture)
    } catch {
      // A listener's failure does not end the view.
    }
  }

  private end(reason?: string): void {
    if (this.ended) return
    this.ended = true
    this.assembling = undefined
    this.offClosed()
    const error = this.errorOf(reason)
    for (const answer of this.answers.splice(0)) {
      clearTimeout(answer.timer)
      answer.reject(error)
    }
    if (this.closing) return
    // The computer ended the view: this side's half ends too, so neither side keeps the stream's place.
    try {
      this.channel.end()
    } catch {
      this.channel.reset('cancelled')
    }
    this.handlers.ended(error)
  }

  private errorOf(reason: string | undefined): NetError {
    if (this.closing) return new NetError('cancelled')
    if (this.refusal) return this.refusal
    if (reason === 'deadline_exceeded') return new NetError('deadline_exceeded', 'The computer didn’t answer.')
    if (reason && /^[a-z_]{1,64}$/.test(reason) && reason !== 'peer_offline') return new NetError(reason, reason, { reason })
    return new NetError('peer_offline')
  }
}
