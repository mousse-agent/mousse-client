/** Caps how many calls run at once across several reads (one computer's bot pages, say). */
export class Gate {
  /** Calls marked first that take a freed place in a row while others wait: then the oldest other goes, so none starves. */
  static readonly FIRST_IN_A_ROW = 4
  private running = 0
  private readonly firsts: Array<() => void> = []
  private readonly others: Array<() => void> = []
  private inARow = 0
  constructor(readonly limit: number) {}

  /** `work` now if a place is free, else undefined: nothing waits. */
  tryRun<T>(work: () => Promise<T>): Promise<T> | undefined {
    if (this.running >= this.limit) return undefined
    this.running++
    return this.release(work)
  }

  /** `first`: waits ahead of calls queued without it (a picture someone tapped, ahead of thumbnails), within `FIRST_IN_A_ROW`. */
  async run<T>(work: () => Promise<T>, first = false): Promise<T> {
    if (this.running >= this.limit) await new Promise<void>((go) => (first ? this.firsts : this.others).push(go))
    else this.running++
    return this.release(work)
  }

  /** Runs `work` in a place already taken, then passes the place on. */
  private async release<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work()
    } finally {
      // The place goes straight to the next waiter, so the count never drops below what runs.
      const next = this.next()
      if (next) next()
      else this.running--
    }
  }

  private next(): (() => void) | undefined {
    if (this.firsts.length && (!this.others.length || this.inARow < Gate.FIRST_IN_A_ROW)) {
      if (this.others.length) this.inARow++
      return this.firsts.shift()
    }
    this.inARow = 0
    return this.others.shift()
  }
}
