// Computer ids and the computer proof of `mousse.hello` (desktop `docs/plans/computer-ids.md`, "Proving an id: the
// hello"), built byte for byte as the desktop builds them (`src/mms/identity/computer.ts`,
// `src/mms/netEngine/computerProof.ts`; shared vectors in `test-vectors/computer-id.json` and
// `test-vectors/computer-proof.json`). Each side signs the transcript T with its computer key; T binds both endpoints,
// both computer ids, two fresh challenges and both enrollments, so a proof is good for one connection between these two
// endpoints only. The endpoints come from the authenticated connection, never from the message.
import { ed25519 } from '@noble/curves/ed25519.js'
import { b64url, fromB64url, utf8 } from './bytes'
import { sha256 } from './crypto'
import { ID_ALPHABET, isComputerId, type ComputerId } from './ref'

export const PROOF_LABEL = 'mousse-computer-proof/1'
/** Challenge bytes, fresh per hello. */
export const CHALLENGE_BYTES = 32
/** `own_enrollment` bytes, random per pairing. */
export const ENROLLMENT_BYTES = 32

/**
 * The encodings of the eight Ed25519 points of small order (libsodium's `has_small_order` blocklist), compared with
 * the sign bit masked. A key or a signature's R among them is refused: anyone could sign for it.
 */
const SMALL_ORDER = [
  '0000000000000000000000000000000000000000000000000000000000000000',
  '0100000000000000000000000000000000000000000000000000000000000000',
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
].map(hexBytes)

function hexBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2)
  for (let index = 0; index < out.length; index++) out[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  return out
}

/** Whether a 32-byte point encoding is one of the small-order points, in any of their encodings. */
export function hasSmallOrder(encoded: Uint8Array): boolean {
  if (encoded.byteLength !== 32) return true
  return SMALL_ORDER.some((point) => {
    for (let index = 0; index < 31; index++) if (encoded[index] !== point[index]) return false
    return (encoded[31]! & 0x7f) === point[31]
  })
}

/** The low 130 bits of `value` as 26 `ID_ALPHABET` characters, most significant first (desktop `idBody`). */
function idBody(value: bigint): string {
  let body = ''
  for (let index = 0; index < 26; index++) {
    body = ID_ALPHABET[Number(value & 31n)] + body
    value >>= 5n
  }
  return body
}

/** `cmp_` + the first 130 bits of SHA-256 of the raw 32-byte public key. A small-order key gets no id. */
export function computerIdOf(publicKey: Uint8Array): ComputerId {
  if (publicKey.length !== 32) throw new Error('An Ed25519 public key has 32 bytes.')
  if (hasSmallOrder(publicKey)) throw new Error('A small-order Ed25519 key cannot name a computer.')
  const digest = sha256(publicKey)
  // 17 bytes hold 136 bits; dropping the last 6 leaves the first 130.
  let value = 0n
  for (const byte of digest.subarray(0, 17)) value = (value << 8n) | BigInt(byte)
  return `cmp_${idBody(value >> 6n)}` as ComputerId
}

export type ProofRole = 'initiator' | 'responder'

/** What T is made of. Enrollments and challenges are their raw bytes; `yours` is empty when null. */
export interface ProofTranscript {
  initiatorEndpoint: string
  responderEndpoint: string
  initiatorComputer: ComputerId
  responderComputer: ComputerId
  initiatorChallenge: Uint8Array
  responderChallenge: Uint8Array
  initiatorEnrollment: Uint8Array
  responderEnrollment: Uint8Array
  /** The enrollment the initiator says the responder has (its pin), or null. */
  initiatorYours: Uint8Array | null
  /** The enrollment the responder says the initiator has, or null. */
  responderYours: Uint8Array | null
}

/** T for `role`: the label, each field in order, then the role; each framed by its byte length (4 bytes, big-endian). */
export function proofTranscript(fields: ProofTranscript, role: ProofRole): Uint8Array {
  const items: Uint8Array[] = [
    utf8(PROOF_LABEL),
    utf8(fields.initiatorEndpoint.toLowerCase()),
    utf8(fields.responderEndpoint.toLowerCase()),
    utf8(fields.initiatorComputer),
    utf8(fields.responderComputer),
    fields.initiatorChallenge,
    fields.responderChallenge,
    fields.initiatorEnrollment,
    fields.responderEnrollment,
    fields.initiatorYours ?? new Uint8Array(),
    fields.responderYours ?? new Uint8Array(),
    utf8(role),
  ]
  const out = new Uint8Array(items.reduce((total, item) => total + 4 + item.byteLength, 0))
  const view = new DataView(out.buffer)
  let offset = 0
  for (const item of items) {
    view.setUint32(offset, item.byteLength)
    out.set(item, offset + 4)
    offset += 4 + item.byteLength
  }
  return out
}

export function newChallenge(): Uint8Array {
  const bytes = new Uint8Array(CHALLENGE_BYTES)
  globalThis.crypto.getRandomValues(bytes)
  return bytes
}

/** The bytes of a base64url field of exactly `length` bytes, or undefined when it is anything else. */
export function fixedBytes(value: unknown, length: number): Uint8Array | undefined {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]*$/.test(value)) return undefined
  try {
    const bytes = fromB64url(value)
    return bytes.byteLength === length && b64url(bytes) === value ? bytes : undefined
  } catch {
    return undefined
  }
}

/** Why a peer's proof was refused (the desktop's `ProofRefusal`, the ones a phone can meet). */
export type ProofRefusal =
  /** The key the peer sent does not hash to the id it claims. */
  | 'key_mismatch'
  /** The key is a small-order point, which anyone could sign for. */
  | 'weak_key'
  /** The signature does not verify over T: another connection, another endpoint, or an old proof replayed. */
  | 'bad_proof'
  /** The peer claims this device's own id. */
  | 'own_id'
  /** The pairing was proven earlier by another computer. */
  | 'computer_changed'
  /** The pairing was proven before, and this hello carries no proof: never downgraded to an unproven one. */
  | 'proof_required'
  /** The proof fields are there but not well formed, or out of order. */
  | 'malformed'

/** The order of the Ed25519 base point: 2^252 + 27742317777372353535851937790883648493. */
const GROUP_ORDER = (1n << 252n) + 27742317777372353535851937790883648493n

/** Whether a 32-byte little-endian scalar is below L (a canonical S). */
function canonicalScalar(bytes: Uint8Array): boolean {
  let value = 0n
  for (let index = bytes.byteLength - 1; index >= 0; index--) value = (value << 8n) | BigInt(bytes[index]!)
  return value < GROUP_ORDER
}

/**
 * Checks the other side's proof: its key hashes to its claimed id, the id is not this device's, the pinned computer
 * (if any) is the same, and the signature verifies over T for the other side's role.
 */
export function checkProof(input: {
  transcript: ProofTranscript
  /** The role of the side that signed (the other side). */
  signer: ProofRole
  /** Its raw 32-byte Ed25519 public key. */
  computerKey: Uint8Array
  proof: Uint8Array
  /** This device's own id. */
  self: ComputerId
  /** The computer the pairing was proven by before, if any. */
  pinned?: ComputerId
}): { ok: true; computer: ComputerId } | { ok: false; reason: ProofRefusal } {
  const claimed = input.signer === 'initiator' ? input.transcript.initiatorComputer : input.transcript.responderComputer
  if (input.computerKey.byteLength !== 32) return { ok: false, reason: 'key_mismatch' }
  if (hasSmallOrder(input.computerKey)) return { ok: false, reason: 'weak_key' }
  if (computerIdOf(input.computerKey) !== claimed) return { ok: false, reason: 'key_mismatch' }
  if (claimed === input.self) return { ok: false, reason: 'own_id' }
  if (input.pinned && input.pinned !== claimed) return { ok: false, reason: 'computer_changed' }
  if (input.proof.byteLength !== 64 || hasSmallOrder(input.proof.subarray(0, 32)) || !canonicalScalar(input.proof.subarray(32)))
    return { ok: false, reason: 'bad_proof' }
  let good = false
  try {
    good = ed25519.verify(input.proof, proofTranscript(input.transcript, input.signer), input.computerKey, { zip215: false })
  } catch {
    good = false
  }
  return good ? { ok: true, computer: claimed } : { ok: false, reason: 'bad_proof' }
}

/** This device's side of a proof: its id and key, and a way to sign that keeps the key private. */
export interface ProofSelf {
  computer: ComputerId
  computerKey: Uint8Array
  sign(data: Uint8Array): Uint8Array
}

/** The proof fields a hello carries (`computer`, `computerKey`, `challenge`, `enrollment`). */
export function helloProofFields(self: ProofSelf, challenge: Uint8Array, mine: string): Record<string, unknown> {
  return {
    computer: self.computer,
    computerKey: b64url(self.computerKey),
    challenge: b64url(challenge),
    enrollment: { mine, yours: null },
  }
}

export interface HelloProof {
  computer: ComputerId
  computerKey: Uint8Array
  challenge: Uint8Array
  mine: Uint8Array
  yours: Uint8Array | null
}

/**
 * The proof fields of a hello: undefined when it carries none (a build from before proofs), `malformed` when some are
 * there but not all, or not well formed.
 */
export function readHelloProof(header: Record<string, unknown>): HelloProof | 'malformed' | undefined {
  if (header.computer === undefined && header.computerKey === undefined && header.challenge === undefined) return undefined
  const enrollment = header.enrollment as { mine?: unknown; yours?: unknown } | undefined
  const computer = header.computer
  const computerKey = fixedBytes(header.computerKey, 32)
  const challenge = fixedBytes(header.challenge, CHALLENGE_BYTES)
  const mine = fixedBytes(enrollment?.mine, ENROLLMENT_BYTES)
  const yours = enrollment?.yours === null || enrollment?.yours === undefined ? null : fixedBytes(enrollment.yours, ENROLLMENT_BYTES)
  if (typeof computer !== 'string' || !isComputerId(computer) || !computerKey || !challenge || !mine || yours === undefined)
    return 'malformed'
  return { computer, computerKey, challenge, mine, yours }
}

/** An Ed25519 signature's bytes on the wire (`proof`). */
export function readProof(value: unknown): Uint8Array | undefined {
  return fixedBytes(value, 64)
}
