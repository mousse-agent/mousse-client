import { describe, expect, it } from 'vitest'
import { asShown, byRepository, checksOf, findPullRequests, identityOf, isSamePullRequest, openPullRequestsOf, pullRequestsMark, standing, stateCounts, threadPullRequestsOf, withKnownChecks, type ThreadPullRequest } from '../../src/github/threadPullRequests'

const counts = (over: Partial<NonNullable<ThreadPullRequest['checkCounts']>>) => ({ passed: 0, failed: 0, pending: 0, waiting: 0, total: 3, ...over })
const pull = (number: number, state?: ThreadPullRequest['state'], over: Partial<ThreadPullRequest> = {}): ThreadPullRequest => ({ number, url: `https://github.com/acme/garden/pull/${number}`, nameWithOwner: 'acme/garden', ...(state ? { state } : {}), ...over })

describe('a thread’s pull requests', () => {
  it('keeps the twenty the computer does and the one it is linked to, each once', () => {
    const row = { pullRequests: Array.from({ length: 30 }, (_, index) => pull(index + 1)), pullRequest: { ...pull(30), url: 'https://github.com/Acme/Garden/pull/30' } }
    expect(threadPullRequestsOf(row).map(({ number }) => number)).toEqual(Array.from({ length: 21 }, (_, index) => index + 10))
    expect(threadPullRequestsOf({ pullRequests: 'none' })).toEqual([])
  })

  it('leaves out counts of checks that don’t add up, never saying that they passed', () => {
    const read = (checkCounts: unknown) => threadPullRequestsOf({ pullRequests: [{ ...pull(1, 'open'), checkCounts }] })[0]!.checkCounts
    const good = counts({ passed: 2, pending: 1, waiting: 1 })
    expect(read(good)).toEqual(good)
    for (const bad of [null, { total: 3 }, counts({}), counts({ passed: 3, failed: '1' as never }), counts({ passed: 2 }), counts({ passed: 4, failed: -1 }), counts({ passed: 3, waiting: 1 }), counts({ total: 0 })]) expect(read(bad)).toBeUndefined()
  })

  it('has the one on screen as its page says', () => {
    const page = { ...pull(2), identity: { host: 'github.com', nameWithOwner: 'Acme/Garden' }, title: 'Beds by the wall', state: 'merged' as const, isDraft: false, checks: 'none' as const, checkCounts: counts({ total: 0 }) }
    const entries = [pull(1, 'open'), pull(2, 'open', { isDraft: true, title: 'Beds', checkCounts: counts({ failed: 3 }) })]
    expect(asShown(entries, page)).toEqual([pull(1, 'open'), pull(2, 'merged', { title: 'Beds by the wall' })])
    expect(asShown(entries, { ...page, identity: { ...page.identity, host: 'code.acme.example' } })).toEqual(entries)
    expect(asShown(entries, { ...page, state: 'open', checkCounts: { total: 3 } as never })[1]).toEqual(pull(2, 'open', { title: 'Beds by the wall' }))
    // The row heard of it after the page was read. A merge stays one.
    const later = threadPullRequestsOf({ pullRequests: [{ ...pull(2, 'closed'), askedAt: 200 }] })
    expect(asShown(later, { ...page, state: 'open', askedAt: 100 })).toEqual(later)
    expect(asShown(later, { ...page, state: 'open', askedAt: 300 })[0]!.state).toBe('open')
    expect(asShown(later, { ...page, state: 'open' })[0]!.state).toBe('open')
    expect(asShown(later, { ...page, askedAt: 100 })[0]!.state).toBe('merged')
  })

  it('show as the open one that may still need something, and the worst of the open ones’ checks', () => {
    const mark = (...entries: ThreadPullRequest[]) => { const { badge, checks, words } = pullRequestsMark(entries); return [badge?.label, checks, words] }
    expect(mark(pull(1))).toEqual([undefined, undefined, '1 pull request'])
    expect(mark(pull(1, 'open', { checkCounts: counts({ passed: 3 }) }), pull(2, 'merged', { checkCounts: counts({ failed: 1 }) }))).toEqual(['Open', undefined, '2 pull requests, 1 open, 1 merged'])
    expect(mark(pull(1, 'open', { checkCounts: counts({ failed: 2 }) }), pull(2, 'open', { isDraft: true, checkCounts: counts({ pending: 1 }) }))).toEqual(['Draft', 'failing', '2 pull requests, 1 open, 1 draft, 2 checks failed'])
    expect(mark(pull(1, 'open', { checkCounts: counts({ failed: 2 }) }), pull(2, 'open', { checkCounts: counts({ failed: 1 }) }), pull(3, 'closed', { checkCounts: counts({ failed: 1 }) }))[2]).toBe('3 pull requests, 2 open, 1 closed, 3 checks failed')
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

describe('a project’s open pull requests', () => {
  const list = openPullRequestsOf([
    { number: 9, title: 'Water the beds', url: 'https://github.com/Acme/Garden/pull/9', isDraft: false, author: 'noor', headRefName: 'feat/water', updatedAt: '2026-12-08T10:00:00Z' },
    { number: 12, title: 'Update seeds', url: 'https://github.com/Acme/Garden/pull/12', isDraft: true, author: 'seed-helper[bot]', headRefName: 'deps/seeds', updatedAt: '2026-12-07T10:00:00Z' },
    { number: 3, title: 'Not a page', url: 'javascript:alert(1)' },
  ])

  it('have how the checks stand of those the threads know, as last heard', () => {
    const known = [pull(9, 'open', { checkCounts: counts({ failed: 1 }), askedAt: 200 }), pull(9, 'open', { checkCounts: counts({ passed: 3 }), askedAt: 100 }), pull(12, 'open')]
    expect(withKnownChecks(list, known).map(({ number, isDraft, checkCounts }) => [number, isDraft, checkCounts?.failed])).toEqual([[9, undefined, 1], [12, true, undefined]])
  })

  it('are found by number, title, author or branch', () => {
    const found = (query: string) => findPullRequests(list, query).map(({ number }) => number)
    expect([found(' '), found('#12'), found('beds WATER'), found('helper'), found('deps/'), found('water seeds')]).toEqual([[9, 12], [12], [9], [12], [12], []])
  })
})
