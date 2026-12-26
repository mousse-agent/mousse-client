import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  EngineComputerStatus,
  EngineComputersChangedEvent,
  MousseNetPluginInterface,
  PairingUpdateEvent,
} from '../../src/net/engine/contract'
import type { SessionLink } from '../../src/net/session'
import { EngineMousseConnection, TELL_AGAIN_MS } from '../../src/connection/engineConnection'
import { BOOT_CACHE_KEY, BOOT_CACHE_MAX_BYTES, FORGOTTEN_IS_ME_KEY, encodeBootCache, keepForgottenIsMe, readBootCache, readForgottenIsMe, writeBootCache, type BootStorage } from '../../src/connection/bootCache'
import type { MousseConnection } from '../../src/connection/types'
import { fakeEngine, peer } from './fakeEngine'

const shortcuts = vi.hoisted(() => ({ forgotten: [] as Array<[string, boolean]> }))
vi.mock('../../src/ui/share/shareShortcuts', async (original) => ({
  ...(await original<typeof import('../../src/ui/share/shareShortcuts')>()),
  forgetShareComputer: async (nodeId: string, last: boolean) => { shortcuts.forgotten.push([nodeId, last]) },
}))

function memoryStorage(): BootStorage & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) }
}

function fakePlugin(computers: EngineComputerStatus[] = [], minor = 4) {
  const listeners = { computersChanged: new Set<(e: EngineComputersChangedEvent) => void>(), pairingUpdate: new Set<(e: PairingUpdateEvent) => void>() }
  const calls: Array<[string, unknown]> = []
  let attempt = 0
  const plugin = {
    start: vi.fn(async () => ({ protocol: '1.4', minor, bytePath: { url: 'ws://127.0.0.1:1/bytes', token: 't', port: 1 } })),
    stop: vi.fn(async () => undefined),
    engineProtocol: vi.fn(async () => ({ protocol: `1.${minor}`, minor })),
    bytePathEndpoint: vi.fn(),
    listComputers: vi.fn(async () => ({ revision: 1, computers })),
    connectionInfo: vi.fn(async ({ identity }: { identity: string }) => ({ identity, kind: 'connected' as const, path: 'relay' as const, connectMs: 120, directFailed: false, directProblem: 'not found on this network.' })),
    reaches: vi.fn(async () => ({ reaches: [{ kind: 'network' as const, host: '192.168.1.20:47100', last: true }, { kind: 'relay' as const, host: 'relay.mousse', last: false }] })),
    forgetComputer: vi.fn(async (o: unknown) => void calls.push(['forget', o])),
    probeDirectNow: vi.fn(async (o: unknown) => void calls.push(['probe', o])),
    parsePairingInput: vi.fn(async ({ raw }: { raw: string }) => {
      if (raw.startsWith('mousse://pair#code')) return { kind: 'link' as const, requiresCode: true, computerName: 'Studio' }
      if (raw.startsWith('mousse://pair')) return { kind: 'qr' as const, requiresCode: false, computerName: 'Studio' }
      return { kind: 'invalid' as const, requiresCode: false, error: 'Not a pairing link.' }
    }),
    startPairing: vi.fn(async (o: unknown) => { calls.push(['startPairing', o]); return { attemptId: `a${++attempt}` } }),
    pairWithIp: vi.fn(async (o: unknown) => { calls.push(['pairWithIp', o]); return { attemptId: `a${++attempt}` } }),
    cancelPairing: vi.fn(async (o: unknown) => void calls.push(['cancel', o])),
    onForeground: vi.fn(), onBackground: vi.fn(), onNetworkChange: vi.fn(),
    perfSpans: vi.fn(async () => ({ spans: [{ name: 'connect', subject: 'studio', startedAtMs: 0, marks: [{ label: 'hello', elapsedMs: 42 }], calls: 1, bytesIn: 10, bytesOut: 20, notes: [] }] })),
    addListener: vi.fn(async (name: 'computersChanged' | 'pairingUpdate', listener: (e: never) => void) => {
      const set = listeners[name] as Set<unknown>
      set.add(listener)
      return { remove: async () => void set.delete(listener) }
    }),
  }
  const emitPairing = (e: PairingUpdateEvent) => { for (const l of listeners.pairingUpdate) l(e) }
  const emitComputers = (e: EngineComputersChangedEvent) => { for (const l of listeners.computersChanged) l(e) }
  return { plugin: plugin as unknown as MousseNetPluginInterface & typeof plugin, calls, emitPairing, emitComputers }
}

function fakeLink(): SessionLink {
  return {
    path: 'direct', state: 'open', closeReason: undefined,
    onStateChange: () => () => undefined, onClose: () => () => undefined, close: () => undefined,
    rpc: async () => ({}), snapshot: async () => ({ records: [] }), subscribe: () => () => undefined,
  } as unknown as SessionLink
}

const studio: EngineComputerStatus = { identity: 'id-studio', name: 'Studio', kind: 'connected' }

afterEach(() => void vi.unstubAllGlobals())

describe('EngineMousseConnection', () => {
  it('lists paired computers without an account', async () => {
    const { plugin, emitComputers } = fakePlugin([studio, { identity: 'id-old', name: 'Old', kind: 'removed' }])
    const conn = new EngineMousseConnection({ plugin, openSessionLink: async () => fakeLink(), bootStorage: memoryStorage() })
    expect(conn.hasPairedComputers()).toBe(false)
    await conn.start()
    expect(conn.hasPairedComputers()).toBe(true)
    expect(await conn.listComputers()).toEqual([{ nodeId: 'id-studio', name: 'Studio', kind: 'computer', online: true, enrolled: true }])

    const changed = vi.fn()
    conn.onComputersChange(changed)
    emitComputers({ revision: 2, computers: [{ ...studio, kind: 'offline' }] })
    expect(changed).toHaveBeenCalledTimes(1)
    expect((await conn.listComputers())[0].online).toBe(false)
    // Older revisions are ignored.
    emitComputers({ revision: 1, computers: [] })
    expect(await conn.listComputers()).toHaveLength(1)
  })

  it('paints from the boot cache before the engine answers and forgets cleanly', async () => {
    const storage = memoryStorage()
    const { plugin } = fakePlugin([studio])
    const forgotten: string[] = []
    const first = new EngineMousseConnection({ plugin, openSessionLink: async () => fakeLink(), bootStorage: storage, forgotten: (identity) => void forgotten.push(identity) })
    await first.start()
    const second = new EngineMousseConnection({ plugin, openSessionLink: async () => fakeLink(), bootStorage: storage })
    expect((await second.listComputers()).map((c) => c.name)).toEqual(['Studio'])
    shortcuts.forgotten = []
    await first.forgetComputer('id-studio')
    expect(plugin.forgetComputer).toHaveBeenCalledWith({ identity: 'id-studio' })
    // Its computer id pin goes too.
    expect(forgotten).toEqual(['id-studio'])
    expect(readBootCache(storage).computers).toEqual([])
    // Its chats leave the share sheet, and as the last computer, every shortcut goes.
    expect(shortcuts.forgotten).toEqual([['id-studio', true]])
  })

  /** What the phone keeps of the computers still to be told, also over a start of the app. */
  function untoldStore() {
    const store = { text: null as string | null, read: async () => store.text, write: async (text: string) => { store.text = text } }
    return store
  }

  /** The app started on `plugin`: `told` counts what it said to a computer, which hears it when `hears` says so. */
  async function forgetting(plugin: MousseNetPluginInterface, untoldStorage = untoldStore(), hears = () => true) {
    const told: string[] = []
    const conn = new EngineMousseConnection({
      plugin, bootStorage: memoryStorage(), untoldStorage,
      openSessionLink: async (connection) => ({ ...fakeLink(), sayForgotten: async () => { told.push(connection.peer); return hears() } }),
    })
    await conn.start()
    return { conn, told, untoldStorage }
  }
  const away = peer('id-studio', { state: 'offline', generation: null })

  it('tells a connected computer that it is forgotten before the engine lets go of it, with a session open or not', async () => {
    for (const opened of [true, false]) {
      const { plugin } = fakePlugin([studio])
      fakeEngine([peer('id-studio')])
      const { conn, told } = await forgetting(plugin)
      if (opened) await conn.openComputer('id-studio')
      plugin.forgetComputer.mockImplementation(async () => void told.push('let go'))
      await conn.forgetComputer('id-studio')
      expect(await conn.listComputers()).toEqual([])
      await vi.waitFor(() => expect(told).toEqual(['id-studio', 'let go']))
    }
  })

  it('tells a computer that was off once it is back, also after the app was closed, and shows it nowhere until then', async () => {
    const { plugin } = fakePlugin([{ ...studio, kind: 'offline' }])
    fakeEngine([away])
    const first = await forgetting(plugin)
    await vi.waitFor(() => expect(first.conn.peerSnapshot()?.size).toBe(1))
    await first.conn.forgetComputer('id-studio')
    const nowhere = async (conn: EngineMousseConnection) => {
      expect(await conn.listComputers()).toEqual([])
      expect(conn.hasPairedComputers()).toBe(false)
      expect([...conn.peerSnapshot()!.keys()]).toEqual([])
      await expect(conn.openComputer('id-studio')).rejects.toThrow()
    }
    await nowhere(first.conn)
    expect(plugin.forgetComputer).not.toHaveBeenCalled()

    const engine = fakeEngine([away])
    const { conn, told, untoldStorage } = await forgetting(plugin, first.untoldStorage)
    await vi.waitFor(() => expect(conn.peerSnapshot()).toBeDefined())
    await nowhere(conn)
    engine.list([peer('id-studio')])
    await vi.waitFor(() => expect(plugin.forgetComputer).toHaveBeenCalledWith({ identity: 'id-studio' }))
    expect(told).toEqual(['id-studio'])
    await nowhere(conn)
    await vi.waitFor(() => expect(untoldStorage.text).toBe('[]'))
  })

  it('tells it again when it did not say that it heard', async () => {
    const { plugin } = fakePlugin([studio])
    fakeEngine([peer('id-studio')])
    let hears = false
    const { conn, told } = await forgetting(plugin, untoldStore(), () => hears)
    await conn.openComputer('id-studio')
    vi.useFakeTimers()
    try {
      await conn.forgetComputer('id-studio')
      await vi.advanceTimersByTimeAsync(100)
      expect(told).toHaveLength(1)
      expect(plugin.forgetComputer).not.toHaveBeenCalled()
      hears = true
      await vi.advanceTimersByTimeAsync(TELL_AGAIN_MS)
    } finally {
      vi.useRealTimers()
    }
    expect(told).toHaveLength(2)
    expect(plugin.forgetComputer).toHaveBeenCalledTimes(1)
  })

  it('keeps a computer paired again before it heard that it was forgotten, and never tells it', async () => {
    const { plugin, emitPairing } = fakePlugin([{ ...studio, kind: 'offline' }])
    const engine = fakeEngine([away])
    const { conn, told, untoldStorage } = await forgetting(plugin)
    await vi.waitFor(() => expect(conn.peerSnapshot()?.size).toBe(1))
    await conn.forgetComputer('id-studio')
    const { attemptId } = await conn.startPairing('mousse://pair#x')
    // The engine is connected over the new pairing before the app hears that it was made.
    plugin.listComputers.mockResolvedValue({ revision: 2, computers: [studio] })
    engine.list([peer('id-studio')])
    await new Promise((resolve) => setTimeout(resolve, 20))
    emitPairing({ attemptId, phase: 'paired', identity: 'id-studio', computerName: 'Studio' })
    await vi.waitFor(async () => expect(await conn.listComputers()).toMatchObject([{ nodeId: 'id-studio', online: true }]))
    await conn.openComputer('id-studio')
    expect([...conn.peerSnapshot()!.keys()]).toEqual(['id-studio'])
    expect(told).toEqual([])
    expect(plugin.forgetComputer).not.toHaveBeenCalled()
    expect(untoldStorage.text).toBe('[]')
  })

  it('still tells it when that pairing fails, and lets go at once of one that removed this phone itself', async () => {
    const { plugin, emitPairing } = fakePlugin([{ ...studio, kind: 'offline' }])
    const engine = fakeEngine([away])
    const { conn, told } = await forgetting(plugin)
    await conn.forgetComputer('id-studio')
    const { attemptId } = await conn.startPairing('mousse://pair#x')
    engine.list([peer('id-studio')])
    emitPairing({ attemptId, phase: 'failed' })
    await vi.waitFor(() => expect(plugin.forgetComputer).toHaveBeenCalledTimes(1))
    expect(told).toEqual(['id-studio'])

    fakeEngine([peer('id-studio', { state: 'offline', generation: null, reason: 'access_denied' })])
    const other = await forgetting(plugin)
    await other.conn.forgetComputer('id-studio')
    await vi.waitFor(() => expect(plugin.forgetComputer).toHaveBeenCalledTimes(2))
    expect(other.told).toEqual([])
  })

  it('lets go of it at once when the phone can’t keep that it is still to be told', async () => {
    const { plugin } = fakePlugin([{ ...studio, kind: 'offline' }])
    fakeEngine([away])
    const { conn } = await forgetting(plugin, { ...untoldStore(), write: async () => { throw new Error('full') } })
    await conn.forgetComputer('id-studio')
    expect(plugin.forgetComputer).toHaveBeenCalledWith({ identity: 'id-studio' })
    expect(await conn.listComputers()).toEqual([])
  })

  it('opens a fresh session after the same computer is paired again', async () => {
    const { plugin, emitPairing } = fakePlugin([studio])
    const open = vi.fn(async () => fakeLink())
    fakeEngine([peer('id-studio')])
    const conn = new EngineMousseConnection({ plugin, openSessionLink: open, bootStorage: memoryStorage() })
    await conn.start()
    const before = await conn.openComputer('id-studio')
    emitPairing({ attemptId: 'a1', phase: 'paired', identity: 'id-studio', computerName: 'Studio' })
    const after = await conn.openComputer('id-studio')
    expect(after).not.toBe(before)
    expect(open).toHaveBeenCalledTimes(2)
  })

  it('tells of a computer paired again once the engine lists it, so a session can open to it', async () => {
    const { plugin, emitPairing, emitComputers } = fakePlugin([{ ...studio, kind: 'removed' }])
    const engine = fakeEngine([])
    const conn = new EngineMousseConnection({ plugin, openSessionLink: async () => fakeLink(), bootStorage: memoryStorage() })
    await conn.start()
    const paired = vi.fn()
    conn.onComputerPaired(paired)
    emitPairing({ attemptId: 'a1', phase: 'paired', identity: 'id-studio', computerName: 'Studio' })
    expect(paired).not.toHaveBeenCalled()
    engine.list([peer('id-studio')])
    emitComputers({ revision: 2, computers: [studio] })
    expect(paired).toHaveBeenCalledExactlyOnceWith('id-studio')
    await expect(conn.openComputer('id-studio')).resolves.toBeDefined()
    emitComputers({ revision: 3, computers: [studio] })
    expect(paired).toHaveBeenCalledOnce()
  })

  it('opens a paired computer once over the injected session link', async () => {
    const { plugin } = fakePlugin([studio])
    const open = vi.fn(async () => fakeLink())
    fakeEngine([peer('id-studio')])
    const conn = new EngineMousseConnection({ plugin, openSessionLink: open, bootStorage: memoryStorage() })
    await conn.start()
    const a = await conn.openComputer('id-studio')
    const b = await conn.openComputer('id-studio')
    expect(a).toBe(b)
    expect(a.nodeId).toBe('id-studio')
    expect(open).toHaveBeenCalledTimes(1)
    await expect(conn.openComputer('nope')).rejects.toThrow(/not paired/)
  })

  it('passes pairing, IP pairing, cancel and probes to the engine and records JS spans', async () => {
    const { plugin } = fakePlugin()
    const conn = new EngineMousseConnection({ plugin, openSessionLink: async () => fakeLink(), bootStorage: memoryStorage() })
    await conn.startPairing('mousse://pair#code', '123456')
    await conn.pairWithIp('10.0.0.2', '654321', 47100)
    await conn.cancelPairing('a2')
    await conn.probeDirectNow('id-studio')
    expect(plugin.startPairing).toHaveBeenCalledWith({ raw: 'mousse://pair#code', code: '123456', scanned: false })
    expect(plugin.pairWithIp).toHaveBeenCalledWith({ host: '10.0.0.2', code: '654321', port: 47100 })
    expect(plugin.cancelPairing).toHaveBeenCalledWith({ attemptId: 'a2' })
    const spans = await conn.perfSpans()
    expect(spans.engine[0].name).toBe('connect')
    expect(spans.js.map((s) => s.name)).toEqual(['pair.start', 'pair.ip', 'probe.direct'])
    expect(spans.js.every((s) => typeof s.durationMs === 'number')).toBe(true)
  })
})

describe('boot cache', () => {
  it('round-trips computers and recent threads', () => {
    const storage = memoryStorage()
    writeBootCache({ computers: [{ nodeId: 'n', name: 'Studio' }], threads: { n: [{ id: 't1', title: 'Hello', updatedAt: 5 }, { id: 't2', title: 'Newer', updatedAt: 9 }] } }, storage)
    const cache = readBootCache(storage)
    expect(cache.computers).toEqual([{ nodeId: 'n', name: 'Studio' }])
    expect(cache.threads.n.map((t) => t.id)).toEqual(['t2', 't1'])
  })

  it('stays under the size cap and survives junk or missing storage', () => {
    const threads = Array.from({ length: 40 }, (_, i) => ({ id: `t${i}`, title: 'x'.repeat(500), updatedAt: i }))
    const big = { version: 1 as const, savedAt: 1, computers: Array.from({ length: 20 }, (_, i) => ({ nodeId: `n${i}`, name: `C${i}` })), threads: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`n${i}`, threads])) }
    expect(encodeBootCache(big).length).toBeLessThanOrEqual(BOOT_CACHE_MAX_BYTES)
    const storage = memoryStorage()
    storage.data.set(BOOT_CACHE_KEY, '{not json')
    expect(readBootCache(storage).computers).toEqual([])
    expect(readBootCache(undefined).computers).toEqual([])
    const full: BootStorage = { getItem: () => null, setItem: () => { throw new Error('quota') }, removeItem: () => undefined }
    expect(() => writeBootCache({ computers: [], threads: {} }, full)).not.toThrow()
  })
})

describe('whose the phone was on forgotten computers', () => {
  it('drops none for a count: each goes only when told, so the last person’s words stay protected', () => {
    const storage = memoryStorage()
    for (let i = 0; i < 100; i++) keepForgottenIsMe(`n${i}`, i % 2 === 0, storage)
    keepForgottenIsMe('n1', true, storage)
    const kept = readForgottenIsMe(storage)
    expect(kept.size).toBe(100)
    expect([kept.get('n0'), kept.get('n1'), kept.get('n99')]).toEqual([true, true, false])
  })

  it('forgets one and leaves the others, and keeps no key once none is left', () => {
    const storage = memoryStorage()
    keepForgottenIsMe('a', true, storage)
    keepForgottenIsMe('b', false, storage)
    keepForgottenIsMe('a', undefined, storage)
    expect([...readForgottenIsMe(storage)]).toEqual([['b', false]])
    keepForgottenIsMe('b', undefined, storage)
    expect(storage.data.has(FORGOTTEN_IS_ME_KEY)).toBe(false)
  })

  it('reads junk, rows of another shape or missing storage as nothing kept, and survives full storage', () => {
    const storage = memoryStorage()
    storage.data.set(FORGOTTEN_IS_ME_KEY, '{not json')
    expect(readForgottenIsMe(storage).size).toBe(0)
    storage.data.set(FORGOTTEN_IS_ME_KEY, JSON.stringify([['a', 'yes'], [1, true], 'b', ['c', true]]))
    expect([...readForgottenIsMe(storage)]).toEqual([['c', true]])
    expect(readForgottenIsMe(undefined).size).toBe(0)
    const full: BootStorage = { getItem: () => null, setItem: () => { throw new Error('quota') }, removeItem: () => undefined }
    expect(() => keepForgottenIsMe('a', true, full)).not.toThrow()
  })
})
