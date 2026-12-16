import { afterEach, describe, expect, it, vi } from 'vitest'
import { ForegroundGate, HELLO_TRIES, openOverLink, waitForPeerConnection } from '../../src/connection/createEngineConnection'
import type { SpanNote } from '../../src/connection/engineConnection'
import { PIPE_CONN_STATE, type EngineConnection, type LoopbackPipeClient } from '../../src/net/engine'
import { NetError } from '../../src/net/errors'

function quietPipe(): LoopbackPipeClient {
  return {
    connection: () => undefined,
    connState: () => undefined,
    onConnState: () => () => undefined,
    onClose: () => () => undefined,
  } as unknown as LoopbackPipeClient
}

describe('waiting for a computer', () => {
  afterEach(() => vi.useRealTimers())

  it('fails at the 10 s wait, the bound of one engine attempt, when the computer cannot be reached', async () => {
    vi.useFakeTimers()
    const waiting = waitForPeerConnection(quietPipe(), 'peer-a', 10_000)
    const settled = vi.fn()
    waiting.catch(settled)
    await vi.advanceTimersByTimeAsync(9_999)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toHaveBeenCalledOnce()
    await expect(waiting).rejects.toThrow('Could not reach this computer in time.')
  })

  it('runs no clock in the background and starts fresh on return', async () => {
    vi.useFakeTimers()
    const gate = new ForegroundGate()
    const waiting = waitForPeerConnection(quietPipe(), 'peer-a', 10_000, gate)
    const settled = vi.fn()
    waiting.catch(settled)
    await vi.advanceTimersByTimeAsync(3_000)
    gate.set(false)
    // Four minutes away: nothing ends meanwhile.
    await vi.advanceTimersByTimeAsync(240_000)
    expect(settled).not.toHaveBeenCalled()
    gate.set(true)
    // A full, fresh wait on return, not what was left before leaving.
    await vi.advanceTimersByTimeAsync(9_999)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toHaveBeenCalledOnce()
  })

  it('does not start the clock while the app is away', async () => {
    vi.useFakeTimers()
    const gate = new ForegroundGate(false)
    const settled = vi.fn()
    waitForPeerConnection(quietPipe(), 'peer-a', 10_000, gate).catch(settled)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(settled).not.toHaveBeenCalled()
  })
})

// --- Opening a session: the hello ---

class FakeConn {
  closed?: string
  constructor(readonly peer: string) {}
  isOpen(): boolean {
    return this.closed === undefined
  }
  close(reason: string): void {
    this.closed = reason
  }
}

/** A pipe whose engine is connected to `peer-a`: each closed view is replaced by a fresh one, as the real pipe does. */
function connectedPipe(): { pipe: LoopbackPipeClient; views: FakeConn[]; closePipe(): void } {
  const views: FakeConn[] = []
  let open = true
  const pipe = {
    connection: () => {
      const last = views[views.length - 1]
      if (last?.isOpen()) return last
      const fresh = new FakeConn('peer-a')
      views.push(fresh)
      return fresh
    },
    connState: () => undefined,
    onConnState: () => () => undefined,
    onClose: () => () => undefined,
    isOpen: () => open,
  } as unknown as LoopbackPipeClient
  return { pipe, views, closePipe: () => { open = false } }
}

function stages(): { note: SpanNote; seen: Record<string, number> } {
  const seen: Record<string, number> = {}
  return { seen, note: (stage, amount) => { seen[stage] = (seen[stage] ?? 0) + amount } }
}

describe('opening a session over the link', () => {
  afterEach(() => vi.useRealTimers())

  it('says hello again at once on return when the app left during the hello, instead of waiting out its deadline', async () => {
    vi.useFakeTimers()
    const gate = new ForegroundGate()
    const { pipe, views } = connectedPipe()
    const { note, seen } = stages()
    const hellos: number[] = []
    const hello = vi.fn((conn: EngineConnection) => {
      hellos.push(Date.now())
      // The first hello's request went out as the app left: no answer ever comes, only the 10 s deadline.
      if (hello.mock.calls.length === 1) return new Promise<string>((_, reject) => setTimeout(() => reject(new NetError('deadline_exceeded')), 10_000))
      return Promise.resolve(`session on ${(conn as unknown as FakeConn).peer}`)
    })
    const opening = openOverLink({ pipe, identity: 'peer-a', gate, connectWaitMs: 10_000, hello, note, now: () => Date.now() })
    const done = vi.fn()
    void opening.then(done)
    await vi.advanceTimersByTimeAsync(50)
    gate.set(false)
    await vi.advanceTimersByTimeAsync(3_000)
    gate.set(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toHaveBeenCalledWith('session on peer-a')
    expect(hello).toHaveBeenCalledTimes(2)
    // The cut-off hello's stream was given up; the second hello went on a fresh view of the same engine connection.
    expect(views[0]!.closed).toBe('hello_again')
    expect(hellos[1]! - hellos[0]!).toBe(3_050)
    expect(seen).toMatchObject({ tries: 2, away: 3_000 })
  })

  it('says hello again at once when the link drops under it, as when a return finds a stale connection', async () => {
    vi.useFakeTimers()
    const { pipe } = connectedPipe()
    const hello = vi.fn((_: EngineConnection) =>
      hello.mock.calls.length === 1 ? Promise.reject(new NetError('peer_offline', 'peer_offline (stream ended: cancelled)')) : Promise.resolve('ok'),
    )
    const { note, seen } = stages()
    await expect(openOverLink({ pipe, identity: 'peer-a', gate: new ForegroundGate(), connectWaitMs: 10_000, hello, note })).resolves.toBe('ok')
    expect(hello).toHaveBeenCalledTimes(2)
    expect(seen.tries).toBe(2)
  })

  it('retries a hello that ran out of time while the app was away, once it is back', async () => {
    vi.useFakeTimers()
    const gate = new ForegroundGate()
    const { pipe } = connectedPipe()
    const hello = vi.fn((_: EngineConnection) =>
      hello.mock.calls.length === 1
        ? new Promise<string>((_, reject) => setTimeout(() => reject(new NetError('deadline_exceeded')), 10_000))
        : Promise.resolve('ok'),
    )
    const done = vi.fn()
    void openOverLink({ pipe, identity: 'peer-a', gate, connectWaitMs: 10_000, hello }).then(done)
    gate.set(false)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(done).not.toHaveBeenCalled()
    gate.set(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toHaveBeenCalledWith('ok')
  })

  it('ends the open on a deadline run out on screen, a refusal or a removal, without another hello', async () => {
    for (const error of [new NetError('deadline_exceeded'), new NetError('peer_key_mismatch'), new NetError('revoked')]) {
      const { pipe } = connectedPipe()
      const hello = vi.fn(() => Promise.reject(error))
      await expect(openOverLink({ pipe, identity: 'peer-a', gate: new ForegroundGate(), connectWaitMs: 10_000, hello })).rejects.toBe(error)
      expect(hello).toHaveBeenCalledOnce()
    }
  })

  it('fails at once when the engine socket itself closed, as before, for the screen to reconnect', async () => {
    const { pipe, closePipe } = connectedPipe()
    const hello = vi.fn(() => {
      closePipe()
      return Promise.reject(new NetError('peer_offline', 'The local engine pipe closed.'))
    })
    await expect(openOverLink({ pipe, identity: 'peer-a', gate: new ForegroundGate(), connectWaitMs: 10_000, hello })).rejects.toThrow('The local engine pipe closed.')
    expect(hello).toHaveBeenCalledOnce()
  })

  it(`says at most ${HELLO_TRIES} hellos when the link keeps dropping`, async () => {
    const { pipe } = connectedPipe()
    const hello = vi.fn(() => Promise.reject(new NetError('peer_offline')))
    await expect(openOverLink({ pipe, identity: 'peer-a', gate: new ForegroundGate(), connectWaitMs: 10_000, hello })).rejects.toThrow('peer_offline')
    expect(hello).toHaveBeenCalledTimes(HELLO_TRIES)
  })

  it('counts the time the app spent away apart, when the open started in the background', async () => {
    vi.useFakeTimers()
    const gate = new ForegroundGate(false)
    let connected = false
    const listeners = new Set<(event: { peer: string; state: number }) => void>()
    const view = new FakeConn('peer-a')
    const pipe = {
      connection: () => (connected ? view : undefined),
      connState: () => undefined,
      onConnState: (listener: (event: { peer: string; state: number }) => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      onClose: () => () => undefined,
      isOpen: () => true,
    } as unknown as LoopbackPipeClient
    const { note, seen } = stages()
    const opening = openOverLink({ pipe, identity: 'peer-a', gate, connectWaitMs: 10_000, hello: async () => 'ok', note })
    // Five seconds in the background, then the engine connects 120 ms after the return.
    await vi.advanceTimersByTimeAsync(5_000)
    gate.set(true)
    await vi.advanceTimersByTimeAsync(120)
    connected = true
    for (const listener of listeners) listener({ peer: 'peer-a', state: PIPE_CONN_STATE.CONNECTED })
    await expect(opening).resolves.toBe('ok')
    expect(seen).toMatchObject({ away: 5_000, link: 5_120, tries: 1 })
  })
})
