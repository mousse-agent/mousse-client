import { describe, expect, it, vi } from 'vitest'
import { listThread } from '../../src/connection/lists'
import { OLDER_ARCHIVE, SessionThreadActions, ThreadBusyError } from '../../src/connection/threadActions'
import { NetError } from '../../src/net/errors'

// The thread menu's calls, as the computer's phone methods take them (mousse/src/mms/bridge/remote/dto.ts).

function actions(answer: (method: string, params: Record<string, unknown>) => unknown = () => ({ thread: {} })) {
  const rpc = vi.fn(async (method: string, params: Record<string, unknown>, _options?: { idem?: string }) => answer(method, params))
  return { rpc, menu: new SessionThreadActions(rpc) }
}

describe('thread menu calls', () => {
  it('sends each change with the params the computer accepts, once each with its own idem', async () => {
    const { rpc, menu } = actions()
    await menu.rename('t1', '  New name ')
    await menu.pin('t1', true)
    await menu.regenerateTitle('t1')
    await menu.setExpiry('t1', '2026-11-21T10:00:00.000Z', true)
    await menu.setExpiry('t1', null, true)
    await menu.setMute('t1', true)
    await menu.setMute('t1', false)
    await menu.setHide('t1', { mode: 'until', until: '2026-11-21T10:00:00.000Z' })
    await menu.setHide('t1', { mode: 'until_reply' })
    await menu.setHide('t1', { mode: 'forever' })
    await menu.setHide('t1', null)
    expect(rpc.mock.calls.map(([method, params]) => [method, params])).toEqual([
      ['threads.rename', { threadId: 't1', name: 'New name' }],
      ['threads.pin', { threadId: 't1', pinned: true }],
      ['threads.regenerateTitle', { threadId: 't1' }],
      ['threads.setExpiry', { threadId: 't1', expiresAt: '2026-11-21T10:00:00.000Z', stopsRun: true }],
      ['threads.setExpiry', { threadId: 't1', expiresAt: null }],
      ['threads.setMute', { threadId: 't1', muted: true }],
      ['threads.setMute', { threadId: 't1', muted: false }],
      ['threads.setHide', { threadId: 't1', hide: { mode: 'until', until: '2026-11-21T10:00:00.000Z' } }],
      ['threads.setHide', { threadId: 't1', hide: { mode: 'until_reply' } }],
      ['threads.setHide', { threadId: 't1', hide: { mode: 'forever' } }],
      ['threads.setHide', { threadId: 't1', hide: null }],
    ])
    const idems = rpc.mock.calls.map(([, , options]) => options?.idem)
    expect(new Set(idems).size).toBe(idems.length)
  })

  it('refuses an empty name before asking the computer', async () => {
    const { rpc, menu } = actions()
    await expect(menu.rename('t1', '   ')).rejects.toThrow('Write a name first.')
    expect(rpc).not.toHaveBeenCalled()
  })

  it('reads what the computer offers from net.info, once, and an older computer offers no extras', async () => {
    // As the desktop answers: phone methods under `remote`, routed methods with their versions under `routed`.
    const current = actions((method) => (method === 'net.info' ? { v: 1, remote: ['threads.rename', 'threads.archive', 'threads.regenerateTitle', 'threads.setExpiry', 'threads.setMute', 'threads.setHide'], routed: {} } : {}))
    expect(await current.menu.support()).toEqual({ regenerateTitle: true, expiry: true, markSeen: false, archiveGuard: true, mute: true, hide: true })
    await current.menu.support()
    expect(current.rpc).toHaveBeenCalledTimes(1)

    const withoutList = actions(() => ({ v: 1, version: '0.1.2', routed: {} }))
    expect(await withoutList.menu.support()).toEqual({ regenerateTitle: false, expiry: false, markSeen: false, archiveGuard: false, mute: false, hide: false })

    const beforeNetInfo = actions(() => { throw new NetError('forbidden') })
    expect(await beforeNetInfo.menu.support()).toEqual({ regenerateTitle: false, expiry: false, markSeen: false, archiveGuard: false, mute: false, hide: false })
  })

  it('says why a change failed in plain words', async () => {
    const refused = actions(() => ({ ok: false, error: 'An expiry must be at least a minute away' }))
    await expect(refused.menu.setExpiry('t1', '2026-11-14T00:00:00.000Z', false)).rejects.toThrow('An expiry must be at least a minute away')
    const gone = actions(() => { throw new NetError('stream_unknown') })
    await expect(gone.menu.pin('t1', true)).rejects.toThrow('This thread is gone from the computer.')
    const unsure = actions(() => { throw new NetError('outcome_uncertain') })
    await expect(unsure.menu.pin('t1', true)).rejects.toThrow('The computer couldn’t confirm this.')
  })
})

describe('archive and mark seen as a desktop takes them from a phone', () => {
  const desktop = (reply: (method: string, params: Record<string, unknown>) => unknown, remote = ['threads.archive', 'threads.settle']) =>
    actions((method, params) => (method === 'net.info' ? { v: 1, remote, routed: { 'threads.markSeen': 1, 'threads.archive': 3 } } : reply(method, params)))

  it('archives with threads.archive, sending force only when asked', async () => {
    const { rpc, menu } = desktop(() => ({ thread: {} }))
    await menu.archive('t1', true)
    await menu.archive('t1', true, true)
    await menu.archive('t1', false, true)
    const sent = rpc.mock.calls.filter(([method]) => method === 'threads.archive')
    expect(sent.map(([method, params]) => [method, params])).toEqual([
      ['threads.archive', { threadId: 't1', archived: true }],
      ['threads.archive', { threadId: 't1', archived: true, force: true }],
      ['threads.archive', { threadId: 't1', archived: false }],
    ])
    expect(sent.every(([, , options]) => !!options?.idem)).toBe(true)
  })

  /** A desktop whose archive answer is lost, then reports the thread as `now` says. */
  const uncertain = (now: { archived: boolean; working: boolean } | 'unreadable') => desktop((method) => {
    if (method === 'threads.archive') throw new NetError('outcome_uncertain')
    if (now === 'unreadable') throw new NetError('peer_offline')
    if (method === 'threads.get') return { thread: { id: 't1', ...(now.archived ? { settledAt: '2026-12-07T00:00:00.000Z' } : {}) } }
    if (method === 'orchestrator.isTurnActive') return { active: now.working }
    return {}
  })

  it('reconciles an archive it could not confirm against the thread as it is now', async () => {
    // It happened after all.
    await expect(uncertain({ archived: true, working: false }).menu.archive('t1', true)).resolves.toBeUndefined()
    // Still open with a turn running: the person decides, from that fresh state.
    const busy = await uncertain({ archived: false, working: true }).menu.archive('t1', true).catch((caught: unknown) => caught)
    expect(busy).toBeInstanceOf(ThreadBusyError)
    // Open and idle, or unreadable: unknown, never a reason to stop anything.
    await expect(uncertain({ archived: false, working: false }).menu.archive('t1', true)).rejects.toThrow('The computer couldn’t confirm this.')
    await expect(uncertain('unreadable').menu.archive('t1', true)).rejects.toThrow('The computer couldn’t confirm this.')
  })

  it('says what an archive the computer refused would stop', async () => {
    const blockers = [{ kind: 'wake', label: 'Wake-up', at: '2026-12-24T15:00:00.000Z' }, { kind: 'command', label: 'npm run dev' }, { kind: 'odd' }]
    const { menu } = desktop(() => { throw new NetError('thread_busy', 'Not archived: a wake-up is still set, and 1 more', { details: { blockers } }) })
    const refused = await menu.archive('t1', true).catch((caught: unknown) => caught)
    expect(refused).toBeInstanceOf(ThreadBusyError)
    expect(refused).toMatchObject({ blockers: [{ label: 'Wake-up', at: '2026-12-24T15:00:00.000Z' }, { label: 'npm run dev' }] })
  })

  it('never asks again after a confirmed Stop and archive it could not confirm', async () => {
    const after = uncertain({ archived: false, working: true })
    await expect(after.menu.archive('t1', true, true)).rejects.toThrow('The computer couldn’t confirm this.')
    expect(after.rpc.mock.calls.filter(([method]) => method === 'threads.archive')).toHaveLength(1)
  })

  it('on an older computer archives only with the person’s say-so, and unarchives freely', async () => {
    const { rpc, menu } = desktop(() => ({ thread: {} }), ['threads.settle'])
    const asked = await menu.archive('t1', true).catch((caught: unknown) => caught)
    expect(asked).toBeInstanceOf(ThreadBusyError)
    expect((asked as Error).message).toBe(OLDER_ARCHIVE)
    expect(rpc.mock.calls.some(([method]) => method === 'threads.settle')).toBe(false)
    await menu.archive('t1', true, true)
    await menu.archive('t1', false)
    expect(rpc.mock.calls.filter(([method]) => method === 'threads.settle').map(([, params]) => params)).toEqual([
      { threadId: 't1', settled: true },
      { threadId: 't1', settled: false },
    ])
    expect(await menu.support()).toMatchObject({ archiveGuard: false })
  })

  it('treats a net.info it could not read as unknown: no archive, asked again next time', async () => {
    let fail = true
    const { rpc, menu } = actions((method) => {
      if (method === 'net.info') {
        if (fail) throw new NetError('peer_offline')
        return { v: 1, remote: ['threads.archive'], routed: {} }
      }
      return { thread: {} }
    })
    await expect(menu.archive('t1', true)).rejects.toThrow('Couldn’t check what Mousse on the computer can do.')
    expect(rpc.mock.calls.some(([method]) => method === 'threads.settle' || method === 'threads.archive')).toBe(false)
    fail = false
    await menu.archive('t1', true)
    expect(rpc.mock.calls.at(-1)?.slice(0, 2)).toEqual(['threads.archive', { threadId: 't1', archived: true }])
    // A computer from before net.info (it refuses the call) is an older one.
    const older = actions((method) => { if (method === 'net.info') throw new NetError('forbidden'); return {} })
    await expect(older.menu.archive('t1', true)).rejects.toBeInstanceOf(ThreadBusyError)
  })

  it('offers mark seen only when the computer lets the phone call it, without touching a thread', async () => {
    // A phone without the `settings` grant: every routed method is refused outright.
    const refused = desktop((method) => { if (method.startsWith('routed.')) throw new NetError('forbidden'); return {} })
    expect(await refused.menu.support()).toMatchObject({ markSeen: false, archiveGuard: true })
    expect(refused.rpc.mock.calls.find(([method]) => method === 'routed.threads.markSeen')?.[1]).toEqual({ threadId: 'mousse-phone-probe' })

    const granted = desktop(() => ({ ok: true, result: { seen: false } }))
    expect(await granted.menu.support()).toMatchObject({ markSeen: true })
    await granted.menu.markSeen('t1')
    expect(granted.rpc.mock.calls.at(-1)?.slice(0, 2)).toEqual(['routed.threads.markSeen', { threadId: 't1' }])

    // Let through to the ownership check: the made-up thread is not found.
    const notFound = desktop(() => ({ ok: false, error: { code: 'thread_not_found', message: 'Thread not found' } }))
    expect(await notFound.menu.support()).toMatchObject({ markSeen: true })

    // Any other answer is not a yes.
    for (const reply of [{ ok: true, result: { seen: true } }, { ok: true, result: {} }, { ok: false, error: { code: 'forbidden' } }, { ok: false }, { seen: true }])
      expect(await desktop(() => reply).menu.support()).toMatchObject({ markSeen: false, archiveGuard: true })
    // An engine link hands over the routed result itself, already unwrapped.
    expect(await desktop(() => ({ seen: false })).menu.support()).toMatchObject({ markSeen: true })

    const notListed = actions((method) => (method === 'net.info' ? { v: 1, remote: [], routed: {} } : {}))
    expect(await notListed.menu.support()).toMatchObject({ markSeen: false })
    expect(notListed.rpc).toHaveBeenCalledTimes(1)
  })

  it('reads the routed mark seen envelope and its refusal', async () => {
    const gone = desktop(() => ({ ok: false, error: { code: 'thread_not_found', message: 'Thread not found' } }))
    await expect(gone.menu.markSeen('t1')).rejects.toThrow('Thread not found')
  })
})

describe('a listed thread', () => {
  it('carries when it deletes itself, and only a valid time', () => {
    const base = { id: 't1', name: 'One', updatedAt: '2026-11-14T10:00:00.000Z', startedAt: '2026-11-14T10:00:00.000Z' }
    expect(listThread({ ...base, expiresAt: '2026-11-21T10:00:00.000Z', expiryStopsRun: true })).toMatchObject({ expiresAt: '2026-11-21T10:00:00.000Z', expiryStopsRun: true })
    expect(listThread({ ...base, expiresAt: 'soon', expiryStopsRun: true })).not.toHaveProperty('expiresAt')
    expect(listThread({ ...base, expiresAt: 'soon', expiryStopsRun: true })).not.toHaveProperty('expiryStopsRun')
    expect(listThread(base)).not.toHaveProperty('expiresAt')
  })
})
