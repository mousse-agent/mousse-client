// The computers forgotten on this phone that have not heard so yet. The engine keeps a pairing with each until then, as
// only a paired phone can say anything to a computer; the app shows none of them (`engineConnection.ts`).

export interface UntoldComputersStorage {
  read(): Promise<string | null>
  write(text: string): Promise<void>
}

export class UntoldComputers {
  private identities = new Set<string>()
  private loading?: Promise<void>

  constructor(private readonly storage?: UntoldComputersStorage) {}

  load(): Promise<void> {
    this.loading ??= (async () => {
      try {
        const saved: unknown = JSON.parse((await this.storage?.read()) ?? '[]')
        if (Array.isArray(saved)) for (const identity of saved) if (typeof identity === 'string') this.identities.add(identity)
      } catch {
        /* Nothing readable was saved: those computers show again, and can be forgotten again. */
      }
    })()
    return this.loading
  }

  has(identity: string): boolean {
    return this.identities.has(identity)
  }

  /** False when it can't be saved, and then it is not kept: the computer would show again after a start. */
  async add(identity: string): Promise<boolean> {
    if (!this.storage) return false
    this.identities.add(identity)
    try {
      await this.save()
      return true
    } catch {
      this.identities.delete(identity)
      return false
    }
  }

  /** It heard, or is paired again: false when it was not kept. */
  delete(identity: string): boolean {
    if (!this.identities.delete(identity)) return false
    // Not saved now, it goes with the next change saved.
    void this.save().catch(() => undefined)
    return true
  }

  private async save(): Promise<void> {
    await this.storage?.write(JSON.stringify([...this.identities]))
  }
}
