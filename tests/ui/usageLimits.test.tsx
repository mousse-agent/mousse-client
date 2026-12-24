// Usage limits, read from each computer itself (`usage.limits`), one card per login, drawn as a line per account and model. Synthetic accounts only (example.com).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { parseDeviceUsage, SessionUsageLimits, UsageLimitsRefusedError, type DeviceUsage, type UsageLimitsApi } from '../../src/connection/usageLimits'
import { NetError } from '../../src/net/errors'
import { forgetUsage, UsagePage } from '../../src/ui/usage/UsageScreen'
import { agoWords, limitGroups, providerName, spanWords, USAGE_FRESH_MS, usageView, UsageStore, type UsageComputer, type UsageView } from '../../src/ui/usage/usage'
import { installMatchMedia, renderApp } from './helpers'

const NOW = Date.parse('2026-12-13T10:00:00.000Z')
const M = 60_000
const H = 60 * M
const D = 24 * H

// The readings are dated from NOW: the clock is held there, so ages read the same whenever the tests run.
beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ['Date'] }) })
afterEach(() => {
  vi.useRealTimers()
  cleanup()
  forgetUsage()
})

const iso = (ms: number) => new Date(NOW + ms).toISOString()
const KEY_SAM = `a1.${'S'.repeat(32)}`
const KEY_DEV = `a1.${'D'.repeat(32)}`
const SAM = { key: KEY_SAM, email: 'sam@example.com', organization: 'Example Labs', plan: 'Max' }

type Window = [left: number, resetsIn?: number]
/** A provider as a computer tells it: its windows, whose account, and how many minutes ago it was read. */
interface Told { fiveHour?: Window; weekly?: Window; ago?: number; provider?: string; state?: string; budgetLeft?: number; more?: unknown[]; accounts?: unknown[] }
const windowOf = (id: string, label: string, [left, resetsIn]: Window) => ({ id, label, left, ...(resetsIn !== undefined ? { resetsAt: iso(resetsIn) } : {}) })
const login = (account: Record<string, unknown>, { fiveHour, weekly, ago = 1, provider = 'claude-subscription', more = [], ...rest }: Told = {}) => ({
  id: provider, provider, label: provider, state: 'shown', readAt: iso(-ago * M),
  accounts: [{ ...account, limits: [...(fiveHour ? [windowOf('five_hour', '5-hour limit', fiveHour)] : []), ...(weekly ? [windowOf('seven_day', 'Weekly limit', weekly)] : []), ...more] }],
  ...rest,
})
const answer = (...providers: unknown[]) => ({ version: 1, now: iso(0), providers })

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

const computer = (name: string, link: { limits?: UsageLimitsApi; key?: string } | 'offline' | 'connecting' = {}): UsageComputer => ({
  nodeId: name, name,
  ...(link === 'offline' ? { away: true } : link === 'connecting' ? {} : { session: { key: link.key ?? 's1', ...(link.limits ? { limits: link.limits } : {}) } }),
})

/** What the page makes of computers A, B, C… that each told these providers. */
const told = (...computers: unknown[][]): UsageView =>
  usageView(computers.map((providers, index) => ({ nodeId: `n${index}`, computer: 'ABCDEF'[index]!, usage: parseDeviceUsage(answer(...providers), NOW)!, fetchedAt: NOW })), NOW)
/** Each card: who it is, what tells it apart, and what is left of each window; by email, those without one last. */
const blocks = (view: UsageView) => view.cards.map((card) => [card.email ?? null, card.apart ?? null, card.limits.map((limit) => limit.left)] as const)
  .sort(([a], [b]) => (a ?? 'zz').localeCompare(b ?? 'zz'))
/** Each group's lines: "name / model: 5h | Week", with a window's own name after its number and "–" for one that reset. */
const lines = (...providers: unknown[]) => limitGroups(told(providers).cards, NOW).map(({ title, lines: list }) => [title, ...list.map(({ card, model, short, long }) => {
  const column = (cells: typeof short) => cells.map(({ left, window }) => `${left ?? '–'}${window ? ` ${window}` : ''}`).join(', ')
  return `${card.title}${model ? ` / ${model}` : ''}: ${column(short)} | ${column(long)}`
})])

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

    const newer = vi.fn(async (method: string) => (method === 'net.info' ? { remote: ['usage.limits'] } : answer(login(SAM))))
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

  it('takes a revoked or disabled device as a refusal', async () => {
    for (const code of ['forbidden', 'revoked', 'disabled', 'not_enrolled', 'not_member']) {
      const rpc = vi.fn(async (method: string) => {
        if (method === 'net.info') return { remote: ['usage.limits'] }
        throw new NetError(code as never, code)
      })
      await expect(new SessionUsageLimits(rpc).read(), code).rejects.toBeInstanceOf(UsageLimitsRefusedError)
    }
  })
})

describe('which readings are one login', () => {
  const running: Told = { fiveHour: [70, 3 * H], weekly: [41, 52 * H] }

  it('shows a login read on several computers once, with the freshest numbers, never a sum', () => {
    const view = told([login(SAM, { ...running, ago: 4 })], [login(SAM, { fiveHour: [80, 3 * H], weekly: [44, 52 * H], ago: 25 })], [login(SAM, { fiveHour: [66, 3 * H], weekly: [40, 52 * H], ago: 1 })])
    expect(view.cards).toHaveLength(1)
    expect(view.cards[0]).toMatchObject({ name: 'Claude', email: 'sam@example.com', title: 'sam', readAt: NOW - M, computer: 'C', old: false, offline: false })
    expect(blocks(view)).toEqual([['sam@example.com', null, [66, 40]]])
  })

  it('puts a reading with no account into the login whose weekly window it shares', () => {
    const view = told([login(SAM, running)], [login({}, { fiveHour: [72, 3 * H + 5_000], weekly: [42, 52 * H + 20_000], ago: 6 })])
    expect(blocks(view)).toEqual([['sam@example.com', null, [70, 41]]])
    // The other way round: the numbers are the newer reading's, the name the older one's.
    expect(blocks(told([login(SAM, { ...running, ago: 6 })], [login({}, { fiveHour: [60, 3 * H], weekly: [39, 52 * H] })]))).toEqual([['sam@example.com', null, [60, 39]]])
    // Two that name no account.
    expect(blocks(told([login({}, running)], [login({}, running)]))).toEqual([[null, null, [70, 41]]])
  })

  it('matches windows by name where a computer gives them no id', () => {
    const plain = { ...login({}), accounts: [{ limits: [{ label: '5-hour', left: 70, resetsAt: iso(3 * H) }, { label: 'Weekly', left: 41, resetsAt: iso(52 * H) }] }] }
    expect(told([login(SAM, running)], [plain]).cards).toHaveLength(1)
  })

  it('does not take a shared 5-hour window alone for the same login', () => {
    // Claude's 5-hour windows end on ten-minute marks, so two logins often share one.
    expect(blocks(told([login(SAM, { fiveHour: [70, 3 * H] })], [login({}, { fiveHour: [70, 3 * H] })]))).toHaveLength(2)
    expect(blocks(told([login(SAM, { fiveHour: [70, 3 * H], weekly: [41, 52 * H] })], [login({}, { fiveHour: [70, 3 * H], weekly: [100] })]))).toHaveLength(2)
  })

  it.each<[string, Told]>([
    ['another weekly reset', { fiveHour: [70, 3 * H], weekly: [41, 53 * H] }],
    ['another 5-hour reset', { fiveHour: [70, 2 * H], weekly: [41, 52 * H] }],
    ['far more used in the same minutes', { fiveHour: [70, 3 * H], weekly: [12, 52 * H] }],
    ['more left later than earlier', { fiveHour: [70, 3 * H], weekly: [60, 52 * H] }],
    ['another provider', { ...running, provider: 'codex' }],
  ])('keeps a reading with no account apart: %s', (_, other) => {
    const view = told([login(SAM, { ...running, ago: 3 })], [login({}, { ...other, ago: 1 })])
    expect(view.cards).toHaveLength(2)
    // The provider's name is enough beside a named one.
    expect(blocks(view).map(([email, apart]) => [email, apart])).toEqual([['sam@example.com', null], [null, null]])
  })

  it('takes days between two readings into account', () => {
    expect(told([login(SAM, { weekly: [80, 52 * H], ago: 30 * 60 })], [login({}, { weekly: [12, 52 * H] })]).cards).toHaveLength(1)
  })

  it('leaves a reading with no account on its own when it fits two logins', () => {
    const view = told([login(SAM, running)], [login({ email: 'alex@example.com' }, running)], [login({}, running)])
    expect(blocks(view).map(([email, apart]) => [email, apart])).toEqual([['alex@example.com', null], ['sam@example.com', null], [null, null]])
  })

  it('keeps two named accounts apart even when their numbers and resets are the same', () => {
    expect(told([login(SAM, running)], [login({ email: 'alex@example.com' }, running)]).cards.map((card) => card.email).sort()).toEqual(['alex@example.com', 'sam@example.com'])
  })

  it('takes the same email for the same login, unless the numbers or the organizations say otherwise', () => {
    // A proxy's sign-in has an email and no key; so does a login whose other computer gives no organization.
    expect(told([login(SAM, running)], [login({ email: 'SAM@example.com' }, running)]).cards).toHaveLength(1)
    // An untouched account has nothing to compare: the email is enough.
    expect(told([login(SAM, { fiveHour: [100], weekly: [100] })], [login({ email: SAM.email }, { fiveHour: [100], weekly: [100] })]).cards).toHaveLength(1)
    // One email with a plan of its own and a team's.
    const own = login({ email: SAM.email }, { fiveHour: [70, 3 * H], weekly: [90, 99 * H] })
    expect(told([login(SAM, running)], [own]).cards).toHaveLength(2)
    const orgs = told([login(SAM, running)], [login({ email: SAM.email, organization: 'Other Org' }, running)])
    expect(blocks(orgs).map(([, apart]) => apart).sort()).toEqual(['Example Labs', 'Other Org'])
  })

  it('names the computer, not an organization’s id, to tell two alike apart', () => {
    const team = (organization: string) => login({ email: SAM.email, organization }, running)
    expect(blocks(told([team('0f8fad5b-d9cb-469f-a165-70867728950e')], [team('7c9e6679-7425-40de-944b-e07fc1f90ae7')])).map(([, apart]) => apart).sort()).toEqual(['A', 'B'])
  })

  it('never puts two sign-ins of one provider on one computer together', () => {
    const { accounts: [account], ...rest } = login({ email: SAM.email }, { fiveHour: [100], weekly: [100] })
    expect(told([{ ...rest, accounts: [account, account] }]).cards).toHaveLength(2)
    // Two entries of one login on a computer are one: the command-line app and the one Mousse runs.
    expect(told([login({ email: SAM.email }, { ...running, provider: 'codex' }), { ...login({ email: SAM.email, organization: 'Example Labs' }, { ...running, provider: 'codex' }), id: 'codex-2' }]).cards).toHaveLength(1)
  })

  it('takes a budget with the same share left for the same key', () => {
    const key = (budgetLeft: number) => ({ id: 'openrouter', provider: 'openrouter', label: 'OpenRouter', state: 'shown', readAt: iso(-M), accounts: [], budgetLeft })
    expect(told([key(47)], [key(47)]).cards).toHaveLength(1)
    expect(told([key(47)], [key(12)]).cards.map((card) => [card.title, card.apart, card.budgetLeft])).toEqual([['OpenRouter', 'A', 47], ['OpenRouter', 'B', 12]])
  })
})

describe('what a login shows', () => {
  it('adds a window only another computer tells, while that reading is about as fresh', () => {
    const fable = windowOf('seven_day_fable', 'Weekly · Fable', [88, 52 * H])
    const at = (ago: number) => told([login(SAM, { fiveHour: [70, 3 * H] })], [login(SAM, { fiveHour: [75, 3 * H], more: [fable], ago })])
    expect(blocks(at(10))).toEqual([['sam@example.com', null, [70, 88]]])
    expect(blocks(at(120))).toEqual([['sam@example.com', null, [70]]])
  })

  it('says what could not be read, but not a login another computer tells', () => {
    const failed = (provider: string, account?: unknown) => ({ id: provider, provider, label: provider, state: 'read_failed', accounts: account ? [account] : [] })
    const view = told(
      [login(SAM, { weekly: [41, 52 * H] }), failed('codex'), { ...failed('openai'), state: 'no_info' }, { ...failed('claude'), state: 'no_info' }],
      [failed('claude-subscription', { ...SAM, limits: [], problem: 'read_failed' }), failed('codex'), { ...failed('antigravity'), state: 'reading' }],
    )
    expect(view).toMatchObject({ missing: ['Codex on A, B'], pending: ['Antigravity on B'], noLimits: ['OpenAI'], behind: true })
    expect(view.cards).toHaveLength(1)
  })

  it('names a provider only from its own table, never from an object’s built-in names', () => {
    expect(providerName('constructor')).toBe('Constructor')
    expect(providerName('toString', 'Label')).toBe('Label')
  })

  it('calls an account by its email up to the @, or the whole email when another of its provider starts the same', () => {
    const titles = (...emails: Array<[provider: string, email?: string]>) =>
      told(...emails.map(([provider, email]) => [login(email ? { email } : {}, { provider, weekly: [50] })])).cards.map((card) => card.title).sort()
    expect(titles(['claude', 'sam@example.com'], ['claude', 'alex@example.com'])).toEqual(['alex', 'sam'])
    expect(titles(['claude', 'sam@example.com'], ['claude', 'Sam@example.org'])).toEqual(['Sam@example.org', 'sam@example.com'])
    // Another provider has another logo.
    expect(titles(['claude', 'sam@example.com'], ['openai-codex', 'sam@example.org'])).toEqual(['sam', 'sam'])
    // No email: the provider's name, and an email that starts like it is told in full.
    expect(titles(['claude'], ['claude', 'claude@example.com'])).toEqual(['Claude', 'claude@example.com'])
  })

  it('words ages and the time to a reset in a few letters', () => {
    expect([10_000, 5 * M, 3 * H, 2 * D].map((ago) => agoWords(NOW - ago, NOW))).toEqual(['just now', '5m ago', '3h ago', '2d ago'])
    expect(agoWords(NOW - 9 * D, NOW)).toMatch(/^on /)
    expect([20_000, 21 * M, 59.8 * M, 3 * H + 20 * M, 3 * H + 40 * M, 17 * H, 23.6 * H, 5 * D + 4 * H].map(spanWords)).toEqual(['1m', '21m', '1h', '3h', '4h', '17h', '1d', '5d'])
  })
})

describe('the lines, by what can be used now', () => {
  const who = (name: string, fiveHour: number, weekly: number) => login({ email: `${name}@example.com` }, { fiveHour: [fiveHour, H], weekly: [weekly, 9 * H] })
  const claude = (own: Told, ...models: Array<[name: string, ...Window]>) =>
    login(SAM, { ...own, more: models.map(([name, ...window]) => windowOf(`seven_day_${name.toLowerCase()}`, `Weekly · ${name}`, window)) })

  it('groups by the lower limit: Ready over 25%, Low from 1%, Used up at 0%, most left first in each', () => {
    expect(lines(who('a', 26, 90), who('b', 100, 25), who('c', 1, 100), who('d', 100, 0), who('e', 0, 60), who('f', 80, 70), who('g', 12, 11))).toEqual([
      ['Ready', 'f: 80 | 70', 'a: 26 | 90'],
      ['Low', 'b: 100 | 25', 'g: 12 | 11', 'c: 1 | 100'],
      ['Used up', 'd: 100 | 0', 'e: 0 | 60'],
    ])
  })

  it('leaves out an empty group, and groups by the whole percent it shows', () => {
    expect(lines(who('a', 25.4, 90))).toEqual([['Low', 'a: 25 | 90']])
    expect(lines(who('a', 0.4, 90))).toEqual([['Used up', 'a: 0 | 90']])
  })

  it('gives each model with limits of its own a line', () => {
    const pool = (name: string, fiveHour: number, weekly: number) => [windowOf(`${name}:5h`, `${name} · 5-hour limit`, [fiveHour, H]), windowOf(`${name}:weekly`, `${name} · Weekly limit`, [weekly, D])]
    expect(lines(login({ email: 'jo@example.com' }, { provider: 'antigravity', more: [...pool('Gemini Models', 100, 0), ...pool('Claude and GPT models', 100, 39)] }))).toEqual([
      ['Ready', 'jo / Claude/GPT: 100 | 39'],
      ['Used up', 'jo / Gemini: 100 | 0'],
    ])
  })

  it('gives a model within the account’s week (Fable) a line only when it has less left, beside the account’s 5 hours', () => {
    const own: Told = { fiveHour: [70, H], weekly: [41, D] }
    expect(lines(claude(own, ['Fable', 41, D], ['Opus', 88, D]))).toEqual([['Ready', 'sam: 70 | 41']])
    expect(lines(claude(own, ['Fable', 0, D], ['Opus', 88, D]))).toEqual([['Ready', 'sam: 70 | 41'], ['Used up', 'sam / Fable: 70 | 0']])
    // The 5 hours count for it too.
    expect(lines(claude({ fiveHour: [3, H], weekly: [90, D] }, ['Fable', 60, D]))).toEqual([['Low', 'sam: 3 | 90', 'sam / Fable: 3 | 60']])
    // Nothing to be within: it is told.
    expect(lines(claude({ fiveHour: [70, H] }, ['Fable', 88, D]))).toEqual([['Ready', 'sam: 70 | ', 'sam / Fable: 70 | 88']])
  })

  it('puts every other window under 5h or Week by its length, with its name', () => {
    const only = (...more: unknown[]) => lines(login({ email: 'a@example.com' }, { more }))[0]
    const plain = (label: string, left: number) => windowOf(label, label, [left, D])
    expect(only(plain('Weekly', 62), plain('Monthly', 40))).toEqual(['Ready', 'a:  | 62, 40 Month'])
    expect(only(plain('Rolling', 88), plain('Weekly', 60), plain('Monthly', 22))).toEqual(['Low', 'a: 88 Rolling | 60, 22 Month'])
    expect(only(plain('Daily', 55))).toEqual(['Ready', 'a: 55 Day | '])
    expect(only(plain('3-hour limit', 55), plain('30-day limit', 70), plain('3-day limit', 60))).toEqual(['Ready', 'a: 55 3h | 70 Month, 60 3d'])
    expect(only(plain('Usage limit', 55))).toEqual(['Ready', 'a:  | 55 Usage'])
    expect(lines({ id: 'openrouter', provider: 'openrouter', label: 'OpenRouter', state: 'shown', accounts: [], budgetLeft: 12 })).toEqual([['Low', 'OpenRouter:  | 12 Budget']])
  })

  it('shows Claude’s extra usage without counting it as the account’s limit', () => {
    expect(lines(login(SAM, { fiveHour: [70, H], weekly: [41, D], more: [windowOf('extra_usage', 'Extra usage', [0])] }))).toEqual([['Ready', 'sam: 70 | 41, 0 Extra usage']])
  })

  it('does not count a limit that has reset since it was read; a line with no other is last in Ready', () => {
    expect(lines(login({ email: 'reset@example.com' }, { fiveHour: [2, -M], weekly: [0, -M] }), login({ email: 'half@example.com' }, { fiveHour: [2, -M], weekly: [12, D] }), who('a', 30, 30))).toEqual([
      ['Ready', 'a: 30 | 30', 'reset: – | –'],
      ['Low', 'half: – | 12'],
    ])
    expect(lines(claude({ fiveHour: [70, H], weekly: [41, D] }, ['Fable', 2, -M]))).toEqual([['Ready', 'sam: 70 | 41']])
  })
})

describe('reading the computers', () => {
  const claude = (fiveHour: number) => answer(login(SAM, { fiveHour: [fiveHour, 3 * H], weekly: [41, 52 * H] }))
  const left = (view: UsageView) => view.cards.map((card) => card.limits[0]!.left)
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

  it('asks again only when a reading is a minute old, on Refresh, or in a new session', async () => {
    const limits = limitsApi(() => claude(70))
    const store = new UsageStore(20)
    const read = (at: number, options: { key?: string; force?: boolean } = {}) => store.read([computer('A', { limits, key: options.key })], { force: options.force, now: () => NOW + at })
    await read(0)
    await read(USAGE_FRESH_MS / 2)
    expect(limits.read).toHaveBeenCalledTimes(1)
    await read(USAGE_FRESH_MS / 2, { force: true })
    await read(USAGE_FRESH_MS / 2, { key: 's2' })
    expect(limits.read).toHaveBeenCalledTimes(3)
    await read(2 * USAGE_FRESH_MS, { key: 's2' })
    expect(limits.read).toHaveBeenCalledTimes(4)
  })

  it('shows each computer as it answers, and does not wait for one that never does', async () => {
    const store = new UsageStore(20)
    const computers = [computer('A', { limits: limitsApi(() => claude(70)) }), computer('B', { limits: limitsApi(() => new Promise(() => undefined)) })]
    const changed = vi.fn(() => left(store.view(computers, NOW)))
    store.subscribe(changed)
    const view = await store.read(computers, { now: () => NOW })
    expect(changed).toHaveReturnedWith([70])
    expect(left(view)).toEqual([70])
    expect(view.missing).toEqual(['B'])
  })

  it('keeps the earlier numbers when an answer is late, fails or the link drops, and takes the late answer when it comes', async () => {
    let release: (value: unknown) => void = () => undefined
    const limits = limitsApi((call) => call === 1 ? claude(70) : call === 2 ? new NetError('route_unreachable', 'link lost') : new Promise((resolve) => { release = resolve }))
    const store = new UsageStore(20)
    const a = [computer('A', { limits })]
    await store.read(a, { now: () => NOW })
    expect(left(await store.read(a, { force: true, now: () => NOW }))).toEqual([70])
    expect(left(await store.read(a, { force: true, now: () => NOW }))).toEqual([70])
    release(claude(60))
    await settle()
    expect(left(store.view(a, NOW))).toEqual([60])
  })

  it('never lets an older request’s late answer replace a newer one’s', async () => {
    let release: (value: unknown) => void = () => undefined
    const limits = limitsApi((call) => (call === 1 ? new Promise((resolve) => { release = resolve }) : claude(70)))
    const store = new UsageStore(20)
    const a = [computer('A', { limits })]
    await store.read(a, { now: () => NOW })
    await store.read(a, { force: true, now: () => NOW })
    release(claude(10))
    await settle()
    expect(left(store.view(a, NOW))).toEqual([70])
  })

  it('forgets what a computer told once it refuses this phone, even late, or is removed', async () => {
    let refuse: () => void = () => undefined
    const limits = limitsApi((call) => (call === 1 ? claude(70) : new Promise((_, reject) => { refuse = () => reject(new UsageLimitsRefusedError()) })))
    const store = new UsageStore(20)
    const a = [computer('A', { limits })]
    await store.read(a, { now: () => NOW })
    expect(left(await store.read(a, { force: true, now: () => NOW }))).toEqual([70])
    refuse()
    await settle()
    expect(JSON.stringify(store.view(a, NOW))).not.toMatch(/sam@example|Example Labs/)
    expect(store.view(a, NOW).missing).toEqual(['A'])

    const b = [computer('B', { limits: limitsApi(() => claude(70)) })]
    await store.read(b, { now: () => NOW })
    expect(store.view([], NOW).cards).toEqual([])
    expect(store.view(b, NOW).cards).toEqual([])
  })

  it('shows numbers as they were through a quiet reconnect, and as offline only once the link is down for real', async () => {
    const store = new UsageStore(20)
    await store.read([computer('A', { limits: limitsApi(() => claude(70)) })], { now: () => NOW })
    expect(store.view([computer('A', 'connecting')], NOW + 5_000).cards[0]).toMatchObject({ offline: false, old: false })
    expect(store.view([computer('A', 'offline')], NOW + 5_000)).toMatchObject({ cards: [{ offline: true, old: true }], missing: [] })
  })
})

describe('Usage limits page', () => {
  const claude = (told_: Told = {}, account: Record<string, unknown> = SAM) => login(account, { fiveHour: [70, 3 * H + 20 * M], weekly: [18, 52 * H], ...told_ })
  const page = (computers: readonly UsageComputer[] | undefined, props: { error?: string; onRefresh?(): void } = {}) => <UsagePage computers={computers} onBack={() => undefined} {...props} />
  const settled = () => waitFor(() => expect(document.querySelector('.usage-page')).toHaveAttribute('aria-busy', 'false'))
  const on = (name: string, ...providers: unknown[]) => computer(name, { limits: limitsApi(() => answer(...providers)) })
  beforeEach(() => forgetUsage(new UsageStore(20)))

  it('draws an account as one line, its 5-hour limit beside its weekly one, and says all of it to a screen reader', async () => {
    render(page([on('Studio Mac', claude({ ago: 2 })), on('Build server', claude({ ago: 3 }, {}))]))
    const line = await screen.findByRole('group', { name: 'Claude, sam@example.com' })
    await settled()
    expect(line).toHaveTextContent(/^sam70%3h18%2d$/)
    expect(within(line).getByRole('meter', { name: 'Weekly limit' })).toHaveAttribute('aria-valuetext', expect.stringMatching(/^Weekly limit: 18 percent left, resets /))
    expect(within(line).getByRole('meter', { name: 'Weekly limit' })).toHaveAttribute('data-tone', 'tight')
    expect(screen.getAllByRole('region').map((group) => group.getAttribute('aria-label'))).toEqual(['Low'])
    // No plan, organization, age or computer: nothing here needs them.
    expect(document.querySelector('main')).toHaveTextContent(/^Usage limitsLow5hWeeksam70%3h18%2d$/)
  })

  it('names the columns once, on the first group’s line, and gives no time to a limit that is full', async () => {
    render(page([on('Studio Mac', claude({ fiveHour: [100, 5 * H], weekly: [60, D] }), claude({ provider: 'codex' }))]))
    expect((await screen.findByRole('region', { name: 'Ready' }))).toHaveTextContent(/^Ready5hWeeksam100%60%1d$/)
    expect(screen.getByRole('region', { name: 'Low' })).toHaveTextContent(/^Lowsam70%3h18%2d$/)
  })

  it('says how old the numbers of an offline computer are, and names it once', async () => {
    const computers = [on('Studio Mac', claude(), claude({ provider: 'codex' }))]
    const { rerender } = render(page(computers))
    await settled()
    vi.setSystemTime(NOW + 3 * H)
    rerender(page([computer('Studio Mac', 'offline')]))
    expect(await screen.findByText('Studio Mac is offline.')).toBeInTheDocument()
    expect(screen.getAllByText('3h ago')).toHaveLength(2)
    expect(screen.getByRole('group', { name: 'Claude, sam@example.com, read 3h ago on Studio Mac' })).toBeInTheDocument()
  })

  it('asks again soon when a computer answers with old numbers, and says their age only if they stay old', async () => {
    vi.useRealTimers()
    vi.useFakeTimers({ now: NOW })
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    let limits = limitsApi((call) => answer(claude({ ago: call === 1 ? 180 : 0 })))
    const { unmount } = render(page([computer('Studio Mac', { limits })]))
    await wait(50)
    // Nothing is said of the old numbers while newer ones are on their way.
    expect(screen.getByRole('group', { name: 'Claude, sam@example.com' })).toBeInTheDocument()
    expect(screen.queryByText(/ago/)).toBeNull()
    await wait(5_000)
    expect(limits.read).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(/ago|now/)).toBeNull()
    unmount()

    forgetUsage(new UsageStore(20))
    limits = limitsApi(() => answer(claude({ ago: 180 })))
    render(page([computer('Studio Mac', { limits })]))
    await wait(20_000)
    expect(limits.read).toHaveBeenCalledTimes(3)
    expect(screen.getByText('3h ago')).toBeInTheDocument()
  })

  it('shows a limit that has reset since it was read as unknown', async () => {
    render(page([on('Studio Mac', claude({ fiveHour: [2, -M] }))]))
    const meter = await screen.findByRole('meter', { name: '5-hour limit' })
    expect(meter).toHaveAttribute('aria-valuetext', '5-hour limit: reset since it was read')
    expect(meter).toHaveTextContent(/^–reset$/)
  })

  it('reads again on Refresh', async () => {
    const limits = limitsApi((call) => answer(claude({ fiveHour: [call === 1 ? 70 : 55, 3 * H] })))
    const onRefresh = vi.fn()
    render(page([computer('Studio Mac', { limits })], { onRefresh }))
    await settled()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await screen.findByText('55%')).toBeInTheDocument()
    expect(onRefresh).toHaveBeenCalledOnce()
  })

  it('always says why there is nothing to show', async () => {
    const hanging = computer('B', { limits: limitsApi(() => new Promise(() => undefined)) })
    const cases: Array<[readonly UsageComputer[] | undefined, string, string?]> = [
      [[], 'No computers yet'],
      [[computer('A', 'offline')], 'Your computers are offline'],
      [[on('A')], 'No limits to show'],
      [[on('A', { ...login({}), state: 'no_info', accounts: [] })], 'No limits to show', 'No limits reported by Claude.'],
      [[on('A', { ...login({}), state: 'read_failed', accounts: [] }), hanging], 'Couldn’t read your limits', 'Couldn’t read Claude on A; B.'],
    ]
    for (const [computers, title, note] of cases) {
      forgetUsage(new UsageStore(20))
      const { unmount } = render(page(computers))
      expect(await screen.findByRole('heading', { name: title })).toBeInTheDocument()
      if (note) expect(screen.getByText(note)).toBeInTheDocument()
      unmount()
    }
    // Not known yet: it is loading, or says why not.
    const { rerender } = render(page(undefined))
    await act(async () => undefined)
    expect(screen.getByRole('status', { name: 'Reading your limits' })).toBeInTheDocument()
    rerender(page([computer('A', 'connecting')]))
    expect(screen.getByRole('status', { name: 'Reading your limits' })).toBeInTheDocument()
    rerender(page(undefined, { error: 'No network.' }))
    expect(await screen.findByText('No network.')).toBeInTheDocument()
  })

  it('opens from the gauge beside Settings, and Back returns to the list', async () => {
    vi.useRealTimers()
    installMatchMedia()
    renderApp({ signedIn: true, usageDemo: true })
    const gauge = await screen.findByRole('button', { name: 'Usage limits' })
    expect(gauge.nextElementSibling).toBe(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(gauge)
    // The demo's computers read five accounts; one reading of the Claude and one of a ChatGPT account name nobody.
    const drawn = () => screen.getAllByRole('region').map((group) => [group.getAttribute('aria-label'), ...within(group).getAllByRole('group').map((line) => line.getAttribute('aria-label')!.replace(/, read .*/, ''))])
    const sam = 'Claude, sam.rivera.longer-name@example-research-labs.com'
    await waitFor(() => expect(drawn()).toEqual([
      ['Ready', 'xAI', 'Antigravity, jo.park@example.com, Claude/GPT', sam],
      ['Low', 'ChatGPT, dev@example.com', `${sam}, Fable`, 'Antigravity, jo.park@example.com, Gemini'],
      ['Used up', 'ChatGPT, alex@example.com'],
    ]))
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByRole('tab', { name: 'Threads' })).toBeInTheDocument()
  })
})
