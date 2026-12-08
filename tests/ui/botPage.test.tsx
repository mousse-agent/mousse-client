import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComputerBots, ListBot } from '../../src/connection/bots'
import { BotPage, BOT_PAGE_TABS } from '../../src/ui/bots/BotPage'
import { resetBotChecklistSettingForTests, useBotChecklistHidden } from '../../src/ui/bots/botChecklistSetting'
import { swipeOpens } from '../../src/ui/hooks/useSwipeOpen'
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
    expect(await screen.findByText(/Full access on the computer/)).toBeInTheDocument()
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
    expect(screen.getByText('1 of 1 done')).toBeInTheDocument()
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
