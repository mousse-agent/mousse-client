// What was not heard of a reply in voice chat goes to the computer as its own call, only where the computer has it
// (net.info `routed` for a thread, `bots` for a bot): an older one is never asked, so nothing is refused or repeated.
import { describe, expect, it } from 'vitest'
import { RealComputerSession } from '../../../src/connection/computerSession'
import { EngineClient } from '../../../src/net/engine/client'
import { RoutedSessionLink } from '../../../src/net/engine/routedSession'
import { FakeConnection, type ServerStream } from './harness'
import type { EngineMessage } from '../../../src/net/engine/frame'
import { FULL } from '../../access'

const PARTS = [{ heard: 'The first box is red.', cut: 'The next box is blue.', more: true as const }]

function open(info: Record<string, unknown>) {
  const calls: Array<{ method: string; params: unknown }> = []
  const connection = new FakeConnection((stream: ServerStream, message: EngineMessage) => {
    const { header } = message
    if (header.t !== 'call') return
    const method = header.method as string
    calls.push({ method, params: header.params })
    if (method === 'net.info') return stream.send({ t: 'result', result: info })
    return stream.send({ t: 'result', result: method.startsWith('routed.') ? { ok: true, result: { ok: true } } : {} })
  })
  const session = new RealComputerSession({ nodeId: 'node-1', leaf: new RoutedSessionLink(new EngineClient(connection), FULL) })
  return { session, notes: () => calls.filter((call) => /heard/i.test(call.method)) }
}

describe('telling what was not heard over an engine pairing', () => {
  it('goes to a thread', async () => {
    const { session, notes } = open({ routed: { 'threads.noteHeard': 1 }, bots: {} })
    await session.noteHeard('t1', PARTS)
    expect(notes()).toEqual([{ method: 'routed.threads.noteHeard', params: { threadId: 't1', parts: PARTS } }])
    session.close()
  })

  it('goes to a bot', async () => {
    const { session, notes } = open({ routed: {}, bots: { 'bots.chat.heard': 1 } })
    await session.bots!.noteHeard!('b1', PARTS)
    expect(notes()).toEqual([{ method: 'bots.chat.heard', params: { botId: 'b1', parts: PARTS } }])
    session.close()
  })

  it('is never asked of an older computer, and says nothing about it', async () => {
    const { session, notes } = open({ routed: { 'orchestrator.send': 13 }, bots: { 'bots.chat.send': 5 } })
    await expect(session.noteHeard('t1', PARTS)).resolves.toBeUndefined()
    await expect(session.bots!.noteHeard!('b1', PARTS)).resolves.toBeUndefined()
    expect(notes()).toEqual([])
    session.close()
  })
})
