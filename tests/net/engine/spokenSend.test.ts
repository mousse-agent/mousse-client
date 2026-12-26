// Voice chat's messages over an engine pairing carry `spoken`, so the computer asks for a reply that reads well
// aloud: on a send, a queued message, a steer and a steer's queue-and-promote fallback. Each call carries it only when
// the computer's routed row takes it (net.info `routed`), so an older computer is sent the message as typed.
import { describe, expect, it } from 'vitest'
import { RealComputerSession, SPOKEN_SINCE } from '../../../src/connection/computerSession'
import { EngineClient } from '../../../src/net/engine/client'
import { RoutedSessionLink } from '../../../src/net/engine/routedSession'
import { FakeConnection, type ServerStream } from './harness'
import type { EngineMessage } from '../../../src/net/engine/frame'
import { FULL } from '../../access'

/** Routed rows of a computer with #2958 (mousse/src/shared/bridge/routed.ts). */
const CURRENT = { 'orchestrator.send': 13, 'queue.enqueue': 6, 'orchestrator.steer': 4 }
/** Rows of a computer from before `spoken` on queued messages and steers. */
const OLDER = { 'orchestrator.send': 12, 'queue.enqueue': 5, 'orchestrator.steer': 3 }

interface Call {
  method: string
  params: Record<string, unknown>
}

/** A desktop owner that answers net.info and the chat calls; `holdSend` leaves a send running, so it can be steered. */
function owner(routed: Record<string, number>, options: { holdSend?: boolean } = {}) {
  const calls: Call[] = []
  const handler = (stream: ServerStream, message: EngineMessage) => {
    const h = message.header
    if (h.t !== 'call') return
    const method = h.method as string
    calls.push({ method, params: (h.params ?? {}) as Record<string, unknown> })
    if (method === 'net.info') return stream.send({ t: 'result', result: { routed } })
    if (method === 'routed.orchestrator.send') {
      if (options.holdSend) return
      return stream.send({ t: 'result', result: { ok: true, result: { text: '', silent: false } } })
    }
    if (method === 'routed.queue.enqueue') return stream.send({ t: 'result', result: { ok: true, result: { item: { id: 'q1' } } } })
    if (method === 'routed.orchestrator.steer') return stream.send({ t: 'result', result: { ok: true, result: { ok: true } } })
    return stream.send({ t: 'result', result: { ok: true, result: { ok: true } } })
  }
  return { calls, handler }
}

function open(routed: Record<string, number>, options: { holdSend?: boolean } = {}) {
  const computer = owner(routed, options)
  const link = new RoutedSessionLink(new EngineClient(new FakeConnection(computer.handler)), FULL)
  return { calls: computer.calls, session: new RealComputerSession({ nodeId: 'node-1', leaf: link }) }
}

const sent = (calls: Call[], method: string) => calls.filter((call) => call.method === method).map((call) => call.params)

describe('spoken messages over an engine pairing', () => {
  it('names the routed version each call takes spoken from', () => {
    expect(SPOKEN_SINCE).toEqual(CURRENT)
  })

  it('marks a voice send and a voice queued message spoken, and typed ones never', async () => {
    const { calls, session } = open(CURRENT)
    await session.send('t1', 'Said aloud', { spoken: true })
    await session.send('t2', 'Typed')
    await session.enqueue('t1', 'Said while it worked', { spoken: true })
    await session.enqueue('t1', 'Typed while it worked')
    expect(sent(calls, 'routed.orchestrator.send')).toEqual([
      expect.objectContaining({ threadId: 't1', content: 'Said aloud', spoken: true }),
      expect.not.objectContaining({ spoken: expect.anything() }),
    ])
    expect(sent(calls, 'routed.queue.enqueue')).toEqual([
      expect.objectContaining({ content: 'Said while it worked', spoken: true }),
      expect.not.objectContaining({ spoken: expect.anything() }),
    ])
    session.close()
  })

  it('sends voice to an older computer as typed, so nothing is refused', async () => {
    const { calls, session } = open({ 'orchestrator.send': 12, 'queue.enqueue': 5 })
    await session.send('t1', 'Said aloud', { spoken: true })
    await session.enqueue('t1', 'Said while it worked', { spoken: true })
    expect(sent(calls, 'routed.orchestrator.send')[0]).not.toHaveProperty('spoken')
    expect(sent(calls, 'routed.queue.enqueue')[0]).not.toHaveProperty('spoken')
    // A computer whose net.info has no row for the call counts as below every version.
    const bare = open({})
    await bare.session.enqueue('t1', 'Said', { spoken: true })
    expect(sent(bare.calls, 'routed.queue.enqueue')[0]).not.toHaveProperty('spoken')
    bare.session.close()
    session.close()
  })

  it('gates each call by its own row: a send may take spoken where a queued message does not', async () => {
    const { calls, session } = open({ 'orchestrator.send': 13, 'queue.enqueue': 5 })
    await session.send('t1', 'Said aloud', { spoken: true })
    await session.enqueue('t1', 'Said while it worked', { spoken: true })
    expect(sent(calls, 'routed.orchestrator.send')[0]).toMatchObject({ spoken: true })
    expect(sent(calls, 'routed.queue.enqueue')[0]).not.toHaveProperty('spoken')
    session.close()
  })

  it('steers its own running turn with spoken where the steer row takes it', async () => {
    const current = open(CURRENT, { holdSend: true })
    void current.session.send('t1', 'Start', { spoken: true }).catch(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 0))
    await current.session.steer('t1', 'Faster', { spoken: true })
    await current.session.steer('t1', 'Typed nudge')
    expect(sent(current.calls, 'routed.orchestrator.steer')).toEqual([
      { threadId: 't1', text: 'Faster', spoken: true },
      { threadId: 't1', text: 'Typed nudge' },
    ])
    current.session.close()

    const older = open(OLDER, { holdSend: true })
    void older.session.send('t1', 'Start', { spoken: true }).catch(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 0))
    await older.session.steer('t1', 'Faster', { spoken: true })
    expect(sent(older.calls, 'routed.orchestrator.steer')).toEqual([{ threadId: 't1', text: 'Faster' }])
    older.session.close()
  })

  it('keeps a steer spoken when it queues the words and moves them into a turn started elsewhere', async () => {
    const current = open(CURRENT)
    await current.session.steer('t1', 'Faster', { spoken: true })
    expect(sent(current.calls, 'routed.orchestrator.steer')).toEqual([])
    expect(sent(current.calls, 'routed.queue.enqueue')).toEqual([expect.objectContaining({ content: 'Faster', spoken: true })])
    expect(sent(current.calls, 'routed.queue.promoteToSteer')).toEqual([{ threadId: 't1', itemId: 'q1' }])
    await current.session.steer('t1', 'Typed nudge')
    expect(sent(current.calls, 'routed.queue.enqueue')[1]).not.toHaveProperty('spoken')
    current.session.close()

    const older = open(OLDER)
    await older.session.steer('t1', 'Faster', { spoken: true })
    expect(sent(older.calls, 'routed.queue.enqueue')[0]).not.toHaveProperty('spoken')
    expect(sent(older.calls, 'routed.queue.promoteToSteer')).toHaveLength(1)
    older.session.close()
  })

  it('reads the computer’s versions once for every call', async () => {
    const { calls, session } = open(CURRENT)
    await session.send('t1', 'One', { spoken: true })
    await session.enqueue('t1', 'Two', { spoken: true })
    await session.steer('t1', 'Three', { spoken: true })
    expect(calls.filter((call) => call.method === 'net.info')).toHaveLength(1)
    session.close()
  })
})
