import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createNativeEngineConnection } from '../../src/connection/createEngineConnection'
import { PhoneComputerIdentity } from '../../src/connection/computerIdentity'
import { ComputerPins } from '../../src/connection/computerPins'
import * as ports from '../../src/connection/computerProofPort'
import { ComputerStore, memoryListsCache } from '../../src/connection/computerStore'
import { isUnreachable } from '../../src/connection/types'
import type { MousseNetPluginInterface } from '../../src/net/engine/contract'
import { fakeEngine, peer } from './fakeEngine'

const STUDIO = 'id-studio'

function plugin(): MousseNetPluginInterface {
  return {
    stop: async () => undefined,
    start: async () => ({ protocol: '1.6', minor: 6, bytePath: { url: 'ws://127.0.0.1:1/bytes', token: 't', port: 1 } }),
    listComputers: async () => ({ revision: 1, computers: [{ identity: STUDIO, name: 'Studio', kind: 'connected' }] }),
    addListener: async () => ({ remove: async () => undefined }),
  } as unknown as MousseNetPluginInterface
}

const shown = (store: ComputerStore) => [store.view().link, store.view().error].filter(Boolean).join(': ')

const cleanUp: Array<() => Promise<void> | void> = []

/** The app's start as a screen sees it: the connection is made and the screen shows the computer at once. */
async function open() {
  const connection = await createNativeEngineConnection({ plugin: plugin() })
  const store = new ComputerStore({
    nodeId: STUDIO, accountId: 'engine', cache: memoryListsCache(), drop: () => undefined, open: () => connection.openComputer(STUDIO),
  })
  cleanUp.push(() => store.dispose(), () => connection.stop())
  const seen: string[] = []
  store.subscribe(() => seen.push(shown(store)))
  return { connection, store, seen }
}

beforeEach(() => {
  vi.useFakeTimers()
  const pins = new ComputerPins({ read: async () => null, write: async () => undefined })
  const identity = new PhoneComputerIdentity({
    readKey: async () => null, writeKey: async () => undefined, readRecord: async () => null, writeRecord: async () => undefined,
  }, { hasPairings: async () => true })
  vi.spyOn(ports, 'appComputerPins').mockReturnValue(pins)
  vi.spyOn(ports, 'appComputerIdentity').mockReturnValue({ identity, pins })
})
afterEach(async () => {
  for (const done of cleanUp.splice(0)) await done()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('opening a computer as the app starts', () => {
  it('says one hello when a screen shows the computer before the engine has listed it', async () => {
    const engine = fakeEngine([peer(STUDIO)], { listAfterMs: 25, helloMs: 40 })
    const { store, seen } = await open()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(engine.hellos).toEqual([{ peer: STUDIO, refused: false }])
    expect(shown(store)).toBe('open')
    expect(seen.filter((link) => !/^(connecting|open)$/.test(link))).toEqual([])
  })

  it('waits for a computer the engine is still connecting to', async () => {
    const engine = fakeEngine([peer(STUDIO, { state: 'connecting', generation: null })], { listAfterMs: 25, helloMs: 40 })
    const { connection, store } = await open()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(engine.hellos).toEqual([])
    expect(shown(store)).toBe('connecting')
    expect(isUnreachable(await connection.openComputer(STUDIO).catch((error: unknown) => error))).toBe(true)
    engine.list([peer(STUDIO)])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(engine.hellos).toEqual([{ peer: STUDIO, refused: false }])
    expect(shown(store)).toBe('open')
  })

  it('opens again by itself once the pipe to the engine is back', async () => {
    const engine = fakeEngine([peer(STUDIO)], { listAfterMs: 25, helloMs: 40 })
    const { store, seen } = await open()
    await vi.advanceTimersByTimeAsync(1_000)
    seen.length = 0
    engine.drop()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(engine.hellos).toEqual([{ peer: STUDIO, refused: false }, { peer: STUDIO, refused: false }])
    expect(shown(store)).toBe('open')
    expect(seen.filter((link) => /error|closed/.test(link))).toEqual([])
  })
})
