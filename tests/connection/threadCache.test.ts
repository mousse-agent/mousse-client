// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { RealComputerSession } from '../../src/connection/computerSession'
import { memoryThreadCacheBackend, ThreadCache, THREAD_CACHE_FORMAT, type CachedThread, type ThreadCacheScope } from '../../src/connection/threadCache'
import type { ChatItem, ComputerLists, ThreadDisplayState } from '../../src/connection/types'
import { fakeComputer, message, until } from './helpers'

function entry(texts: string[]): CachedThread {
  return {
    state: { messages: texts.map((text, index) => message(`m${index + 1}`, index % 2 ? 'assistant' : 'user', text, 1_000 + index)) },
    savedAt: 1,
  }
}

function clock() {
  let now = 1_000
  return () => ++now
}

describe('thread cache', () => {
  it('keeps the most recently used threads and evicts whole threads beyond the count', async () => {
    const backend = memoryThreadCacheBackend()
    const cache = new ThreadCache(backend, { maxThreads: 3, now: clock() })
    const scope = cache.scope('acct', 'node')
    for (const id of ['t1', 't2', 't3']) scope.write(id, entry([id]))
    await cache.settle()
    // Opening t1 makes it recent, so t2 is the least recently used when t4 arrives.
    expect(scope.peek('t1')).toBeDefined()
    scope.write('t4', entry(['t4']))
    await cache.settle()
    const threads = [...backend.index.values()].map((row) => row.threadId).sort()
    expect(threads).toEqual(['t1', 't3', 't4'])
    expect(backend.data.size).toBe(3)
    expect(scope.peek('t2')).toBeUndefined()
  })

  it('stays under the size cap and keeps oversized threads in memory only', async () => {
    const backend = memoryThreadCacheBackend()
    const big = 'x'.repeat(4_000)
    const cache = new ThreadCache(backend, { maxBytes: 10_000, maxThreadBytes: 6_000, now: clock() })
    const scope = cache.scope('acct', 'node')
    scope.write('t1', entry([big]))
    scope.write('t2', entry([big]))
    scope.write('t3', entry([big]))
    await cache.settle()
    expect([...backend.index.values()].map((row) => row.threadId).sort()).toEqual(['t2', 't3'])
    expect((await cache.usage()).bytes).toBeLessThanOrEqual(10_000)

    // Too large for the phone's storage: it stays in memory, and the older saved copy goes.
    scope.write('t3', entry([big, big]))
    await cache.settle()
    expect(backend.index.has(JSON.stringify(['acct', 'node', 't3']))).toBe(false)
    expect(scope.peek('t3')?.state.messages).toHaveLength(2)
  })

  it('reads saved threads after a restart, and drops those saved in an older format', async () => {
    const backend = memoryThreadCacheBackend()
    const first = new ThreadCache(backend)
    first.scope('acct', 'node').write('t1', entry(['Hi', 'Hello']))
    await first.settle()

    const second = new ThreadCache(backend)
    const scope = second.scope('acct', 'node')
    expect(scope.peek('t1')).toBeUndefined()
    expect((await scope.read('t1'))?.state.messages.map((entry) => entry.content)).toEqual(['Hi', 'Hello'])
    expect(scope.peek('t1')).toBeDefined()

    const key = JSON.stringify(['acct', 'node', 't2'])
    backend.index.set(key, { key, format: THREAD_CACHE_FORMAT - 1, accountId: 'acct', nodeId: 'node', threadId: 't2', bytes: 2, usedAt: 1, savedAt: 1 })
    backend.data.set(key, '{}')
    const third = new ThreadCache(backend)
    expect(await third.scope('acct', 'node').read('t2')).toBeUndefined()
    await third.settle()
    expect(backend.index.has(key)).toBe(false)
  })

  it('names the entries of one computer used last, the latest first', async () => {
    const cache = new ThreadCache(memoryThreadCacheBackend(), { now: clock() })
    const scope = cache.scope('acct', 'node')
    for (const id of ['t1', 't2', 't3']) scope.write(id, entry([id]))
    for (const [account, node] of [['acct', 'other'], ['else', 'node']] as const) cache.scope(account, node).write('t4', entry(['t4']))
    await cache.settle()
    expect(scope.peek('t1')).toBeDefined()
    await cache.settle()
    expect(await scope.recent(2)).toEqual(['t1', 't3'])
    expect(await scope.recent(9)).toEqual(['t1', 't3', 't2'])
  })

  it('clears an account on sign-out and one computer on removal, and ignores later writes from old sessions', async () => {
    const backend = memoryThreadCacheBackend()
    const cache = new ThreadCache(backend)
    const studio = cache.scope('acct', 'studio')
    const laptop = cache.scope('acct', 'laptop')
    const other = cache.scope('other', 'studio')
    studio.write('t1', entry(['a']))
    laptop.write('t1', entry(['b']))
    other.write('t1', entry(['c']))
    await cache.settle()
    expect(backend.data.size).toBe(3)

    await cache.clearComputer('acct', 'studio')
    expect(studio.peek('t1')).toBeUndefined()
    expect(laptop.peek('t1')).toBeDefined()
    expect([...backend.index.values()].map((row) => `${row.accountId}/${row.nodeId}`).sort()).toEqual(['acct/laptop', 'other/studio'])
    // A session that was open before the removal saves as it closes: nothing lands.
    studio.write('t1', entry(['late']))
    await cache.settle()
    expect(backend.data.size).toBe(2)
    expect(cache.scope('acct', 'studio').peek('t1')).toBeUndefined()

    await cache.clearAccount('acct')
    laptop.write('t2', entry(['late']))
    await cache.settle()
    expect([...backend.index.values()].map((row) => row.accountId)).toEqual(['other'])
    expect(await cache.scope('acct', 'laptop').read('t1')).toBeUndefined()
    expect(other.peek('t1')).toBeDefined()
  })
})

function connect(cache: ThreadCacheScope) {
  const remote = fakeComputer()
  return { remote, session: new RealComputerSession({ nodeId: 'computer', leaf: remote.link, threadCache: cache }) }
}

type Seen = Array<{ items: ChatItem[]; state?: ThreadDisplayState }>
const texts = (seen: Seen) => seen.at(-1)?.items.map((item) => item.text)
const said = (entry: ReturnType<typeof message>) => ({ type: 'thread.message', data: { threadId: 't1', message: entry } })
/** No update ever showed an item twice or an empty thread. */
function steady(seen: Seen) {
  for (const { items } of seen) {
    expect(items.length).toBeGreaterThan(0)
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length)
  }
}

describe('opening threads from the cache', () => {
  it('shows the saved thread at once, then takes the thread whole from the computer', async () => {
    const scope = new ThreadCache(memoryThreadCacheBackend()).scope('acct', 'studio')

    // First visit: the thread comes from the computer and is saved when it is left.
    const first = connect(scope)
    const firstSeen: Seen = []
    const close = first.session.openThread('t1', (items) => firstSeen.push({ items }))
    const view = await first.remote.view('thread')
    view.full({ thread: { id: 't1' }, messages: [message('m1', 'user', 'Hi')] })
    view.send(said(message('m2', 'assistant', 'Hello', 2_000)))
    await until(() => firstSeen.at(-1)?.items.length === 2)
    close()
    await until(() => scope.peek('t1')?.state.messages.length === 2)
    first.session.close()

    // Second visit, on a new session: the saved thread draws before the computer answers, and is never gone on from.
    const second = connect(scope)
    const seen: Seen = []
    second.session.openThread('t1', (items, state) => seen.push({ items, state }))
    expect(texts(seen)).toEqual(['Hi', 'Hello'])
    expect(seen.at(-1)?.state?.live).toBe('loading')
    const again = await second.remote.view('thread')
    expect(again.after).toBeUndefined()
    again.full({ messages: [message('m1', 'user', 'Hi'), message('m2', 'assistant', 'Hello', 2_000), message('m3', 'user', 'Thanks', 3_000)] })
    await until(() => seen.at(-1)?.items.length === 3)
    expect(seen.at(-1)?.state?.live).toBeUndefined()
    // The saved copy stayed on screen until the computer's own state replaced it in one step.
    expect(new Set(seen.map(({ items }) => items.length))).toEqual(new Set([2, 3]))
    steady(seen)
    second.session.close()
  })

  it('never saves what a thread does now: its turn, its questions, its queue', async () => {
    const scope = new ThreadCache(memoryThreadCacheBackend()).scope('acct', 'studio')
    const { session, remote } = connect(scope)
    const seen: Seen = []
    const close = session.openThread('t1', (items, state) => seen.push({ items, state }))
    const view = await remote.view('thread')
    view.full({
      thread: { id: 't1' },
      messages: [message('m1', 'user', 'Hi'), message('m2', 'assistant', 'Wor', 2_000, { streaming: true })],
      activeTurn: { active: true, running: true, runId: 'run-1' },
      pendingQuestions: [{ requestId: 'q1', threadId: 't1', questions: [{ id: 'a', prompt: 'Go?', options: [{ id: 'y', label: 'Yes' }] }] }],
      queue: [{ id: 'q1', content: 'Then this' }],
    })
    await until(() => seen.at(-1)?.state?.questions.length === 1)
    close()
    await until(() => !!scope.peek('t1'))
    expect(Object.keys(scope.peek('t1')!.state)).toEqual(['messages'])

    // Shown again, the reply saved half written is not being written.
    const later: Seen = []
    connect(scope).session.openThread('t1', (items, state) => later.push({ items, state }))
    expect(later[0]?.items.map((item) => [item.text, item.status])).toEqual([['Hi', 'done'], ['Wor', 'done']])
    expect(later[0]?.state).toEqual({ questions: [], live: 'loading' })
    session.close()
  })

  it('shows a copy read late from storage only while the computer has not answered', async () => {
    const backend = memoryThreadCacheBackend()
    const before = new ThreadCache(backend)
    before.scope('acct', 'studio').write('t1', entry(['Hi', 'Old']))
    await before.settle()
    const { session, remote } = connect(new ThreadCache({ ...backend, get: async (key) => (await new Promise((resolve) => setTimeout(resolve, 20)), backend.get(key)) }).scope('acct', 'studio'))
    const seen: Seen = []
    session.openThread('t1', (items, state) => seen.push({ items, state }))
    ;(await remote.view('thread')).full({ messages: [message('m1', 'user', 'Hi'), message('m2', 'assistant', 'New', 1_001)] })
    await until(() => texts(seen)?.[1] === 'New')
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(seen.flatMap(({ items }) => items.map((item) => item.text))).not.toContain('Old')
    session.close()
  })

  it('never saves a private, expiring, archived or no longer shared thread', async () => {
    const scope = new ThreadCache(memoryThreadCacheBackend()).scope('acct', 'studio')
    for (const mark of [{ expiresAt: '2026-12-23T10:00:00Z' }, { archivedAt: '2026-12-20T10:00:00Z' }, { incognito: true }, { localOnly: true }, { notShared: true }]) {
      const { session, remote } = connect(scope)
      const seen: Seen = []
      const close = session.openThread('t1', (items) => seen.push({ items }))
      const view = await remote.view('thread')
      view.full({ thread: { id: 't1', ...mark }, messages: [message('m1', 'user', 'Hi')] })
      view.send(said(message('m2', 'assistant', 'Hello', 2_000)))
      await until(() => seen.at(-1)?.items.length === 2)
      close()
      await until(() => view.closed())
      expect(await scope.read('t1')).toBeUndefined()
      session.close()
    }
  })

  it('drops the copy of an open thread that is archived, and saves it again once it is not', async () => {
    const scope = new ThreadCache(memoryThreadCacheBackend()).scope('acct', 'studio')
    scope.write('t1', entry(['Hi']))
    const { session, remote } = connect(scope)
    const seen: Seen = []
    const close = session.openThread('t1', (items) => seen.push({ items }))
    const view = await remote.view('thread')
    const metadata = (thread: object) => ({ type: 'thread.metadata', data: { threadId: 't1', thread: { id: 't1', ...thread } } })
    view.full({ thread: { id: 't1' }, messages: [message('m1', 'user', 'Hi')] })
    view.send(metadata({ archivedAt: '2026-12-20T10:00:00Z' }), said(message('m2', 'assistant', 'Hello', 2_000)))
    await until(() => seen.at(-1)?.items.length === 2)
    expect(await scope.read('t1')).toBeUndefined()
    view.send(metadata({}))
    view.send(said(message('m3', 'user', 'Thanks', 3_000)))
    await until(() => seen.at(-1)?.items.length === 3)
    close()
    await until(() => scope.peek('t1')?.state.messages.length === 3)
    session.close()
  })

  it('drops the copy of a thread that is archived or gets an expiry while it is not open', async () => {
    const scope = new ThreadCache(memoryThreadCacheBackend()).scope('acct', 'studio')
    for (const id of ['t1', 't2', 't3', 't4']) scope.write(id, entry([id]))
    const { session, remote } = connect(scope)
    const seen: ComputerLists[] = []
    session.watchLists({ lists: (lists) => seen.push(lists) })
    const row = (id: string, mark: object = {}) => ({ id, name: id, updatedAt: '2026-01-01T00:00:00Z', ...mark })
    const view = await remote.view('lists')
    const saved = () => ['t1', 't2', 't3', 't4'].filter((id) => scope.peek(id))
    view.full({ projects: [], threads: [row('t1'), row('t2'), row('t3'), row('t4', { archivedAt: '2026-01-02T00:00:00Z' })], chats: [], bots: [] })
    await until(() => seen.length === 1)
    expect(saved()).toEqual(['t1', 't2', 't3'])
    view.send({ type: 'lists.thread', data: { id: 't2', thread: row('t2', { archivedAt: '2026-01-02T00:00:00Z' }) } })
    await until(() => seen.length === 2)
    expect(saved()).toEqual(['t1', 't3'])
    view.send({ type: 'lists.thread', data: { id: 't3', thread: row('t3', { expiresAt: '2026-12-23T10:00:00Z' }) } })
    await until(() => seen.length === 3)
    expect(saved()).toEqual(['t1'])
    // They are still listed: only their copies go.
    expect(seen.at(-1)!.threads.map((thread) => thread.id)).toEqual(['t1', 't2', 't3', 't4'])
    session.close()
  })

  it('takes the shown and saved thread away when the computer no longer lets this phone read it', async () => {
    const scope = new ThreadCache(memoryThreadCacheBackend()).scope('acct', 'studio')
    scope.write('t1', entry(['Hi', 'Hello']))
    const { session, remote } = connect(scope)
    const seen: Seen = []
    session.openThread('t1', (items, state) => seen.push({ items, state }))
    expect(texts(seen)).toEqual(['Hi', 'Hello'])
    ;(await remote.view('thread')).end({ code: 'stream_unknown' })
    await until(() => !!seen.at(-1)?.state?.accessError)
    expect(seen.at(-1)?.items).toEqual([])
    expect(scope.peek('t1')).toBeUndefined()
    expect(await scope.read('t1')).toBeUndefined()
    session.close()
  })
})

describe('reading recent threads ahead', () => {
  it('reads their saved copies into memory once the lists are here, and opens none of them', async () => {
    const backend = memoryThreadCacheBackend()
    const earlier = new ThreadCache(backend)
    earlier.scope('acct', 'studio').write('t4', entry(['Saved t4']))
    await earlier.settle()
    const scope = new ThreadCache(backend).scope('acct', 'studio')
    const { session, remote } = connect(scope)
    const stop = session.watchLists({ lists: () => undefined })
    const threads = ['t1', 't4'].map((id) => ({ id, name: id, messageCount: 2, updatedAt: '2026-01-01T00:00:00Z' }))
    ;(await remote.view('lists')).full({ projects: [], threads, chats: [], devices: [], models: [], bots: [], chips: {} })
    await until(() => !!scope.peek('t4'), 200)
    expect(remote.viewed()).toBe(false)
    // Opening it draws the copy on the first call.
    const seen: Seen = []
    session.openThread('t4', (items) => seen.push({ items }))
    expect(texts(seen)).toEqual(['Saved t4'])
    stop()
    session.close()
  })
})
