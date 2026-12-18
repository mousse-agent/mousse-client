// The names in the hello between this phone and a computer: the phone says its own device's name, and an account
// computer's answer names it from then on (createEngineConnection.ts).
import { describe, expect, it, vi } from 'vitest'
import type { EngineComputerStatus, HelloProofPort, MousseNetPluginInterface } from '../../src/net/engine'
import { createNativeEngineConnection } from '../../src/connection/createEngineConnection'

const mocks = vi.hoisted(() => ({ hello: vi.fn() }))

vi.mock('../../src/ui/share/shareShortcuts', async (original) => ({
  ...(await original<typeof import('../../src/ui/share/shareShortcuts')>()),
  forgetShareComputer: async () => undefined,
}))

// The pipe, the engine client and the routed link stand in, so a session opens with no engine: what the hello says
// and answers is the test's.
vi.mock('../../src/net/engine', async (original) => {
  const actual = await original<typeof import('../../src/net/engine')>()
  class Pipe {
    async connect() {}
    isOpen() { return true }
    onClose() { return () => undefined }
    connection() { return { isOpen: () => true } }
    connState() { return undefined }
    onConnState() { return () => undefined }
  }
  class Client {
    hello(...args: unknown[]) { return mocks.hello(...args) }
  }
  class Routed {
    constructor() {
      return {
        path: 'direct',
        state: 'open',
        closeReason: undefined,
        onStateChange: () => () => undefined,
        onClose: () => () => undefined,
        close: () => undefined,
        rpc: async () => ({}),
        snapshot: async () => ({ records: [] }),
        subscribe: () => () => undefined,
      }
    }
  }
  return { ...actual, LoopbackPipeClient: Pipe, EngineClient: Client, RoutedSessionLink: Routed }
})

const PAIRED = '04aa'
const DESK = '04dd'

function plugin(options: { deviceName?: string; computers: EngineComputerStatus[] }) {
  const bytePath = { url: 'ws://127.0.0.1:1/bytes', token: 't', port: 1 }
  const p = {
    start: vi.fn(async () => ({ protocol: '1.4', minor: 4, bytePath, ...(options.deviceName !== undefined ? { deviceName: options.deviceName } : {}) })),
    stop: vi.fn(async () => undefined),
    bytePathEndpoint: vi.fn(async () => bytePath),
    listComputers: vi.fn(async () => ({ revision: 1, computers: options.computers })),
    addListener: vi.fn(async () => ({ remove: async () => undefined })),
    startPairing: vi.fn(async (_options: object) => ({ attemptId: 'a' })),
    pairWithIp: vi.fn(async (_options: object) => ({ attemptId: 'b' })),
    plusStatus: vi.fn(async () => ({ url: 'https://api.mousse.work', linked: true })),
    accountConnect: vi.fn(async () => undefined),
    accountDevices: vi.fn(async () => ({ devices: [] })),
  }
  return p as unknown as MousseNetPluginInterface & typeof p
}

async function connect(p: MousseNetPluginInterface, deviceName?: string) {
  return createNativeEngineConnection({
    plugin: p,
    ...(deviceName ? { deviceName } : {}),
    about: { version: '0.0.0-test', platform: 'android' },
    proof: {} as HelloProofPort,
  })
}

describe('the name this phone says in its hello', () => {
  it('is the device’s own name from the engine', async () => {
    mocks.hello.mockReset().mockResolvedValue({ name: 'Desk', features: [] })
    const p = plugin({ deviceName: 'Pixel 8', computers: [{ identity: PAIRED, name: 'Desk', kind: 'connected' }] })
    const conn = await connect(p)
    await conn.openComputer(PAIRED)
    expect(mocks.hello).toHaveBeenCalledWith('Pixel 8', undefined, expect.anything(), expect.anything())
  })

  it('is Phone when the engine says no name, and the one given when the app gives one', async () => {
    mocks.hello.mockReset().mockResolvedValue({ name: 'Desk', features: [] })
    const computers: EngineComputerStatus[] = [{ identity: PAIRED, name: 'Desk', kind: 'connected' }]
    await (await connect(plugin({ computers }))).openComputer(PAIRED)
    await (await connect(plugin({ deviceName: ' ', computers }))).openComputer(PAIRED)
    await (await connect(plugin({ deviceName: 'Pixel 8', computers }), 'Tablet')).openComputer(PAIRED)
    expect(mocks.hello.mock.calls.map((call) => call[0])).toEqual(['Phone', 'Phone', 'Tablet'])
  })

  it('is the one pairing gives too: the engine’s own, unless the app gives one', async () => {
    const p = plugin({ deviceName: 'Pixel 8', computers: [] })
    const conn = await connect(p)
    await conn.startPairing('mousse://pair#x')
    await conn.pairWithIp('192.168.1.5', 'ABCDEF123456')
    // No name sent: the engine pairs under its own name for this device, the one start() said.
    expect(p.startPairing.mock.calls[0]?.[0]).not.toHaveProperty('deviceName')
    expect(p.pairWithIp.mock.calls[0]?.[0]).not.toHaveProperty('deviceName')
    const given = plugin({ deviceName: 'Pixel 8', computers: [] })
    await (await connect(given, 'Tablet')).startPairing('mousse://pair#x')
    expect(given.startPairing).toHaveBeenCalledWith(expect.objectContaining({ deviceName: 'Tablet' }))
  })
})

describe('the name a computer says in its hello answer', () => {
  it('names an account computer from then on, in place of the one from its platform', async () => {
    mocks.hello.mockReset().mockResolvedValue({ name: 'Studio', features: [] })
    const p = plugin({ computers: [{ identity: DESK, name: 'Linux computer', kind: 'connected' }] })
    const conn = await connect(p)
    await conn.accounts.connect(DESK, 'Linux computer')
    expect((await conn.listComputers()).map((c) => c.name)).toEqual(['Linux computer'])
    await conn.openComputer(DESK)
    expect((await conn.listComputers()).map((c) => c.name)).toEqual(['Studio'])
    expect(conn.accounts.name(DESK)).toBe('Studio')
  })

  it('leaves a paired computer under the name its pairing gave it', async () => {
    mocks.hello.mockReset().mockResolvedValue({ name: 'Something else', features: [] })
    const p = plugin({ computers: [{ identity: PAIRED, name: 'Desk', kind: 'connected' }] })
    const conn = await connect(p)
    await conn.openComputer(PAIRED)
    expect((await conn.listComputers()).map((c) => c.name)).toEqual(['Desk'])
  })
})
