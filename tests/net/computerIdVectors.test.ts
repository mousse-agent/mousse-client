// The desktop's shared vectors for references, computer ids and the hello's computer proof (`test-vectors/refs.json`,
// `computer-id.json`, `computer-proof.json`), copied from `mousse-agent/mousse` at 7a76ec9e (`origin/master`, 15 Dec
// 2026). The phone must read and build exactly what the desktop does.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ed25519 } from '@noble/curves/ed25519.js'
import { describe, expect, it } from 'vitest'
import { b64url, fromB64url } from '../../src/net/bytes'
import { sha256 } from '../../src/net/crypto'
import { checkProof, computerIdOf, hasSmallOrder, proofTranscript, readHelloProof, type ProofTranscript } from '../../src/net/computerProof'
import { botRefLink, formatRef, parseBotRefLink, parseRef, parseThreadRefLink, threadRefLink, type ComputerId } from '../../src/net/ref'

const vector = (name: string) => JSON.parse(readFileSync(join(__dirname, '../../test-vectors', name), 'utf8'))
const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
const unhex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16))

describe('refs.json', () => {
  const refs = vector('refs.json') as { valid: Array<{ ref: string; computer: string; id: string }>; invalid: Array<{ ref: string; why: string }> }
  it.each(refs.valid)('reads $ref and writes it back', ({ ref, computer, id }) => {
    expect(parseRef(ref)).toEqual({ computer, id })
    expect(formatRef({ computer: computer as ComputerId, id })).toBe(ref)
    expect(parseThreadRefLink(threadRefLink({ computer: computer as ComputerId, id }))).toEqual({ computer, id })
    expect(parseBotRefLink(`${botRefLink({ computer: computer as ComputerId, id })}/`)).toEqual({ computer, id })
  })
  it.each(refs.invalid)('refuses $why', ({ ref }) => {
    expect(parseRef(ref)).toBeUndefined()
    expect(parseThreadRefLink(`mousse://thread/${ref}`)).toBeUndefined()
  })
  it('never formats a ref no parser would read', () => {
    expect(() => formatRef({ computer: 'nod_0123456789abcdefghjkmnpqrs' as ComputerId, id: 'a' })).toThrow()
    expect(() => formatRef({ computer: 'cmp_0123456789abcdefghjkmnpqrs' as ComputerId, id: 'a b' })).toThrow()
  })
})

describe('computer-id.json', () => {
  const ids = vector('computer-id.json') as { cases: Array<{ name: string; seed?: string; publicKey: string; sha256: string; computer: string }> }
  it.each(ids.cases)('$name', ({ seed, publicKey, sha256: digest, computer }) => {
    if (seed) expect(hex(ed25519.getPublicKey(unhex(seed)))).toBe(publicKey)
    expect(hex(sha256(unhex(publicKey)))).toBe(digest)
    expect(computerIdOf(unhex(publicKey))).toBe(computer)
  })
  it('gives a small-order key no id', () => {
    const identity = unhex('0100000000000000000000000000000000000000000000000000000000000000')
    expect(hasSmallOrder(identity)).toBe(true)
    // The same point with its sign bit set.
    identity[31] = 0x80
    expect(hasSmallOrder(identity)).toBe(true)
    expect(() => computerIdOf(identity)).toThrow()
    expect(() => computerIdOf(new Uint8Array(31))).toThrow()
  })
})

interface ProofCase {
  name: string
  initiatorEndpoint: string
  responderEndpoint: string
  initiatorComputer: ComputerId
  responderComputer: ComputerId
  initiatorChallenge: string
  responderChallenge: string
  initiatorEnrollment: string
  responderEnrollment: string
  initiatorYours: string | null
  responderYours: string | null
  initiatorTranscript: string
  responderTranscript: string
  initiatorProof: string
  responderProof: string
}

describe('computer-proof.json', () => {
  const proofs = vector('computer-proof.json') as { initiatorKey: { seed: string; publicKey: string }; responderKey: { seed: string; publicKey: string }; cases: ProofCase[] }
  const fieldsOf = (c: ProofCase): ProofTranscript => ({
    initiatorEndpoint: c.initiatorEndpoint,
    responderEndpoint: c.responderEndpoint,
    initiatorComputer: c.initiatorComputer,
    responderComputer: c.responderComputer,
    initiatorChallenge: fromB64url(c.initiatorChallenge),
    responderChallenge: fromB64url(c.responderChallenge),
    initiatorEnrollment: fromB64url(c.initiatorEnrollment),
    responderEnrollment: fromB64url(c.responderEnrollment),
    initiatorYours: c.initiatorYours === null ? null : fromB64url(c.initiatorYours),
    responderYours: c.responderYours === null ? null : fromB64url(c.responderYours),
  })
  const initiator = { seed: unhex(proofs.initiatorKey.seed), key: unhex(proofs.initiatorKey.publicKey) }
  const responder = { seed: unhex(proofs.responderKey.seed), key: unhex(proofs.responderKey.publicKey) }

  it.each(proofs.cases)('$name: the same transcripts and proofs', (c) => {
    const fields = fieldsOf(c)
    expect(hex(proofTranscript(fields, 'initiator'))).toBe(c.initiatorTranscript)
    expect(hex(proofTranscript(fields, 'responder'))).toBe(c.responderTranscript)
    // Ed25519 is deterministic: the phone signs the same bytes.
    expect(b64url(ed25519.sign(proofTranscript(fields, 'initiator'), initiator.seed))).toBe(c.initiatorProof)
    expect(b64url(ed25519.sign(proofTranscript(fields, 'responder'), responder.seed))).toBe(c.responderProof)
    // Endpoints are lowercased: one held in upper case builds the same T.
    expect(hex(proofTranscript({ ...fields, initiatorEndpoint: c.initiatorEndpoint.toUpperCase() }, 'initiator'))).toBe(c.initiatorTranscript)
  })

  it.each(proofs.cases)('$name: each side checks the other', (c) => {
    const transcript = fieldsOf(c)
    expect(checkProof({ transcript, signer: 'responder', computerKey: responder.key, proof: fromB64url(c.responderProof), self: c.initiatorComputer })).toEqual({ ok: true, computer: c.responderComputer })
    expect(checkProof({ transcript, signer: 'initiator', computerKey: initiator.key, proof: fromB64url(c.initiatorProof), self: c.responderComputer })).toEqual({ ok: true, computer: c.initiatorComputer })
  })

  describe('refusals', () => {
    const c = proofs.cases[0]!
    const transcript = fieldsOf(c)
    const proof = fromB64url(c.responderProof)
    const check = (over: Partial<Parameters<typeof checkProof>[0]>) =>
      checkProof({ transcript, signer: 'responder', computerKey: responder.key, proof, self: c.initiatorComputer, ...over })

    it('a key that does not hash to the claimed id', () => {
      expect(check({ computerKey: initiator.key })).toEqual({ ok: false, reason: 'key_mismatch' })
    })
    it('a small-order key', () => {
      expect(check({ computerKey: unhex('0100000000000000000000000000000000000000000000000000000000000000') })).toEqual({ ok: false, reason: 'weak_key' })
    })
    it('this phone’s own id', () => {
      expect(check({ self: c.responderComputer })).toEqual({ ok: false, reason: 'own_id' })
    })
    it('another computer than the pinned one', () => {
      expect(check({ pinned: c.initiatorComputer })).toEqual({ ok: false, reason: 'computer_changed' })
      expect(check({ pinned: c.responderComputer })).toEqual({ ok: true, computer: c.responderComputer })
    })
    it('a proof for another connection: other endpoint, other challenge, other role', () => {
      expect(check({ transcript: { ...transcript, initiatorEndpoint: 'cc'.repeat(32) } })).toEqual({ ok: false, reason: 'bad_proof' })
      // A replay: the proof of an earlier hello against this hello's fresh challenge.
      expect(check({ transcript: { ...transcript, initiatorChallenge: new Uint8Array(32).fill(9) } })).toEqual({ ok: false, reason: 'bad_proof' })
      expect(check({ proof: fromB64url(c.initiatorProof) })).toEqual({ ok: false, reason: 'bad_proof' })
    })
    it('a signature with a small-order R or a non-canonical S', () => {
      const smallR = proof.slice()
      smallR.set(unhex('0100000000000000000000000000000000000000000000000000000000000000'), 0)
      expect(check({ proof: smallR })).toEqual({ ok: false, reason: 'bad_proof' })
      const bigS = proof.slice()
      bigS.fill(0xff, 32)
      expect(check({ proof: bigS })).toEqual({ ok: false, reason: 'bad_proof' })
      expect(check({ proof: proof.slice(0, 63) })).toEqual({ ok: false, reason: 'bad_proof' })
    })
  })

  it('reads hello proof fields strictly', () => {
    const c = proofs.cases[1]!
    const good = { computer: c.responderComputer, computerKey: b64url(responder.key), challenge: c.responderChallenge, enrollment: { mine: c.responderEnrollment, yours: c.responderYours } }
    expect(readHelloProof({})).toBeUndefined()
    expect(readHelloProof(good)).toMatchObject({ computer: c.responderComputer })
    expect(readHelloProof({ ...good, enrollment: { mine: c.responderEnrollment, yours: null } })).toMatchObject({ yours: null })
    expect(readHelloProof({ ...good, computer: 'nod_0123456789abcdefghjkmnpqrs' })).toBe('malformed')
    expect(readHelloProof({ ...good, challenge: `${c.responderChallenge}A` })).toBe('malformed')
    expect(readHelloProof({ ...good, enrollment: undefined })).toBe('malformed')
    expect(readHelloProof({ computer: c.responderComputer })).toBe('malformed')
  })
})
