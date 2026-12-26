// What the phone shows and keeps on a computer whose owner lets this person only read. The computer's messages are its
// own recording (tests/fixtures/readerView.json, from the desktop's reader view).
import { afterEach, describe, expect, it, vi } from 'vitest'
import recording from '../fixtures/readerView.json'
import { RealComputerSession } from '../../src/connection/computerSession'
import { ComputerStore, storageListsCache, THREAD_SEND } from '../../src/connection/computerStore'
import { NetError } from '../../src/net/errors'
import { ENGINE_CACHE_ACCOUNT, EngineMousseConnection } from '../../src/connection/engineConnection'
import { memoryThreadCacheBackend, ThreadCache } from '../../src/connection/threadCache'
import type { ChatItem, ComputerLists, ComputerSession, ThreadDisplayState } from '../../src/connection/types'
import { accessOf, type Access } from '../../src/net/accessByPerson'
import { readBootCache } from '../../src/connection/bootCache'
import { handedOver, holderKey } from '../../src/connection/speech'
import type { LiveChange } from '../../src/net/live'
import type { SessionLink } from '../../src/net/session'
import { FULL, READ } from '../access'
import { fakeEngine, peer } from './fakeEngine'
import { fakeComputer, message, tick, until } from './helpers'

const step = (name: string, view: string) => recording.filter((entry) => entry.step === name && entry.view === view).map((entry) => entry.data)

function reader() {
  const remote = fakeComputer(READ)
  return { remote, session: new RealComputerSession({ nodeId: 'desk', leaf: remote.link }) }
}

describe('a computer this phone may only read', () => {
  it('has nothing on the session that writes', () => {
    const { session } = reader()
    expect([session.bots, session.speech, session.threadMenu, session.secretRequests, session.terminals, session.files, session.panels, session.quickActions, session.usageLimits, session.background]).toEqual(Array(10).fill(undefined))
  })

  it('lists the threads it is given, follows their changes, and takes the whole state after a project is unticked', async () => {
    const remote = fakeComputer(READ)
    const shared: string[][] = []
    const session = new RealComputerSession({ nodeId: 'desk', leaf: remote.link, onShared: (threadIds) => shared.push([...threadIds].sort()) })
    let lists!: ComputerLists
    session.watchLists({ lists: (value) => { lists = value } })
    const view = await remote.view('lists')
    const names = () => lists.threads.map((thread) => thread.title).sort()
    view.full(step('first state', 'lists')[0])
    await until(() => !!lists)
    expect(lists.projects.map((project) => project.name)).toEqual(['Shared'])
    expect(names()).toEqual(['Fix the login', 'Release notes'])
    expect(lists.threads.every((thread) => thread.started && !thread.settled)).toBe(true)
    expect(lists.status).toEqual({ fix: { state: 'processing' } })
    for (const changes of step('changes', 'lists')) view.send(...(changes as LiveChange[]))
    await until(() => lists.threads.length === 3)
    expect(lists.projects.map((project) => project.name)).toEqual(['Shared by us'])
    expect(names()).toEqual(['A new one', 'Fix the login', 'Release notes 1.2'])
    expect(lists.status).toEqual({})
    // Unticked: the computer ends the view, and the one asked for again is whole.
    view.end({ code: 'cancelled' })
    const again = await remote.view('lists')
    again.full(step('a project is unticked', 'lists')[1], 'run-2')
    await until(() => lists.threads.length === 1)
    expect(names()).toEqual(['A later one'])
    // What was read of the others goes.
    expect(shared[0]).toHaveLength(2)
    expect(shared.at(-1)).toEqual(lists.threads.map((thread) => thread.id))
  })

  it('shows a thread: its words, pictures, files and applet, and that it works', async () => {
    const { remote, session } = reader()
    let items: ChatItem[] = []
    let state: ThreadDisplayState | undefined
    session.openThread('fix', (next, display) => { items = next; state = display })
    const view = await remote.view('thread')
    view.full(step('first state', 'thread fix')[0])
    await until(() => items.length === 4)
    expect(items.map((item) => [item.role, item.text])).toEqual([
      ['user', 'The login fails, one word is wrong.'],
      ['assistant', 'The word was spelled wrong. The report is attached, the key is [secret LOGIN_KEY hidden].'],
      ['user', 'Is the word right now?'],
      ['user', 'It says:\n\n```\nwrong word'],
    ])
    expect(items.map((item) => item.handedFiles?.map(({ id, type }) => [id, type]))).toEqual([
      [['image:0', 'image'], ['file:0', 'pdf']],
      [['hf_1', 'text'], ['applet:chart:rev_1', 'applet']],
      undefined,
      [['file:0', 'text']],
    ])
    expect(state?.phase).toBeTruthy()
    const [first, second] = step('changes', 'thread fix').filter(Array.isArray)
    view.send(...(first as unknown as LiveChange[]))
    await until(() => !state?.phase)
    expect(items).toHaveLength(4)
    view.send(...(second as unknown as LiveChange[]))
    await until(() => items.at(-1)!.text === 'Now it works with [secret LOGIN_KEY hidden].')

    const applet = session.readerApplet('fix', 'm3', 'applet:chart:rev_1')
    const asked = await remote.next()
    expect([asked.method, asked.params]).toEqual(['thread.handedFile', { threadId: 'fix', messageId: 'm3', fileId: 'applet:chart:rev_1' }])
    await remote.send({ t: 'rpc.result', id: asked.id, result: step('reads', 'applet')[0] })
    expect(await applet).toMatchObject({ title: 'Logins per day', html: '<p>3</p>', data: { logins: 3 } })
  })

  it('reads on past an older page that holds nothing for a reader', async () => {
    const { remote, session } = reader()
    let items: ChatItem[] = []
    session.openThread('fix', (next) => { items = next })
    const view = await remote.view('thread')
    view.full({ ...(step('first state', 'thread fix')[0] as object), earlier: { before: 'c1' } })
    await until(() => items.length === 5)
    expect(items[0]!.text).toBe('Earlier messages')
    const loading = session.loadEarlier('fix')
    const first = await remote.answer('thread.messages', { messages: [], earlier: { before: 'c2' } })
    expect(first.params).toMatchObject({ before: 'c1' })
    const second = await remote.answer('thread.messages', { messages: [message('m0', 'user', 'The oldest', 1)] })
    expect(second.params).toMatchObject({ before: 'c2' })
    await loading
    expect(items[0]!.text).toBe('The oldest')
  })

  it('shows nothing of a thread that moved out of what it may read', async () => {
    const { remote, session } = reader()
    let items: ChatItem[] = []
    let state: ThreadDisplayState | undefined
    session.openThread('fix', (next, display) => { items = next; state = display })
    const view = await remote.view('thread')
    view.full(step('first state', 'thread fix')[0])
    await until(() => items.length === 4)
    view.end({ code: 'stream_unknown' })
    await until(() => !!state?.accessError)
    expect(items).toEqual([])
  })
})

describe('when the owner changes the level', () => {
  it('keeps no list of a computer that is off, and says why', async () => {
    const remote = fakeComputer({ access: { level: 'off', isMe: false } })
    const session = new RealComputerSession({ nodeId: 'attic', leaf: remote.link })
    const store = new ComputerStore({ nodeId: 'attic', accountId: '', cache: storageListsCache(), open: async () => session, access: () => remote.link.access, drop: () => undefined })
    store.subscribe(() => undefined)
    await until(() => !!store.view().listsError)
    expect(store.view()).toMatchObject({ access: { level: 'off' }, listsError: 'The owner doesn’t let you in on this computer. Ask them for access.' })
    expect(store.view().lists).toBeUndefined()
    expect(remote.viewed()).toBe(false)
  })

  it('drops the session, the lists and the saved threads, and opens again with the new level', async () => {
    void fakeEngine([peer('desk')])
    const cache = new ThreadCache(memoryThreadCacheBackend())
    const saved = { state: { messages: [message('m0', 'user', 'Secret', 1)] }, savedAt: 1 }
    let access: Access = FULL.access
    let changed!: (access: Access | undefined) => void
    const openSessionLink = async () => ({
      access, state: 'open', onStateChange: () => () => undefined, onClose: () => () => undefined, close: () => undefined,
      rpc: async () => ({}), view: () => ({ close: () => undefined }), onAccessChange: (fn: typeof changed) => { changed = fn; return () => undefined },
    }) as unknown as SessionLink
    const plugin = {
      start: async () => ({ bytePath: { url: 'ws://127.0.0.1:1/bytes', token: 't', port: 1 } }), stop: async () => undefined, forgetComputer: async () => undefined,
      listComputers: async () => ({ revision: 1, computers: [{ identity: 'desk', name: 'Desk', kind: 'connected' }] }), addListener: async () => ({ remove: async () => undefined }),
    }
    const connection = new EngineMousseConnection({ plugin: plugin as never, openSessionLink, threadCache: cache })
    await connection.start()
    const heard: string[] = []
    connection.onComputerAccessChange((_, state) => heard.push(state))
    const first = await connection.openComputer('desk')
    cache.scope(ENGINE_CACHE_ACCOUNT, 'desk').write('fix', saved)
    // A tick that changed keeps the session: only what was refused is asked for again.
    changed(FULL.access)
    expect(heard).toEqual([])
    access = READ.access
    changed(access)
    expect(heard).toEqual(['ended', 'available'])
    await cache.settle()
    expect(await cache.scope(ENGINE_CACHE_ACCOUNT, 'desk').read('fix')).toBeUndefined()
    const second = await connection.openComputer('desk')
    expect(second).not.toBe(first)
    expect([first.bots === undefined, second.bots === undefined]).toEqual([false, true])
    expect(connection.accessTo('desk')).toMatchObject(READ.access)
    // The level changed once: whose the phone is, as recordings compare it, moved on.
    expect(connection.accessTo('desk')?.generation).toBe(1)
    vi.unstubAllGlobals()
  })

  it('counts every change of whose the phone is at the same level, so a change and back still shows, and a recording begun before stops', async () => {
    void fakeEngine([peer('desk')])
    let access: Access = FULL.access
    let changed!: (access: Access | undefined) => void
    const openSessionLink = async () => ({
      access, state: 'open', onStateChange: () => () => undefined, onClose: () => () => undefined, close: () => undefined,
      rpc: async () => ({}), view: () => ({ close: () => undefined }), onAccessChange: (fn: typeof changed) => { changed = fn; return () => undefined },
    }) as unknown as SessionLink
    const plugin = {
      start: async () => ({ bytePath: { url: 'ws://127.0.0.1:1/bytes', token: 't', port: 1 } }), stop: async () => undefined, forgetComputer: async () => undefined,
      listComputers: async () => ({ revision: 1, computers: [{ identity: 'desk', name: 'Desk', kind: 'connected' }] }), addListener: async () => ({ remove: async () => undefined }),
    }
    const connection = new EngineMousseConnection({ plugin: plugin as never, openSessionLink })
    await connection.start()
    const heard: string[] = []
    connection.onComputerAccessChange((_, state) => heard.push(state))
    const first = await connection.openComputer('desk')
    expect(connection.accessTo('desk')).toEqual({ ...FULL.access, generation: 0 })
    // A recording begins as the owner's.
    const began = holderKey(connection.accessTo('desk'))
    // Given to a guest with Full: access ends and opens anew as the guest's (i325), and the count moves once.
    access = { level: 'full', isMe: false }
    changed(access)
    expect(heard).toEqual(['ended', 'available'])
    const second = await connection.openComputer('desk')
    expect(second).not.toBe(first)
    expect(connection.accessTo('desk')).toEqual({ level: 'full', isMe: false, generation: 1 })
    // The recording begun as the owner's is stopped after the reopen: nothing of it goes as the guest's (#423).
    expect(handedOver(began, holderKey(connection.accessTo('desk')))).toBe(true)
    // Back to the owner: the same again, and the count moves a second time, so a change and back still shows.
    access = FULL.access
    changed(access)
    expect(heard).toEqual(['ended', 'available', 'ended', 'available'])
    const third = await connection.openComputer('desk')
    expect(connection.accessTo('desk')).toEqual({ level: 'full', isMe: true, generation: 2 })
    expect(handedOver(began, holderKey(connection.accessTo('desk')))).toBe(true)
    // The same person again changes nothing: the session and the count stay, and a recording begun now goes on.
    const now = holderKey(connection.accessTo('desk'))
    changed(FULL.access)
    expect(connection.accessTo('desk')?.generation).toBe(2)
    expect(heard).toHaveLength(4)
    expect(await connection.openComputer('desk')).toBe(third)
    expect(handedOver(now, holderKey(connection.accessTo('desk')))).toBe(false)
    vi.unstubAllGlobals()
  })
})

describe('when the owner gives the phone to somebody else, or takes it back', () => {
  const OWNER: Access = FULL.access
  const GUEST: Access = { level: 'full', isMe: false }
  const started: EngineMousseConnection[] = []
  afterEach(async () => {
    await Promise.all(started.splice(0).map((connection) => connection.stop()))
    vi.unstubAllGlobals()
  })

  /**
   * The engine connection to Desk and Attic. Desk's hellos say `hello()` and its `change` tells a change mid-session;
   * Attic's owner keeps the phone as it is. `kept` is what the phone saved of Desk's access before, as stored.
   */
  async function desk(hello: () => Access | undefined, kept?: unknown) {
    void fakeEngine([peer('desk'), peer('attic')])
    const data = new Map<string, string>()
    const bootStorage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value), removeItem: (key: string) => void data.delete(key) }
    if (kept) bootStorage.setItem('mousse.bootCache.v1', JSON.stringify({ version: 1, savedAt: 1, computers: [{ nodeId: 'desk', name: 'Desk', online: true, access: kept }], threads: {} }))
    const cache = new ThreadCache(memoryThreadCacheBackend())
    let changed!: (access: Access | undefined) => void
    const openSessionLink = async ({ peer: nodeId }: { peer: string }) => ({
      access: nodeId === 'desk' ? hello() : GUEST, state: 'open', onStateChange: () => () => undefined, onClose: () => () => undefined, close: () => undefined,
      rpc: async () => ({}), view: () => ({ close: () => undefined }),
      onAccessChange: (fn: typeof changed) => { if (nodeId === 'desk') changed = fn; return () => undefined },
    }) as unknown as SessionLink
    const plugin = {
      start: async () => ({ bytePath: { url: 'ws://127.0.0.1:1/bytes', token: 't', port: 1 } }), stop: async () => undefined, forgetComputer: async () => undefined,
      listComputers: async () => ({ revision: 1, computers: [{ identity: 'desk', name: 'Desk', kind: 'connected' }, { identity: 'attic', name: 'Attic', kind: 'connected' }] }),
      addListener: async () => ({ remove: async () => undefined }),
    }
    const connection = new EngineMousseConnection({ plugin: plugin as never, openSessionLink: openSessionLink as never, threadCache: cache, bootStorage })
    await connection.start()
    started.push(connection)
    /** What Desk's access did; Attic's goes in `elsewhere`. */
    const heard: string[] = []
    const elsewhere: string[] = []
    connection.onComputerAccessChange((nodeId, state) => (nodeId === 'desk' ? heard : elsewhere).push(state))
    /** Each end of Desk's access: whether it said the phone changed hands. */
    const hands: string[] = []
    connection.onComputerAccessChange((nodeId, state, change) => { if (nodeId === 'desk' && state === 'ended') hands.push(change?.handedOver ? 'handed over' : 'same person') })
    const saved = (nodeId = 'desk') => cache.scope(ENGINE_CACHE_ACCOUNT, nodeId).write('fix', { state: { messages: [message('m0', 'user', 'Secret', 1)] }, savedAt: 1 })
    const savedNow = async (nodeId = 'desk') => { await cache.settle(); return cache.scope(ENGINE_CACHE_ACCOUNT, nodeId).read('fix') }
    return { connection, heard, elsewhere, hands, saved, savedNow, bootStorage, change: (access: Access | undefined) => changed(access) }
  }

  it('ends what the owner left, and opens anew as the guest, at the same level; another computer keeps its own', async () => {
    let access = OWNER
    const { connection, heard, elsewhere, saved, savedNow, change } = await desk(() => access)
    const first = await connection.openComputer('desk')
    const attic = await connection.openComputer('attic')
    saved()
    saved('attic')
    access = GUEST
    change(access)
    expect(heard).toEqual(['ended', 'available'])
    expect(await savedNow()).toBeUndefined()
    const second = await connection.openComputer('desk')
    expect(second).not.toBe(first)
    expect(connection.accessTo('desk')).toMatchObject(GUEST)
    // Attic's owner changed nothing: its session and what it kept stay.
    expect(elsewhere).toEqual([])
    expect(await savedNow('attic')).toBeDefined()
    expect(await connection.openComputer('attic')).toBe(attic)
  })

  it('says the phone changed hands only when it did, at the same level or another; a level change of the same person does not', async () => {
    let access = OWNER
    const { connection, heard, hands, change } = await desk(() => access)
    await connection.openComputer('desk')
    const next = async (to: Access) => {
      access = to
      change(to)
      await connection.openComputer('desk')
    }
    await next(GUEST)
    await next({ level: 'read', isMe: false })
    await next(OWNER)
    expect(heard).toEqual(['ended', 'available', 'ended', 'available', 'ended', 'available'])
    expect(hands).toEqual(['handed over', 'same person', 'handed over'])
  })

  it('ends what the guest left when the owner takes it back', async () => {
    let access = GUEST
    const { connection, heard, saved, savedNow, change } = await desk(() => access)
    const first = await connection.openComputer('desk')
    saved()
    access = OWNER
    change(access)
    expect(heard).toEqual(['ended', 'available'])
    expect(await savedNow()).toBeUndefined()
    expect(await connection.openComputer('desk')).not.toBe(first)
  })

  it('ends it when the change came while the phone was away: the first hello back says so before anything goes', async () => {
    const { connection, heard, saved, savedNow } = await desk(() => GUEST, OWNER)
    saved()
    await expect(connection.openComputer('desk')).rejects.toMatchObject({ code: 'peer_offline' })
    expect(heard).toEqual(['ended', 'available'])
    expect(await savedNow()).toBeUndefined()
    await connection.openComputer('desk')
    expect(connection.accessTo('desk')).toMatchObject(GUEST)
  })

  it('keeps the session of the same person, and of a computer that says nothing of whose it is', async () => {
    let access: Access | undefined = GUEST
    const { connection, heard, saved, savedNow, change } = await desk(() => access)
    const first = await connection.openComputer('desk')
    saved()
    // The same person reconnecting, or another tick of the same level: nothing ends.
    change(GUEST)
    // From one guest to another at the same level the computer says the same: the phone cannot tell (a gap only a
    // holder mark from the computer closes).
    change({ ...GUEST })
    // A Mousse from before access says none.
    access = undefined
    change(undefined)
    expect(heard).toEqual([])
    expect(await savedNow()).toBeDefined()
    expect(await connection.openComputer('desk')).toBe(first)
  })

  it('takes a level said without whose the phone is as not known, either way, and ends nothing for it', async () => {
    // Kept as the owner's; the computer then says only the level.
    let access = accessOf({ level: 'full' })
    const { connection, heard, saved, savedNow, change } = await desk(() => access, OWNER)
    const first = await connection.openComputer('desk')
    saved()
    // Then says whose it is again.
    access = OWNER
    change(access)
    expect(heard).toEqual([])
    expect(await savedNow()).toBeDefined()
    expect(await connection.openComputer('desk')).toBe(first)
  })

  it('keeps a level saved without whose the phone is as not known when the phone starts again', async () => {
    for (const kept of [{ level: 'full' }, { level: 'full', isMe: false, isMeUnknown: true }]) {
      const { connection, heard } = await desk(() => OWNER, kept)
      await connection.openComputer('desk')
      expect(heard).toEqual([])
      // Nor does it count as a change to a recording begun before (#423's count).
      expect(connection.accessTo('desk')?.generation).toBe(0)
    }
  })

  it('still sees a hand change across a level said without whose the phone is, also after the phone starts again', async () => {
    for (const [from, to] of [[OWNER, GUEST], [GUEST, OWNER]]) {
      let access: Access | undefined = from
      const { connection, heard, change, bootStorage } = await desk(() => access)
      await connection.openComputer('desk')
      access = accessOf({ level: 'full' })
      change(access)
      // Not said keeps whose it was last known to be, also in what is saved for the next start.
      expect(connection.accessTo('desk')).toMatchObject(from)
      expect(connection.accessTo('desk')?.isMeUnknown).toBeUndefined()
      expect(readBootCache(bootStorage).computers.find((c) => c.nodeId === 'desk')?.access).toEqual(from)
      expect(heard).toEqual([])
      access = to
      change(access)
      expect(heard).toEqual(['ended', 'available'])
    }
  })

  it('sends nothing the last person left waiting offline once the phone is back: messages, bot messages, answers, secrets', async () => {
    const went: string[] = []
    const session = {
      nodeId: 'desk', state: () => 'open', onStateChange: () => () => undefined, watchLists: () => () => undefined, close: () => undefined,
      answerQuestions: async () => { went.push('answer'); return { ok: true } },
      secretRequests: { send: async () => { went.push('secret'); return { ok: true } } },
    } as unknown as ComputerSession
    /** The session the first open, from before the change, would have given, had it come back at all. */
    const stale = { ...session, answerQuestions: async () => { went.push('stale answer'); return { ok: true } } } as unknown as ComputerSession
    // Each open waits until the computer answers (`answer`): offline until then.
    let answer: (() => void) | undefined
    let opened = 0
    const store = new ComputerStore({ nodeId: 'desk', accountId: '', cache: storageListsCache(), open: () => { const n = ++opened; return new Promise((resolve) => { answer = () => resolve(n === 1 ? stale : session) }) }, drop: () => undefined })
    store.subscribe(() => undefined)
    await until(() => !!answer)
    const settled = [
      store.outbox.enqueue(THREAD_SEND, 'typed', { threadId: 't1', text: 'the owner’s words' }, async () => void went.push('message')),
      store.outbox.enqueue('bot.send', 'to-bot', { botId: 'b1', text: 'the owner’s words to a bot' }, async () => void went.push('bot')),
      store.answers.send({ threadId: 't1', requestId: 'approve', answers: {} as never }),
      store.secrets.send({ threadId: 't1', requestId: 'secret', choice: {} as never }),
    ].map((sending) => sending.then(() => 'settled', () => 'refused'))
    // What the phone's connection does when the first hello back says whose the phone is now.
    const offline = answer
    store.endAccess()
    store.paired()
    await until(() => answer !== offline)
    // The open from before the change answers late: nothing takes it, not even for a moment.
    offline!()
    await tick()
    expect(store.view().link).not.toBe('open')
    answer!()
    await until(() => store.view().link === 'open')
    expect(store.view().session).toBe(session)
    await Promise.all(settled)
    expect(went).toEqual([])
    expect([store.outbox.items().length, store.answers.pending(), store.secrets.pending()]).toEqual([0, 0, 0])
  })
})

describe('a message that had failed when access ends', () => {
  it('hands its words over, whether it is left failed or on its way again', async () => {
    const back: Array<[string, string, boolean]> = []
    const session = { nodeId: 'desk', state: () => 'open', onStateChange: () => () => undefined, watchLists: () => () => undefined, close: () => undefined } as unknown as ComputerSession
    const store = new ComputerStore({
      nodeId: 'desk', accountId: '', cache: storageListsCache(), open: async () => session, drop: () => undefined,
      unsent: (threadId, text, maybeSent) => back.push([threadId, text, maybeSent]),
    })
    store.subscribe(() => undefined)
    await until(() => store.view().link === 'open')
    const fail = async (key: string, threadId: string) => {
      const sent = store.outbox.enqueue(THREAD_SEND, key, { threadId, text: `words of ${key}` }, async () => { throw new NetError('forbidden') })
      await expect(sent).rejects.toBeInstanceOf(NetError)
    }
    await fail('a', 't1')
    await fail('b', 't2')
    await fail('c', 't2')
    store.withdrawThread('t1')
    expect(back).toEqual([['t1', 'words of a', false]])
    // Tried again, and still waiting as access ends.
    const waiting = store.outbox.enqueue(THREAD_SEND, 'first', { threadId: 't2', text: 'the composer’s own' }, () => new Promise(() => undefined))
    waiting.catch(() => undefined)
    store.retryThreadText('b', () => undefined)
    store.endAccess()
    await until(() => back.length === 3)
    expect(back.slice(1).sort()).toEqual([['t2', 'words of b', true], ['t2', 'words of c', false]])
  })

  it('hands none over when the person takes it back while its Retry waits', async () => {
    const back: string[] = []
    const session = { nodeId: 'desk', state: () => 'open', onStateChange: () => () => undefined, watchLists: () => () => undefined, close: () => undefined } as unknown as ComputerSession
    const store = new ComputerStore({
      nodeId: 'desk', accountId: '', cache: storageListsCache(), open: async () => session, drop: () => undefined,
      unsent: (_threadId, text) => back.push(text),
    })
    store.subscribe(() => undefined)
    await until(() => store.view().link === 'open')
    await expect(store.outbox.enqueue(THREAD_SEND, 'a', { threadId: 't1', text: 'words of a' }, async () => { throw new NetError('forbidden') })).rejects.toBeInstanceOf(NetError)
    void store.outbox.enqueue(THREAD_SEND, 'first', { threadId: 't1', text: 'before' }, () => new Promise(() => undefined)).catch(() => undefined)
    store.retryThreadText('a', () => undefined)
    store.outbox.forget(THREAD_SEND, 'a')
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(back).toEqual([])
  })

  it('hands none over when the phone changed hands: they were the last person’s, also one on its way again that fails after', async () => {
    const back: Array<[string, string, boolean]> = []
    const session = { nodeId: 'desk', state: () => 'open', onStateChange: () => () => undefined, watchLists: () => () => undefined, close: () => undefined } as unknown as ComputerSession
    const store = new ComputerStore({
      nodeId: 'desk', accountId: '', cache: storageListsCache(), open: async () => session, drop: () => undefined,
      unsent: (threadId, text, maybeSent) => back.push([threadId, text, maybeSent]),
    })
    store.subscribe(() => undefined)
    await until(() => store.view().link === 'open')
    for (const key of ['a', 'b']) {
      const sent = store.outbox.enqueue(THREAD_SEND, key, { threadId: 't1', text: `words of ${key}` }, async () => { throw new NetError('forbidden') })
      await expect(sent).rejects.toBeInstanceOf(NetError)
    }
    // Tried again, and its answer still out as the phone changes hands.
    let answer!: (failure: Error) => void
    const waiting = store.outbox.enqueue(THREAD_SEND, 'first', { threadId: 't1', text: 'before' }, () => new Promise((_, reject) => { answer = reject }))
    waiting.catch(() => undefined)
    let retried = false
    store.retryThreadText('b', () => { retried = true })
    store.endAccess({ handedOver: true })
    // The answer from before comes late.
    answer?.(new NetError('forbidden'))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(back).toEqual([])
    expect(retried).toBe(false)
    expect(store.outbox.items()).toEqual([])
  })
})
