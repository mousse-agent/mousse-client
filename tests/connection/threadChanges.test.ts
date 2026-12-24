// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ComputerStore, memoryListsCache, type ListsCache } from '../../src/connection/computerStore'
import { keptThreadChanges, THREAD_CHANGE_RETRY_MS } from '../../src/connection/threadChanges'
import { ThreadBusyError } from '../../src/connection/threadActions'
import { unreachable, type ComputerLists, type ComputerSession, type ListsHandlers, type ListThread, type SessionState, type ThreadStatus } from '../../src/connection/types'
import { NetError } from '../../src/net/errors'

const thread = (extra: Partial<ListThread> = {}): ListThread => ({ id: 't', title: 'Relay backoff', createdAt: 1, updatedAt: 100, order: 0, pinned: false, settled: false, started: true, ...extra })
const listsOf = (threads: ListThread[], status: Record<string, ThreadStatus> = {}): ComputerLists => ({ projects: [], threads, chats: [], bots: [], status, receivedAt: 1 })

/** A computer that takes changes to its threads and sends its lists after each. */
class Desk {
  threads = [thread()]
  status: Record<string, ThreadStatus> = {}
  calls: unknown[][] = []
  /** Answers the next changes in place of making them. */
  answers: Array<() => Promise<void>> = []
  online = true
  private end?: () => void
  private handlers?: ListsHandlers

  push() { this.handlers?.lists(listsOf(this.threads, this.status)); this.handlers?.state?.('live') }

  private async make(call: unknown[], patch: Partial<ListThread>) {
    this.calls.push(call)
    const answer = this.answers.shift()
    if (answer) return answer()
    this.threads = this.threads.map((entry) => (entry.id === call[1] ? { ...entry, ...patch, updatedAt: entry.updatedAt + 1 } : entry))
  }

  open = async (): Promise<ComputerSession> => {
    if (!this.online) throw new NetError('peer_offline')
    let state: SessionState = 'open'
    const listeners = new Set<(state: SessionState) => void>()
    this.end = () => { state = 'closed'; for (const listener of listeners) listener(state) }
    return {
      nodeId: 'node',
      state: () => state,
      onStateChange: (listener: (state: SessionState) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      endReason: () => (state === 'closed' ? 'lost' : undefined),
      endMessage: () => undefined,
      watchLists: (handlers: ListsHandlers) => { this.handlers = handlers; this.push(); return () => { this.handlers = undefined } },
      threadMenu: {
        pin: (id: string, pinned: boolean) => this.make(['pin', id, pinned], { pinned }),
        archive: (id: string, settled: boolean, force = false) => this.make(['archive', id, settled, ...(force ? ['force'] : [])], { settled, ...(settled ? { pinned: false } : {}) }),
        rename: (id: string, title: string) => this.make(['rename', id, title], { title }),
      },
    } as unknown as ComputerSession
  }

  shut() { this.online = false; this.end?.() }
}

const stores: ComputerStore[] = []
afterEach(() => { vi.useRealTimers(); for (const store of stores.splice(0)) store.dispose() })

function phone(desk: Desk, cache: ListsCache = memoryListsCache()) {
  const store = new ComputerStore({ nodeId: 'node', accountId: 'acct', cache, open: desk.open, drop: () => undefined, reconnectDelaysMs: [1] })
  stores.push(store)
  store.connect()
  return { store, cache, row: (id = 't') => store.view().lists!.threads.find((entry) => entry.id === id)! }
}

/** A phone that knows the computer's threads, with the computer shut. */
async function away(desk = new Desk()) {
  const made = phone(desk)
  await vi.waitFor(() => expect(made.store.view().link).toBe('open'))
  desk.shut()
  await vi.waitFor(() => expect(made.store.view().link).not.toBe('open'))
  const back = async () => {
    desk.online = true
    made.store.retry()
    await vi.waitFor(() => expect(made.store.view().link).toBe('open'))
    await new Promise((resolve) => setTimeout(resolve, 5))
    desk.push()
  }
  return { ...made, desk, back }
}

describe('changes to threads of a computer out of reach', () => {
  it('shows at once, says that it waits, and goes to the computer when it is back', async () => {
    const { store, row, desk, back } = await away()
    await store.threadChanges.change('t', 'pinned', true)
    await store.threadChanges.change('t', 'title', 'Backoff')
    expect(row()).toMatchObject({ pinned: true, title: 'Backoff', unsent: true })
    expect(desk.calls).toEqual([])
    await back()
    expect(desk.calls).toEqual([['pin', 't', true], ['rename', 't', 'Backoff']])
    expect(row()).toMatchObject({ pinned: true, title: 'Backoff' })
    expect(row().unsent).toBeUndefined()
  })

  it('is still there after the app starts again, over the saved lists, which stay as the computer sent them', async () => {
    const desk = new Desk()
    desk.online = false
    const cache = memoryListsCache()
    cache.write('acct', 'node', listsOf([thread()]))
    const first = phone(desk, cache)
    await first.store.threadChanges.change('t', 'settled', true)
    first.store.dispose()
    expect(cache.read('acct', 'node')!.threads[0]!.settled).toBe(false)
    const second = phone(desk, cache)
    expect(second.row()).toMatchObject({ settled: true, unsent: true })
    desk.online = true
    second.store.retry()
    await vi.waitFor(() => expect(desk.calls).toEqual([['archive', 't', true]]))
    await vi.waitFor(() => expect(cache.readChanges('acct', 'node')).toEqual({}))
  })

  it('sends only the newest value, and nothing for a change taken back', async () => {
    const { store, row, desk, back } = await away()
    await store.threadChanges.change('t', 'title', 'One')
    await store.threadChanges.change('t', 'title', 'Two')
    await store.threadChanges.change('t', 'settled', true)
    await store.threadChanges.change('t', 'settled', false)
    expect(row()).toMatchObject({ title: 'Two', settled: false })
    await back()
    expect(desk.calls).toEqual([['rename', 't', 'Two']])
  })

  it('archiving takes the pin with it, as on the computer', async () => {
    const { store, row, desk, back } = await away()
    await store.threadChanges.change('t', 'pinned', true)
    await store.threadChanges.change('t', 'settled', true)
    expect(row()).toMatchObject({ settled: true, pinned: false })
    await back()
    expect(desk.calls).toEqual([['archive', 't', true]])
  })

  it('leaves a thread open that did something meanwhile', async () => {
    const { store, row, desk, back } = await away()
    await store.threadChanges.change('t', 'settled', true)
    desk.threads = [thread({ updatedAt: 200 })]
    desk.status = { t: { state: 'completed' } }
    await back()
    expect(desk.calls).toEqual([])
    expect(row().settled).toBe(false)
    expect(row().unsent).toBeUndefined()
  })

  it('archives a thread that only changed, such as its name', async () => {
    const { store, desk, back } = await away()
    await store.threadChanges.change('t', 'settled', true)
    desk.threads = [thread({ updatedAt: 200, title: 'Renamed there' })]
    await back()
    expect(desk.calls).toEqual([['archive', 't', true]])
  })

  it('gives a thread renamed on both sides the name from the phone', async () => {
    const { store, row, desk, back } = await away()
    await store.threadChanges.change('t', 'title', 'From the phone')
    desk.threads = [thread({ updatedAt: 200, title: 'Renamed there' })]
    await back()
    expect(desk.calls).toEqual([['rename', 't', 'From the phone']])
    expect(row().title).toBe('From the phone')
  })

  it('never stops work to archive: a refusal leaves the thread as it is there', async () => {
    const { store, row, desk, back } = await away()
    await store.threadChanges.change('t', 'settled', true)
    desk.answers = [async () => { throw new ThreadBusyError('This thread is still working.') }]
    await back()
    expect(desk.calls).toEqual([['archive', 't', true]])
    expect(row().settled).toBe(false)
    expect(row().unsent).toBeUndefined()
  })

  it('does not pin a thread archived there meanwhile, and drops a change to one deleted there', async () => {
    const desk = new Desk()
    desk.threads = [thread(), thread({ id: 'gone' })]
    const { store, desk: same, back, cache } = await away(desk)
    await store.threadChanges.change('t', 'pinned', true)
    await store.threadChanges.change('gone', 'title', 'Lost')
    same.threads = [thread({ settled: true })]
    same.answers = [async () => { throw new Error('This thread is gone from the computer.') }]
    await back()
    expect(same.calls).toEqual([['rename', 'gone', 'Lost']])
    expect(cache.readChanges('acct', 'node')).toEqual({})
  })

  it('stops and archives now or not at all', async () => {
    const { store, row, desk, back } = await away()
    await expect(store.threadChanges.change('t', 'settled', true, true)).rejects.toThrow('can’t be reached')
    expect(row().settled).toBe(false)
    await back()
    expect(desk.calls).toEqual([])
  })

  it('forgets them with the account', async () => {
    const { store, cache } = await away()
    await store.threadChanges.change('t', 'pinned', true)
    cache.clearAccount('acct')
    expect(cache.readChanges('acct', 'node')).toEqual({})
  })
})

describe('changes to threads of a connected computer', () => {
  const near = async () => {
    const desk = new Desk()
    const made = phone(desk)
    await vi.waitFor(() => expect(made.store.view().link).toBe('open'))
    return { ...made, desk }
  }

  it('shows at once without a word that it waits', async () => {
    const { store, row, desk } = await near()
    let answer = () => undefined as void
    desk.answers = [() => new Promise<void>((resolve) => { answer = resolve })]
    const done = store.threadChanges.change('t', 'pinned', true)
    expect(row().pinned).toBe(true)
    expect(row().unsent).toBeUndefined()
    await vi.waitFor(() => expect(desk.calls).toHaveLength(1))
    answer()
    await done
    expect(row().pinned).toBe(true)
  })

  it('puts the row back when the computer refuses, and says why', async () => {
    const { store, row, desk } = await near()
    desk.answers = [async () => { throw new Error('Disk full') }]
    await expect(store.threadChanges.change('t', 'pinned', true)).rejects.toThrow('Disk full')
    expect(row().pinned).toBe(false)
  })

  it('keeps a change whose answer never came and asks again; taken back, that is sent too', async () => {
    const { store, row, desk } = await near()
    vi.useFakeTimers()
    const lost = async () => { throw unreachable(new Error('Couldn’t reach the computer. Try again.')) }
    desk.answers = [lost]
    await store.threadChanges.change('t', 'settled', true)
    expect(row()).toMatchObject({ settled: true, unsent: true })
    await vi.advanceTimersByTimeAsync(THREAD_CHANGE_RETRY_MS)
    expect(desk.calls).toHaveLength(2)
    expect(row().unsent).toBeUndefined()

    desk.answers = [lost]
    await store.threadChanges.change('t', 'pinned', true)
    await store.threadChanges.change('t', 'pinned', false)
    expect(desk.calls.slice(2)).toEqual([['pin', 't', true], ['pin', 't', false]])
  })

  it('a thread changed twice in a row ends at the last', async () => {
    const { store, row, desk } = await near()
    await Promise.all([store.threadChanges.change('t', 'settled', true), store.threadChanges.change('t', 'settled', false)])
    expect(desk.threads[0]!.settled).toBe(false)
    expect(row().settled).toBe(false)
  })
})

it('reads only what it can use from saved changes', () => {
  expect(keptThreadChanges({ a: { pinned: true, settled: 'yes' }, b: { title: '' }, c: null, d: { seen: 4 } })).toEqual({ a: { pinned: true } })
  expect(keptThreadChanges([1])).toEqual({})
})
