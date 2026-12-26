// Voice chat asks the computer to get the agent ready (`thread.prepare`, `bots.chat.prepare`) only where `net.info`
// lists the call: `remote` for a thread, `bots` for a bot. It changes nothing, so it goes without a key, and an older
// computer is never asked.
import { describe, expect, it, vi } from 'vitest'
import { RealComputerSession } from '../../../src/connection/computerSession'
import { EngineClient } from '../../../src/net/engine/client'
import { RoutedSessionLink } from '../../../src/net/engine/routedSession'
import { FakeConnection, type ServerStream } from './harness'
import type { EngineMessage } from '../../../src/net/engine/frame'
import type { Access } from '../../../src/net/accessByPerson'
import { FULL, READ } from '../../access'

const OFFERS = { remote: ['thread.prepare'], routed: {}, bots: { 'bots.chat.prepare': 1 } }

type Answer = { result: unknown } | { error: { code: string; reason?: string } }

function open(
  info: () => Answer,
  answer: (method: string) => Answer = (method) => ({ result: method.startsWith('routed.') ? { ok: true, result: { ok: true } } : { ok: true } }),
  hello: { access: Access } = FULL,
) {
  const calls: Array<{ method: string; params: unknown; idem: unknown }> = []
  let watch: ServerStream | undefined
  const connection = new FakeConnection((stream: ServerStream, message: EngineMessage) => {
    const { header } = message
    if (header.t === 'access.watch') watch = stream
    if (header.t !== 'call') return
    const method = header.method as string
    calls.push({ method, params: header.params, idem: header.idem })
    const reply = method === 'net.info' ? info() : answer(method)
    return stream.send('error' in reply ? { t: 'error', error: reply.error } : { t: 'result', result: reply.result })
  })
  const leaf = new RoutedSessionLink(new EngineClient(connection), hello)
  const session = new RealComputerSession({ nodeId: 'node-1', leaf })
  // As the engine connection does: the computer's access changes reach the link.
  leaf.onAccessChange(() => undefined)
  return {
    session,
    /** The computer says this phone's access changed (`access.changed`). */
    changeAccess: (access: Access) => watch!.send({ t: 'access.changed', ...access }),
    access: () => leaf.access,
    watching: () => watch !== undefined,
    prepares: () => calls.filter((call) => /prepare/.test(call.method)),
    infos: () => calls.filter((call) => call.method === 'net.info').length,
  }
}

describe('getting the agent ready for voice chat', () => {
  it('asks for a thread with only its id and no key, where net.info lists the call', async () => {
    const { session, prepares } = open(() => ({ result: OFFERS }))
    await session.prepare('t1')
    expect(prepares()).toEqual([{ method: 'routed.thread.prepare', params: { threadId: 't1' }, idem: undefined }])
    session.close()
  })

  it('asks for a bot with only its id and no key, where net.info lists the call', async () => {
    const { session, prepares } = open(() => ({ result: OFFERS }))
    await session.bots!.prepare!('b1')
    expect(prepares()).toEqual([{ method: 'bots.chat.prepare', params: { botId: 'b1' }, idem: undefined }])
    session.close()
  })

  it.each([
    ['net.info without the calls', { result: { remote: ['threads.archive'], routed: { 'orchestrator.send': 13 }, bots: { 'bots.chat.send': 5 } } }],
    ['net.info without the lists', { result: { routed: {} } }],
    ['net.info refused, as from before it', { error: { code: 'forbidden' } }],
  ] as Array<[string, Answer]>)('asks nothing of an older computer (%s), and says nothing about it', async (_, info) => {
    const { session, prepares } = open(() => info)
    await expect(session.prepare('t1')).resolves.toBeUndefined()
    await expect(session.bots!.prepare!('b1')).resolves.toBeUndefined()
    expect(prepares()).toEqual([])
    session.close()
  })

  it('reads net.info again next time when it could not be read, and asks then', async () => {
    let fail = true
    const { session, prepares, infos } = open(() => (fail ? { error: { code: 'deadline_exceeded' } } : { result: OFFERS }))
    await session.prepare('t1')
    await session.bots!.prepare!('b1')
    expect(prepares()).toEqual([])
    const before = infos()
    fail = false
    await session.prepare('t1')
    await session.bots!.prepare!('b1')
    expect(infos()).toBeGreaterThan(before)
    expect(prepares().map((call) => call.method)).toEqual(['routed.thread.prepare', 'bots.chat.prepare'])
    // Read once, it is kept: asking again reads nothing more.
    const read = infos()
    await session.prepare('t1')
    await session.bots!.prepare!('b1')
    expect(infos()).toBe(read)
    session.close()
  })

  it('goes by the new link\'s own net.info after a reconnect: refused or failed there, nothing is asked, and it is read again', async () => {
    // Each link has its own session (the store routes calls to the open one): what the old link read is not used.
    const before = open(() => ({ result: OFFERS }))
    await before.session.prepare('t1')
    await before.session.bots!.prepare!('b1')
    expect(before.prepares()).toHaveLength(2)
    before.session.close()

    const refused = open(() => ({ error: { code: 'forbidden' } }))
    await refused.session.prepare('t1')
    await refused.session.bots!.prepare!('b1')
    expect(refused.prepares()).toEqual([])
    refused.session.close()

    let fail = true
    const after = open(() => (fail ? { error: { code: 'peer_offline' } } : { result: OFFERS }))
    await after.session.prepare('t1')
    await after.session.bots!.prepare!('b1')
    expect(after.prepares()).toEqual([])
    fail = false
    await after.session.prepare('t1')
    await after.session.bots!.prepare!('b1')
    expect(after.prepares().map((call) => call.method)).toEqual(['routed.thread.prepare', 'bots.chat.prepare'])
    after.session.close()
  })

  it('sends no prepare from a phone that may only read, whose session offers no voice chat or bots', async () => {
    const { session, prepares } = open(() => ({ result: OFFERS }), undefined, READ)
    expect(session.speech).toBeUndefined()
    expect(session.bots).toBeUndefined()
    // Refused on the phone, as any call that writes: nothing leaves it.
    await expect(session.prepare('t1')).rejects.toMatchObject({ code: 'forbidden', reason: 'read_only' })
    expect(prepares()).toEqual([])
    session.close()
  })

  it('sends no prepare once the owner lowers this phone to read while voice chat is open', async () => {
    const { session, prepares, changeAccess, watching, access } = open(() => ({ result: OFFERS }))
    const bots = session.bots!
    await session.prepare('t1')
    await bots.prepare!('b1')
    expect(prepares()).toHaveLength(2)
    await vi.waitFor(() => expect(watching()).toBe(true))
    changeAccess(READ.access)
    await vi.waitFor(() => expect(access()).toEqual(READ.access))
    // A forbidden, as from the computer: voice chat asks no more in this voice chat.
    await expect(session.prepare('t1')).rejects.toMatchObject({ code: 'forbidden' })
    await expect(bots.prepare!('b1')).rejects.toMatchObject({ code: 'forbidden' })
    expect(prepares()).toHaveLength(2)
    session.close()
  })

  it('takes an answer that is not ok as nothing to act on', async () => {
    const { session, prepares } = open(() => ({ result: OFFERS }), (method) => ({ result: method.startsWith('routed.') ? { ok: true, result: { ok: false } } : { ok: false } }))
    await expect(session.prepare('t1')).resolves.toBeUndefined()
    await expect(session.bots!.prepare!('b1')).resolves.toBeUndefined()
    expect(prepares()).toHaveLength(2)
    session.close()
  })

  it.each(['forbidden', 'stream_unknown', 'bad_request'])('hands a %s refusal back as the computer\'s own code, for voice chat to decide', async (code) => {
    const { session } = open(() => ({ result: OFFERS }), (method) => (method.startsWith('routed.')
      ? { result: { ok: false, error: { code, message: 'No.' } } }
      : { error: { code } }))
    await expect(session.prepare('t1')).rejects.toMatchObject({ code })
    await expect(session.bots!.prepare!('b1')).rejects.toMatchObject({ code })
    session.close()
  })
})
