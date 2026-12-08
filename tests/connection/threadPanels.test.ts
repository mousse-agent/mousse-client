// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { NetError } from '../../src/net/errors'
import { panelMessage, SessionThreadPanels } from '../../src/connection/threadPanels'

type Handler = (params: Record<string, unknown>) => unknown

const ALL_ROWS = { 'review.files': 1, 'review.file': 1, 'pullRequests.get': 1, 'pullRequests.detail': 1, 'browser.view.get': 1, 'git.diffStats': 1 }

function fakeLink(handlers: Record<string, Handler>) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  const link = {
    rpc: vi.fn(async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params })
      const handler = handlers[method]
      if (!handler) throw new NetError('forbidden')
      return handler(params)
    }),
  }
  return { link, calls }
}

const PR = { number: 7, title: 'Panels', url: 'https://github.com/o/r/pull/7', state: 'open', isDraft: false, headRefName: 'feat', baseRefName: 'main', checks: 'failing', checkCounts: { passed: 1, failed: 1, pending: 0, waiting: 0, total: 2 } }

describe('a thread’s panels', () => {
  it('offers a panel only when the computer lists its rows and lets this phone call them', async () => {
    const { link, calls } = fakeLink({
      'net.info': () => ({ routed: { 'review.files': 1, 'review.file': 1, 'pullRequests.get': 1, 'pullRequests.detail': 1 } }),
      'routed.review.files': () => { throw new NetError('forbidden', 'needs work access', { reason: 'work_off' }) },
    })
    const panels = new SessionThreadPanels(link)
    expect(await panels.offer('browser', 't1')).toBeUndefined()
    expect(await panels.offer('changes', 't1')).toBe('This computer lets this phone view threads only')
    // A pull request is offered on its rows alone: its lookup asks GitHub, so it is not made just to ask.
    expect(await panels.offer('pullRequest', 't1')).toBe(true)
    // Asked once per thread, and net.info once.
    await panels.offer('changes', 't1')
    expect(calls.filter((call) => call.method === 'net.info')).toHaveLength(1)
    expect(calls.filter((call) => call.method === 'routed.review.files')).toHaveLength(1)
    expect(calls.some((call) => call.method.startsWith('routed.pullRequests'))).toBe(false)
  })

  it('asks again after a failure that was not a refusal', async () => {
    let fail = true
    const panels = new SessionThreadPanels(fakeLink({
      'net.info': () => ({ routed: ALL_ROWS }),
      'routed.browser.view.get': () => {
        if (fail) { fail = false; throw new NetError('peer_offline') }
        return { browser: { open: false, control: 'bot', tabs: [], loading: false, windowed: false } }
      },
    }).link)
    await expect(panels.offer('browser', 't1')).rejects.toMatchObject({ code: 'peer_offline' })
    expect(await panels.offer('browser', 't1')).toBe(true)
  })

  it('lists the files the thread changed and reads one’s two sides', async () => {
    const { link, calls } = fakeLink({
      'routed.review.files': () => ({ root: '/w', scope: { kind: 'thread' }, truncated: false, files: [
        { path: 'a.ts', status: 'modified', additions: 2, deletions: 1, binary: false },
        { path: 'b.ts', oldPath: 'old/b.ts', status: 'renamed', additions: 0, deletions: 0 },
        { status: 'added' },
      ] }),
      'routed.review.file': () => ({ root: '/w', path: 'a.ts', original: { content: 'x\n', size: 2 }, modified: { tooLarge: true, size: 9, reason: 'bytes' } }),
    })
    const panels = new SessionThreadPanels(link)
    expect(await panels.changedFiles('t1', 'thread')).toEqual({
      files: [
        { path: 'a.ts', status: 'modified', additions: 2, deletions: 1, binary: false },
        { path: 'b.ts', oldPath: 'old/b.ts', status: 'renamed', additions: 0, deletions: 0, binary: false },
      ],
      truncated: false,
    })
    expect(await panels.changedFile('t1', 'worktree', { path: 'b.ts', oldPath: 'old/b.ts' })).toEqual({ original: { content: 'x\n' }, modified: { tooLarge: true } })
    expect(calls.map((call) => [call.method, call.params])).toEqual([
      ['routed.review.files', { threadId: 't1', scope: { kind: 'thread' } }],
      ['routed.review.file', { threadId: 't1', scope: { kind: 'worktree' }, path: 'b.ts', oldPath: 'old/b.ts' }],
    ])
  })

  it('finds the thread’s pull request, reads it, and says when there is none', async () => {
    const { link, calls } = fakeLink({
      'net.info': () => ({ routed: ALL_ROWS }),
      'routed.pullRequests.get': (params) => ({ lookup: params.threadId === 't1' ? { state: 'found', pullRequest: PR } : { state: 'none' } }),
      'routed.pullRequests.detail': () => ({ detail: {
        ...PR, body: 'Why', author: 'ann', reviewDecision: 'changes_requested',
        reviews: [{ id: 'r', author: 'bo', state: 'changes_requested', body: 'Fix', submittedAt: '2026-12-01T00:00:00Z', url: 'u' }],
        comments: [{ id: 'c', author: 'bo', body: 'Here', createdAt: '2026-12-01T00:00:00Z', url: 'u', path: 'a.ts', line: 3 }, { body: 'no id' }],
        checkRuns: [{ name: 'test', state: 'failing', url: null, workflowName: 'CI' }],
      } }),
      'routed.git.diffStats': () => ({ stats: { additions: 5, deletions: 2, filesChanged: 1 } }),
    })
    const panels = new SessionThreadPanels(link)
    const found = await panels.pullRequest('t1', true)
    expect(found).toMatchObject({ state: 'found', pullRequest: { number: 7, state: 'open', checks: 'failing', checkCounts: { failed: 1, total: 2 } } })
    expect(await panels.pullRequest('t2')).toEqual({ state: 'none' })
    const detail = await panels.pullRequestDetail('t1', 7)
    expect(detail).toMatchObject({ body: 'Why', author: 'ann', reviewDecision: 'changes_requested', checkRuns: [{ name: 'test', state: 'failing', workflowName: 'CI' }] })
    expect(detail.comments).toEqual([{ id: 'c', author: 'bo', body: 'Here', createdAt: '2026-12-01T00:00:00Z', url: 'u', path: 'a.ts', line: 3 }])
    expect(await panels.diffStats('t1')).toEqual({ additions: 5, deletions: 2, filesChanged: 1 })
    expect(calls.find((call) => call.method === 'routed.pullRequests.get')?.params).toEqual({ threadId: 't1', force: true })
    expect(calls.find((call) => call.method === 'routed.pullRequests.detail')?.params).toEqual({ threadId: 't1', number: 7 })
  })

  it('leaves the change’s size out when the computer does not tell it or refuses it', async () => {
    const without = new SessionThreadPanels(fakeLink({ 'net.info': () => ({ routed: { 'pullRequests.get': 1 } }) }).link)
    expect(await without.diffStats('t1')).toBeUndefined()
    const refused = new SessionThreadPanels(fakeLink({ 'net.info': () => ({ routed: ALL_ROWS }) }).link)
    expect(await refused.diffStats('t1')).toBeUndefined()
  })

  it('reads the thread’s browser and puts its problem in a plain line', async () => {
    const panels = new SessionThreadPanels(fakeLink({
      'routed.browser.view.get': () => ({ browser: {
        open: true, control: 'owner', tab: { url: 'https://x.dev', title: 'X' }, tabId: 'a',
        tabs: [{ id: 'a', url: 'https://x.dev', title: 'X' }, { id: 'b' }],
        loading: true, asks: 'Sign in please', problem: { kind: 'unreachable', host: 'x.dev' }, windowed: false,
      } }),
    }).link)
    expect(await panels.browser('t1')).toEqual({
      open: true, control: 'owner', tab: { url: 'https://x.dev', title: 'X' }, tabId: 'a',
      tabs: [{ id: 'a', url: 'https://x.dev', title: 'X' }],
      loading: true, asks: 'Sign in please', problem: 'x.dev can’t be reached.', windowed: false,
    })
  })

  it('refuses an answer of the wrong shape and words failures plainly', async () => {
    const panels = new SessionThreadPanels(fakeLink({ 'routed.review.files': () => ({ files: 'nope' }), 'routed.pullRequests.get': () => ({}) }).link)
    await expect(panels.changedFiles('t1', 'thread')).rejects.toMatchObject({ code: 'bad_request' })
    await expect(panels.pullRequest('t1')).rejects.toMatchObject({ code: 'bad_request' })
    expect(panelMessage(new NetError('peer_offline'), 'x')).toBe('The computer didn’t answer.')
    expect(panelMessage(new NetError('internal', 'gh is not signed in'), 'x')).toBe('gh is not signed in')
    expect(panelMessage(new Error('boom'), 'Couldn’t read it.')).toBe('Couldn’t read it.')
  })
})
