// The private thread streams a phone holds on one computer. The computer keeps such a stream, and one of the phone's
// places for threads, until the phone lets go of it (`routed.stream.close`) or ten minutes after it was last read.
// The list outlives a session (`RoutedSessionLink` is made anew on every reconnect), so it belongs to the connection.
import { NetError } from '../errors'

/** Threads left (held, nobody on screen) kept at once; the one left longest ago is closed first. */
export const HELD_LEFT_MAX = 4

/** Lets go of a thread's stream on the computer; throws when the computer did not take it. */
export type ThreadCloser = (threadId: string) => Promise<void>

interface Held {
  threadId: string
  /** Opens started and not settled: the thread counts as on screen meanwhile. */
  opening: number
  /** Live subscriptions to its stream: on screen. */
  subscribers: number
  /** When it was left, in this list's own count of events. */
  leftAt: number
  /** The last close did not reach the computer: it is sent again on the next open, reconnect or release. */
  closeFailed: boolean
  /** Opens and closes of this thread, one after another. */
  chain: Promise<unknown>
  /** The open under way, shared by repeated opens. */
  inFlight?: Promise<unknown>
  closing?: Promise<void>
}

const settle = (): undefined => undefined

export class HeldThreads {
  private readonly held = new Map<string, Held>()
  private readonly threadOfStream = new Map<string, string>()
  private closer?: ThreadCloser
  private tick = 0

  /** The current session's way to close a thread. Failed closes are sent again through it. */
  attach(closer: ThreadCloser): () => void {
    this.closer = closer
    this.sweep()
    return () => {
      if (this.closer === closer) this.closer = undefined
    }
  }

  /** Runs the open of `threadId` after any open or close of it under way; a repeated open shares the one under way. */
  open<T>(threadId: string, run: () => Promise<T>): Promise<T> {
    const entry = this.entry(threadId)
    if (entry.inFlight) return entry.inFlight as Promise<T>
    entry.opening++
    const opened = entry.chain.then(run)
    entry.inFlight = opened
    entry.chain = opened.then(settle, settle)
    opened.then(
      () => this.opened(entry, opened, false),
      (error: unknown) => this.opened(entry, opened, error instanceof NetError && error.code === 'rate_limited'),
    )
    this.sweep()
    return opened
  }

  /** Notes which thread a stream belongs to (from its open reply). */
  noteStream(stream: string, threadId: string): void {
    this.threadOfStream.set(stream, threadId)
  }

  threadOf(stream: string): string | undefined {
    return this.threadOfStream.get(stream)
  }

  /** A subscription to the thread's stream started: it is on screen until the answer is called. */
  subscribed(threadId: string): () => void {
    const entry = this.entry(threadId)
    entry.subscribers++
    let done = false
    return () => {
      if (done) return
      done = true
      entry.subscribers--
      this.left(entry)
    }
  }

  /** Closes every held thread not on screen. */
  async release(): Promise<void> {
    await Promise.all([...this.held.values()].filter((entry) => !this.onScreen(entry)).map((entry) => this.close(entry)))
  }

  /** Threads held now (tests and diagnostics). */
  heldThreads(): string[] {
    return [...this.held.keys()]
  }

  /** Forgets every thread: the computer is gone. */
  clear(): void {
    this.held.clear()
    this.threadOfStream.clear()
    this.closer = undefined
  }

  private entry(threadId: string): Held {
    let entry = this.held.get(threadId)
    if (!entry) {
      entry = { threadId, opening: 0, subscribers: 0, leftAt: 0, closeFailed: false, chain: Promise.resolve() }
      this.held.set(threadId, entry)
    }
    return entry
  }

  private onScreen(entry: Held): boolean {
    return entry.opening > 0 || entry.subscribers > 0
  }

  private opened(entry: Held, opened: Promise<unknown>, refused: boolean): void {
    if (entry.inFlight === opened) entry.inFlight = undefined
    entry.opening--
    // Refused for room: the computer holds nothing for it.
    if (refused && !this.onScreen(entry) && !entry.closing && this.held.get(entry.threadId) === entry) {
      this.held.delete(entry.threadId)
      return
    }
    this.left(entry)
  }

  private left(entry: Held): void {
    if (this.onScreen(entry)) return
    entry.leftAt = ++this.tick
    this.sweep()
  }

  /** Closes failed closes again, and the oldest left threads beyond `HELD_LEFT_MAX`. */
  private sweep(): void {
    const left = [...this.held.values()].filter((entry) => !this.onScreen(entry) && !entry.closing)
    left.sort((a, b) => a.leftAt - b.leftAt)
    // Those closing already are on their way out.
    const over = left.length - HELD_LEFT_MAX
    left.forEach((entry, index) => {
      if (entry.closeFailed || index < over) void this.close(entry)
    })
  }

  private close(entry: Held): Promise<void> {
    if (entry.closing) return entry.closing
    const closing = entry.chain.then(async () => {
      // Opened again meanwhile: its stream is read once more.
      if (this.onScreen(entry) || this.held.get(entry.threadId) !== entry) return
      const closer = this.closer
      if (!closer) {
        entry.closeFailed = true
        return
      }
      try {
        await closer(entry.threadId)
        entry.closeFailed = false
        if (!this.onScreen(entry) && this.held.get(entry.threadId) === entry) {
          this.held.delete(entry.threadId)
          for (const [stream, threadId] of this.threadOfStream) if (threadId === entry.threadId) this.threadOfStream.delete(stream)
        }
      } catch {
        entry.closeFailed = true
      }
    })
    entry.closing = closing
    entry.chain = closing
    void closing.finally(() => {
      if (entry.closing === closing) entry.closing = undefined
    })
    return closing
  }
}
