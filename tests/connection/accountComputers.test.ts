import { FULL } from '../access'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ACCOUNT_COMPUTERS_KEY,
  accountComputerName,
  accountConnectState,
  groupedShortId,
  loadAccountComputers,
  loadAccountUrl,
  saveAccountComputers,
  saveAccountUrl,
} from '../../src/connection/accountComputers'
import { saveDraft } from '../../src/ui/lib/composerPrefs'
import { accountComputerLabel, EngineMousseConnection, RELIST_AFTER_FORGET_MS } from '../../src/connection/engineConnection'
import * as ports from '../../src/connection/computerProofPort'
import { ComputerPins } from '../../src/connection/computerPins'
import { PhoneComputerIdentity } from '../../src/connection/computerIdentity'
import { EngineClient } from '../../src/net/engine/client'
import { FakeConnection } from '../net/engine/harness'
import type { AccountDevice, EngineComputerStatus, MousseNetPluginInterface, PlusChangedEvent } from '../../src/net/engine/contract'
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

  it('calls a computer by its own name, and by what it is while the account has none', () => {
    const device = { identity: DESK, endpoint: 'aa', kind: 'computer' as const, platform: 'Windows x64' }
    expect(accountComputerLabel({ ...device, nameSource: 'label', declaredName: 'Studio' })).toBe('Studio')
    expect(accountComputerLabel({ ...device, nameSource: 'platform', declaredName: null })).toBe('Windows PC')
    expect(accountComputerLabel(device)).toBe('Windows PC')
  })

  it('keeps the connected computers, and reads anything broken as none', () => {
    const storage = memoryStorage()
    saveAccountComputers([{ identity: DESK, name: 'Mac' }], storage)
    expect(loadAccountComputers(storage)).toEqual([{ identity: DESK, name: 'Mac' }])
    storage.setItem(ACCOUNT_COMPUTERS_KEY, '{nope')
    expect(loadAccountComputers(storage)).toEqual([])
    storage.setItem(ACCOUNT_COMPUTERS_KEY, JSON.stringify([{ identity: 'not hex', name: 'x' }, { identity: DESK }]))
    expect(loadAccountComputers(storage)).toEqual([])
    saveAccountComputers([], storage)
    expect(storage.data.has(ACCOUNT_COMPUTERS_KEY)).toBe(false)
  })
})

function plugin(options: { connectFails?: string; paired?: boolean; slowConnect?: Promise<void>; devices?: AccountDevice[] } = {}) {
  const order: string[] = []
  const plusState = { url: 'https://api.mousse.work' }
  let computers: EngineComputerStatus[] = []
  const plus = new Set<(e: PlusChangedEvent) => void>()
  const account = new Set<() => void>()
  let devices: AccountDevice[] = options.devices ?? [
    { identity: DESK, endpoint: 'e', kind: 'computer', platform: 'macOS arm64' },
    { identity: '04ff', endpoint: 'f', kind: 'client', platform: 'Android arm64' },
  ]
  const p = {
    start: vi.fn(async () => ({ protocol: '1.4', minor: 4, bytePath: { url: 'ws://127.0.0.1:1/bytes', token: 't', port: 1 } })),
    stop: vi.fn(async () => undefined),
    listComputers: vi.fn(async () => { order.push('list'); return { revision: 1, computers } }),
    forgetComputer: vi.fn(async () => {
      order.push('forget')
      if (!options.paired) throw Object.assign(new Error('not found'), { code: 'NotFound' })
    }),
    plusStatus: vi.fn(async () => ({ url: plusState.url, state: 'connected' })),
    accountConnect: vi.fn(async ({ identity, name }: { identity: string; name: string }) => {
      order.push(`connect ${identity}`)
      await options.slowConnect
      if (options.connectFails) throw Object.assign(new Error('signed out'), { code: options.connectFails })
      computers = [...computers.filter((c) => c.identity !== identity), { identity, name, kind: 'offline', reason: 'awaiting_approval' }]
    }),
    accountDisconnect: vi.fn(async ({ identity }: { identity: string }) => {
      order.push(`disconnect ${identity}`)
      computers = computers.filter((c) => c.identity !== identity)
    }),
    accountShortId: vi.fn(async () => ({ shortId: '3f9a0c7e12b45d68' })),
    accountDevices: vi.fn(async () => ({ devices })),
    accountRefresh: vi.fn(async () => undefined),
    addListener: vi.fn(async (name: string, listener: (e: never) => void) => {
      if (name === 'plusChanged') plus.add(listener as (e: PlusChangedEvent) => void)
      if (name === 'accountChanged') account.add(listener as () => void)
      return { remove: async () => undefined }
    }),
  }
  return {
    plugin: p as unknown as MousseNetPluginInterface & typeof p,
    order,
    plusState,
    unlinked: () => { for (const l of plus) l({ kind: 'link', state: 'unlinked' }) },
    status: () => { for (const l of plus) l({ kind: 'status' }) },
    /** The account's device list changed to `next`, as the engine tells it. */
    accountChanged: (next: AccountDevice[]) => { devices = next; for (const l of account) l() },
    paired: (identity: string, name: string) => { computers = [...computers, { identity, name, kind: 'offline' }] },
  }
}

function connection(p: MousseNetPluginInterface, storage = memoryStorage(), openSessionLink = async () => ({}) as SessionLink) {
  return new EngineMousseConnection({ plugin: p, openSessionLink, bootStorage: memoryStorage(), threadCache: null, accountStorage: storage })
}

afterEach(() => void vi.unstubAllGlobals())

describe('EngineMousseConnection account computers', () => {
  it('lists what each computer runs from the account, also for a paired one, and keeps it for the next start', async () => {
    const boot = memoryStorage()
    const make = (p: MousseNetPluginInterface) => new EngineMousseConnection({ plugin: p, openSessionLink: async () => ({}) as SessionLink, bootStorage: boot, threadCache: null, accountStorage: memoryStorage() })
    const first = plugin()
    first.paired(DESK, 'Studio')
    first.paired('04cc', 'Attic')
    const conn = make(first.plugin)
    const changed = vi.fn()
    conn.onComputersChange(changed)
    await conn.start()
    const platforms = async (of: EngineMousseConnection) => (await of.listComputers()).map((c) => [c.name, c.platform])
    await vi.waitFor(async () => expect(await platforms(conn)).toEqual([['Studio', 'macOS arm64'], ['Attic', undefined]]))

    // The account learns of the other one later: the lists are told. The same answer again tells nobody.
    changed.mockClear()
    const both: AccountDevice[] = [{ identity: DESK, endpoint: 'e', kind: 'computer', platform: 'macOS arm64' }, { identity: '04cc', endpoint: 'g', kind: 'computer', platform: 'Linux x86_64' }]
    first.accountChanged(both)
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1))
    expect(await platforms(conn)).toEqual([['Studio', 'macOS arm64'], ['Attic', 'Linux x86_64']])
    first.accountChanged(both)
    await Promise.resolve()
    expect(changed).toHaveBeenCalledTimes(1)

    // The next start knows before the engine answers, and signed out (an empty list) it still does.
    const second = plugin({ devices: [] })
    second.paired(DESK, 'Studio')
    const again = make(second.plugin)
    expect(await platforms(again)).toEqual([['Studio', 'macOS arm64'], ['Attic', 'Linux x86_64']])
    await again.start()
    expect(await platforms(again)).toEqual([['Studio', 'macOS arm64']])
  })

  it('connects with no pairing, keeps the computer, and adds it again before the next start lists computers', async () => {
    const storage = memoryStorage()
    const first = plugin()
    const conn = connection(first.plugin, storage)
    await conn.start()
    expect(await conn.accounts.devices()).toEqual([expect.objectContaining({ identity: DESK, kind: 'computer' })])
    expect(await conn.accounts.shortId()).toBe('3f9a0c7e12b45d68')
    const changed = vi.fn()
    conn.accounts.onChange(changed)
    await conn.accounts.connect(DESK, 'Mac')
    expect(conn.accounts.has(DESK)).toBe(true)
    expect(conn.isAccountComputer(DESK)).toBe(true)
    expect(changed).toHaveBeenCalled()

    const second = plugin()
    const again = connection(second.plugin, storage)
    await again.start()
    expect(second.order).toEqual([`connect ${DESK}`, 'list'])
    expect(again.accounts.status(DESK)).toEqual({ identity: DESK, name: 'Mac', kind: 'offline', reason: 'awaiting_approval' })
  })

  it('takes only the newest answer about what computers run, none after a stop, and drops a system the account took back', async () => {
    const { plugin: p, accountChanged, paired } = plugin()
    paired(DESK, 'Studio')
    const conn = connection(p)
    await conn.start()
    const platform = async () => (await conn.listComputers())[0]!.platform
    await vi.waitFor(async () => expect(await platform()).toBe('macOS arm64'))
    const says = (text: string) => ({ devices: [{ identity: DESK, endpoint: 'e', kind: 'computer' as const, platform: text }] })
    const answers: ((text: string) => void)[] = []
    p.accountDevices.mockImplementation(() => new Promise((resolve) => { answers.push((text) => resolve(says(text))) }))
    const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

    accountChanged([])
    accountChanged([])
    answers[1]!('Linux x86_64')
    await settled()
    answers[0]!('Windows x86_64')
    await settled()
    expect(await platform()).toBe('Linux x86_64')

    accountChanged([])
    answers[2]!('')
    await settled()
    expect(await platform()).toBeUndefined()

    accountChanged([])
    await conn.stop()
    answers[3]!('macOS arm64')
    await settled()
    expect(await platform()).toBeUndefined()
  })

  it('keeps the session that opened while Connect was still finishing', async () => {
    const { plugin: p } = plugin()
    const engine = fakeEngine([])
    const close = vi.fn()
    const conn = connection(p, memoryStorage(), async () => ({
      state: 'open', onStateChange: () => () => undefined, onClose: () => () => undefined, close,
    }) as unknown as SessionLink)
    await conn.start()
    let answer!: () => void
    const asked = new Promise<void>((resolve) => { answer = resolve })
    p.accountConnect.mockImplementationOnce(async () => {
      // The Plus URL is read once more after the engine took the computer.
      p.plusStatus.mockImplementationOnce(async () => { await asked; return { url: 'https://api.mousse.work', state: 'connected' } })
    })
    const connected = conn.accounts.connect(DESK, 'Mac')
    await vi.waitFor(() => expect(p.accountConnect).toHaveBeenCalled())
    engine.list([peer(DESK)])
    const session = await conn.openComputer(DESK)
    answer()
    await connected
    expect(await conn.openComputer(DESK)).toBe(session)
    expect(close).not.toHaveBeenCalled()
  })

  it('forgets an account computer by disconnecting it (a pairing forget is only tried)', async () => {
    const { plugin: p, order } = plugin()
    const conn = connection(p)
    await conn.start()
    await conn.accounts.connect(DESK, 'Mac')
    await conn.forgetComputer(DESK)
    expect(order).toContain(`disconnect ${DESK}`)
    expect(conn.accounts.has(DESK)).toBe(false)
  })

  it('drops a kept computer the engine refuses at start because the phone is signed out', async () => {
    const storage = memoryStorage()
    saveAccountComputers([{ identity: DESK, name: 'Mac' }], storage)
    const conn = connection(plugin({ connectFails: 'not_linked' }).plugin, storage)
    await conn.start()
    expect(conn.accounts.has(DESK)).toBe(false)
    expect(loadAccountComputers(storage)).toEqual([])
  })

  it('keeps a computer the engine could not take for another reason', async () => {
    const storage = memoryStorage()
    saveAccountComputers([{ identity: DESK, name: 'Mac' }], storage)
    const conn = connection(plugin({ connectFails: 'unreachable' }).plugin, storage)
    await conn.start()
    expect(conn.accounts.has(DESK)).toBe(true)
  })

  it('forgets the account computers when the phone signs out', async () => {
    const storage = memoryStorage()
    const { plugin: p, unlinked } = plugin()
    const conn = connection(p, storage)
    await conn.start()
    await conn.accounts.connect(DESK, 'Mac')
    unlinked()
    expect(conn.accounts.has(DESK)).toBe(false)
    expect(loadAccountComputers(storage)).toEqual([])
  })

  it('forgets the pairing too when the account computer is also paired', async () => {
    const { plugin: p, order } = plugin({ paired: true })
    const conn = connection(p)
    await conn.start()
    await conn.accounts.connect(DESK, 'Mac')
    await conn.forgetComputer(DESK)
    expect(order).toEqual(expect.arrayContaining([`disconnect ${DESK}`, 'forget']))
    expect(conn.accounts.has(DESK)).toBe(false)
  })

  it('tells an account computer that is also paired that it was forgotten, before the pairing goes', async () => {
    const { plugin: p, order } = plugin({ paired: true })
    p.proofContext = async () => ({ endpoint: 'aa', enrollment: 'e' })
    const engine = fakeEngine([peer(DESK, { state: 'offline', generation: null })])
    const conn = new EngineMousseConnection({
      plugin: p, bootStorage: memoryStorage(), accountStorage: memoryStorage(),
      untoldStorage: { read: async () => null, write: async () => undefined },
      openSessionLink: async () => ({ close: () => undefined, sayForgotten: async () => { order.push('told'); return true } }) as unknown as SessionLink,
    })
    await conn.start()
    await conn.accounts.connect(DESK, 'Mac')
    await conn.forgetComputer(DESK)
    expect(order).not.toContain('forget')
    engine.list([peer(DESK)])
    await vi.waitFor(() => expect(order.slice(-2)).toEqual(['told', 'forget']))
  })

  it('runs a Cancel made during a Connect after it, so the computer stays forgotten', async () => {
    let finish!: () => void
    const slowConnect = new Promise<void>((resolve) => { finish = resolve })
    const storage = memoryStorage()
    const { plugin: p, order } = plugin({ slowConnect, devices: [] })
    const conn = connection(p, storage)
    await conn.start()
    const connecting = conn.accounts.connect(DESK, 'Mac')
    const cancelling = conn.accounts.disconnect(DESK)
    finish()
    await Promise.all([connecting, cancelling])
    expect(order.filter((o) => o !== 'list')).toEqual([`connect ${DESK}`, `disconnect ${DESK}`])
    expect(conn.accounts.has(DESK)).toBe(false)
    expect(loadAccountComputers(storage)).toEqual([])
  })

  it('forgets the account computers when another Plus URL opens, here or before a start', async () => {
    const storage = memoryStorage()
    const first = plugin()
    const conn = connection(first.plugin, storage)
    await conn.start()
    await conn.accounts.connect(DESK, 'Mac')
    first.plusState.url = 'https://plus.example.com'
    first.status()
    await vi.waitFor(() => expect(conn.accounts.has(DESK)).toBe(false))

    await conn.accounts.connect(DESK, 'Mac')
    const second = plugin()
    second.plusState.url = 'https://api.mousse.work'
    const again = connection(second.plugin, storage)
    await again.start()
    expect(second.order).toEqual(['list'])
    expect(again.accounts.has(DESK)).toBe(false)
  })
})

describe('the hello to an account computer', () => {
  it('sends nothing while paired key storage is locked and prepares proof on retry', async () => {
    const { plugin: p } = plugin({ paired: true })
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
      const conn = connection(p)
      await conn.start()
      await conn.accounts.connect(DESK, 'Mac')
      expect(conn.isAccountComputer(DESK)).toBe(true)
      const proof = conn['proofFor'](DESK)
      const link = Object.assign(new FakeConnection((stream) => stream.send({ t: 'hello', name: 'Mac', ...FULL })), { peer: DESK, markAppReady: vi.fn() })
      await expect(new EngineClient(link).hello('Phone', undefined, undefined, proof)).rejects.toMatchObject({ code: 'route_unreachable' })
      expect(link.opened).toHaveLength(0)
      expect(link.markAppReady).not.toHaveBeenCalled()
      locked = false
      await expect(proof.prepare(DESK)).resolves.toMatchObject({ enrollment: 'paired' })
      p.proofContext = async () => { throw new Error('not found') }
      await expect(proof.prepare(DESK)).rejects.toThrow('not found')
      for (const code of ['NotFound', 'not_found']) {
        p.proofContext = async () => { throw Object.assign(new Error(), { code }) }
        const account = Object.assign(new FakeConnection((stream) => stream.send({ t: 'hello', name: 'Mac', ...FULL })), { peer: DESK })
        await expect(new EngineClient(account).hello('Phone', undefined, undefined, proof)).resolves.toMatchObject({ name: 'Mac' })
        expect(account.opened[0]!.server.received[0]!.header.computer).toBeUndefined()
      }
    } finally {
      spy.mockRestore()
    }
  })
})

describe('signing out with only account computers', () => {
  it('leaves no computer to go to at once, before the engine lists again', async () => {
    const storage = memoryStorage()
    const first = connection(plugin().plugin, storage)
    await first.start()
    await first.accounts.connect(DESK, 'Mac')
    const second = plugin()
    const conn = connection(second.plugin, storage)
    await conn.start()
    expect(conn.hasPairedComputers()).toBe(true)
    const changed = vi.fn()
    conn.onComputersChange(changed)
    second.unlinked()
    expect(conn.hasPairedComputers()).toBe(false)
    expect(changed).toHaveBeenCalled()
  })
})

describe('signing out with a computer that is also paired', () => {
  it('lists it again once the engine has dropped the account computers', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const storage = memoryStorage()
      const first = connection(plugin().plugin, storage)
      await first.start()
      await first.accounts.connect(DESK, 'Mac')
      const second = plugin()
      const conn = connection(second.plugin, storage)
      await conn.start()
      second.unlinked()
      expect(conn.hasPairedComputers()).toBe(false)
      // The engine still lists it: it is paired.
      await vi.advanceTimersByTimeAsync(RELIST_AFTER_FORGET_MS)
      expect(conn.hasPairedComputers()).toBe(true)
      expect((await conn.listComputers()).map((c) => c.nodeId)).toEqual([DESK])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('EngineMousseConnection explicitly connecting account computers', () => {
  const WIN = '04ab'

  it('lists the account’s computers without dialing them on startup', async () => {
    const storage = memoryStorage()
    const { plugin: p, order } = plugin()
    const conn = connection(p, storage)
    await conn.start()
    expect((await conn.accounts.devices()).map(({ identity }) => identity)).toEqual([DESK])
    expect(order).toEqual(['list'])
    expect(loadAccountComputers(storage)).toEqual([])
  })

  it('shows a newly discovered computer and waits for Connect', async () => {
    const { plugin: p, order, accountChanged } = plugin({ devices: [] })
    const conn = connection(p)
    await conn.start()
    const changed = vi.fn()
    const off = conn.accounts.onChange(changed)
    accountChanged([{ identity: WIN, endpoint: 'w', kind: 'computer', platform: 'Windows x86_64' }])
    expect(changed).toHaveBeenCalled()
    expect((await conn.accounts.devices()).map(({ identity }) => identity)).toEqual([WIN])
    expect(order).not.toContain(`connect ${WIN}`)
    await conn.accounts.connect(WIN, 'Windows PC')
    expect(order).toContain(`connect ${WIN}`)
    off()
  })

  it('does not reach again on its own a computer stopped by hand, also after a restart, until Connect', async () => {
    const storage = memoryStorage()
    const first = plugin()
    const conn = connection(first.plugin, storage)
    await conn.start()
    await conn.accounts.connect(DESK, 'Mac')
    await conn.accounts.disconnect(DESK)
    first.accountChanged([{ identity: DESK, endpoint: 'e', kind: 'computer', platform: 'macOS arm64' }])
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(conn.accounts.has(DESK)).toBe(false)

    const second = plugin()
    const again = connection(second.plugin, storage)
    await again.start()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(second.order).not.toContain(`connect ${DESK}`)
    await again.accounts.connect(DESK, 'Mac')
    await again.accounts.disconnect(DESK)
    await again.accounts.connect(DESK, 'Mac')
    expect(again.accounts.has(DESK)).toBe(true)
  })

  it('never undoes a Cancel made while a Connect waits, when the account changes meanwhile', async () => {
    let finish!: () => void
    const slowConnect = new Promise<void>((resolve) => { finish = resolve })
    const storage = memoryStorage()
    const { plugin: p, order, accountChanged } = plugin({ slowConnect, devices: [] })
    const conn = connection(p, storage)
    await conn.start()
    const connecting = conn.accounts.connect(DESK, 'Mac')
    const cancelling = conn.accounts.disconnect(DESK)
    accountChanged([{ identity: DESK, endpoint: 'e', kind: 'computer', platform: 'macOS arm64' }])
    await new Promise((resolve) => setTimeout(resolve, 10))
    finish()
    await Promise.all([connecting, cancelling])
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(order.filter((o) => o !== 'list')).toEqual([`connect ${DESK}`, `disconnect ${DESK}`])
    expect(conn.accounts.has(DESK)).toBe(false)
  })

  it('keeps nothing of a connect the engine took as the phone signed out', async () => {
    let finish!: () => void
    const slowConnect = new Promise<void>((resolve) => { finish = resolve })
    const storage = memoryStorage()
    const { plugin: p, order, unlinked } = plugin({ slowConnect })
    const conn = connection(p, storage)
    await conn.start()
    const connecting = conn.accounts.connect(DESK, 'Mac').catch((error: unknown) => error)
    await vi.waitFor(() => expect(order).toContain(`connect ${DESK}`))
    unlinked()
    finish()
    expect(await connecting).toBeInstanceOf(Error)
    expect(order).toContain(`disconnect ${DESK}`)
    expect(conn.accounts.has(DESK)).toBe(false)
    expect(loadAccountComputers(storage)).toEqual([])
  })

  it('rejects a Connect when another Plus URL opens meanwhile', async () => {
    let finish!: () => void
    const slowConnect = new Promise<void>((resolve) => { finish = resolve })
    const { plugin: p, order, plusState } = plugin({ slowConnect, devices: [
      { identity: DESK, endpoint: 'e', kind: 'computer', platform: 'macOS arm64' },
      { identity: WIN, endpoint: 'w', kind: 'computer', platform: 'Windows x86_64' },
    ] })
    const conn = connection(p)
    await conn.start()
    const connecting = conn.accounts.connect(DESK, 'Mac').catch((error: unknown) => error)
    await vi.waitFor(() => expect(order).toContain(`connect ${DESK}`))
    plusState.url = 'https://plus.example.com'
    finish()
    expect(await connecting).toBeInstanceOf(Error)
    expect(order).not.toContain(`connect ${WIN}`)
  })

  it('can connect explicitly again after an interrupted Connect to another Plus URL', async () => {
    let finish!: () => void
    const slowConnect = new Promise<void>((resolve) => { finish = resolve })
    const storage = memoryStorage()
    const { plugin: p, order, plusState, accountChanged } = plugin({ slowConnect, devices: [
      { identity: DESK, endpoint: 'e', kind: 'computer', platform: 'macOS arm64' },
    ] })
    const conn = connection(p, storage)
    await conn.start()
    const connecting = conn.accounts.connect(DESK, 'Mac').catch((error: unknown) => error)
    await vi.waitFor(() => expect(order).toContain(`connect ${DESK}`))
    plusState.url = 'https://plus.example.com'
    finish()
    expect(await connecting).toBeInstanceOf(Error)
    expect(order).toContain(`disconnect ${DESK}`)
    expect(conn.accounts.has(DESK)).toBe(false)
    expect(loadAccountComputers(storage)).toEqual([])
    accountChanged([{ identity: DESK, endpoint: 'e', kind: 'computer', platform: 'macOS arm64' }])
    expect(conn.accounts.has(DESK)).toBe(false)
    await conn.accounts.connect(DESK, 'Mac')
    expect(order.filter((o) => o.endsWith(DESK))).toEqual([`connect ${DESK}`, `disconnect ${DESK}`, `connect ${DESK}`])
  })

  it('forgets a computer whose join is still on its way, and does not reach it again on its own', async () => {
    let finish!: () => void
    const slowConnect = new Promise<void>((resolve) => { finish = resolve })
    const storage = memoryStorage()
    const { plugin: p, order, accountChanged } = plugin({ slowConnect, devices: [
      { identity: DESK, endpoint: 'e', kind: 'computer', platform: 'macOS arm64' },
    ] })
    const conn = connection(p, storage)
    await conn.start()
    const connecting = conn.accounts.connect(DESK, 'Mac').catch((error: unknown) => error)
    await vi.waitFor(() => expect(order).toContain(`connect ${DESK}`))
    const forgetting = conn.forgetComputer(DESK)
    finish()
    await connecting
    await forgetting
    expect(order).toContain(`disconnect ${DESK}`)
    expect(conn.accounts.has(DESK)).toBe(false)
    expect(loadAccountComputers(storage)).toEqual([])
    accountChanged([{ identity: DESK, endpoint: 'e', kind: 'computer', platform: 'macOS arm64' }])
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(order.filter((o) => o === `connect ${DESK}`)).toHaveLength(1)
  })

  it('does not reach through the account a paired computer forgotten here', async () => {
    const { plugin: p, order, paired, accountChanged } = plugin({ paired: true, devices: [] })
    paired(DESK, 'Mac')
    const conn = connection(p)
    await conn.start()
    await conn.forgetComputer(DESK)
    accountChanged([{ identity: DESK, endpoint: 'e', kind: 'computer', platform: 'macOS arm64' }])
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(order).not.toContain(`connect ${DESK}`)
  })

  it('requires Connect again after signing out and in', async () => {
    const storage = memoryStorage()
    const first = plugin()
    const conn = connection(first.plugin, storage)
    await conn.start()
    await conn.accounts.connect(DESK, 'Mac')
    await conn.accounts.disconnect(DESK)
    await conn.accounts.connect(WIN, 'Windows PC')
    first.unlinked()
    first.accountChanged([{ identity: DESK, endpoint: 'e', kind: 'computer', platform: 'macOS arm64' }])
    expect(conn.accounts.has(DESK)).toBe(false)
    expect(conn.accounts.has(WIN)).toBe(false)
  })
})

/** Whose the phone was on a computer forgotten here (`keepWhoseItWas`) is the account's: it goes with it. */
describe('whose the phone was on forgotten computers, at an account change', () => {
  const KEPT = 'mousse.forgottenIsMe.v1'
  const OTHER = 'https://plus.example.com'
  /** The open Plus URL was saved; Gone was forgotten earlier, its draft stays; Studio is listed, the phone the owner's. */
  function setup(savedUrl = 'https://api.mousse.work') {
    // Where the message boxes keep their drafts.
    const drafts = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      get length() { return drafts.size },
      key: (index: number) => [...drafts.keys()][index] ?? null,
      getItem: (key: string) => drafts.get(key) ?? null,
      setItem: (key: string, value: string) => void drafts.set(key, value),
      removeItem: (key: string) => void drafts.delete(key),
    })
    saveDraft('id-gone.t1', 'Draft of the last person')
    saveDraft('id-studio.t1', 'Draft of the last person')
    const accountStorage = memoryStorage()
    saveAccountUrl(savedUrl, accountStorage)
    const boot = memoryStorage()
    boot.setItem(KEPT, JSON.stringify([['id-gone', true]]))
    boot.setItem('mousse.bootCache.v1', JSON.stringify({ version: 1, savedAt: 1, computers: [{ nodeId: 'id-studio', name: 'Studio', access: { level: 'full', isMe: true } }], threads: {} }))
    const made = plugin()
    const conn = new EngineMousseConnection({ plugin: made.plugin, openSessionLink: async () => ({}) as SessionLink, bootStorage: boot, threadCache: null, accountStorage })
    return { ...made, conn, boot, accountStorage }
  }

  it('keeps a computer of another Plus URL connected when an older status answers after it', async () => {
    const { conn, plugin: p, plusState, status } = setup()
    await conn.start()
    // A status read before the switch, if one is made, answers late, with the old URL.
    const real = p.plusStatus.getMockImplementation()!
    let stale: (() => void) | undefined
    let hold = true
    p.plusStatus.mockImplementation(async () => {
      if (!hold) return real()
      hold = false
      return new Promise((resolve) => { stale = () => resolve({ url: 'https://api.mousse.work', state: 'connected' }) })
    })
    status()
    await new Promise((resolve) => setTimeout(resolve, 0))
    hold = false
    plusState.url = OTHER
    await conn.accounts.connect(DESK, 'Mac')
    stale?.()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(conn.accounts.has(DESK)).toBe(true)
  })

  it('stays when a computer connects while Plus doesn’t answer, which reads as no URL', async () => {
    const { conn, boot, accountStorage, plusState } = setup()
    await conn.start()
    plusState.url = ''
    await conn.accounts.connect(DESK, 'Mac')
    expect(JSON.parse(boot.getItem(KEPT)!)).toEqual([['id-gone', true]])
    void accountStorage
  })

  it('goes when the first computer of another Plus URL connects', async () => {
    const { conn, boot, accountStorage, plusState } = setup()
    await conn.start()
    plusState.url = OTHER
    await conn.accounts.connect(DESK, 'Mac')
    expect(boot.getItem(KEPT)).toBeNull()
    expect(loadAccountUrl(accountStorage)).toBe(OTHER)
    expect(conn.accounts.has(DESK)).toBe(true)
  })

  it('is kept by a forget, and not by one still on its way when the first computer of another Plus URL connects', async () => {
    const kept = setup()
    kept.plugin.forgetComputer.mockImplementation(async () => undefined)
    await kept.conn.start()
    await kept.conn.forgetComputer('id-studio')
    expect(JSON.parse(kept.boot.getItem(KEPT)!)).toEqual([['id-gone', true], ['id-studio', true]])

    const { conn, boot, plugin: p, plusState } = setup()
    let release!: () => void
    p.forgetComputer.mockImplementation(() => new Promise<undefined>((resolve) => { release = () => resolve(undefined) }))
    await conn.start()
    const forgetting = conn.forgetComputer('id-studio')
    await vi.waitFor(() => expect(p.forgetComputer).toHaveBeenCalled())
    plusState.url = OTHER
    await conn.accounts.connect(DESK, 'Mac')
    expect(boot.getItem(KEPT)).toBeNull()
    release()
    await forgetting
    expect(boot.getItem(KEPT)).toBeNull()
  })
})
