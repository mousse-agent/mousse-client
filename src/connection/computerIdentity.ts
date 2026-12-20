// This phone's own computer key and id (desktop `docs/plans/computer-ids.md`, "Three things, each with one owner": "A
// phone makes its own computer key in app-private storage and proves it the same way"). An Ed25519 key in secure
// storage, made once; its id `cmp_…` is derived as the desktop derives it (`computerIdOf`) and recorded apart from the
// key, so a key that goes missing is noticed instead of being replaced. An unreadable key delays hello. An absent or
// mismatched key means plain hellos. Computers that proved this phone before refuse them and require pairing again.
import { ed25519 } from '@noble/curves/ed25519.js'
import { b64url, equalBytes, fromB64url } from '../net/bytes'
import { computerIdOf, type ProofSelf } from '../net/computerProof'
import { isComputerId, type ComputerId } from '../net/ref'

const FORMAT_VERSION = 1

export interface ComputerKeyStore {
  readKey(): Promise<string | null>
  writeKey(text: string): Promise<void>
  /** The id recorded when the key was made. */
  readRecord(): Promise<string | null>
  writeRecord(computer: string): Promise<void>
}

export type ComputerIdentityState =
  | { state: 'ready'; computer: ComputerId }
  /**
   * The key can't be used and none was made. `recorded`: the id recorded for it, if any. `absent`: no key while an id
   * is recorded and computers are paired; `unreadable`: a stored key that can't be read; `mismatch`: a valid key whose
   * id is not the recorded one.
   */
  | { state: 'missing'; recorded: string | null; reason: 'absent' | 'unreadable' | 'mismatch' }

interface StoredKey {
  v: typeof FORMAT_VERSION
  /** Raw 32-byte Ed25519 public key, base64url. */
  publicKey: string
  /** The 32-byte Ed25519 seed, base64url. */
  secretKey: string
}

type Loaded = { kind: 'ok'; publicKey: Uint8Array; secretKey: Uint8Array } | { kind: 'absent' } | { kind: 'unreadable' }

export class PhoneComputerIdentity {
  private loading?: Promise<ComputerIdentityState>
  private key?: { computer: ComputerId; publicKey: Uint8Array; secretKey: Uint8Array }

  constructor(
    private readonly store: ComputerKeyStore,
    private readonly options: {
      /**
       * Whether any computer is paired with this phone. A key is made over a recorded id only when none is: then no
       * pairing can hold the old id (a restored backup brings the record back but not the key or the pairings).
       */
      hasPairings(): Promise<boolean>
      /** Told when a key is made, for logs. */
      made?(computer: ComputerId, replaced: string | null): void
    },
  ) {}

  /** Loads the key, or makes one when there is none to keep. Never writes over a key that is there. */
  load(): Promise<ComputerIdentityState> {
    // Only a usable key is kept: a key that couldn't be read is read again next time, as storage may recover. A load
    // never makes a key over one that is there, however often it runs.
    this.loading ??= this.loadOnce()
      .catch((): ComputerIdentityState => ({ state: 'missing', recorded: null, reason: 'unreadable' }))
      .then((state) => {
        if (state.state !== 'ready') this.loading = undefined
        return state
      })
    return this.loading
  }

  /** The id, once loaded and usable. */
  id(): ComputerId | undefined {
    return this.key?.computer
  }

  /** This phone's side of a hello proof, once loaded and usable. */
  self(): ProofSelf | undefined {
    const key = this.key
    if (!key) return undefined
    return {
      computer: key.computer,
      computerKey: key.publicKey.slice(),
      sign: (data) => ed25519.sign(data, key.secretKey),
    }
  }

  private async loadOnce(): Promise<ComputerIdentityState> {
    const recorded = await this.store.readRecord()
    const loaded = await this.read()
    if (loaded.kind === 'unreadable') return { state: 'missing', recorded, reason: 'unreadable' }
    if (loaded.kind === 'absent') {
      if (recorded && (await this.options.hasPairings())) return { state: 'missing', recorded, reason: 'absent' }
      return this.make(recorded)
    }
    const computer = computerIdOf(loaded.publicKey)
    if (recorded && recorded !== computer) return { state: 'missing', recorded, reason: 'mismatch' }
    if (!recorded) await this.store.writeRecord(computer)
    this.key = { computer, publicKey: loaded.publicKey, secretKey: loaded.secretKey }
    return { state: 'ready', computer }
  }

  private async make(replaced: string | null): Promise<ComputerIdentityState> {
    const { secretKey, publicKey } = ed25519.keygen()
    const stored: StoredKey = { v: FORMAT_VERSION, publicKey: b64url(publicKey), secretKey: b64url(secretKey) }
    // The key first: a stop before the record leaves a key the next load records, never a record with no key.
    await this.store.writeKey(JSON.stringify(stored))
    // Read back: a key that can't be read as written is not one to prove with.
    const loaded = await this.read()
    if (loaded.kind !== 'ok' || !equalBytes(loaded.publicKey, publicKey)) return { state: 'missing', recorded: replaced, reason: 'unreadable' }
    const computer = computerIdOf(publicKey)
    await this.store.writeRecord(computer)
    this.key = { computer, publicKey, secretKey }
    this.options.made?.(computer, replaced)
    return { state: 'ready', computer }
  }

  private async read(): Promise<Loaded> {
    let text: string | null
    try {
      text = await this.store.readKey()
    } catch {
      return { kind: 'unreadable' }
    }
    if (text === null) return { kind: 'absent' }
    try {
      const stored = JSON.parse(text) as Partial<StoredKey>
      if (stored.v !== FORMAT_VERSION || typeof stored.publicKey !== 'string' || typeof stored.secretKey !== 'string')
        return { kind: 'unreadable' }
      const publicKey = fromB64url(stored.publicKey, 32)
      const secretKey = fromB64url(stored.secretKey, 32)
      // The stored public key must be the secret key's own, and able to name a computer.
      if (!equalBytes(ed25519.getPublicKey(secretKey), publicKey) || !isComputerId(computerIdOf(publicKey))) return { kind: 'unreadable' }
      return { kind: 'ok', publicKey, secretKey }
    } catch {
      return { kind: 'unreadable' }
    }
  }
}
