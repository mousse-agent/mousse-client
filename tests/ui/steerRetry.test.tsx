import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SteerNotReadyError, type ComputerSession, type SessionState } from '../../src/connection/types'
import { retrySteer, STEER_RETRY_MS, stopSteer, useSteersWaiting } from '../../src/ui/lib/steerRetry'
import { useThreadQueue, type QueueThread } from '../../src/ui/hooks/useThreadQueue'
import { currentToasts, resetToasts } from '../../src/ui/toast/toastStore'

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
    act(() => { void stopSteer('node', 't4', 'q4') })
    expect(result.current.has('q4')).toBe(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(STEER_RETRY_MS) })
    expect(session.steerQueued).toHaveBeenCalledTimes(1)
  })

  it('lets an older retry that lost the message change nothing for the one that took it over', async () => {
    const session = sessionWith(() => 'open', async () => { throw new SteerNotReadyError() })
    const { result } = renderHook(() => useSteersWaiting('node', 't5'))
    act(() => retrySteer(session, 't5', 'q5'))
    act(() => { void stopSteer('node', 't5', 'q5') })
    // Removing failed, and Send now starts a new retry while the old one still sleeps.
    act(() => retrySteer(session, 't5', 'q5'))
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(result.current.has('q5')).toBe(true)
    expect(session.steerQueued).toHaveBeenCalledTimes(1)
    act(() => { void stopSteer('node', 't5', 'q5') })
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
    const viewed = { items: [], takesSteer: false, queue: [item] }
    const { result } = renderHook(() => useThreadQueue(session, 't3', true, null, viewed))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    act(() => result.current.steer('q3'))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(result.current.steersWaiting?.has('q3')).toBe(true)
    act(() => result.current.steer('q3'))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(steerQueued).toHaveBeenCalledTimes(1)
  })
})

describe('removing a queued message the phone is moving into the reply', () => {
  it('lets a promote already on its way decide first, and removes nothing it took into the reply', async () => {
    resetToasts()
    const item = { id: 'q6', content: 'Later', imageCount: 0, enqueuedAt: 1, intent: 'normal', state: 'pending' }
    let wentIn: () => void = () => undefined
    const steerQueued = vi.fn()
      .mockRejectedValueOnce(new SteerNotReadyError())
      .mockImplementationOnce(() => new Promise<void>((resolve) => { wentIn = resolve }))
    const removeQueued = vi.fn(async () => undefined)
    const session = { nodeId: 'node', state: () => 'open', listQueue: vi.fn(async () => [item]), steerQueued, removeQueued } as unknown as ComputerSession
    const viewed = { items: [], takesSteer: false, queue: [item] }
    const { result } = renderHook(() => useThreadQueue(session, 't6', true, null, viewed))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    act(() => result.current.steer('q6'))
    // The retry's promote is on its way when the person removes the message.
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(steerQueued).toHaveBeenCalledTimes(2)
    act(() => result.current.remove('q6'))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(removeQueued).not.toHaveBeenCalled()
    await act(async () => { wentIn(); await vi.advanceTimersByTimeAsync(0) })
    expect(removeQueued).not.toHaveBeenCalled()
    expect(currentToasts().map((toast) => toast.message)).toEqual(['It had already gone into the reply.'])
  })
})

describe('removing a waiting message, then opening another thread', () => {
  function setup() {
    const itemA = { id: 'qa', content: 'From A', imageCount: 0, enqueuedAt: 1, intent: 'normal', state: 'pending' }
    const itemB = { id: 'qb', content: 'From B', imageCount: 0, enqueuedAt: 2, intent: 'normal', state: 'pending' }
    let settle: { resolve: () => void, reject: (cause: unknown) => void } = { resolve: () => undefined, reject: () => undefined }
    const steerQueued = vi.fn()
      .mockRejectedValueOnce(new SteerNotReadyError())
      .mockImplementationOnce(() => new Promise<void>((resolve, reject) => { settle = { resolve, reject } }))
    const removeQueued = vi.fn(async () => undefined)
    const queues: Record<string, QueueThread> = { ta: { items: [], takesSteer: false, queue: [itemA] }, tb: { items: [], takesSteer: false, queue: [itemB] } }
    const listQueue = vi.fn(async (threadId: string) => queues[threadId]!.queue)
    const session = { nodeId: 'node', state: () => 'open', listQueue, steerQueued, removeQueued } as unknown as ComputerSession
    const hook = renderHook(({ threadId }) => useThreadQueue(session, threadId, true, null, queues[threadId]), { initialProps: { threadId: 'ta' } })
    return { hook, removeQueued, settle: () => settle }
  }

  async function removeThenSwitch({ hook }: ReturnType<typeof setup>) {
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    act(() => hook.result.current.steer('qa'))
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    act(() => hook.result.current.remove('qa'))
    hook.rerender({ threadId: 'tb' })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(hook.result.current.items.map((item) => item.id)).toEqual(['qb'])
  }

  it('still removes it from the first thread, and the second keeps its own queue', async () => {
    const setupResult = setup()
    await removeThenSwitch(setupResult)
    await act(async () => { setupResult.settle().reject(new SteerNotReadyError()); await vi.advanceTimersByTimeAsync(0) })
    expect(setupResult.removeQueued).toHaveBeenCalledWith('ta', 'qa')
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(setupResult.hook.result.current.items.map((item) => item.id)).toEqual(['qb'])
  })

  it('keeps the second thread\'s queue when the message had already gone into the first reply', async () => {
    resetToasts()
    const setupResult = setup()
    await removeThenSwitch(setupResult)
    await act(async () => { setupResult.settle().resolve(); await vi.advanceTimersByTimeAsync(0) })
    expect(setupResult.removeQueued).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(setupResult.hook.result.current.items.map((item) => item.id)).toEqual(['qb'])
  })
})
