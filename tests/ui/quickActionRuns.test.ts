// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DONE_FEEDBACK_MS, forgetQuickActionRuns, RECOVERY_FEEDBACK_MS, reportLateFailure, runQuickAction, useRunFeedback } from '../../src/ui/lib/quickActionRuns'

// The store behind `useRunFeedback`, read here without React.
vi.mock('react', () => ({ useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read() }))

beforeEach(() => {
  forgetQuickActionRuns()
  vi.useFakeTimers()
})
afterEach(() => vi.useRealTimers())

describe('a late refusal of a quick action', () => {
  it('replaces the done check, with what its run left open', async () => {
    await runQuickAction('node', 'a', async () => undefined)
    expect(useRunFeedback('node')).toEqual({ key: 'a', phase: 'done' })
    reportLateFailure('node', 'a', 'Started “A”, but its message wasn’t sent.', { thread: 't-new' })
    expect(useRunFeedback('node')).toEqual({ key: 'a', phase: 'error', message: 'Started “A”, but its message wasn’t sent.', open: { thread: 't-new' } })
    await vi.advanceTimersByTimeAsync(RECOVERY_FEEDBACK_MS)
    expect(useRunFeedback('node')).toBeNull()
  })

  it('waits for another action’s run to end, then shows', async () => {
    let finish!: () => void
    const running = runQuickAction('node', 'b', () => new Promise<void>((resolve) => { finish = resolve }))
    reportLateFailure('node', 'a', 'The message wasn’t sent.')
    expect(useRunFeedback('node')).toEqual({ key: 'b', phase: 'running' })
    finish()
    await running
    expect(useRunFeedback('node')).toEqual({ key: 'b', phase: 'done' })
    await vi.advanceTimersByTimeAsync(DONE_FEEDBACK_MS)
    expect(useRunFeedback('node')).toEqual({ key: 'a', phase: 'error', message: 'The message wasn’t sent.' })
  })
})
