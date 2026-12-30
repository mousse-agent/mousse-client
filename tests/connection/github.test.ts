// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { NetError } from '../../src/net/errors'
import { isIssue, SessionGitHub } from '../../src/connection/github'
import type { RpcOptions } from '../../src/net/session'

type Handler = (params: Record<string, unknown>) => unknown

function gitHub(handlers: Record<string, Handler>) {
  const calls: Array<{ method: string; params: Record<string, unknown>; options?: RpcOptions }> = []
  const rpc = vi.fn(async (method: string, params: Record<string, unknown>, options?: RpcOptions) => {
    calls.push({ method, params, ...(options ? { options } : {}) })
    const handler = handlers[method]
    if (!handler) throw new NetError('forbidden')
    return handler(params)
  })
  return { api: new SessionGitHub({ rpc }), calls }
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
