// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DONE_FEEDBACK_MS, ERROR_FEEDBACK_MS, forgetQuickActionRuns, QuickActionError, RECOVERY_FEEDBACK_MS, runQuickAction, useRunFeedback } from '../../src/ui/lib/quickActionRuns'

// The store behind `useRunFeedback`, read here without React.
vi.mock('react', () => ({ useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read() }))

beforeEach(() => {
  forgetQuickActionRuns()
  vi.useFakeTimers()
})
afterEach(() => vi.useRealTimers())

const errors = (nodeId = 'node') => useRunFeedback(nodeId).errors.map(({ key, threadId, message, open }) => ({ key, threadId, message, ...(open ? { open } : {}) }))
const fail = (message: string, open?: { thread: string }) => async () => { throw open ? new QuickActionError(message, open) : new Error(message) }

describe('a quick action’s run feedback', () => {
  it('shows a run in the thread it was run in, then a check for a moment', async () => {
    let finish!: () => void
    const running = runQuickAction('node', 't-a', 'a', () => new Promise<void>((resolve) => { finish = resolve }))
    expect(useRunFeedback('node').run).toEqual({ key: 'a', threadId: 't-a', phase: 'running' })
    // One at a time on a computer, whichever thread it is tapped in.
    await runQuickAction('node', 't-b', 'b', async () => undefined)
    expect(useRunFeedback('node').run).toEqual({ key: 'a', threadId: 't-a', phase: 'running' })
    finish()
    await running
    expect(useRunFeedback('node').run).toEqual({ key: 'a', threadId: 't-a', phase: 'done' })
    await vi.advanceTimersByTimeAsync(DONE_FEEDBACK_MS)
    expect(useRunFeedback('node')).toEqual({ run: null, errors: [] })
  })

  it('keeps what each failed run left open, each for its own while, with the thread it was run in', async () => {
    await runQuickAction('node', 't-a', 'a', fail('First.', { thread: 't-1' }))
    await vi.advanceTimersByTimeAsync(RECOVERY_FEEDBACK_MS / 2)
    await runQuickAction('node', 't-a', 'a', fail('Second.', { thread: 't-2' }))
    expect(errors()).toEqual([
      { key: 'a', threadId: 't-a', message: 'First.', open: { thread: 't-1' } },
      { key: 'a', threadId: 't-a', message: 'Second.', open: { thread: 't-2' } },
    ])
    await vi.advanceTimersByTimeAsync(RECOVERY_FEEDBACK_MS / 2)
    expect(errors().map((error) => error.message)).toEqual(['Second.'])
  })

  it('replaces a plain error when its action runs again in that thread only', async () => {
    await runQuickAction('node', 't-a', 'a', fail('In A.'))
    await runQuickAction('node', 't-b', 'a', fail('In B.'))
    await runQuickAction('node', 't-a', 'a', async () => undefined)
    expect(errors()).toEqual([{ key: 'a', threadId: 't-b', message: 'In B.' }])
    await vi.advanceTimersByTimeAsync(ERROR_FEEDBACK_MS)
    expect(errors()).toEqual([])
  })
})
