// Very long chat messages fold to a short preview with Show more / Show less in place: your own pasted logs (with the
// question under them still in view), long replies, in a bot's chat and a thread's. Short messages are never cut, a
// reply read as it came in stays open, and each message keeps its own state.
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotChatMessage, ComputerBots, ListBot } from '../../src/connection/bots'
import { fakeFollow } from '../../src/ui/dev/fakeFollow'
import { BotChat } from '../../src/ui/bots/BotChat'
import { FOLD_OPEN_EVENT, FOLD_REVEAL_EVENT, FoldedText, PERSON_FOLD, REPLY_FOLD, foldTail } from '../../src/ui/components/FoldedText'
import { DEMO_LONG_REPLY, DEMO_LOG, DEMO_LOG_QUESTION, DEMO_PASTED_LOG, DEMO_UNBROKEN } from '../../src/ui/dev/longMessages'
import { useFollowEnd } from '../../src/ui/hooks/useFollowEnd'
import { installMatchMedia } from './helpers'

/** jsdom lays nothing out: a fold's words are as tall as this says, by the text they hold. */
function heights(of: (text: string) => number) {
  return vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('m-fold__inner') ? of(this.textContent ?? '') : 0
  })
}
/** A 24px line (jsdom's fallback line height) for each 20 characters: about a phone's line of chat text and a margin. */
const byText = (text: string) => 24 * Math.max(1, Math.ceil(text.length / 20))

beforeEach(() => installMatchMedia())
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('the part a fold keeps in view', () => {
  it('is the question typed under a pasted log', () => {
    expect(foldTail(DEMO_PASTED_LOG)).toBe(DEMO_LOG_QUESTION)
    // On the log's last line, with no blank line before it.
    expect(foldTail(`${DEMO_LOG}\nWhat broke here?`)).toBe('What broke here?')
    expect(foldTail(`${DEMO_LOG.replace(/\n/g, '\r\n')}\r\n\r\nAny idea?\r\n`)).toBe('Any idea?')
  })

  it('is a long reply’s short last paragraph', () => {
    expect(foldTail(DEMO_LONG_REPLY)).toBe('Want me to open a pull request with this change?')
  })

  it('is nothing for a short message, a long last part, or a line inside code', () => {
    expect(foldTail('Short.\n\nWhy?')).toBeUndefined()
    expect(foldTail(`${DEMO_LOG}\n\n${'a long closing paragraph '.repeat(20)}`)).toBeUndefined()
    expect(foldTail(`\`\`\`\n${DEMO_LOG}\n\nstill code?\n\`\`\``)).toBeUndefined()
    expect(foldTail(`\`\`\`\n${DEMO_LOG}\nstill code?`)).toBeUndefined()
    expect(foldTail(`${DEMO_LOG}\n\n    indented code?`)).toBeUndefined()
    expect(foldTail(`${DEMO_LOG}\nnot a question`)).toBeUndefined()
    // A picture in it is never drawn twice, nor before the reply is opened.
    expect(foldTail(`${DEMO_LOG}\n\n![chart](https://example.com/chart.png) Is this right?`)).toBeUndefined()
    expect(foldTail(`${DEMO_LOG}\n\n<img src="https://example.com/a.png"> Is this right?`)).toBeUndefined()
  })

  it('finds the last part of a long text with many paragraphs quickly', () => {
    const started = performance.now()
    expect(foldTail(`${'a line\n\n'.repeat(50_000)}Done?`)).toBe('Done?')
    expect(performance.now() - started).toBeLessThan(200)
  })
})

const tail = (text: string) => <p>{text}</p>

describe('a folded message', () => {
  it('folds a long one to a few of its own lines, with the question under it, and opens and folds in place', () => {
    heights(byText)
    render(<FoldedText text={DEMO_PASTED_LOG} shape={PERSON_FOLD} renderTail={tail}><p>{DEMO_PASTED_LOG}</p></FoldedText>)
    const fold = document.querySelector<HTMLElement>('.m-fold')!
    expect(fold).toHaveClass('m-fold--folded')
    // Eight lines of 24px.
    expect(fold.style.maxHeight).toBe('192px')
    // Everything is still there for Find, Select text and screen readers; the question shows again under the fold,
    // out of the reading order.
    expect(fold).toHaveTextContent(DEMO_LOG.split('\n')[40]!)
    const kept = screen.getByTestId('fold-tail')
    expect(kept).toHaveTextContent(DEMO_LOG_QUESTION)
    expect(kept).toHaveAttribute('aria-hidden', 'true')
    expect((kept as HTMLElement & { inert?: boolean }).inert).toBe(true)
    const more = screen.getByRole('button', { name: 'Show more' })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    expect(more).toHaveAttribute('aria-controls', fold.id)
    fireEvent.click(more)
    expect(fold).not.toHaveClass('m-fold--folded')
    expect(fold.style.maxHeight).toBe('')
    expect(screen.queryByTestId('fold-tail')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }))
    expect(fold).toHaveClass('m-fold--folded')
  })

  it('never folds a short message, nor one only a little taller than the preview', () => {
    heights(() => 300)
    render(<FoldedText text="A few lines" shape={PERSON_FOLD}><p>A few lines</p></FoldedText>)
    expect(document.querySelector('.m-fold')).not.toHaveClass('m-fold--folded')
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
  })

  it('measures its preview in its own lines, so large text folds at the same line', () => {
    heights(() => 2000)
    render(<FoldedText text={DEMO_LONG_REPLY} shape={REPLY_FOLD}><p style={{ lineHeight: '32px' }}>{DEMO_LONG_REPLY}</p></FoldedText>)
    expect(document.querySelector<HTMLElement>('.m-fold')!.style.maxHeight).toBe(`${14 * 32}px`)
  })

  it('keeps each message’s own state', () => {
    heights(() => 2000)
    render(
      <>
        <div data-testid="one"><FoldedText text="one" shape={PERSON_FOLD}><p>one</p></FoldedText></div>
        <div data-testid="two"><FoldedText text="two" shape={PERSON_FOLD}><p>two</p></FoldedText></div>
      </>,
    )
    fireEvent.click(within(screen.getByTestId('one')).getByRole('button', { name: 'Show more' }))
    expect(within(screen.getByTestId('one')).getByRole('button', { name: 'Show less' })).toBeInTheDocument()
    expect(within(screen.getByTestId('two')).getByRole('button', { name: 'Show more' })).toBeInTheDocument()
  })

  it('leaves the newest reply open, and after a newer one comes, with Show less then', () => {
    heights(() => 2000)
    const { rerender } = render(<FoldedText text={DEMO_LONG_REPLY} shape={REPLY_FOLD} newest><p>{DEMO_LONG_REPLY}</p></FoldedText>)
    expect(document.querySelector('.m-fold')).not.toHaveClass('m-fold--folded')
    expect(screen.queryByRole('button')).toBeNull()
    rerender(<FoldedText text={DEMO_LONG_REPLY} shape={REPLY_FOLD}><p>{DEMO_LONG_REPLY}</p></FoldedText>)
    expect(document.querySelector('.m-fold')).not.toHaveClass('m-fold--folded')
    expect(screen.getByRole('button', { name: 'Show less' })).toBeInTheDocument()
  })

  it('opens for a Find match or Select text, and stays open after', () => {
    heights(() => 2000)
    const { rerender } = render(<FoldedText text="x" shape={PERSON_FOLD}><p>x</p></FoldedText>)
    expect(document.querySelector('.m-fold')).toHaveClass('m-fold--folded')
    rerender(<FoldedText text="x" shape={PERSON_FOLD} reveal><p>x</p></FoldedText>)
    expect(document.querySelector('.m-fold')).not.toHaveClass('m-fold--folded')
    rerender(<FoldedText text="x" shape={PERSON_FOLD}><p>x</p></FoldedText>)
    expect(document.querySelector('.m-fold')).not.toHaveClass('m-fold--folded')
  })

  it('keeps Show less under the finger as the words above it fold', () => {
    heights(() => 2000)
    const { container } = render(
      <div data-testid="scroller" style={{ overflowY: 'auto' }}>
        <FoldedText text="x" shape={PERSON_FOLD}><p>x</p></FoldedText>
      </div>,
    )
    const scroller = screen.getByTestId('scroller')
    let top = 1500
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => { top = value } })
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    const less = screen.getByRole('button', { name: 'Show less' })
    // On screen at 600 when tapped; folding (in the commit) moves it up by the 1800px folded away.
    const fold = container.querySelector('.m-fold')!
    less.getBoundingClientRect = () => ({ top: fold.classList.contains('m-fold--folded') ? 600 - 1800 : 600 }) as DOMRect
    fireEvent.click(less)
    expect(top).toBe(1500 - 1800)
  })

  it('opens when words under it must show, as when a quote of them is tapped', () => {
    heights(byText)
    render(<FoldedText text={DEMO_PASTED_LOG} shape={PERSON_FOLD}><p>{DEMO_PASTED_LOG}</p></FoldedText>)
    const fold = document.querySelector('.m-fold')!
    expect(fold).toHaveClass('m-fold--folded')
    act(() => {
      fold.querySelector('p')!.dispatchEvent(new CustomEvent(FOLD_REVEAL_EVENT, { bubbles: true }))
      // Already: what sent it goes to the words next.
      expect(fold).not.toHaveClass('m-fold--folded')
    })
  })

  it('tells a view that follows the end to let go when Show more is tapped', () => {
    heights(() => 2000)
    const scroller = document.createElement('div')
    const content = scroller.appendChild(document.createElement('div'))
    document.body.append(scroller)
    const { result } = renderHook(() => useFollowEnd({ current: scroller }, { current: content }))
    expect(result.current.away).toBe(false)
    render(<FoldedText text="x" shape={PERSON_FOLD}><p>x</p></FoldedText>, { container: content })
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Show more' })) })
    expect(result.current.away).toBe(true)
    scroller.remove()
  })

  it('sends its open event up from Show more only', () => {
    heights(() => 2000)
    const opened = vi.fn()
    document.addEventListener(FOLD_OPEN_EVENT, opened)
    render(<FoldedText text="x" shape={PERSON_FOLD}><p>x</p></FoldedText>)
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }))
    document.removeEventListener(FOLD_OPEN_EVENT, opened)
    expect(opened).toHaveBeenCalledTimes(1)
  })

  it('opens when Tab reaches a link hidden under the fold, but not for one in the preview', () => {
    heights(() => 2000)
    render(<FoldedText text="x" shape={PERSON_FOLD}><p><a href="#top">shown</a></p><p><a href="#end">hidden</a></p></FoldedText>)
    const fold = document.querySelector<HTMLElement>('.m-fold')!
    fold.getBoundingClientRect = () => ({ top: 0, bottom: 192 }) as DOMRect
    const shown = screen.getByRole('link', { name: 'shown' })
    const hidden = screen.getByRole('link', { name: 'hidden' })
    shown.getBoundingClientRect = () => ({ top: 10, bottom: 30 }) as DOMRect
    hidden.getBoundingClientRect = () => ({ top: 1800, bottom: 1820 }) as DOMRect
    act(() => shown.focus())
    expect(fold).toHaveClass('m-fold--folded')
    const opened = vi.fn()
    document.addEventListener(FOLD_OPEN_EVENT, opened)
    act(() => hidden.focus())
    document.removeEventListener(FOLD_OPEN_EVENT, opened)
    expect(fold).not.toHaveClass('m-fold--folded')
    // Like Show more, it tells a view that follows the end to let go.
    expect(opened).toHaveBeenCalledTimes(1)
  })
})

describe('long messages in a bot’s chat', () => {
  const bot: ListBot = { id: 'b1', name: 'Juno', description: '', look: { kind: 'blob', colour: 'purple', eyes: 'round', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z' }
  const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
  const messages: BotChatMessage[] = [
    { seq: 1, id: 'log', at: at(30), author: 'owner', kind: 'text', text: DEMO_PASTED_LOG, chips: [] },
    { seq: 2, id: 'reply', at: at(29), author: 'bot', kind: 'text', text: DEMO_LONG_REPLY, chips: [] },
    { seq: 3, id: 'short', at: at(20), author: 'owner', kind: 'text', text: 'Yes, please.', chips: [] },
    { seq: 4, id: 'token', at: at(10), author: 'owner', kind: 'text', text: DEMO_UNBROKEN, chips: [] },
    { seq: 5, id: 'newest', at: at(5), author: 'bot', kind: 'text', text: `${DEMO_LONG_REPLY}\n\nAnything else?`, chips: [] },
  ]
  const row = (id: string) => document.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!

  it('folds your pasted log with its question in view, and the long reply, and leaves short ones whole', async () => {
    heights(byText)
    const bots = { ...fakeFollow, chat: vi.fn(async () => ({ messages })), markRead: vi.fn(async () => undefined) } as unknown as ComputerBots
    render(<BotChat bot={bot} bots={bots} />)
    await screen.findByText('Yes, please.')
    expect(row('log').querySelector('.m-fold')).toHaveClass('m-fold--folded')
    expect(within(row('log')).getByTestId('fold-tail')).toHaveTextContent(DEMO_LOG_QUESTION)
    expect(row('reply').querySelector('.m-fold')).toHaveClass('m-fold--folded')
    expect(within(row('reply')).getByTestId('fold-tail')).toHaveTextContent('Want me to open a pull request with this change?')
    // A long unbroken string folds too, and wraps (bots.css overflow-wrap) rather than running off the bubble.
    expect(row('token').querySelector('.m-fold')).toHaveClass('m-fold--folded')
    // The bot's newest reply shows in full, with nothing to tap.
    expect(row('newest').querySelector('.m-fold')).not.toHaveClass('m-fold--folded')
    expect(within(row('newest')).queryByRole('button', { name: /^Show/ })).toBeNull()
    expect(row('short').querySelector('.m-fold')).not.toHaveClass('m-fold--folded')
    expect(within(row('short')).queryByRole('button', { name: 'Show more' })).toBeNull()
    fireEvent.click(within(row('log')).getByRole('button', { name: 'Show more' }))
    expect(row('log').querySelector('.m-fold')).not.toHaveClass('m-fold--folded')
    expect(row('reply').querySelector('.m-fold')).toHaveClass('m-fold--folded')
  })

  it('stops keeping you at the end when you open a long message there', async () => {
    heights(byText)
    const bots = { ...fakeFollow, chat: vi.fn(async () => ({ messages })), markRead: vi.fn(async () => undefined) } as unknown as ComputerBots
    render(<BotChat bot={bot} bots={bots} />)
    await screen.findByText('Yes, please.')
    expect(screen.queryByRole('button', { name: 'Go to latest' })).toBeNull()
    fireEvent.click(within(row('token')).getByRole('button', { name: 'Show more' }))
    // Away from the end now: a later change (its activity line) leaves the view where the reader is.
    expect(await screen.findByRole('button', { name: 'Go to latest' })).toBeInTheDocument()
  })

  it('opens a folded message that holds the current Find match', async () => {
    heights(byText)
    const bots = { ...fakeFollow, chat: vi.fn(async () => ({ messages })), markRead: vi.fn(async () => undefined) } as unknown as ComputerBots
    const { rerender } = render(<BotChat bot={bot} bots={bots} findSignal={0} />)
    await screen.findByText('Yes, please.')
    rerender(<BotChat bot={bot} bots={bots} findSignal={1} />)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find in chat' }), { target: { value: 'AssertionError' } })
    expect(await screen.findByText('1 of 1')).toBeInTheDocument()
    expect(row('log').querySelector('.m-fold')).not.toHaveClass('m-fold--folded')
  })
})
