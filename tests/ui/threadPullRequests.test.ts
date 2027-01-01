import { describe, expect, it } from 'vitest'
import { byRepository, checksOf, identityOf, isSamePullRequest, pullRequestsMark, standing, stateCounts, threadPullRequestsOf, type ThreadPullRequest } from '../../src/github/threadPullRequests'

const counts = (over: Partial<NonNullable<ThreadPullRequest['checkCounts']>>) => ({ passed: 0, failed: 0, pending: 0, waiting: 0, total: 3, ...over })
const pull = (number: number, state?: ThreadPullRequest['state'], over: Partial<ThreadPullRequest> = {}): ThreadPullRequest => ({ number, url: `https://github.com/acme/garden/pull/${number}`, nameWithOwner: 'acme/garden', ...(state ? { state } : {}), ...over })

describe('a thread’s pull requests', () => {
  it('keeps the newest twenty, each once', () => {
    const row = { pullRequests: Array.from({ length: 30 }, (_, index) => pull(index + 1)), pullRequest: { ...pull(30), url: 'https://github.com/Acme/Garden/pull/30' } }
    expect(threadPullRequestsOf(row).map(({ number }) => number)).toEqual(Array.from({ length: 20 }, (_, index) => index + 11))
    expect(threadPullRequestsOf({ pullRequests: 'none' })).toEqual([])
  })

  it('show as the open one that may still need something, and the worst of the open ones’ checks', () => {
    const mark = (...entries: ThreadPullRequest[]) => { const { badge, checks, words } = pullRequestsMark(entries); return [badge?.label, checks, words] }
    expect(mark(pull(1))).toEqual([undefined, undefined, '1 pull request'])
    expect(mark(pull(1, 'open', { checkCounts: counts({ passed: 3 }) }), pull(2, 'merged', { checkCounts: counts({ failed: 1 }) }))).toEqual(['Open', undefined, '2 pull requests, 1 open, 1 merged'])
    expect(mark(pull(1, 'open', { checkCounts: counts({ failed: 2 }) }), pull(2, 'open', { isDraft: true, checkCounts: counts({ pending: 1 }) }))).toEqual(['Draft', 'failing', '2 pull requests, 1 open, 1 draft, 2 checks failed'])
    expect(mark(pull(1, 'merged'), pull(2, 'closed'))).toEqual(['Closed', undefined, '2 pull requests, 1 merged, 1 closed'])
    expect(checksOf(counts({ pending: 2, waiting: 2 }))).toEqual({ tone: 'waiting', words: 'checks wait for approval' })
    expect(checksOf(counts({ total: 0 }))).toBeUndefined()
  })

  it('are listed newest first, by repository when they are of several', () => {
    const other = pull(7, 'open', { nameWithOwner: 'acme/kitchen', url: 'https://github.com/acme/kitchen/pull/7' })
    expect(byRepository([pull(1), pull(2)])).toEqual([{ entries: [pull(2), pull(1)] }])
    expect(byRepository([pull(1), other, pull(2)]).map(({ repository, entries }) => [repository, entries.map(({ number }) => number)])).toEqual([['acme/garden', [2, 1]], ['acme/kitchen', [7]]])
    expect(stateCounts([pull(1, 'merged'), other, pull(3)], ' · ')).toBe('1 open · 1 merged')
    expect(standing(pull(1, 'merged', { checkCounts: counts({ failed: 1 }) }))).toEqual({ label: 'Merged' })
  })

  it('are told apart by where they are', () => {
    const own = { ...pull(7), url: 'https://code.acme.example/acme/garden/pull/7' }
    expect(identityOf(own)).toEqual({ host: 'code.acme.example', nameWithOwner: 'acme/garden', number: 7, url: own.url })
    expect([isSamePullRequest(own, identityOf(own)), isSamePullRequest(own, identityOf(pull(7))), isSamePullRequest(pull(7), { host: 'github.com', nameWithOwner: 'Acme/Garden', number: 7 })]).toEqual([true, false, true])
  })
})
