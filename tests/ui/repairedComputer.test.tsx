import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import type { EngineComputerStatus, MousseNetPluginInterface, PairingUpdateEvent } from '../../src/net/engine/contract'
import type { SessionLink } from '../../src/net/session'
import { NetError } from '../../src/net/errors'
import { EngineMousseConnection } from '../../src/connection/engineConnection'
import { memoryListsCache } from '../../src/connection/computerStore'
import { keepForgottenIsMe, type BootStorage } from '../../src/connection/bootCache'
import { ConnectionProvider, useComputer, useConnectionContext } from '../../src/ui/hooks/connection'
import { THREAD_SEND, type ComputerStore } from '../../src/connection/computerStore'
import type { Access } from '../../src/net/accessByPerson'
import type { ComputerLists } from '../../src/connection/types'
import { ensureDraftOrigin, holdUnsent, loadDraft, resetHandovers, saveDraft } from '../../src/ui/lib/composerPrefs'
import { fakeEngine, peer } from '../connection/fakeEngine'
import * as draftAttachments from '../../src/ui/lib/draftAttachments'

const studio: EngineComputerStatus = { identity: 'id-studio', name: 'Studio', kind: 'connected' }

function memoryStorage(): BootStorage {
  const data = new Map<string, string>()
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) } as unknown as BootStorage
}

function fakePlugin() {
  const pairing = new Set<(e: PairingUpdateEvent) => void>()
  const listed = new Set<(e: { revision: number; computers: EngineComputerStatus[] }) => void>()
  let revision = 1
  const plugin = {
    start: async () => ({ protocol: '1.4', minor: 4, bytePath: { url: 'ws://127.0.0.1:1/bytes', token: 't', port: 1 } }),
    stop: async () => undefined,
    engineProtocol: async () => ({ protocol: '1.4', minor: 4 }),
    listComputers: async () => ({ revision: 1, computers: [studio] }),
    connectionInfo: async ({ identity }: { identity: string }) => ({ identity, kind: 'connected', path: 'relay' }),
    perfSpans: async () => ({ spans: [] }),
    onForeground: () => undefined, onBackground: () => undefined, onNetworkChange: () => undefined,
    forgetComputer: async () => undefined,
    addListener: async (name: string, listener: (e: unknown) => void) => {
      if (name === 'computersChanged') listed.add(listener)
      if (name !== 'pairingUpdate') return { remove: async () => undefined }
      pairing.add(listener)
      return { remove: async () => void pairing.delete(listener) }
    },
  } as unknown as MousseNetPluginInterface
  return {
    plugin,
    paired: (identity: string) => { for (const l of pairing) l({ attemptId: 'a1', phase: 'paired', identity } as PairingUpdateEvent) },
    /** The engine lists Studio again, as it does once it is paired after being forgotten. */
    listed: () => { revision += 1; for (const l of listed) l({ revision, computers: [studio] }) },
  }
}

/** A session link the computer can refuse, as it does when it removed this phone; `access` is what its hello says. */
function link(access?: Access) {
  let state = 'open'
  let reason: Error | undefined
  const closeListeners = new Set<() => void>()
  const stateListeners = new Set<(s: string) => void>()
  const made = {
    access,
    path: 'direct',
    get state() { return state },
    get closeReason() { return reason },
    onStateChange: (l: (s: string) => void) => { stateListeners.add(l); return () => stateListeners.delete(l) },
    onClose: (l: () => void) => { closeListeners.add(l); return () => closeListeners.delete(l) },
    close: () => drop(new NetError('cancelled', 'Session closed.')),
    rpc: async () => ({}),
    snapshot: async () => ({ records: [] }),
    subscribe: () => () => undefined,
  }
  const drop = (error: Error) => {
    if (state === 'closed') return
    state = 'closed'
    reason = error
    for (const l of [...stateListeners]) l('closed')
    for (const l of [...closeListeners]) l()
  }
  return { link: made as unknown as SessionLink, drop }
}

function Link() {
  return <output aria-label="link">{useComputer('id-studio').link}</output>
}

let connection: EngineMousseConnection
afterEach(async () => {
  cleanup()
  resetHandovers()
  await connection.stop()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('a computer that removed this phone', () => {
  async function setup() {
    const { plugin, paired } = fakePlugin()
    const links: ReturnType<typeof link>[] = []
    fakeEngine([peer('id-studio')])
    connection = new EngineMousseConnection({
      plugin,
      openSessionLink: async () => { links.push(link()); return links.at(-1)!.link },
      bootStorage: memoryStorage(),
      threadCache: null,
    })
    await connection.start()
    render(<ConnectionProvider connection={connection} listsCache={memoryListsCache()}><Link /></ConnectionProvider>)
    await act(async () => undefined)
    expect(screen.getByLabelText('link').textContent).toBe('open')
    await act(async () => links.at(-1)!.drop(new NetError('revoked', 'This computer removed this phone.', { reason: 'removed' })))
    expect(screen.getByLabelText('link').textContent).toBe('removed')
    return { links, paired }
  }

  it('connects again once this phone is paired with it again, without a restart', async () => {
    const { links, paired } = await setup()
    await act(async () => paired('id-studio'))
    expect(screen.getByLabelText('link').textContent).toBe('open')
    expect(links).toHaveLength(2)
  })

  it('stays removed when only another computer is paired', async () => {
    const { links, paired } = await setup()
    await act(async () => paired('id-other'))
    expect(screen.getByLabelText('link').textContent).toBe('removed')
    expect(links).toHaveLength(1)
  })
})

/**
 * The phone is paired with a computer again after it was removed there, or forgotten here (i328). When the first hello
 * says it is somebody else's now, nothing the last person wrote waits in that computer's message boxes.
 */
describe('a computer paired again by somebody else', () => {
  const OWNER: Access = { level: 'full', isMe: true }
  const GUEST: Access = { level: 'full', isMe: false }

  /** Studio says `hello()` to each new link. Drafts are left for Studio and Attic, and Studio holds a failed message. */
  async function setup(hello: () => Access) {
    localStorage.clear()
    const { plugin, paired, listed } = fakePlugin()
    const links: ReturnType<typeof link>[] = []
    fakeEngine([peer('id-studio')])
    connection = new EngineMousseConnection({
      plugin,
      openSessionLink: async () => { links.push(link(hello())); return links.at(-1)!.link },
      bootStorage: memoryStorage(),
      threadCache: null,
    })
    await connection.start()
    let store!: ComputerStore
    function Store() {
      store = useConnectionContext().computer('id-studio')
      return null
    }
    // What the phone last read of Studio: its bot. A removal forgets it with the rest of Studio's lists.
    const lists = memoryListsCache()
    lists.write('', 'id-studio', { projects: [], threads: [], chats: [], bots: [{ id: 'bot-studio', name: 'Studio bot' }], status: {}, receivedAt: 1 } as unknown as ComputerLists)
    render(<ConnectionProvider connection={connection} listsCache={lists}><Link /><Store /></ConnectionProvider>)
    await act(async () => undefined)
    expect(screen.getByLabelText('link').textContent).toBe('open')
    saveDraft('id-studio.t1', 'Draft of the last person')
    saveDraft('id-studio.new', 'New thread of the last person')
    holdUnsent('id-studio.t2', 'k-held', 'Held words of the last person')
    saveDraft('id-attic.t1', 'Attic stays')
    saveDraft('bot:bot-studio', 'Bot draft of the last person')
    saveDraft('bot:bot-attic', 'Attic’s bot stays')
    await act(async () => {
      await store.outbox.enqueue(THREAD_SEND, 'k-failed', { threadId: 't3', text: 'Failed words of the last person' }, async () => { throw new NetError('forbidden') }).catch(() => undefined)
    })
    return { links, paired, listed }
  }
  const left = () => ['id-studio.t1', 'id-studio.new', 'id-studio.t3', 'id-attic.t1'].map(loadDraft)
  const bots = () => ['bot:bot-studio', 'bot:bot-attic'].map(loadDraft)
  const held = () => localStorage.getItem('mousse.composer.unsent.id-studio.t2')
  const removed = (links: ReturnType<typeof link>[]) => act(async () => links.at(-1)!.drop(new NetError('revoked', 'This computer removed this phone.', { reason: 'removed' })))

  it('drops what the last person left after the computer removed the phone, and another computer’s stays', async () => {
    let access = OWNER
    const { links, paired } = await setup(() => access)
    await removed(links)
    expect(screen.getByLabelText('link').textContent).toBe('removed')
    access = GUEST
    await act(async () => paired('id-studio'))
    await act(async () => undefined)
    expect(screen.getByLabelText('link').textContent).toBe('open')
    expect(left()).toEqual(['', '', '', 'Attic stays'])
    expect(held()).toBeNull()
    expect(bots()).toEqual(['', 'Attic’s bot stays'])
  })

  it('drops it too after this phone forgot the computer itself', async () => {
    let access = GUEST
    const { paired, listed } = await setup(() => access)
    await act(async () => connection.forgetComputer('id-studio'))
    access = OWNER
    await act(async () => { paired('id-studio'); listed() })
    await act(async () => undefined)
    expect(screen.getByLabelText('link').textContent).toBe('open')
    expect(left()).toEqual(['', '', '', 'Attic stays'])
    expect(held()).toBeNull()
    expect(bots()).toEqual(['', 'Attic’s bot stays'])
  })

  it('drops a bot’s draft also when the bot was only ever in the saved lists, never shown live, before the forget', async () => {
    // Home makes Studio's store from what was saved and only watches it: nothing changes on it before the forget.
    localStorage.clear()
    let access = OWNER
    const { plugin, paired, listed } = fakePlugin()
    fakeEngine([peer('id-studio')])
    connection = new EngineMousseConnection({ plugin, openSessionLink: async () => link(access).link, bootStorage: memoryStorage(), threadCache: null })
    await connection.start()
    // An earlier visit said whose the phone is; its session is gone.
    await act(async () => { (await connection.openComputer('id-studio')).close() })
    const lists = memoryListsCache()
    lists.write('', 'id-studio', { projects: [], threads: [], chats: [], bots: [{ id: 'bot-studio', name: 'Studio bot' }], status: {}, receivedAt: 1 } as unknown as ComputerLists)
    function Watched() {
      useConnectionContext().computer('id-studio')
      return null
    }
    render(<ConnectionProvider connection={connection} listsCache={lists}><Watched /></ConnectionProvider>)
    saveDraft('bot:bot-studio', 'Bot draft of the last person')
    saveDraft('bot:bot-attic', 'Attic’s bot stays')
    saveDraft('id-studio.x', 'Thread draft of the last person')
    await act(async () => connection.forgetComputer('id-studio'))
    access = GUEST
    await act(async () => { paired('id-studio'); listed() })
    // The first hello as somebody else's phone ends that opening, as a hand change does.
    await act(async () => { await connection.openComputer('id-studio').then((session) => session.close(), () => undefined) })
    expect(localStorage.getItem('mousse.composer.draft.id-studio.x')).toBeNull()
    expect(['bot:bot-studio', 'bot:bot-attic'].map(loadDraft)).toEqual(['', 'Attic’s bot stays'])
  })

  it('keeps it when the hello says the same as before, since that may be the same person', async () => {
    // A limit (i328): guest A removed, then guest B paired, says the same as A did. Without a holder mark from the
    // computer the phone can't tell them apart, so it keeps the drafts, as for A coming back, rather than drop words
    // that may be that person's own.
    const { links, paired } = await setup(() => GUEST)
    await removed(links)
    await act(async () => paired('id-studio'))
    await act(async () => undefined)
    expect(screen.getByLabelText('link').textContent).toBe('open')
    // The failed message's words went back to its draft as access ended, as for any removal.
    expect(left()).toEqual(['Draft of the last person', 'New thread of the last person', 'Failed words of the last person', 'Attic stays'])
    expect(held()).not.toBeNull()
    expect(bots()).toEqual(['Bot draft of the last person', 'Attic’s bot stays'])
  })

  /**
   * After a restart, drafts of bots the saved lists no longer name (deleted on Studio, or the lists cleared or capped):
   * only the computer saved with each says whose it is. One was saved before origins were, and names none.
   */
  function leaveUnlistedBotDrafts() {
    saveDraft('bot:bot-gone', 'Deleted bot’s draft of the last person')
    ensureDraftOrigin('bot:bot-gone', 'id-studio')
    saveDraft('bot:bot-attic-gone', 'Attic’s deleted bot stays')
    ensureDraftOrigin('bot:bot-attic-gone', 'id-attic')
    saveDraft('bot:bot-legacy', 'A draft from before stays')
  }
  const unlisted = () => ['bot:bot-gone', 'bot:bot-attic-gone', 'bot:bot-legacy'].map(loadDraft)
  const origins = () => ['bot:bot-gone', 'bot:bot-attic-gone', 'bot:bot-legacy'].map((key) => localStorage.getItem(`mousse.composer.origin.${key}`))

  it('drops the draft of a bot no list names by the computer saved with it, after a removal and a pairing by somebody else', async () => {
    let access = OWNER
    const { links, paired } = await setup(() => access)
    leaveUnlistedBotDrafts()
    await removed(links)
    access = GUEST
    await act(async () => paired('id-studio'))
    await act(async () => undefined)
    expect(screen.getByLabelText('link').textContent).toBe('open')
    expect(unlisted()).toEqual(['', 'Attic’s deleted bot stays', 'A draft from before stays'])
    expect(origins()).toEqual([null, '["id-attic"]', null])
  })

  it('drops it too after this phone forgot the computer and somebody else paired it', async () => {
    let access = GUEST
    const { paired, listed } = await setup(() => access)
    leaveUnlistedBotDrafts()
    await act(async () => connection.forgetComputer('id-studio'))
    access = OWNER
    await act(async () => { paired('id-studio'); listed() })
    await act(async () => undefined)
    expect(unlisted()).toEqual(['', 'Attic’s deleted bot stays', 'A draft from before stays'])
  })

  it('keeps it, and the computer saved with it, for the same person paired again', async () => {
    const { links, paired } = await setup(() => OWNER)
    leaveUnlistedBotDrafts()
    await removed(links)
    await act(async () => paired('id-studio'))
    await act(async () => undefined)
    expect(unlisted()).toEqual(['Deleted bot’s draft of the last person', 'Attic’s deleted bot stays', 'A draft from before stays'])
    expect(origins()).toEqual(['["id-studio"]', '["id-attic"]', null])
  })
})

/**
 * The phone forgot a computer, the app restarted, and the computer is paired again: whose the phone was there is kept
 * past the restart only while something of its message boxes stays saved, and goes with the first hello that says it.
 */
describe('a computer forgotten here, paired again after a restart', () => {
  const OWNER: Access = { level: 'full', isMe: true }
  const GUEST: Access = { level: 'full', isMe: false }
  const KEPT = 'mousse.forgottenIsMe.v1'
  const left = () => ['id-studio.t1', 'id-studio.t3', 'id-attic.t1'].map(loadDraft)
  const held = () => localStorage.getItem('mousse.composer.unsent.id-studio.t2')

  /** One app run on `storage`: Studio says `hello()` to each link; `forgetting` holds the engine's forget until released. */
  async function run(storage: BootStorage, hello: () => Access, { forgetting }: { forgetting?: Promise<void> } = {}) {
    const fp = fakePlugin()
    const plus = new Set<(e: unknown) => void>()
    const addListener = fp.plugin.addListener.bind(fp.plugin)
    Object.assign(fp.plugin, {
      forgetComputer: async () => { await forgetting },
      addListener: async (name: string, listener: (e: unknown) => void) => {
        if (name === 'plusChanged') plus.add(listener)
        return addListener(name as never, listener as never)
      },
    })
    fakeEngine([peer('id-studio')])
    connection = new EngineMousseConnection({ plugin: fp.plugin, openSessionLink: async () => link(hello()).link, bootStorage: storage, threadCache: null })
    await connection.start()
    let store!: ComputerStore
    function Store() {
      store = useConnectionContext().computer('id-studio')
      return null
    }
    render(<ConnectionProvider connection={connection} listsCache={memoryListsCache()}><Link /><Store /></ConnectionProvider>)
    await act(async () => undefined)
    const signedOut = () => { for (const l of plus) l({ kind: 'link', state: 'unlinked' }) }
    return { ...fp, store: () => store, signedOut }
  }

  /** A run that leaves drafts, held words and a failed message for Studio, a draft for Attic, then forgets Studio. */
  async function forgotten(storage: BootStorage, hello: Access) {
    localStorage.clear()
    saveDraft('id-attic.t1', 'Attic stays')
    const { store } = await run(storage, () => hello)
    expect(screen.getByLabelText('link').textContent).toBe('open')
    saveDraft('id-studio.t1', 'Draft of the last person')
    holdUnsent('id-studio.t2', 'k-held', 'Held words of the last person')
    await act(async () => {
      await store().outbox.enqueue(THREAD_SEND, 'k-failed', { threadId: 't3', text: 'Failed words of the last person' }, async () => { throw new NetError('forbidden') }).catch(() => undefined)
    })
    await act(async () => connection.forgetComputer('id-studio'))
    expect(storage.getItem('mousse.bootCache.v1')).not.toContain('id-studio')
  }

  /** The app starts again on `storage`, and Studio is paired again; its first hello says `hello`. */
  async function restartedAndPaired(storage: BootStorage, hello: Access) {
    cleanup()
    await connection.stop()
    resetHandovers()
    const again = await run(storage, () => hello)
    await act(async () => { again.paired('id-studio'); again.listed() })
    await act(async () => undefined)
    expect(screen.getByLabelText('link').textContent).toBe('open')
  }

  it('drops what the owner left when a guest pairs it again, and keeps another computer’s', async () => {
    const storage = memoryStorage()
    storage.setItem(KEPT, JSON.stringify([['id-attic', true]]))
    await forgotten(storage, OWNER)
    expect(JSON.parse(storage.getItem(KEPT)!)).toEqual([['id-attic', true], ['id-studio', true]])
    await restartedAndPaired(storage, GUEST)
    expect(left()).toEqual(['', '', 'Attic stays'])
    expect(held()).toBeNull()
    expect(JSON.parse(storage.getItem(KEPT)!)).toEqual([['id-attic', true]])
  })

  it('drops what a guest left when the owner pairs it again', async () => {
    const storage = memoryStorage()
    await forgotten(storage, GUEST)
    await restartedAndPaired(storage, OWNER)
    expect(left()).toEqual(['', '', 'Attic stays'])
    expect(held()).toBeNull()
    expect(storage.getItem(KEPT)).toBeNull()
  })

  it('keeps the drafts when the same person pairs it again, at another level too, and uses up what was kept', async () => {
    const storage = memoryStorage()
    await forgotten(storage, GUEST)
    await restartedAndPaired(storage, { level: 'read', isMe: false })
    expect(left()).toEqual(['Draft of the last person', 'Failed words of the last person', 'Attic stays'])
    expect(held()).not.toBeNull()
    expect(storage.getItem(KEPT)).toBeNull()
  })

  it('keeps it through a hello that doesn’t say whose the phone is, and drops the drafts at the next that says another', async () => {
    const storage = memoryStorage()
    await forgotten(storage, OWNER)
    await restartedAndPaired(storage, { level: 'full', isMe: false, isMeUnknown: true })
    expect(left()).toEqual(['Draft of the last person', 'Failed words of the last person', 'Attic stays'])
    expect(JSON.parse(storage.getItem(KEPT)!)).toEqual([['id-studio', true]])
    await restartedAndPaired(storage, GUEST)
    expect(left()).toEqual(['', '', 'Attic stays'])
    expect(storage.getItem(KEPT)).toBeNull()
  })

  it('keeps nothing when nothing of the computer’s message boxes is saved', async () => {
    // The attachment store answers, with none of Studio's.
    vi.spyOn(draftAttachments, 'keepsDraftAttachments').mockResolvedValue(false)
    localStorage.clear()
    const storage = memoryStorage()
    await run(storage, () => OWNER)
    saveDraft('id-attic.t1', 'Attic stays')
    await act(async () => connection.forgetComputer('id-studio'))
    expect(storage.getItem(KEPT)).toBeNull()
  })

  it('forgets what was kept when the drafts went before the computer was forgotten again', async () => {
    // The attachment store answers, with none of Studio's.
    vi.spyOn(draftAttachments, 'keepsDraftAttachments').mockResolvedValue(false)
    const storage = memoryStorage()
    localStorage.clear()
    saveDraft('id-studio.t1', 'Draft of the last person')
    saveDraft('id-attic.t1', 'Attic stays')
    storage.setItem(KEPT, JSON.stringify([['id-studio', true], ['id-attic', false]]))
    await run(storage, () => ({ level: 'full', isMe: true, isMeUnknown: true }))
    saveDraft('id-studio.t1', '')
    await act(async () => connection.forgetComputer('id-studio'))
    expect(JSON.parse(storage.getItem(KEPT)!)).toEqual([['id-attic', false]])
  })

  it('keeps Studio’s through any number of computers forgotten after it', async () => {
    const storage = memoryStorage()
    await forgotten(storage, OWNER)
    for (let i = 0; i < 40; i++) keepForgottenIsMe(`id-later-${i}`, false, storage)
    await restartedAndPaired(storage, GUEST)
    expect(left()).toEqual(['', '', 'Attic stays'])
  })

  it('forgets it at the next start once the last draft went after a hello that didn’t say whose the phone is', async () => {
    // The attachment store answers, with none of Studio's.
    vi.spyOn(draftAttachments, 'keepsDraftAttachments').mockResolvedValue(false)
    const storage = memoryStorage()
    await forgotten(storage, OWNER)
    await restartedAndPaired(storage, { level: 'full', isMe: false, isMeUnknown: true })
    expect(JSON.parse(storage.getItem(KEPT)!)).toEqual([['id-studio', true]])
    for (const key of ['id-studio.t1', 'id-studio.t3']) saveDraft(key, '')
    localStorage.removeItem('mousse.composer.unsent.id-studio.t2')
    cleanup()
    await connection.stop()
    resetHandovers()
    // Its hello doesn't say whose the phone is either: only the start's pruning takes it.
    await run(storage, () => ({ level: 'full', isMe: false, isMeUnknown: true }))
    expect(storage.getItem(KEPT)).toBeNull()
  })

  it('connects without waiting for the start to read the attachments, and tidies once they are known', async () => {
    const storage = memoryStorage()
    localStorage.clear()
    storage.setItem(KEPT, JSON.stringify([['id-studio', true]]))
    let found!: (kept: boolean) => void
    vi.spyOn(draftAttachments, 'keepsDraftAttachments').mockReturnValueOnce(new Promise((resolve) => { found = resolve }))
    // The store doesn't answer, and the hello doesn't say whose the phone is.
    void run(storage, () => ({ level: 'full', isMe: false, isMeUnknown: true }))
    await vi.waitFor(() => expect(screen.getByLabelText('link').textContent).toBe('open'))
    expect(JSON.parse(storage.getItem(KEPT)!)).toEqual([['id-studio', true]])
    await act(async () => found(false))
    expect(storage.getItem(KEPT)).toBeNull()
  })

  it('keeps it at a start without an attachment store, and drops the drafts at a handover once the store is back', async () => {
    const storage = memoryStorage()
    localStorage.clear()
    storage.setItem(KEPT, JSON.stringify([['id-studio', true]]))
    // No store for a while (this test environment has none): Studio's draft may still keep its attachments there.
    expect(globalThis.indexedDB).toBeUndefined()
    await run(storage, () => ({ level: 'full', isMe: false, isMeUnknown: true }))
    await act(async () => undefined)
    expect(JSON.parse(storage.getItem(KEPT)!)).toEqual([['id-studio', true]])
    // The store is back, with Studio's attachments; a guest pairs it after a restart.
    vi.spyOn(draftAttachments, 'keepsDraftAttachments').mockImplementation(async (matches) => matches('id-studio.t1'))
    const dropped = vi.spyOn(draftAttachments, 'dropDraftAttachments').mockResolvedValue(undefined)
    await restartedAndPaired(storage, GUEST)
    expect(dropped.mock.calls.some(([matches]) => matches('id-studio.t1') && !matches('id-attic.t1'))).toBe(true)
    expect(storage.getItem(KEPT)).toBeNull()
  })

  it('keeps it at a start whose read of the attachments fails, since one may still be there', async () => {
    const storage = memoryStorage()
    localStorage.clear()
    storage.setItem(KEPT, JSON.stringify([['id-studio', true]]))
    vi.spyOn(draftAttachments, 'keepsDraftAttachments').mockResolvedValue(undefined)
    await run(storage, () => ({ level: 'full', isMe: false, isMeUnknown: true }))
    await act(async () => undefined)
    expect(JSON.parse(storage.getItem(KEPT)!)).toEqual([['id-studio', true]])
  })

  it('keeps it on a forget whose read of the attachments fails', async () => {
    const storage = memoryStorage()
    localStorage.clear()
    vi.spyOn(draftAttachments, 'keepsDraftAttachments').mockResolvedValue(undefined)
    await run(storage, () => GUEST)
    await act(async () => connection.forgetComputer('id-studio'))
    expect(JSON.parse(storage.getItem(KEPT)!)).toEqual([['id-studio', false]])
  })

  it('keeps what a forget kept while the start still read the attachments, for words saved since', async () => {
    const storage = memoryStorage()
    localStorage.clear()
    storage.setItem(KEPT, JSON.stringify([['id-studio', true]]))
    let found!: (kept: boolean) => void
    vi.spyOn(draftAttachments, 'keepsDraftAttachments').mockReturnValueOnce(new Promise((resolve) => { found = resolve }))
    await run(storage, () => OWNER)
    saveDraft('id-studio.t1', 'Draft of the owner')
    await act(async () => connection.forgetComputer('id-studio'))
    expect(JSON.parse(storage.getItem(KEPT)!)).toEqual([['id-studio', true]])
    await act(async () => found(false))
    expect(JSON.parse(storage.getItem(KEPT)!)).toEqual([['id-studio', true]])
  })

  it('drops the words of a retry the forget cut off, put back while it read the attachments, when a guest pairs it after a restart', async () => {
    // The attachment store answers, with none of Studio's: only the words put back keep it.
    vi.spyOn(draftAttachments, 'keepsDraftAttachments').mockResolvedValue(false)
    const storage = memoryStorage()
    localStorage.clear()
    const { store } = await run(storage, () => OWNER)
    let attempts = 0
    await act(async () => {
      await store().outbox.enqueue(THREAD_SEND, 'k-retried', { threadId: 't3', text: 'Retried words of the owner' }, async () => {
        attempts += 1
        if (attempts === 1) throw new NetError('forbidden')
        await new Promise(() => undefined)
      }).catch(() => undefined)
    })
    // Nothing of Studio's message boxes is saved while the retry is on its way.
    await act(async () => store().retryThreadText('k-retried', () => undefined))
    expect(loadDraft('id-studio.t3')).toBe('')
    await act(async () => connection.forgetComputer('id-studio'))
    expect(loadDraft('id-studio.t3')).toContain('Retried words of the owner')
    expect(JSON.parse(storage.getItem(KEPT)!)).toEqual([['id-studio', true]])
    await restartedAndPaired(storage, GUEST)
    expect(loadDraft('id-studio.t3')).toBe('')
  })

  it('keeps what a forget kept for attachments while the start still read them', async () => {
    const storage = memoryStorage()
    localStorage.clear()
    storage.setItem(KEPT, JSON.stringify([['id-studio', true]]))
    let found!: (kept: boolean) => void
    vi.spyOn(draftAttachments, 'keepsDraftAttachments')
      .mockReturnValueOnce(new Promise((resolve) => { found = resolve }))
      .mockResolvedValueOnce(true)
    await run(storage, () => ({ level: 'full', isMe: true, isMeUnknown: true }))
    await act(async () => connection.forgetComputer('id-studio'))
    expect(JSON.parse(storage.getItem(KEPT)!)).toEqual([['id-studio', true]])
    await act(async () => found(false))
    expect(JSON.parse(storage.getItem(KEPT)!)).toEqual([['id-studio', true]])
  })

  it('keeps nothing when the account signs out while the forget is on its way', async () => {
    const storage = memoryStorage()
    localStorage.clear()
    let release!: () => void
    const { signedOut } = await run(storage, () => OWNER, { forgetting: new Promise<void>((resolve) => { release = resolve }) })
    saveDraft('id-studio.t1', 'Draft of the last person')
    let forgetting!: Promise<void>
    await act(async () => { forgetting = connection.forgetComputer('id-studio') })
    await act(async () => signedOut())
    await act(async () => { release(); await forgetting })
    expect(storage.getItem(KEPT)).toBeNull()
  })

  it('forgets what was kept on a sign-out', async () => {
    const storage = memoryStorage()
    storage.setItem(KEPT, JSON.stringify([['id-gone', true]]))
    localStorage.clear()
    saveDraft('id-gone.t1', 'Draft of the last person')
    const { signedOut } = await run(storage, () => OWNER)
    await act(async () => signedOut())
    expect(storage.getItem(KEPT)).toBeNull()
  })

  it('keeps the drafts as before when nothing was kept (an older app forgot it)', async () => {
    const storage = memoryStorage()
    await forgotten(storage, OWNER)
    storage.removeItem(KEPT)
    await restartedAndPaired(storage, GUEST)
    expect(left()).toEqual(['Draft of the last person', 'Failed words of the last person', 'Attic stays'])
  })

  it('keeps it when only a draft’s attachments are saved', async () => {
    const storage = memoryStorage()
    localStorage.clear()
    vi.spyOn(draftAttachments, 'keepsDraftAttachments').mockImplementation(async (matches) => matches('id-studio.t1'))
    await run(storage, () => GUEST)
    await act(async () => connection.forgetComputer('id-studio'))
    expect(JSON.parse(storage.getItem(KEPT)!)).toEqual([['id-studio', false]])
  })

  it('keeps nothing stale when it is paired again and says hello while the forget still looks for attachments', async () => {
    const storage = memoryStorage()
    localStorage.clear()
    let found!: (kept: boolean) => void
    vi.spyOn(draftAttachments, 'keepsDraftAttachments').mockReturnValueOnce(new Promise((resolve) => { found = resolve }))
    let access = OWNER
    const { paired, listed } = await run(storage, () => access)
    let forgetting!: Promise<void>
    await act(async () => { forgetting = connection.forgetComputer('id-studio') })
    access = GUEST
    await act(async () => { paired('id-studio'); listed() })
    await act(async () => undefined)
    expect(screen.getByLabelText('link').textContent).toBe('open')
    await act(async () => { found(true); await forgetting })
    expect(storage.getItem(KEPT)).toBeNull()
  })

  /**
   * The only work kept for Studio is the draft of a bot no list names (deleted there, or its lists gone with the forget),
   * found by the computer saved beside it (`ensureDraftOrigin`): words, or attachments alone. Beside it, Attic's draft
   * and a legacy bot draft that names no computer. Studio is then forgotten in a run whose first hello said `hello`.
   */
  async function forgottenWithUnlistedBot(storage: BootStorage, hello: Access, { attachmentsOnly = false } = {}) {
    localStorage.clear()
    saveDraft('id-attic.t1', 'Attic stays')
    saveDraft('bot:bot-legacy', 'A legacy bot draft stays')
    vi.spyOn(draftAttachments, 'keepsDraftAttachments').mockImplementation(async (matches) => attachmentsOnly && matches('bot:bot-gone'))
    const dropped = vi.spyOn(draftAttachments, 'dropDraftAttachments').mockResolvedValue(undefined)
    await run(storage, () => hello)
    if (attachmentsOnly) ensureDraftOrigin('bot:bot-gone', 'id-studio')
    else saveDraft('bot:bot-gone', 'Unlisted bot draft of the last person', 'id-studio')
    await act(async () => connection.forgetComputer('id-studio'))
    expect(JSON.parse(storage.getItem(KEPT)!)).toEqual([['id-studio', hello.isMe]])
    return { droppedBot: () => dropped.mock.calls.some(([matches]) => matches('bot:bot-gone') && !matches('bot:bot-legacy')) }
  }
  const others = () => ['id-attic.t1', 'bot:bot-legacy'].map(loadDraft)
  const botOrigin = () => localStorage.getItem('mousse.composer.origin.bot:bot-gone')

  it.each([['the owner', OWNER, GUEST], ['a guest', GUEST, OWNER]])('drops an unlisted bot’s draft, the only work kept, that %s left, when another person pairs it after a restart', async (_, before, after) => {
    const storage = memoryStorage()
    await forgottenWithUnlistedBot(storage, before)
    await restartedAndPaired(storage, after)
    expect(loadDraft('bot:bot-gone')).toBe('')
    expect(botOrigin()).toBeNull()
    expect(others()).toEqual(['Attic stays', 'A legacy bot draft stays'])
  })

  it('keeps an unlisted bot’s draft, the only work kept, when the same person pairs it after a restart', async () => {
    const storage = memoryStorage()
    await forgottenWithUnlistedBot(storage, OWNER)
    await restartedAndPaired(storage, OWNER)
    expect(loadDraft('bot:bot-gone')).toBe('Unlisted bot draft of the last person')
    expect(botOrigin()).toBe('["id-studio"]')
    expect(others()).toEqual(['Attic stays', 'A legacy bot draft stays'])
  })

  it('drops the attachments of an unlisted bot’s draft, the only work kept, when another person pairs it after a restart', async () => {
    const storage = memoryStorage()
    const { droppedBot } = await forgottenWithUnlistedBot(storage, OWNER, { attachmentsOnly: true })
    await restartedAndPaired(storage, GUEST)
    expect(droppedBot()).toBe(true)
    expect(botOrigin()).toBeNull()
    expect(others()).toEqual(['Attic stays', 'A legacy bot draft stays'])
  })
})
