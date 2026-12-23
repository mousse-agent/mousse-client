import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installMatchMedia } from './helpers'
import type { BotChatMessage, ComputerBots, ListBot } from '../../src/connection/bots'
import type { ChatItem, ThreadDisplayState } from '../../src/connection/types'
import { fakeFollow } from '../../src/ui/dev/fakeFollow'
import { BotChat } from '../../src/ui/bots/BotChat'
import { LONG_PRESS_MS as ROW_PRESS_MS } from '../../src/ui/components/MessageSelection'
import { LONG_PRESS_MS } from '../../src/ui/hooks/useLongPress'
import { closeLinkMenu, describeLink, LinkMenuHost } from '../../src/ui/links/LinkMenu'
import { Timeline } from '../../src/ui/timeline/Timeline'
import { ToastHost } from '../../src/ui/toast/ToastHost'

const at = Date.parse('2026-12-13T10:00:00Z')
const items: ChatItem[] = [
  { id: 'u1', role: 'user', kind: 'message', text: 'Where is it? https://example.org/a%20b', createdAt: at, status: 'done' },
  { id: 'a1', role: 'assistant', kind: 'message', text: 'Read [the docs](https://www.example.com/docs) first.', createdAt: at + 1000, status: 'done' },
]
const idle: ThreadDisplayState = { questions: [] }

let written: string[]
let opened: ReturnType<typeof vi.fn>
beforeEach(() => {
  installMatchMedia()
  written = []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async (text: string) => { written.push(text) }) } })
  opened = vi.fn()
  vi.stubGlobal('open', opened)
})
afterEach(() => {
  act(() => closeLinkMenu())
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'share')
})

function renderThread() {
  return render(
    <>
      <Timeline items={items} display={idle} active={false} selectionKey="t1" />
      <ToastHost />
      <LinkMenuHost />
    </>,
  )
}

const row = (id: string) => document.querySelector<HTMLElement>(`[data-item-id="${id}"]`)!
const menu = () => screen.queryByRole('menu', { name: 'Link actions' })
const titles = () => within(menu()!).getAllByRole('menuitem').map((item) => item.textContent)

/** A pointer going down, with the fields jsdom's events lack (it has no PointerEvent) set on the event itself. */
function pointerDown(target: Element, fields: { isPrimary: boolean; pointerType: string; button?: number }) {
  const event = createEvent.pointerDown(target)
  Object.defineProperties(event, Object.fromEntries(Object.entries({ button: 0, ...fields }).map(([key, value]) => [key, { value }])))
  fireEvent(target, event)
}

/** A finger held on `target`, as the phone sends it: touches for the message row, pointers for the link. */
function hold(target: Element) {
  vi.useFakeTimers()
  fireEvent.touchStart(target, { touches: [{ identifier: 0, clientX: 80, clientY: 80 }] })
  fireEvent.pointerDown(target, { pointerType: 'touch', isPrimary: true, clientX: 80, clientY: 80 })
  act(() => { vi.advanceTimersByTime(Math.max(LONG_PRESS_MS, ROW_PRESS_MS) + 10) })
  fireEvent.touchEnd(target, { touches: [], changedTouches: [{ identifier: 0 }] })
  fireEvent.pointerUp(target, { pointerType: 'touch', isPrimary: true })
  fireEvent.click(target, { detail: 1 })
  vi.useRealTimers()
}

describe('a held link in a message', () => {
  it('opens Copy link, Open and Share, without opening the link or selecting the message', async () => {
    renderThread()
    const link = screen.getByRole('link', { name: 'the docs' })
    hold(link)
    expect(menu()).not.toBeNull()
    expect(titles()).toEqual(['Copy link', 'Open', 'Share'])
    // Titled with the site, the whole address under it.
    expect(screen.getByRole('dialog', { name: 'example.com' })).toBeInTheDocument()
    expect(screen.getByText('https://www.example.com/docs', { selector: '.m-link-menu__address' })).toBeInTheDocument()
    expect(opened).not.toHaveBeenCalled()
    expect(row('a1')).not.toHaveClass('is-selected')
    expect(screen.queryByRole('toolbar')).toBeNull()

    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link' }))
    await waitFor(() => expect(written).toEqual(['https://www.example.com/docs']))
    expect(await screen.findByText('Link copied')).toBeInTheDocument()
    await waitFor(() => expect(menu()).toBeNull())
  })

  it('opens the menu on Android’s own long press of a bare address, and Open and Share act on it', async () => {
    renderThread()
    const link = screen.getByRole('link', { name: 'https://example.org/a%20b' })
    const press = createEvent.contextMenu(link)
    fireEvent(link, press)
    // The phone's own menu (or text selection) does not show as well.
    expect(press.defaultPrevented).toBe(true)
    expect(titles()).toEqual(['Copy link', 'Open', 'Share'])
    expect(screen.getByText('https://example.org/a b', { selector: '.m-link-menu__address' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open' }))
    expect(opened).toHaveBeenCalledWith('https://example.org/a%20b', '_blank', 'noopener,noreferrer')

    const share = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'share', { configurable: true, value: share })
    hold(link)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Share' }))
    await waitFor(() => expect(share).toHaveBeenCalledWith({ text: 'https://example.org/a%20b' }))
  })

  it('opens nothing when a live reply changes the held link’s address before the hold takes', () => {
    const live = (text: string): ChatItem[] => [{ id: 'a2', role: 'assistant', kind: 'message', text, createdAt: at, status: 'done' }]
    vi.useFakeTimers()
    const view = render(<><Timeline items={live('See https://example.com/a')} display={idle} active={false} selectionKey="t2" /><LinkMenuHost /></>)
    const link = screen.getByRole('link', { name: 'https://example.com/a' })
    fireEvent.pointerDown(link, { pointerType: 'touch', isPrimary: true, clientX: 80, clientY: 80 })
    view.rerender(<><Timeline items={live('See https://example.com/another')} display={idle} active={false} selectionKey="t2" /><LinkMenuHost /></>)
    // The same link, now with the longer address.
    expect(link).toHaveAttribute('href', 'https://example.com/another')
    // Neither a second finger nor a key other than the menu key makes it the held one.
    // Neither does a mouse's middle button pressed meanwhile.
    pointerDown(link, { isPrimary: false, pointerType: 'touch' })
    pointerDown(link, { isPrimary: true, pointerType: 'mouse', button: 1 })
    fireEvent.keyDown(link, { key: 'Shift', shiftKey: true })
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 10) })
    // Nor Android's own long press, which comes within the hold.
    fireEvent.contextMenu(link)
    vi.useRealTimers()
    expect(menu()).toBeNull()
    fireEvent.pointerUp(link)
    // A right-click is a press of its own: it acts on the link as it is now.
    pointerDown(link, { isPrimary: true, pointerType: 'mouse', button: 2 })
    fireEvent.contextMenu(link)
    expect(screen.getByText('https://example.com/another', { selector: '.m-link-menu__address' })).toBeInTheDocument()
    act(() => closeLinkMenu())
    // A fresh hold on it opens its menu as usual.
    hold(link)
    expect(screen.getByText('https://example.com/another', { selector: '.m-link-menu__address' })).toBeInTheDocument()
  })

  it('closes when the link that opened it leaves the screen, so Open never acts for a view no longer shown', async () => {
    const view = renderThread()
    fireEvent.contextMenu(screen.getByRole('link', { name: 'the docs' }))
    expect(menu()).not.toBeNull()
    // Another thread opens: this one's messages go, the menu stays mounted at the app's root.
    view.rerender(<><ToastHost /><LinkMenuHost /></>)
    await waitFor(() => expect(menu()).toBeNull())
  })

  it('still opens on a tap, with no menu', () => {
    renderThread()
    fireEvent.click(screen.getByRole('link', { name: 'the docs' }), { detail: 1 })
    expect(opened).toHaveBeenCalledWith('https://www.example.com/docs', '_blank', 'noopener,noreferrer')
    expect(menu()).toBeNull()
  })

  it('leaves a long press on the message’s words to select the message', () => {
    renderThread()
    hold(row('a1').querySelector('.m-tl-assistant__text')!)
    expect(row('a1')).toHaveClass('is-selected')
    expect(menu()).toBeNull()
  })

  it('stands aside while messages are selected, where a press is about the messages', () => {
    renderThread()
    fireEvent.click(within(row('u1')).getByRole('button', { name: 'Select message' }))
    const link = screen.getByRole('link', { name: 'the docs' })
    hold(link)
    fireEvent.contextMenu(link)
    fireEvent.keyDown(link, { key: 'F10', shiftKey: true })
    expect(menu()).toBeNull()
    expect(screen.getByRole('toolbar', { name: 'Selected messages' })).toBeInTheDocument()
  })

  it('opens nothing when messages get selected while the finger rests on the link', () => {
    renderThread()
    const link = screen.getByRole('link', { name: 'the docs' })
    vi.useFakeTimers()
    fireEvent.pointerDown(link, { pointerType: 'touch', isPrimary: true, clientX: 80, clientY: 80 })
    // Another message is selected from its Select action meanwhile (a mouse or a keyboard).
    fireEvent.click(within(row('u1')).getByRole('button', { name: 'Select message' }))
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 10) })
    fireEvent.pointerUp(link)
    // The lift's click is a tap in selection mode: it selects the held message, and opens nothing.
    fireEvent.click(link, { detail: 1 })
    vi.useRealTimers()
    expect(menu()).toBeNull()
    expect(screen.getByRole('toolbar', { name: 'Selected messages' })).toBeInTheDocument()
    expect(row('a1')).toHaveClass('is-selected')
    expect(opened).not.toHaveBeenCalled()
  })

  it('offers the same menu in a bot chat', async () => {
    const bot: ListBot = { id: 'bot-links', name: 'Pip', description: '', look: { colour: 'amber', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z' }
    const message: BotChatMessage = { seq: 1, id: 'm1', at: '2026-12-13T10:00:00.000Z', author: 'bot', kind: 'text', text: 'Statements are on https://bank.example.com/statements now.', chips: [] }
    const none = vi.fn(async () => { throw new Error('unused') })
    const bots = {
      ...fakeFollow, chat: vi.fn(async () => ({ messages: [message] })), send: none, stop: none, stopWork: none, markRead: vi.fn(async () => undefined), answer: none,
      get: vi.fn(async () => { throw new Error('offline') }), pause: none, resume: none, create: none, cancelReminder: none, memory: none,
      forgetMemory: none, attachment: none, removeSchedule: none, revokePermission: none,
    } as unknown as ComputerBots
    render(<><BotChat bot={bot} bots={bots} /><LinkMenuHost /></>)
    const link = await screen.findByRole('link', { name: 'https://bank.example.com/statements' })
    hold(link)
    expect(titles()).toEqual(['Copy link', 'Open', 'Share'])
    expect(document.querySelector('[data-message-id="m1"]')).not.toHaveClass('is-selected')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link' }))
    await waitFor(() => expect(written).toEqual(['https://bank.example.com/statements']))
  })
})

describe('what the link menu says', () => {
  it('names a web link by its site and copies the address as it is', () => {
    expect(describeLink('https://www.example.com/a%20b?q=1')).toEqual({ name: 'example.com', address: 'https://www.example.com/a b?q=1', copy: 'https://www.example.com/a%20b?q=1', mail: false })
  })

  it('copies a mail link’s address without mailto, decoded', () => {
    expect(describeLink('mailto:me@example.com?subject=Hi')).toEqual({ name: 'me@example.com', address: 'me@example.com', copy: 'me@example.com', mail: true })
    expect(describeLink('mailto:me%2Btag%40example.com').copy).toBe('me+tag@example.com')
  })

  it('opens from the keyboard’s menu key on a focused link', () => {
    renderThread()
    fireEvent.keyDown(screen.getByRole('link', { name: 'the docs' }), { key: 'F10', shiftKey: true })
    expect(titles()).toEqual(['Copy link', 'Open', 'Share'])
  })
})
