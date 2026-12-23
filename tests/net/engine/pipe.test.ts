import { describe, expect, it, vi } from 'vitest'
import { PIPE_CONN_STATE, PIPE_OP, PIPE_PATH_KIND, PIPE_PRIORITY, type PeerConnectionState } from '../../../src/net/engine/contract'
import { decodePipeFrame, encodePipeFrame, LoopbackPipeClient, type PipeFrame, type PipeSocket } from '../../../src/net/engine/pipe'
import { EngineClient } from '../../../src/net/engine/client'
import { encodeMessage, MessageReader } from '../../../src/net/engine/frame'

class FakeSocket implements PipeSocket {
  binaryType = 'blob'
  readyState = 0
  sent: PipeFrame[] = []
  onopen: ((event: unknown) => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  constructor(readonly url: string) {}
  send(data: Uint8Array): void {
    this.sent.push(decodePipeFrame(data))
  }
  close(): void {
    this.readyState = 3
    this.onclose?.({ code: 1000, reason: 'closed' })
  }
  accept(): void {
    this.readyState = 1
    this.onopen?.({})
  }
  push(frame: PipeFrame): void {
    const bytes = encodePipeFrame(frame)
    this.onmessage?.({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) })
  }
}

const peer: PeerConnectionState = {
  identity: 'peer-a', name: 'Studio', generation: '1', state: 'connected',
  reason: null, path: 'relay', routes: [], appReady: true, deadline: 200,
  candidate: null, companion: null,
}

async function setup(first?: PeerConnectionState) {
  let socket!: FakeSocket
  const pipe = new LoopbackPipeClient(
    { url: 'ws://127.0.0.1:4000/bytes', token: 'ab'.repeat(32), port: 4000 },
    { supervise: !!first, webSocketFactory: (url) => (socket = new FakeSocket(url)) },
  )
  const connecting = pipe.connect()
  socket.accept()
  if (first) socket.push({ op: PIPE_OP.PEER_SNAPSHOT, snapshot: { revision: 1, computers: [first] } })
  await connecting
  return { pipe, socket }
}

const connected = (connId: string, path: number = PIPE_PATH_KIND.DIRECT): PipeFrame => ({
  op: PIPE_OP.CONN_STATE,
  state: PIPE_CONN_STATE.CONNECTED,
  path: path as 0 | 1 | 2,
  peer: 'peer-a',
  connId,
})

describe('pipe frames', () => {
  it('round-trips all eight v1 opcodes', () => {
    const frames: PipeFrame[] = [
      { op: PIPE_OP.OPEN_STREAM, streamId: 7, priority: PIPE_PRIORITY.BULK, peer: 'péer', label: 'mousse.put' },
      { op: PIPE_OP.STREAM_DATA, streamId: 0xfffffffe, data: new Uint8Array([1, 2, 3]) },
      { op: PIPE_OP.STREAM_FIN, streamId: 9 },
      { op: PIPE_OP.STREAM_RESET, streamId: 9, reason: 'cancelled' },
      { op: PIPE_OP.STREAM_OPENED, streamId: 9, ok: false, error: 'refused' },
      { op: PIPE_OP.CONN_STATE, state: PIPE_CONN_STATE.CONNECTING, path: PIPE_PATH_KIND.RELAY, peer: 'p', connId: 'c' },
      { op: PIPE_OP.PING, seq: 2n ** 63n + 5n },
      { op: PIPE_OP.PONG, seq: 1n },
    ]
    for (const frame of frames) expect(decodePipeFrame(encodePipeFrame(frame))).toEqual(frame)
  })

  it('lays out OPEN_STREAM big-endian as the contract says', () => {
    const bytes = encodePipeFrame({ op: PIPE_OP.OPEN_STREAM, streamId: 0x01020304, priority: 1, peer: 'ab', label: 'x' })
    expect([...bytes]).toEqual([1, 1, 1, 2, 3, 4, 1, 0, 2, 97, 98, 0, 1, 120])
  })

  it('rejects unknown versions, ops and truncated frames', () => {
    expect(() => decodePipeFrame(new Uint8Array([2, 1]))).toThrow()
    expect(() => decodePipeFrame(new Uint8Array([1, 0x42]))).toThrow()
    expect(() => decodePipeFrame(new Uint8Array([1, PIPE_OP.STREAM_FIN, 0, 0]))).toThrow()
    expect(() => decodePipeFrame(new Uint8Array([1, PIPE_OP.STREAM_FIN, 0, 0, 0, 1, 9]))).toThrow()
  })
})

describe('engine message frames', () => {
  it('round-trips a header with parts across any chunking', () => {
    const bytes = encodeMessage({ t: 'records', n: 1 }, [new Uint8Array([1, 2]), new Uint8Array([3])])
    const reader = new MessageReader()
    const out = [...bytes].flatMap((byte) => reader.push(new Uint8Array([byte])))
    expect(out).toEqual([{ header: { t: 'records', n: 1 }, parts: [new Uint8Array([1, 2]), new Uint8Array([3])] }])
  })
  it('refuses oversized messages', () => {
    expect(() => encodeMessage({ t: 'x' }, [new Uint8Array(70_000)])).toThrow()
  })
})

describe('LoopbackPipeClient', () => {
  it('sends HELLO again after a failed session closes without a new native snapshot', async () => {
    const { pipe, socket } = await setup(peer)
    for (const streamId of [1, 2]) {
      const client = new EngineClient(pipe.connectionAt(peer.identity, '1'))
      const hello = client.hello('Phone')
      const failed = expect(hello).rejects.toThrow()
      await vi.waitFor(() => expect(socket.sent).toContainEqual(expect.objectContaining({
        op: PIPE_OP.OPEN_STREAM_AT, streamId, generation: '1', label: 'mousse.hello',
      })))
      socket.push({ op: PIPE_OP.STREAM_OPENED, streamId, ok: true, error: '' })
      await vi.waitFor(() => expect(socket.sent).toContainEqual(expect.objectContaining({
        op: PIPE_OP.STREAM_DATA, streamId,
      })))
      socket.push({ op: PIPE_OP.STREAM_RESET, streamId, reason: 'path_replaced' })
      await failed
      client.close()
      expect(client.connection.isOpen()).toBe(false)
    }
    pipe.close()
  })

  it('keeps the old generation when a candidate is discarded and binds opens to the committed generation', async () => {
    const { pipe, socket } = await setup(peer)
    expect(socket.sent[0]).toEqual({ op: PIPE_OP.WATCH_PEERS })
    const snapshot = (revision: number, state: PeerConnectionState) =>
      socket.push({ op: PIPE_OP.PEER_SNAPSHOT, snapshot: { revision, computers: [state] } })
    const old = pipe.connectionAt(peer.identity, '1')
    snapshot(2, { ...peer, candidate: '2' })
    const candidate = pipe.candidate(peer.identity, '2')
    candidate.open('mousse.hello')
    expect(socket.sent.at(-1)).toMatchObject({ op: PIPE_OP.OPEN_STREAM_AT, generation: '2', label: 'mousse.hello' })
    candidate.markAppReady?.()
    const ready = socket.sent.at(-1)
    expect(ready?.op).toBe(PIPE_OP.CONTROL)
    if (ready?.op === PIPE_OP.CONTROL) {
      expect(JSON.parse(ready.command)).toEqual({ op: 'ready', identity: peer.identity, generation: '2' })
    }
    snapshot(3, peer)
    expect(old.isOpen()).toBe(true)
    expect(pipe.connectionAt(peer.identity, '1')).toBe(old)
    old.open('mousse.rpc')
    expect(socket.sent.at(-1)).toMatchObject({ op: PIPE_OP.OPEN_STREAM_AT, generation: '1' })
    snapshot(4, { ...peer, generation: '3', path: 'quic' })
    expect(old.isOpen()).toBe(false)
    expect(() => pipe.connectionAt(peer.identity, '1')).toThrow()
    pipe.connectionAt(peer.identity, '3').open('mousse.rpc')
    expect(socket.sent.at(-1)).toMatchObject({ op: PIPE_OP.OPEN_STREAM_AT, generation: '3' })
    pipe.close()
  })

  it('appends the token and uses arraybuffer', async () => {
    const { socket } = await setup()
    expect(socket.url).toBe(`ws://127.0.0.1:4000/bytes?t=${'ab'.repeat(32)}`)
    expect(socket.binaryType).toBe('arraybuffer')
  })

  it('opens a stream, queues writes until STREAM_OPENED, and delivers data, FIN and reset', async () => {
    const { pipe, socket } = await setup()
    socket.push(connected('c1'))
    const connection = pipe.connection('peer-a')!
    const stream = connection.open('mousse.rpc')
    const data: number[][] = []
    const ends: Array<string | undefined> = []
    stream.onData((bytes) => data.push([...bytes]))
    stream.onEnd((reason) => ends.push(reason))
    stream.write(new Uint8Array([5]))
    expect(socket.sent).toEqual([{ op: PIPE_OP.OPEN_STREAM, streamId: 1, priority: 0, peer: 'peer-a', label: 'mousse.rpc' }])
    socket.push({ op: PIPE_OP.STREAM_OPENED, streamId: 1, ok: true, error: '' })
    await stream.ready!()
    expect(socket.sent[1]).toEqual({ op: PIPE_OP.STREAM_DATA, streamId: 1, data: new Uint8Array([5]) })
    socket.push({ op: PIPE_OP.STREAM_DATA, streamId: 1, data: new Uint8Array([9, 8]) })
    socket.push({ op: PIPE_OP.STREAM_FIN, streamId: 1 })
    stream.end()
    expect(data).toEqual([[9, 8]])
    expect(ends).toEqual([undefined])
    expect(socket.sent[2]).toEqual({ op: PIPE_OP.STREAM_FIN, streamId: 1 })

    const second = connection.open('mousse.put', { priority: PIPE_PRIORITY.BULK })
    const secondEnds: Array<string | undefined> = []
    second.onEnd((reason) => secondEnds.push(reason))
    socket.push({ op: PIPE_OP.STREAM_OPENED, streamId: 2, ok: true, error: '' })
    socket.push({ op: PIPE_OP.STREAM_RESET, streamId: 2, reason: 'too_large' })
    expect(secondEnds).toEqual(['too_large'])
    expect(() => second.write(new Uint8Array([1]))).toThrow()
  })

  it('fails a refused open', async () => {
    const { pipe, socket } = await setup()
    socket.push(connected('c1'))
    const stream = pipe.connection('peer-a')!.open('mousse.sub')
    const ends: Array<string | undefined> = []
    stream.onEnd((reason) => ends.push(reason))
    socket.push({ op: PIPE_OP.STREAM_OPENED, streamId: 1, ok: false, error: 'refused_stream' })
    await expect(stream.ready!()).rejects.toMatchObject({ message: 'The other device is offline.', reason: 'refused_stream' })
    expect(ends).toEqual(['refused_stream'])
  })

  it('keeps the connection and its open streams through a path switch', async () => {
    const { pipe, socket } = await setup()
    const events: unknown[] = []
    pipe.onConnState((event) => events.push(event))
    socket.push(connected('c1', PIPE_PATH_KIND.RELAY))
    const first = pipe.connection('peer-a')!
    const closed: string[] = []
    first.onClose((reason) => closed.push(reason))
    const stream = first.open('mousse.sub')
    const ends: Array<string | undefined> = []
    stream.onEnd((reason) => ends.push(reason))
    socket.push({ op: PIPE_OP.STREAM_OPENED, streamId: 1, ok: true, error: '' })
    socket.push(connected('c2', PIPE_PATH_KIND.DIRECT))
    // The same connection, now on the new path: nothing closed, the open stream carries on.
    expect(pipe.connection('peer-a')).toBe(first)
    expect(first.id).toBe('c2')
    expect(first.isOpen()).toBe(true)
    expect(closed).toEqual([])
    expect(ends).toEqual([])
    stream.write(new Uint8Array([7]))
    expect(socket.sent.at(-1)).toMatchObject({ op: PIPE_OP.STREAM_DATA, streamId: 1 })
    // New streams go out as before (the engine opens them on its current path).
    first.open('mousse.rpc')
    expect(socket.sent.at(-1)).toMatchObject({ op: PIPE_OP.OPEN_STREAM, peer: 'peer-a', label: 'mousse.rpc' })
    // The old path ending later resets only its own streams.
    socket.push({ op: PIPE_OP.STREAM_RESET, streamId: 1, reason: 'path_replaced' })
    expect(ends).toEqual(['path_replaced'])
    expect(first.isOpen()).toBe(true)
    // Going offline still closes it.
    socket.push({ op: PIPE_OP.CONN_STATE, state: PIPE_CONN_STATE.OFFLINE, path: 0, peer: 'peer-a', connId: '' })
    expect(pipe.connection('peer-a')).toBeUndefined()
    expect(first.isOpen()).toBe(false)
    expect(closed).toEqual(['offline'])
    expect(events).toHaveLength(3)
    expect(pipe.connState('peer-a')?.state).toBe(PIPE_CONN_STATE.OFFLINE)
  })

  it('hands out a fresh connection after the app closed its use of one the engine still has', async () => {
    const { pipe, socket } = await setup()
    socket.push(connected('c1'))
    const first = pipe.connection('peer-a')!
    first.close('closed')
    expect(first.isOpen()).toBe(false)
    const again = pipe.connection('peer-a')!
    expect(again).not.toBe(first)
    expect(again.isOpen()).toBe(true)
    again.open('mousse.sub')
    expect(socket.sent.at(-1)).toMatchObject({ op: PIPE_OP.OPEN_STREAM, peer: 'peer-a', label: 'mousse.sub' })
    socket.push({ op: PIPE_OP.CONN_STATE, state: PIPE_CONN_STATE.OFFLINE, path: 0, peer: 'peer-a', connId: '' })
    expect(pipe.connection('peer-a')).toBeUndefined()
  })

  it('answers PING and measures its own', async () => {
    const { pipe, socket } = await setup()
    socket.push({ op: PIPE_OP.PING, seq: 42n })
    expect(socket.sent.at(-1)).toEqual({ op: PIPE_OP.PONG, seq: 42n })
    const rtt = pipe.ping()
    const sent = socket.sent.at(-1) as { seq: bigint }
    socket.push({ op: PIPE_OP.PONG, seq: sent.seq })
    expect(await rtt).toBeGreaterThanOrEqual(0)
  })

  it('says a stream is drained only once the native side answers a ping sent after its writes, or the pipe closes', async () => {
    const { pipe, socket } = await setup()
    socket.push(connected('c1'))
    const stream = pipe.connection('peer-a')!.open('mousse.put', { priority: PIPE_PRIORITY.BULK })
    socket.push({ op: PIPE_OP.STREAM_OPENED, streamId: 1, ok: true, error: '' })
    await stream.ready!()
    stream.write(new Uint8Array([1, 2, 3]))
    let drained = false
    void stream.drained!().then(() => (drained = true))
    // The ping goes after the data: the native side reads it only once it has read the data.
    expect(socket.sent.slice(-2).map((frame) => frame.op)).toEqual([PIPE_OP.STREAM_DATA, PIPE_OP.PING])
    const ping = socket.sent.at(-1) as { seq: bigint }
    await Promise.resolve()
    expect(drained).toBe(false)
    // A pong to another ping is not this one.
    socket.push({ op: PIPE_OP.PONG, seq: ping.seq + 100n })
    await Promise.resolve()
    expect(drained).toBe(false)
    socket.push({ op: PIPE_OP.PONG, seq: ping.seq })
    await Promise.resolve()
    expect(drained).toBe(true)

    // A wait never outlives the pipe: closing lets it go, and a closed pipe has nothing to wait for.
    stream.write(new Uint8Array([4]))
    const waiting = stream.drained!()
    socket.close()
    await expect(waiting).resolves.toBeUndefined()
    await expect(pipe.drained()).resolves.toBeUndefined()
  })

  it('tears everything down when the socket closes', async () => {
    const { pipe, socket } = await setup()
    socket.push(connected('c1'))
    const connection = pipe.connection('peer-a')!
    const reasons: string[] = []
    connection.onClose((reason) => reasons.push(reason))
    socket.close()
    expect(reasons).toEqual(['closed'])
    expect(pipe.isOpen()).toBe(false)
    expect(() => connection.open('mousse.rpc')).toThrow()
  })
})

describe('opening the pipe', () => {
  it('is open once the engine listed the computers, and gives up after 3 s when it never does', async () => {
    vi.useFakeTimers()
    try {
      for (const lists of [true, false]) {
        let socket!: FakeSocket
        const pipe = new LoopbackPipeClient(
          { url: 'ws://127.0.0.1:4000/bytes', token: 'ab'.repeat(32), port: 4000 },
          { supervise: true, webSocketFactory: (url) => (socket = new FakeSocket(url)) },
        )
        const done = vi.fn(), failed = vi.fn()
        pipe.connect().then(done, failed)
        socket.accept()
        await vi.advanceTimersByTimeAsync(2_999)
        expect(done).not.toHaveBeenCalled()
        if (lists) socket.push({ op: PIPE_OP.PEER_SNAPSHOT, snapshot: { revision: 1, computers: [] } })
        await vi.advanceTimersByTimeAsync(60_000)
        expect([done, failed].map((fn) => fn.mock.calls.length)).toEqual(lists ? [1, 0] : [0, 1])
        expect(pipe.isOpen()).toBe(lists)
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives up after 3 s when the socket never opens', async () => {
    vi.useFakeTimers()
    try {
      let socket!: FakeSocket
      const pipe = new LoopbackPipeClient(
        { url: 'ws://127.0.0.1:4000/bytes', token: 'ab'.repeat(32), port: 4000 },
        { webSocketFactory: (url) => (socket = new FakeSocket(url)) },
      )
      const connecting = pipe.connect()
      const failed = vi.fn()
      connecting.catch(failed)
      await vi.advanceTimersByTimeAsync(2_999)
      expect(failed).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await expect(connecting).rejects.toThrow('did not open')
      expect(socket.readyState).toBe(3)
      expect(pipe.isOpen()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})
