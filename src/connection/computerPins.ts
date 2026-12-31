// The computer id each pairing proved (desktop `docs/plans/computer-ids.md`, "Proving an id: the hello", and its
// `netEngine/computers.ts`). The phone's two key spaces meet here and nowhere else: a pairing is the computer's endpoint
// (`identity`, private to this phone's pin store), a computer id is public and the same on every device.
//
// A pin is taken at a pairing's first proven hello and holds for the enrollment it was proven under: after that, a
// plain answer from that computer is refused (never downgraded), and a proof of another id is refused. A new pairing
// ceremony gives the pairing a new enrollment (native `enrollments.rs`), which starts it unpinned.
//
// A computer reached through the account proves nothing: its hello is plain and only says its id. That id is kept apart
// from the pins (`said`), names the computer in references alone, and gives way to any proof.
import { isComputerId, type ComputerId } from '../net/ref'

const VERSION = 1

export interface ComputerPinStore {
  read(): Promise<string | null>
  write(text: string): Promise<void>
}

interface Pin {
  computer: ComputerId
  /** This phone's enrollment with the pairing when it was proven. */
  enrollment: string
}

export class ComputerPins {
  private pins = new Map<string, Pin>()
  /** The id each computer that proved none said it has, by its identity. */
  private readonly said = new Map<string, ComputerId>()
  private loading?: Promise<void>
  /** The saved pins were read (or there were none). Until then nothing is written: a write would drop them. */
  private loaded = false
  /** A change not saved yet (a write failed, or came before the saved pins were read). */
  private dirty = false
  private writing: Promise<void> = Promise.resolve()
  private readonly listeners = new Set<() => void>()
  private version = 0

  constructor(private readonly store: ComputerPinStore) {}

  /**
   * Reads the saved pins. A read that fails is tried again on the next call, and until one succeeds nothing is saved
   * over them: pins taken meanwhile live in memory and are saved, merged with the saved ones, once the read works.
   */
  load(): Promise<void> {
    if (this.loaded) return Promise.resolve()
    this.loading ??= (async () => {
      try {
        const text = await this.store.read()
        if (text !== null) {
          const saved = JSON.parse(text) as { v?: unknown; pins?: Record<string, Pin>; said?: Record<string, unknown> }
          if (saved?.v !== VERSION || typeof saved.pins !== 'object' || !saved.pins) throw new Error('unreadable pins')
          for (const [identity, pin] of Object.entries(saved.pins))
            // A pin taken in memory while the read was pending is newer than the saved one.
            if (!this.pins.has(identity) && isComputerId(pin?.computer) && typeof pin.enrollment === 'string')
              this.pins.set(identity, { computer: pin.computer, enrollment: pin.enrollment })
          for (const [identity, computer] of Object.entries(saved.said ?? {}))
            if (!this.said.has(identity) && isComputerId(computer)) this.said.set(identity, computer)
        }
        this.loaded = true
        this.changed()
        if (this.dirty) await this.save()
      } catch {
        /* Not readable now: tried again on the next load. */
      } finally {
        this.loading = undefined
      }
    })()
    return this.loading
  }

  /** Whether the saved pins have been read. */
  get ready(): boolean {
    return this.loaded
  }

  /** Called when pins are read or change; returns its remover. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** A number that changes with every change of the pins (for React's `useSyncExternalStore`). */
  snapshot(): number {
    return this.version
  }

  /** The computer that proved `identity` under `enrollment`, if any: a hello with it must be proven by that computer. */
  pinned(identity: string, enrollment: string): ComputerId | undefined {
    const pin = this.pins.get(identity)
    return pin && pin.enrollment === enrollment ? pin.computer : undefined
  }

  /** Whether `identity` was ever proven, under any enrollment. */
  wasProven(identity: string): boolean {
    return this.pins.has(identity)
  }

  /** Pins `computer` for `identity` under `enrollment`, and saves it (again, when an earlier save failed). */
  async pin(identity: string, enrollment: string, computer: ComputerId): Promise<void> {
    await this.load()
    const pin = this.pins.get(identity)
    if (pin?.computer === computer && pin.enrollment === enrollment && !this.dirty) return
    this.pins.set(identity, { computer, enrollment })
    this.changed()
    await this.save()
  }

  /** Keeps the id a computer said in a plain hello. */
  async say(identity: string, computer: ComputerId): Promise<void> {
    await this.load()
    if (this.said.get(identity) === computer && !this.dirty) return
    this.said.set(identity, computer)
    this.changed()
    await this.save()
  }

  /** Drops the pin of a pairing that is gone, and what it said. */
  async forget(identity: string): Promise<void> {
    await this.load()
    const pinned = this.pins.delete(identity)
    if (!this.said.delete(identity) && !pinned) return
    this.changed()
    await this.save()
  }

  /** The computer id a pairing proved. */
  computerOf(identity: string): ComputerId | undefined {
    return this.pins.get(identity)?.computer
  }

  /**
   * The id a reference names the computer by: the one it proved, else the one it said, unless another computer proved
   * that one. Never a reason to trust it with more.
   */
  knownAs(identity: string): ComputerId | undefined {
    const proven = this.computerOf(identity)
    if (proven) return proven
    const said = this.said.get(identity)
    return said && ![...this.pins.values()].some((pin) => pin.computer === said) ? said : undefined
  }

  /** The pairing that proved `computer`, when exactly one did. */
  pairingOf(computer: string): string | undefined {
    let found: string | undefined
    for (const [identity, pin] of this.pins) {
      if (pin.computer !== computer) continue
      if (found) return undefined
      found = identity
    }
    return found
  }

  private changed(): void {
    this.version++
    for (const listener of [...this.listeners]) listener()
  }

  /**
   * Saves every pin, once the saved ones were read. A failed write leaves the pins marked unsaved, so the next change
   * or proof writes them again; the pin itself holds in memory meanwhile.
   */
  private save(): Promise<void> {
    this.dirty = true
    if (!this.loaded) return this.writing
    this.writing = this.writing.then(async () => {
      if (!this.dirty) return
      this.dirty = false
      try {
        await this.store.write(JSON.stringify({ v: VERSION, pins: Object.fromEntries(this.pins), said: Object.fromEntries(this.said) }))
      } catch {
        this.dirty = true
      }
    })
    return this.writing
  }
}
