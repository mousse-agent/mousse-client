import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EngineComputerStatus, MousseNetPluginInterface } from '../../src/net/engine/contract'
import type { SessionLink } from '../../src/net/session'
import { NetError } from '../../src/net/errors'
import { EngineMousseConnection } from '../../src/connection/engineConnection'
import { RealComputerSession } from '../../src/connection/computerSession'
import { ComputerStore, memoryListsCache } from '../../src/connection/computerStore'
import { isUnreachable } from '../../src/connection/types'
import type { BootStorage } from '../../src/connection/bootCache'
import { fakeEngine, peer } from './fakeEngine'

const studio: EngineComputerStatus = { identity: 'id-studio', name: 'Studio', kind: 'connected' }

function memoryStorage(): BootStorage {
  const data = new Map<string, string>()
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) } as unknown as BootStorage
}

function plugin(): MousseNetPluginInterface {
  return {
    start: async () => ({ protocol: '1.4', minor: 4, bytePath: { url: 'ws://127.0.0.1:1/bytes', token: 't', port: 1 } }),
    stop: async () => undefined,
    engineProtocol: async () => ({ protocol: '1.4', minor: 4 }),
    listComputers: async () => ({ revision: 1, computers: [studio] }),
    connectionInfo: async ({ identity }: { identity: string }) => ({ identity, kind: 'connected', path: 'relay' }),
    perfSpans: async () => ({ spans: [] }),
    onForeground: () => undefined, onBackground: () => undefined, onNetworkChange: () => undefined,
    addListener: async () => ({ remove: async () => undefined }),
  } as unknown as MousseNetPluginInterface
}

/** A link that a test closes with an error, as the engine's routed session does when its pipe drops. */
function closeableLink() {
  let state = 'open'
  let reason: Error | undefined
  const stateListeners = new Set<(s: string) => void>()
  const closeListeners = new Set<() => void>()
  const link = {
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
  return { link: link as unknown as SessionLink, drop }
}

/** A session with no engine behind it: the store itself then handles the return to the app. */
const bare = async (openLink: () => Promise<SessionLink>) => new RealComputerSession({
  nodeId: 'id-studio', leaf: await openLink(), endReason: (error) => (isUnreachable(error) ? 'lost' : 'ended'),
})

async function setup(openLink: () => Promise<SessionLink>, engine = true) {
  fakeEngine([peer('id-studio')])
  const conn = new EngineMousseConnection({ plugin: plugin(), openSessionLink: openLink, bootStorage: memoryStorage() })
  if (engine) await conn.start()
  stop = () => conn.stop()
  const store = new ComputerStore({
    nodeId: 'id-studio',
    accountId: 'engine',
    cache: memoryListsCache(),
    reconnectDelaysMs: [1_000],
    quietReconnectMs: 10_000,
    drop: () => undefined,
    open: () => (engine ? conn.openComputer('id-studio') : bare(openLink)),
  })
  const links: string[] = []
  store.subscribe(() => links.push(store.view().link))
  await vi.advanceTimersByTimeAsync(0)
  return { store, links }
}

let stop: () => Promise<void> = async () => undefined
afterEach(async () => {
  await stop()
  vi.unstubAllGlobals()
})

describe('engine session drops', () => {
  it('reconnects quietly when the engine reports the computer unreachable', async () => {
    vi.useFakeTimers()
    try {
      const made: ReturnType<typeof closeableLink>[] = []
      const { store, links } = await setup(async () => { made.push(closeableLink()); return made.at(-1)!.link })
      expect(store.view().link).toBe('open')
      for (const code of ['peer_offline', 'deadline_exceeded', 'route_unreachable']) {
        links.length = 0
        made.at(-1)!.drop(new NetError(code, 'The other computer stopped answering.'))
        expect(store.view().link).toBe('connecting')
        expect(store.view().error).toBeUndefined()
        await vi.advanceTimersByTimeAsync(1_000)
        expect(store.view().link).toBe('open')
        expect(links).not.toContain('closed')
        expect(links).not.toContain('error')
      }
      store.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('closes at once on a refusal or a session closed on purpose', async () => {
    vi.useFakeTimers()
    try {
      for (const error of [new NetError('forbidden', 'Not allowed.'), new NetError('cancelled', 'Session closed.')]) {
        const made: ReturnType<typeof closeableLink>[] = []
        const { store } = await setup(async () => { made.push(closeableLink()); return made.at(-1)!.link })
        made.at(-1)!.drop(error)
        expect(store.view().link).toBe('closed')
        expect(store.view().error).toBe(error.message)
        store.dispose()
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears a computer that removed this phone', async () => {
    vi.useFakeTimers()
    try {
      const made: ReturnType<typeof closeableLink>[] = []
      const { store } = await setup(async () => { made.push(closeableLink()); return made.at(-1)!.link })
      made.at(-1)!.drop(new NetError('revoked', 'This computer removed this phone.', { reason: 'removed' }))
      expect(store.view().link).toBe('removed')
      store.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('reconnects quietly on return after the app was away longer than the quiet window', async () => {
    vi.useFakeTimers()
    try {
      let first: ReturnType<typeof closeableLink> | undefined
      let reachable = false
      const { store, links } = await setup(async () => {
        if (!first) { first = closeableLink(); return first.link }
        if (!reachable) throw new NetError('peer_offline', 'The other computer stopped answering.')
        return closeableLink().link
      }, false)
      first!.drop(new NetError('peer_offline', 'The other computer stopped answering.'))
      // Away in another app for a minute: the quiet window is over and the failure shows.
      await vi.advanceTimersByTimeAsync(60_000)
      expect(store.view().link).toBe('error')
      // Back in the app, the first attempt still fails (the path is waking up): no banner.
      links.length = 0
      store.resume()
      await vi.advanceTimersByTimeAsync(0)
      expect(store.view().link).toBe('connecting')
      expect(store.view().error).toBeUndefined()
      reachable = true
      await vi.advanceTimersByTimeAsync(1_000)
      expect(store.view().link).toBe('open')
      expect(links).not.toContain('error')
      expect(links).not.toContain('closed')
      store.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('renews the quiet window only once, however often resume runs', async () => {
    vi.useFakeTimers()
    try {
      let first: ReturnType<typeof closeableLink> | undefined
      const { store } = await setup(async () => {
        if (!first) { first = closeableLink(); return first.link }
        throw new NetError('peer_offline', 'The other computer stopped answering.')
      }, false)
      first!.drop(new NetError('peer_offline', 'The other computer stopped answering.'))
      // Network notifications every few seconds for a minute.
      for (let i = 0; i < 20; i++) {
        store.resume()
        await vi.advanceTimersByTimeAsync(3_000)
      }
      expect(store.view().link).toBe('error')
      store.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows the failure once the quiet window is over and the computer stays unreachable', async () => {
    vi.useFakeTimers()
    try {
      let first: ReturnType<typeof closeableLink> | undefined
      const { store, links } = await setup(async () => {
        if (!first) { first = closeableLink(); return first.link }
        throw new NetError('peer_offline', 'The other computer stopped answering.')
      })
      first!.drop(new NetError('peer_offline', 'The other computer stopped answering.'))
      expect(store.view().link).toBe('connecting')
      await vi.advanceTimersByTimeAsync(8_000)
      expect(links).not.toContain('error')
      await vi.advanceTimersByTimeAsync(4_000)
      expect(store.view().link).toBe('error')
      expect(store.view().error).toMatch(/stopped answering/)
      store.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})
