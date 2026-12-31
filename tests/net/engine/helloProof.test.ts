// The hello's computer proof with the phone as initiator (desktop `docs/plans/computer-ids.md`, "Proving an id: the
// hello"): the fake computer here answers as the desktop's `helloGate.ts` does, with the shared proof code the vectors
// pin to the desktop's bytes.
import { ed25519 } from '@noble/curves/ed25519.js'
import { describe, expect, it, vi } from 'vitest'
import { b64url } from '../../../src/net/bytes'
import {
  checkProof,
  computerIdOf,
  helloProofFields,
  newChallenge,
  proofTranscript,
  readHelloProof,
  readProof,
  type ProofTranscript,
} from '../../../src/net/computerProof'
import { EngineClient, type HelloProofPort } from '../../../src/net/engine/client'
import type { ComputerId } from '../../../src/net/ref'
import { ComputerPins } from '../../../src/connection/computerPins'
import { FakeConnection, type ServerStream } from './harness'
import type { EngineMessage } from '../../../src/net/engine/frame'

const PHONE_ENDPOINT = 'AB'.repeat(65)
const DESK_ENDPOINT = 'peer-1' // the harness's connection peer

function keyPair() {
  const { secretKey, publicKey } = ed25519.keygen()
  return { secretKey, publicKey, computer: computerIdOf(publicKey) }
}

const enrollment = () => b64url(newChallenge())

/** A desktop's hello gate: proves itself to a proving phone, checks its `hello.proof`, answers `hello.ok`. */
function desk(options: { plain?: boolean; says?: string; key?: ReturnType<typeof keyPair>; tamper?: (header: Record<string, unknown>) => void; refuseProof?: boolean } = {}) {
  const key = options.key ?? keyPair()
  const own = enrollment()
  const seen: { proven?: ComputerId; transcript?: ProofTranscript; key?: Uint8Array } = {}
  const handler = (stream: ServerStream, message: EngineMessage) => {
    const h = message.header
    if (h.t === 'hello') {
      const proof = readHelloProof(h)
      if (!proof || options.plain) return stream.send({ t: 'hello', name: 'Desk', features: ['one-way'], ...(options.says ? { computerId: options.says } : {}) })
      if (proof === 'malformed') return stream.send({ t: 'error', error: { code: 'peer_key_mismatch' } })
      const challenge = newChallenge()
      const transcript: ProofTranscript = {
        initiatorEndpoint: PHONE_ENDPOINT,
        responderEndpoint: DESK_ENDPOINT,
        initiatorComputer: proof.computer,
        responderComputer: key.computer,
        initiatorChallenge: proof.challenge,
        responderChallenge: challenge,
        initiatorEnrollment: proof.mine,
        responderEnrollment: Uint8Array.from(Buffer.from(own, 'base64url')),
        initiatorYours: proof.yours,
        responderYours: null,
      }
      seen.transcript = transcript
      seen.key = proof.computerKey
      const header: Record<string, unknown> & { t: string } = {
        t: 'hello',
        name: 'Desk',
        features: ['one-way'],
        ...helloProofFields({ computer: key.computer, computerKey: key.publicKey, sign: (data) => ed25519.sign(data, key.secretKey) }, challenge, own),
        proof: b64url(ed25519.sign(proofTranscript(transcript, 'responder'), key.secretKey)),
      }
      options.tamper?.(header)
      return stream.send(header)
    }
    if (h.t === 'hello.proof') {
      const signature = readProof(h.proof)
      const checked = signature && checkProof({ transcript: seen.transcript!, signer: 'initiator', computerKey: seen.key!, proof: signature, self: key.computer })
      if (!checked || !checked.ok || options.refuseProof) return stream.send({ t: 'error', error: { code: 'peer_key_mismatch' } })
      seen.proven = checked.computer
      stream.send({ t: 'hello.ok' })
    }
  }
  return { key, handler, seen }
}

function memoryPins() {
  let saved: string | null = null
  return new ComputerPins({ read: async () => saved, write: async (text) => { saved = text } })
}

function phone(pins = memoryPins(), enrolled = enrollment()) {
  const key = keyPair()
  const port: HelloProofPort & { refusals: string[] } = {
    refusals: [],
    prepare: async () => ({
      self: { computer: key.computer, computerKey: key.publicKey, sign: (data) => ed25519.sign(data, key.secretKey) },
      endpoint: PHONE_ENDPOINT,
      enrollment: enrolled,
      ...(pins.pinned(DESK_ENDPOINT, enrolled) ? { pinned: pins.pinned(DESK_ENDPOINT, enrolled)! } : {}),
    }),
    requiresProof: (peer, current) => pins.pinned(peer, current ?? enrolled) !== undefined,
    proven: (peer, current, computer) => pins.pin(peer, current, computer),
    refused(_peer, reason) {
      this.refusals.push(reason)
    },
  }
  return { key, port, pins, enrolled }
}

describe('hello computer proof', () => {
  it('proves both ways, pins the computer and waits for hello.ok', async () => {
    const computer = desk()
    const me = phone()
    const connection = new FakeConnection(computer.handler)
    const answer = await new EngineClient(connection).hello('Phone', undefined, undefined, me.port)
    expect(answer).toMatchObject({ name: 'Desk', computer: computer.key.computer })
    // The desktop checked the phone's proof over the same transcript.
    expect(computer.seen.proven).toBe(me.key.computer)
    expect(me.pins.pinned(DESK_ENDPOINT, me.enrolled)).toBe(computer.key.computer)
    expect(me.pins.pairingOf(computer.key.computer)).toBe(DESK_ENDPOINT)
    const sent = connection.opened[0]!.server.received.map((message) => message.header)
    expect(sent[0]).toMatchObject({ t: 'hello', computer: me.key.computer, computerKey: b64url(me.key.publicKey), enrollment: { mine: me.enrolled, yours: null } })
    expect(sent[1]).toMatchObject({ t: 'hello.proof' })
  })

  it('works with a computer that has never proven (an older build): a plain answer, nothing pinned', async () => {
    const me = phone()
    const answer = await new EngineClient(new FakeConnection(desk({ plain: true }).handler)).hello('Phone', undefined, undefined, me.port)
    expect(answer).toEqual({ name: 'Desk', features: ['one-way'] })
    expect(me.pins.computerOf(DESK_ENDPOINT)).toBeUndefined()
  })

  it('takes the id a plain answer says for what it is: said, not proven', async () => {
    const id = keyPair().computer
    const plain = (says: string) => new EngineClient(new FakeConnection(desk({ plain: true, says }).handler)).hello('Phone')
    expect(await plain(id)).toEqual({ name: 'Desk', features: ['one-way'], saidComputer: id })
    expect(await plain('cmp_nope')).toEqual({ name: 'Desk', features: ['one-way'] })
  })

  it('refuses a plain answer from a computer that proved this pairing before (no downgrade)', async () => {
    const me = phone()
    const computer = desk()
    await new EngineClient(new FakeConnection(computer.handler)).hello('Phone', undefined, undefined, me.port)
    const connection = new FakeConnection(desk({ plain: true, key: computer.key }).handler)
    const client = new EngineClient(connection)
    await expect(client.hello('Phone', undefined, undefined, me.port)).rejects.toMatchObject({ code: 'peer_key_mismatch', details: { reason: 'proof_required' } })
    expect(me.port.refusals).toEqual(['proof_required'])
    expect(client.state()).toBe('closed')
  })

  it('after a new pairing ceremony (a new enrollment) a plain answer works again', async () => {
    const pins = memoryPins()
    const first = phone(pins)
    const computer = desk()
    await new EngineClient(new FakeConnection(computer.handler)).hello('Phone', undefined, undefined, first.port)
    const repaired = phone(pins)
    await expect(new EngineClient(new FakeConnection(desk({ plain: true, key: computer.key }).handler)).hello('Phone', undefined, undefined, repaired.port)).resolves.toMatchObject({ name: 'Desk' })
  })

  it('refuses another computer than the one pinned', async () => {
    const me = phone()
    await new EngineClient(new FakeConnection(desk().handler)).hello('Phone', undefined, undefined, me.port)
    const other = desk()
    await expect(new EngineClient(new FakeConnection(other.handler)).hello('Phone', undefined, undefined, me.port)).rejects.toMatchObject({ details: { reason: 'computer_changed' } })
    expect(other.seen.proven).toBeUndefined()
  })

  it('refuses a proof that does not verify, a key that is not the id, and malformed fields', async () => {
    const forged = desk({ tamper: (header) => { header.proof = b64url(new Uint8Array(64).fill(1)) } })
    await expect(new EngineClient(new FakeConnection(forged.handler)).hello('Phone', undefined, undefined, phone().port)).rejects.toMatchObject({ details: { reason: 'bad_proof' } })
    const swapped = desk({ tamper: (header) => { header.computerKey = b64url(keyPair().publicKey) } })
    await expect(new EngineClient(new FakeConnection(swapped.handler)).hello('Phone', undefined, undefined, phone().port)).rejects.toMatchObject({ details: { reason: 'key_mismatch' } })
    const broken = desk({ tamper: (header) => { delete header.challenge } })
    await expect(new EngineClient(new FakeConnection(broken.handler)).hello('Phone', undefined, undefined, phone().port)).rejects.toMatchObject({ details: { reason: 'malformed' } })
    const noProof = desk({ tamper: (header) => { delete header.proof } })
    await expect(new EngineClient(new FakeConnection(noProof.handler)).hello('Phone', undefined, undefined, phone().port)).rejects.toMatchObject({ details: { reason: 'malformed' } })
  })

  it('fails when the computer refuses the phone’s proof instead of answering hello.ok', async () => {
    const computer = desk({ refuseProof: true })
    const candidate = Object.assign(new FakeConnection(computer.handler), { markAppReady: vi.fn() })
    await expect(new EngineClient(candidate).hello('Phone', undefined, undefined, phone().port)).rejects.toMatchObject({ code: 'peer_key_mismatch' })
    expect(candidate.markAppReady).not.toHaveBeenCalled()
  })

  it('says a plain hello when it has nothing to prove with', async () => {
    const connection = new FakeConnection(desk().handler)
    const port: HelloProofPort = { prepare: async () => undefined, requiresProof: () => false, proven: vi.fn() }
    await expect(new EngineClient(connection).hello('Phone', undefined, undefined, port)).resolves.toEqual({ name: 'Desk', features: ['one-way'] })
    expect(connection.opened[0]!.server.received[0]!.header.computer).toBeUndefined()
  })

  it('sends no plain hello on local preparation failure and proves on retry', async () => {
    const computer = desk()
    const me = phone()
    const prepare = vi.fn(me.port.prepare).mockRejectedValueOnce(new Error('bridge unavailable'))
    const port = { ...me.port, prepare }
    const failed = Object.assign(new FakeConnection(computer.handler), { markAppReady: vi.fn() })
    await expect(new EngineClient(failed).hello('Phone', undefined, undefined, port)).rejects.toMatchObject({ code: 'route_unreachable' })
    expect(failed.opened).toHaveLength(0)
    expect(failed.markAppReady).not.toHaveBeenCalled()
    expect(me.port.refusals).toEqual([])

    const retry = Object.assign(new FakeConnection(computer.handler), { markAppReady: vi.fn() })
    await expect(new EngineClient(retry).hello('Phone', undefined, undefined, port)).resolves.toMatchObject({ computer: computer.key.computer })
    expect(retry.markAppReady).toHaveBeenCalledTimes(1)
  })
})

describe('hello computer proof: time and replaced pairings', () => {
  it('ends the hello at its deadline when preparing the proof hangs', async () => {
    const port: HelloProofPort = { prepare: () => new Promise(() => undefined), requiresProof: () => false, proven: vi.fn() }
    await expect(new EngineClient(new FakeConnection(desk().handler)).hello('Phone', 30, undefined, port)).rejects.toMatchObject({ code: 'deadline_exceeded' })
  })

  it('fails a hello whose pin is refused (its pairing was replaced meanwhile) and sends no proof', async () => {
    const me = phone()
    const port: HelloProofPort = { ...me.port, proven: async () => { throw new Error('replaced') } }
    const connection = new FakeConnection(desk().handler)
    const client = new EngineClient(connection)
    await expect(client.hello('Phone', undefined, undefined, port)).rejects.toThrow('replaced')
    expect(connection.opened[0]!.server.received.map((message) => message.header.t)).toEqual(['hello'])
    expect(client.state()).toBe('closed')
  })
})
