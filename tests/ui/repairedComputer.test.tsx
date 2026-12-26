import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import type { EngineComputerStatus, MousseNetPluginInterface, PairingUpdateEvent } from '../../src/net/engine/contract'
import type { SessionLink } from '../../src/net/session'
import { NetError } from '../../src/net/errors'
import { EngineMousseConnection } from '../../src/connection/engineConnection'
import { memoryListsCache } from '../../src/connection/computerStore'
import type { BootStorage } from '../../src/connection/bootCache'
import { ConnectionProvider, useComputer, useConnectionContext } from '../../src/ui/hooks/connection'
import { THREAD_SEND, type ComputerStore } from '../../src/connection/computerStore'
import type { Access } from '../../src/net/accessByPerson'
import type { ComputerLists } from '../../src/connection/types'
import { holdUnsent, loadDraft, resetHandovers, saveDraft } from '../../src/ui/lib/composerPrefs'
import { fakeEngine, peer } from '../connection/fakeEngine'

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
})
