// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { RealComputerSession } from '../../src/connection/computerSession'
import { ComputerStore, encodeBoundedLists, flushSavedLists, memoryListsCache, storageListsCache } from '../../src/connection/computerStore'
import { isThreadUserHidden, listThread, parseLists, shownStatus } from '../../src/connection/lists'
import { LiveViews } from '../../src/connection/liveViews'
import { triageMatches } from '../../src/ui/sidebar/model'
import { unreadTargets } from '../../src/ui/sidebar/batch'
import { manualNetworkSignals } from '../../src/connection/networkSignals'
import type { ComputerLists, ComputerSession, ListsHandlers, ListThread, SessionEndReason, SessionState } from '../../src/connection/types'
import { isUnreachable, unreachable } from '../../src/connection/types'
import { NetError } from '../../src/net/errors'
import { fakeComputer, until } from './helpers'

function setup() {
  const remote = fakeComputer()
  return { session: new RealComputerSession({ nodeId: 'computer', leaf: remote.link }), remote, leaf: remote.link }
}

const at = '2026-10-21T10:00:00.000Z'
const relay = { id: 't1', name: 'Relay backoff', projectId: 'p1', createdAt: at, updatedAt: at, order: 1, startedAt: at, pinnedAt: at, status: { state: 'processing', since: at } }
const reviewer = { id: 'ct', name: 'Reviewer', createdAt: at, updatedAt: at, order: 0, startedAt: at }
function desktopLists(extra: Partial<Record<string, unknown>> = {}) {
  return {
    projects: [{ id: 'p1', name: 'Mousse', path: '/src/mousse', order: 0 }],
    threads: [relay, reviewer] as Array<Record<string, unknown>>,
    chats: [{ id: 'c1', kind: 'direct', name: 'Reviewer', threadId: 'ct', agents: ['Reviewer'], updatedAt: at, preview: 'Hi' }],
    bots: [],
    ...extra,
  }
}

describe('lists from the desktop', () => {
  it('keeps Waiting and Paused where a computer reports them', () => {
    const lists = parseLists(desktopLists({ threads: [{ ...relay, status: { state: 'waiting', since: at } }, { ...reviewer, status: { state: 'paused' } }] }), 5)!
    expect(lists.status).toEqual({ t1: { state: 'waiting', since: Date.parse(at) }, ct: { state: 'paused' } })
  })

  it('reads the desktop lists and drops what it does not understand', () => {
    const lists = parseLists(desktopLists({ threads: [relay, reviewer, { ...reviewer, id: 'odd', status: { state: 'nonsense' } }] }), 5)!
    expect(lists.receivedAt).toBe(5)
    expect(lists.projects).toEqual([{ id: 'p1', name: 'Mousse', path: '/src/mousse', order: 0, pinned: false }])
    expect(lists.threads[0]).toMatchObject({ id: 't1', title: 'Relay backoff', projectId: 'p1', pinned: true, settled: false, started: true, order: 1 })
    expect(lists.status).toEqual({ t1: { state: 'processing', since: Date.parse(at) } })
    expect(lists.chats).toEqual([{ id: 'c1', kind: 'direct', name: 'Reviewer', threadId: 'ct', network: false, agents: ['Reviewer'], updatedAt: Date.parse(at), preview: 'Hi' }])
    expect(parseLists({ kind: 'thread' })).toBeUndefined()
  })

  it('reads a thread as archived from archivedAt, or from settledAt as an older desktop names it', () => {
    const base = { createdAt: at, updatedAt: at, order: 0, startedAt: at }
    expect(listThread({ ...base, id: 'a', name: 'Archived', archivedAt: at })).toMatchObject({ settled: true })
    expect(listThread({ ...base, id: 's', name: 'Archived, older desktop', settledAt: at })).toMatchObject({ settled: true })
    expect(listThread({ ...base, id: 'o', name: 'Open' })).toMatchObject({ settled: false })
  })

  it('leaves out threads kept out of the sidebar, with the subagents below them', () => {
    const below = (id: string, parentThreadId: string, rootThreadId: string) => ({ ...reviewer, id, lineage: { relationship: 'subagent', parentThreadId, rootThreadId } })
    const lists = parseLists(desktopLists({ threads: [relay, { ...reviewer, id: 'h', hidden: true, status: { state: 'processing' } }, below('h1', 'h', 'h'), below('h2', 'h1', 'h'), below('s1', 't1', 't1')] }), 5)!
    expect(lists.threads.map((thread) => thread.id)).toEqual(['t1', 's1'])
    expect(Object.keys(lists.status)).toEqual(['t1'])
    // Kept apart, for the title of one that is open, and never saved.
    expect(lists.unlisted!.map((thread) => thread.id)).toEqual(['h', 'h1', 'h2'])
    expect(encodeBoundedLists(lists)).not.toContain('unlisted')
  })

  it('counts what subagents do in the status of the threads above them', () => {
    const below = (id: string, parentThreadId: string, state?: string) => ({ ...reviewer, id, lineage: { relationship: 'subagent', parentThreadId, rootThreadId: 'top' }, ...(state ? { status: { state } } : {}) })
    const lists = parseLists(desktopLists({ threads: [{ ...reviewer, id: 'top', status: { state: 'completed' } }, below('a', 'top'), below('b', 'a', 'awaiting_input')] }), 5)!
    expect(lists.status).toEqual({ top: { state: 'awaiting_input' }, a: { state: 'awaiting_input' }, b: { state: 'awaiting_input' } })
  })

  it('reads bot-started, answered-as and Automation manager threads', () => {
    const base = { createdAt: at, updatedAt: at, order: 0, startedAt: at }
    const lists = parseLists(desktopLists({ threads: [
      { id: 's', name: 'Started', startedByBot: { botId: 'b1', name: 'Scout', node: 'n9' }, ...base },
      { id: 'r', name: 'Redacted', startedByBot: { botId: '', name: 'a bot' }, ...base },
      { id: 'q', name: 'Answered', answeredAs: { botId: 'b2', name: 'Helper' }, ...base },
      { id: 'm', name: 'Manager', automationManager: true, answeredAs: { botId: '', name: 'x' }, ...base },
    ] }), 5)!
    const [s, r, q, m] = lists.threads
    expect(s).toMatchObject({ startedByBot: { botId: 'b1', name: 'Scout', node: 'n9' } })
    expect(r.startedByBot).toEqual({ botId: '', name: 'a bot' })
    expect(q.answeredAs).toEqual({ botId: 'b2', name: 'Helper' })
    expect(m.automationManager).toBe(true)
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
    const row = base.threads[0]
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

  it("reads a thread's pull requests and its model's provider", () => {
    const base = desktopLists()
    const row = base.threads[0]
    const pr = (number: number, over = {}) => ({ number, url: `https://github.com/o/r/pull/${number}`, nameWithOwner: 'o/r', ...over })
    const counts = { passed: 1, failed: 1, pending: 0, waiting: 0, total: 2 }
    const lists = parseLists({
      ...base,
      threads: [
        { ...row, id: 'a', pullRequests: [pr(1), pr(2, { title: ' Two ', state: 'open', isDraft: true, checkCounts: counts, askedAt: 5 })], pullRequest: { ...pr(3), headRefName: 'three' }, modelOverride: { instanceId: 'claude', name: 'Opus' } },
        { ...row, id: 'b', pullRequests: [pr(1, { state: 'merged' }), pr(2, { url: 'javascript:alert(1)' }), pr(3, { nameWithOwner: 'r' }), { number: '4' }, null], pullRequest: pr(1), modelOverride: { llmProvider: 'codex' } },
        { ...row, id: 'c' },
      ],
    }, 5)!
    expect(lists.threads.map((thread) => [thread.pullRequests, thread.provider])).toEqual([
      [[pr(1), pr(2, { title: 'Two', state: 'open', isDraft: true, checkCounts: counts, askedAt: 5 }), pr(3)], 'claude'],
      // The list knows more of one than its link does, and what is no whole pull request is left out.
      [[pr(1, { state: 'merged' })], 'codex'], [undefined, undefined],
    ])
  })

  it('follows the lists: the whole state, then what changed, and the whole state again after a restart', async () => {
    const { session, remote, leaf } = setup()
    const seen: ComputerLists[] = []
    const states: string[] = []
    const stop = session.watchLists({ lists: (lists) => seen.push(lists), state: (state) => states.push(state) })
    const view = await remote.view('lists')
    expect(view.after).toBeUndefined()
    view.full(desktopLists())
    await until(() => seen.length === 1)
    expect(states).toEqual(['loading', 'live'])
    expect(seen[0].status.t1?.state).toBe('processing')

    // The run finishes on the computer, and a thread leaves the lists: only those rows are sent.
    view.send({ type: 'lists.thread', data: { id: 't1', thread: { ...relay, status: { state: 'completed' } } } }, { type: 'lists.thread', data: { id: 'ct' } })
    await until(() => seen.length === 2)
    expect(seen[1].status).toEqual({ t1: { state: 'completed' } })
    expect(seen[1].threads.map((thread) => thread.id)).toEqual(['t1'])
    // What did not change is not read again, so nothing drawn from it is drawn again.
    expect(seen[1].projects).toBe(seen[0].projects)

    // A second watcher gets the current lists at once and shares the view.
    const late = vi.fn()
    session.watchLists({ lists: late })
    expect(late).toHaveBeenCalledWith(seen[1])
    expect(remote.viewed()).toBe(false)

    // The computer restarted: its whole state, of a new run.
    view.full(desktopLists({ threads: [reviewer] }), 'run-2')
    await until(() => seen.length === 3)
    expect(seen[2].threads.map((thread) => thread.id)).toEqual(['ct'])
    stop()
    leaf.close()
  })

  it('sends to and stops an agent chat through the chat, not the thread', async () => {
    const { session, remote, leaf } = setup()
    let lists: ComputerLists | undefined
    session.watchLists({ lists: (next) => (lists = next) })
    const view = await remote.view('lists')
    view.full(desktopLists())
    await until(() => !!lists)

    const sent = session.send('ct', ' Review this ')
    const request = await remote.next()
    expect(request).toMatchObject({ method: 'chats.send', params: { chatId: 'c1', text: 'Review this' } })
    expect(request.idem).toEqual(expect.any(String))
    await remote.send({ t: 'rpc.result', id: request.id, result: { chatId: 'c1', run: { id: 'r1', state: 'running' } } })
    await sent

    view.full(desktopLists({ chats: [{ ...desktopLists().chats[0], run: { id: 'r1', state: 'running', startedAt: at } }] }), 'run-2')
    await until(() => lists?.chats[0].run?.state === 'running')
    expect(await session.isTurnActive('ct')).toBe(true)
    await expect(session.send('ct', 'more')).rejects.toThrow(/Wait for this reply/)

    const stopped = session.abort('ct')
    const cancel = await remote.next()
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
  archivedThreads = vi.fn(async (): Promise<ListThread[]> => [])
  createThread = vi.fn()
  openThread = vi.fn()
  send = vi.fn()
  abort = vi.fn()
  isTurnActive = vi.fn()
  composerOptions = vi.fn()
  getThread = vi.fn()
  setThreadModel = vi.fn()
  forkThread = vi.fn()
  steer = vi.fn()
  enqueue = vi.fn()
  listQueue = vi.fn()
  removeQueued = vi.fn()
  reorderQueue = vi.fn()
  editQueued = vi.fn()
  steerQueued = vi.fn()
  sendSteersNow = vi.fn()
  resolveUncertain = vi.fn()
  contextUsage = vi.fn()
  watchLists(handlers: ListsHandlers) { this.handlers.add(handlers); return () => { this.handlers.delete(handlers) } }
  push(lists: ComputerLists) { for (const handler of this.handlers) { handler.lists(lists); handler.state?.('live') } }
  fail(code: string) { for (const handler of this.handlers) handler.state?.('loading', new NetError(code)) }
  refuse(code: string) { for (const handler of this.handlers) handler.state?.('refused', new NetError(code)) }
  close(reason: SessionEndReason = 'ended', message?: string) { for (const handler of this.handlers) handler.state?.('catching_up'); this.reason = reason; this.message = message; this.current = 'closed'; for (const listener of this.listeners) listener('closed') }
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

  it('goes on following the lists over each new session, which shares the views of the last one', async () => {
    const views = new LiveViews()
    const computers = [fakeComputer(), fakeComputer(), fakeComputer()]
    let opened = 0
    const store = new ComputerStore({
      nodeId: 'computer', accountId: 'acct', cache: memoryListsCache(), reconnectDelaysMs: [1], drop: () => undefined,
      open: async () => new RealComputerSession({ nodeId: 'computer', leaf: computers[opened++]!.link, views }),
    })
    const stop = store.subscribe(() => undefined)
    const threads = () => store.view().lists?.threads.map((thread) => thread.id)
    let shown = ['t1', 'ct']
    ;(await computers[0]!.view('lists')).full(desktopLists())
    await until(() => threads()?.length === 2)
    for (const [index, id] of [[1, 'n1'], [2, 'n2']] as const) {
      computers[index - 1]!.drop()
      const view = await computers[index]!.view('lists')
      view.send({ type: 'lists.thread', data: { id, thread: { ...reviewer, id } } })
      shown = [...shown, id]
      await until(() => threads()?.includes(id) === true)
      expect([...threads()!].sort()).toEqual([...shown].sort())
      expect(store.view().listsState).toBe('live')
    }
    stop()
  })

  it('shows saved lists at once, follows the computer, and saves what it shows', async () => {
    vi.useFakeTimers()
    try {
      const cache = memoryListsCache()
      cache.write('acct', 'node', lists('Saved'))
      const sessions: StubSession[] = []
      const store = new ComputerStore({ nodeId: 'node', accountId: 'acct', cache, open: async () => { sessions.push(new StubSession()); return sessions.at(-1)! }, drop: () => undefined })
      expect(store.view()).toMatchObject({ link: 'idle', listsState: 'loading', lists: { threads: [{ title: 'Saved' }] } })
      const notify = vi.fn()
      store.subscribe(notify)
      expect(store.view().link).toBe('connecting')
      await vi.advanceTimersByTimeAsync(0)
      expect(store.view()).toMatchObject({ link: 'open', listsState: 'loading', lists: { threads: [{ title: 'Saved' }] } })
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

  it('keeps the lists through a dropped link and goes on with the next one', async () => {
    vi.useFakeTimers()
    try {
      const sessions: StubSession[] = []
      const store = new ComputerStore({ nodeId: 'node', accountId: 'acct', cache: memoryListsCache(), open: async () => { sessions.push(new StubSession()); return sessions.at(-1)! }, drop: () => undefined, reconnectDelaysMs: [100] })
      store.subscribe(vi.fn())
      await vi.advanceTimersByTimeAsync(0)
      sessions[0].push(lists('First'))
      sessions[0].close()
      expect(store.view()).toMatchObject({ link: 'closed', listsState: 'catching_up', lists: { threads: [{ title: 'First' }] } })
      await vi.advanceTimersByTimeAsync(100)
      expect(store.view().link).toBe('open')
      expect(sessions).toHaveLength(2)
      sessions[1].push(lists('Second'))
      expect(store.view()).toMatchObject({ listsState: 'live', lists: { threads: [{ title: 'Second' }] } })
      // A computer that removed the phone takes its saved lists with it and is not retried.
      sessions[1].close('removed')
      expect(store.view()).toMatchObject({ link: 'removed', listsState: 'loading' })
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
      expect(store.view()).toMatchObject({ link: 'connecting', listsState: 'catching_up', lists: { threads: [{ title: 'First' }] } })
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

describe('what the lists leave out, and lists taken away', () => {
  const open = async (cache = memoryListsCache()) => {
    const session = new StubSession()
    const store = new ComputerStore({ nodeId: 'node', accountId: 'acct', cache, open: async () => session, drop: () => undefined })
    store.subscribe(vi.fn())
    await until(() => store.view().link === 'open')
    return { cache, session, store, ids: () => store.view().lists?.threads.map((thread) => thread.id) }
  }

  it('shows threads archived long ago once read, keeps them through changes, and saves only the lists', async () => {
    const { cache, session, store, ids } = await open()
    session.push(parseLists(desktopLists())!)
    const old = (id: string) => ({ ...listThread({ ...reviewer, id, archivedAt: at })! })
    session.archivedThreads.mockResolvedValue([old('a1'), old('a2'), old('t1')])
    await store.loadArchived()
    expect(ids()).toEqual(['t1', 'ct', 'a1', 'a2'])
    const undo = store.updateThread('a1', { pinned: true })
    session.push(parseLists(desktopLists({ threads: [relay] }))!)
    expect(ids()).toEqual(['t1', 'a1', 'a2'])
    expect(store.view().lists!.threads[1].pinned).toBe(true)
    undo()

    // Unarchived there: it is in the lists now, once.
    session.push(parseLists(desktopLists({ threads: [relay, { ...reviewer, id: 'a1' }] }))!)
    expect(ids()).toEqual(['t1', 'a1', 'a2'])
    expect(store.view().lists!.threads[1].settled).toBe(false)

    session.archivedThreads.mockResolvedValue([])
    await store.loadArchived()
    expect(ids()).toEqual(['t1', 'a1'])
    store.flushSave()
    expect(cache.read('acct', 'node')?.threads.map((thread) => thread.id)).toEqual(['t1', 'a1'])
    store.dispose()
  })

  it('forgets the lists of a computer that stops sharing them, saved ones too, and says why', async () => {
    const { cache, session, store } = await open()
    session.push(parseLists(desktopLists())!)
    store.flushSave()
    session.refuse('forbidden')
    expect(store.view()).toMatchObject({ link: 'open', listsState: 'refused', listsError: 'That isn’t allowed from this device.' })
    expect(store.view().lists).toBeUndefined()
    expect(cache.read('acct', 'node')).toBeUndefined()
    store.dispose()
  })

  it('says when the computer cannot read its lists, and not while it is only busy or out of reach', async () => {
    const { session, store } = await open()
    session.fail('rate_limited')
    session.fail('peer_offline')
    expect(store.view()).not.toHaveProperty('listsError')
    session.fail('internal')
    expect(store.view()).toMatchObject({ link: 'open', listsState: 'loading', listsError: 'it could not read them.' })
    session.push(parseLists(desktopLists())!)
    expect(store.view()).not.toHaveProperty('listsError')
    store.dispose()
  })

  it('keeps showing the saved lists of a computer that is too old to be read', async () => {
    const { session, store, ids } = await open()
    session.push(parseLists(desktopLists())!)
    session.refuse('not_supported')
    expect(store.view()).toMatchObject({ listsState: 'refused', listsError: 'update Mousse on it.' })
    expect(ids()).toEqual(['t1', 'ct'])
    store.dispose()
  })

  it('clears lists saved by the app before live views once, and leaves everything else', () => {
    const entries = new Map([['mousse.lists.v1:acct:node', '{}'], ['mousse.lists.v1::other', '{}'], ['mousse.theme', 'dark']])
    const storage = {
      get length() { return entries.size },
      key: (index: number) => [...entries.keys()][index] ?? null,
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => void entries.set(key, value),
      removeItem: (key: string) => void entries.delete(key),
      clear: () => entries.clear(),
    } satisfies Storage
    const cache = storageListsCache(storage)
    expect([...entries.keys()]).toEqual(['mousse.theme'])
    cache.write('acct', 'node', parseLists(desktopLists(), 5)!)
    expect(storageListsCache(storage).read('acct', 'node')?.threads).toHaveLength(2)
  })
})

describe('what saved lists say of the threads they left out', () => {
  const entries = new Map<string, string>()
  const cache = storageListsCache({
    get length() { return entries.size },
    key: (index: number) => [...entries.keys()][index] ?? null,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => void entries.set(key, value),
    removeItem: (key: string) => void entries.delete(key),
    clear: () => entries.clear(),
  } satisfies Storage)
  const saved = (lists: ComputerLists) => {
    cache.write('acct', 'node', lists)
    return cache.read('acct', 'node')!
  }

  it('is that they were cut, or nothing when they are whole', () => {
    const whole = parseLists(desktopLists(), 5)!
    expect(whole).not.toHaveProperty('cut')
    expect(saved(whole)).not.toHaveProperty('cut')
    const many = { ...whole, threads: Array.from({ length: 401 }, (_, index) => ({ ...whole.threads[0]!, id: `t${index}` })) }
    expect(saved(many).cut).toBe(true)
    // Saved again before the computer answered, they are still cut.
    expect(saved(saved(many)).cut).toBe(true)
    // Cut by their size too.
    expect(JSON.parse(encodeBoundedLists(whole, { threads: 400, chats: 100, projects: 300, bots: 64, bytes: 300 }))).toMatchObject({ cut: true })
  })

  it('is that they may have been, for lists an older version saved', () => {
    saved(parseLists(desktopLists(), 5)!)
    const [[key, text]] = [...entries] as [[string, string]]
    const { cut: _cut, ...older } = JSON.parse(text) as Record<string, unknown>
    entries.set(key, JSON.stringify(older))
    expect(cache.read('acct', 'node')).toMatchObject({ cut: true, threads: [{ id: 't1' }, { id: 'ct' }] })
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

describe('why a thread’s agent could not start', () => {
  const row = (setupFailure: unknown) => listThread({ id: 't', name: 'T', updatedAt: 1, setupFailure })
  const failure = { reason: 'The folder isn’t answering.', detail: 'Timed out', at: '2026-12-31T11:12:00.000Z', runId: 'r1', retryable: true }

  it('reads the reason, the detail and whether Retry sends it again', () => {
    expect(row(failure)?.setupFailure).toEqual({ reason: 'The folder isn’t answering.', detail: 'Timed out', at: '2026-12-31T11:12:00.000Z', retryable: true })
    expect(row({ reason: 'No agent.', at: '2026-12-31T11:12:00.000Z', retryable: false, passed: true })?.setupFailure)
      .toEqual({ reason: 'No agent.', at: '2026-12-31T11:12:00.000Z', retryable: false, passed: true })
  })

  it('leaves out what does not say why', () => {
    for (const junk of [undefined, null, 'failed', {}, { ...failure, reason: '' }, { ...failure, reason: 4 }]) expect(row(junk)).not.toHaveProperty('setupFailure')
  })
})

describe('open secret requests', () => {
  const row = (openSecretRequests?: unknown) => listThread({ id: 't', name: 'T', updatedAt: 1, ...(openSecretRequests !== undefined ? { openSecretRequests } : {}) })

  it('reads a positive count and leaves out absent, zero or junk', () => {
    expect(row(2)?.openSecretRequests).toBe(2)
    for (const junk of [undefined, 0, -1, 1.5, '1', null, true]) expect(row(junk)).not.toHaveProperty('openSecretRequests')
  })

  it('shows the thread waiting for a secret over a plain Waiting or Working, without changing its run state', () => {
    const lists = parseLists({ projects: [], threads: [
      { id: 'a', name: 'A', openSecretRequests: 1, status: { state: 'awaiting_input', since: 5 } },
      { id: 'b', name: 'B', openSecretRequests: 1, status: { state: 'processing' } },
      { id: 'c', name: 'C', status: { state: 'awaiting_input' } },
    ] })!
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
