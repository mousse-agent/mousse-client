import { describe, expect, it, vi } from 'vitest'
import { EngineClient, ENGINE_LIMITS } from '../../../src/net/engine/client'
import { encodeMessage } from '../../../src/net/engine/frame'
import { PIPE_PRIORITY } from '../../../src/net/engine/contract'
import { FakeConnection, flush, record, type Handler, type ServerStream } from './harness'

const make = (handler: Handler) => {
  const connection = new FakeConnection(handler)
  return { connection, client: new EngineClient(connection) }
}

describe('EngineClient', () => {
  it('says hello as a phone with one-way', async () => {
    const { connection, client } = make((stream, message) => {
      if (message.header.t === 'hello') stream.send({ t: 'hello', name: 'Desk', features: ['one-way', 7], role: 'owner' })
    })
    expect(await client.hello('Phone')).toEqual({ name: 'Desk', features: ['one-way'], role: 'owner' })
    expect(connection.opened[0]!.label).toBe('mousse.hello')
    expect(connection.opened[0]!.server.received[0]!.header).toEqual({ t: 'hello', proto: 1, name: 'Phone', deviceKind: 'phone', features: ['one-way', 'access-changes'] })
  })

  it('says the app version and platform in its hello, so the computer can show what the phone runs', async () => {
    const { connection, client } = make((stream, message) => {
      if (message.header.t === 'hello') stream.send({ t: 'hello', name: 'Desk', features: ['one-way'] })
    })
    await client.hello('Phone', undefined, { version: '0.4.8', platform: 'android' })
    expect(connection.opened[0]!.server.received[0]!.header).toMatchObject({ t: 'hello', deviceKind: 'phone', version: '0.4.8', platform: 'android' })
  })

  it('says once that this phone forgot the computer, and waits for it to be heard, but not for ever', async () => {
    let answer = () => {}
    const heard = make((stream, message) => { if (message.header.t === 'access.state') answer = () => stream.send({ t: 'access.heard' }) })
    let done = false
    const saying = heard.client.sayForgotten().then(() => { done = true })
    await flush()
    // Not over before the computer heard it.
    expect([done, heard.connection.opened[0]!.server.ended]).toEqual([false, false])
    answer()
    await saying
    expect(heard.connection.opened.map((open) => open.label)).toEqual(['mousse.hello'])
    expect(heard.connection.opened[0]!.server.received.map((message) => message.header)).toEqual([{ t: 'access.state', granted: false, uses: false }])
    // The computer ends the pairing once this phone read its answer.
    expect(heard.connection.opened[0]!.server.ended).toBe(true)

    const silent = make(() => {})
    await silent.client.sayForgotten(5)
    expect(silent.connection.opened[0]!.server.ended).toBe(true)
    silent.connection.drop('unresponsive')
    await silent.client.sayForgotten()
    expect(silent.connection.opened).toHaveLength(1)
  })

  it('routes thread calls to mousse.rpc and bot calls to mousse.botrpc', async () => {
    const { connection, client } = make((stream, message) => {
      if (message.header.t === 'call') {
        stream.send({ t: 'progress', data: 1 })
        stream.send({ t: 'result', id: message.header.id, result: { method: message.header.method } })
      }
    })
    const progress = vi.fn()
    expect(await client.rpc('routed.threads.list', {}, { id: 'r1', idem: 'i1', onProgress: progress })).toEqual({ method: 'routed.threads.list' })
    expect(progress).toHaveBeenCalledWith(1)
    await client.rpc('bots.chat.send', {})
    await client.rpc('bridge.bot.open', {})
    await client.rpc('bridge.bots.open', {})
    expect(connection.opened.map((open) => open.label)).toEqual(['mousse.rpc', 'mousse.botrpc', 'mousse.botrpc', 'mousse.botrpc'])
    expect(connection.opened[0]!.server.received[0]!.header).toMatchObject({ t: 'call', id: 'r1', idem: 'i1', method: 'routed.threads.list', params: {} })
    expect(connection.opened[0]!.server.ended).toBe(true)
  })

  it('maps wire errors, deadlines and cancels', async () => {
    const { client } = make((stream, message) => {
      if (message.header.method === 'bad') stream.send({ t: 'error', error: { code: 'forbidden', reason: 'setting_off' } })
    })
    await expect(client.rpc('bad', {})).rejects.toMatchObject({ code: 'forbidden', reason: 'setting_off' })
    await expect(client.rpc('slow', {}, { deadlineMs: 5 })).rejects.toMatchObject({ code: 'deadline_exceeded' })
    const controller = new AbortController()
    const call = client.rpc('slow', {}, { signal: controller.signal })
    controller.abort()
    await expect(call).rejects.toMatchObject({ code: 'cancelled' })
  })

  it('asks rpcResult and rpcCancel on the label of the call', async () => {
    const { connection, client } = make((stream, message) => {
      stream.send({ t: 'result', result: message.header.t })
    })
    expect(await client.rpcResult('r9', { method: 'bots.get' })).toBe('result.get')
    await client.rpcCancel('r9')
    expect(connection.opened.map((open) => [open.label, open.server.received[0]!.header.t])).toEqual([
      ['mousse.botrpc', 'result.get'],
      ['mousse.rpc', 'cancel'],
    ])
  })

  it('fails running calls when the connection closes', async () => {
    const { connection, client } = make(() => {})
    const call = client.rpc('x', {})
    connection.drop('unresponsive')
    await expect(call).rejects.toMatchObject({ code: 'peer_offline', reason: 'unresponsive' })
    expect(client.state()).toBe('closed')
    await expect(client.rpc('x', {})).rejects.toMatchObject({ code: 'peer_offline' })
  })

  it('subscribes on mousse.sub and mousse.botsub with every message kind', async () => {
    const { connection, client } = make((stream, message) => {
      if (message.header.t !== 'subscribe') return
      const one = record('s1', 2)
      stream.send({ t: 'subscribed', head: { epoch: 1, seq: 3 } })
      stream.send({ t: 'records', records: [one.row], replay: true }, one.parts)
      stream.send({ t: 'caughtUp' })
      stream.send({ t: 'delta', data: { text: 'hi' } })
      stream.send({ t: 'snapshotRequired', reason: 'gap', head: { epoch: 2, seq: 1 } })
    })
    const handlers = {
      subscribed: vi.fn(),
      records: vi.fn(),
      caughtUp: vi.fn(),
      delta: vi.fn(),
      snapshotRequired: vi.fn(),
      ended: vi.fn(),
    }
    client.subscribe('s1', { epoch: 1, seq: 1 }, handlers)
    await flush()
    expect(connection.opened[0]!.label).toBe('mousse.sub')
    expect(connection.opened[0]!.server.received[0]!.header).toEqual({ t: 'subscribe', stream: 's1', after: { epoch: 1, seq: 1 } })
    expect(handlers.subscribed).toHaveBeenCalledWith({ epoch: 1, seq: 3 })
    const [records, replay] = handlers.records.mock.calls[0]!
    expect(replay).toBe(true)
    expect(records[0]).toMatchObject({ epoch: 1, seq: 2, recvTs: 1002, envelope: { stream: 's1', body: { seq: 2 } } })
    expect(handlers.caughtUp).toHaveBeenCalled()
    expect(handlers.delta).toHaveBeenCalledWith({ text: 'hi' })
    expect(handlers.snapshotRequired).toHaveBeenCalledWith('gap', { epoch: 2, seq: 1 })
    expect(handlers.ended).not.toHaveBeenCalled()
    expect(connection.opened[0]!.server.received.at(-1)!.header.t).toBe('unsubscribe')

    client.subscribe('b1', { epoch: 0, seq: 0 }, { records: () => {} }, { lane: 'bot' })
    expect(connection.opened[1]!.label).toBe('mousse.botsub')
  })

  it('ends a subscription on an error message', async () => {
    const { client } = make((stream) => stream.send({ t: 'error', error: { code: 'stream_unknown' } }))
    const ended = vi.fn()
    client.subscribe('s1', { epoch: 0, seq: 0 }, { records: () => {}, ended })
    await flush()
    expect(ended.mock.calls[0]![0]).toMatchObject({ code: 'stream_unknown' })
  })

  it('reads a snapshot by subscribing first, then snapshot.get when the computer asks for it', async () => {
    const seen: string[] = []
    const { client } = make((stream, message) => {
      seen.push(message.header.t as string)
      // The desktop's EngineHost refuses anything but `subscribe` first on mousse.sub.
      if (seen.length === 1 && message.header.t !== 'subscribe') throw new Error('bad_request')
      if (message.header.t === 'subscribe') {
        expect(message.header).toMatchObject({ stream: 's1', after: { epoch: 1, seq: 0 } })
        stream.send({ t: 'snapshotRequired', head: { epoch: 1, seq: 2 } })
      }
      if (message.header.t !== 'snapshot.get') return
      const a = record('s1', 1)
      const b = record('s1', 2)
      stream.send({ t: 'snapshot', target: { epoch: 1, seq: 2 }, done: false, records: [a.row] }, a.parts)
      stream.send({ t: 'snapshot', target: { epoch: 1, seq: 2 }, records: [b.row], done: true }, b.parts)
    })
    const snapshot = await client.snapshot('s1')
    expect(seen.slice(0, 2)).toEqual(['subscribe', 'snapshot.get'])
    expect(snapshot.target).toEqual({ epoch: 1, seq: 2 })
    expect(snapshot.records.map((r) => r.seq)).toEqual([1, 2])
  })

  it('reads a snapshot from the replay when the computer keeps the whole stream', async () => {
    const seen: string[] = []
    const { client } = make((stream, message) => {
      seen.push(message.header.t as string)
      if (message.header.t !== 'subscribe') return
      const a = record('s1', 1)
      const b = record('s1', 2)
      stream.send({ t: 'subscribed', head: { epoch: 1, seq: 2 }, replayThrough: 2 })
      stream.send({ t: 'records', records: [a.row] }, a.parts)
      stream.send({ t: 'records', records: [b.row] }, b.parts)
      stream.send({ t: 'caughtUp' })
    })
    const snapshot = await client.snapshot('s1')
    expect(seen).not.toContain('snapshot.get')
    expect(snapshot.target).toEqual({ epoch: 1, seq: 2 })
    expect(snapshot.records.map((r) => r.seq)).toEqual([1, 2])
  })

  it('fails a snapshot with the reason the computer ends the sub stream with', async () => {
    const { client } = make((stream, message) => {
      if (message.header.t !== 'subscribe') return
      stream.send({ t: 'end', error: { code: 'forbidden', reason: 'setting_off' } })
      stream.fin()
    })
    await expect(client.snapshot('s1')).rejects.toMatchObject({ code: 'forbidden', reason: 'setting_off', message: 'forbidden (setting_off)' })
  })

  it('names the reset reason when a stream ends without an answer', async () => {
    const { client } = make((stream) => stream.reset('internal'))
    await expect(client.rpc('threads.list', {})).rejects.toMatchObject({ code: 'peer_offline', message: 'peer_offline (stream ended: internal)' })
  })

  it('keeps a removal final instead of reading it as the computer being offline', async () => {
    const { client } = make((stream) => stream.reset('removed'))
    await expect(client.rpc('threads.list', {})).rejects.toMatchObject({ code: 'revoked', reason: 'removed' })
  })

  it('reads a stream the computer keeps refusing for room as busy, whichever way the pipe names it', async () => {
    vi.useFakeTimers()
    try {
      for (const reason of ['refused', 'refused_stream', 'RefusedStream']) {
        const { connection, client } = make((stream) => stream.reset(reason))
        const call = client.rpc('threads.list', {}, { deadlineMs: 60_000 })
        const result = expect(call).rejects.toMatchObject({ code: 'rate_limited' })
        await vi.advanceTimersByTimeAsync(ENGINE_LIMITS.busyRetryMs + 1_000)
        await result
        // Tried again quietly, the waits growing to a second: about 30 tries in 30 seconds, not hundreds.
        expect(connection.opened.length).toBeGreaterThan(20)
        expect(connection.opened.length).toBeLessThan(40)
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens a refused stream again after a short wait and answers once there is room', async () => {
    vi.useFakeTimers()
    try {
      let refusals = 3
      const { connection, client } = make((stream, message) => {
        if (refusals > 0) {
          refusals--
          return stream.reset('refused')
        }
        stream.send({ t: 'result', id: message.header.id, result: 'ok' })
      })
      const call = client.rpc('threads.list', {})
      await vi.advanceTimersByTimeAsync(50 + 100 + 200)
      expect(await call).toBe('ok')
      expect(connection.opened).toHaveLength(4)
      // The same call each time, under its one id.
      const ids = connection.opened.map((open) => open.server.received[0]!.header.id)
      expect(new Set(ids).size).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops retrying a refused stream within the call deadline, and on cancel', async () => {
    vi.useFakeTimers()
    try {
      const { connection, client } = make((stream) => stream.reset('refused'))
      const short = client.rpc('threads.list', {}, { deadlineMs: 2_000 })
      const busy = expect(short).rejects.toMatchObject({ code: 'rate_limited' })
      await vi.advanceTimersByTimeAsync(2_100)
      await busy
      const controller = new AbortController()
      const call = client.rpc('threads.list', {}, { signal: controller.signal })
      const cancelled = expect(call).rejects.toMatchObject({ code: 'cancelled' })
      await vi.advanceTimersByTimeAsync(100)
      controller.abort()
      await cancelled
      const opens = connection.opened.length
      await vi.advanceTimersByTimeAsync(5_000)
      expect(connection.opened.length).toBe(opens)
    } finally {
      vi.useRealTimers()
    }
  })

  it('counts the quiet retries from the refusal, so a refusal that comes late still gets them', async () => {
    vi.useFakeTimers()
    try {
      let first = true
      const { client } = make((stream, message) => {
        if (first) {
          first = false
          setTimeout(() => stream.reset('refused'), 35_000)
          return
        }
        stream.send({ t: 'result', id: message.header.id, result: 'ok' })
      })
      const call = client.rpc('threads.list', {}, { deadlineMs: 60_000 })
      await vi.advanceTimersByTimeAsync(35_100)
      expect(await call).toBe('ok')
    } finally {
      vi.useRealTimers()
    }
  })

  it('says busy at once when no retry fits before the call deadline, opening nothing more', async () => {
    vi.useFakeTimers()
    try {
      const { connection, client } = make((stream) => setTimeout(() => stream.reset('refused'), 980))
      const call = client.rpc('threads.list', {}, { deadlineMs: 1_000 })
      const busy = expect(call).rejects.toMatchObject({ code: 'rate_limited' })
      await vi.advanceTimersByTimeAsync(990)
      await busy
      expect(connection.opened).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not retry a stream that ended after the computer answered on it', async () => {
    const { connection, client } = make((stream) => {
      stream.send({ t: 'progress', data: 1 })
      stream.reset('refused')
    })
    await expect(client.rpc('threads.list', {})).rejects.toMatchObject({ code: 'rate_limited' })
    expect(connection.opened).toHaveLength(1)
  })

  it('reads an empty stream as an empty snapshot', async () => {
    const { client } = make((stream, message) => {
      if (message.header.t === 'subscribe') stream.send({ t: 'subscribed', head: { epoch: 1, seq: 0 }, replayThrough: 0 })
    })
    expect(await client.snapshot('s1')).toEqual({ target: { epoch: 1, seq: 0 }, records: [] })
  })

  it('puts staged bytes on the bulk lane in chunks and commits', async () => {
    const { connection, client } = make((stream, message) => {
      if (message.header.t === 'stage.put') stream.send({ t: 'held', received: 10 })
      if (message.header.t === 'commit') stream.send({ t: 'stored', received: 10 + 100_000 })
    })
    const held = vi.fn()
    const bytes = new Uint8Array(100_000).fill(7)
    expect(await client.putStaged('stg1', 10, bytes, { onHeld: held })).toBe(100_010)
    const opened = connection.opened[0]!
    expect(opened.label).toBe('mousse.put')
    expect(opened.priority).toBe(PIPE_PRIORITY.BULK)
    const types = opened.server.received.map((m) => m.header.t)
    expect(types[0]).toBe('stage.put')
    expect(opened.server.received[0]!.header).toMatchObject({ stage: 'stg1', offset: 10, bytes: 100_000 })
    expect(types.at(-1)).toBe('commit')
    const sent = opened.server.received.filter((m) => m.header.t === 'bytes').reduce((n, m) => n + m.parts[0]!.byteLength, 0)
    expect(sent).toBe(100_000)
    expect(held).toHaveBeenCalledWith(10)
  })

  it('reads an upload on only as fast as the native side takes it, waiting after each sendAheadBytes', async () => {
    const bytes = new Uint8Array(3 * ENGINE_LIMITS.sendAheadBytes + 1000).fill(7)
    const { connection, client } = make((stream, message) => {
      if (message.header.t === 'commit') stream.send({ t: 'stored', received: bytes.byteLength })
    })
    // The native side says it has read what was written only when the test lets it.
    const waits: Array<() => void> = []
    const open = connection.open.bind(connection)
    connection.open = (label, options) => Object.assign(open(label, options), { drained: () => new Promise<void>((go) => waits.push(go)) })
    const sent = () =>
      connection.opened[0]!.server.received.filter((m) => m.header.t === 'bytes').reduce((n, m) => n + m.parts[0]!.byteLength, 0)
    const turn = () => new Promise((resolve) => setTimeout(resolve, 0))

    let done = false
    const put = client.putStaged('stg1', 0, bytes).finally(() => (done = true))
    await turn()
    expect(waits).toHaveLength(1)
    const first = sent()
    expect(first).toBeGreaterThan(0)
    expect(first).toBeLessThanOrEqual(ENGINE_LIMITS.sendAheadBytes + ENGINE_LIMITS.blobChunkBytes)
    // Nothing more is written while the native side has not read it.
    await turn()
    expect(sent()).toBe(first)
    expect(done).toBe(false)

    while (!done) {
      waits.at(-1)!()
      await turn()
    }
    expect(await put).toBe(bytes.byteLength)
    expect(sent()).toBe(bytes.byteLength)
    expect(waits.length).toBeGreaterThanOrEqual(2)
  })

  it('keeps reading a blob while bytes keep coming, and gives up after a minute with none', async () => {
    vi.useFakeTimers()
    try {
      let server: ServerStream | undefined
      const { client } = make((stream) => {
        server = stream
        stream.send({ t: 'blob', bytes: 3 })
      })
      // A large stored result on a slow link: bytes keep coming for longer than a minute in all.
      const read = client.getBlob('s', 'b')
      await vi.advanceTimersByTimeAsync(50_000)
      server!.send({ t: 'bytes' }, [new Uint8Array([1])])
      await vi.advanceTimersByTimeAsync(50_000)
      server!.send({ t: 'bytes' }, [new Uint8Array([2, 3])])
      await vi.advanceTimersByTimeAsync(50_000)
      server!.send({ t: 'done' })
      expect([...(await read)]).toEqual([1, 2, 3])
      const stalled = expect(client.getBlob('s', 'b')).rejects.toMatchObject({ code: 'deadline_exceeded' })
      await vi.advanceTimersByTimeAsync(61_000)
      await stalled
    } finally {
      vi.useRealTimers()
    }
  })

  it('counts a slow message\'s pieces as progress, so a read stalls only with no bytes at all', async () => {
    vi.useFakeTimers()
    try {
      let server: ServerStream | undefined
      const { client } = make((stream) => {
        server = stream
        stream.send({ t: 'blob', bytes: 4 })
      })
      const read = client.getBlob('s', 'b')
      // One message whose pieces arrive over 75 s: never a minute without bytes.
      const message = encodeMessage({ t: 'bytes' }, [new Uint8Array([1, 2, 3, 4])])
      const cuts = [0, 3, 7, 11, message.length]
      for (let index = 0; index < cuts.length - 1; index++) {
        await vi.advanceTimersByTimeAsync(index === 0 ? 20_000 : 19_000)
        server!.sendBytes(message.subarray(cuts[index], cuts[index + 1]))
      }
      await vi.advanceTimersByTimeAsync(1)
      server!.send({ t: 'done' })
      expect([...(await read)]).toEqual([1, 2, 3, 4])
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives up on a staged upload whose answer trickles in a piece at a time, a minute after the last whole message', async () => {
    vi.useFakeTimers()
    try {
      let server: ServerStream | undefined
      const { client } = make((stream, message) => {
        if (message.header.t === 'stage.put') server = stream
      })
      const put = expect(client.putStaged('stg1', 0, new Uint8Array([1]))).rejects.toMatchObject({ code: 'deadline_exceeded' })
      // An answer whose pieces keep coming, never making a whole message: only a blob read, which has its own total
      // budget, counts those pieces as progress.
      const answer = encodeMessage({ t: 'stored', bytes: 1 })
      for (let at = 0; at < 4; at++) {
        await vi.advanceTimersByTimeAsync(20_000)
        server?.sendBytes(answer.subarray(at, at + 1))
      }
      await put
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuses a blob larger than the computer serves, or one that sends more than it said', async () => {
    const big = make((stream) => stream.send({ t: 'blob', bytes: ENGINE_LIMITS.maxBlobBytes + 1 }))
    await expect(big.client.getBlob('s', 'b')).rejects.toMatchObject({ code: 'bad_request' })
    const over = make((stream) => {
      stream.send({ t: 'blob', bytes: 2 })
      stream.send({ t: 'bytes' }, [new Uint8Array([1, 2, 3])])
      stream.send({ t: 'done' })
    })
    await expect(over.client.getBlob('s', 'b')).rejects.toMatchObject({ code: 'bad_request' })
    expect(over.connection.opened[0]!.server.resetReason).toBe('bad_request')
  })

  it('ends a blob read after ten minutes in all, however slowly bytes keep coming', async () => {
    vi.useFakeTimers()
    try {
      let server: ServerStream | undefined
      const { client } = make((stream) => {
        server = stream
        stream.send({ t: 'blob', bytes: 1000 })
      })
      const read = expect(client.getBlob('s', 'b')).rejects.toMatchObject({ code: 'deadline_exceeded' })
      for (let second = 0; second < 660; second += 50) {
        await vi.advanceTimersByTimeAsync(50_000)
        server?.send({ t: 'bytes' }, [new Uint8Array([1])])
      }
      await read
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads a blob over mousse.blob', async () => {
    const { connection, client } = make((stream) => {
      stream.send({ t: 'blob', bytes: 3 })
      stream.send({ t: 'bytes' }, [new Uint8Array([1, 2])])
      stream.send({ t: 'bytes' }, [new Uint8Array([3])])
      stream.send({ t: 'done' })
    })
    expect([...(await client.getBlob('s', 'b'))]).toEqual([1, 2, 3])
    expect(connection.opened[0]!.label).toBe('mousse.blob')
  })
})
