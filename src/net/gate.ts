/** Caps how many calls run at once across several reads (one computer's bot pages, say). */
export class Gate {
  private running = 0
  private readonly waiting: Array<() => void> = []
  constructor(readonly limit: number) {}

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= this.limit) await new Promise<void>((resolve) => this.waiting.push(resolve))
    else this.running++
    try {
      return await work()
    } finally {
      // The place goes straight to the next waiter, so the count never drops below what runs.
      const next = this.waiting.shift()
      if (next) next()
      else this.running--
    }
  }
}
