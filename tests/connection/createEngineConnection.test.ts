import { afterEach, describe, expect, it, vi } from 'vitest'
import { ForegroundGate, waitForPeerConnection } from '../../src/connection/createEngineConnection'
import type { LoopbackPipeClient } from '../../src/net/engine'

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
