import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { BotModelGoneError, parseNewBotChoices, SessionBots, type ComputerBots, type ListBot, type NewBotChoices, type NewBotHost, type NewBotInput } from '../../src/connection/bots'
import { NetError } from '../../src/net/errors'
import { NewBotSheet, type NewBotComputer } from '../../src/ui/bots/NewBotSheet'
import { closeTopLayer, resetBackLayers } from '../../src/ui/state/backLayers'
import { defaultNewBotComputer, defaultNewBotRows, loadLastBotComputer, newBotComputerRows, newBotSteps, type NewBotComputerRow } from '../../src/ui/bots/newBotFlow'

function memoryStorage(): Storage {
  const entries = new Map<string, string>()
  return {
    get length() { return entries.size },
    key: (index) => [...entries.keys()][index] ?? null,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => void entries.set(key, String(value)),
    removeItem: (key) => void entries.delete(key),
    clear: () => entries.clear(),
  }
}

beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()))
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const PROVIDERS = [
  { id: 'claude', instanceId: 'cc', label: 'Claude', models: [{ id: 'opus', label: 'Opus 5.5', efforts: ['low', 'high'], defaultEffort: 'high' }, { id: 'haiku', label: 'Haiku 5.5' }] },
  { id: 'openai', instanceId: 'cx', label: 'Codex', models: [{ id: 'gpt', label: 'GPT 6' }] },
]

const CHOICES_ANSWER = {
  providers: PROVIDERS,
  computer: 'this_computer',
  computers: [{ id: 'this_computer', name: 'Studio' }],
  last: { talk: { instanceId: 'cc', model: 'opus', effort: 'low' }, light: null, medium: { instanceId: 'cc', model: 'haiku' }, hard: { instanceId: 'gone', model: 'old' } },
  reachOnCreate: true,
  sandboxOnCreate: true,
  devices: [{ node: 'phone', name: 'Pixel', kind: 'phone', caller: true }, { node: 'laptop', name: 'Laptop', kind: 'computer' }, { node: 'tablet', name: 'Tablet', kind: 'phone', botsOff: true }],
}

describe('New bot on a computer (SessionBots)', () => {
  const session = (answers: Record<string, unknown>, calls: Array<{ method: string; params: unknown }> = []) =>
    new SessionBots(async (method, params) => {
      calls.push({ method, params })
      const answer = answers[method]
      if (answer instanceof Error) throw answer
      return answer
    })

  it('says whether this phone can make a bot there', async () => {
    const info = { bots: { 'bots.create': 4, 'bots.model.choices': 1 } }
    expect(await session({ 'net.info': {} }).newBotHost()).toBe<NewBotHost>('older')
    expect(await session({ 'net.info': info, 'bridge.access.mine': { bots: 'off' } }).newBotHost()).toBe('off')
    expect(await session({ 'net.info': info, 'bridge.access.mine': { bots: 'use' } }).newBotHost()).toBe('needsFull')
    expect(await session({ 'net.info': info, 'bridge.access.mine': { bots: 'full' } }).newBotHost()).toBe('ready')
    // A computer that doesn't say lets the phone try.
    expect(await session({ 'net.info': info, 'bridge.access.mine': new NetError('forbidden', 'no') }).newBotHost()).toBe('ready')
    // One that can't be asked is not called older.
    await expect(session({ 'net.info': new NetError('peer_offline', 'gone') }).newBotHost()).rejects.toBeTruthy()
  })

  it('reads its models, the last bot’s picks still offered and the other devices', async () => {
    const calls: Array<{ method: string; params: unknown }> = []
    const choices = await session({ 'net.info': { bots: { 'bots.create': 4, 'bots.model.choices': 1 } }, 'bots.model.choices': CHOICES_ANSWER }, calls).newBotChoices()
    expect(calls.at(-1)).toEqual({ method: 'bots.model.choices', params: {} })
    expect(choices).toEqual<NewBotChoices>({
      entries: [
        { instanceId: 'cc', providerId: 'claude', label: 'Claude', models: [{ id: 'opus', label: 'Opus 5.5', efforts: ['low', 'high'], defaultEffort: 'high' }, { id: 'haiku', label: 'Haiku 5.5', efforts: [] }] },
        { instanceId: 'cx', providerId: 'openai', label: 'Codex', models: [{ id: 'gpt', label: 'GPT 6', efforts: [] }] },
      ],
      // A pick on an entry no longer there is dropped.
      last: { talk: { instanceId: 'cc', model: 'opus', effort: 'low' }, medium: { instanceId: 'cc', model: 'haiku' } },
      // This phone (the caller) always reaches the bot, so it has no switch.
      devices: [{ node: 'laptop', name: 'Laptop', kind: 'computer' }, { node: 'tablet', name: 'Tablet', kind: 'phone', botsOff: true }],
      sandbox: true,
    })
    // A computer without `bots.model.choices` offers no Models step.
    expect(await session({ 'net.info': { bots: { 'bots.create': 2 } } }).newBotChoices()).toBeUndefined()
  })

  it('offers only what that computer’s bots.create takes from a phone', () => {
    expect(parseNewBotChoices(CHOICES_ANSWER, 3)).toMatchObject({ sandbox: false, devices: [{ node: 'laptop' }, { node: 'tablet' }] })
    expect(parseNewBotChoices(CHOICES_ANSWER, 2)).toEqual({ entries: [], last: {}, devices: [], sandbox: false })
    expect(parseNewBotChoices({ ...CHOICES_ANSWER, reachOnCreate: undefined, sandboxOnCreate: undefined }, 4)).toMatchObject({ devices: [], sandbox: false })
    expect(parseNewBotChoices('nope', 4)).toBeUndefined()
  })

  it('starts from a last pick as offered now: on one entry, at a level it still has', () => {
    const last = { talk: { instanceId: 'cc', model: 'opus', effort: 'max' }, medium: { model: 'gpt' }, light: null, hard: null }
    expect(parseNewBotChoices({ ...CHOICES_ANSWER, last }, 4)?.last).toEqual({
      // Max is no longer offered: its default level instead.
      talk: { instanceId: 'cc', model: 'opus', effort: 'high' },
      // A pick naming no entry is put on the one that has its model.
      medium: { instanceId: 'cx', model: 'gpt' },
    })
  })

  const input: NewBotInput = {
    look: { colour: 'teal', accessory: 'none' },
    description: ' Watch the builds ',
    name: 'Nova',
    slots: { talk: { instanceId: 'cc', model: 'opus', effort: 'high' }, light: { instanceId: 'cc', model: 'haiku' }, medium: { instanceId: 'cc', model: 'haiku' }, hard: { instanceId: 'cc', model: 'haiku' } },
    access: { mode: 'chosen', nodes: ['laptop'] },
    sandbox: { sandbox: 'on', network: { kind: 'blocked' } },
  }
  const made = { bot: { id: 'b9', name: 'Nova', look: {}, state: 'idle', unread: 0, createdAt: 'now' } }

  it('sends the models, devices and sandbox only where bots.create takes them', async () => {
    const sent = async (version: number) => {
      const calls: Array<{ method: string; params: unknown }> = []
      await session({ 'net.info': { bots: { 'bots.create': version } }, 'bots.create': made }, calls).create(input)
      return calls.find((call) => call.method === 'bots.create')!.params as Record<string, unknown>
    }
    const four = await sent(4)
    expect(four).toMatchObject({ look: input.look, description: 'Watch the builds', name: 'Nova', slots: input.slots, access: input.access, sandbox: input.sandbox })
    expect(typeof four.clientRequestId).toBe('string')
    const three = await sent(3)
    expect(three).toHaveProperty('slots')
    expect(three).not.toHaveProperty('sandbox')
    const one = await sent(1)
    expect(Object.keys(one).sort()).toEqual(['clientRequestId', 'description', 'look', 'name'])
  })

  it('says when a model picked is gone there', async () => {
    const bots = session({ 'net.info': { bots: { 'bots.create': 4 } }, 'bots.create': new NetError('conflict', 'refused', { reason: 'model_unavailable' }) })
    await expect(bots.create(input)).rejects.toBeInstanceOf(BotModelGoneError)
  })
})

describe('New bot steps', () => {
  const choices = parseNewBotChoices(CHOICES_ANSWER, 4)!

  it('shows Models while read and where offered, Sandbox and Devices where taken, and always Review', () => {
    expect(newBotSteps(undefined)).toEqual(['look', 'about', 'computer', 'models', 'review'])
    expect(newBotSteps(null)).toEqual(['look', 'about', 'computer', 'review'])
    expect(newBotSteps(choices)).toEqual(['look', 'about', 'computer', 'models', 'sandbox', 'devices', 'review'])
    expect(newBotSteps({ ...choices, entries: [], sandbox: false, devices: [] })).toEqual(['look', 'about', 'computer', 'review'])
  })

  it('starts from the last bot’s picks, then Work’s, then the first model at its default level', () => {
    expect(defaultNewBotRows(choices)).toEqual({
      talk: { instanceId: 'cc', model: 'opus', effort: 'low' },
      light: { instanceId: 'cc', model: 'haiku' },
      medium: { instanceId: 'cc', model: 'haiku' },
      hard: { instanceId: 'cc', model: 'haiku' },
    })
    const first = { instanceId: 'cc', model: 'opus', effort: 'high' }
    expect(defaultNewBotRows({ ...choices, last: {} })).toEqual({ talk: first, light: first, medium: first, hard: first })
    expect(defaultNewBotRows({ ...choices, entries: [] })).toBeUndefined()
  })

  const rows: NewBotComputerRow[] = [
    { nodeId: 'a', name: 'A', offline: false, host: 'ready', knownHost: false },
    { nodeId: 'b', name: 'B', offline: false, host: 'ready', knownHost: true },
    { nodeId: 'c', name: 'C', offline: true, host: undefined, knownHost: true },
    { nodeId: 'd', name: 'D', offline: false, host: 'older', knownHost: true },
    { nodeId: 'e', name: 'E', offline: false, host: 'needsFull', knownHost: false },
    { nodeId: 'f', name: 'F', offline: true, host: undefined, knownHost: false },
    { nodeId: 'g', name: 'G', offline: false, host: 'off', knownHost: false },
  ]

  it('lists the computers that make bots for this phone, offline ones it knew too', () => {
    expect(newBotComputerRows(rows).map((row) => row.nodeId)).toEqual(['a', 'b', 'c', 'e'])
  })

  it('starts on the last computer a bot was made on, else the last used, else the first that can', () => {
    expect(defaultNewBotComputer(rows, ['b', 'a'])).toBe('b')
    expect(defaultNewBotComputer(rows, ['c', 'e', 'b'])).toBe('b')
    expect(defaultNewBotComputer(rows, [undefined, undefined])).toBe('a')
    expect(defaultNewBotComputer(rows.filter((row) => row.host !== 'ready'), [])).toBeUndefined()
  })
})

/** jsdom has no PointerEvent: a MouseEvent that carries what a swipe reads. */
class TestPointerEvent extends MouseEvent {
  readonly isPrimary: boolean
  readonly pointerId: number
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init)
    this.isPrimary = init.isPrimary ?? true
    this.pointerId = init.pointerId ?? 1
  }
}

describe('NewBotSheet', () => {
  const bot = (id: string): ListBot => ({ id, name: 'Nova', description: '', look: { colour: 'teal', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: 'now' })

  function fakeBots(host: NewBotHost, choices: NewBotChoices | undefined = parseNewBotChoices(CHOICES_ANSWER, 4)) {
    return {
      create: vi.fn(async (_input: NewBotInput) => bot('made')),
      newBotHost: vi.fn(async (): Promise<NewBotHost> => host),
      newBotChoices: vi.fn(async () => choices),
    } as unknown as ComputerBots & { create: ReturnType<typeof vi.fn>; newBotChoices: ReturnType<typeof vi.fn> }
  }

  const next = async () => {
    const button = screen.getByRole('button', { name: 'Next' })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)
  }

  it('walks Look, What it does, Computer, Models, Sandbox and Devices to Review, and makes the bot there', async () => {
    const studio = fakeBots('ready')
    const laptop = fakeBots('ready')
    const computers: NewBotComputer[] = [
      { nodeId: 'studio', name: 'Studio', offline: false, bots: studio },
      { nodeId: 'laptop', name: 'Laptop', offline: false, bots: laptop },
      { nodeId: 'old', name: 'Old', offline: false, bots: fakeBots('older') },
      { nodeId: 'work', name: 'Work PC', offline: false, bots: fakeBots('needsFull') },
      { nodeId: 'nas', name: 'NAS', offline: true, hasBots: true },
      { nodeId: 'tv', name: 'TV', offline: true },
    ]
    const onCreated = vi.fn()
    render(<NewBotSheet open computers={computers} existing={[]} preferred={['laptop']} onClose={vi.fn()} onCreated={onCreated} />)

    // Once the computer picked has said what it takes, all seven steps show.
    expect(await screen.findByRole('list', { name: 'Step 1 of 7: Look' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
    await next()
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Nova' } })
    fireEvent.change(screen.getByLabelText('What should it do?'), { target: { value: 'Watch the builds.' } })
    await next()

    // Computer: the computers that make bots, online or offline; the last used is picked.
    const list = screen.getByRole('radiogroup', { name: 'Computer the new bot runs on' })
    await waitFor(() => expect(within(list).getByRole('radio', { name: /Laptop/ })).toHaveAttribute('aria-checked', 'true'))
    expect(within(list).getAllByRole('radio').map((row) => row.textContent)).toEqual([
      expect.stringContaining('Studio'),
      expect.stringContaining('Laptop'),
      expect.stringContaining('Work PC'),
      expect.stringContaining('NAS'),
    ])
    expect(within(list).getByRole('radio', { name: /NAS/ })).toBeDisabled()
    expect(within(list).getByRole('radio', { name: /NAS/ })).toHaveTextContent('Offline')
    expect(within(list).getByRole('radio', { name: /Work PC/ })).toBeDisabled()
    expect(within(list).getByRole('radio', { name: /Work PC/ })).toHaveTextContent('Full control')
    // Picking another computer reads its models.
    fireEvent.click(within(list).getByRole('radio', { name: /Studio/ }))
    expect(within(list).getByRole('radio', { name: /Studio/ })).toHaveAttribute('aria-checked', 'true')
    await waitFor(() => expect(studio.newBotChoices).toHaveBeenCalled())
    await next()

    // Models: Talk and Work from the last bot's picks there; Work changed to Opus at Low.
    expect(screen.getByRole('button', { name: 'Talk, Opus 5.5 · Low' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Work, Haiku 5.5' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Opus 5.5/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Low/ }))
    expect(screen.getByRole('button', { name: 'Work, Opus 5.5 · Low' })).toBeInTheDocument()
    await next()

    // Sandbox: off at first; turned on with no network.
    fireEvent.click(screen.getByRole('switch', { name: 'Limit commands' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Blocked' }))
    await next()

    // Devices: this phone always; Laptop turned on.
    expect(screen.getByRole('switch', { name: 'This phone' })).toBeDisabled()
    fireEvent.click(screen.getByRole('switch', { name: 'Laptop' }))
    await next()

    // Review, then Create bot.
    expect(screen.getByRole('button', { name: 'Computer: Studio. Change' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sandbox: On · Blocked. Change' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Devices: This phone, Laptop. Change' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Create bot' }))
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: 'made' }), 'studio'))
    const opus = { instanceId: 'cc', model: 'opus', effort: 'low' }
    expect(studio.create).toHaveBeenCalledWith(expect.objectContaining({
      description: 'Watch the builds.',
      name: 'Nova',
      slots: { talk: opus, light: opus, medium: opus, hard: opus },
      access: { mode: 'chosen', nodes: ['laptop'] },
      sandbox: { sandbox: 'on', network: { kind: 'blocked' } },
    }))
    expect(laptop.create).not.toHaveBeenCalled()
    // The next bot starts on the computer this one was made on.
    expect(loadLastBotComputer()).toBe('studio')
  })

  it('goes back to Models when a model picked is gone there', async () => {
    const studio = fakeBots('ready')
    studio.create.mockRejectedValueOnce(new BotModelGoneError())
    render(<NewBotSheet open computers={[{ nodeId: 'studio', name: 'Studio', offline: false, bots: studio }]} existing={[]} onClose={vi.fn()} onCreated={vi.fn()} />)
    await next()
    fireEvent.change(screen.getByLabelText('What should it do?'), { target: { value: 'Watch the builds.' } })
    for (let step = 0; step < 5; step += 1) await next()
    fireEvent.click(screen.getByRole('button', { name: 'Create bot' }))
    expect(await screen.findByText(/no longer offered/)).toBeInTheDocument()
    expect(screen.getByRole('list', { name: /: Models$/ })).toBeInTheDocument()
    await waitFor(() => expect(studio.newBotChoices).toHaveBeenCalledTimes(2))
    // Picking another model clears it.
    fireEvent.click(await screen.findByRole('button', { name: /^Talk, / }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /GPT 6/ }))
    expect(screen.queryByText(/no longer offered/)).toBeNull()
  })

  it('says when the models can’t be read, with Try again', async () => {
    const studio = fakeBots('ready')
    studio.newBotChoices.mockRejectedValueOnce(new Error('Studio didn’t answer.'))
    render(<NewBotSheet open computers={[{ nodeId: 'studio', name: 'Studio', offline: false, bots: studio }]} existing={[]} onClose={vi.fn()} onCreated={vi.fn()} />)
    await next()
    fireEvent.change(screen.getByLabelText('What should it do?'), { target: { value: 'Watch the builds.' } })
    await next()
    await next()
    expect(await screen.findByText(/Studio didn’t answer/)).toBeInTheDocument()
    expect(screen.getByRole('list', { name: /: Models$/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('button', { name: /^Talk, / })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled()
  })

  it('keeps the computer shown once past the Computer step, when a slower one answers later', async () => {
    const quick = fakeBots('ready')
    const slow = fakeBots('ready')
    let answer!: (host: NewBotHost) => void
    ;(slow as unknown as { newBotHost: ReturnType<typeof vi.fn> }).newBotHost.mockReturnValueOnce(new Promise<NewBotHost>((resolve) => { answer = resolve }))
    const onCreated = vi.fn()
    render(<NewBotSheet open computers={[{ nodeId: 'quick', name: 'Quick', offline: false, bots: quick }, { nodeId: 'slow', name: 'Slow', offline: false, bots: slow }]}
      existing={[]} preferred={['slow']} onClose={vi.fn()} onCreated={onCreated} />)
    await next()
    fireEvent.change(screen.getByLabelText('What should it do?'), { target: { value: 'Watch the builds.' } })
    await next()
    await waitFor(() => expect(screen.getByRole('radio', { name: /Quick/ })).toHaveAttribute('aria-checked', 'true'))
    await next()
    // The preferred computer answers now: the one moved on with stays.
    answer('ready')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    for (let step = 0; step < 3; step += 1) await next()
    fireEvent.click(screen.getByRole('button', { name: 'Create bot' }))
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(expect.anything(), 'quick'))
    expect(slow.create).not.toHaveBeenCalled()
  })

  it('reads the computer’s choices again after a bot is made, so the next starts from its picks', async () => {
    const studio = fakeBots('ready')
    render(<NewBotSheet open computers={[{ nodeId: 'studio', name: 'Studio', offline: false, bots: studio }]} existing={[]} onClose={vi.fn()} onCreated={vi.fn()} />)
    await next()
    fireEvent.change(screen.getByLabelText('What should it do?'), { target: { value: 'Watch the builds.' } })
    for (let step = 0; step < 5; step += 1) await next()
    fireEvent.click(screen.getByRole('button', { name: 'Create bot' }))
    await waitFor(() => expect(studio.create).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(studio.newBotChoices).toHaveBeenCalledTimes(2))
  })

  it('asks a computer that didn’t answer again with a tap', async () => {
    const studio = fakeBots('ready')
    ;(studio as unknown as { newBotHost: ReturnType<typeof vi.fn> }).newBotHost.mockRejectedValueOnce(new Error('timeout'))
    render(<NewBotSheet open computers={[{ nodeId: 'studio', name: 'Studio', offline: false, bots: studio }]} existing={[]} onClose={vi.fn()} onCreated={vi.fn()} />)
    await next()
    fireEvent.change(screen.getByLabelText('What should it do?'), { target: { value: 'Watch the builds.' } })
    await next()
    const row = await screen.findByRole('radio', { name: /Didn’t answer/ })
    expect(row).toBeEnabled()
    fireEvent.click(row)
    await waitFor(() => expect(screen.getByRole('radio', { name: /Studio/ })).toHaveAttribute('aria-checked', 'true'))
  })

  it('keeps the computer picked when it can’t take a bot any more, and keeps the draft when it reconnects', async () => {
    const studio = fakeBots('ready')
    const laptop = fakeBots('ready')
    const props = { open: true, existing: [], onClose: vi.fn(), onCreated: vi.fn() }
    const both = (studioNow: NewBotComputer) => [studioNow, { nodeId: 'laptop', name: 'Laptop', offline: false, bots: laptop }]
    const { rerender } = render(<NewBotSheet {...props} preferred={['studio']} computers={both({ nodeId: 'studio', name: 'Studio', offline: false, bots: studio })} />)
    await next()
    fireEvent.change(screen.getByLabelText('What should it do?'), { target: { value: 'Watch the builds.' } })
    await next()
    await waitFor(() => expect(screen.getByRole('radio', { name: /Studio/ })).toHaveAttribute('aria-checked', 'true'))
    await next()
    await next()
    fireEvent.click(screen.getByRole('switch', { name: 'Limit commands' }))
    await next()
    await next()
    expect(screen.getByRole('button', { name: 'Sandbox: On · Public web. Change' })).toBeInTheDocument()

    // Studio drops: Create bot waits for it; Laptop isn't picked in its place.
    rerender(<NewBotSheet {...props} preferred={['studio']} computers={both({ nodeId: 'studio', name: 'Studio', offline: true })} />)
    expect(await screen.findByText(/Studio can’t take a new bot now/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Create bot' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Computer: Studio. Change' })).toBeInTheDocument()

    // It comes back but can't say its models: Review says so, with Try again.
    const failing = fakeBots('ready')
    failing.newBotChoices.mockRejectedValueOnce(new Error('Studio didn’t answer.'))
    rerender(<NewBotSheet {...props} preferred={['studio']} computers={both({ nodeId: 'studio', name: 'Studio', offline: false, bots: failing })} />)
    expect(await screen.findByText(/Studio didn’t answer/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Create bot' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create bot' })).toBeEnabled())
    expect(screen.queryByText(/Studio didn’t answer/)).toBeNull()

    // It comes back on a new session: the draft is as it was.
    const again = fakeBots('ready')
    rerender(<NewBotSheet {...props} preferred={['studio']} computers={both({ nodeId: 'studio', name: 'Studio', offline: false, bots: again })} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create bot' })).toBeEnabled())
    expect(screen.getByRole('button', { name: 'Sandbox: On · Public web. Change' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Create bot' }))
    await waitFor(() => expect(again.create).toHaveBeenCalledWith(expect.objectContaining({ sandbox: { sandbox: 'on', network: { kind: 'public' } } })))
    expect(laptop.create).not.toHaveBeenCalled()
  })

  it('starts a new bot on the default computer again when the one picked before can’t take one', async () => {
    const studio = fakeBots('ready')
    const laptop = fakeBots('ready')
    const props = { existing: [], onClose: vi.fn(), onCreated: vi.fn() }
    const list = (studioOffline: boolean): NewBotComputer[] => [
      studioOffline ? { nodeId: 'studio', name: 'Studio', offline: true } : { nodeId: 'studio', name: 'Studio', offline: false, bots: studio },
      { nodeId: 'laptop', name: 'Laptop', offline: false, bots: laptop },
    ]
    const { rerender } = render(<NewBotSheet {...props} open computers={list(false)} />)
    await next()
    fireEvent.change(screen.getByLabelText('What should it do?'), { target: { value: 'Watch the builds.' } })
    await next()
    fireEvent.click(await screen.findByRole('radio', { name: /Studio/ }))
    await next()
    // Closed past the Computer step, and Studio goes offline meanwhile.
    rerender(<NewBotSheet {...props} open={false} computers={list(true)} />)
    rerender(<NewBotSheet {...props} open computers={list(true)} />)
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(screen.getByRole('radio', { name: /Laptop/ })).toHaveAttribute('aria-checked', 'true'))
  })

  describe('closing', () => {
    const one = (bots = fakeBots('ready')): NewBotComputer[] => [{ nodeId: 'studio', name: 'Studio', offline: false, bots }]
    const sheet = () => screen.getByRole('dialog', { name: 'New bot' })
    const swipe = (distance: number) => {
      const area = within(sheet()).getByTestId('sheet-swipe')
      fireEvent.pointerDown(area, { isPrimary: true, pointerId: 1, clientY: 100 })
      fireEvent.pointerMove(area, { isPrimary: true, pointerId: 1, clientY: 100 + distance })
      fireEvent.pointerUp(area, { isPrimary: true, pointerId: 1, clientY: 100 + distance })
    }
    afterEach(() => resetBackLayers())
    beforeEach(() => {
      if (typeof window.PointerEvent === 'undefined') vi.stubGlobal('PointerEvent', TestPointerEvent)
    })

    it('has a Close button on every step, and closes at once while nothing changed', async () => {
      const onClose = vi.fn()
      render(<NewBotSheet open computers={one()} existing={[]} onClose={onClose} onCreated={vi.fn()} />)
      await next()
      // Back shows beside Next past the first step, and Close stays in the header.
      expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument()
      expect(within(sheet()).getByRole('button', { name: 'Close' })).toBeInTheDocument()
      fireEvent.click(within(sheet()).getByRole('button', { name: 'Close' }))
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(screen.queryByRole('dialog', { name: 'Discard this new bot?' })).toBeNull()
    })

    it('asks “Discard this new bot?” once anything changed; Keep editing keeps it, Discard drops it', async () => {
      const onClose = vi.fn()
      render(<NewBotSheet open computers={one()} existing={[]} onClose={onClose} onCreated={vi.fn()} />)
      await next()
      fireEvent.change(screen.getByLabelText('What should it do?'), { target: { value: 'Watch the builds.' } })
      fireEvent.click(within(sheet()).getByRole('button', { name: 'Close' }))
      const ask = await screen.findByRole('dialog', { name: 'Discard this new bot?' })
      expect(onClose).not.toHaveBeenCalled()
      fireEvent.click(within(ask).getByRole('button', { name: 'Keep editing' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Discard this new bot?' })).toBeNull())
      expect(screen.getByLabelText('What should it do?')).toHaveValue('Watch the builds.')

      fireEvent.click(within(sheet()).getByRole('button', { name: 'Close' }))
      fireEvent.click(within(await screen.findByRole('dialog', { name: 'Discard this new bot?' })).getByRole('button', { name: 'Discard' }))
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('keeps Tab inside “Discard this new bot?”, so a keyboard can reach Discard', async () => {
      render(<NewBotSheet open computers={one()} existing={[]} onClose={vi.fn()} onCreated={vi.fn()} />)
      fireEvent.click(screen.getByRole('button', { name: /Shuffle/ }))
      fireEvent.click(within(sheet()).getByRole('button', { name: 'Close' }))
      const ask = await screen.findByRole('dialog', { name: 'Discard this new bot?' })
      const discard = within(ask).getByRole('button', { name: 'Discard' })
      discard.focus()
      // Only the top sheet wraps Tab: the New bot sheet under it must not pull the focus out of the question.
      fireEvent.keyDown(document, { key: 'Tab' })
      expect(document.activeElement).toBe(discard)
      fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
      expect(document.activeElement).toBe(discard)
      // At the edges the question still wraps within itself.
      within(ask).getByRole('button', { name: 'Keep editing' }).focus()
      fireEvent.keyDown(document, { key: 'Tab' })
      expect(document.activeElement).toBe(within(ask).getByRole('button', { name: 'Close' }))
    })

    it('asks first for a change beyond typing too, such as another look', async () => {
      const onClose = vi.fn()
      render(<NewBotSheet open computers={one()} existing={[]} onClose={onClose} onCreated={vi.fn()} />)
      fireEvent.click(screen.getByRole('button', { name: /Shuffle/ }))
      fireEvent.click(within(sheet()).getByRole('button', { name: 'Close' }))
      expect(await screen.findByRole('dialog', { name: 'Discard this new bot?' })).toBeInTheDocument()
      expect(onClose).not.toHaveBeenCalled()
    })

    it('goes back one step on Back, and on the first step closes as Close does', async () => {
      const onClose = vi.fn()
      render(<NewBotSheet open computers={one()} existing={[]} onClose={onClose} onCreated={vi.fn()} />)
      await next()
      fireEvent.change(screen.getByLabelText('What should it do?'), { target: { value: 'Watch the builds.' } })
      await next()
      expect(screen.getByRole('list', { name: /: Computer$/ })).toBeInTheDocument()
      act(() => { closeTopLayer() })
      expect(screen.getByRole('list', { name: /: What it does$/ })).toBeInTheDocument()
      act(() => { closeTopLayer() })
      expect(screen.getByRole('list', { name: /: Look$/ })).toBeInTheDocument()
      act(() => { closeTopLayer() })
      expect(await screen.findByRole('dialog', { name: 'Discard this new bot?' })).toBeInTheDocument()
      // Back again answers the question first: the sheet stays.
      act(() => { closeTopLayer() })
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Discard this new bot?' })).toBeNull())
      expect(onClose).not.toHaveBeenCalled()
    })

    it('closes on a swipe down as Close does; a short drag settles back', async () => {
      const onClose = vi.fn()
      render(<NewBotSheet open computers={one()} existing={[]} onClose={onClose} onCreated={vi.fn()} />)
      swipe(16)
      expect(sheet().style.transform).toBe('')
      expect(onClose).not.toHaveBeenCalled()
      swipe(200)
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('asks first on a swipe down once anything changed', async () => {
      const onClose = vi.fn()
      render(<NewBotSheet open computers={one()} existing={[]} onClose={onClose} onCreated={vi.fn()} />)
      await next()
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Nova' } })
      swipe(200)
      expect(await screen.findByRole('dialog', { name: 'Discard this new bot?' })).toBeInTheDocument()
      expect(onClose).not.toHaveBeenCalled()
    })
  })

  it('says so when no computer makes bots for this phone', async () => {
    render(<NewBotSheet open computers={[{ nodeId: 'old', name: 'Old', offline: false, bots: fakeBots('off') }]} existing={[]} onClose={vi.fn()} onCreated={vi.fn()} />)
    await next()
    fireEvent.change(screen.getByLabelText('What should it do?'), { target: { value: 'Watch the builds.' } })
    await next()
    expect(await screen.findByText(/None of your computers makes bots for this phone/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
  })
})
