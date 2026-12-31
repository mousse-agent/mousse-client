import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useRef } from 'react'
import type { ChatItem, ThreadDisplayState } from '../../src/connection/types'
import type { ComputerSpeech } from '../../src/connection/speech'
import { Timeline } from '../../src/ui/timeline/Timeline'
import { LONG_PRESS_MS } from '../../src/ui/components/MessageSelection'
import { SelectionActions, selectionSpeechKey } from '../../src/ui/components/SelectionReplyButton'
import { COMPOSER_QUOTE_EVENT, type ComposerQuoteDetail } from '../../src/ui/lib/composerQuotes'
import { readAloud } from '../../src/ui/speech/readAloud'
import { picksText } from '../../src/ui/lib/textPicking'
import { attachOverscrollStretch } from '../../src/ui/lib/overscroll'
import { installMatchMedia } from './helpers'

const at = Date.parse('2026-10-21T10:00:00Z')
const items: ChatItem[] = [
  { id: 'u1', role: 'user', kind: 'message', text: 'Fix the relay', createdAt: at, status: 'done' },
  { id: 'a1', role: 'assistant', kind: 'message', text: 'Done.\n\nThe relay retries now.', createdAt: at + 1000, status: 'done' },
  { id: 'u2', role: 'user', kind: 'message', text: 'Thanks', createdAt: at + 2000, status: 'done' },
]
const idle: ThreadDisplayState = { questions: [] }
const rect = (top: number, left = 20, width = 200, height = 20) => ({ top, bottom: top + height, left, right: left + width, width, height, x: left, y: top, toJSON: () => ({}) })

/** The computer's voice: what it was asked to read. */
const spoken: string[] = []
const speech = {
  options: vi.fn(), choose: vi.fn(), download: vi.fn(), startRecording: vi.fn(),
  speak: vi.fn((text: string) => {
    spoken.push(text)
    return new Promise<void>(() => undefined)
  }),
} as unknown as ComputerSpeech

let written: string[]
beforeEach(() => {
  installMatchMedia()
  written = []
  spoken.length = 0
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async (text: string) => { written.push(text) }) } })
  // jsdom lays nothing out: a selection sits on one line near the top of a tall conversation.
  Range.prototype.getClientRects = function getClientRects() { return [rect(100)] as unknown as DOMRectList }
  Range.prototype.getBoundingClientRect = function getBoundingClientRect() { return rect(100) as DOMRect }
  const box = Element.prototype.getBoundingClientRect
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return this.hasAttribute('data-quote-source') ? rect(0, 0, 400, 800) as DOMRect : box.call(this)
  })
})
afterEach(() => {
  readAloud.stop()
  window.getSelection()?.removeAllRanges()
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** A thread screen's conversation: the timeline in its scroller with the composer, and the bar beside selected words. */
function Conversation() {
  const source = useRef<HTMLDivElement>(null)
  return (
    <div>
      <div ref={source} data-quote-source="">
        <Timeline items={items} display={idle} active={false} selectionKey="t1" />
      </div>
      <textarea className="m-composer__input" aria-label="Message" />
      <SelectionActions source={source} speech={speech} />
    </div>
  )
}

const row = (id: string) => document.querySelector<HTMLElement>(`[data-item-id="${id}"]`)!

/** Selects `words` inside `container`, as a long press and the handles would. */
function select(container: HTMLElement, words: string) {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const index = node.textContent!.indexOf(words)
    if (index < 0) continue
    const range = document.createRange()
    range.setStart(node, index)
    range.setEnd(node, index + words.length)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    act(() => { document.dispatchEvent(new Event('selectionchange')) })
    return
  }
  throw new Error(`"${words}" is not on screen`)
}

const bar = () => screen.findByRole('toolbar', { name: 'Selected text' })

describe('the bar beside selected words', () => {
  it('offers Reply, Read aloud, Copy and Select all as named 48 icon buttons', async () => {
    render(<Conversation />)
    select(row('a1'), 'relay retries')
    const actions = await bar()
    expect(within(actions).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual([
      'Reply to the selected text',
      'Read the selected text aloud',
      'Copy the selected text',
      'Select all of the message',
    ])
    // Android's own menu is hidden over page text, so Select all is here: it picks the whole message.
    fireEvent.click(within(actions).getByRole('button', { name: 'Select all of the message' }))
    expect(window.getSelection()?.toString()).toContain('Done.')
    expect(window.getSelection()?.toString()).toContain('The relay retries now.')
    // Icons only: the names are read, not shown.
    expect(actions).toHaveTextContent('')
  })

  it('replies with the selected words as a quote of their message', async () => {
    const quotes: ComposerQuoteDetail[] = []
    const listen = (event: Event) => quotes.push((event as CustomEvent<ComposerQuoteDetail>).detail)
    window.addEventListener(COMPOSER_QUOTE_EVENT, listen)
    try {
      render(<Conversation />)
      select(row('a1'), 'relay retries')
      fireEvent.click(within(await bar()).getByRole('button', { name: 'Reply to the selected text' }))
      expect(quotes).toHaveLength(1)
      expect(quotes[0]!.quote).toEqual({ text: 'relay retries', sourceId: 'a1', place: { part: 0, start: 9, end: 22, before: 'Done. The ', after: ' now.' } })
      expect(quotes[0]!.target).toBe(screen.getByLabelText('Message'))
      expect(window.getSelection()!.isCollapsed).toBe(true)
      await waitFor(() => expect(screen.queryByRole('toolbar', { name: 'Selected text' })).not.toBeInTheDocument())
    } finally {
      window.removeEventListener(COMPOSER_QUOTE_EVENT, listen)
    }
  })

  it('replies with the words, message and place the handles are at when it is pressed, not those the bar was placed for', async () => {
    const quotes: ComposerQuoteDetail[] = []
    const listen = (event: Event) => quotes.push((event as CustomEvent<ComposerQuoteDetail>).detail)
    window.addEventListener(COMPOSER_QUOTE_EVENT, listen)
    try {
      render(<Conversation />)
      select(row('u1'), 'relay')
      const reply = within(await bar()).getByRole('button', { name: 'Reply to the selected text' })
      // The same word in the next message, picked before the bar read the selection again.
      const words = [...row('a1').querySelectorAll('p')].at(-1)!.firstChild!
      window.getSelection()!.removeAllRanges()
      const range = document.createRange()
      range.setStart(words, 4)
      range.setEnd(words, 9)
      window.getSelection()!.addRange(range)
      fireEvent.click(reply)
      expect(quotes.map(({ quote }) => quote)).toEqual([{ text: 'relay', sourceId: 'a1', place: { part: 0, start: 9, end: 14, before: 'Done. The ', after: ' retries now.' } }])
    } finally {
      window.removeEventListener(COMPOSER_QUOTE_EVENT, listen)
    }
  })

  it('keeps the place of words whose selection reads as empty once a finger is on the page, but never in another message', async () => {
    const quotes: ComposerQuoteDetail[] = []
    const listen = (event: Event) => quotes.push((event as CustomEvent<ComposerQuoteDetail>).detail)
    window.addEventListener(COMPOSER_QUOTE_EVENT, listen)
    try {
      render(<Conversation />)
      select(row('a1'), 'relay')
      const pressed = within(await bar()).getByRole('button', { name: 'Reply to the selected text' })
      // `user-select: none` on the rows, as the page has it under a finger.
      const empty = vi.spyOn(Selection.prototype, 'toString').mockReturnValue('')
      fireEvent.click(pressed)
      empty.mockRestore()
      select(row('a1'), 'relay')
      const again = within(await bar()).getByRole('button', { name: 'Reply to the selected text' })
      const other = document.createTreeWalker(row('u1').querySelector('[data-words]')!, NodeFilter.SHOW_TEXT).nextNode()!
      window.getSelection()!.setBaseAndExtent(other, 8, other, 13)
      vi.spyOn(Selection.prototype, 'toString').mockReturnValue('')
      fireEvent.click(again)
      expect(quotes.map(({ quote }) => quote)).toEqual([
        { text: 'relay', sourceId: 'a1', place: { part: 0, start: 9, end: 14, before: 'Done. The ', after: ' retries now.' } },
        { text: 'relay', sourceId: 'a1' },
      ])
    } finally {
      window.removeEventListener(COMPOSER_QUOTE_EVENT, listen)
    }
  })

  it('tells of a selection that runs on into the next message that its place is only where it starts', async () => {
    const quotes: ComposerQuoteDetail[] = []
    const listen = (event: Event) => quotes.push((event as CustomEvent<ComposerQuoteDetail>).detail)
    window.addEventListener(COMPOSER_QUOTE_EVENT, listen)
    try {
      render(<Conversation />)
      const last = [...row('a1').querySelectorAll('p')].at(-1)!.firstChild!
      const next = document.createTreeWalker(row('u2').querySelector('[data-words]')!, NodeFilter.SHOW_TEXT).nextNode()!
      const range = document.createRange()
      range.setStart(last, 4)
      range.setEnd(next, 6)
      window.getSelection()!.removeAllRanges()
      window.getSelection()!.addRange(range)
      act(() => { document.dispatchEvent(new Event('selectionchange')) })
      fireEvent.click(within(await bar()).getByRole('button', { name: 'Reply to the selected text' }))
      expect(quotes[0]!.quote).toMatchObject({ sourceId: 'a1', place: { part: 0, start: 9, end: 27, before: 'Done. The ', after: '', goesOn: true } })
      expect(quotes[0]!.quote.text).toMatch(/^relay retries now\.[^]*Thanks$/)
    } finally {
      window.removeEventListener(COMPOSER_QUOTE_EVENT, listen)
    }
  })

  it('reads just the selected words aloud, keeping the selection so it can stop them', async () => {
    render(<Conversation />)
    select(row('a1'), 'relay retries')
    fireEvent.click(within(await bar()).getByRole('button', { name: 'Read the selected text aloud' }))
    await waitFor(() => expect(spoken).toEqual(['relay retries']))
    expect(window.getSelection()!.toString()).toBe('relay retries')
    const stop = await within(await bar()).findByRole('button', { name: 'Stop reading' })
    expect(stop).toHaveAttribute('data-read-aloud')
    expect(selectionSpeechKey('relay retries')).toBe(selectionSpeechKey('relay retries'))
    fireEvent.click(stop)
    await waitFor(() => expect(within(screen.getByRole('toolbar', { name: 'Selected text' })).getByRole('button', { name: 'Read the selected text aloud' })).toBeInTheDocument())
  })

  it('copies the selected words', async () => {
    render(<Conversation />)
    select(row('a1'), 'relay retries')
    fireEvent.click(within(await bar()).getByRole('button', { name: 'Copy the selected text' }))
    await waitFor(() => expect(written).toEqual(['relay retries']))
    expect(window.getSelection()!.isCollapsed).toBe(true)
  })

  it('offers nothing for words outside its conversation', async () => {
    render(<><p>Elsewhere on the screen</p><Conversation /></>)
    select(screen.getByText('Elsewhere on the screen'), 'Elsewhere')
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(screen.queryByRole('toolbar', { name: 'Selected text' })).not.toBeInTheDocument()
  })
})

describe('gestures while words are picked', () => {
  const press = (element: Element, x = 200) => fireEvent.touchStart(element, { touches: [{ identifier: 0, clientX: x, clientY: 50 }] })

  it('a long press while words are selected does not select a message', () => {
    vi.useFakeTimers()
    render(<Conversation />)
    select(row('a1'), 'relay retries')
    press(row('u2'))
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 50) })
    fireEvent.touchEnd(row('u2'), { touches: [], changedTouches: [{ identifier: 0 }] })
    expect(screen.queryByRole('toolbar', { name: 'Selected messages' })).not.toBeInTheDocument()
    expect(row('u2')).not.toHaveClass('is-selected')
  })

  it('a swipe while words are selected does not reply, and none starts on a message open for picking', () => {
    const quotes: unknown[] = []
    const listen = (event: Event) => quotes.push((event as CustomEvent).detail)
    window.addEventListener(COMPOSER_QUOTE_EVENT, listen)
    try {
      render(<Conversation />)
      const swipe = (element: Element) => {
        press(element, 300)
        fireEvent.touchMove(element, { touches: [{ identifier: 0, clientX: 270, clientY: 51 }] })
        fireEvent.touchMove(element, { touches: [{ identifier: 0, clientX: 200, clientY: 51 }] })
      }
      select(row('a1'), 'relay retries')
      swipe(row('u2'))
      expect(row('u2')).not.toHaveClass('is-swiping')
      fireEvent.touchEnd(row('u2'), { touches: [], changedTouches: [{ identifier: 0 }] })
      expect(quotes).toHaveLength(0)

      // Select text on a message: a drag on it is the system's, to pick words, even before anything is selected.
      window.getSelection()!.removeAllRanges()
      fireEvent.click(within(row('a1')).getByRole('button', { name: 'Select message' }))
      fireEvent.click(screen.getByRole('button', { name: 'Select text' }))
      expect(row('a1')).toHaveClass('is-picking')
      expect(picksText(row('a1').querySelector('p'))).toBe(true)
      swipe(row('a1'))
      expect(row('a1')).not.toHaveClass('is-swiping')
    } finally {
      window.removeEventListener(COMPOSER_QUOTE_EVENT, listen)
    }
  })

  it('the edge stretch does not start while words are selected', () => {
    const box = document.createElement('div')
    box.setAttribute('data-overscroll', '')
    const child = document.createElement('div')
    const words = document.createElement('p')
    words.textContent = 'Some words to pick'
    child.append(words)
    box.append(child)
    document.body.append(box)
    Object.defineProperty(box, 'scrollTop', { value: 0 })
    Object.defineProperty(box, 'clientHeight', { value: 500 })
    Object.defineProperty(box, 'scrollHeight', { value: 2000 })
    box.getBoundingClientRect = () => ({ top: 0, bottom: 500, left: 0, right: 300, width: 300, height: 500, x: 0, y: 0 }) as DOMRect
    child.getBoundingClientRect = () => ({ top: 0, bottom: 2000, left: 0, right: 300, width: 300, height: 2000, x: 0, y: 0 }) as DOMRect
    let clock = 0
    const detach = attachOverscrollStretch(document, { platform: 'android', now: () => (clock += 16), frame: (run) => run() })
    const touch = (type: string, y: number) => {
      const point = { identifier: 1, clientX: 100, clientY: y, target: words }
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [point] })
      Object.defineProperty(event, 'changedTouches', { value: [point] })
      words.dispatchEvent(event)
    }
    try {
      select(words, 'words')
      touch('touchstart', 100)
      for (let y = 110; y <= 300; y += 10) touch('touchmove', y)
      expect(child.style.transform).toBe('')
      touch('touchend', 300)
    } finally {
      detach()
      box.remove()
    }
  })
})
