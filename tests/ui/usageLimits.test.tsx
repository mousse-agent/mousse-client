// The Usage tab read from each computer itself (`usage.limits`), by account. Synthetic accounts only (example.com).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import type { BotTalkUsage, ComputerBots } from '../../src/connection/bots'
import { parseDeviceUsage, SessionUsageLimits, UsageLimitsRefusedError, type DeviceUsage, type UsageLimitsApi } from '../../src/connection/usageLimits'
import { NetError } from '../../src/net/errors'
import { createFakeConnection } from '../../src/ui/dev/fakeConnection'
import { ConnectionProvider } from '../../src/ui/hooks/connection'
import { forgetUsage, UsageTab } from '../../src/ui/usage/UsageTab'
import { deviceSources, providerName, USAGE_FRESH_MS, USAGE_STALE_MS, usageView, UsageStore, type UsageComputer } from '../../src/ui/usage/usage'

const NOW_AT = Date.parse('2026-12-13T10:00:00.000Z')

// The readings are dated from NOW: the clock is held there, so ages read the same whenever the tests run.
beforeEach(() => { vi.useFakeTimers({ now: NOW_AT, toFake: ['Date'] }) })

afterEach(() => {
  vi.useRealTimers()
  vi.useRealTimers()
  cleanup()
  forgetUsage()
})

const NOW = NOW_AT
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

const computer = (nodeId: string, name: string, parts: { limits?: UsageLimitsApi; api?: ComputerBots; bots?: Array<{ id: string; name: string }>; key?: string; offline?: boolean; reconnecting?: boolean } = {}): UsageComputer => ({
  nodeId, name, bots: parts.bots ?? [],
  ...(parts.offline ? { away: true } : parts.reconnecting ? {} : { session: { key: parts.key ?? 's1', ...(parts.limits ? { limits: parts.limits } : {}), ...(parts.api ? { api: parts.api } : {}) } }),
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
    vi.setSystemTime(now)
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
    expect(card.querySelector('.usage-devices')).toHaveTextContent(/^Build server, Studio Mac \(read 4m ago\) · read 1m ago$/)
    expect(screen.queryByText(/Nothing from/)).toBeNull()
  })
})

describe('Usage tab: one account, different readings', () => {
  const sam = { key: KEY_SAM, email: 'sam@example.com', organization: 'Example Labs' }
  const reading = (minutesAgo: number, account: Record<string, unknown>, windows: Array<{ id?: string; label: string; left: number }>): ProviderInput =>
    ({ readAt: iso(-minutesAgo * 60_000), accounts: [{ ...account, limits: windows }] })

  it('keeps every window and pool any computer read, each from the newest reading that has it, never added up', async () => {
    const view = await new UsageStore(20).read([
      // Newest: only the 5-hour window.
      computer('studio', 'Studio Mac', { limits: limitsApi(() => answer([reading(1, { ...sam, plan: 'Max' }, [{ id: 'five_hour', label: '5-hour', left: 70 }])])) }),
      // Older: the 5-hour window too, and a model pool and the weekly the newest did not tell.
      computer('home', 'Home desktop', { limits: limitsApi(() => answer([reading(120, { ...sam, plan: 'Max' }, [
        { id: 'five_hour', label: '5-hour', left: 10 },
        { id: 'seven_day', label: 'Weekly', left: 41 },
        { id: 'seven_day_fable', label: 'Weekly · Fable', left: 88 },
      ])])) }),
    ], { now: () => NOW })
    expect(view.cards).toHaveLength(1)
    expect(view.cards[0]!.limits).toEqual([
      { id: 'five_hour', label: '5-hour', left: 70 },
      { id: 'seven_day', label: 'Weekly', left: 41, readAt: NOW - 120 * 60_000 },
      { id: 'seven_day_fable', label: 'Weekly · Fable', left: 88, readAt: NOW - 120 * 60_000 },
    ])
    expect(view.cards[0]!.tightest?.left).toBe(41)
    expect(view.cards[0]!.devices.map((device) => device.name)).toEqual(['Studio Mac', 'Home desktop'])
    // The older window says how old it is, on screen and to a screen reader.
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    render(<UsageTabWith view={view} />)
    const card = await screen.findByRole('article', { name: 'Claude, sam@example.com' })
    expect(within(card).getByRole('meter', { name: 'Weekly · Fable' }).getAttribute('aria-valuetext')).toMatch(/, read 2h ago$/)
    expect(within(card).getAllByText('· read 2h ago', { selector: '[data-older]', exact: false })).toHaveLength(2)
  })

  it('shows the newest plan when computers disagree, and keeps one card for the one account', async () => {
    const view = await new UsageStore(20).read([
      computer('studio', 'Studio Mac', { limits: limitsApi(() => answer([reading(1, { ...sam, plan: 'Pro' }, [{ id: 'five_hour', label: '5-hour', left: 70 }])])) }),
      computer('home', 'Home desktop', { limits: limitsApi(() => answer([reading(30, { ...sam, plan: 'Max' }, [{ id: 'five_hour', label: '5-hour', left: 60 }])])) }),
    ], { now: () => NOW })
    expect(view.cards.map((card) => [card.plan, card.limits[0]?.left, card.devices.length])).toEqual([['Pro', 70, 2]])
  })

  it('keeps accounts apart when a key comes with another email or organization, or none', async () => {
    const view = await new UsageStore(20).read([
      computer('a', 'A', { limits: limitsApi(() => answer([reading(1, sam, [{ id: 'five_hour', label: '5-hour', left: 70 }])])) }),
      computer('b', 'B', { limits: limitsApi(() => answer([reading(1, { ...sam, organization: 'Other Org' }, [{ id: 'five_hour', label: '5-hour', left: 70 }])])) }),
      computer('c', 'C', { limits: limitsApi(() => answer([reading(1, { ...sam, email: 'someone.else@example.com' }, [{ id: 'five_hour', label: '5-hour', left: 70 }])])) }),
      computer('d', 'D', { limits: limitsApi(() => answer([reading(1, { key: KEY_SAM }, [{ id: 'five_hour', label: '5-hour', left: 70 }])])) }),
      // The same identity in another case is the same account.
      computer('e', 'E', { limits: limitsApi(() => answer([reading(2, { ...sam, email: 'SAM@example.com', organization: 'example labs' }, [{ id: 'five_hour', label: '5-hour', left: 60 }])])) }),
    ], { now: () => NOW })
    expect(view.cards.map((card) => card.devices.map((device) => device.name).join('+')).sort()).toEqual(['A+E', 'B', 'C', 'D'])
  })

  it('never merges two computers’ proxy sign-ins by their label, even an email one with the same numbers', async () => {
    const proxy = (email: string) => answer([{ id: 'claude-proxy', label: 'Claude via proxy', readAt: iso(-60_000), accounts: [{ email, limits: [{ id: 'five_hour', label: '5-hour', left: 50 }] }] }])
    const view = await new UsageStore(20).read([
      computer('a', 'A', { limits: limitsApi(() => proxy('first@example.com')) }),
      computer('b', 'B', { limits: limitsApi(() => proxy('first@example.com')) }),
    ], { now: () => NOW })
    expect(view.cards.map((card) => [card.email, card.devices.map((device) => device.name)])).toEqual([
      ['first@example.com', ['A']],
      ['first@example.com', ['B']],
    ])
  })
})

describe('Usage tab: access and links', () => {
  it('drops what a computer told once it refuses this phone, and shows only what its bots may still tell', async () => {
    let refuse = false
    const limits = limitsApi(() => (refuse ? new UsageLimitsRefusedError() : answer([claude(1, 70)])))
    let botsRefuse = false
    const talkUsage = vi.fn(async () => {
      if (botsRefuse) throw new (await import('../../src/connection/bots')).BotUsageRefusedError('b1')
      return { state: 'shown', provider: 'claude-subscription', readAt: NOW, limits: [{ label: '5-hour', left: 33 }] } satisfies BotTalkUsage
    })
    const parts = { limits, api: { talkUsage } as unknown as ComputerBots, bots: [{ id: 'b1', name: 'Juno' }] }
    const store = new UsageStore(20)
    expect((await store.read([computer('a', 'A', parts)], { now: () => NOW })).cards[0]?.email).toBe('sam@example.com')
    refuse = true
    const after = await store.read([computer('a', 'A', parts)], { force: true, now: () => NOW })
    // No email, organization or limits of the refused reading remain; only the bot's own, unnamed.
    expect(after.cards.map((card) => [card.email, card.organization, card.limits.map((limit) => limit.left), card.devices[0]?.via])).toEqual([[undefined, undefined, [33], 'Juno']])
    expect(JSON.stringify(after)).not.toMatch(/sam@example|Example Labs/)
    botsRefuse = true
    const none = await store.read([computer('a', 'A', parts)], { force: true, now: () => NOW })
    expect(none.cards).toEqual([])
    expect(none.silent).toEqual(['A'])
  })

  it('takes a revoked or disabled device as a refusal', async () => {
    for (const code of ['forbidden', 'revoked', 'disabled', 'not_enrolled', 'not_member']) {
      const rpc = vi.fn(async (method: string) => {
        if (method === 'net.info') return { remote: ['usage.limits'] }
        throw new NetError(code as never, code)
      })
      await expect(new SessionUsageLimits(rpc).read(), code).rejects.toBeInstanceOf(UsageLimitsRefusedError)
    }
  })

  it('takes a computer off the screen as soon as it is removed, before the next read ends', async () => {
    let hang = false
    const slow = (body: unknown) => limitsApi(() => (hang ? new Promise(() => undefined) : body))
    const a = slow(answer([claude(1, 70)]))
    const b = slow(answer([chatgpt({ key: KEY_DEV, email: 'dev@example.com' })]))
    forgetUsage(new UsageStore(20), 'acc-1')
    const { unmount } = render(<UsageTab account="acc-1" refresh={0} computers={[computer('a', 'A', { limits: a }), computer('b', 'B', { limits: b })]} />)
    await screen.findByRole('article', { name: 'ChatGPT, dev@example.com' })
    unmount()
    hang = true
    // B is unpaired: the tab opens again with A's reading at once, and nothing of B's.
    render(<UsageTab account="acc-1" refresh={1} computers={[computer('a', 'A', { limits: a })]} />)
    expect(screen.getByRole('article', { name: 'Claude, sam@example.com' })).toBeInTheDocument()
    expect(screen.queryByRole('article', { name: 'ChatGPT, dev@example.com' })).toBeNull()
  })

  it('shows readings as they were through a quiet reconnect, and offline only once the link is down for real', async () => {
    const store = new UsageStore(20)
    await store.read([computer('a', 'A', { limits: limitsApi(() => answer([claude(1, 70)])) })], { now: () => NOW })
    const quiet = await store.read([computer('a', 'A', { reconnecting: true })], { now: () => NOW + 5_000 })
    expect(quiet.cards[0]).toMatchObject({ devices: [{ name: 'A' }] })
    expect(quiet.cards[0]!.offline).toBeUndefined()
    expect(quiet.cards[0]!.devices[0]!.offline).toBeUndefined()
    expect(quiet.silent).toEqual([])
    const down = await store.read([computer('a', 'A', { offline: true })], { now: () => NOW + 60_000 })
    expect(down.cards[0]).toMatchObject({ offline: true, devices: [{ name: 'A', offline: true }] })
  })

  it('marks a computer offline on screen when the link stays down after a quiet reconnect', async () => {
    forgetUsage(new UsageStore(20), 'acc-1')
    const limits = limitsApi(() => answer([claude(1, 70)]))
    const tab = (part: Parameters<typeof computer>[2]) => <UsageTab account="acc-1" refresh={0} computers={[computer('a', 'A', part)]} />
    const { rerender } = render(tab({ limits }))
    const name = 'Claude, sam@example.com'
    await screen.findByRole('article', { name })
    await act(async () => { rerender(tab({ reconnecting: true })) })
    expect(within(screen.getByRole('article', { name })).queryByLabelText('Offline')).toBeNull()
    await act(async () => { rerender(tab({ offline: true })) })
    expect(within(screen.getByRole('article', { name })).getByLabelText('Offline')).toBeInTheDocument()
    expect(within(screen.getByRole('article', { name })).getByText(/^A \(offline\)/)).toBeInTheDocument()
  })

  it('forgets every reading when the phone signs out, so the same account signing in again starts empty', async () => {
    const connection = createFakeConnection({ signedIn: true, latencyMs: 0 })
    const state = connection.account()
    const account = state.status === 'signed-in' ? state.account.id : ''
    const store = new UsageStore(20)
    await store.read([computer('a', 'A', { limits: limitsApi(() => answer([claude(1, 70)])) })], { now: () => NOW })
    forgetUsage(store, account)
    const offline = <UsageTab account={account} refresh={0} computers={[computer('a', 'A', { offline: true })]} />
    const before = render(offline)
    expect(screen.getByRole('article', { name: 'Claude, sam@example.com' })).toBeInTheDocument()
    before.unmount()
    render(<ConnectionProvider connection={connection}><span /></ConnectionProvider>)
    await act(() => connection.signOut())
    render(offline)
    expect(screen.queryByRole('article')).toBeNull()
  })

  it('keeps the earlier reading when the link drops in the middle of a read', async () => {
    let drop = false
    const limits = limitsApi(() => (drop ? new NetError('route_unreachable', 'link lost') : answer([claude(1, 70)])))
    const store = new UsageStore(20)
    await store.read([computer('a', 'A', { limits })], { now: () => NOW })
    drop = true
    const view = await store.read([computer('a', 'A', { limits, key: 's2' })], { now: () => NOW + 5_000 })
    expect(view.cards[0]?.email).toBe('sam@example.com')
    expect(view.cards[0]?.limits[0]?.left).toBe(70)
  })
})

describe('Usage tab: reads that overlap, late refusals and the passing of time', () => {
  it('never lets an older read that answers late replace what a newer read kept', async () => {
    let releaseOld: (value: unknown) => void = () => undefined
    const old = new Promise((resolve) => { releaseOld = resolve })
    const limits = limitsApi((call) => (call === 1 ? old : answer([claude(1, 70)])))
    const store = new UsageStore(1_000)
    const first = store.read([computer('a', 'A', { limits })], { now: () => NOW })
    await store.read([computer('a', 'A', { limits, key: 's2' })], { force: true, now: () => NOW + 1_000 })
    releaseOld(answer([claude(0, 10)]))
    await first
    const view = store.peek([computer('a', 'A', { limits, key: 's2' })], NOW + 2_000)
    expect(view?.cards[0]?.limits.find((limit) => limit.label === '5-hour')?.left).toBe(70)
  })

  it('takes a computer’s reading away when its refusal comes after the read stopped waiting, and says so', async () => {
    let refuse: () => void = () => undefined
    const limits = limitsApi((call) => (call === 1 ? answer([claude(1, 70)]) : new Promise((_, reject) => { refuse = () => reject(new UsageLimitsRefusedError()) })))
    const store = new UsageStore(20)
    await store.read([computer('a', 'A', { limits })], { now: () => NOW })
    const changed = vi.fn()
    store.subscribe(changed)
    const waited = await store.read([computer('a', 'A', { limits, key: 's2' })], { force: true, now: () => NOW + 1_000 })
    // Nothing within the deadline: the earlier reading stands for now.
    expect(waited.cards).toHaveLength(1)
    refuse()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(changed).toHaveBeenCalled()
    expect(store.peek([computer('a', 'A', { limits, key: 's2' })])?.cards ?? []).toEqual([])
  })

  it('lets no read answered from what is kept cancel a refusal still on its way', async () => {
    let refuse: () => void = () => undefined
    const limits = limitsApi((call) => (call === 1 ? answer([claude(1, 70)]) : new Promise((_, reject) => { refuse = () => reject(new UsageLimitsRefusedError()) })))
    const store = new UsageStore(20)
    const a = () => [computer('a', 'A', { limits })]
    await store.read(a(), { now: () => NOW })
    await store.read(a(), { force: true, now: () => NOW + 1_000 })
    // The tab opens again while the reading is fresh: answered from what is kept, nothing asked.
    await store.read(a(), { now: () => NOW + 2_000 })
    expect(limits.read).toHaveBeenCalledTimes(2)
    refuse()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(store.peek(a())?.cards ?? []).toEqual([])
  })

  it('asks a computer’s bots once its late refusal took its own reading away', async () => {
    let refuse: () => void = () => undefined
    const limits = limitsApi((call) => (call === 1 ? answer([claude(1, 70)]) : new Promise((_, reject) => { refuse = () => reject(new UsageLimitsRefusedError()) })))
    const { api, talkUsage } = botApi({ state: 'shown', provider: 'claude', readAt: NOW, limits: [{ label: 'Weekly', left: 33 }] })
    const a = () => [computer('a', 'A', { limits, api, bots: [{ id: 'b0', name: 'Pip' }] })]
    const store = new UsageStore(20)
    await store.read(a(), { now: () => NOW })
    await store.read(a(), { force: true, now: () => NOW + 1_000 })
    expect(talkUsage).not.toHaveBeenCalled()
    const changed = vi.fn()
    store.subscribe(changed)
    refuse()
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2))
    const view = store.peek(a())!
    expect(view.cards.map((card) => [card.email, card.devices.map((device) => device.via)])).toEqual([[undefined, ['Pip']]])
  })

  it('takes a refused reading away even when a newer request has started', async () => {
    const limits = limitsApi((call) => (call === 1 ? answer([claude(1, 70)])
      : call === 2 ? new Promise((_, reject) => setTimeout(() => reject(new UsageLimitsRefusedError()), 5))
        : new Promise(() => undefined)))
    const store = new UsageStore(40)
    const a = () => [computer('a', 'A', { limits })]
    await store.read(a(), { now: () => NOW })
    const first = store.read(a(), { force: true, now: () => NOW + 1_000 })
    const second = store.read(a(), { force: true, now: () => NOW + 1_000 })
    await Promise.all([first, second])
    expect(store.peek(a())?.cards ?? []).toEqual([])
  })

  it('lets a late refusal’s fallback never cancel a newer read of the computer', async () => {
    let refuse: () => void = () => undefined
    let answerNewer: (value: unknown) => void = () => undefined
    const limits = limitsApi((call) => (call === 1 ? answer([claude(1, 70)])
      : call === 2 ? new Promise((_, reject) => { refuse = () => reject(new UsageLimitsRefusedError()) })
        : new Promise((resolve) => { answerNewer = resolve })))
    const { api, talkUsage } = botApi({ state: 'shown', provider: 'claude', readAt: NOW, limits: [{ label: 'Weekly', left: 33 }] })
    const a = () => [computer('a', 'A', { limits, api, bots: [{ id: 'b0', name: 'Pip' }] })]
    const store = new UsageStore(20)
    await store.read(a(), { now: () => NOW })
    await store.read(a(), { force: true, now: () => NOW + 1_000 })
    const newer = store.read(a(), { force: true, now: () => NOW + 2_000 })
    refuse()
    await new Promise((resolve) => setTimeout(resolve, 0))
    answerNewer(answer([claude(0, 60)]))
    await newer
    expect(talkUsage).not.toHaveBeenCalled()
    expect(store.peek(a())?.cards.map((card) => [card.email, card.limits.find((limit) => limit.label === '5-hour')?.left])).toEqual([['sam@example.com', 60]])
  })

  it('drops a bot’s reading as soon as its computer stops sharing it, before the computer answers', async () => {
    const { api } = botApi({ state: 'shown', provider: 'claude', readAt: NOW, limits: [{ label: 'Weekly', left: 33 }] })
    const store = new UsageStore(20)
    await store.read([computer('a', 'A', { api, bots: [{ id: 'b0', name: 'Pip' }] })], { now: () => NOW })
    const hanging = { read: vi.fn(() => new Promise<DeviceUsage | undefined>(() => undefined)) } satisfies UsageLimitsApi
    const unshared = [computer('a', 'A', { api, limits: hanging, key: 's2' })]
    expect(store.peek(unshared)?.cards ?? []).toEqual([])
  })

  it('keeps entries apart when a reply repeats a provider id', () => {
    const base = parseDeviceUsage(answer([claude(1, 70, {}), claude(1, 20, {})]), NOW)!
    expect(base.providers.map((provider) => provider.id)).toEqual(['claude-subscription', 'claude-subscription'])
    const view = usageView(deviceSources('a', 'A', base, NOW), new Map(), NOW)
    expect(view.cards.map((card) => card.limits.find((limit) => limit.label === '5-hour')?.left).sort()).toEqual([20, 70])
  })

  it('keeps two identities apart even when joining their fields would read the same', () => {
    const base = parseDeviceUsage(answer([claude(1, 70)]), NOW)!
    const named = (email: string, organization: string) => ({
      ...base, providers: base.providers.map((provider) => ({ ...provider, accounts: provider.accounts.map((account) => ({ ...account, email, organization })) })),
    })
    const view = usageView([
      ...deviceSources('a', 'A', named('sam@example.com|x', 'y'), NOW),
      ...deviceSources('b', 'B', named('sam@example.com', 'x|y'), NOW),
    ], new Map(), NOW)
    expect(view.cards).toHaveLength(2)
  })

  it('names a provider only from its own table, never from an object’s built-in names', () => {
    expect(providerName('constructor')).toBe('Constructor')
    expect(providerName('toString', 'Label')).toBe('Label')
  })

  it('works out the least left and each computer’s age as time passes, not only when read', async () => {
    const real = Date.now()
    const raw = {
      version: 1, now: new Date(real).toISOString(),
      providers: [{ id: 'claude-subscription', provider: 'claude-subscription', label: 'Claude subscription', state: 'shown', readAt: new Date(real - 60_000).toISOString(), accounts: [{
        key: KEY_SAM, email: 'sam@example.com',
        limits: [
          { id: 'five_hour', label: '5-hour', left: 10, resetsAt: new Date(real - 30_000).toISOString() },
          { id: 'seven_day', label: 'Weekly', left: 41, resetsAt: new Date(real + 50 * H).toISOString() },
        ],
      }] }],
    }
    const fresh = parseDeviceUsage(raw, real)!
    const old = parseDeviceUsage({ ...raw, providers: raw.providers.map((provider) => ({ ...provider, readAt: new Date(real - 3 * H).toISOString() })) }, real)!
    // Made a minute before the 5-hour window reset, with one computer's reading three hours old.
    const view = usageView([...deviceSources('fresh', 'Fresh', fresh, real), ...deviceSources('old', 'Old', old, real - 3 * H, true)], new Map([['fresh', 'Fresh']]), real - 60_000)
    expect(view.cards[0]?.tightest?.left).toBe(10)
    render(<UsageTabWith view={view} />)
    const card = await screen.findByRole('article', { name: 'Claude, sam@example.com' })
    expect(within(card).getByText('41% left', { selector: '.usage-card__tightest' })).toBeInTheDocument()
    const line = card.querySelector('.usage-devices')!
    expect(line).toHaveTextContent(/^Fresh, Old \(offline, read 3h ago\) · read 1m ago$/)
    // The old computer's own age is marked, not the age of the fresh reading shown.
    expect(within(line as HTMLElement).getByText('read 3h ago')).toHaveAttribute('data-stale', 'true')
    expect(line).not.toHaveAttribute('data-stale')
  })
})

/** The tab drawing a view made before (a store that answers it). */
function UsageTabWith({ view }: { view: Awaited<ReturnType<UsageStore['read']>> }) {
  forgetUsage(Object.assign(new UsageStore(), { read: async () => view }), 'acc-1')
  return <UsageTab account="acc-1" computers={[]} refresh={0} />
}
