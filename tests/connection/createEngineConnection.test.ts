import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createNativeEngineConnection } from '../../src/connection/createEngineConnection'
import { PhoneComputerIdentity } from '../../src/connection/computerIdentity'
import { ComputerPins } from '../../src/connection/computerPins'
import * as ports from '../../src/connection/computerProofPort'
import { ComputerStore, memoryListsCache } from '../../src/connection/computerStore'
import { isUnreachable } from '../../src/connection/types'
import type { MousseNetPluginInterface, PairingUpdateEvent } from '../../src/net/engine/contract'
import { fakeEngine, peer } from './fakeEngine'
import { referenceText } from '../../src/ui/lib/threadReference'

const STUDIO = 'id-studio'

const pairing = new Set<(event: PairingUpdateEvent) => void>()

function plugin(more: object = {}): MousseNetPluginInterface {
  return {
    stop: async () => undefined,
    start: async () => ({ protocol: '1.6', minor: 6, bytePath: { url: 'ws://127.0.0.1:1/bytes', token: 't', port: 1 } }),
    listComputers: async () => ({ revision: 1, computers: [{ identity: STUDIO, name: 'Studio', kind: 'connected' }] }),
    addListener: async (name: string, listener: (event: PairingUpdateEvent) => void) => {
      if (name === 'pairingUpdate') pairing.add(listener)
      return { remove: async () => void pairing.delete(listener) }
    },
    ...more,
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
  // As ConnectionProvider does.
  connection.onComputerAccessChange?.((_, state) => (state === 'available' ? store.paired() : store.endAccess()))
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
  it('names a computer that only says its id by it in the references it copies', async () => {
    const id = 'cmp_0123456789abcdefghjkmnpqrs'
    fakeEngine([peer(STUDIO)], { computerId: id })
    const { store } = await open()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(shown(store)).toBe('open')
    expect(referenceText([{ nodeId: STUDIO, threadId: 't-1' }], (nodeId) => ports.appComputerPins().knownAs(nodeId))).toBe(`mousse://thread/${id}:t-1`)
  })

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
    // An open meanwhile is answered at once.
    let answer: unknown = 'none yet'
    connection.openComputer(STUDIO).catch((error: unknown) => { answer = error })
    await vi.advanceTimersByTimeAsync(100)
    expect(isUnreachable(answer)).toBe(true)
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

describe('opening a computer again on the connection it is on', () => {
  it('ends the hello under way before the next when the news of a pairing comes late', async () => {
    const engine = fakeEngine([peer(STUDIO)], { helloMs: 40 })
    const { store } = await open()
    await vi.advanceTimersByTimeAsync(20)
    expect(engine.hellos).toHaveLength(1)
    for (const listener of pairing) listener({ attemptId: 'a1', phase: 'paired', identity: STUDIO, computerName: 'Studio' })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(engine.hellos).toEqual([{ peer: STUDIO, refused: false }, { peer: STUDIO, refused: false }])
    expect(shown(store)).toBe('open')
  })

  it('says hello again on a better path proven just before the pipe to the engine closed', async () => {
    const engine = fakeEngine([peer(STUDIO)], { helloMs: 40 })
    const { store, seen } = await open()
    await vi.advanceTimersByTimeAsync(1_000)
    engine.list([peer(STUDIO, { candidate: '2' })])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(engine.hellos).toHaveLength(2)
    seen.length = 0
    engine.drop([peer(STUDIO, { generation: '2' })])
    await vi.advanceTimersByTimeAsync(5_000)
    expect(engine.hellos).toHaveLength(3)
    expect(shown(store)).toBe('open')
    expect(seen.filter((link) => /error|closed/.test(link))).toEqual([])
  })
})

describe('a thread’s status after the connection moved twice', () => {
  // The native side ends the old connection's streams and lists the computer again at once: either may come first.
  it.each([
    { gone: 'drops', first: 'streams' },
    { gone: 'drops', first: 'list' },
    { gone: 'gives way to a better one', first: 'list' },
  ])('follows the computer when a path the app proved $gone and the $first comes first', async ({ gone, first }) => {
    const engine = fakeEngine([peer(STUDIO)])
    const { store } = await open()
    const status = () => store.view().lists?.status.t1?.state
    const list = async (more: Parameters<typeof peer>[1]) => {
      engine.list([peer(STUDIO, more)])
      await vi.advanceTimersByTimeAsync(1_000)
    }
    await vi.advanceTimersByTimeAsync(1_000)
    await list({ candidate: '2' })
    await list({ generation: '2' })
    engine.status('2', 't1', 'processing')
    expect(status()).toBe('processing')

    if (first === 'streams') engine.endStreams('2')
    if (gone === 'drops') await list({ state: 'connecting', generation: null })
    else await list({ generation: '2', candidate: '3' })
    await list({ generation: '3' })
    engine.endStreams('2')
    expect(shown(store)).toBe('open')
    engine.status('3', 't1', 'completed')
    expect(status()).toBe('completed')
  })
})

describe('the name computers get for this phone', () => {
  const bytePath = { url: 'ws://127.0.0.1:1/bytes', token: 't', port: 1 }
  const named = (deviceName?: string) => ({
    start: async () => ({ protocol: '1.6', minor: 6, bytePath, ...(deviceName === undefined ? {} : { deviceName }) }),
    startPairing: vi.fn(async () => ({ attemptId: 'a' })),
    pairWithIp: vi.fn(async () => ({ attemptId: 'b' })),
  })
  async function start(more: ReturnType<typeof named>, deviceName?: string) {
    const connection = await createNativeEngineConnection({ plugin: plugin(more), ...(deviceName ? { deviceName } : {}) })
    cleanUp.push(() => connection.stop())
    const opened = connection.openComputer(STUDIO)
    await vi.advanceTimersByTimeAsync(1_000)
    await opened
    return connection
  }

  it('is the phone’s model in the hello and in both ways to pair', async () => {
    const engine = fakeEngine([peer(STUDIO)])
    const pixel = named('Pixel 8')
    const connection = await start(pixel)
    expect(engine.phoneNames).toEqual(['Pixel 8'])
    await connection.startPairing('mousse://pair#x')
    await connection.pairWithIp('192.0.2.5', 'ABCDEF123456')
    expect(pixel.startPairing).toHaveBeenCalledWith(expect.objectContaining({ deviceName: 'Pixel 8' }))
    expect(pixel.pairWithIp).toHaveBeenCalledWith(expect.objectContaining({ deviceName: 'Pixel 8' }))
  })

  it('is Phone when the engine says none, and the one given when the app gives one', async () => {
    const engine = fakeEngine([peer(STUDIO)])
    await start(named())
    await start(named(' '))
    await start(named('Pixel 8'), 'Tablet')
    expect(engine.phoneNames).toEqual(['Phone', 'Phone', 'Tablet'])
  })
})
