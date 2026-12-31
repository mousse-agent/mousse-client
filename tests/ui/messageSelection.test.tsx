import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ChatItem, ThreadDisplayState } from '../../src/connection/types'
import { Timeline } from '../../src/ui/timeline/Timeline'
import { joinMessages, shareText } from '../../src/ui/lib/messageShare'
import { LONG_PRESS_MS } from '../../src/ui/components/MessageSelection'
import { COMPOSER_QUOTE_EVENT, type ComposerQuoteDetail } from '../../src/ui/lib/composerQuotes'
import { ToastHost } from '../../src/ui/toast/ToastHost'
import { closeTopLayer } from '../../src/ui/state/backLayers'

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
  // jsdom has no layout: no word has a place, so a tap is never on one.
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList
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
      <ToastHost />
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
    expect(row('u1')).toHaveClass('is-selected')
    expect(row('a1')).not.toHaveClass('is-selected')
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
    fireEvent.touchStart(target, { touches: [{ identifier: 0, clientX: 50, clientY: 50 }] })
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 10) })
    fireEvent.touchEnd(target, { touches: [], changedTouches: [{ identifier: 0 }] })
    fireEvent.click(target)
    expect(row('a1')).toHaveClass('is-selected')
    expect(screen.getByText('1 selected')).toBeInTheDocument()
  })

  it('the click of the lifted finger does nothing to what the bar moved under it, and the next tap counts', () => {
    vi.useFakeTimers()
    renderThread()
    const target = row('a1').querySelector('.m-tl-assistant__text')!
    fireEvent.touchStart(target, { touches: [{ identifier: 0, clientX: 50, clientY: 50 }] })
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 10) })
    fireEvent.touchEnd(target, { touches: [], changedTouches: [{ identifier: 0 }] })
    fireEvent.click(within(screen.getByRole('toolbar', { name: 'Selected messages' })).getByRole('button', { name: 'Copy' }), { detail: 1 })
    expect(written).toEqual([])
    expect(screen.getByText('1 selected')).toBeInTheDocument()
    expect(row('a1')).toHaveClass('is-selected')
    fireEvent.touchStart(row('u2'), { touches: [{ identifier: 0, clientX: 50, clientY: 50 }] })
    fireEvent.touchEnd(row('u2'), { touches: [], changedTouches: [{ identifier: 0 }] })
    fireEvent.click(row('u2'), { detail: 1 })
    expect(screen.getByText('2 selected')).toBeInTheDocument()
  })

  it.each([
    ['a tap', (target: Element) => { fireEvent.touchStart(target, { touches: [{ identifier: 0, clientX: 50, clientY: 50 }] }); fireEvent.touchEnd(target, { touches: [], changedTouches: [{ identifier: 0 }] }) }],
    ['a mouse', (target: Element) => { fireEvent.pointerDown(target); fireEvent.pointerUp(target) }],
  ])('after a hold the browser sent no click for, as Android often does, the first press of %s on the bar counts', async (_what, press) => {
    vi.useFakeTimers()
    renderThread()
    const target = row('a1').querySelector('.m-tl-assistant__text')!
    fireEvent.touchStart(target, { touches: [{ identifier: 0, clientX: 50, clientY: 50 }] })
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 10) })
    fireEvent.touchEnd(target, { touches: [], changedTouches: [{ identifier: 0 }] })
    vi.useRealTimers()
    const copy = within(screen.getByRole('toolbar', { name: 'Selected messages' })).getByRole('button', { name: 'Copy' })
    press(copy)
    fireEvent.mouseDown(copy)
    fireEvent.click(copy, { detail: 1 })
    await waitFor(() => expect(written).toEqual(['Done.\n\nThe relay retries now.']))
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
  })

  it('offers no Read aloud where no computer can read, as in a thread’s saved copy', () => {
    renderThread()
    fireEvent.click(within(row('a1')).getByRole('button', { name: 'Select message' }))
    expect(within(screen.getByRole('toolbar', { name: 'Selected messages' })).queryByRole('button', { name: 'Read aloud' })).not.toBeInTheDocument()
  })

  it('a press that moves is a scroll, not a selection', () => {
    vi.useFakeTimers()
    renderThread()
    fireEvent.touchStart(row('u1'), { touches: [{ identifier: 0, clientX: 50, clientY: 50 }] })
    fireEvent.touchMove(row('u1'), { touches: [{ identifier: 0, clientX: 50, clientY: 90 }] })
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 10) })
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
  })

  it('replies to a whole message with a swipe to the left, and from the bar', () => {
    const quotes: ComposerQuoteDetail[] = []
    const listen = (event: Event) => quotes.push((event as CustomEvent<ComposerQuoteDetail>).detail)
    window.addEventListener(COMPOSER_QUOTE_EVENT, listen)
    try {
      renderThread()
      const composer = screen.getByRole('textbox', { name: 'Message' })
      // A swipe to the right does nothing in a thread.
      fireEvent.touchStart(row('a1'), { touches: [{ identifier: 0, clientX: 200, clientY: 50 }] })
      fireEvent.touchMove(row('a1'), { touches: [{ identifier: 0, clientX: 260, clientY: 52 }] })
      fireEvent.touchMove(row('a1'), { touches: [{ identifier: 0, clientX: 330, clientY: 52 }] })
      expect(row('a1')).not.toHaveClass('is-swiping')
      fireEvent.touchEnd(row('a1'), { touches: [], changedTouches: [{ identifier: 0 }] })
      expect(quotes).toHaveLength(0)
      // To the left, the message follows the finger and its reply mark shows at its right.
      fireEvent.touchStart(row('a1'), { touches: [{ identifier: 0, clientX: 300, clientY: 50 }] })
      fireEvent.touchMove(row('a1'), { touches: [{ identifier: 0, clientX: 260, clientY: 52 }] })
      expect(row('a1')).toHaveClass('is-swiping')
      expect(row('a1').style.getPropertyValue('--swipe')).toMatch(/^-\d+px$/)
      fireEvent.touchMove(row('a1'), { touches: [{ identifier: 0, clientX: 210, clientY: 52 }] })
      fireEvent.touchEnd(row('a1'), { touches: [], changedTouches: [{ identifier: 0 }] })
      expect(quotes).toEqual([{ target: composer, quote: { text: 'Done.\nThe relay retries now.', sourceId: 'a1', place: 'whole' } }])
      // A short pull springs back without replying.
      fireEvent.touchStart(row('u1'), { touches: [{ identifier: 0, clientX: 300, clientY: 50 }] })
      fireEvent.touchMove(row('u1'), { touches: [{ identifier: 0, clientX: 270, clientY: 50 }] })
      fireEvent.touchEnd(row('u1'), { touches: [], changedTouches: [{ identifier: 0 }] })
      expect(quotes).toHaveLength(1)
      fireEvent.click(within(row('u1')).getByRole('button', { name: 'Select message' }))
      fireEvent.click(screen.getByRole('button', { name: 'Reply' }))
      expect(quotes[1]).toEqual({ target: composer, quote: { text: 'Fix the relay', sourceId: 'u1', place: 'whole' } })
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

  it('a tap on the words of the one selected message picks the word there, and Back leaves', async () => {
    // jsdom lays nothing out: only the word "relay" (and the text around it) has a place.
    const rects = vi.fn(function (this: Range) {
      const on = /^(relay|The relay retries now\.)$/.test(this.toString())
      return (on ? [{ left: 40, right: 80, top: 100, bottom: 120, width: 40, height: 20 }] : []) as unknown as DOMRectList
    })
    const before = Range.prototype.getClientRects
    Range.prototype.getClientRects = rects
    try {
      renderThread()
      fireEvent.click(within(row('a1')).getByRole('button', { name: 'Select message' }))
      fireEvent.click(row('a1'), { clientX: 60, clientY: 124, detail: 1 })
      expect(screen.getByRole('toolbar', { name: 'Select text' })).toBeInTheDocument()
      expect(row('a1')).toHaveClass('is-picking')
      await waitFor(() => expect(window.getSelection()?.toString()).toBe('relay'))
      act(() => { expect(closeTopLayer()).toBe(true) })
      expect(row('a1')).not.toHaveClass('is-picking')
      expect(window.getSelection()?.toString()).toBe('')
      // Clear of the words, or with more than one selected, a tap selects and deselects as before.
      fireEvent.click(within(row('a1')).getByRole('button', { name: 'Select message' }))
      fireEvent.click(row('u1'), { detail: 1 })
      fireEvent.click(row('a1'), { clientX: 60, clientY: 110, detail: 1 })
      expect(screen.getByText('1 selected')).toBeInTheDocument()
      act(() => { expect(closeTopLayer()).toBe(true) })
      expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
      expect(closeTopLayer()).toBe(false)
    } finally {
      Range.prototype.getClientRects = before
    }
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

describe('message selection: review fixes', () => {
  const swipe = (element: Element, from: number, to: number) => {
    fireEvent.touchStart(element, { touches: [{ identifier: 0, clientX: from, clientY: 50 }] })
    fireEvent.touchMove(element, { touches: [{ identifier: 0, clientX: from + Math.sign(to - from) * 30, clientY: 51 }] })
    fireEvent.touchMove(element, { touches: [{ identifier: 0, clientX: to, clientY: 51 }] })
  }
  /** What a message draws, laid out: `content` px wide in a box of 300. */
  const wide = (element: Element, content: number) => {
    Object.defineProperty(element, 'scrollWidth', { configurable: true, value: content })
    Object.defineProperty(element, 'clientWidth', { configurable: true, value: 300 })
    ;(element as HTMLElement).style.overflowX = 'auto'
  }
  const renderReply = (text: string) => render(<Timeline items={[items[0]!, { ...items[1]!, text }]} display={idle} active={false} selectionKey="t1" />)

  it.each([['scrolls sideways', 600], ['fits', 300]])('a drag to the left on a table that %s never moves the message', (_, content) => {
    renderReply('Here:\n\n| Thread | Result |\n|---|---|\n| One | Both arrived |')
    wide(row('a1').querySelector('.m-md-table-wrap')!, content as number)
    swipe(row('a1').querySelector('td')!, 300, 200)
    expect(row('a1')).not.toHaveClass('is-swiping')
  })

  it('a drag to the left on code replies only when the code does not scroll sideways', () => {
    renderReply('```ts\nconst a = 1\n```')
    const code = row('a1').querySelector('.m-code__body')!
    wide(code, 600)
    swipe(code, 300, 200)
    expect(row('a1')).not.toHaveClass('is-swiping')
    fireEvent.touchEnd(code, { touches: [], changedTouches: [{ identifier: 0 }] })
    wide(code, 300)
    swipe(code, 300, 200)
    expect(row('a1')).toHaveClass('is-swiping')
  })

  it('listens to the rest of a touch without making the browser wait before it scrolls', () => {
    renderThread()
    const words = row('a1').querySelector('p')!
    const add = vi.spyOn(words, 'addEventListener')
    swipe(words, 300, 299)
    expect(add).toHaveBeenCalled()
    for (const [, , options] of add.mock.calls) expect(options).toMatchObject({ passive: true })
  })

  it('a message swiped to the left goes back when what is under the finger is redrawn meanwhile', () => {
    renderThread()
    const words = row('a1').querySelector('p')!
    swipe(words, 300, 250)
    expect(row('a1')).toHaveClass('is-swiping')
    // The words are drawn anew: the finger's events go on to the element that left the page.
    words.replaceWith(words.cloneNode(true))
    fireEvent.touchMove(words, { touches: [{ identifier: 0, clientX: 260, clientY: 51 }] })
    expect(row('a1').style.getPropertyValue('--swipe')).toBe('-40px')
    fireEvent.touchEnd(words, { touches: [], changedTouches: [{ identifier: 0 }] })
    expect(row('a1')).not.toHaveClass('is-swiping')
  })

  const listenQuotes = () => {
    const quotes: unknown[] = []
    const listen = (event: Event) => quotes.push((event as CustomEvent).detail)
    window.addEventListener(COMPOSER_QUOTE_EVENT, listen)
    return { quotes, stop: () => window.removeEventListener(COMPOSER_QUOTE_EVENT, listen) }
  }

  it('a cancelled swipe past the reply distance springs back without replying', () => {
    const { quotes, stop } = listenQuotes()
    try {
      renderThread()
      swipe(row('a1'), 300, 200)
      expect(row('a1')).toHaveClass('is-swiping')
      fireEvent.touchCancel(row('a1'), { touches: [], changedTouches: [{ identifier: 0 }] })
      expect(row('a1')).not.toHaveClass('is-swiping')
      expect(quotes).toHaveLength(0)
    } finally {
      stop()
    }
  })

  it('leaves a drag from the right edge to the system back gesture', () => {
    const { quotes, stop } = listenQuotes()
    try {
      renderThread()
      swipe(row('a1'), window.innerWidth - 10, window.innerWidth - 140)
      expect(row('a1')).not.toHaveClass('is-swiping')
      fireEvent.touchEnd(row('a1'), { touches: [], changedTouches: [{ identifier: 0 }] })
      expect(quotes).toHaveLength(0)
    } finally {
      stop()
    }
  })

  it('a second finger cancels the long press and the swipe', () => {
    vi.useFakeTimers()
    renderThread()
    fireEvent.touchStart(row('a1'), { touches: [{ identifier: 0, clientX: 50, clientY: 50 }] })
    fireEvent.touchStart(row('a1'), { touches: [{ identifier: 0, clientX: 50, clientY: 50 }, { identifier: 1, clientX: 90, clientY: 80 }] })
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 10) })
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
  })

  it('keeps keyboard activation of another message’s controls while selecting', async () => {
    renderThread()
    fireEvent.click(within(row('u1')).getByRole('button', { name: 'Select message' }))
    // A keyboard click (detail 0) on another row's Copy copies that message instead of selecting it.
    fireEvent.click(within(row('u2')).getByRole('button', { name: 'Copy' }), { detail: 0 })
    await waitFor(() => expect(written).toEqual(['Thanks']))
    expect(screen.getByText('1 selected')).toBeInTheDocument()
    // The named Select button still works from the keyboard, and rows carry no aria-selected.
    fireEvent.click(within(row('u2')).getByRole('button', { name: 'Select message' }), { detail: 0 })
    expect(screen.getByText('2 selected')).toBeInTheDocument()
    expect(within(row('u2')).getByRole('button', { name: 'Deselect message' })).toHaveAttribute('aria-pressed', 'true')
    expect(row('u2')).not.toHaveAttribute('aria-selected')
  })

  it('drops a selected message, and Select text, when the message goes or stops being selectable', () => {
    const { rerender } = renderThread()
    fireEvent.click(within(row('u1')).getByRole('button', { name: 'Select message' }))
    fireEvent.click(within(row('u2')).getByRole('button', { name: 'Select message' }))
    const later = items.filter((item) => item.id !== 'u2')
    rerender(
      <div data-quote-source="">
        <Timeline items={later} display={idle} active={false} selectionKey="t1" />
        <textarea className="m-composer__input" aria-label="Message" />
      </div>,
    )
    expect(screen.getByText('1 selected')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Select text' }))
    expect(row('u1')).toHaveClass('is-picking')
    rerender(
      <div data-quote-source="">
        <Timeline items={later.filter((item) => item.id !== 'u1')} display={idle} active={false} selectionKey="t1" />
        <textarea className="m-composer__input" aria-label="Message" />
      </div>,
    )
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
  })

  it('shows a visible notice when Share falls back to copying', async () => {
    renderThread()
    fireEvent.click(within(row('a1')).getByRole('button', { name: 'Select message' }))
    fireEvent.click(screen.getByRole('button', { name: 'Share' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Sharing isn’t available here, so the text was copied')
    expect(screen.getByRole('region', { name: 'Notifications' })).toContainElement(screen.getByRole('status'))
    expect(written).toEqual(['Done.\n\nThe relay retries now.'])
  })
})

describe('selectable timeline items', () => {
  it('takes replies with no kind, and leaves out streaming, cut-off, plan and tool rows', async () => {
    const { selectableItem } = await import('../../src/ui/timeline/Timeline')
    const base = { createdAt: at, status: 'done' as const, text: 'Words' }
    expect(selectableItem({ ...base, id: 'a', role: 'assistant' })).toBe(true)
    expect(selectableItem({ ...base, id: 'b', role: 'assistant', status: 'streaming' })).toBe(false)
    expect(selectableItem({ ...base, id: 'c', role: 'assistant', incomplete: true })).toBe(false)
    expect(selectableItem({ ...base, id: 'd', role: 'assistant', kind: 'plan' })).toBe(false)
    expect(selectableItem({ ...base, id: 'e', role: 'tool', kind: 'tool' })).toBe(false)
    expect(selectableItem({ ...base, id: 'f', role: 'user' })).toBe(true)
    expect(selectableItem({ ...base, id: 'pending:g', role: 'user' })).toBe(false)
    expect(selectableItem({ ...base, id: 'h', role: 'user', text: '  ' })).toBe(false)
  })
})

describe('message selection: CodeRabbit fixes', () => {
  it('a long press on a control keeps the control’s tap and selects nothing', async () => {
    vi.useFakeTimers()
    renderThread()
    const copy = within(row('u1')).getByRole('button', { name: 'Copy' })
    fireEvent.touchStart(copy, { touches: [{ identifier: 0, clientX: 300, clientY: 50 }] })
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 10) })
    fireEvent.touchEnd(copy, { touches: [], changedTouches: [{ identifier: 0 }] })
    fireEvent.click(copy)
    vi.useRealTimers()
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
    await waitFor(() => expect(written).toEqual(['Fix the relay']))
  })

  it('replies to a selected message whose row is folded away', () => {
    const quotes: ComposerQuoteDetail[] = []
    const listen = (event: Event) => quotes.push((event as CustomEvent<ComposerQuoteDetail>).detail)
    window.addEventListener(COMPOSER_QUOTE_EVENT, listen)
    try {
      renderThread()
      fireEvent.click(within(row('a1')).getByRole('button', { name: 'Select message' }))
      row('a1').remove()
      fireEvent.click(within(screen.getByRole('toolbar', { name: 'Selected messages' })).getByRole('button', { name: 'Reply' }))
      expect(quotes).toEqual([{ target: screen.getByRole('textbox', { name: 'Message' }), quote: { text: 'Done.\nThe relay retries now.', sourceId: 'a1', place: 'whole' } }])
    } finally {
      window.removeEventListener(COMPOSER_QUOTE_EVENT, listen)
    }
  })
})

describe('message selection: touches beyond the row', () => {
  it('a second finger elsewhere on the screen cancels the long press', () => {
    vi.useFakeTimers()
    renderThread()
    fireEvent.touchStart(row('a1'), { touches: [{ identifier: 0, clientX: 50, clientY: 50 }] })
    fireEvent.touchStart(row('u2'), { touches: [{ identifier: 0, clientX: 50, clientY: 50 }, { identifier: 1, clientX: 90, clientY: 400 }] })
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 10) })
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
  })

  it('a swipe that starts on a message control does not reply', () => {
    const quotes: unknown[] = []
    const listen = (event: Event) => quotes.push((event as CustomEvent).detail)
    window.addEventListener(COMPOSER_QUOTE_EVENT, listen)
    try {
      renderThread()
      const copy = within(row('a1')).getByRole('button', { name: 'Copy' })
      fireEvent.touchStart(copy, { touches: [{ identifier: 0, clientX: 300, clientY: 50 }] })
      fireEvent.touchMove(copy, { touches: [{ identifier: 0, clientX: 260, clientY: 51 }] })
      fireEvent.touchMove(copy, { touches: [{ identifier: 0, clientX: 200, clientY: 51 }] })
      expect(row('a1')).not.toHaveClass('is-swiping')
      fireEvent.touchEnd(copy, { touches: [], changedTouches: [{ identifier: 0 }] })
      expect(quotes).toHaveLength(0)
    } finally {
      window.removeEventListener(COMPOSER_QUOTE_EVENT, listen)
    }
  })
})

describe('Select text on long or folded replies', () => {
  it('draws the whole of a shortened reply while its words are picked', () => {
    const head = Array.from({ length: 300 }, (_, index) => `Paragraph ${index} ${'word '.repeat(30)}`).join('\n\n')
    const long: ChatItem[] = [items[0]!, { id: 'long', role: 'assistant', kind: 'message', text: `${head}\n\nTAIL`, createdAt: at + 1000, status: 'done' }]
    render(
      <div data-quote-source="">
        <Timeline items={long} display={idle} active={false} selectionKey="t2" />
        <textarea className="m-composer__input" aria-label="Message" />
      </div>,
    )
    expect(screen.queryByText('TAIL')).not.toBeInTheDocument()
    fireEvent.click(within(row('long')).getByRole('button', { name: 'Select message' }))
    fireEvent.click(screen.getByRole('button', { name: 'Select text' }))
    expect(row('long')).toHaveClass('is-picking')
    expect(screen.getByText('TAIL')).toBeInTheDocument()
  })

  it('does not offer Select text for a selected message whose row is folded away', () => {
    renderThread()
    fireEvent.click(within(row('a1')).getByRole('button', { name: 'Select message' }))
    row('a1').remove()
    fireEvent.click(within(row('u1')).getByRole('button', { name: 'Select message' }), { detail: 0 })
    fireEvent.click(within(row('u1')).getByRole('button', { name: 'Deselect message' }), { detail: 0 })
    const bar = screen.getByRole('toolbar', { name: 'Selected messages' })
    expect(within(bar).getByText('1 selected')).toBeInTheDocument()
    expect(within(bar).queryByRole('button', { name: 'Select text' })).not.toBeInTheDocument()
  })
})
