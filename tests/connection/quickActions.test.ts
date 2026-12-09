// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { NetError } from '../../src/net/errors'
import type { SessionLink } from '../../src/net/session'
import { quickActionKindLabel, readQuickAction, SessionQuickActions } from '../../src/connection/quickActions'
import { SessionTerminals } from '../../src/connection/terminals'

type Handler = (params: Record<string, unknown>) => unknown

function fakeLink(handlers: Record<string, Handler>) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  const link = {
    state: 'open',
    onStateChange: () => () => undefined,
    rpc: vi.fn(async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params })
      const handler = handlers[method]
      if (!handler) throw new NetError('forbidden')
      return handler(params)
    }),
  }
  return { link: link as unknown as SessionLink, calls }
}

const ok = (result: unknown) => ({ ok: true, result })
const ACTION = { id: 'qa-1', label: ' Run tests ', kind: 'bash', payload: 'npm test', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' }

describe('a thread’s quick actions', () => {
  it('reads every action the thread’s side card shows, where the computer has the read', async () => {
    const { link, calls } = fakeLink({
      'net.info': () => ({ routed: { 'quickActions.list': 1, 'projects.quickActions': 1 } }),
      'routed.quickActions.list': () => ok({ windowCopy: true, actions: [
        { ...ACTION, id: 'built-in-commit-push', label: 'Commit and push', kind: 'send-current', payload: 'Commit and push your changes', isBuiltIn: true },
        { ...ACTION, projectId: 'p1' },
        { ...ACTION, id: 'bad id!' },
        { ...ACTION, id: 'qa-3', kind: 'shell' },
        { ...ACTION, id: 'qa-4', payload: '   ' },
        { ...ACTION, id: 'qa-5', label: 'x'.repeat(61) },
        { ...ACTION, id: 'qa-6', projectId: 7 },
      ] }),
    })
    const actions = new SessionQuickActions(link)
    expect(await actions.list({ threadId: 't1', projectId: 'p1' })).toEqual({ actions: [
      { id: 'built-in-commit-push', label: 'Commit and push', kind: 'send-current', payload: 'Commit and push your changes', isBuiltIn: true },
      { id: 'qa-1', label: 'Run tests', kind: 'bash', payload: 'npm test', projectId: 'p1' },
    ] })
    expect(calls.map((call) => [call.method, call.params])).toEqual([['net.info', {}], ['routed.quickActions.list', { threadId: 't1' }]])
  })

  it('reads them with the phone method, which needs only the read grant, where the computer has it', async () => {
    const { link, calls } = fakeLink({
      'net.info': () => ({ remote: ['threads.get', 'quickActions.list'], routed: { 'quickActions.list': 1, 'projects.quickActions': 1 } }),
      'quickActions.list': () => ({ windowCopy: true, actions: [{ ...ACTION, id: 'built-in-commit-push', label: 'Commit and push', kind: 'send-current', payload: 'Commit and push', isBuiltIn: true }] }),
    })
    const actions = new SessionQuickActions(link)
    expect(await actions.offer({ threadId: 't1', projectId: 'p1' })).toBe(true)
    expect((await actions.list({ threadId: 't1', projectId: 'p1' })).actions.map((action) => action.label)).toEqual(['Commit and push'])
    // Never the routed rows, which need the grant a computer gives its other computers.
    expect(calls.filter((call) => call.method.startsWith('routed.'))).toEqual([])
    expect(calls.filter((call) => call.method === 'quickActions.list').map((call) => call.params)).toEqual([{ threadId: 't1' }, { threadId: 't1' }])
  })

  it('says why an older computer refuses a phone without that grant its project’s actions', async () => {
    const actions = new SessionQuickActions(fakeLink({
      'net.info': () => ({ remote: ['threads.get'], routed: { 'projects.quickActions': 1 } }),
      'routed.projects.quickActions': () => { throw new NetError('forbidden', 'capability', { reason: 'capability' }) },
    }).link)
    expect(await actions.offer({ threadId: 't1', projectId: 'p1' })).toBe('Needs the access this computer gives its other computers')
  })

  it('says when no window there has shared its actions for every project yet', async () => {
    const actions = new SessionQuickActions(fakeLink({
      'net.info': () => ({ routed: { 'quickActions.list': 1 } }),
      'routed.quickActions.list': () => ok({ windowCopy: false, actions: [ACTION] }),
    }).link)
    expect(await actions.list({ threadId: 't1' })).toEqual({ actions: [{ id: 'qa-1', label: 'Run tests', kind: 'bash', payload: 'npm test' }], missing: 'noWindow' })
  })

  it('falls back to the project’s own actions on an older computer', async () => {
    const { link, calls } = fakeLink({
      'net.info': () => ({ routed: { 'projects.quickActions': 1 } }),
      'routed.projects.quickActions': () => ok({ version: 3, actions: [ACTION, { ...ACTION, id: 'bad id!' }] }),
    })
    const actions = new SessionQuickActions(link)
    expect(await actions.list({ threadId: 't1', projectId: 'p1' })).toEqual({ actions: [{ id: 'qa-1', label: 'Run tests', kind: 'bash', payload: 'npm test', projectId: 'p1' }], missing: 'outdated' })
    // A thread with no project has none there, with no read made.
    expect(await actions.list({ threadId: 't2' })).toEqual({ actions: [], missing: 'outdated' })
    expect(calls.filter((call) => call.method.startsWith('routed.')).map((call) => [call.method, call.params])).toEqual([['routed.projects.quickActions', { projectId: 'p1' }]])
  })

  it('offers the panel only when the computer has a read and lets this phone make it', async () => {
    const none = new SessionQuickActions(fakeLink({ 'net.info': () => ({ routed: { 'review.files': 1 } }) }).link)
    expect(await none.offer({ threadId: 't1', projectId: 'p1' })).toBeUndefined()

    const { link, calls } = fakeLink({
      'net.info': () => ({ routed: { 'quickActions.list': 1 } }),
      'routed.quickActions.list': (params) => {
        if (params.threadId === 't-hidden') throw new NetError('forbidden', 'not shared')
        if (params.threadId === 't-view') throw new NetError('forbidden', 'needs work access', { reason: 'work_off' })
        return ok({ windowCopy: true, actions: [] })
      },
    })
    const actions = new SessionQuickActions(link)
    expect(await actions.offer({ threadId: 't1' })).toBe(true)
    expect(await actions.offer({ threadId: 't-hidden' })).toBe('This computer does not share its actions with this phone')
    expect(await actions.offer({ threadId: 't-view' })).toBe('This computer lets this phone view threads only')
    // Asked once per thread, and net.info once.
    await actions.offer({ threadId: 't1' })
    expect(calls.filter((call) => call.method === 'net.info')).toHaveLength(1)
    expect(calls.filter((call) => call.method === 'routed.quickActions.list' && call.params.threadId === 't1')).toHaveLength(1)

    // An older computer offers a thread with no project the panel, which says so, with no read made.
    const older = fakeLink({ 'net.info': () => ({ routed: { 'projects.quickActions': 1 } }) })
    expect(await new SessionQuickActions(older.link).offer({ threadId: 't1' })).toBe(true)
    expect(older.calls.filter((call) => call.method.startsWith('routed.'))).toHaveLength(0)
  })

  it('asks again after a failure that was not a refusal', async () => {
    let fail = true
    const actions = new SessionQuickActions(fakeLink({
      'net.info': () => ({ routed: { 'quickActions.list': 1 } }),
      'routed.quickActions.list': () => {
        if (fail) { fail = false; throw new NetError('peer_offline') }
        return ok({ windowCopy: true, actions: [] })
      },
    }).link)
    await expect(actions.offer({ threadId: 't1' })).rejects.toMatchObject({ code: 'peer_offline' })
    expect(await actions.offer({ threadId: 't1' })).toBe(true)
  })

  it('names each kind as the desktop does', () => {
    expect(quickActionKindLabel('send-current')).toBe('Send here')
    expect(quickActionKindLabel('send-new-chat')).toBe('New thread + send')
    expect(quickActionKindLabel('bash')).toBe('Run command')
    expect(readQuickAction(null)).toBeUndefined()
  })
})

describe('typing into a terminal without a screen', () => {
  it('numbers the input after what the computer already has from this phone', async () => {
    const { link, calls } = fakeLink({
      'routed.pty.lookup': () => ok({ ptyId: 'pty-9', threadId: 't1', alive: true, lastSeq: 4 }),
      'routed.pty.write': () => ok({ ok: true }),
    })
    await new SessionTerminals(link).type('t1', 'pty-9', 'npm test\r')
    expect(calls.map((call) => [call.method, call.params])).toEqual([
      ['routed.pty.lookup', { threadId: 't1', ptyId: 'pty-9' }],
      ['routed.pty.write', { threadId: 't1', ptyId: 'pty-9', seq: 5, data: 'npm test\r' }],
    ])
  })

  it('fails when the terminal is gone or the computer already had the number', async () => {
    const gone = fakeLink({ 'routed.pty.lookup': () => ok({ ptyId: 'pty-9', alive: false, lastSeq: 0 }) })
    await expect(new SessionTerminals(gone.link).type('t1', 'pty-9', 'ls\r')).rejects.toMatchObject({ code: 'pty_not_found' })
    expect(gone.calls.some((call) => call.method === 'routed.pty.write')).toBe(false)

    const duplicate = fakeLink({
      'routed.pty.lookup': () => ok({ ptyId: 'pty-9', alive: true, lastSeq: 0 }),
      'routed.pty.write': () => ok({ ok: true, duplicate: true, lastSeq: 1 }),
    })
    await expect(new SessionTerminals(duplicate.link).type('t1', 'pty-9', 'ls\r')).rejects.toMatchObject({ code: 'outcome_uncertain' })
  })
})
