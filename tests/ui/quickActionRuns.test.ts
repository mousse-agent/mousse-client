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

const errors = (nodeId = 'node') => useRunFeedback(nodeId).errors.map(({ key, message, open }) => ({ key, message, ...(open ? { open } : {}) }))

describe('a late refusal of a quick action', () => {
  it('replaces the done check, with what its run left open', async () => {
    await runQuickAction('node', 'a', async () => undefined)
    expect(useRunFeedback('node').run).toEqual({ key: 'a', phase: 'done' })
    reportLateFailure('node', 'a', 'Started “A”, but its message wasn’t sent.', { thread: 't-new' })
    expect(useRunFeedback('node').run).toBeNull()
    expect(errors()).toEqual([{ key: 'a', message: 'Started “A”, but its message wasn’t sent.', open: { thread: 't-new' } }])
    await vi.advanceTimersByTimeAsync(RECOVERY_FEEDBACK_MS)
    expect(useRunFeedback('node')).toEqual({ run: null, errors: [] })
  })

  it('shows at once beside another action’s run, and stays after it', async () => {
    let finish!: () => void
    const running = runQuickAction('node', 'b', () => new Promise<void>((resolve) => { finish = resolve }))
    reportLateFailure('node', 'a', 'The message wasn’t sent.')
    expect(useRunFeedback('node').run).toEqual({ key: 'b', phase: 'running' })
    expect(errors()).toEqual([{ key: 'a', message: 'The message wasn’t sent.' }])
    finish()
    await running
    await vi.advanceTimersByTimeAsync(DONE_FEEDBACK_MS)
    expect(useRunFeedback('node').run).toBeNull()
    expect(errors()).toEqual([{ key: 'a', message: 'The message wasn’t sent.' }])
  })

  it('keeps what each failed run left open, when several fail while another runs', async () => {
    let finish!: () => void
    const running = runQuickAction('node', 'c', () => new Promise<void>((resolve) => { finish = resolve }))
    reportLateFailure('node', 'a', 'Started “A”, but its reply failed.', { thread: 't-a' })
    reportLateFailure('node', 'b', 'Started “B”, but its reply failed.', { thread: 't-b' })
    finish()
    await running
    expect(errors()).toEqual([
      { key: 'a', message: 'Started “A”, but its reply failed.', open: { thread: 't-a' } },
      { key: 'b', message: 'Started “B”, but its reply failed.', open: { thread: 't-b' } },
    ])
  })

  it('keeps an earlier one shown when another comes, even of the same action, each for its own while', async () => {
    reportLateFailure('node', 'a', 'Started “A”, but its reply failed.', { thread: 't-1' })
    await vi.advanceTimersByTimeAsync(RECOVERY_FEEDBACK_MS / 2)
    reportLateFailure('node', 'a', 'Started “A”, but its reply failed.', { thread: 't-2' })
    expect(errors().map((error) => error.open)).toEqual([{ thread: 't-1' }, { thread: 't-2' }])
    await vi.advanceTimersByTimeAsync(RECOVERY_FEEDBACK_MS / 2)
    expect(errors().map((error) => error.open)).toEqual([{ thread: 't-2' }])
    // A plain error of an action is replaced when it runs again; one that offers what its run left open stays.
    await runQuickAction('node', 'b', async () => { throw new Error('Couldn’t send the message.') })
    await runQuickAction('node', 'b', async () => undefined)
    await runQuickAction('node', 'a', async () => undefined)
    expect(errors()).toEqual([{ key: 'a', message: 'Started “A”, but its reply failed.', open: { thread: 't-2' } }])
  })
})
