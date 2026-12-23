import { afterEach, describe, expect, it, vi } from 'vitest'
import { accountComputerName, accountConnectState, computerProblem, groupedShortId } from '../../src/connection/accountComputers'
import { EngineMousseConnection } from '../../src/connection/engineConnection'
import * as ports from '../../src/connection/computerProofPort'
import { ComputerPins } from '../../src/connection/computerPins'
import { PhoneComputerIdentity } from '../../src/connection/computerIdentity'
import { EngineClient } from '../../src/net/engine/client'
import { FakeConnection } from '../net/engine/harness'
import type { EngineComputerStatus, MousseNetPluginInterface } from '../../src/net/engine/contract'
import type { SessionLink } from '../../src/net/session'
import { fakeEngine, peer } from './fakeEngine'

vi.mock('../../src/ui/share/shareShortcuts', async (original) => ({
  ...(await original<typeof import('../../src/ui/share/shareShortcuts')>()),
  forgetShareComputer: async () => undefined,
}))

function memoryStorage() {
  const data = new Map<string, string>()
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) }
}

const DESK = '04aabbcc'
/** A computer of the Mousse ID whose owner has not chosen Allow yet. */
const account = peer(DESK, { name: 'Mac', paired: false, account: true, state: 'offline', reason: 'awaiting_approval', generation: null, path: null })

describe('account computers', () => {
  it('reads each engine status as a step of connecting', () => {
    expect(accountConnectState(undefined)).toBe('connecting')
    expect(accountConnectState({ kind: 'connecting' })).toBe('connecting')
    expect(accountConnectState({ kind: 'connected' })).toBe('connected')
    expect(accountConnectState({ kind: 'offline', reason: 'awaiting_approval' })).toBe('waiting')
    expect(accountConnectState({ kind: 'offline', reason: 'access_denied' })).toBe('declined')
    expect(accountConnectState({ kind: 'offline', reason: 'update_needed' })).toBe('update')
    expect(accountConnectState({ kind: 'offline' })).toBe('offline')
    expect(accountConnectState({ kind: 'removed' })).toBe('declined')
  })

  it('names a computer from its platform and groups the short ID for reading', () => {
    expect(accountComputerName({ platform: 'macOS arm64' })).toBe('Mac')
    expect(accountComputerName({ platform: 'Windows x86_64' })).toBe('Windows PC')
    expect(accountComputerName({ platform: 'Linux x86_64' })).toBe('Linux computer')
    expect(accountComputerName({ platform: '' })).toBe('Computer')
    expect(groupedShortId('3f9a0c7e12b45d68')).toBe('3f9a 0c7e 12b4 5d68')
  })

  it('has a sentence for each reason, and never shows a code', () => {
    for (const reason of ['access_denied', 'awaiting_approval', 'update_needed', 'route_not_allowed', 'pin_mismatch', 'no_routes', 'ways_off'])
      expect(computerProblem(reason)).toMatch(/^[A-Z][^_]+\.$/)
    expect(computerProblem('something_new')).toBeUndefined()
    expect(computerProblem(null)).toBeUndefined()
  })
})

function plugin(computers: EngineComputerStatus[]) {
  const p = {
    start: vi.fn(async () => ({ protocol: '1.4', minor: 4, bytePath: { url: 'ws://127.0.0.1:1/bytes', token: 't', port: 1 } })),
    stop: vi.fn(async () => undefined),
    listComputers: vi.fn(async () => ({ revision: 1, computers })),
    forgetComputer: vi.fn(async () => undefined),
    plusStatus: vi.fn(async () => ({ url: 'https://api.mousse.work', state: 'connected' })),
    accountShortId: vi.fn(async () => ({ shortId: '3f9a0c7e12b45d68' })),
    accountDevices: vi.fn(async () => ({ devices: [] })),
    accountRefresh: vi.fn(async () => undefined),
    addListener: vi.fn(async () => ({ remove: async () => undefined })),
  }
  return p as unknown as MousseNetPluginInterface & typeof p
}

const listed: EngineComputerStatus[] = [{ identity: DESK, name: 'Mac', kind: 'offline', reason: 'awaiting_approval' }]

function connection(p: MousseNetPluginInterface, oldStorage = memoryStorage()) {
  return new EngineMousseConnection({ plugin: p, openSessionLink: async () => ({}) as SessionLink, bootStorage: memoryStorage(), threadCache: null, oldStorage })
}

afterEach(() => void vi.unstubAllGlobals())

describe('EngineMousseConnection account computers', () => {
  it('shows what the engine lists, keeps no copy, and removes the copies an earlier version left', async () => {
    fakeEngine([account])
    const storage = memoryStorage()
    for (const key of ['mousse.accountComputers', 'mousse.accountComputers.stopped', 'mousse.accountComputers.url']) storage.setItem(key, `["${DESK}"]`)
    storage.setItem('mousse.other', 'stays')
    const conn = connection(plugin(listed), storage)
    await conn.start()
    await vi.waitFor(() => expect(conn.accounts.has(DESK)).toBe(true))
    expect(conn.accounts.status(DESK)).toEqual({ identity: DESK, name: 'Mac', kind: 'offline', reason: 'awaiting_approval' })
    expect(await conn.accounts.shortId()).toBe('3f9a0c7e12b45d68')
    expect([...storage.data.keys()]).toEqual(['mousse.other'])
  })

  it('counts a computer that is paired too as paired, and says when that changes', async () => {
    const engine = fakeEngine([account])
    const conn = connection(plugin(listed))
    await conn.start()
    await vi.waitFor(() => expect(conn.accounts.has(DESK)).toBe(true))
    const changed = vi.fn()
    conn.accounts.onChange(changed)
    engine.list([{ ...account, paired: true }])
    expect(conn.accounts.has(DESK)).toBe(false)
    expect(changed).toHaveBeenCalledTimes(1)
    engine.list([{ ...account, account: false, paired: true }])
    expect(changed).toHaveBeenCalledTimes(2)
  })

  it('asks the engine to try again at once', async () => {
    const engine = fakeEngine([account])
    const conn = connection(plugin(listed))
    await conn.start()
    await vi.waitFor(() => expect(conn.accounts.has(DESK)).toBe(true))
    conn.accounts.retry(DESK)
    expect(engine.commands).toContainEqual({ op: 'retry', identity: DESK })
  })

  it('leaves no computer to go to once the engine lists none, as after a sign-out', async () => {
    fakeEngine([account])
    const p = plugin(listed)
    const conn = connection(p)
    await conn.start()
    expect(conn.hasPairedComputers()).toBe(true)
    const tell = p.addListener.mock.calls.find(([name]: unknown[]) => name === 'computersChanged') as unknown as [string, (event: unknown) => void]
    tell[1]({ revision: 2, computers: [] })
    expect(conn.hasPairedComputers()).toBe(false)
  })
})

describe('the hello to an account computer', () => {
  it('sends nothing while paired key storage is locked and prepares proof on retry', async () => {
    const p = plugin(listed)
    p.proofContext = async () => ({ endpoint: 'phone', enrollment: 'paired' })
    let key: string | null = null
    let locked = true
    const identity = new PhoneComputerIdentity({
      readKey: async () => {
        if (locked) throw new Error('locked')
        return key
      },
      writeKey: async (value) => { key = value },
      readRecord: async () => null,
      writeRecord: async () => undefined,
    }, { hasPairings: async () => true })
    const pins = new ComputerPins({ read: async () => null, write: async () => undefined })
    const spy = vi.spyOn(ports, 'appComputerIdentity').mockReturnValue({ identity, pins })
    try {
      fakeEngine([account])
      const conn = connection(p)
      await conn.start()
      await conn.openComputer(DESK).catch(() => undefined)
      expect(conn.isAccountComputer(DESK)).toBe(true)
      const proof = conn['proofFor'](DESK)
      const link = Object.assign(new FakeConnection((stream) => stream.send({ t: 'hello', name: 'Mac' })), { peer: DESK, markAppReady: vi.fn() })
      await expect(new EngineClient(link).hello('Phone', undefined, undefined, proof)).rejects.toMatchObject({ code: 'route_unreachable' })
      expect(link.opened).toHaveLength(0)
      expect(link.markAppReady).not.toHaveBeenCalled()
      locked = false
      await expect(proof.prepare(DESK)).resolves.toMatchObject({ enrollment: 'paired' })
      p.proofContext = async () => { throw new Error('not found') }
      await expect(proof.prepare(DESK)).rejects.toThrow('not found')
      for (const code of ['NotFound', 'not_found']) {
        p.proofContext = async () => { throw Object.assign(new Error(), { code }) }
        const account = Object.assign(new FakeConnection((stream) => stream.send({ t: 'hello', name: 'Mac' })), { peer: DESK })
        await expect(new EngineClient(account).hello('Phone', undefined, undefined, proof)).resolves.toMatchObject({ name: 'Mac' })
        expect(account.opened[0]!.server.received[0]!.header.computer).toBeUndefined()
      }
    } finally {
      spy.mockRestore()
    }
  })
})
