// Images sent from a thread over an engine pairing: the values go ahead as one send (`routed.send.open`, the bytes on
// `mousse.put`), then the call names them in `stagedValues`, as desktop's routed client and the native app send them.
import { describe, expect, it } from 'vitest'
import { RealComputerSession } from '../../../src/connection/computerSession'
import { fromUtf8, utf8 } from '../../../src/net/bytes'
import { sha256 } from '../../../src/net/crypto'
import { EngineClient } from '../../../src/net/engine/client'
import { RoutedSessionLink, sendIdOf, stagedValueOf } from '../../../src/net/engine/routedSession'
import { FakeConnection, type ServerStream } from './harness'
import type { EngineMessage } from '../../../src/net/engine/frame'

const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')

interface Call {
  method: string
  params: Record<string, unknown>
  idem?: string
}

/** A desktop owner that takes staged sends: answers `net.info`, `routed.send.open`, `stage.put` and the routed calls. */
function owner(options: { routed?: Record<string, number>; held?: number[]; failFirstPut?: string } = {}) {
  const calls: Call[] = []
  const puts: Array<{ stage: string; offset: number; bytes: number; data: Uint8Array[] }> = []
  let failPut = options.failFirstPut
  const stageOf = (index: number) => `stg_${String(index).repeat(32)}`
  const handler = (stream: ServerStream, message: EngineMessage) => {
    const h = message.header
    if (h.t === 'call') {
      const method = h.method as string
      const params = (h.params ?? {}) as Record<string, unknown>
      calls.push({ method, params, ...(typeof h.idem === 'string' ? { idem: h.idem } : {}) })
      if (method === 'net.info')
        return stream.send({ t: 'result', result: { routed: options.routed ?? { 'send.open': 1, 'orchestrator.send': 13, 'queue.enqueue': 5 } } })
      if (method === 'routed.send.open') {
        const items = params.items as Array<{ size: number }>
        const opens = calls.filter((call) => call.method === 'routed.send.open').length
        return stream.send({
          t: 'result',
          result: {
            ok: true,
            result: { state: 'receiving', items: items.map((_, index) => ({ stage: stageOf(index), received: opens === 1 ? (options.held?.[index] ?? 0) : 0 })) },
          },
        })
      }
      if (method === 'routed.queue.enqueue') return stream.send({ t: 'result', result: { ok: true, result: { item: { id: 'q1' } } } })
      return stream.send({ t: 'result', result: { ok: true, result: { text: '', silent: false } } })
    }
    if (h.t === 'stage.put') {
      if (failPut) {
        stream.send({ t: 'error', error: { code: 'conflict', reason: failPut } })
        failPut = undefined
        return
      }
      puts.push({ stage: h.stage as string, offset: h.offset as number, bytes: h.bytes as number, data: [] })
      return
    }
    if (h.t === 'bytes') return void puts.at(-1)!.data.push(message.parts[0]!)
    if (h.t === 'commit') {
      const put = puts.at(-1)!
      return stream.send({ t: 'stored', received: put.offset + put.bytes })
    }
  }
  return { calls, puts, handler }
}

function open(handler: (stream: ServerStream, message: EngineMessage) => void) {
  const connection = new FakeConnection(handler)
  const link = new RoutedSessionLink(new EngineClient(connection))
  return { connection, link, session: new RealComputerSession({ nodeId: 'node-1', leaf: link }) }
}

const joined = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.byteLength
  }
  return out
}

const IMAGE = { name: 'shot.png', mimeType: 'image/png', data: 'iVBORw0KGgo'.padEnd(120_000, 'A') }

describe('staged image sends over an engine pairing', () => {
  it('sends a thread message’s images ahead and names them in stagedValues', async () => {
    const remote = owner()
    const { connection, session } = open(remote.handler)
    await session.send('t1', 'Look', { mode: 'plan', images: [IMAGE] })

    const methods = remote.calls.map((call) => call.method)
    expect(methods).toEqual(['net.info', 'routed.send.open', 'routed.orchestrator.send'])
    expect(methods).not.toContain('routed.attachments.stage')

    const sent = remote.calls.find((call) => call.method === 'routed.orchestrator.send')!
    const value = stagedValueOf([IMAGE])
    const openCall = remote.calls.find((call) => call.method === 'routed.send.open')!
    expect(openCall.params).toEqual({ send: sendIdOf('orchestrator.send', sent.idem!), method: 'orchestrator.send', items: [{ size: value.size, blob: value.blob }] })
    expect(openCall.params.send).toMatch(/^snd_[0-9a-f]{32}$/)
    expect(value.blob).toBe(`blb_${hex(sha256(utf8(JSON.stringify([IMAGE]))))}`)

    expect(sent.params).toEqual({
      threadId: 't1',
      content: 'Look',
      mode: 'plan',
      stagedValues: { images: `stg_${'0'.repeat(32)}` },
      clientRequestId: expect.any(String),
    })
    expect(sent.params).not.toHaveProperty('images')
    expect(sent.params).not.toHaveProperty('attachments')

    // The bytes go on the bulk lane: the JSON text of the images, as the computer reads them back.
    expect(remote.puts).toHaveLength(1)
    expect(remote.puts[0]).toMatchObject({ stage: `stg_${'0'.repeat(32)}`, offset: 0, bytes: value.size })
    expect(JSON.parse(fromUtf8(joined(remote.puts[0]!.data)))).toEqual([IMAGE])
    expect(connection.opened.filter((o) => o.label === 'mousse.put')).toHaveLength(1)
    session.close()
  })

  it('stages a queued message’s images for queue.enqueue', async () => {
    const remote = owner()
    const { session } = open(remote.handler)
    await session.enqueue('t1', 'Later', { images: [IMAGE] })
    const openCall = remote.calls.find((call) => call.method === 'routed.send.open')!
    const queued = remote.calls.find((call) => call.method === 'routed.queue.enqueue')!
    expect(openCall.params.method).toBe('queue.enqueue')
    expect(openCall.params.send).toBe(sendIdOf('queue.enqueue', queued.idem!))
    expect(queued.params).toEqual({ threadId: 't1', content: 'Later', stagedValues: { images: `stg_${'0'.repeat(32)}` } })
    session.close()
  })

  it('sends only the bytes the computer does not hold yet', async () => {
    const remote = owner({ held: [1000] })
    const { session } = open(remote.handler)
    await session.send('t1', 'Look', { images: [IMAGE] })
    const whole = stagedValueOf([IMAGE]).bytes
    expect(remote.puts[0]).toMatchObject({ offset: 1000, bytes: whole.byteLength - 1000 })
    expect(fromUtf8(joined(remote.puts[0]!.data))).toBe(fromUtf8(whole.subarray(1000)))
    session.close()
  })

  it('opens the send again when the computer lost track of the bytes', async () => {
    const remote = owner({ failFirstPut: 'stage_offset' })
    const { session } = open(remote.handler)
    await session.send('t1', 'Look', { images: [IMAGE] })
    expect(remote.calls.filter((call) => call.method === 'routed.send.open')).toHaveLength(2)
    expect(remote.calls.at(-1)!.method).toBe('routed.orchestrator.send')
    session.close()
  })

  it('refuses in plain words when the computer does not take staged sends, and sends nothing', async () => {
    const remote = owner({ routed: { 'orchestrator.send': 13 } })
    const { session } = open(remote.handler)
    await expect(session.send('t1', 'Look', { images: [IMAGE] })).rejects.toThrow('Update Mousse on this computer to send images from the phone.')
    expect(remote.calls.map((call) => call.method)).toEqual(['net.info'])
    session.close()
  })

  it('sends a message without images inline, with no staging', async () => {
    const remote = owner()
    const { session } = open(remote.handler)
    await session.send('t1', 'Hi')
    expect(remote.calls.map((call) => call.method)).toEqual(['routed.orchestrator.send'])
    session.close()
  })
})
