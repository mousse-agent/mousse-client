import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { ComputerSession, QueuedMessage } from '../../src/connection/types'
import { useThreadQueue } from '../../src/ui/hooks/useThreadQueue'

const waiting = (): QueuedMessage[] => [{ id: 'q1', content: 'Next', imageCount: 0, enqueuedAt: 1, intent: 'queue', state: 'pending' }]

afterEach(() => vi.useRealTimers())

describe('the queue poll while a reply runs', () => {
  it('renders again only when the queue changed', async () => {
    vi.useFakeTimers()
    let listed = waiting()
    const session = { nodeId: 'n1', listQueue: vi.fn(async () => listed.map((item) => ({ ...item }))) } as unknown as ComputerSession
    let renders = 0
    const { result } = renderHook(() => { renders++; return useThreadQueue(session, 't1', true) })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(result.current.items.map((item) => item.id)).toEqual(['q1'])
    const settled = renders
    const calls = vi.mocked(session.listQueue).mock.calls.length
    // Three polls read the same queue (new objects each time): nothing renders.
    await act(async () => { await vi.advanceTimersByTimeAsync(12_000) })
    expect(session.listQueue).toHaveBeenCalledTimes(calls + 3)
    expect(renders).toBe(settled)
    listed = [...waiting(), { ...waiting()[0], id: 'q2' }]
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000) })
    expect(result.current.items.map((item) => item.id)).toEqual(['q1', 'q2'])
  })
})
