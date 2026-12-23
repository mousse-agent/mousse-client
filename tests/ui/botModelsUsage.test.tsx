import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { BotUsageRefusedError, parseModels, parseTalkUsage, SessionBots, type BotModelsRead, type BotTalkUsage, type ComputerBots, type ListBot } from '../../src/connection/bots'
import { LiveViews } from '../../src/connection/liveViews'
import { NetError } from '../../src/net/errors'
import { BotPage, type BotPageTab } from '../../src/ui/bots/BotPage'
import { runsOnRows } from '../../src/ui/bots/BotRunsOn'
import { FakeBots } from '../../src/ui/dev/fakeBots'
import { fakeComputer } from '../connection/helpers'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const bot = (overrides: Partial<ListBot> = {}): ListBot => ({
  id: 'bot-1', name: 'Pip', description: '', look: { colour: 'teal', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z', ...overrides,
})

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

  it('says Full control is needed only for bots_full_needed; any other refusal fails', async () => {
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
      .rejects.toThrow('Give this phone Full control on the computer to change this.')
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

  /** The usage asked for over a bot's chat, and that chat's view on its computer. */
  async function asking(botId = 'b1') {
    const computer = fakeComputer()
    const views = new LiveViews()
    views.attach(computer.link)
    const rpc = vi.fn()
    const usage = new SessionBots(rpc, undefined, views).talkUsage(botId)
    usage.catch(() => undefined)
    const view = await computer.view('bot')
    return { usage, view, rpc, row: (state?: object) => ({ id: botId, name: 'Pip', ...(state ? { talk: { usage: state } } : {}) }) }
  }
  const page = { messages: [] }
  const shown = { state: 'shown', provider: 'codex', limits: [{ label: 'Weekly', left: 30 }] }

  it('is what the bot’s chat says, read from its view once and then let go of', async () => {
    const { usage, view, rpc, row } = await asking()
    expect(view.subject).toEqual({ kind: 'bot', botId: 'b1' })
    view.full({ bot: row(shown), page, replies: {} })
    await expect(usage).resolves.toEqual(shown)
    await waitFor(() => expect(view.closed()).toBe(true))
    expect(rpc).not.toHaveBeenCalled()
  })

  it('throws a refusal when the computer refuses the bot, and tells nothing when it sends no usage', async () => {
    for (const error of [refusal('bots_off'), new NetError('stream_unknown', 'gone')]) {
      const { usage, view } = await asking()
      view.end({ code: error.code, message: error.message })
      await expect(usage).rejects.toBeInstanceOf(BotUsageRefusedError)
    }
    // A computer that does not know the view.
    const old = await asking()
    old.view.end({ code: 'not_supported', message: 'old' })
    await expect(old.usage).resolves.toBeUndefined()
    const none = await asking()
    none.view.full({ bot: none.row(), page, replies: {} })
    await expect(none.usage).resolves.toBeUndefined()
  })

  it('waits a little for a usage the computer is still reading', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { usage, view, row } = await asking()
    view.full({ bot: row({ state: 'reading' }), page, replies: {} })
    view.send({ type: 'bots.message', data: { botId: 'b1', message: {} } }, { type: 'bots.changed', data: { botId: 'b1', bot: row(shown) } })
    await expect(usage).resolves.toEqual(shown)
    const stuck = await asking()
    stuck.view.full({ bot: stuck.row({ state: 'reading' }), page, replies: {} })
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(stuck.usage).resolves.toEqual({ state: 'reading', limits: [] })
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
    expect(await screen.findByText(/Full control on the computer to see and change its models/)).toBeInTheDocument()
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
    expect(screen.getByRole('region', { name: 'Runs on' })).toHaveTextContent('Full control')
  })
})
