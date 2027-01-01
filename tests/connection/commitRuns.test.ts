// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NetError } from '../../src/net/errors'
import { CommitRuns, STEP_TRY_MS, type CommitPlan } from '../../src/connection/commitRuns'
import type { StepCall, ThreadGitApi } from '../../src/connection/threadGit'
import type { GitPullRequestInfo } from '../../src/github/types'

const PLAN: CommitPlan = { branch: 'relay-backoff', steps: ['commit', 'push', 'pullRequest'], message: 'Back off', selection: { mode: 'all' }, shown: 'a' }
const WORDS = { title: 'Back off', body: 'Why', base: 'main' }
const PULL = { number: 7 } as GitPullRequestInfo

function computer(answers: Partial<Record<'commit' | 'push' | 'draft' | 'create', (call: StepCall) => unknown>> = {}) {
  const calls: Array<{ method: string } & StepCall> = []
  const step = (method: 'commit' | 'push' | 'draft' | 'create', usual: unknown) => async (...args: unknown[]) => {
    const call = args.at(-1) as StepCall
    calls.push({ method, ...call })
    return answers[method] ? answers[method](call) : usual
  }
  const git = { commit: step('commit', undefined), push: step('push', undefined), draft: step('draft', WORDS), create: step('create', { pullRequest: PULL, existing: false }) } as unknown as ThreadGitApi
  return { git, calls }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('a commit on its way', () => {
  it('does the steps in order, says where it is, and keeps the app going until the end', async () => {
    const { git, calls } = computer()
    const release = vi.fn()
    const hold = vi.fn(() => release)
    const runs = new CommitRuns({ git: async () => git, hold })
    const seen: string[] = []
    runs.subscribe(() => { const run = runs.of('t1'); seen.push(run ? `${run.at} ${run.state}` : 'none') })
    const end = runs.start('t1', PLAN)
    // A second one does not start beside it.
    expect(await runs.start('t1', PLAN)).toBeUndefined()
    expect(await end).toEqual({ steps: PLAN.steps, at: 3, state: 'done', branch: 'relay-backoff', pullRequest: PULL, existing: false })
    expect(seen).toEqual(['0 running', '1 running', '2 running', '3 running', '3 done'])
    expect(calls.map(({ method }) => method)).toEqual(['commit', 'push', 'draft', 'create'])
    expect(new Set(calls.map(({ key }) => key)).size).toBe(4)
    expect([hold.mock.calls.length, release.mock.calls.length]).toEqual([1, 1])
    runs.clear('t1')
    expect(runs.of('t1')).toBeUndefined()
  })

  it('keeps the message until it is committed, and is busy until the end', async () => {
    let refuse = true
    const { git } = computer({ commit: () => { if (refuse) throw new NetError('git_failed', 'Lint failed.') } })
    const runs = new CommitRuns({ git: async () => git })
    runs.drafts.set('t1', { text: 'Back off', theirs: true })
    const end = runs.start('t1', PLAN)
    expect(runs.busy()).toBe(true)
    expect(await end).toMatchObject({ state: 'failed' })
    expect([runs.busy(), runs.drafts.has('t1')]).toEqual([false, true])
    refuse = false
    await runs.retry('t1')
    expect(runs.drafts.has('t1')).toBe(false)
  })

  it('goes only as far as it was asked to', async () => {
    const { git, calls } = computer()
    const runs = new CommitRuns({ git: async () => git })
    expect(await runs.start('t1', { ...PLAN, steps: ['commit'] })).toMatchObject({ at: 1, state: 'done' })
    expect(calls.map(({ method }) => method)).toEqual(['commit'])
  })

  it('asks under the same key when the answer got lost, however the link was cut', async () => {
    const lost = [new NetError('peer_offline'), new NetError('cancelled')]
    const { git, calls } = computer({ push: () => { const error = lost.shift(); if (error) throw error } })
    const runs = new CommitRuns({ git: async () => git })
    const end = runs.start('t1', PLAN)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await end).toMatchObject({ state: 'done' })
    const pushes = calls.filter(({ method }) => method === 'push')
    expect(pushes.map(({ again }) => again)).toEqual([undefined, true, true])
    expect(new Set(pushes.map(({ key }) => key)).size).toBe(1)
  })

  it('stops at a step that was refused, and tries again from there with the words it has', async () => {
    let refuse = true
    const { git, calls } = computer({ create: () => { if (refuse) throw new NetError('bad_request', 'No rights.'); return { pullRequest: PULL, existing: true } } })
    const runs = new CommitRuns({ git: async () => git })
    expect(await runs.start('t1', PLAN)).toMatchObject({ at: 2, state: 'failed', error: { message: 'No rights.' } })
    refuse = false
    const end = await runs.retry('t1')
    expect(end).toMatchObject({ at: 3, state: 'done', existing: true })
    expect(end).not.toHaveProperty('error')
    expect(calls.map(({ method }) => method)).toEqual(['commit', 'push', 'draft', 'create', 'create'])
    expect(calls[3]!.key).not.toBe(calls[4]!.key)
  })

  it('gives up on a computer that stays away, without doing it long after', async () => {
    const { git, calls } = computer({ commit: () => { throw new NetError('peer_offline') } })
    const runs = new CommitRuns({ git: async () => git })
    const end = runs.start('t1', PLAN)
    await vi.advanceTimersByTimeAsync(STEP_TRY_MS + 10_000)
    expect(await end).toMatchObject({ at: 0, state: 'failed', error: { code: 'peer_offline' } })
    // The last ask is late: it only hears what came of it.
    expect(calls.at(-1)).toMatchObject({ again: true, late: true })
    expect(calls.filter(({ late }) => late)).toHaveLength(1)
  })

  it('fails when the computer can’t be reached at all, and ends at once when access does', async () => {
    const refused = new CommitRuns({ git: async () => { throw new Error('The computer removed this phone.') } })
    expect(await refused.start('t1', PLAN)).toMatchObject({ state: 'failed', error: { message: 'The computer removed this phone.' } })

    const { git, calls } = computer()
    let let_go!: () => void
    const runs = new CommitRuns({ git: () => new Promise((resolve) => { let_go = () => resolve(git) }) })
    const end = runs.start('t1', PLAN)
    runs.dropAll()
    let_go()
    expect(await end).toBeUndefined()
    expect(runs.of('t1')).toBeUndefined()
    await vi.runAllTimersAsync()
    expect(calls.length).toBeLessThanOrEqual(1)
  })
})
