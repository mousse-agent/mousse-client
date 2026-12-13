// The Usage tab read from each computer itself (`usage.limits`), by account. Synthetic accounts only (example.com).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import type { BotTalkUsage, ComputerBots } from '../../src/connection/bots'
import { parseDeviceUsage, SessionUsageLimits, UsageLimitsRefusedError, type DeviceUsage, type UsageLimitsApi } from '../../src/connection/usageLimits'
import { NetError } from '../../src/net/errors'
import { forgetUsage, UsageTab } from '../../src/ui/usage/UsageTab'
import { USAGE_FRESH_MS, USAGE_STALE_MS, UsageStore, type UsageComputer } from '../../src/ui/usage/usage'

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  forgetUsage()
})

const NOW = Date.parse('2026-12-13T10:00:00.000Z')
const iso = (ms: number) => new Date(NOW + ms).toISOString()
const H = 3_600_000
const KEY_SAM = `a1.${'S'.repeat(32)}`
const KEY_DEV = `a1.${'D'.repeat(32)}`
const KEY_ALEX = `a1.${'A'.repeat(32)}`

interface ProviderInput { id?: string; provider?: string; label?: string; state?: string; readAt?: string; accounts?: unknown[]; budgetLeft?: number }
const answer = (providers: ProviderInput[], now = NOW) => ({ version: 1, now: new Date(now).toISOString(), providers: providers.map((provider) => ({ id: 'claude-subscription', provider: 'claude-subscription', label: 'Claude subscription', state: 'shown', accounts: [], ...provider })) })
const limits = (fiveHour: number, weekly: number) => [
  { id: 'five_hour', label: '5-hour', left: fiveHour, resetsAt: iso(3 * H) },
  { id: 'seven_day', label: 'Weekly', left: weekly, resetsAt: iso(52 * H) },
]
const claude = (readAgoMin: number, fiveHour: number, account: Record<string, unknown> = { key: KEY_SAM, email: 'sam@example.com', organization: 'Example Labs', plan: 'Max' }): ProviderInput =>
  ({ readAt: iso(-readAgoMin * 60_000), accounts: [{ ...account, limits: limits(fiveHour, 41) }] })
const chatgpt = (account: Record<string, unknown>): ProviderInput =>
  ({ id: 'codex', provider: 'openai-codex', label: 'Codex', readAt: iso(-3 * 60_000), accounts: [{ ...account, limits: limits(18, 64) }] })

/** A computer's `usage.limits`, answering `value` (a function of the call's number). */
function limitsApi(value: (call: number) => unknown | Promise<unknown>) {
  let calls = 0
  const read = vi.fn(async (): Promise<DeviceUsage | undefined> => {
    const raw = await value(++calls)
    if (raw instanceof Error) throw raw
    return raw === undefined ? undefined : parseDeviceUsage(raw, NOW)
  })
  return { read } satisfies UsageLimitsApi
}

const computer = (nodeId: string, name: string, parts: { limits?: UsageLimitsApi; api?: ComputerBots; bots?: Array<{ id: string; name: string }>; key?: string; offline?: boolean } = {}): UsageComputer => ({
  nodeId, name, bots: parts.bots ?? [],
  ...(parts.offline ? {} : { session: { key: parts.key ?? 's1', ...(parts.limits ? { limits: parts.limits } : {}), ...(parts.api ? { api: parts.api } : {}) } }),
})

const botApi = (usage: BotTalkUsage) => {
  const talkUsage = vi.fn(async () => usage)
  return { api: { talkUsage } as unknown as ComputerBots, talkUsage }
}

describe('usage.limits on the phone', () => {
  it('reads an answer field by field, moves its times onto this phone’s clock and drops what is not one', () => {
    // The computer's clock is 2 minutes behind this phone's.
    const parsed = parseDeviceUsage({
      version: 1, now: iso(-2 * 60_000),
      providers: [
        { id: 'claude-subscription', provider: 'claude-subscription', label: 'Claude', state: 'shown', readAt: iso(-3 * 60_000), accounts: [
          { key: KEY_SAM, email: ' sam@example.com ', organization: 'Example Labs', plan: 'Max', limits: [{ id: 'five_hour', label: '5-hour', left: 140, resetsAt: iso(H) }, { label: 'bad' }] },
          { key: 'not-a-key', email: 'not an email', organization: 'Org without an email', limits: [] },
        ] },
        { id: 'x', state: 'unknown' },
        'nonsense',
      ],
    }, NOW)
    expect(parsed).toEqual({ providers: [{
      id: 'claude-subscription', provider: 'claude-subscription', label: 'Claude', state: 'shown', readAt: NOW - 60_000,
      accounts: [
        { key: KEY_SAM, email: 'sam@example.com', organization: 'Example Labs', plan: 'Max', limits: [{ id: 'five_hour', label: '5-hour', left: 100, resetsAt: NOW + H + 2 * 60_000 }] },
        { limits: [] },
      ],
    }] })
    expect(parseDeviceUsage({ version: 2, providers: [] })).toBeUndefined()
    expect(parseDeviceUsage(null)).toBeUndefined()
  })

  it('asks only a computer that lists the method; an older one, or a refusal, tells why', async () => {
    const older = vi.fn(async (method: string) => (method === 'net.info' ? { remote: ['threads.list'] } : { version: 1, providers: [] }))
    expect(await new SessionUsageLimits(older).read()).toBeUndefined()
    expect(older.mock.calls.map(([method]) => method)).toEqual(['net.info'])

    const newer = vi.fn(async (method: string) => (method === 'net.info' ? { remote: ['usage.limits'] } : answer([claude(1, 70)])))
    const api = new SessionUsageLimits(newer, newer, () => NOW)
    expect((await api.read())?.providers[0]?.accounts[0]?.email).toBe('sam@example.com')
    await api.read()
    // `net.info` is asked once per session.
    expect(newer.mock.calls.map(([method]) => method)).toEqual(['net.info', 'usage.limits', 'usage.limits'])

    const refusing = vi.fn(async (method: string) => {
      if (method === 'net.info') return { remote: ['usage.limits'] }
      throw new NetError('forbidden', 'no read grant')
    })
    await expect(new SessionUsageLimits(refusing).read()).rejects.toBeInstanceOf(UsageLimitsRefusedError)
  })
})

describe('Usage tab by account', () => {
  it('reads a computer with no bots from itself', async () => {
    const store = new UsageStore(20)
    const view = await store.read([computer('build', 'Build server', { limits: limitsApi(() => answer([claude(1, 70)])) })], { now: () => NOW })
    expect(view.silent).toEqual([])
    expect(view.cards).toHaveLength(1)
    expect(view.cards[0]).toMatchObject({ name: 'Claude', email: 'sam@example.com', organization: 'Example Labs', plan: 'Max', devices: [{ name: 'Build server' }] })
  })

  it('shows one account read on several computers once, from its newest reading, naming each computer once', async () => {
    const bots = botApi({ state: 'shown', provider: 'claude-subscription', readAt: NOW, limits: [{ label: '5-hour', left: 5 }] })
    const studio = limitsApi(() => answer([claude(4, 72), { ...claude(4, 72), id: 'claude-2' }]))
    const view = await new UsageStore(20).read([
      computer('studio', 'Studio Mac', { limits: studio, ...bots, bots: [{ id: 'b1', name: 'Juno' }] }),
      computer('home', 'Home desktop', { limits: limitsApi(() => answer([claude(25, 80)])) }),
      computer('build', 'Build server', { limits: limitsApi(() => answer([claude(1, 70)])) }),
    ], { now: () => NOW })
    // The computer told its limits itself: its bots are not read.
    expect(bots.talkUsage).not.toHaveBeenCalled()
    expect(view.cards).toHaveLength(1)
    const [card] = view.cards
    // The newest reading as it is: never a sum or an average of the three.
    expect(card!.limits.map((limit) => limit.left)).toEqual([70, 41])
    expect(card!.readAt).toBe(NOW - 60_000)
    expect(card!.devices.map((device) => device.name)).toEqual(['Build server', 'Studio Mac', 'Home desktop'])
  })

  it('keeps two accounts apart even when their numbers, resets and plan are the same', async () => {
    const view = await new UsageStore(20).read([
      computer('studio', 'Studio Mac', { limits: limitsApi(() => answer([chatgpt({ key: KEY_DEV, email: 'dev@example.com', plan: 'Pro' })])) }),
      computer('home', 'Home desktop', { limits: limitsApi(() => answer([chatgpt({ key: KEY_ALEX, email: 'alex@example.com', plan: 'Pro' })])) }),
    ], { now: () => NOW })
    expect(view.cards.map((card) => [card.name, card.email, card.devices.map((device) => device.name)])).toEqual([
      ['ChatGPT', 'alex@example.com', ['Home desktop']],
      ['ChatGPT', 'dev@example.com', ['Studio Mac']],
    ])
  })

  it('never merges readings that name no account, and an email without a key is not an identity', async () => {
    const unnamed = (seed: Record<string, unknown>) => limitsApi(() => answer([claude(2, 50, seed)]))
    const view = await new UsageStore(20).read([
      computer('a', 'A', { limits: unnamed({}) }),
      computer('b', 'B', { limits: unnamed({}) }),
      computer('c', 'C', { limits: unnamed({ email: 'sam@example.com' }) }),
      computer('d', 'D', { limits: unnamed({ email: 'sam@example.com' }) }),
    ], { now: () => NOW })
    expect(view.cards).toHaveLength(4)
    expect(view.cards.map((card) => [card.email, card.devices.map((device) => device.name)])).toEqual([
      ['sam@example.com', ['C']], ['sam@example.com', ['D']], [undefined, ['A']], [undefined, ['B']],
    ])
  })

  it('reads an older computer through its bots beside newer ones, without merging its reading', async () => {
    const bots = botApi({ state: 'shown', provider: 'claude-subscription', readAt: NOW - 60_000, limits: [{ label: '5-hour', left: 72 }] })
    const view = await new UsageStore(20).read([
      computer('studio', 'Studio Mac', { limits: limitsApi(() => answer([claude(1, 72)])) }),
      // An older Mousse: `usage.limits` tells nothing, so its bots are read.
      computer('older', 'Older laptop', { limits: limitsApi(() => undefined), ...bots, bots: [{ id: 'b1', name: 'Juno' }] }),
    ], { now: () => NOW })
    expect(bots.talkUsage).toHaveBeenCalledOnce()
    expect(view.cards.map((card) => [card.email, card.devices.map((device) => `${device.name}${device.via ? ` via ${device.via}` : ''}`)])).toEqual([
      ['sam@example.com', ['Studio Mac']],
      [undefined, ['Older laptop via Juno']],
    ])
  })

  it('falls back to the bots of a computer that refuses its limits to this phone', async () => {
    const bots = botApi({ state: 'shown', provider: 'openai-codex', readAt: NOW, limits: [{ label: '5-hour', left: 30 }] })
    const view = await new UsageStore(20).read([
      computer('a', 'A', { limits: limitsApi(() => new UsageLimitsRefusedError()), ...bots, bots: [{ id: 'b1', name: 'Pip' }] }),
    ], { now: () => NOW })
    expect(view.cards.map((card) => card.devices[0]?.via)).toEqual(['Pip'])
  })

  it('keeps an offline computer’s reading with its age, marks an old one stale, and a passed reset as unknown', async () => {
    const store = new UsageStore(20)
    let now = NOW
    await store.read([
      computer('studio', 'Studio Mac', { limits: limitsApi(() => answer([claude(2, 72)])) }),
      computer('build', 'Build server', { limits: limitsApi(() => answer([{ id: 'agy', provider: 'antigravity', label: 'Antigravity', readAt: iso(-USAGE_STALE_MS - 60_000), accounts: [{ limits: [{ id: 'daily', label: 'Daily', left: 55, resetsAt: iso(H) }] }] }])) }),
    ], { now: () => now })
    now = NOW + 2 * H
    const view = await store.read([computer('studio', 'Studio Mac', { offline: true }), computer('build', 'Build server', { offline: true })], { now: () => now })
    const sam = view.cards.find((card) => card.email === 'sam@example.com')!
    expect(sam).toMatchObject({ offline: true, stale: true, devices: [{ name: 'Studio Mac', offline: true }] })
    // Offline computers are not "silent": nothing was asked of them.
    expect(view.silent).toEqual([])
    vi.useFakeTimers({ now, toFake: ['Date'] })
    render(<UsageTabWith view={view} />)
    const agy = await screen.findByRole('article', { name: 'Antigravity' })
    // Its daily window reset an hour after it was read: the share now is not known.
    expect(within(agy).getByText('Reset since read')).toBeInTheDocument()
    expect(within(agy).getByRole('meter', { name: 'Daily' })).toHaveAttribute('aria-valuetext', 'Daily: reset since this reading')
  })

  it('shows the other computers when one fails, keeps an earlier reading when an answer is late, and reads again on Refresh', async () => {
    let late = false
    const slow = limitsApi(() => (late ? new Promise(() => undefined) : answer([claude(1, 60)])))
    const broken = limitsApi(() => new Error('boom'))
    const store = new UsageStore(20)
    const first = await store.read([computer('a', 'A', { limits: slow }), computer('b', 'B', { limits: broken })], { now: () => NOW })
    expect(first.cards).toHaveLength(1)
    expect(first.silent).toEqual(['B'])
    // Fresh: not read again until Refresh.
    await store.read([computer('a', 'A', { limits: slow })], { now: () => NOW + USAGE_FRESH_MS / 2 })
    expect(slow.read).toHaveBeenCalledTimes(1)
    late = true
    const again = await store.read([computer('a', 'A', { limits: slow })], { force: true, now: () => NOW + USAGE_FRESH_MS / 2 })
    expect(slow.read).toHaveBeenCalledTimes(2)
    expect(again.cards[0]?.limits[0]?.left).toBe(60)
  })

  it('drops a removed computer’s readings, and says which providers report no limits or failed', async () => {
    const store = new UsageStore(20)
    await store.read([computer('a', 'A', { limits: limitsApi(() => answer([claude(1, 60)])) })], { now: () => NOW })
    const view = await store.read([computer('b', 'B', { limits: limitsApi(() => answer([
      { id: 'openai', provider: 'openai', label: 'OpenAI', state: 'no_info' },
      { id: 'codex', provider: 'openai-codex', label: 'Codex', state: 'read_failed' },
      { id: 'gemini', provider: 'gemini', label: 'Gemini', state: 'signed_out' },
    ])) })], { now: () => NOW })
    expect(view.cards).toEqual([])
    expect(view.noLimits).toEqual([{ name: 'Gemini', computers: ['B'] }, { name: 'OpenAI', computers: ['B'] }])
    expect(view.failed).toEqual([{ name: 'ChatGPT', computers: ['B'] }])
    expect(view.silent).toEqual([])
  })

  it('draws the account: its email and organization, plan, limits and one line of computers', async () => {
    const long = 'sam.rivera.longer-name@example-research-labs.com'
    render(<UsageTab account="acc-1" refresh={0} computers={[
      computer('studio', 'Studio Mac', { limits: limitsApi(() => answer([claude(4, 72, { key: KEY_SAM, email: long, organization: 'Example Research Labs', plan: 'Max' })])) }),
      computer('build', 'Build server', { limits: limitsApi(() => answer([claude(1, 70, { key: KEY_SAM, email: long, organization: 'Example Research Labs', plan: 'Max' })])) }),
    ]} />)
    const card = await screen.findByRole('article', { name: `Claude, ${long}` })
    expect(within(card).getByText(long)).toBeInTheDocument()
    expect(within(card).getByText('Example Research Labs')).toBeInTheDocument()
    expect(within(card).getByText('Max')).toBeInTheDocument()
    expect(within(card).getByRole('meter', { name: '5-hour' })).toHaveAttribute('aria-valuenow', '70')
    expect(card.querySelector('.usage-devices')).toHaveTextContent(/^Build server, Studio Mac · read (just now|\d+m ago)$/)
    expect(screen.queryByText(/Nothing from/)).toBeNull()
  })
})

/** The tab drawing a view made before (a store that answers it). */
function UsageTabWith({ view }: { view: Awaited<ReturnType<UsageStore['read']>> }) {
  forgetUsage(Object.assign(new UsageStore(), { read: async () => view }), 'acc-1')
  return <UsageTab account="acc-1" computers={[]} refresh={0} />
}
