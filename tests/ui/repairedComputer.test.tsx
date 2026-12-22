import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import type { EngineComputerStatus, MousseNetPluginInterface, PairingUpdateEvent } from '../../src/net/engine/contract'
import type { SessionLink } from '../../src/net/session'
import { NetError } from '../../src/net/errors'
import { EngineMousseConnection } from '../../src/connection/engineConnection'
import { memoryListsCache } from '../../src/connection/computerStore'
import type { BootStorage } from '../../src/connection/bootCache'
import { ConnectionProvider, useComputer } from '../../src/ui/hooks/connection'
import { fakeEngine, peer } from '../connection/fakeEngine'

const studio: EngineComputerStatus = { identity: 'id-studio', name: 'Studio', kind: 'connected' }

function memoryStorage(): BootStorage {
  const data = new Map<string, string>()
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) } as unknown as BootStorage
}

function fakePlugin() {
  const pairing = new Set<(e: PairingUpdateEvent) => void>()
  const plugin = {
    start: async () => ({ protocol: '1.4', minor: 4, bytePath: { url: 'ws://127.0.0.1:1/bytes', token: 't', port: 1 } }),
    stop: async () => undefined,
    engineProtocol: async () => ({ protocol: '1.4', minor: 4 }),
    listComputers: async () => ({ revision: 1, computers: [studio] }),
    connectionInfo: async ({ identity }: { identity: string }) => ({ identity, kind: 'connected', path: 'relay' }),
    perfSpans: async () => ({ spans: [] }),
    onForeground: () => undefined, onBackground: () => undefined, onNetworkChange: () => undefined,
    addListener: async (name: string, listener: (e: PairingUpdateEvent) => void) => {
      if (name !== 'pairingUpdate') return { remove: async () => undefined }
      pairing.add(listener)
      return { remove: async () => void pairing.delete(listener) }
    },
  } as unknown as MousseNetPluginInterface
  return { plugin, paired: (identity: string) => { for (const l of pairing) l({ attemptId: 'a1', phase: 'paired', identity } as PairingUpdateEvent) } }
}

/** A session link the computer can refuse, as it does when it removed this phone. */
function link() {
  let state = 'open'
  let reason: Error | undefined
  const closeListeners = new Set<() => void>()
  const stateListeners = new Set<(s: string) => void>()
  const made = {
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
