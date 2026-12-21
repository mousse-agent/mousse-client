/**
 * Candidate connections the app proved with its authenticated hello, kept by generation. When native commits the
 * switch, the session on that generation takes the proved client instead of saying hello a second time.
 */
export class ProvedCandidates<Client extends { close(): void }, Hello> {
  private readonly proved = new Map<string, { client: Client; hello: Hello }>()

  keep(generation: string, client: Client, hello: Hello): void {
    this.proved.get(generation)?.client.close()
    this.proved.set(generation, { client, hello })
  }

  /** The proved client of `generation`, once: the caller owns it from here. */
  take(generation: string): { client: Client; hello: Hello } | undefined {
    const entry = this.proved.get(generation)
    this.proved.delete(generation)
    return entry
  }

  /** Close and forget every proved client whose generation is not in `live` (a candidate native dropped). */
  retain(live: ReadonlySet<string>): void {
    for (const [generation, entry] of this.proved) {
      if (live.has(generation)) continue
      entry.client.close()
      this.proved.delete(generation)
    }
  }
}
