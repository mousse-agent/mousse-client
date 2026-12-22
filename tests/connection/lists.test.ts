// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { RealComputerSession } from '../../src/connection/computerSession'
import { ComputerStore, flushSavedLists, memoryListsCache } from '../../src/connection/computerStore'
import { LISTS_THREAD_ID, ListsWatch, isThreadUserHidden, listThread, parseLists, shownStatus } from '../../src/connection/lists'
import { triageMatches } from '../../src/ui/sidebar/model'
import { unreadTargets } from '../../src/ui/sidebar/batch'
import { manualNetworkSignals } from '../../src/connection/networkSignals'
import type { ComputerLists, ComputerSession, ListsHandlers, SessionEndReason, SessionState } from '../../src/connection/types'
import { isUnreachable, unreachable } from '../../src/connection/types'
import { NetError } from '../../src/net/errors'
import { newId } from '../../src/net/canonical'
import { fakeComputer, snapshotBodies, until } from './helpers'

async function setup() {
  const computer = { node: 'computer' }
  const remote = fakeComputer(computer.node)
  const leaf = remote.link
  return { session: new RealComputerSession({ nodeId: computer.node, leaf }), remote, leaf }
}

const at = '2026-10-21T10:00:00.000Z'
function desktopLists(extra: Partial<Record<string, unknown>> = {}) {
  return {
    kind: 'mousse.lists',
    version: 1,
    projects: [{ id: 'p1', name: 'Mousse', path: '/src/mousse', order: 0 }],
    threads: [
      { id: 't1', name: 'Relay backoff', projectId: 'p1', createdAt: at, updatedAt: at, order: 1, startedAt: at, pinnedAt: at },
      { id: 'ct', name: 'Reviewer', createdAt: at, updatedAt: at, order: 0, startedAt: at },
    ],
    status: { t1: { state: 'processing', since: at }, gone: { state: 'nonsense' } },
    chats: [{ id: 'c1', kind: 'direct', name: 'Reviewer', threadId: 'ct', agents: ['Reviewer'], updatedAt: at, preview: 'Hi' }],
    ...extra,
  }
}

function records(remote: ReturnType<typeof fakeComputer>, stream: string, value: unknown) {
  return snapshotBodies(LISTS_THREAD_ID, value).map(({ type, body }) => remote.record(stream, type, body))
}

describe('lists from the desktop', () => {
  it('keeps Waiting and Paused where a computer reports them', () => {
    const lists = parseLists(desktopLists({ status: { t1: { state: 'waiting', since: at }, ct: { state: 'paused' } } }), 5)!
    expect(lists.status).toEqual({ t1: { state: 'waiting', since: Date.parse(at) }, ct: { state: 'paused' } })
  })

  it('reads the desktop lists and drops what it does not understand', () => {
    const lists = parseLists(desktopLists(), 5)!
    expect(lists.receivedAt).toBe(5)
    expect(lists.projects).toEqual([{ id: 'p1', name: 'Mousse', path: '/src/mousse', order: 0, pinned: false }])
    expect(lists.threads[0]).toMatchObject({ id: 't1', title: 'Relay backoff', projectId: 'p1', pinned: true, settled: false, started: true, order: 1 })
    expect(lists.status).toEqual({ t1: { state: 'processing', since: Date.parse(at) } })
    expect(lists.chats).toEqual([{ id: 'c1', kind: 'direct', name: 'Reviewer', threadId: 'ct', network: false, agents: ['Reviewer'], updatedAt: Date.parse(at), preview: 'Hi' }])
    expect(parseLists({ ...desktopLists(), version: 2 })).toBeUndefined()
    expect(parseLists({ kind: 'thread' })).toBeUndefined()
  })

  it('reads a thread as archived from archivedAt, or from settledAt as an older desktop names it', () => {
    const base = { createdAt: at, updatedAt: at, order: 0, startedAt: at }
    expect(listThread({ ...base, id: 'a', name: 'Archived', archivedAt: at })).toMatchObject({ settled: true })
    expect(listThread({ ...base, id: 's', name: 'Archived, older desktop', settledAt: at })).toMatchObject({ settled: true })
    expect(listThread({ ...base, id: 'o', name: 'Open' })).toMatchObject({ settled: false })
  })

  it('reads hidden, bot-started, answered-as and Automation manager threads', () => {
    const base = { createdAt: at, updatedAt: at, order: 0, startedAt: at }
    const lists = parseLists(desktopLists({ threads: [
      { id: 'h', name: 'Hidden', hidden: true, startedByBot: { botId: 'b1', name: 'Scout', node: 'n9' }, ...base },
      { id: 'r', name: 'Redacted', startedByBot: { botId: '', name: 'a bot' }, ...base },
      { id: 'q', name: 'Answered', answeredAs: { botId: 'b2', name: 'Helper' }, ...base },
      { id: 'm', name: 'Manager', automationManager: true, hidden: 'yes', answeredAs: { botId: '', name: 'x' }, ...base },
    ] }), 5)!
    const [h, r, q, m] = lists.threads
    expect(h).toMatchObject({ hidden: true, startedByBot: { botId: 'b1', name: 'Scout', node: 'n9' } })
    expect(r.startedByBot).toEqual({ botId: '', name: 'a bot' })
    expect(r.hidden).toBeUndefined()
    expect(q.answeredAs).toEqual({ botId: 'b2', name: 'Helper' })
    expect(m.automationManager).toBe(true)
    expect(m.hidden).toBeUndefined()
    expect(m.answeredAs).toBeUndefined()
  })

  it('reads user muted and hide settings and checks whether a hide is still active', () => {
    const base = { createdAt: at, updatedAt: at, order: 0, startedAt: at }
    const future = '2026-10-21T12:00:00.000Z'
    const now = Date.parse(at)
    expect(listThread({ ...base, id: 'm', name: 'Muted', muted: true })).toMatchObject({ muted: true })
    expect(listThread({ ...base, id: 'm2', name: 'Bad mute', muted: 'yes' })).not.toHaveProperty('muted')

    const until = listThread({ ...base, id: 'u', name: 'Until', hide: { mode: 'until', until: future } })!
    const reply = listThread({ ...base, id: 'r', name: 'Reply', hide: { mode: 'until_reply' } })!
    const forever = listThread({ ...base, id: 'f', name: 'Forever', hide: { mode: 'forever' } })!
    expect(until.hide).toEqual({ mode: 'until', until: future })
    expect(reply.hide).toEqual({ mode: 'until_reply' })
    expect(forever.hide).toEqual({ mode: 'forever' })

    expect(isThreadUserHidden(until, now)).toBe(true)
    expect(isThreadUserHidden(until, Date.parse(future))).toBe(false)
    expect(isThreadUserHidden(reply, Date.parse(future) + 1000)).toBe(true)
    expect(isThreadUserHidden(forever, Date.parse(future) + 1000)).toBe(true)
    expect(isThreadUserHidden({}, now)).toBe(false)

    // Invalid hide shapes are dropped cleanly.
    expect(listThread({ ...base, id: 'b1', name: 'Bad', hide: { mode: 'until', until: 'soon' } })).not.toHaveProperty('hide')
    expect(listThread({ ...base, id: 'b2', name: 'Bad', hide: { mode: 'later' } })).not.toHaveProperty('hide')
    expect(listThread({ ...base, id: 'b3', name: 'Bad', hide: 'forever' })).not.toHaveProperty('hide')
  })

  it('reads where a thread sits in its family', () => {
    const base = desktopLists()
    const row = (base.threads as Array<Record<string, unknown>>)[0]
    const lists = parseLists({
      ...base,
      threads: [
        { ...row, id: 's1', lineage: { relationship: 'subagent', parentThreadId: 't1', rootThreadId: 't1' } },
        { ...row, id: 's2', lineage: { relationship: 'side', parentThreadId: 't1' } },
        { ...row, id: 's3', lineage: { relationship: 'fork', parentThreadId: 't1' } },
      ],
    }, 5)!
    expect(lists.threads.map((thread) => [thread.parentId, thread.sideChat])).toEqual([['t1', undefined], [undefined, true], [undefined, undefined]])
  })

  it("reads a thread's pull request count and its model's provider", () => {
    const base = desktopLists()
    const row = (base.threads as Array<Record<string, unknown>>)[0]
    const pr = (number: number) => ({ number, url: `https://github.com/o/r/pull/${number}`, nameWithOwner: 'o/r' })
    const lists = parseLists({
      ...base,
      threads: [
        { ...row, id: 'a', pullRequests: [pr(1), pr(2)], pullRequest: { url: pr(3).url }, modelOverride: { instanceId: 'claude', name: 'Opus' } },
        { ...row, id: 'b', pullRequests: [pr(1)], pullRequest: { url: pr(1).url }, modelOverride: { llmProvider: 'codex' } },
        { ...row, id: 'c' },
      ],
    }, 5)!
    expect(lists.threads.map((thread) => [thread.prCount, thread.provider])).toEqual([[3, 'claude'], [1, 'codex'], [undefined, undefined]])
  })

  it('follows the live lists stream: snapshot, live replacements, and a full read when asked', async () => {
    const { session, remote, leaf } = await setup()
    const seen: ComputerLists[] = []
    const states: string[] = []
    const stop = session.watchLists({ lists: (lists) => seen.push(lists), state: (state) => states.push(state) })
    const open = await remote.next('rpc.request')
    expect(open).toMatchObject({ method: 'bridge.lists.open', params: {} })
    await remote.send({ t: 'rpc.result', id: open.id, result: { descriptor: { id: 'str_lists' }, head: { epoch: 1, seq: 0 } } })
    expect(await remote.next('snapshot.get')).toEqual({ t: 'snapshot.get', stream: 'str_lists' })
    await remote.snapshotChunk('str_lists', records(remote, 'str_lists', desktopLists()))
    expect(await remote.next('subscribe')).toMatchObject({ stream: 'str_lists', after: { epoch: 1, seq: 3 } })
    await until(() => seen.length === 1)
    expect(states.at(-1)).toBe('live')
    expect(seen[0].status.t1?.state).toBe('processing')

    // The run finishes on the computer: a new snapshot arrives on the stream.
    await remote.events('str_lists', records(remote, 'str_lists', desktopLists({ status: { t1: { state: 'completed' } } })))
    await until(() => seen.length === 2)
    expect(seen[1].status).toEqual({ t1: { state: 'completed' } })

    // A second watcher gets the current lists at once and shares the subscription.
    const late = vi.fn()
    session.watchLists({ lists: late })
    expect(late).toHaveBeenCalledWith(seen[1])

    // After a gap the computer asks for a snapshot: the phone reads everything again.
    await remote.send({ t: 'snapshotRequired', stream: 'str_lists', reason: 'cursorTooOld', head: { epoch: 2, seq: 9 } })
    expect(await remote.next('snapshot.get')).toEqual({ t: 'snapshot.get', stream: 'str_lists' })
    await remote.snapshotChunk('str_lists', records(remote, 'str_lists', desktopLists({ status: {} })))
    await until(() => seen.length === 3)
    expect(seen[2].status).toEqual({})
    stop()
    leaf.close()
  })

  it('polls an older desktop that has no lists stream', async () => {
    const { session, remote, leaf } = await setup()
    const seen: ComputerLists[] = []
    const states: string[] = []
    session.watchLists({ lists: (lists) => seen.push(lists), state: (state) => states.push(state) })
    const open = await remote.next('rpc.request')
    await remote.send({ t: 'rpc.result', id: open.id, error: { code: 'forbidden', message: 'forbidden', retryable: false } })
    await remote.answer('projects.list', { projects: [{ id: 'p1', name: 'Mousse', order: 0 }] })
    await remote.answer('threads.list', { threads: [{ id: 't1', name: 'Old', updatedAt: at, startedAt: at, order: 0 }] })
    await until(() => seen.length === 1)
    expect(states.at(-1)).toBe('polling')
    expect(seen[0]).toMatchObject({ chats: [], status: {}, threads: [{ id: 't1', title: 'Old' }] })
    leaf.close()
  })

  it('asks for the lists stream again while polling, and follows it with its bots once the computer opens it', async () => {
    const { remote, leaf } = await setup()
    let clock = 0
    const watch = new ListsWatch(leaf, 5, 1_000, () => clock)
    const seen: ComputerLists[] = []
    const states: string[] = []
    watch.add({ lists: (lists) => seen.push(lists), state: (state) => states.push(state) })
    watch.start()
    const refused = await remote.next('rpc.request')
    expect(refused).toMatchObject({ method: 'bridge.lists.open' })
    await remote.send({ t: 'rpc.result', id: refused.id, error: { code: 'forbidden', message: 'forbidden', retryable: false } })
    await remote.answer('projects.list', { projects: [] })
    await remote.answer('threads.list', { threads: [] })
    await until(() => seen.length === 1)
    expect(states.at(-1)).toBe('polling')
    expect(seen[0].bots).toEqual([])

    // Before the retry is due the next tick only polls.
    await remote.answer('projects.list', { projects: [] })
    await remote.answer('threads.list', { threads: [] })
    await until(() => seen.length === 2)

    // Once it is due, the stream is asked for again; now the computer opens it, bots and all.
    clock = 1_000
    const open = await remote.next('rpc.request')
    expect(open).toMatchObject({ method: 'bridge.lists.open', params: {} })
    await remote.send({ t: 'rpc.result', id: open.id, result: { descriptor: { id: 'str_lists' }, head: { epoch: 1, seq: 0 } } })
    await remote.next('snapshot.get')
    const bot = { id: 'bot-1', name: 'Server keeper', state: 'idle', stateText: '', unread: 0, createdAt: at }
    await remote.snapshotChunk('str_lists', records(remote, 'str_lists', desktopLists({ bots: [bot] })))
    await remote.next('subscribe')
    await until(() => states.at(-1) === 'live')
    expect(seen.at(-1)?.bots).toMatchObject([{ id: 'bot-1', name: 'Server keeper' }])
    watch.close()
    leaf.close()
  })

  it('keeps polling when a retry of the stream fails or brings no lists, and asks again later', async () => {
    const { remote, leaf } = await setup()
    let clock = 0
    const watch = new ListsWatch(leaf, 5, 1_000, () => clock)
    const seen: ComputerLists[] = []
    const states: string[] = []
    watch.add({ lists: (lists) => seen.push(lists), state: (state) => states.push(state) })
    watch.start()
    // Answers one poll; the clock moves first, so the tick after it is due to ask for the stream again.
    const poll = async (next: number) => {
      const count = seen.length
      await remote.answer('projects.list', { projects: [] })
      clock = next
      await remote.answer('threads.list', { threads: [] })
      await until(() => seen.length === count + 1)
      expect(states.at(-1)).toBe('polling')
    }
    const refused = await remote.next('rpc.request')
    await remote.send({ t: 'rpc.result', id: refused.id, error: { code: 'forbidden', message: 'forbidden', retryable: false } })
    await poll(1_000)

    // The retry is refused for a while: the poll goes on.
    const limited = await remote.next('rpc.request')
    expect(limited).toMatchObject({ method: 'bridge.lists.open' })
    await remote.send({ t: 'rpc.result', id: limited.id, error: { code: 'rate_limited', message: 'later', retryable: true } })
    await poll(2_000)

    // The stream opens but its snapshot holds no lists: the poll goes on, and the phone is never shown as live.
    const open = await remote.next('rpc.request')
    expect(open).toMatchObject({ method: 'bridge.lists.open' })
    await remote.send({ t: 'rpc.result', id: open.id, result: { descriptor: { id: 'str_lists' }, head: { epoch: 1, seq: 0 } } })
    await remote.next('snapshot.get')
    await remote.snapshotChunk('str_lists', [])
    await poll(2_500)
    expect(states).not.toContain('live')
    expect(states).not.toContain('error')

    // A poll fails once: the next read polls again rather than reading the stream before the retry is due.
    const failed = await remote.next('rpc.request')
    expect(failed).toMatchObject({ method: 'projects.list' })
    await remote.send({ t: 'rpc.result', id: failed.id, error: { code: 'internal', message: 'busy', retryable: true } })
    const sibling = await remote.next('rpc.request')
    expect(sibling).toMatchObject({ method: 'threads.list' })
    await remote.send({ t: 'rpc.result', id: sibling.id, result: { threads: [] } })
    await until(() => states.at(-1) === 'error')
    await poll(3_000)

    // The next retry reads the stream it already has, but the computer turns its subscription down: back to polling,
    // without reading the stream again until the next retry is due.
    expect(await remote.next('snapshot.get')).toEqual({ t: 'snapshot.get', stream: 'str_lists' })
    const bot = { id: 'bot-1', name: 'Server keeper', state: 'idle', stateText: '', unread: 0, createdAt: at }
    await remote.snapshotChunk('str_lists', records(remote, 'str_lists', desktopLists({ bots: [bot] })))
    await remote.next('subscribe')
    await remote.send({ t: 'error', re: 'str_lists', error: { code: 'forbidden', message: 'forbidden', retryable: false } })
    await poll(4_000)

    // The retry after that follows the stream once its subscription holds.
    expect(await remote.next('snapshot.get')).toEqual({ t: 'snapshot.get', stream: 'str_lists' })
    await remote.snapshotChunk('str_lists', records(remote, 'str_lists', desktopLists({ bots: [bot] })))
    await remote.next('subscribe')
    await until(() => states.at(-1) === 'live')
    expect(seen.at(-1)?.bots).toMatchObject([{ id: 'bot-1' }])
    watch.close()
    leaf.close()
  })

  it('sends to and stops an agent chat through the chat, not the thread', async () => {
    const { session, remote, leaf } = await setup()
    let lists: ComputerLists | undefined
    session.watchLists({ lists: (next) => (lists = next) })
    const open = await remote.next('rpc.request')
    await remote.send({ t: 'rpc.result', id: open.id, result: { descriptor: { id: 'str_lists' } } })
    await remote.next('snapshot.get')
    await remote.snapshotChunk('str_lists', records(remote, 'str_lists', desktopLists()))
    await until(() => !!lists)

    const sent = session.send('ct', ' Review this ')
    const request = await remote.next('rpc.request')
    expect(request).toMatchObject({ method: 'chats.send', params: { chatId: 'c1', text: 'Review this' } })
    expect(request.idem).toEqual(expect.any(String))
    await remote.send({ t: 'rpc.result', id: request.id, result: { chatId: 'c1', run: { id: 'r1', state: 'running' } } })
    await sent

    const running = desktopLists({ chats: [{ ...desktopLists().chats[0], run: { id: 'r1', state: 'running', startedAt: at } }] })
    await remote.next('subscribe')
    await remote.events('str_lists', records(remote, 'str_lists', running))
    await until(() => lists?.chats[0].run?.state === 'running')
    expect(await session.isTurnActive('ct')).toBe(true)
    await expect(session.send('ct', 'more')).rejects.toThrow(/Wait for this reply/)

    const stopped = session.abort('ct')
    const cancel = await remote.next('rpc.request')
    expect(cancel).toMatchObject({ method: 'chats.cancel', params: { chatId: 'c1', runId: 'r1' } })
    await remote.send({ t: 'rpc.result', id: cancel.id, result: { chatId: 'c1' } })
    await stopped
    leaf.close()
  })
})

class StubSession implements ComputerSession {
  readonly nodeId = 'node'
  current: SessionState = 'open'
  handlers = new Set<ListsHandlers>()
  private listeners = new Set<(state: SessionState) => void>()
  reason: SessionEndReason = 'ended'
  message?: string
  state() { return this.current }
  onStateChange(listener: (state: SessionState) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  endReason() { return this.current === 'closed' ? this.reason : undefined }
  endMessage() { return this.current === 'closed' ? this.message : undefined }
  listProjects = vi.fn()
  listThreads = vi.fn()
  createThread = vi.fn()
  openThread = vi.fn()
  send = vi.fn()
  abort = vi.fn()
  isTurnActive = vi.fn()
  composerOptions = vi.fn()
  getThread = vi.fn()
  setThreadModel = vi.fn()
  setThreadPermissionMode = vi.fn()
  steer = vi.fn()
  enqueue = vi.fn()
  listQueue = vi.fn()
  removeQueued = vi.fn()
  reorderQueue = vi.fn()
  editQueued = vi.fn()
  steerQueued = vi.fn()
  resolveUncertain = vi.fn()
  contextUsage = vi.fn()
  watchLists(handlers: ListsHandlers) { this.handlers.add(handlers); return () => { this.handlers.delete(handlers) } }
  push(lists: ComputerLists) { for (const handler of this.handlers) { handler.lists(lists); handler.state?.('live') } }
  close(reason: SessionEndReason = 'ended', message?: string) { this.reason = reason; this.message = message; this.current = 'closed'; for (const listener of this.listeners) listener('closed') }
}

describe('computer store', () => {
  const lists = (title: string): ComputerLists => ({ ...parseLists(desktopLists())!, threads: [{ id: 't', title, createdAt: 0, updatedAt: 0, order: 0, pinned: false, settled: false, started: true }] })

  it('puts a changed row back only while nothing newer replaced it', () => {
    const cache = memoryListsCache()
    cache.write('acct', 'node', { ...lists('Saved'), status: { t: { state: 'completed' } } })
    const store = new ComputerStore({ nodeId: 'node', accountId: 'acct', cache, open: async () => new StubSession(), drop: () => undefined })
    const archived = store.updateThread('t', { settled: true })
    const unarchived = store.updateThread('t', { settled: false, pinned: true })
    // The older change was refused after a newer one: the newer one stays.
    archived()
    expect(store.view().lists?.threads[0]).toMatchObject({ settled: false, pinned: true })
    unarchived()
    expect(store.view().lists?.threads[0]).toMatchObject({ settled: true, pinned: false })

    const seen = store.updateStatus('t', undefined)
    expect(store.view().lists?.status.t).toBeUndefined()
    seen()
    expect(store.view().lists?.status.t).toEqual({ state: 'completed' })
  })

  it('shows saved lists at once, follows the computer, and saves what it shows', async () => {
    vi.useFakeTimers()
    try {
      const cache = memoryListsCache()
      cache.write('acct', 'node', lists('Saved'))
      const sessions: StubSession[] = []
      const store = new ComputerStore({ nodeId: 'node', accountId: 'acct', cache, open: async () => { sessions.push(new StubSession()); return sessions.at(-1)! }, drop: () => undefined })
      expect(store.view()).toMatchObject({ link: 'idle', listsState: 'saved', lists: { threads: [{ title: 'Saved' }] } })
      const notify = vi.fn()
      store.subscribe(notify)
      expect(store.view().link).toBe('connecting')
      await vi.advanceTimersByTimeAsync(0)
      expect(store.view()).toMatchObject({ link: 'open', listsState: 'saved' })
      sessions[0].push(lists('Live'))
      expect(store.view()).toMatchObject({ listsState: 'live', lists: { threads: [{ title: 'Live' }] } })
      // A second screen subscribing neither reconnects nor reloads.
      const view = store.view()
      store.subscribe(vi.fn())
      expect(store.view()).toBe(view)
      expect(sessions).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(600)
      expect(cache.read('acct', 'node')?.threads[0].title).toBe('Live')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the lists through a dropped link and reconnects with a fresh read', async () => {
    vi.useFakeTimers()
    try {
      const sessions: StubSession[] = []
      const store = new ComputerStore({ nodeId: 'node', accountId: 'acct', cache: memoryListsCache(), open: async () => { sessions.push(new StubSession()); return sessions.at(-1)! }, drop: () => undefined, reconnectDelaysMs: [100] })
      store.subscribe(vi.fn())
      await vi.advanceTimersByTimeAsync(0)
      sessions[0].push(lists('First'))
      sessions[0].close()
      expect(store.view()).toMatchObject({ link: 'closed', listsState: 'saved', lists: { threads: [{ title: 'First' }] } })
      await vi.advanceTimersByTimeAsync(100)
      expect(store.view().link).toBe('open')
      expect(sessions).toHaveLength(2)
      sessions[1].push(lists('Second'))
      expect(store.view()).toMatchObject({ listsState: 'live', lists: { threads: [{ title: 'Second' }] } })
      // A computer that removed the phone takes its saved lists with it and is not retried.
      sessions[1].close('removed')
      expect(store.view()).toMatchObject({ link: 'removed', listsState: 'none' })
      expect(store.view().lists).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1000)
      expect(sessions).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reconnects without a banner when the relay drops an open link, and says so only when it stays down', async () => {
    vi.useFakeTimers()
    try {
      let down = false
      const sessions: StubSession[] = []
      const states: string[] = []
      const store = new ComputerStore({
        nodeId: 'node',
        accountId: 'acct',
        cache: memoryListsCache(),
        reconnectDelaysMs: [1_000, 2_000, 5_000, 10_000, 30_000],
        drop: () => undefined,
        open: async () => {
          if (down) throw unreachable(new Error('Studio Mac is offline. Open Mousse on it and try again.'))
          sessions.push(new StubSession())
          return sessions.at(-1)!
        },
      })
      store.subscribe(() => states.push(`${store.view().link}:${store.view().error ?? ''}`))
      await vi.advanceTimersByTimeAsync(0)
      sessions[0].push(lists('First'))
      // The relay restarts: the socket closes with 1006.
      down = true
      sessions[0].close('lost', 'The relay closed the connection (code 1006).')
      expect(store.view()).toMatchObject({ link: 'connecting', listsState: 'saved', lists: { threads: [{ title: 'First' }] } })
      expect(store.view().error).toBeUndefined()
      await vi.advanceTimersByTimeAsync(3_000)
      expect(store.view()).toMatchObject({ link: 'connecting' })
      down = false
      await vi.advanceTimersByTimeAsync(5_000)
      expect(store.view().link).toBe('open')
      expect(sessions).toHaveLength(2)
      expect(states.filter((state) => state.startsWith('closed') || state.startsWith('error'))).toEqual([])

      // A relay that stays down is reported once the quiet window (45 s from the first drop) is over, not before.
      down = true
      sessions[1].close('lost', 'The relay closed the connection (code 1006).')
      await vi.advanceTimersByTimeAsync(20_000)
      expect(store.view().link).toBe('connecting')
      await vi.advanceTimersByTimeAsync(20_000)
      expect(store.view()).toMatchObject({ link: 'error', error: 'Studio Mac is offline. Open Mousse on it and try again.' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits at least a minute after the relay refuses a connection for the account\'s budget', async () => {
    vi.useFakeTimers()
    try {
      let attempts = 0
      const store = new ComputerStore({
        nodeId: 'node',
        accountId: 'acct',
        cache: memoryListsCache(),
        reconnectDelaysMs: [1_000, 2_000, 5_000, 10_000, 30_000],
        drop: () => undefined,
        open: async () => {
          attempts++
          throw Object.assign(new Error('Relay refused the connection (quota_exceeded).'), { code: 'quota_exceeded' })
        },
      })
      store.subscribe(() => undefined)
      await vi.advanceTimersByTimeAsync(0)
      expect(attempts).toBe(1)
      await vi.advanceTimersByTimeAsync(59_000)
      expect(attempts).toBe(1)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(attempts).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('never stops reconnecting a dropped link, and tries at once when the network changes', async () => {
    vi.useFakeTimers()
    try {
      let down = false
      let attempts = 0
      const sessions: StubSession[] = []
      const network = manualNetworkSignals()
      const store = new ComputerStore({
        nodeId: 'node',
        accountId: 'acct',
        cache: memoryListsCache(),
        reconnectDelaysMs: [1_000, 30_000],
        network,
        drop: () => undefined,
        open: async () => {
          attempts++
          if (down) throw unreachable(new Error('Studio Mac is offline. Open Mousse on it and try again.'))
          sessions.push(new StubSession())
          return sessions.at(-1)!
        },
      })
      store.subscribe(vi.fn())
      await vi.advanceTimersByTimeAsync(0)
      down = true
      sessions[0].close('lost', 'The relay closed the connection (code 1006).')
      // The computer stays away for ten minutes; the phone keeps trying at the longest wait.
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(attempts).toBeGreaterThanOrEqual(20)
      expect(store.view()).toMatchObject({ link: 'error' })
      down = false
      await vi.advanceTimersByTimeAsync(30_000)
      expect(store.view().link).toBe('open')

      // Wi-Fi comes back while a retry is still far off: the phone tries again at once.
      down = true
      sessions[1].close('lost', 'The relay closed the connection (code 1006).')
      await vi.advanceTimersByTimeAsync(2_000)
      down = false
      const before = attempts
      network.fire()
      await vi.advanceTimersByTimeAsync(0)
      expect(attempts).toBe(before + 1)
      expect(store.view().link).toBe('open')
      store.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('still shows a session that ended for another reason, and a refusal while reconnecting', async () => {
    vi.useFakeTimers()
    try {
      let refuse = false
      const sessions: StubSession[] = []
      const store = new ComputerStore({
        nodeId: 'node',
        accountId: 'acct',
        cache: memoryListsCache(),
        reconnectDelaysMs: [100, 100],
        drop: () => undefined,
        open: async () => {
          if (refuse) throw new Error('Studio Mac no longer accepts this phone. Add it again.')
          sessions.push(new StubSession())
          return sessions.at(-1)!
        },
      })
      store.subscribe(vi.fn())
      await vi.advanceTimersByTimeAsync(0)
      sessions[0].close('ended', 'Handshake exceeds 16 KiB.')
      expect(store.view()).toMatchObject({ link: 'closed', error: 'Handshake exceeds 16 KiB.' })
      await vi.advanceTimersByTimeAsync(100)
      expect(store.view().link).toBe('open')
      refuse = true
      sessions[1].close('lost', 'The relay closed the connection (code 1006).')
      expect(store.view()).toMatchObject({ link: 'connecting' })
      await vi.advanceTimersByTimeAsync(100)
      expect(store.view()).toMatchObject({ link: 'error', error: 'Studio Mac no longer accepts this phone. Add it again.' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('tells a path that is only unreachable from a refusal or a broken handshake', () => {
    expect(isUnreachable(new NetError('route_unreachable', 'The relay closed the connection (code 1006).'))).toBe(true)
    expect(isUnreachable(new NetError('peer_offline'))).toBe(true)
    expect(isUnreachable(unreachable(new Error('Studio Mac is offline.')))).toBe(true)
    expect(isUnreachable(new NetError('revoked'))).toBe(false)
    expect(isUnreachable(new NetError('too_large', 'Handshake exceeds 16 KiB.'))).toBe(false)
    expect(isUnreachable(new Error('Studio Mac no longer accepts this phone.'))).toBe(false)
    expect(isUnreachable(undefined)).toBe(false)
  })

  it('keeps backing off a link that drops right after it opens, and starts over once one stays up', async () => {
    vi.useFakeTimers()
    try {
      const opens: number[] = []
      const sessions: StubSession[] = []
      const start = Date.now()
      const store = new ComputerStore({
        nodeId: 'node',
        accountId: 'acct',
        cache: memoryListsCache(),
        reconnectDelaysMs: [1_000, 2_000, 5_000, 10_000],
        stableOpenMs: 30_000,
        drop: () => undefined,
        open: async () => {
          opens.push(Date.now() - start)
          sessions.push(new StubSession())
          return sessions.at(-1)!
        },
      })
      store.subscribe(vi.fn())
      // Every session the computer accepts is closed again at once.
      for (let round = 0; round < 4; round++) {
        await vi.advanceTimersByTimeAsync(0)
        expect(store.view().link).toBe('open')
        sessions.at(-1)!.close('ended', 'The computer closed the session.')
        await vi.advanceTimersByTimeAsync([1_000, 2_000, 5_000, 10_000][round] - 1)
        expect(sessions).toHaveLength(round + 1)
        await vi.advanceTimersByTimeAsync(1)
      }
      expect(opens).toEqual([0, 1_000, 3_000, 8_000, 18_000])
      // A link that stays up long enough resets the waits.
      await vi.advanceTimersByTimeAsync(30_000)
      sessions.at(-1)!.close('ended', 'The computer closed the session.')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(sessions).toHaveLength(6)
      store.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports a link that keeps dropping right after it opens once the quiet window is over', async () => {
    vi.useFakeTimers()
    try {
      const sessions: StubSession[] = []
      const states: string[] = []
      const store = new ComputerStore({
        nodeId: 'node',
        accountId: 'acct',
        cache: memoryListsCache(),
        reconnectDelaysMs: [1_000, 2_000, 5_000, 10_000, 30_000],
        drop: () => undefined,
        open: async () => {
          sessions.push(new StubSession())
          return sessions.at(-1)!
        },
      })
      store.subscribe(() => states.push(store.view().link))
      for (let round = 0; round < 6; round++) {
        await vi.advanceTimersByTimeAsync(0)
        if (store.view().link === 'open') sessions.at(-1)!.close('lost', 'The relay closed the connection (code 1006).')
        await vi.advanceTimersByTimeAsync(30_000)
      }
      expect(states).toContain('closed')
      store.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps reporting a link that flaps after its quiet window is over', async () => {
    vi.useFakeTimers()
    try {
      const sessions: StubSession[] = []
      const store = new ComputerStore({
        nodeId: 'node',
        accountId: 'acct',
        cache: memoryListsCache(),
        reconnectDelaysMs: [1_000],
        quietReconnectMs: 10_000,
        drop: () => undefined,
        open: async () => {
          sessions.push(new StubSession())
          return sessions.at(-1)!
        },
      })
      store.subscribe(vi.fn())
      const afterDrop: string[] = []
      // Every reconnect opens and drops again at once, for 20 seconds.
      for (let round = 0; round < 20; round++) {
        await vi.advanceTimersByTimeAsync(0)
        if (store.view().link === 'open') {
          sessions.at(-1)!.close('lost', 'The relay closed the connection (code 1006).')
          afterDrop.push(store.view().link)
        }
        await vi.advanceTimersByTimeAsync(1_000)
      }
      expect(afterDrop.slice(0, 9).every((link) => link === 'connecting')).toBe(true)
      // Once the window is over, each further drop shows, instead of a fresh quiet window hiding it.
      expect(afterDrop.slice(-8)).toEqual(Array(8).fill('closed'))
      store.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('holds the budget wait when the session closed while no screen showed the computer', async () => {
    vi.useFakeTimers()
    try {
      const sessions: StubSession[] = []
      const network = manualNetworkSignals()
      const store = new ComputerStore({
        nodeId: 'node',
        accountId: 'acct',
        cache: memoryListsCache(),
        reconnectDelaysMs: [1_000],
        network,
        drop: () => undefined,
        open: async () => {
          sessions.push(new StubSession())
          return sessions.at(-1)!
        },
      })
      const leave = store.subscribe(vi.fn())
      await vi.advanceTimersByTimeAsync(0)
      leave()
      const first = sessions[0] as StubSession & { endCode(): string | undefined }
      first.endCode = () => 'quota_exceeded'
      first.close('ended', 'Relay closed the connection (quota_exceeded).')
      // The app comes back and a screen shows the computer again.
      await vi.advanceTimersByTimeAsync(5_000)
      network.fire()
      store.subscribe(vi.fn())
      await vi.advanceTimersByTimeAsync(54_000)
      expect(sessions).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(sessions).toHaveLength(2)
      store.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not redial when a screen mounts while a reconnect is waiting', async () => {
    vi.useFakeTimers()
    try {
      let attempts = 0
      const store = new ComputerStore({
        nodeId: 'node',
        accountId: 'acct',
        cache: memoryListsCache(),
        reconnectDelaysMs: [1_000, 2_000],
        drop: () => undefined,
        open: async () => {
          attempts++
          throw new Error('Studio Mac is offline.')
        },
      })
      store.subscribe(vi.fn())
      await vi.advanceTimersByTimeAsync(0)
      expect(store.view().link).toBe('error')
      // A "Try again" banner or another screen mounting and unmounting over and over.
      for (let index = 0; index < 10; index++) store.subscribe(vi.fn())()
      await vi.advanceTimersByTimeAsync(0)
      expect(attempts).toBe(1)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(attempts).toBe(2)
      store.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits at least a minute after an open link is closed for the account\'s budget, even when the network changes', async () => {
    vi.useFakeTimers()
    try {
      const sessions: StubSession[] = []
      const network = manualNetworkSignals()
      const store = new ComputerStore({
        nodeId: 'node',
        accountId: 'acct',
        cache: memoryListsCache(),
        reconnectDelaysMs: [1_000, 2_000],
        network,
        drop: () => undefined,
        open: async () => {
          const session = new StubSession()
          sessions.push(session)
          return session
        },
      })
      store.subscribe(vi.fn())
      await vi.advanceTimersByTimeAsync(0)
      const first = sessions[0] as StubSession & { endCode(): string | undefined }
      first.endCode = () => 'quota_exceeded'
      first.close('ended', 'Relay closed the connection (quota_exceeded).')
      network.fire()
      store.subscribe(vi.fn())
      await vi.advanceTimersByTimeAsync(59_000)
      expect(sessions).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(sessions).toHaveLength(2)
      store.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports a failed connection and tries again on request', async () => {
    let fail = true
    const drop = vi.fn()
    const store = new ComputerStore({ nodeId: 'node', accountId: 'acct', cache: memoryListsCache(), drop, reconnectDelaysMs: [], open: async () => { if (fail) throw new Error('Studio Mac is offline.'); return new StubSession() } })
    store.subscribe(vi.fn())
    await until(() => store.view().link === 'error')
    expect(store.view().error).toBe('Studio Mac is offline.')
    fail = false
    store.retry()
    expect(drop).toHaveBeenCalled()
    await until(() => store.view().link === 'open')
  })
})

describe('throttled list saves', () => {
  it('write a waiting save when the app is hidden or its page is left', async () => {
    vi.useFakeTimers()
    const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
    const win = new EventTarget()
    vi.stubGlobal('document', page)
    vi.stubGlobal('window', win)
    try {
      const cache = memoryListsCache()
      const sessions: StubSession[] = []
      const store = new ComputerStore({ nodeId: 'node', accountId: 'acct', cache, open: async () => { sessions.push(new StubSession()); return sessions.at(-1)! }, drop: () => undefined })
      store.subscribe(vi.fn())
      await vi.advanceTimersByTimeAsync(0)
      const titled = (title: string): ComputerLists => ({ ...parseLists(desktopLists())!, threads: [{ id: 't', title, createdAt: 0, updatedAt: 0, order: 0, pinned: false, settled: false, started: true }] })
      sessions[0].push(titled('First'))
      await vi.advanceTimersByTimeAsync(600)
      expect(cache.read('acct', 'node')?.threads[0].title).toBe('First')
      // The next save waits for the 5 s spacing; hiding the app writes it at once.
      sessions[0].push(titled('Second'))
      await vi.advanceTimersByTimeAsync(600)
      expect(cache.read('acct', 'node')?.threads[0].title).toBe('First')
      page.visibilityState = 'hidden'
      page.dispatchEvent(new Event('visibilitychange'))
      expect(cache.read('acct', 'node')?.threads[0].title).toBe('Second')
      sessions[0].push(titled('Third'))
      win.dispatchEvent(new Event('pagehide'))
      expect(cache.read('acct', 'node')?.threads[0].title).toBe('Third')
      store.dispose()
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })
})

describe('saved lists and changes not yet confirmed', () => {
  it('never save a rename the computer refused', async () => {
    vi.useFakeTimers()
    try {
      const cache = memoryListsCache()
      const sessions: StubSession[] = []
      const store = new ComputerStore({ nodeId: 'node', accountId: 'acct', cache, open: async () => { sessions.push(new StubSession()); return sessions.at(-1)! }, drop: () => undefined })
      store.subscribe(vi.fn())
      await vi.advanceTimersByTimeAsync(0)
      sessions[0].push({ ...parseLists(desktopLists())!, threads: [{ id: 't', title: 'Confirmed', createdAt: 0, updatedAt: 0, order: 0, pinned: false, settled: false, started: true }] })
      const undo = store.updateThread('t', { title: 'Refused' })
      store.flushSave()
      undo()
      store.dispose()
      expect(cache.read('acct', 'node')?.threads[0].title).toBe('Confirmed')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a computer removed with a save waiting', () => {
  it('never writes its lists back when the app is hidden afterwards', async () => {
    vi.useFakeTimers()
    try {
      const cache = memoryListsCache()
      const sessions: StubSession[] = []
      const store = new ComputerStore({ nodeId: 'node', accountId: 'acct', cache, open: async () => { sessions.push(new StubSession()); return sessions.at(-1)! }, drop: () => undefined })
      store.subscribe(vi.fn())
      await vi.advanceTimersByTimeAsync(0)
      sessions[0].push(parseLists(desktopLists())!)
      sessions[0].close('removed')
      flushSavedLists()
      store.flushSave()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(cache.read('acct', 'node')).toBeUndefined()
      store.dispose()
      expect(cache.read('acct', 'node')).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('open secret requests', () => {
  const row = (openSecretRequests?: unknown) => listThread({ id: 't', name: 'T', updatedAt: 1, ...(openSecretRequests !== undefined ? { openSecretRequests } : {}) })

  it('reads a positive count and leaves out absent, zero or junk', () => {
    expect(row(2)?.openSecretRequests).toBe(2)
    for (const junk of [undefined, 0, -1, 1.5, '1', null, true]) expect(row(junk)).not.toHaveProperty('openSecretRequests')
  })

  it('shows the thread waiting for a secret over a plain Waiting or Working, without changing its run state', () => {
    const lists = parseLists({ kind: 'mousse.lists', version: 1, threads: [
      { id: 'a', name: 'A', openSecretRequests: 1 }, { id: 'b', name: 'B', openSecretRequests: 1 }, { id: 'c', name: 'C' },
    ], status: { a: { state: 'awaiting_input', since: 5 }, b: { state: 'processing' }, c: { state: 'awaiting_input' } } })!
    const [a, b, c] = lists.threads
    expect(shownStatus(a, lists.status.a)).toEqual({ state: 'awaiting_input', since: 5, secret: true })
    expect(shownStatus(b, lists.status.b)).toEqual({ state: 'awaiting_input', secret: true })
    expect(shownStatus(c, lists.status.c)).toEqual({ state: 'awaiting_input' })
    expect(lists.status.b).toEqual({ state: 'processing' })
  })

  it('keeps a finished, unread thread with an open request in Unread and Needs you, and lets it be marked read', () => {
    const thread = listThread({ id: 'd', name: 'D', openSecretRequests: 1 })!
    const status = { state: 'completed' as const }
    expect(shownStatus(thread, status)).toMatchObject({ state: 'awaiting_input', secret: true })
    expect(triageMatches(status.state, 'unread', true)).toBe(true)
    expect(triageMatches(status.state, 'input', true)).toBe(true)
    expect(triageMatches(status.state, 'idle', true)).toBe(false)
    expect(unreadTargets([{ key: 'n:d', nodeId: 'n', threadId: 'd', thread, state: status.state }], () => true)).toHaveLength(1)
  })
})
