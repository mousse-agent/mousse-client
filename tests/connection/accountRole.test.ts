// The role an account computer's hello answer says this phone has there goes to the engine, which offers this phone's
// addresses for direct QUIC only where it is `owner` (createEngineConnection.ts).
import { describe, expect, it, vi } from 'vitest'
import type { EngineComputerStatus, HelloProofPort, MousseNetPluginInterface } from '../../src/net/engine'
import { createNativeEngineConnection } from '../../src/connection/createEngineConnection'

const mocks = vi.hoisted(() => ({ hello: vi.fn() }))

vi.mock('../../src/ui/share/shareShortcuts', async (original) => ({
  ...(await original<typeof import('../../src/ui/share/shareShortcuts')>()),
  forgetShareComputer: async () => undefined,
}))

// The pipe, the engine client and the routed link stand in, so a session opens with no engine: what the hello answers
// is the test's.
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

const DESK = '04dd'
const PAIRED = '04aa'

function plugin(computers: EngineComputerStatus[]) {
  const bytePath = { url: 'ws://127.0.0.1:1/bytes', token: 't', port: 1 }
  const p = {
    start: vi.fn(async () => ({ protocol: '1.4', minor: 4, bytePath })),
    stop: vi.fn(async () => undefined),
    bytePathEndpoint: vi.fn(async () => bytePath),
    listComputers: vi.fn(async () => ({ revision: 1, computers })),
    addListener: vi.fn(async () => ({ remove: async () => undefined })),
    plusStatus: vi.fn(async () => ({ url: 'https://api.mousse.work', linked: true })),
    accountConnect: vi.fn(async () => undefined),
    accountDevices: vi.fn(async () => ({ devices: [] })),
    accountRole: vi.fn(async (_options: { identity: string; role: string }) => undefined),
  }
  return p as unknown as MousseNetPluginInterface & typeof p
}

async function connect(p: MousseNetPluginInterface) {
  return createNativeEngineConnection({
    plugin: p,
    about: { version: '0.0.0-test', platform: 'android' },
    proof: {} as HelloProofPort,
  })
}

describe('the role an account computer gives this phone', () => {
  it('goes to the engine from its hello answer', async () => {
    mocks.hello.mockReset().mockResolvedValue({ name: 'Studio', features: [], role: 'owner' })
    const p = plugin([{ identity: DESK, name: 'Linux computer', kind: 'connected' }])
    const conn = await connect(p)
    await conn.accounts.connect(DESK, 'Linux computer')
    await conn.openComputer(DESK)
    expect(p.accountRole).toHaveBeenCalledWith({ identity: DESK, role: 'owner' })
  })

  it('is not told when the answer names none, nor for a paired computer', async () => {
    mocks.hello.mockReset().mockResolvedValue({ name: 'Studio', features: [] })
    const account = plugin([{ identity: DESK, name: 'Linux computer', kind: 'connected' }])
    const conn = await connect(account)
    await conn.accounts.connect(DESK, 'Linux computer')
    await conn.openComputer(DESK)
    expect(account.accountRole).not.toHaveBeenCalled()

    mocks.hello.mockReset().mockResolvedValue({ name: 'Desk', features: [], role: 'owner' })
    const paired = plugin([{ identity: PAIRED, name: 'Desk', kind: 'connected' }])
    await (await connect(paired)).openComputer(PAIRED)
    expect(paired.accountRole).not.toHaveBeenCalled()
  })
})
