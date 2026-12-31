import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComputerBots, ListBot } from '../../src/connection/bots'
import { BotPage, BOT_PAGE_TABS } from '../../src/ui/bots/BotPage'
import { resetBotChecklistSettingForTests, useBotChecklistHidden } from '../../src/ui/bots/botChecklistSetting'
import { swipeOpens } from '../../src/ui/hooks/useSwipeOpen'
import { nextRunWords, reminderKind } from '../../src/ui/bots/BotAboutSections'
import { installMatchMedia, renderApp } from './helpers'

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

// The bot chat and its page are lazy modules (HomeScreen.tsx). Loaded cold, the first test's chat or page can take
// longer than a `findBy…` waits on a busy machine (#186): they are loaded here first, and the tests wait on what shows.
beforeAll(async () => {
  await Promise.all([import('../../src/ui/bots/BotChat'), import('../../src/ui/bots/BotPage')])
}, 60_000)

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
  resetBotChecklistSettingForTests()
  installMatchMedia()
})
afterEach(() => vi.unstubAllGlobals())

/** The touches' own clock, so a swipe's speed does not depend on how fast the test machine dispatches them. */
let clock = 0

/** A one-finger touch event at `x`, `y` (jsdom has no Touch), `after` ms after the one before. */
function touch(type: string, target: Element, x: number, y: number, lifted = false, after = 16) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  clock += after
  Object.defineProperty(event, 'timeStamp', { value: clock })
  const point = { clientX: x, clientY: y, identifier: 0, target }
  Object.defineProperty(event, 'touches', { value: lifted ? [] : [point] })
  Object.defineProperty(event, 'changedTouches', { value: [point] })
  target.dispatchEvent(event)
}

function swipe(target: Element, from: { x: number; y: number }, to: { x: number; y: number }, steps = 6, msPerStep = 16) {
  touch('touchstart', target, from.x, from.y)
  for (let step = 1; step <= steps; step += 1) {
    touch('touchmove', target, from.x + ((to.x - from.x) * step) / steps, from.y + ((to.y - from.y) * step) / steps, false, msPerStep)
  }
  touch('touchend', target, to.x, to.y, true, msPerStep)
}

const openChat = async () => {
  renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-inbox' }] })
  return screen.findByPlaceholderText('Message Pip')
}

describe('a bot’s page', () => {
  it('opens on a swipe right across the chat, on Now, and Back returns to the chat', async () => {
    await openChat()
    const message = await screen.findByText(/sort your inbox and tell you what needs you/)
    swipe(message, { x: 80, y: 300 }, { x: 700, y: 310 })
    expect(await screen.findByRole('heading', { level: 1, name: 'Now' })).toBeInTheDocument()
    // The chat under the page is out of reach meanwhile.
    expect(screen.getByPlaceholderText('Message Pip').closest('[inert]')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Back to chat' }))
    // It slides back out to the left first, out of reach, then goes.
    expect(document.querySelector('.bot-page-layer')).toHaveAttribute('data-state', 'leaving')
    expect(document.querySelector('.bot-page-layer')).toHaveAttribute('inert')
    expect(screen.getByPlaceholderText('Message Pip').closest('[inert]')).toBeNull()
    fireEvent.animationEnd(document.querySelector('.bot-page-layer')!)
    expect(document.querySelector('.bot-page-layer')).toBeNull()
  })

  it('opens on Now from the running work above the message box, and the work stops there, not in the bar', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-release' }] })
    await screen.findByPlaceholderText('Message Juno')
    const bar = await screen.findByRole('region', { name: 'Above the message box' })
    // Something waits on the owner: the work is behind it.
    fireEvent.click(await within(bar).findByRole('button', { name: /^Show \d+ more$/ }))
    const work = within(bar).getByRole('group', { name: 'Background work' })
    expect(within(work).queryByRole('button', { name: /^Stop/ })).toBeNull()
    fireEvent.click(within(work).getByRole('button', { name: /Work: Check tonight’s nightly, running/ }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Now' })).toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('region', { name: 'Work' })).getByRole('button', { name: 'Stop Check tonight’s nightly' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop Check tonight’s nightly' })).toBeNull())
  })

  it('goes at once when motion is reduced', async () => {
    installMatchMedia((query) => query.includes('reduced-motion'))
    await openChat()
    fireEvent.click(await screen.findByRole('button', { name: 'About Pip' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument()
    expect(document.querySelector('.bot-page-layer')).not.toHaveAttribute('data-enter')
    fireEvent.click(screen.getByRole('button', { name: 'Back to chat' }))
    expect(document.querySelector('.bot-page-layer')).toBeNull()
  })

  it('replies to a message swiped left, without opening the page', async () => {
    await openChat()
    const message = await screen.findByText(/sort your inbox and tell you what needs you/)
    swipe(message, { x: 600, y: 300 }, { x: 420, y: 302 })
    expect(await screen.findByRole('status', { name: /Replying to Pip's message/ })).toBeInTheDocument()
    expect(document.querySelector('.bot-page-layer')).toBeNull()
  })

  it('leaves a scroll, a short slow drag, the screen’s edge and the composer alone', async () => {
    const field = await openChat()
    const message = await screen.findByText(/sort your inbox and tell you what needs you/)
    // Up and down: the chat scrolls.
    swipe(message, { x: 200, y: 500 }, { x: 260, y: 100 })
    // A short drag, let go: the page slides back.
    swipe(message, { x: 200, y: 300 }, { x: 260, y: 300 }, 1, 300)
    // From the left edge: Android's back gesture.
    swipe(message, { x: 8, y: 300 }, { x: 700, y: 300 })
    // In the field: typing and picking text.
    swipe(field, { x: 100, y: 300 }, { x: 700, y: 300 })
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(screen.queryByRole('heading', { level: 1, name: 'Now' })).not.toBeInTheDocument()
    expect(document.querySelector('.bot-page-layer')).toBeNull()
  })

  it('has icon-only tabs with names, a title naming the open one, and arrow keys between them', async () => {
    await openChat()
    fireEvent.click(await screen.findByRole('button', { name: 'About Pip' }))
    const tabs = within(await screen.findByRole('tablist')).getAllByRole('tab')
    expect(tabs.map((tab) => tab.getAttribute('aria-label'))).toEqual(BOT_PAGE_TABS.map((entry) => entry.label))
    for (const tab of tabs) expect(tab.textContent).toBe('')
    expect(screen.getByRole('tab', { name: 'Settings' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument()
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Settings' }), { key: 'ArrowRight' })
    expect(await screen.findByRole('heading', { level: 1, name: 'Now' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Now' })).toHaveFocus()
    fireEvent.click(screen.getByRole('tab', { name: 'Checklist' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Checklist' })).toBeInTheDocument()
    expect(screen.getByText('Scan unread bank emails')).toBeInTheDocument()
    // Tabs replace each other: one Back is back in the chat.
    fireEvent.click(screen.getByRole('button', { name: 'Back to chat' }))
    await waitFor(() => expect(screen.queryByRole('tablist', { name: /page/ })).not.toBeInTheDocument())
    expect(screen.getByPlaceholderText('Message Pip')).toBeInTheDocument()
  })

  it('opens Checklist from the chat’s checklist and Models and usage from its tab', async () => {
    await openChat()
    fireEvent.click(await screen.findByRole('button', { name: 'Bot menu' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /Checklist/ }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Checklist' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Models and usage' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Models and usage' })).toBeInTheDocument()
  })
})

describe('BotPage tabs', () => {
  const bot = (overrides: Partial<ListBot> = {}): ListBot => ({
    id: 'b1', name: 'Pip', description: '', look: { colour: 'teal', accessory: 'none' }, state: 'working', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z', ...overrides,
  })
  const bots = (): ComputerBots => ({
    get: vi.fn(async () => ({ summary: bot(), permissions: [], runs: [{ id: 'r1', jobId: 'j1', kind: 'schedule', label: 'every day · 08:00', name: 'Digest' }], reminders: [] })),
    memory: vi.fn(async () => []),
    removeSchedule: vi.fn(async () => ({ summary: bot(), permissions: [], runs: [], reminders: [] })),
  }) as unknown as ComputerBots

  it('Now lists its work, background commands with Stop, threads and automations', async () => {
    const onStopWork = vi.fn()
    const onOpenThread = vi.fn()
    const busy = bot({
      work: [{ id: 'act_1', title: 'Audit inbox', status: 'running', startedAt: new Date().toISOString() }],
      watchers: [{ id: 'rem_1', title: 'Wait for deploy', command: 'gh run watch', startedAt: new Date().toISOString(), until: 'done' }],
      threads: [{ threadId: 'th-1', title: 'Fix billing', status: 'running', startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }],
    })
    render(<BotPage bot={busy} bots={bots()} tab="now" live onTab={vi.fn()} onClose={vi.fn()} onError={vi.fn()} onStopWork={onStopWork} onOpenThread={onOpenThread} onOpenMemory={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Stop Wait for deploy' }))
    expect(onStopWork).toHaveBeenCalledWith('rem_1')
    fireEvent.click(screen.getByRole('button', { name: 'Stop Audit inbox' }))
    expect(onStopWork).toHaveBeenCalledWith('act_1')
    fireEvent.click(screen.getByRole('button', { name: /Fix billing/ }))
    expect(onOpenThread).toHaveBeenCalledWith('th-1')
    expect(await screen.findByText('Digest')).toBeInTheDocument()
  })

  it('Checklist shows its tasks and the switch for the pill above the composer', () => {
    let hidden: boolean | undefined
    function Probe() { hidden = useBotChecklistHidden('b1'); return null }
    render(<><Probe /><BotPage bot={bot({ tasks: [{ id: 't1', text: 'Read bills', status: 'completed' }] })} bots={bots()} tab="checklist" live onTab={vi.fn()} onClose={vi.fn()} onError={vi.fn()} onStopWork={vi.fn()} onOpenMemory={vi.fn()} /></>)
    expect(screen.getByText('Nothing open.')).toBeInTheDocument()
    expect(screen.getByText('Read bills').closest('details.bot-tasks-done')).not.toBeNull()
    const pill = screen.getByRole('switch', { name: 'Show the checklist above the composer' })
    expect(pill).toHaveAttribute('aria-checked', 'false')
    expect(hidden).toBe(true)
    fireEvent.click(pill)
    expect(hidden).toBe(false)
  })

  it('opens on a far enough drag or a fling', () => {
    expect(swipeOpens(140, 0, 400)).toBe(true)
    expect(swipeOpens(60, 0.2, 400)).toBe(false)
    expect(swipeOpens(60, 0.8, 400)).toBe(true)
    expect(swipeOpens(30, 2, 400)).toBe(false)
  })
})

describe('Now: what the bot owns, as coloured cards', () => {
  const bot = (overrides: Partial<ListBot> = {}): ListBot => ({
    id: 'b1', name: 'Pip', description: '', look: { colour: 'teal', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z', ...overrides,
  })
  const soon = new Date(Date.now() + 3 * 3_600_000).toISOString()
  const later = new Date(Date.now() + 3 * 86_400_000).toISOString()
  const page = (overrides: Partial<ListBot> = {}, onClose = vi.fn()) => {
    const removeSchedule = vi.fn(async () => ({ summary: bot(), permissions: [], runs: [], reminders: [] }))
    const cancelReminder = vi.fn(async () => ({ summary: bot(), permissions: [], runs: [], reminders: [] }))
    const bots = {
      get: vi.fn(async () => ({
        summary: bot(),
        permissions: [],
        runs: [
          { id: 's1', jobId: 'j1', kind: 'schedule', label: 'every day · 08:00', name: 'Morning inbox sort', nextAt: soon, does: 'Flag anything urgent.', lastAt: new Date(Date.now() - 7_200_000).toISOString(), lastOutcome: 'failed' },
          { id: 's2', jobId: 'j2', kind: 'schedule', label: 'every Monday · 09:00', name: 'Weekly digest', nextAt: later, paused: true },
        ],
        reminders: [
          { id: 'rem_1', dueAt: later, text: 'Pay the electricity bill' },
          { id: 'rem_2', dueAt: soon, text: 'Check the deploy', wake: 'when CI finishes' },
        ],
      })),
      memory: vi.fn(async () => []),
      removeSchedule,
      cancelReminder,
    } as unknown as ComputerBots
    render(<BotPage bot={bot(overrides)} bots={bots} tab="now" live onTab={vi.fn()} onClose={onClose} onError={vi.fn()} onStopWork={vi.fn()} onOpenMemory={vi.fn()} />)
    return { removeSchedule, cancelReminder }
  }

  it('shows each automation as a card: its kind’s tile, title, schedule chip and next run, with Remove', async () => {
    const { removeSchedule } = page()
    const automations = await screen.findByRole('region', { name: 'Automations' })
    // A plain heading with the count, no icon.
    expect(await within(automations).findByRole('heading', { name: /^Automations\s*2$/ })).toBeInTheDocument()
    expect(within(automations).getByRole('heading').querySelector('svg')).toBeNull()
    const [morning, weekly] = within(automations).getAllByTestId('bot-own-card')
    expect(morning).toHaveAttribute('data-kind', 'automation')
    expect(within(morning!).getByRole('img', { name: 'Automation' })).toBeInTheDocument()
    expect(morning!.querySelector('.bot-own-card__title')).toHaveTextContent('Morning inbox sort')
    expect(morning!.querySelector('.bot-own-chip')).toHaveTextContent('Every day · 08:00')
    expect(morning!.querySelector('.bot-own-card__next')).toHaveTextContent('in 3h')
    // Its last run's outcome is an icon, not a word.
    expect(within(morning!).getByRole('img', { name: 'Last run failed' })).toBeInTheDocument()
    // A paused one is dimmed and shows the paused icon in place of its next run.
    expect(weekly).toHaveClass('is-paused')
    expect(within(weekly!).getByRole('img', { name: 'Paused' })).toBeInTheDocument()
    expect(weekly!.querySelector('.bot-own-card__next')).toBeNull()
    fireEvent.click(within(morning!).getByRole('button', { name: 'Remove every day · 08:00' }))
    await waitFor(() => expect(removeSchedule).toHaveBeenCalledWith('b1', 's1'))
  })

  it('shows reminders and follow-ups as compact rows of their own kind, with Cancel', async () => {
    const { cancelReminder } = page()
    const reminders = await screen.findByRole('region', { name: 'Reminders' })
    const [bill, deploy] = within(reminders).getAllByTestId('bot-reminder-row')
    expect(bill).toHaveAttribute('data-kind', 'reminder')
    expect(deploy).toHaveAttribute('data-kind', 'follow-up')
    // One line of title; when it goes off first, then what it waits for, quietly.
    expect(deploy!.querySelector('.bot-own-row__title')).toHaveTextContent('Check the deploy')
    expect(deploy!.querySelector('.bot-own-row__meta')).toHaveTextContent('in 3h · when CI finishes')
    // A one-off reminder says its time once, as when it is next.
    expect(bill!.querySelector('.bot-own-row__meta')).toHaveTextContent(/^next \S+/)
    expect(bill!.querySelector('.bot-own-row__meta')!.textContent!.match(/\d{1,2}:\d{2}/g)).toHaveLength(1)
    expect(within(deploy!).getByRole('button', { name: 'Check the deploy' })).toHaveAccessibleDescription('Follow-up in 3h when CI finishes')
    fireEvent.click(within(bill!).getByRole('button', { name: 'Cancel reminder: Pay the electricity bill' }))
    await waitFor(() => expect(cancelReminder).toHaveBeenCalledWith('b1', 'rem_1'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps what it waits on you for, with its icon and the way to answer it in the chat', async () => {
    const onClose = vi.fn()
    render(<BotPage bot={bot({ state: 'needs_you', needsOwner: true, stateText: 'Wants to read your Gmail' })} bots={{ get: vi.fn(async () => ({ summary: bot(), permissions: [], runs: [], reminders: [] })), memory: vi.fn(async () => []) } as unknown as ComputerBots}
      tab="now" status={{ kind: 'needs', label: 'Wants to read your Gmail' }} live onTab={vi.fn()} onClose={onClose} onError={vi.fn()} onStopWork={vi.fn()} onOpenMemory={vi.fn()} />)
    const line = screen.getByText('Wants to read your Gmail').closest('.bot-request')!
    expect(line.querySelector('.bot-request__icon svg')).not.toBeNull()
    fireEvent.click(within(line as HTMLElement).getByRole('button', { name: 'Answer in the chat' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('says when a run is next: soon as “in”, later as its day and time', () => {
    const now = Date.parse('2026-12-08T10:00:00.000Z')
    expect(nextRunWords('2026-12-08T10:25:00.000Z', now)).toBe('in 25 min')
    expect(nextRunWords('2026-12-08T13:00:00.000Z', now)).toBe('in 3h')
    expect(nextRunWords('2026-12-11T09:00:00.000Z', now)).toMatch(/^next \S+/)
    expect(reminderKind({ wake: 'when CI finishes' })).toBe('follow-up')
    expect(reminderKind({ work: true })).toBe('start')
    expect(reminderKind({})).toBe('reminder')
  })
})

