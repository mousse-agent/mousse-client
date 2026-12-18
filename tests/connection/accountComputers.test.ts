import { describe, expect, it, vi } from 'vitest'
import {
  ACCOUNT_COMPUTERS_KEY,
  accountComputerName,
  accountConnectState,
  accountDeviceName,
  groupedShortId,
  loadAccountComputers,
  saveAccountComputers,
} from '../../src/connection/accountComputers'
import { EngineMousseConnection, RELIST_AFTER_FORGET_MS } from '../../src/connection/engineConnection'
import { withoutPairing } from '../../src/connection/createEngineConnection'
import type { AccountDevice, EngineComputerStatus, MousseNetPluginInterface, PlusChangedEvent } from '../../src/net/engine/contract'
import type { SessionLink } from '../../src/net/session'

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

  it('keeps the name a computer said itself, and drops one that is not text', () => {
    const storage = memoryStorage()
    saveAccountComputers([{ identity: DESK, name: 'Linux computer', said: 'Studio' }], storage)
    expect(loadAccountComputers(storage)).toEqual([{ identity: DESK, name: 'Linux computer', said: 'Studio' }])
    storage.setItem(ACCOUNT_COMPUTERS_KEY, JSON.stringify([{ identity: DESK, name: 'Mac', said: 7 }, { identity: '04ff', name: 'Mac', said: ' \u0007 ' }]))
    expect(loadAccountComputers(storage)).toEqual([{ identity: DESK, name: 'Mac' }, { identity: '04ff', name: 'Mac' }])
  })

  it('lists a computer under the name it said when connected here, else one from its platform', () => {
    const device = { identity: DESK, platform: 'Windows x86_64' }
    expect(accountDeviceName({ name: () => 'Studio' }, device)).toBe('Studio')
    expect(accountDeviceName({ name: () => undefined }, device)).toBe('Windows PC')
    expect(accountDeviceName(undefined, device)).toBe('Windows PC')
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
    plusStatus: vi.fn(async () => ({ url: plusState.url, linked: true })),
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

function connection(p: MousseNetPluginInterface, storage = memoryStorage()) {
  return new EngineMousseConnection({ plugin: p, openSessionLink: async () => ({}) as SessionLink, bootStorage: memoryStorage(), threadCache: null, accountStorage: storage })
}

describe('EngineMousseConnection account computers', () => {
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

describe('the name an account computer says', () => {
  it('is kept and shown in place of the platform’s, and given to the engine from then on', async () => {
    const storage = memoryStorage()
    saveAccountComputers([{ identity: DESK, name: 'Linux computer' }], storage)
    const first = plugin({ devices: [] })
    const conn = connection(first.plugin, storage)
    await conn.start()
    expect((await conn.listComputers()).map((c) => c.name)).toEqual(['Linux computer'])
    expect(conn.accounts.name(DESK)).toBeUndefined()
    const listed = vi.fn()
    const announced = vi.fn()
    conn.onComputersChange(listed)
    conn.accounts.onChange(announced)

    conn.accountComputerSaid(DESK, ' Studio\n')
    expect((await conn.listComputers()).map((c) => c.name)).toEqual(['Studio'])
    expect(conn.accounts.name(DESK)).toBe('Studio')
    expect(conn.accounts.status(DESK)?.name).toBe('Studio')
    expect(listed).toHaveBeenCalled()
    expect(announced).toHaveBeenCalled()
    expect(loadAccountComputers(storage)).toEqual([{ identity: DESK, name: 'Linux computer', said: 'Studio' }])

    const second = plugin({ devices: [] })
    const again = connection(second.plugin, storage)
    await again.start()
    expect(second.plugin.accountConnect).toHaveBeenCalledWith({ identity: DESK, name: 'Studio' })
    expect((await again.listComputers()).map((c) => c.name)).toEqual(['Studio'])
  })

  it('stays through a Connect by hand, which offers only the platform’s name', async () => {
    const storage = memoryStorage()
    saveAccountComputers([{ identity: DESK, name: 'Linux computer', said: 'Studio' }], storage)
    const { plugin: p } = plugin({ devices: [] })
    const conn = connection(p, storage)
    await conn.start()
    await conn.accounts.connect(DESK, 'Linux computer')
    expect(p.accountConnect).toHaveBeenLastCalledWith({ identity: DESK, name: 'Studio' })
    expect(conn.accounts.name(DESK)).toBe('Studio')
    expect(loadAccountComputers(storage)).toEqual([{ identity: DESK, name: 'Linux computer', said: 'Studio' }])
  })

  it('changes nothing for a paired computer or an empty name', async () => {
    const storage = memoryStorage()
    saveAccountComputers([{ identity: DESK, name: 'Mac' }], storage)
    const { plugin: p, paired } = plugin({ devices: [] })
    paired('04ee', 'Desk')
    const conn = connection(p, storage)
    await conn.start()
    conn.accountComputerSaid('04ee', 'Other')
    conn.accountComputerSaid(DESK, ' ')
    expect((await conn.listComputers()).map((c) => c.name).sort()).toEqual(['Desk', 'Mac'])
    expect(loadAccountComputers(storage)).toEqual([{ identity: DESK, name: 'Mac' }])
  })
})

describe('the hello to an account computer', () => {
  it('is plain without a pairing, and still proves with one', async () => {
    const proof = { prepare: vi.fn(async () => { throw new Error('not found') }), requiresProof: vi.fn(() => false), proven: vi.fn() }
    expect(await withoutPairing(proof as never).prepare('peer')).toBeUndefined()
    const prepared = { self: {}, endpoint: 'e', enrollment: 'n' }
    proof.prepare.mockResolvedValueOnce(prepared as never)
    expect(await withoutPairing(proof as never).prepare('peer')).toBe(prepared)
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

describe('EngineMousseConnection reaching the account’s computers on its own', () => {
  const WIN = '04ab'

  it('reaches every computer of the account after start, not its phones, with no Connect', async () => {
    const storage = memoryStorage()
    const { plugin: p, order } = plugin()
    const conn = connection(p, storage)
    await conn.start()
    await vi.waitFor(() => expect(conn.accounts.has(DESK)).toBe(true))
    expect(order).toContain(`connect ${DESK}`)
    expect(order).not.toContain('connect 04ff')
    expect(loadAccountComputers(storage)).toEqual([{ identity: DESK, name: 'Mac' }])
  })

  it('reaches a computer that joins the account while the app runs', async () => {
    const { plugin: p, order, accountChanged } = plugin({ devices: [] })
    const conn = connection(p)
    await conn.start()
    accountChanged([{ identity: WIN, endpoint: 'w', kind: 'computer', platform: 'Windows x86_64' }])
    await vi.waitFor(() => expect(conn.accounts.has(WIN)).toBe(true))
    expect(order.filter((o) => o.startsWith('connect'))).toEqual([`connect ${WIN}`])
  })

  it('leaves a paired computer to its pairing', async () => {
    const { plugin: p, order, paired, accountChanged } = plugin()
    paired(DESK, 'Mac')
    const conn = connection(p)
    await conn.start()
    accountChanged([
      { identity: DESK, endpoint: 'e', kind: 'computer', platform: 'macOS arm64' },
      { identity: WIN, endpoint: 'w', kind: 'computer', platform: 'Windows x86_64' },
    ])
    await vi.waitFor(() => expect(conn.accounts.has(WIN)).toBe(true))
    expect(order).not.toContain(`connect ${DESK}`)
  })

  it('does not reach again on its own a computer stopped by hand, also after a restart, until Connect', async () => {
    const storage = memoryStorage()
    const first = plugin()
    const conn = connection(first.plugin, storage)
    await conn.start()
    await vi.waitFor(() => expect(conn.accounts.has(DESK)).toBe(true))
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
    await vi.waitFor(() => expect(order).toContain(`connect ${DESK}`))
    unlinked()
    finish()
    await vi.waitFor(() => expect(order).toContain(`disconnect ${DESK}`))
    expect(conn.accounts.has(DESK)).toBe(false)
    expect(loadAccountComputers(storage)).toEqual([])
  })

  it('stops a pass when another Plus URL opens meanwhile', async () => {
    let finish!: () => void
    const slowConnect = new Promise<void>((resolve) => { finish = resolve })
    const { plugin: p, order, plusState } = plugin({ slowConnect, devices: [
      { identity: DESK, endpoint: 'e', kind: 'computer', platform: 'macOS arm64' },
      { identity: WIN, endpoint: 'w', kind: 'computer', platform: 'Windows x86_64' },
    ] })
    const conn = connection(p)
    await conn.start()
    await vi.waitFor(() => expect(order).toContain(`connect ${DESK}`))
    plusState.url = 'https://plus.example.com'
    finish()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(order).not.toContain(`connect ${WIN}`)
  })

  it('keeps nothing of a first join the engine took as another Plus URL opened, and joins it there afresh', async () => {
    let finish!: () => void
    const slowConnect = new Promise<void>((resolve) => { finish = resolve })
    const storage = memoryStorage()
    const { plugin: p, order, plusState, accountChanged } = plugin({ slowConnect, devices: [
      { identity: DESK, endpoint: 'e', kind: 'computer', platform: 'macOS arm64' },
    ] })
    const conn = connection(p, storage)
    await conn.start()
    await vi.waitFor(() => expect(order).toContain(`connect ${DESK}`))
    plusState.url = 'https://plus.example.com'
    finish()
    await vi.waitFor(() => expect(order).toContain(`disconnect ${DESK}`))
    expect(conn.accounts.has(DESK)).toBe(false)
    expect(loadAccountComputers(storage)).toEqual([])
    accountChanged([{ identity: DESK, endpoint: 'e', kind: 'computer', platform: 'macOS arm64' }])
    await vi.waitFor(() => expect(conn.accounts.has(DESK)).toBe(true))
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
    await vi.waitFor(() => expect(order).toContain(`connect ${DESK}`))
    const forgetting = conn.forgetComputer(DESK)
    finish()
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

  it('reaches every computer again after signing out and in', async () => {
    const storage = memoryStorage()
    const first = plugin()
    const conn = connection(first.plugin, storage)
    await conn.start()
    await vi.waitFor(() => expect(conn.accounts.has(DESK)).toBe(true))
    await conn.accounts.disconnect(DESK)
    await conn.accounts.connect(WIN, 'Windows PC')
    first.unlinked()
    first.accountChanged([{ identity: DESK, endpoint: 'e', kind: 'computer', platform: 'macOS arm64' }])
    await vi.waitFor(() => expect(conn.accounts.has(DESK)).toBe(true))
  })
})
