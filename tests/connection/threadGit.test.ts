// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { NetError } from '../../src/net/errors'
import { SessionThreadGit, shownChanges, STEP_DEADLINE_MS } from '../../src/connection/threadGit'
import type { RpcOptions } from '../../src/net/session'

type Handler = (params: Record<string, unknown>) => unknown

function git(handlers: Record<string, Handler>, results?: (key: string) => unknown) {
  const calls: Array<{ method: string; params: Record<string, unknown>; options?: RpcOptions }> = []
  const rpc = vi.fn(async (method: string, params: unknown, options?: RpcOptions) => {
    calls.push({ method, params: params as Record<string, unknown>, ...(options ? { options } : {}) })
    const handler = handlers[method]
    if (!handler) throw new NetError('forbidden')
    return handler(params as Record<string, unknown>)
  })
  const rpcResult = vi.fn(async (key: string, _method: string, _deadlineMs?: number) => results!(key))
  return { api: new SessionThreadGit({ rpc, ...(results ? { rpcResult } : {}) }), calls, rpcResult }
}

const ROWS = { 'git.status': 1, 'git.log': 1, 'git.changes': 1, 'git.include': 1, 'git.commit': 2, 'git.push': 1, 'git.suggestCommitMessage': 2, 'pullRequests.get': 1, 'pullRequests.draft': 1, 'pullRequests.create': 1 }
const STATUS = { isRepo: true, branch: 'relay-backoff', tracking: 'none', ahead: 0, behind: 0, hasRemote: true }
const CHANGES = { files: [{ path: 'a', change: 'modified', version: 'v1', included: 'yes' }], selection: { state: 'chosen', token: 'c1' } }
const SHOWN = { files: [{ path: 'a', change: 'modified' as const, version: 'v1', included: 'yes' as const, additions: 9, deletions: 9, binary: false, tooLarge: false }], truncated: false, selection: { mode: 'chosen' as const, token: 'c1' } }
const COMMIT = { branch: 'relay-backoff', message: 'Back off', selection: SHOWN.selection, shown: shownChanges(SHOWN) }
const changes = () => CHANGES

describe('Git of a thread’s folder', () => {
  it('is offered only by a computer that has every step, each in the form that knows a choice of files', async () => {
    const offered = (routed: unknown) => git({ 'net.info': () => ({ routed }) }).api.offered()
    expect(await offered({ ...ROWS, 'git.commit': 3 })).toBe(true)
    expect(await offered({ ...ROWS, 'git.commit': 1 })).toBe(false)
    const { 'pullRequests.create': _create, ...less } = ROWS
    expect(await offered(less)).toBe(false)
    expect(await offered(undefined)).toBe(false)
  })

  it('says how many commits wait for a push, also on a branch that was never pushed', async () => {
    const log = () => ({ commits: [{ onRemote: false }, { onRemote: false }, { onRemote: true }, { onRemote: false }] })
    const folder = (status: object, more: Record<string, Handler> = {}) => git({ 'routed.git.status': () => ({ status: { ...STATUS, ...status } }), ...more }).api.folder('t1')
    expect(await folder({}, { 'routed.git.log': log })).toEqual({ isRepo: true, branch: 'relay-backoff', hasRemote: true, published: false, unpushed: 2, behind: 0, agentWorking: false })
    expect(await folder({ tracking: 'tracked', ahead: 3, behind: 1, agentWorking: true })).toMatchObject({ published: true, unpushed: 3, behind: 1, agentWorking: true })
    // Nowhere to push to, no branch, or no repository: there is nothing to count.
    expect(await folder({ hasRemote: false })).toMatchObject({ hasRemote: false, unpushed: 0 })
    expect(await folder({ tracking: 'detached', branch: null, inProgress: 'rebase' })).toMatchObject({ branch: null, unpushed: 0, inProgress: 'rebase' })
    expect(await folder({ missing: true })).toMatchObject({ isRepo: false })
  })

  it('reads what is not committed, with its lines counted and the choice the computer keeps', async () => {
    const files = [
      { path: 'src/a.ts', change: 'modified', version: 'v1', included: 'partial', hunks: [{ lines: [{ kind: '+' }, { kind: '+' }, { kind: '-' }, { kind: ' ' }] }] },
      { path: 'b.bin', oldPath: 'a.bin', change: 'renamed', version: 'v2', included: 'no', binary: true },
      { path: 'c', change: 'something new', version: 'v3' },
      { path: 'no version' },
    ]
    const read = async (selection: object) => git({ 'routed.git.changes': () => ({ files, selection, truncated: true }) }).api.uncommitted('t1')
    expect(await read({ state: 'chosen', token: 'c1' })).toEqual({
      truncated: true, selection: { mode: 'chosen', token: 'c1' },
      files: [
        { path: 'src/a.ts', change: 'modified', additions: 2, deletions: 1, binary: false, tooLarge: false, version: 'v1', included: 'partial' },
        { path: 'b.bin', oldPath: 'a.bin', change: 'renamed', additions: 0, deletions: 0, binary: true, tooLarge: false, version: 'v2', included: 'no' },
        { path: 'c', change: 'modified', additions: 0, deletions: 0, binary: false, tooLarge: false, version: 'v3', included: 'yes' },
      ],
    })
    expect((await read({ state: 'all' })).selection).toEqual({ mode: 'all' })
  })

  it('names the branch, the files and the thread of every step, so the computer refuses what was not shown', async () => {
    const { api, calls } = git({
      'routed.git.include': () => ({}), 'routed.git.changes': changes, 'routed.git.commit': () => ({}), 'routed.git.push': () => ({}), 'routed.git.suggestCommitMessage': () => ({ message: ' Back off \n' }),
      'routed.pullRequests.draft': () => ({ title: 'Back off', body: 'Why', base: 'main' }), 'routed.pullRequests.create': () => ({ pullRequest: { number: 7 }, existing: true }),
    })
    await api.include('t1', { path: 'a', version: 'v1' }, false)
    await api.include('t1', 'all', true)
    expect(await api.suggest('t1', 'relay-backoff', { mode: 'all' })).toBe('Back off')
    await api.commit('t1', COMMIT, { key: 'k1' })
    await api.push('t1', 'relay-backoff', { key: 'k2' })
    const words = await api.draft('t1', 'relay-backoff', { key: 'k3' })
    expect(await api.create('t1', 'relay-backoff', words, { key: 'k4' })).toEqual({ pullRequest: { number: 7 }, existing: true })
    expect(calls.map(({ params }) => params)).toEqual([
      { threadId: 't1', path: 'a', version: 'v1', include: false },
      { threadId: 't1', all: true, include: true },
      { threadId: 't1', expectedBranch: 'relay-backoff', selection: { mode: 'all' } },
      { threadId: 't1' },
      { threadId: 't1', message: 'Back off', expectedBranch: 'relay-backoff', selection: { mode: 'chosen', token: 'c1' } },
      { threadId: 't1', expectedBranch: 'relay-backoff' },
      { threadId: 't1', originThreadId: 't1', expectedBranch: 'relay-backoff' },
      { threadId: 't1', originThreadId: 't1', expectedBranch: 'relay-backoff', title: 'Back off', body: 'Why', base: 'main', draft: false },
    ])
    expect(calls[4]!.options).toEqual({ id: 'k1', idem: 'k1', deadlineMs: STEP_DEADLINE_MS })
  })

  it('asks what came of a step before it does it again, and does one the computer never heard of', async () => {
    const commit = vi.fn(() => ({}))
    const known = git({ 'routed.git.commit': commit, 'routed.git.changes': changes }, () => ({ ok: true, result: {} }))
    await known.api.commit('t1', COMMIT, { key: 'k1', again: true })
    expect(known.rpcResult).toHaveBeenCalledWith('k1', 'routed.git.commit', STEP_DEADLINE_MS)
    expect(commit).not.toHaveBeenCalled()

    const refused = git({ 'routed.git.commit': commit, 'routed.git.changes': changes }, () => ({ ok: false, error: { code: 'stale', message: 'Files moved.' } }))
    await expect(refused.api.commit('t1', COMMIT, { key: 'k1', again: true })).rejects.toMatchObject({ code: 'stale' })
    expect(commit).not.toHaveBeenCalled()

    const unheard = git({ 'routed.git.commit': commit, 'routed.git.changes': changes }, () => { throw new NetError('outcome_uncertain') })
    await expect(unheard.api.commit('t1', COMMIT, { key: 'k1', again: true, late: true })).rejects.toMatchObject({ code: 'outcome_uncertain' })
    expect(commit).not.toHaveBeenCalled()
    await unheard.api.commit('t1', COMMIT, { key: 'k1', again: true })
    expect(commit).toHaveBeenCalledTimes(1)
  })

  it('commits only what was shown, however late it gets there', async () => {
    const commit = vi.fn(() => ({}))
    const moved = { ...CHANGES, files: [...CHANGES.files, { path: 'written since', change: 'added', version: 'v9', included: 'yes' }] }
    const first = git({ 'routed.git.commit': commit, 'routed.git.changes': () => moved })
    await expect(first.api.commit('t1', COMMIT, { key: 'k1' })).rejects.toMatchObject({ code: 'stale' })
    // Asked before and not heard of: it may be this commit that changed the files, so it does not say nothing was done.
    const again = git({ 'routed.git.commit': commit, 'routed.git.changes': () => moved }, () => { throw new NetError('outcome_uncertain') })
    await expect(again.api.commit('t1', COMMIT, { key: 'k1', again: true })).rejects.toMatchObject({ code: 'outcome_uncertain' })
    expect(commit).not.toHaveBeenCalled()
  })
})
