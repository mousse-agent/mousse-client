import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { BotUsageRefusedError, parseModels, parseTalkUsage, SessionBots, talkUsageOf, type BotModelsRead, type BotTalkUsage, type ComputerBots, type ListBot } from '../../src/connection/bots'
import { NetError } from '../../src/net/errors'
import type { StreamRecord } from '../../src/net/session'
import { BotPage, type BotPageTab } from '../../src/ui/bots/BotPage'
import { runsOnRows } from '../../src/ui/bots/BotRunsOn'
import { FakeBots } from '../../src/ui/dev/fakeBots'
import { forgetUsage, UsageTab } from '../../src/ui/usage/UsageTab'
import { agoWords, botSource, untilWords, usageView, UsageStore, USAGE_BOTS_PER_COMPUTER, USAGE_FRESH_MS, type LimitSource, type UsageComputer, type UsageReading } from '../../src/ui/usage/usage'
import { snapshotBodies } from '../connection/helpers'

afterEach(() => {
  cleanup()
  forgetUsage()
  vi.useRealTimers()
})

const bot = (overrides: Partial<ListBot> = {}): ListBot => ({
  id: 'bot-1', name: 'Pip', description: '', look: { colour: 'teal', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z', ...overrides,
})

const recordsOf = (subject: string, value: unknown) =>
  snapshotBodies(subject, value).map(({ type, body }) => ({ envelope: { type, body } }) as unknown as StreamRecord)

const refusal = (reason: string) => new NetError('forbidden', 'refused', { reason })

describe('bots.model.get', () => {
  const providers = [{ id: 'claude', instanceId: 'cc', label: 'Claude', models: [{ id: 'claude-opus', label: 'Opus 5.5' }, { id: 'claude-haiku', label: 'Haiku 5.5' }] }]

  it('names picked rows by the picker label, its entry and effort; an unpicked row says the row it runs on', () => {
    const read = parseModels({
      model: 'claude-opus',
      providers,
      slots: { talk: { instanceId: 'cc', model: 'claude-opus', effort: 'high' }, light: { instanceId: 'cc', model: 'claude-haiku' }, medium: null, hard: null },
      images: { today: 2.4, perDay: 20, perTurn: 4 },
    })
    expect(read).toEqual({
      rows: [
        { level: 'Talk', model: 'Opus 5.5', detail: 'Claude · high' },
        { level: 'Light work', model: 'Haiku 5.5', detail: 'Claude' },
        // Unpicked rows borrow the first picked row in Medium, Talk, Light, Hard order (desktop pickSourceOf).
        { level: 'Medium work', model: 'Opus 5.5', detail: 'Same as Talk' },
        { level: 'Hard work', model: 'Opus 5.5', detail: 'Same as Talk' },
      ],
      images: { today: 2, perDay: 20 },
      // What Runs on offers to pick from on the phone, and the rows' picks.
      choices: {
        entries: [{ instanceId: 'cc', providerId: 'claude', label: 'Claude', models: [{ id: 'claude-opus', label: 'Opus 5.5', efforts: [] }, { id: 'claude-haiku', label: 'Haiku 5.5', efforts: [] }] }],
        slots: { talk: { instanceId: 'cc', model: 'claude-opus', effort: 'high' }, light: { instanceId: 'cc', model: 'claude-haiku' }, medium: null, hard: null },
      },
    })
  })

  it('reads an unconfigured bot by its models by name, and says Mousse chooses where nothing is picked', () => {
    expect(parseModels({ model: 'opus', slots: { talk: null, light: null, medium: null, hard: null }, named: { talk: 'opus' }, providers })).toMatchObject({
      rows: [
        { level: 'Talk', model: 'opus', detail: 'Chosen before picks' },
        { level: 'Light work', detail: 'Mousse chooses' },
        { level: 'Medium work', detail: 'Mousse chooses' },
        { level: 'Hard work', detail: 'Mousse chooses' },
      ],
    })
    // Without an entry to pick on (an entry id and a model), the phone offers no picker.
    expect(parseModels({ slots: { talk: null, light: null, medium: null, hard: null }, providers: [{ id: 'x', label: 'X', models: [{ id: 'm' }] }] })).not.toHaveProperty('choices')
  })

  it('reads an older computer’s single model and refuses what is not an answer', () => {
    expect(parseModels({ model: 'opus', models: [] })).toEqual({ rows: [{ level: 'Talk', model: 'opus' }] })
    expect(parseModels('nope')).toBeUndefined()
  })

  it('says Full access is needed only for bots_full_needed; any other refusal fails', async () => {
    const refuse = (reason: string) => new SessionBots(async () => { throw refusal(reason) })
    await expect(refuse('bots_full_needed').models('b')).resolves.toEqual({ needsFull: true })
    await expect(refuse('bots_off').models('b')).rejects.toBeInstanceOf(Error)
    const rpc = vi.fn(async () => ({ slots: { talk: { instanceId: 'x', model: 'm' } } }))
    await expect(new SessionBots(rpc).models('b')).resolves.toEqual({ rows: [{ level: 'Talk', model: 'm' }] })
    expect(rpc).toHaveBeenCalledWith('bots.model.get', { botId: 'b' })
  })

  it('saves picks with bots.model.setSlots, sending only the entry, the model and its level', async () => {
    const rpc = vi.fn(async (_method: string, _params?: unknown, _options?: unknown) => ({ bot: { id: 'b', name: 'Pip', createdAt: '2026-11-01T00:00:00.000Z', look: {}, state: 'idle', stateText: '' } }))
    const saved = await new SessionBots(rpc).setModelSlots('b', { talk: { instanceId: 'cc', model: 'claude-opus', effort: 'high', credential: 'api_key' } as never, light: { instanceId: 'cc', model: 'claude-haiku' } })
    expect(saved.id).toBe('b')
    expect(rpc).toHaveBeenCalledWith('bots.model.setSlots', {
      botId: 'b',
      slots: { talk: { instanceId: 'cc', model: 'claude-opus', effort: 'high' }, light: { instanceId: 'cc', model: 'claude-haiku' } },
    }, expect.objectContaining({ idem: expect.any(String) }))
    // A phone below Full access is told what to change on the computer.
    await expect(new SessionBots(async () => { throw refusal('bots_full_needed') }).setModelSlots('b', { talk: { instanceId: 'cc', model: 'm' } }))
      .rejects.toThrow('Give this phone Full access to bots on the computer to change this.')
  })
})

describe('talk.usage', () => {
  const at = (text: string) => Date.parse(text)

  it('reads limits, moves a pooled limit along its steps and drops odd rows', () => {
    const usage = parseTalkUsage({
      state: 'shown', provider: 'claude', readAt: '2026-12-01T11:58:00Z', budgetLeft: 140,
      limits: [
        { label: '5-hour', left: 72.4, resetsAt: '2026-12-01T15:40:00Z' },
        { label: 'Weekly', left: 10, steps: [{ at: '2026-12-01T11:00:00Z', left: 40, resetsAt: '2026-12-08T00:00:00Z' }, { at: '2026-12-02T09:00:00Z', left: 80 }] },
        { label: 'Broken', left: 'lots' },
        { left: 5 },
      ],
    }, at('2026-12-01T12:00:00Z'))
    expect(usage).toEqual({
      state: 'shown', provider: 'claude', readAt: at('2026-12-01T11:58:00Z'), budgetLeft: 100,
      limits: [{ label: '5-hour', left: 72.4, resetsAt: at('2026-12-01T15:40:00Z') }, { label: 'Weekly', left: 40, resetsAt: at('2026-12-02T09:00:00Z') }],
    })
    expect(parseTalkUsage({ state: 'mystery' })).toBeUndefined()
  })

  it('opens the bot chat stream, reads its snapshot once and never subscribes', async () => {
    const subject = 'mousse:bot:b1'
    const snapshotValue = { kind: 'mousse.bot', version: 1, bot: { id: 'b1', talk: { usage: { state: 'shown', provider: 'codex', limits: [{ label: 'Weekly', left: 30 }] }, rows: 'r1' } }, page: { messages: [] } }
    const records = snapshotBodies(subject, snapshotValue).map(({ type, body }) => ({ envelope: { type, body } }) as unknown as StreamRecord)
    const rpc = vi.fn(async () => ({ descriptor: { id: 'stream-1' }, subject, head: { epoch: 1, seq: 4 } }))
    const snapshot = vi.fn(async () => ({ records, target: { epoch: 1, seq: 4 } }))
    await expect(new SessionBots(rpc, undefined, snapshot as never).talkUsage('b1')).resolves.toEqual({ state: 'shown', provider: 'codex', limits: [{ label: 'Weekly', left: 30 }] })
    expect(rpc).toHaveBeenCalledWith('bridge.bot.open', { botId: 'b1' })
    expect(snapshot).toHaveBeenCalledWith('stream-1')
  })

  it('throws a refusal when the computer refuses the bot, and tells nothing when it sends no usage', async () => {
    const snapshot = vi.fn()
    await expect(new SessionBots(async () => { throw refusal('bots_off') }, undefined, snapshot).talkUsage('b')).rejects.toBeInstanceOf(BotUsageRefusedError)
    await expect(new SessionBots(async () => { throw new NetError('stream_unknown', 'gone') }, undefined, snapshot).talkUsage('b')).rejects.toBeInstanceOf(BotUsageRefusedError)
    await expect(new SessionBots(async () => { throw new NetError('not_found', 'old') }, undefined, snapshot).talkUsage('b')).resolves.toBeUndefined()
    expect(snapshot).not.toHaveBeenCalled()
    const records = recordsOf('mousse:bot:b', { kind: 'mousse.bot', bot: { id: 'b' } })
    await expect(new SessionBots(async () => ({ descriptor: { id: 's' }, subject: 'mousse:bot:b' }), undefined, async () => ({ records, target: { epoch: 1, seq: 1 } })).talkUsage('b')).resolves.toBeUndefined()
    // A session without stream reads asks nothing.
    const rpc = vi.fn()
    await expect(new SessionBots(rpc).talkUsage('b')).resolves.toBeUndefined()
    expect(rpc).not.toHaveBeenCalled()
  })

  it('brings the snapshot up to date with the bot’s bots.changed events after it', () => {
    const subject = 'mousse:bot:b1'
    const event = (type: string, data: unknown) => ({ envelope: { type: 'thread.event', body: { threadId: subject, type, data } } })
    const records = [
      event('bots.changed', { botId: 'b1', bot: { talk: { usage: { state: 'shown', provider: 'old', limits: [] } } } }),
      ...recordsOf(subject, { kind: 'mousse.bot', bot: { id: 'b1', talk: { usage: { state: 'reading' } } } }),
      event('bots.changed', { botId: 'b1', bot: { id: 'b1', talk: { usage: { state: 'shown', provider: 'codex', limits: [{ label: 'Weekly', left: 30 }] } } } }),
      event('bots.changed', { botId: 'other', bot: { talk: { usage: { state: 'read_failed' } } } }),
      event('bots.message', { botId: 'b1', message: {} }),
    ]
    expect(talkUsageOf(records, subject, 'b1')).toEqual({ state: 'shown', provider: 'codex', limits: [{ label: 'Weekly', left: 30 }] })
    // An event before any complete snapshot tells nothing.
    expect(talkUsageOf(records.slice(0, 1), subject, 'b1')).toBeUndefined()
  })

  it('reads a usage still being read again, a bounded number of times', async () => {
    const subject = 'mousse:bot:b1'
    const pending = recordsOf(subject, { kind: 'mousse.bot', bot: { id: 'b1', talk: { usage: { state: 'reading' } } } })
    const done = recordsOf(subject, { kind: 'mousse.bot', bot: { id: 'b1', talk: { usage: { state: 'shown', provider: 'codex', limits: [] } } } })
    const rpc = async () => ({ descriptor: { id: 's' }, subject })
    const answers = [pending, pending, done]
    const snapshot = vi.fn(async () => ({ records: answers.shift()!, target: { epoch: 1, seq: 1 } }))
    const bots = new SessionBots(rpc, undefined, snapshot as never)
    bots.usageRetryMs = [1, 1]
    await expect(bots.talkUsage('b1')).resolves.toMatchObject({ state: 'shown', provider: 'codex' })
    expect(snapshot).toHaveBeenCalledTimes(3)
    const stuck = new SessionBots(rpc, undefined, (async () => ({ records: pending, target: { epoch: 1, seq: 1 } })) as never)
    stuck.usageRetryMs = [1, 1]
    await expect(stuck.talkUsage('b1')).resolves.toEqual({ state: 'reading', limits: [] })
  })
})

describe('usage across computers, through bots (a computer from before usage.limits)', () => {
  const usage = (provider: string, lefts: number[], readAt = 0): BotTalkUsage => ({ state: 'shown', provider, readAt, limits: lefts.map((left, index) => ({ label: `L${index}`, left })) })
  const reading = (nodeId: string, value: BotTalkUsage, bot = 'Pip'): UsageReading => ({ nodeId, computer: nodeId.toUpperCase(), bot, usage: value, fetchedAt: 0 })
  const sources = (readings: UsageReading[]): LimitSource[] => readings.flatMap((entry): LimitSource[] => { const source = botSource(entry); return source ? [source] : (entry.usage.state === 'reading' ? [{ nodeId: entry.nodeId, computer: entry.computer, slot: '', provider: '', state: 'reading' as const, account: { limits: [] }, fetchedAt: 0 }] : []) })
  const botsOf = (count: number, from = 0) => Array.from({ length: count }, (_, index) => ({ id: `b${index + from}`, name: `Bot ${index + from}` }))
  const computer = (nodeId: string, api: ComputerBots | undefined, bots: Array<{ id: string; name: string }>, key = 's1'): UsageComputer =>
    ({ nodeId, name: nodeId.toUpperCase(), bots, ...(api ? { session: { key, api } } : { away: true }) })

  it('keeps each computer’s bot reading apart (it names no account), sorts tightest first and says who told nothing', () => {
    const view = usageView(sources([
      reading('a', usage('claude', [70, 50], 1)),
      reading('b', usage('claude', [90], 5)),
      reading('a', usage('codex', [12])),
      reading('c', { state: 'no_model', limits: [] }),
      reading('d', { state: 'reading', limits: [] }),
    ]), new Map([['a', 'A'], ['b', 'B'], ['c', 'C'], ['d', 'D']]), 9)
    expect(view.cards.map((card) => [card.name, card.tightest?.left, card.email, card.devices.map((d) => `${d.nodeId}:${d.via}`)])).toEqual([
      ['Codex', 12, undefined, ['a:Pip']],
      ['Claude', 50, undefined, ['a:Pip']],
      ['Claude', 90, undefined, ['b:Pip']],
    ])
    expect(view.silent).toEqual(['C'])
    expect(view.pending).toEqual(['D'])
  })

  it('reads a stable set of at most six bots per computer and skips one that fails or never answers', async () => {
    const talkUsage = vi.fn(async (id: string) => {
      if (id === 'b1') throw new Error('offline')
      if (id === 'b2') return new Promise<BotTalkUsage>(() => undefined)
      return usage('claude', [Number(id.slice(1))])
    })
    const api = { talkUsage } as unknown as ComputerBots
    const store = new UsageStore(20)
    const view = await store.read([computer('a', api, botsOf(9))], { now: () => 1 })
    expect(talkUsage).toHaveBeenCalledTimes(USAGE_BOTS_PER_COMPUTER)
    expect(view.cards).toHaveLength(1)
    expect(view.cards[0]!.devices).toHaveLength(1)
    // The list's order changes and new bots appear: the same six are read, not others.
    talkUsage.mockClear()
    await store.read([computer('a', api, [...botsOf(3, 9), ...botsOf(9)].reverse())], { force: true, now: () => 2 })
    expect(talkUsage.mock.calls.map(([id]) => id).sort()).toEqual(['b0', 'b1', 'b2', 'b3', 'b4', 'b5'])
  })

  it('does not read a fresh reading again unless Refresh asks, or the session changed', async () => {
    const talkUsage = vi.fn(async () => usage('claude', [50]))
    const api = { talkUsage } as unknown as ComputerBots
    const store = new UsageStore(20)
    let now = 1_000
    await store.read([computer('a', api, botsOf(2))], { now: () => now })
    now += USAGE_FRESH_MS / 2
    await store.read([computer('a', api, botsOf(2))], { now: () => now })
    expect(talkUsage).toHaveBeenCalledTimes(2)
    await store.read([computer('a', api, botsOf(2), 's2')], { now: () => now })
    expect(talkUsage).toHaveBeenCalledTimes(4)
    await store.read([computer('a', api, botsOf(2), 's2')], { force: true, now: () => now })
    expect(talkUsage).toHaveBeenCalledTimes(6)
    now += USAGE_FRESH_MS
    await store.read([computer('a', api, botsOf(2), 's2')], { now: () => now })
    expect(talkUsage).toHaveBeenCalledTimes(8)
  })

  it('keeps an offline computer’s readings with their age; drops them on removal, stopped sharing or a refusal', async () => {
    const api = { talkUsage: async () => usage('claude', [50]) } as unknown as ComputerBots
    const store = new UsageStore(20)
    await store.read([computer('a', api, botsOf(1)), computer('b', api, botsOf(1)), computer('c', api, botsOf(1))], { now: () => 5 })
    // A goes offline, B is removed, C stops sharing its bots.
    const view = await store.read([computer('a', undefined, []), computer('c', api, [])], { now: () => 9 })
    expect(view.cards.flatMap((card) => card.devices.map((d) => [d.nodeId, d.offline]))).toEqual([['a', true]])
    expect(view.cards[0]!.offline).toBe(true)
    expect(view.silent).toEqual(['C'])
    // B comes back: nothing of its old readings is left.
    const back = await store.read([computer('a', undefined, []), computer('b', undefined, [])], { now: () => 10 })
    expect(back.cards.flatMap((card) => card.devices.map((d) => d.nodeId))).toEqual(['a'])
    // A reconnects and refuses its bot: its reading goes.
    const refused = { talkUsage: async () => { throw new BotUsageRefusedError('b0') } } as unknown as ComputerBots
    const lost = await store.read([computer('a', refused, botsOf(1), 's9')], { now: () => 11 })
    expect(lost.cards).toEqual([])
  })

  it('shows each card with spoken percentages, the computer and bot it came through and the computers that told nothing', async () => {
    const fake = new FakeBots(() => undefined)
    const computers = [
      computer('studio', fake, fake.list().map((entry) => ({ id: entry.id, name: entry.name }))),
      computer('old', {} as ComputerBots, [{ id: 'x', name: 'X' }]),
    ].map((row) => (row.nodeId === 'studio' ? { ...row, name: 'Studio Mac' } : { ...row, name: 'Old PC' }))
    render(<UsageTab account="acc-1" computers={computers} refresh={0} />)
    const chatgpt = await screen.findByRole('article', { name: 'ChatGPT' })
    const claude = screen.getByRole('article', { name: 'Claude' })
    // Tightest first.
    expect(chatgpt.compareDocumentPosition(claude) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const meter = within(chatgpt).getByRole('meter', { name: '5-hour' })
    expect(meter).toHaveAttribute('aria-valuenow', '18')
    expect(meter.getAttribute('aria-valuetext')).toMatch(/^5-hour: 18 percent left, resets in 1 h 30 min$/)
    // A bot's reading names no account; its line says the computer and bot once, then the reading's age.
    expect(within(claude).getByText('Account not named by the provider')).toBeInTheDocument()
    expect(within(claude).getByText(/^Studio Mac via Juno/)).toHaveTextContent(/^Studio Mac via Juno · read (just now|1m ago)$/)
    expect(screen.getByText('Nothing from Old PC')).toBeInTheDocument()
    // The panel takes keyboard focus.
    expect(screen.getByRole('region', { name: 'Usage left' })).toHaveAttribute('tabindex', '0')
  })

  it('draws the least left in its tone, limit rows, a budget, a stale reading and a failed read', async () => {
    const now = Date.now()
    const api = (value: BotTalkUsage) => ({ talkUsage: async () => value }) as unknown as ComputerBots
    const claude: BotTalkUsage = {
      state: 'shown', provider: 'claude', readAt: now - 5 * 60_000,
      limits: [{ label: '5-hour', left: 8, resetsAt: now + 40 * 60_000 + 30_000 }, { label: 'Weekly', left: 60 }],
      budgetLeft: 30,
    }
    render(<UsageTab account="acc-1" refresh={0} computers={[
      computer('a', api(claude), botsOf(1)),
      computer('b', api({ ...claude, readAt: now - 3 * 60 * 60_000, limits: [{ label: 'Weekly', left: 20 }] }), botsOf(1)),
      computer('c', api({ state: 'read_failed', provider: 'codex', limits: [] }), botsOf(1)),
    ]} />)
    const [first, second] = await screen.findAllByRole('article', { name: 'Claude' })
    expect(within(first!).getByText('8% left', { selector: '.usage-card__tightest' })).toHaveAttribute('data-tone', 'low')
    expect(within(first!).getByText('· resets in 40m')).toBeInTheDocument()
    expect(within(first!).getByRole('meter', { name: 'Budget' })).toHaveAttribute('aria-valuenow', '30')
    expect(within(first!).getByText(/^A via Bot 0/)).toHaveTextContent('A via Bot 0 · read 5m ago')
    // Three hours old: its age is marked.
    expect(within(second!).getByText(/^B via Bot 0/).closest('.usage-devices')).toHaveAttribute('data-stale', 'true')
    expect(screen.getByText('Couldn’t read: Codex (C)')).toBeInTheDocument()
  })

  it('shows placeholder rows while reading, then the empty state', async () => {
    let answer: (value: BotTalkUsage) => void = () => undefined
    const api = { talkUsage: () => new Promise<BotTalkUsage>((resolve) => { answer = resolve }) } as unknown as ComputerBots
    render(<UsageTab account="acc-1" computers={[computer('a', api, botsOf(1))]} refresh={0} />)
    expect(screen.getByRole('status', { name: 'Reading usage' })).toBeInTheDocument()
    await act(async () => answer({ state: 'no_model', limits: [] }))
    expect(await screen.findByRole('heading', { name: 'No usage to show yet' })).toBeInTheDocument()
    expect(screen.queryByRole('status', { name: 'Reading usage' })).toBeNull()
  })

  it('words resets and ages as the native app does', () => {
    const now = Date.UTC(2026, 11, 1, 12)
    expect(untilWords(now + 30_000, now)).toBe('now')
    expect(untilWords(now + 40 * 60_000, now)).toBe('in 40m')
    expect(untilWords(now + 3 * 60 * 60_000 + 20 * 60_000, now)).toBe('in 3h 20m')
    expect(untilWords(now + 3 * 60 * 60_000 + 3 * 60_000, now)).toBe('in 3h')
    expect(untilWords(now + 7 * 60 * 60_000 + 20 * 60_000, now)).toBe('in 7h')
    expect(untilWords(now + 2 * 24 * 60 * 60_000, now)).toMatch(/^\S+ \d\d:\d\d$/)
    expect(agoWords(now - 10_000, now)).toBe('just now')
    expect(agoWords(now - 5 * 60_000, now)).toBe('5m ago')
    expect(agoWords(now - 3 * 60 * 60_000, now)).toBe('3h ago')
    expect(agoWords(now - 2 * 24 * 60 * 60_000, now)).toBe('2d ago')
    expect(agoWords(now - 9 * 24 * 60 * 60_000, now)).toMatch(/^on /)
  })

  it('keeps one reading per provider of a computer’s bots: the newer, and on a tie the one with limits', async () => {
    const byBot: Record<string, BotTalkUsage> = {
      b0: usage('claude', [5], 100),
      b1: { state: 'shown', provider: 'claude', readAt: 200, limits: [] },
    }
    const api = { talkUsage: async (id: string) => byBot[id] } as unknown as ComputerBots
    const view = await new UsageStore(20).read([computer('a', api, botsOf(2))], { now: () => 300 })
    // The newer reading has no numbers, so the computer's Claude shows nothing to draw: it reads as a failure, not a card.
    expect(view.cards.map((card) => card.devices.map((d) => d.via))).toEqual([])
    byBot.b1 = usage('claude', [9], 100)
    const tie = await new UsageStore(20).read([computer('a', api, botsOf(2))], { now: () => 300 })
    expect(tie.cards).toHaveLength(1)
  })

  it('never shows one account’s readings to another account', async () => {
    const fake = new FakeBots(() => undefined)
    const studio = computer('studio', fake, fake.list().map((entry) => ({ id: entry.id, name: entry.name })))
    const { rerender } = render(<UsageTab account="acc-1" computers={[studio]} refresh={0} />)
    await screen.findByRole('article', { name: 'Claude' })
    rerender(<UsageTab account="acc-2" computers={[computer('studio', undefined, [])]} refresh={0} />)
    await vi.waitFor(() => expect(screen.queryByRole('article', { name: 'Claude' })).toBeNull())
  })

  it('says which computers are still reading, with a way to check again', async () => {
    const api = { talkUsage: async () => ({ state: 'reading', limits: [] }) } as unknown as ComputerBots
    const onRefresh = vi.fn()
    render(<UsageTab account="acc-1" computers={[computer('a', api, botsOf(1))]} refresh={0} onRefresh={onRefresh} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Check again' }))
    expect(screen.getByText(/Still reading on A/)).toBeInTheDocument()
    expect(onRefresh).toHaveBeenCalled()
  })
})


describe('Bot page → Models and usage', () => {
  const page = (bots: ComputerBots, id: string, tab: BotPageTab = 'models') =>
    render(<BotPage bot={bot({ id })} bots={bots} tab={tab} live onTab={vi.fn()} onClose={vi.fn()} onError={vi.fn()} onStopWork={vi.fn()} onOpenMemory={vi.fn()} />)

  it('shows each row’s model and effort, today’s pictures and the provider’s limits', async () => {
    page(new FakeBots(() => undefined), 'bot-release')
    expect(await screen.findByRole('button', { name: 'Talk, Opus 5.5 · High' })).toBeInTheDocument()
    // The work levels differ, so each shows apart; an unpicked one says the row it runs on.
    expect(screen.getByRole('button', { name: 'Light work, Haiku 5.5' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Medium work, Same as Talk' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Hard work, Opus 5.5 · Max' })).toBeInTheDocument()
    expect(screen.getByText('3 of 20')).toBeInTheDocument()
    expect(within(await screen.findByTestId('bot-about-limits')).getByRole('meter', { name: 'Weekly' })).toHaveAttribute('aria-valuenow', '41')
  })

  it('changes a row’s model and effort from the phone', async () => {
    const fake = new FakeBots(() => undefined)
    const setModelSlots = vi.spyOn(fake, 'setModelSlots')
    page(fake, 'bot-release')
    // A model without reasoning levels is saved at once.
    fireEvent.click(await screen.findByRole('button', { name: 'Talk, Opus 5.5 · High' }))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Talk model' })).getByRole('menuitemradio', { name: /Haiku 5\.5/ }))
    await waitFor(() => expect(setModelSlots).toHaveBeenCalledWith('bot-release', { talk: { instanceId: 'claude-cli', model: 'claude-haiku-5-5' } }))
    expect(await screen.findByRole('button', { name: 'Talk, Haiku 5.5' })).toBeInTheDocument()
    // One with levels asks for the level next, the model's default marked.
    fireEvent.click(screen.getByRole('button', { name: 'Light work, Haiku 5.5' }))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Light work model' })).getByRole('menuitemradio', { name: /Opus 5\.5/ }))
    const levels = screen.getByRole('menu', { name: 'Effort' })
    // The levels take the models' place in the same sheet, fading in as the desktop picker's list does.
    expect(screen.queryByRole('menu', { name: 'Light work model' })).not.toBeInTheDocument()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(levels).toHaveClass('is-switched')
    expect(within(levels).getByRole('menuitemradio', { name: /High/ })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(within(levels).getByRole('menuitemradio', { name: /Low/ }))
    await waitFor(() => expect(setModelSlots).toHaveBeenLastCalledWith('bot-release', { light: { instanceId: 'claude-cli', model: 'claude-opus-5-5', effort: 'low' } }))
  })

  it('shows Work as one row while the work levels share a pick, and saves all three together', () => {
    const pick = { instanceId: 'cc', model: 'm' }
    expect(runsOnRows({ talk: pick, light: pick, medium: { ...pick }, hard: pick }).map((row) => [row.label, row.slots])).toEqual([['Talk', ['talk']], ['Work', ['light', 'medium', 'hard']]])
    expect(runsOnRows({ talk: pick, light: null, medium: pick, hard: pick }).map((row) => row.label)).toEqual(['Talk', 'Light work', 'Medium work', 'Hard work'])
  })

  it('puts a refused pick back and says why', async () => {
    const fake = new FakeBots(() => undefined)
    vi.spyOn(fake, 'setModelSlots').mockRejectedValue(new Error('That model is no longer offered.'))
    page(fake, 'bot-release')
    fireEvent.click(await screen.findByRole('button', { name: 'Talk, Opus 5.5 · High' }))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Talk model' })).getByRole('menuitemradio', { name: /Haiku 5\.5/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('That model is no longer offered.')
    expect(screen.getByRole('button', { name: 'Talk, Opus 5.5 · High' })).toBeInTheDocument()
  })

  it('says Full access is needed below Full, and leaves out what the computer can’t say', async () => {
    const { unmount } = page(new FakeBots(() => undefined), 'bot-inbox')
    expect(await screen.findByText(/Full access on the computer to see and change its models/)).toBeInTheDocument()
    unmount()
    page(Object.assign(new FakeBots(() => undefined), { models: undefined, talkUsage: undefined }), 'bot-release')
    await screen.findByRole('tabpanel')
    expect(screen.queryByRole('region', { name: 'Runs on' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: /^Usage left/ })).not.toBeInTheDocument()
  })

  it('never shows one bot’s models or limits for another bot while its read is pending', async () => {
    const fake = new FakeBots(() => undefined)
    let releaseModels!: (value: BotModelsRead) => void
    const bots = Object.assign(fake, {
      models: vi.fn(async (id: string) => (id === 'bot-release' ? FakeBots.prototype.models.call(fake, id) : new Promise<BotModelsRead>((resolve) => { releaseModels = resolve }))),
      talkUsage: vi.fn(async (id: string) => (id === 'bot-release' ? FakeBots.prototype.talkUsage.call(fake, id) : new Promise<undefined>(() => undefined))),
    })
    const props = { bots, tab: 'models' as const, live: true, onTab: vi.fn(), onClose: vi.fn(), onError: vi.fn(), onStopWork: vi.fn(), onOpenMemory: vi.fn() }
    const view = render(<BotPage {...props} bot={bot({ id: 'bot-release' })} />)
    await screen.findByRole('region', { name: 'Runs on' })
    await screen.findByRole('region', { name: /^Usage left/ })
    view.rerender(<BotPage {...props} bot={bot({ id: 'bot-inbox', name: 'Pip' })} />)
    expect(screen.queryByRole('region', { name: 'Runs on' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: /^Usage left/ })).not.toBeInTheDocument()
    await act(async () => releaseModels({ needsFull: true }))
    expect(screen.getByRole('region', { name: 'Runs on' })).toHaveTextContent('Full access')
  })
})
