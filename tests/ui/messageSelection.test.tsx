import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ChatItem, ThreadDisplayState } from '../../src/connection/types'
import { Timeline } from '../../src/ui/timeline/Timeline'
import { joinMessages, shareText } from '../../src/ui/lib/messageShare'
import { LONG_PRESS_MS } from '../../src/ui/components/MessageSelection'
import { COMPOSER_QUOTE_EVENT, type ComposerQuoteDetail } from '../../src/ui/lib/composerQuotes'

const at = Date.parse('2026-10-21T10:00:00Z')
const items: ChatItem[] = [
  { id: 'u1', role: 'user', kind: 'message', text: 'Fix the relay', createdAt: at, status: 'done' },
  { id: 'a1', role: 'assistant', kind: 'message', text: 'Done.\n\nThe relay retries now.', createdAt: at + 1000, status: 'done' },
  { id: 'u2', role: 'user', kind: 'message', text: 'Thanks', createdAt: at + 2000, status: 'done' },
]
const idle: ThreadDisplayState = { questions: [] }

let written: string[]
beforeEach(() => {
  written = []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async (text: string) => { written.push(text) }) } })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  Reflect.deleteProperty(navigator, 'share')
})

/** The timeline with a composer, as a thread screen has it, for quotes to find. */
function renderThread() {
  return render(
    <div data-quote-source="">
      <Timeline items={items} display={idle} active={false} selectionKey="t1" />
      <textarea className="m-composer__input" aria-label="Message" />
    </div>,
  )
}

const row = (id: string) => document.querySelector<HTMLElement>(`[data-item-id="${id}"]`)!

describe('message text helpers', () => {
  it('joins messages oldest first, one paragraph each, leaving empty ones out', () => {
    expect(joinMessages(['  first ', '', 'second\n'])).toBe('first\n\nsecond')
  })

  it('shares with the browser sheet, and copies when there is none', async () => {
    const share = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'share', { configurable: true, value: share })
    await expect(shareText('hello')).resolves.toBe('shared')
    expect(share).toHaveBeenCalledWith({ text: 'hello' })
    Object.defineProperty(navigator, 'share', { configurable: true, value: vi.fn(async () => { throw Object.assign(new Error('x'), { name: 'AbortError' }) }) })
    await expect(shareText('hello')).resolves.toBe('cancelled')
    Reflect.deleteProperty(navigator, 'share')
    await expect(shareText('hello')).resolves.toBe('copied')
    expect(written).toEqual(['hello'])
  })
})

describe('message selection', () => {
  it('selects messages with the named Select action and copies them in thread order', async () => {
    renderThread()
    fireEvent.click(within(row('u2')).getByRole('button', { name: 'Select message' }))
    const bar = screen.getByRole('toolbar', { name: 'Selected messages' })
    expect(within(bar).getByText('1 selected')).toBeInTheDocument()
    // While selecting, a tap on a message selects it.
    fireEvent.click(row('u1'))
    expect(within(bar).getByText('2 selected')).toBeInTheDocument()
    expect(row('u1')).toHaveAttribute('aria-selected', 'true')
    expect(row('a1')).toHaveAttribute('aria-selected', 'false')
    // Reply and Select text are for one message.
    expect(within(bar).queryByRole('button', { name: 'Reply' })).not.toBeInTheDocument()
    expect(within(bar).queryByRole('button', { name: 'Select text' })).not.toBeInTheDocument()
    fireEvent.click(within(bar).getByRole('button', { name: 'Copy' }))
    await waitFor(() => expect(written).toEqual(['Fix the relay\n\nThanks']))
    expect(screen.queryByRole('toolbar', { name: 'Selected messages' })).not.toBeInTheDocument()
  })

  it('cancels with the bar or Escape, and a tap on a selected message deselects it', () => {
    renderThread()
    fireEvent.click(within(row('a1')).getByRole('button', { name: 'Select message' }))
    fireEvent.click(row('a1'))
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
    fireEvent.click(within(row('a1')).getByRole('button', { name: 'Select message' }))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
    fireEvent.click(within(row('a1')).getByRole('button', { name: 'Select message' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel selection' }))
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
  })

  it('selects a message with a long press, without the tap that ends it undoing it', () => {
    vi.useFakeTimers()
    renderThread()
    const target = row('a1').querySelector('.m-tl-assistant__text')!
    fireEvent.touchStart(target, { touches: [{ clientX: 50, clientY: 50 }] })
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 10) })
    fireEvent.touchEnd(target, { touches: [] })
    fireEvent.click(target)
    expect(row('a1')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('1 selected')).toBeInTheDocument()
  })

  it('a press that moves is a scroll, not a selection', () => {
    vi.useFakeTimers()
    renderThread()
    fireEvent.touchStart(row('u1'), { touches: [{ clientX: 50, clientY: 50 }] })
    fireEvent.touchMove(row('u1'), { touches: [{ clientX: 50, clientY: 90 }] })
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 10) })
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
  })

  it('replies to a whole message with a swipe to the right, and from the bar', () => {
    const quotes: ComposerQuoteDetail[] = []
    const listen = (event: Event) => quotes.push((event as CustomEvent<ComposerQuoteDetail>).detail)
    window.addEventListener(COMPOSER_QUOTE_EVENT, listen)
    try {
      renderThread()
      const composer = screen.getByRole('textbox', { name: 'Message' })
      fireEvent.touchStart(row('a1'), { touches: [{ clientX: 20, clientY: 50 }] })
      fireEvent.touchMove(row('a1'), { touches: [{ clientX: 60, clientY: 52 }] })
      expect(row('a1')).toHaveClass('is-swiping')
      fireEvent.touchMove(row('a1'), { touches: [{ clientX: 110, clientY: 52 }] })
      fireEvent.touchEnd(row('a1'), { touches: [] })
      expect(quotes).toEqual([{ target: composer, quote: { text: 'Done.\nThe relay retries now.', sourceId: 'a1' } }])
      // A short pull springs back without replying.
      fireEvent.touchStart(row('u1'), { touches: [{ clientX: 20, clientY: 50 }] })
      fireEvent.touchMove(row('u1'), { touches: [{ clientX: 50, clientY: 50 }] })
      fireEvent.touchEnd(row('u1'), { touches: [] })
      expect(quotes).toHaveLength(1)
      fireEvent.click(within(row('u1')).getByRole('button', { name: 'Select message' }))
      fireEvent.click(screen.getByRole('button', { name: 'Reply' }))
      expect(quotes[1]).toEqual({ target: composer, quote: { text: 'Fix the relay', sourceId: 'u1' } })
      expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
    } finally {
      window.removeEventListener(COMPOSER_QUOTE_EVENT, listen)
    }
  })

  it('opens one message for picking words with Select text, until Done or a quote', () => {
    renderThread()
    fireEvent.click(within(row('a1')).getByRole('button', { name: 'Select message' }))
    fireEvent.click(screen.getByRole('button', { name: 'Select text' }))
    expect(row('a1')).toHaveClass('is-picking')
    expect(screen.getByRole('toolbar', { name: 'Select text' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(row('a1')).not.toHaveClass('is-picking')
    fireEvent.click(within(row('a1')).getByRole('button', { name: 'Select message' }))
    fireEvent.click(screen.getByRole('button', { name: 'Select text' }))
    act(() => { window.dispatchEvent(new CustomEvent(COMPOSER_QUOTE_EVENT, { detail: {} })) })
    expect(row('a1')).not.toHaveClass('is-picking')
  })

  it('shares the selected messages through the share sheet', async () => {
    const share = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'share', { configurable: true, value: share })
    renderThread()
    fireEvent.click(within(row('a1')).getByRole('button', { name: 'Select message' }))
    fireEvent.click(screen.getByRole('button', { name: 'Share' }))
    await waitFor(() => expect(share).toHaveBeenCalledWith({ text: 'Done.\n\nThe relay retries now.' }))
  })
})
