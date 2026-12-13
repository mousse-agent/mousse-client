import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SteerNotReadyError, type ComputerSession, type SessionState } from '../../src/connection/types'
import { retrySteer, STEER_RETRY_MS, stopSteer, useSteersWaiting } from '../../src/ui/lib/steerRetry'
import { useThreadQueue } from '../../src/ui/hooks/useThreadQueue'

function sessionWith(state: () => SessionState, steerQueued: () => Promise<void>) {
  return { nodeId: 'node', state, steerQueued: vi.fn(steerQueued) } as unknown as ComputerSession & { steerQueued: ReturnType<typeof vi.fn> }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('retrySteer', () => {
  it('stops at once when its session closes, and the note goes', async () => {
    let state: SessionState = 'open'
    const session = sessionWith(() => state, async () => { throw new SteerNotReadyError() })
    const { result } = renderHook(() => useSteersWaiting('node', 't1'))
    act(() => retrySteer(session, 't1', 'q1'))
    expect(result.current.has('q1')).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(session.steerQueued).toHaveBeenCalledTimes(1)
    state = 'closed'
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
    expect(result.current.has('q1')).toBe(false)
    expect(session.steerQueued).toHaveBeenCalledTimes(1)
  })

  it('sends no further try once the message is removed', async () => {
    const session = sessionWith(() => 'open', async () => { throw new SteerNotReadyError() })
    const { result } = renderHook(() => useSteersWaiting('node', 't4'))
    act(() => retrySteer(session, 't4', 'q4'))
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(session.steerQueued).toHaveBeenCalledTimes(1)
    act(() => stopSteer('node', 't4', 'q4'))
    expect(result.current.has('q4')).toBe(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(STEER_RETRY_MS) })
    expect(session.steerQueued).toHaveBeenCalledTimes(1)
  })

  it('makes no try once the time is over, even when its timer fires late', async () => {
    const session = sessionWith(() => 'open', async () => { throw new SteerNotReadyError() })
    const { result } = renderHook(() => useSteersWaiting('node', 't2'))
    act(() => retrySteer(session, 't2', 'q2'))
    // The app was in the background: the clock moved past the limit before the first timer ran.
    vi.setSystemTime(Date.now() + STEER_RETRY_MS + 1_000)
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(session.steerQueued).not.toHaveBeenCalled()
    expect(result.current.has('q2')).toBe(false)
  })
})

describe('steering a queued message that waits for the reply', () => {
  it('sends no second promote, from the list or its menu, while the phone already moves it in', async () => {
    const item = { id: 'q3', content: 'Later', imageCount: 0, enqueuedAt: 1, intent: 'normal', state: 'pending' }
    const steerQueued = vi.fn(async () => { throw new SteerNotReadyError() })
    const session = { nodeId: 'node', state: () => 'open', listQueue: vi.fn(async () => [item]), steerQueued } as unknown as ComputerSession
    const { result } = renderHook(() => useThreadQueue(session, 't3', true))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    act(() => result.current.steer('q3'))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(result.current.steersWaiting?.has('q3')).toBe(true)
    act(() => result.current.steer('q3'))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(steerQueued).toHaveBeenCalledTimes(1)
  })
})
