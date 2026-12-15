// The computer id each pairing proved (desktop `docs/plans/computer-ids.md`, "Proving an id: the hello", and its
// `netEngine/computers.ts`). The phone's two key spaces meet here and nowhere else: a pairing is the computer's endpoint
// (`identity`, private to this phone's pin store), a computer id is public and the same on every device.
//
// A pin is taken at a pairing's first proven hello and holds for the enrollment it was proven under: after that, a
// plain answer from that computer is refused (never downgraded), and a proof of another id is refused. A new pairing
// ceremony gives the pairing a new enrollment (native `enrollments.rs`), which starts it unpinned.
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
  private loading?: Promise<void>
  private writing: Promise<void> = Promise.resolve()

  constructor(private readonly store: ComputerPinStore) {}

  /** Reads the saved pins once. A store that can't be read leaves none: hellos still prove, and pin again. */
  load(): Promise<void> {
    this.loading ??= (async () => {
      try {
        const text = await this.store.read()
        const saved = text ? (JSON.parse(text) as { v?: unknown; pins?: Record<string, Pin> }) : undefined
        if (saved?.v !== VERSION || typeof saved.pins !== 'object' || !saved.pins) return
        for (const [identity, pin] of Object.entries(saved.pins))
          if (isComputerId(pin?.computer) && typeof pin.enrollment === 'string') this.pins.set(identity, { computer: pin.computer, enrollment: pin.enrollment })
      } catch {
        /* Unreadable: no pins. */
      }
    })()
    return this.loading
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

  /** Pins `computer` for `identity` under `enrollment`, and saves it. */
  async pin(identity: string, enrollment: string, computer: ComputerId): Promise<void> {
    const pin = this.pins.get(identity)
    if (pin?.computer === computer && pin.enrollment === enrollment) return
    this.pins.set(identity, { computer, enrollment })
    await this.save()
  }

  /** Drops the pin of a pairing that is gone. */
  async forget(identity: string): Promise<void> {
    if (!this.pins.delete(identity)) return
    await this.save()
  }

  /** The computer id a pairing proved. */
  computerOf(identity: string): ComputerId | undefined {
    return this.pins.get(identity)?.computer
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

  private save(): Promise<void> {
    const text = JSON.stringify({ v: VERSION, pins: Object.fromEntries(this.pins) })
    this.writing = this.writing.then(() => this.store.write(text)).catch(() => undefined)
    return this.writing
  }
}
