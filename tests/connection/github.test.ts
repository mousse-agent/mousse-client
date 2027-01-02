// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { NetError } from '../../src/net/errors'
import { gitHubMessage, isIssue, SessionGitHub } from '../../src/connection/github'
import { VIEW_LIVE } from '../../src/connection/liveViews'
import type { RpcOptions } from '../../src/net/session'

type Handler = (params: Record<string, unknown>) => unknown

function gitHub(handlers: Record<string, Handler>, offered = true) {
  const calls: Array<{ method: string; params: Record<string, unknown>; options?: RpcOptions }> = []
  const rpc = vi.fn(async (method: string, params: Record<string, unknown>, options?: RpcOptions) => {
    calls.push({ method, params, ...(options ? { options } : {}) })
    const handler = handlers[method]
    if (!handler) throw new NetError('forbidden')
    return handler(params)
  })
  let hear: (note: { type: string; data?: unknown }) => void = () => undefined
  const api = new SessionGitHub({ rpc, routedVersion: async (method) => (offered && `routed.${method}` in handlers ? 1 : 0) }, (_threadId, listener) => { hear = listener as typeof hear; return () => undefined })
  return { api, calls, hear: (type: string, data?: unknown) => hear({ type, data }) }
}

const identity = { host: 'github.com', nameWithOwner: 'o/r', number: 7 }
const PAGE = { identity, number: 7, title: 'Panels', url: 'https://github.com/o/r/pull/7', state: 'open', body: '', comments: [], labels: [], assignees: [] }
const PULL = { ...PAGE, headRefName: 'feat', headSha: 'abc', reviews: [], checkRuns: [], checkCounts: { passed: 0, failed: 0, pending: 0, waiting: 0, total: 0 } }
const notLinked = () => { throw new NetError('pull_request_not_linked', 'Not linked.') }

describe('pull requests and issues of a thread', () => {
  it('reads one the thread links, by its whole name', async () => {
    const { api, calls } = gitHub({ 'routed.pullRequests.view': () => ({ detail: PULL }) })
    expect(await api.read('t1', identity, true)).toMatchObject({ title: 'Panels' })
    expect(calls[0]!.params).toEqual({ threadId: 't1', ...identity, force: true })
  })

  it('reads one the thread does not link only when it is of the thread’s own repository', async () => {
    const { api } = gitHub({ 'routed.pullRequests.view': notLinked, 'routed.pullRequests.detail': () => ({ detail: PULL }) })
    expect(await api.read('t1', { ...identity, nameWithOwner: 'O/R' })).toMatchObject({ number: 7 })
    // The same number in another repository is another pull request.
    await expect(api.read('t1', { ...identity, nameWithOwner: 'other/repo' })).rejects.toMatchObject({ code: 'pull_request_not_linked' })
  })

  it('takes a pull request from an issue’s address', async () => {
    const { api } = gitHub({ 'routed.issues.view': ({ number }) => (number === 7 ? { pullRequest: PULL } : { issue: { ...PAGE, number: 8, stateReason: null, pullRequests: [] } }) })
    expect(isIssue(await api.read('t1', { ...identity, kind: 'issue' }))).toBe(false)
    expect(isIssue(await api.read('t1', { ...identity, number: 8, kind: 'issue' }))).toBe(true)
  })

  it('sends a change once: under a key of its own', async () => {
    const { api, calls } = gitHub({ 'routed.pullRequests.change': () => ({ changed: { title: 'New' } }) })
    const change = { type: 'labels' as const, add: ['bug'], remove: [] }
    expect(await api.change('t1', { ...identity, kind: 'issue' }, change)).toEqual({ title: 'New' })
    await api.change('t1', identity, change)
    expect(calls[0]!.params).toEqual({ threadId: 't1', ...identity, kind: 'issue', change })
    expect(calls[0]!.options?.idem).toBeTruthy()
    expect(calls[0]!.options?.idem).not.toBe(calls[1]!.options?.idem)
  })

  it('merges only the pull request that was shown: a merge names its number alone', async () => {
    const { api, calls } = gitHub({ 'routed.pullRequests.detail': () => ({ detail: PULL }), 'routed.pullRequests.mergeMethod': () => ({ method: 'squash' }), 'routed.pullRequests.merge': () => ({}) })
    await expect(api.merge('t1', { ...identity, nameWithOwner: 'other/repo' }, 'abc')).rejects.toThrow('another repository')
    expect(await api.mergeMethod('t1', { ...identity, nameWithOwner: 'other/repo' })).toBeUndefined()
    expect(calls.some(({ method }) => method === 'routed.pullRequests.merge')).toBe(false)
    expect(await api.mergeMethod('t1', identity)).toBe('squash')
    await api.merge('t1', identity, 'abc', 'squash')
    const merge = calls.find(({ method }) => method === 'routed.pullRequests.merge')!
    expect(merge.params).toEqual({ threadId: 't1', number: 7, headSha: 'abc', method: 'squash' })
    expect(merge.options?.idem).toBeTruthy()
  })

  it('refuses an answer the page could not draw', async () => {
    const { api } = gitHub({ 'routed.pullRequests.view': () => ({ detail: { ...PULL, reviews: undefined } }), 'routed.pullRequests.get': () => ({}), 'routed.pullRequests.files': () => ({ files: { files: 'no' } }) })
    await expect(api.read('t1', identity)).rejects.toMatchObject({ code: 'bad_request' })
    await expect(api.find('t1')).rejects.toMatchObject({ code: 'bad_request' })
    await expect(api.files('t1', identity)).rejects.toMatchObject({ code: 'bad_request' })
  })
})

describe('a project’s open pull requests', () => {
  const item = (number: number, over = {}) => ({ number, title: `Change ${number}`, url: `https://github.com/acme/garden/pull/${number}`, isDraft: false, author: 'noor', headRefName: `b${number}`, isCrossRepository: false, updatedAt: '2026-12-08T10:00:00Z', ...over })

  it('are read by the project, the newest hundred', async () => {
    const { api, calls } = gitHub({ 'routed.pullRequests.list': () => ({ pullRequests: [item(7, { isDraft: true }), { number: 'x' }, item(5)] }) })
    expect(await api.listsOpen()).toBe(true)
    expect(await api.openPullRequests('p1')).toEqual([
      { number: 7, url: 'https://github.com/acme/garden/pull/7', nameWithOwner: 'acme/garden', title: 'Change 7', state: 'open', isDraft: true, author: 'noor', headRefName: 'b7', updatedAt: '2026-12-08T10:00:00Z' },
      expect.objectContaining({ number: 5 }),
    ])
    await api.openPullRequests('p1', true)
    expect(calls.map(({ params }) => params)).toEqual([{ projectId: 'p1', limit: 100 }, { projectId: 'p1', limit: 100, force: true }])
  })

  it('are not offered by an older computer', async () => {
    expect(await gitHub({}).api.listsOpen()).toBe(false)
  })

  it('say what to do on the computer when it can’t read GitHub, and its own words for anything else', () => {
    const said = (message: string, details?: Record<string, unknown>) => gitHubMessage(new NetError('pull_request_unavailable', message, details ? { details } : {}), 'Nothing.')
    expect(said('gh: log in', { reason: 'unauthenticated' })).toBe('GitHub isn’t signed in on this computer. Run gh auth login in a terminal there, then try again.')
    expect(said('spawn gh ENOENT', { reason: 'gh-missing' })).toMatch(/^GitHub CLI isn’t installed on this computer\./)
    expect(said('Not GitHub.', { reason: 'not-github' })).toBe('This project’s repository isn’t on GitHub.')
    expect(said('fatal: not a git repository (or any of the parent directories): .git', { reason: 'error' })).toBe('This project has no Git repository.')
    expect(said('no git remotes found', { reason: 'error' })).toBe('This project isn’t on GitHub yet.')
    expect(said('Limit.', { reason: 'rate-limited', resetAt: new Date(Date.now() + 600_000).toISOString() })).toMatch(/^GitHub’s request limit is used up\. Try again after /)
    expect(said('GitHub did not answer in time.', { reason: 'error' })).toBe('GitHub did not answer in time.')
    expect(gitHubMessage(new NetError('deadline_exceeded'), 'Nothing.')).toBe('The computer didn’t answer.')
    expect(gitHubMessage(new Error('x'), 'Nothing.')).toBe('Nothing.')
  })
})

describe('a thread’s watch of a pull request', () => {
  const status = (over = {}) => ({ threadId: 't1', mode: 'off', state: 'off', paused: null, nextCheckAt: null, ended: null, ...over })
  const rows = (link: object | null, watch = {}): Record<string, Handler> => ({
    'routed.pullRequests.watchStatus': () => ({ status: status(watch) }), 'routed.threads.get': () => ({ thread: { id: 't1', pullRequest: link } }), 'routed.pullRequests.detail': () => ({ detail: PULL }),
    'routed.pullRequests.watch': ({ watch: mode }) => ({ status: status({ mode, state: mode === 'off' ? 'off' : 'watching', nextCheckAt: '2026-12-08T10:01:00Z' }), thread: { pullRequest: identity }, threads: [], version: 3 }),
  })

  it('is the linked one’s: an automation’s own is off to a person, and why it ended is kept', async () => {
    expect(await gitHub(rows(identity, { mode: 'wake', state: 'paused', paused: 'rate-limited', nextCheckAt: '2026-12-08T11:00:00Z' })).api.watch('t1', { ...identity, nameWithOwner: 'O/R' }))
      .toEqual({ mode: 'wake', state: 'paused', paused: 'rate-limited', nextCheckAt: '2026-12-08T11:00:00Z', linked: true })
    expect(await gitHub(rows(identity, { mode: 'event', state: 'watching' })).api.watch('t1', identity)).toMatchObject({ mode: 'off', state: 'off', linked: true })
    expect(await gitHub(rows(identity, { state: 'ended', ended: { reason: 'signed_out', at: '' } })).api.watch('t1', identity)).toEqual({ mode: 'off', state: 'ended', ended: 'signed_out', linked: true })
  })

  it('can be set for one of the thread’s own repository only, where its number alone names it', async () => {
    const other = { ...identity, number: 5 }
    expect(await gitHub(rows(other, { mode: 'notify', state: 'watching' })).api.watch('t1', identity)).toEqual({ mode: 'off', state: 'off', linked: false, other: 5 })
    expect(await gitHub(rows(null)).api.watch('t1', identity)).toEqual({ mode: 'off', state: 'off', linked: false })
    expect(await gitHub(rows(null)).api.watch('t1', { ...identity, nameWithOwner: 'other/repo' })).toBeUndefined()
    // Linked to the same number elsewhere, the computer would watch that one.
    expect(await gitHub(rows({ ...identity, nameWithOwner: 'other/repo' })).api.watch('t1', identity)).toBeUndefined()
  })

  it('is not there on an older computer, and nothing is asked of it', async () => {
    const { api, calls } = gitHub(rows(identity), false)
    expect(await api.watch('t1', identity)).toBeUndefined()
    expect(calls).toEqual([])
  })

  it('is set once, and names the pull request only to link it', async () => {
    const { api, calls } = gitHub(rows(null))
    expect(await api.setWatch('t1', identity, 'notify', true)).toEqual({ mode: 'notify', state: 'watching', nextCheckAt: '2026-12-08T10:01:00Z', linked: true })
    await api.setWatch('t1', identity, 'wake', false)
    await api.setWatch('t1', identity, 'off', true)
    expect(calls.map(({ params }) => params)).toEqual([{ threadId: 't1', watch: 'notify', number: 7 }, { threadId: 't1', watch: 'wake' }, { threadId: 't1', watch: 'off' }])
    expect(new Set(calls.map(({ options }) => options?.idem)).size).toBe(3)
    expect(calls[0]!.options?.idem).toBeTruthy()
  })

  it('is heard of while the thread is open: news only when something changed', () => {
    const { api, hear } = gitHub({})
    const heard: boolean[] = []
    api.onWatch('t1', (news) => heard.push(news))
    hear(VIEW_LIVE)
    hear('pullRequests.updated', { threadId: 't1', number: 7, changes: [] })
    hear('pullRequests.updated', { threadId: 't1', number: 7, changes: ['comment'] })
    hear('thread.changed')
    expect(heard).toEqual([false, false, true])
  })
})
