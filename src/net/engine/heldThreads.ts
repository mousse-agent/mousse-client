// The private thread streams a phone holds on one computer. The computer keeps such a stream, and one of the phone's
// places for threads, until the phone lets go of it (`routed.stream.close`) or ten minutes after it was last read.
// The list outlives a session (`RoutedSessionLink` is made anew on every reconnect), so it belongs to the connection.
import { NetError } from '../errors'

/** Threads left (held, not on screen) kept at once; the one left longest ago is closed first. */
export const HELD_LEFT_MAX = 4
/** Thread streams held at once on a computer, counting opens and closes under way. */
export const HELD_MAX = HELD_LEFT_MAX + 1

/** Lets go of a thread's stream on the computer; throws when the computer did not confirm it. */
export type ThreadCloser = (threadId: string) => Promise<void>

interface Held {
  threadId: string
  /** From the start of an open until the screen says it left (`threadLeft`). */
  onScreen: boolean
  /** Opens started and not settled. */
  opening: number
  /** Whether the computer holds, or may hold, a stream for it. Only a thread never allocated is dropped unclosed. */
  allocated: boolean
  /** When it was left, in this list's own count of events. */
  leftAt: number
  /** The last close was not confirmed: the computer may still hold the stream. */
  closeFailed: boolean
  /** Opens and closes of this thread, one after another. */
  chain: Promise<unknown>
  /** The open under way, shared by repeated opens. */
  inFlight?: Promise<unknown>
  closing?: Promise<void>
  /** Its open waits for a place: it takes none yet. */
  waiting?: boolean
}

const settle = (): undefined => undefined

export class HeldThreads {
  private readonly held = new Map<string, Held>()
  private readonly threadOfStream = new Map<string, string>()
  private closer?: ThreadCloser
  private tick = 0
  /** Wakes opens waiting for a place. */
  private waiters: Array<() => void> = []

  /** The current session's way to close a thread. Failed closes are sent again through it. */
  attach(closer: ThreadCloser): () => void {
    this.closer = closer
    this.sweep()
    this.wake()
    return () => {
      if (this.closer === closer) this.closer = undefined
    }
  }

  /**
   * Runs the open of `threadId` after any open or close of it under way, once a place is free; a repeated open shares
   * the one under way. The thread is on screen from now until `threadLeft`.
   */
  open<T>(threadId: string, run: () => Promise<T>): Promise<T> {
    const entry = this.entry(threadId)
    entry.onScreen = true
    if (entry.inFlight) return entry.inFlight as Promise<T>
    entry.opening++
    const opened = entry.chain.then(async () => {
      // A close whose outcome is unknown must land before the open, or it may end the reopened stream.
      if (entry.closeFailed) await this.closeNow(entry)
      const wasAllocated = entry.allocated
      await this.place(entry)
      try {
        return await run()
      } catch (error) {
        // Refused for room: the computer holds nothing new for it.
        if (error instanceof NetError && error.code === 'rate_limited') entry.allocated = wasAllocated
        throw error
      }
    })
    entry.inFlight = opened
    entry.chain = opened.then(settle, settle)
    const done = () => {
      if (entry.inFlight === opened) entry.inFlight = undefined
      entry.opening--
      this.settled(entry)
    }
    opened.then(done, done)
    this.sweep()
    return opened
  }

  /** The screen left the thread: its stream may be closed. */
  threadLeft(threadId: string): void {
    const entry = this.held.get(threadId)
    if (!entry || !entry.onScreen) return
    entry.onScreen = false
    entry.leftAt = ++this.tick
    this.settled(entry)
  }

  /** Notes which thread a stream belongs to (from its open reply). */
  noteStream(stream: string, threadId: string): void {
    this.threadOfStream.set(stream, threadId)
  }

  threadOf(stream: string): string | undefined {
    return this.threadOfStream.get(stream)
  }

  /** Closes every held thread not on screen. */
  async release(): Promise<void> {
    await Promise.all([...this.held.values()].filter((entry) => !this.busy(entry)).map((entry) => this.close(entry)))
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
    this.wake()
  }

  private entry(threadId: string): Held {
    let entry = this.held.get(threadId)
    if (!entry) {
      entry = { threadId, onScreen: false, opening: 0, allocated: false, leftAt: 0, closeFailed: false, chain: Promise.resolve() }
      this.held.set(threadId, entry)
    }
    return entry
  }

  private busy(entry: Held): boolean {
    return entry.onScreen || entry.opening > 0
  }

  /** Takes a place: an entry may be allocated, opening or closing. */
  private taking(entry: Held): boolean {
    return entry.allocated || (entry.opening > 0 && !entry.waiting) || entry.closing !== undefined
  }

  /** Waits until fewer than `HELD_MAX` other threads take a place, closing the oldest left ones to make room. */
  private async place(entry: Held): Promise<void> {
    entry.waiting = true
    try {
      for (;;) {
        const others = [...this.held.values()].filter((other) => other !== entry && this.taking(other))
        // Holding a place already, or room for one more: taken at once, before another waiting open looks.
        if (entry.allocated || others.length < HELD_MAX || this.held.get(entry.threadId) !== entry) break
        const left = others.filter((other) => !this.busy(other) && !other.closing && !other.closeFailed).sort((a, b) => a.leftAt - b.leftAt)
        if (left[0]) void this.close(left[0])
        // Nothing to wait for (all on screen, or closes failing): go on rather than wait forever.
        if (!others.some((other) => other.closing)) break
        await new Promise<void>((resolve) => this.waiters.push(resolve))
      }
    } finally {
      entry.waiting = false
    }
    entry.allocated = true
  }

  private wake(): void {
    const waiters = this.waiters
    this.waiters = []
    for (const resolve of waiters) resolve()
  }

  private settled(entry: Held): void {
    if (!this.busy(entry) && !entry.allocated && !entry.closing && !entry.closeFailed && this.held.get(entry.threadId) === entry) {
      this.held.delete(entry.threadId)
      this.wake()
    }
    this.sweep()
    this.wake()
  }

  /** Sends failed closes again, and closes the oldest left threads beyond `HELD_LEFT_MAX`. */
  private sweep(): void {
    const left = [...this.held.values()].filter((entry) => !this.busy(entry) && !entry.closing)
    left.sort((a, b) => a.leftAt - b.leftAt)
    const over = left.length - HELD_LEFT_MAX
    left.forEach((entry, index) => {
      if (entry.closeFailed || index < over) void this.close(entry)
    })
  }

  /** Sends the close now, inside an open of the same thread; throws while it is not confirmed. */
  private async closeNow(entry: Held): Promise<void> {
    const closer = this.closer
    if (!closer) throw new NetError('peer_offline')
    await closer(entry.threadId)
    entry.closeFailed = false
    entry.allocated = false
  }

  private close(entry: Held): Promise<void> {
    if (entry.closing) return entry.closing
    const closing = entry.chain.then(async () => {
      // Opened again meanwhile: its stream is read once more.
      if (this.busy(entry) || this.held.get(entry.threadId) !== entry) return
      const closer = this.closer
      if (!closer) {
        entry.closeFailed = true
        return
      }
      try {
        await closer(entry.threadId)
        entry.closeFailed = false
        entry.allocated = false
      } catch {
        entry.closeFailed = true
      }
    })
    entry.closing = closing
    entry.chain = closing
    void closing.finally(() => {
      if (entry.closing === closing) entry.closing = undefined
      if (!entry.allocated && !this.busy(entry) && this.held.get(entry.threadId) === entry) {
        this.held.delete(entry.threadId)
        for (const [stream, threadId] of this.threadOfStream) if (threadId === entry.threadId) this.threadOfStream.delete(stream)
      }
      this.wake()
    })
    return closing
  }
}
