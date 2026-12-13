/** Caps how many calls run at once across several reads (one computer's bot pages, say). */
export class Gate {
  private running = 0
  private readonly waiting: Array<{ go: () => void; first: boolean }> = []
  constructor(readonly limit: number) {}

  /** `first`: waits ahead of every call queued without it (a picture someone tapped, ahead of thumbnails). */
  async run<T>(work: () => Promise<T>, first = false): Promise<T> {
    if (this.running >= this.limit) {
      await new Promise<void>((go) => {
        const at = first ? this.waiting.findIndex((queued) => !queued.first) : -1
        this.waiting.splice(at === -1 ? this.waiting.length : at, 0, { go, first })
      })
    } else this.running++
    try {
      return await work()
    } finally {
      // The place goes straight to the next waiter, so the count never drops below what runs.
      const next = this.waiting.shift()
      if (next) next.go()
      else this.running--
    }
  }
}
