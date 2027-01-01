// Background work put aside (components/BoxBar.tsx, hooks/useSwipeAside.ts): a sideways swipe on its row makes it a small
// bubble on that side, in every chat, until a tap brings the row back. How it looks and moves is in boxBarLayout.test.ts.
//
// Inputs: swipes either way, short, flung, turned back, up and cut off; work that changes, asks, ends and starts again;
// another chat and another launch; more in the bar than the work; the work ending under the finger.
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { BackgroundJob } from '../../src/connection/backgroundWork'
import { backgroundItem } from '../../src/ui/components/BackgroundWork'
import { BOX_RANK, BoxBar, BoxRow, BubbleRoom, type BoxBarItem } from '../../src/ui/components/BoxBar'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { swipedAside } from '../../src/ui/hooks/useSwipeAside'
import { putWorkAside, resetWorkBubbleForTests } from '../../src/ui/lib/workBubble'
import { resetBackLayers } from '../../src/ui/state/backLayers'
import { installMatchMedia, renderApp } from './helpers'

beforeEach(() => { installMatchMedia(); resetBackLayers(); resetWorkBubbleForTests() })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); Reflect.deleteProperty(HTMLElement.prototype, 'animate') })

const job = (title: string, extra: Partial<BackgroundJob> = {}): BackgroundJob => ({ key: title, kind: 'command', title, working: true, since: Date.now(), ...extra })
const question: BoxBarItem = { key: 'question', rank: BOX_RANK.asks, row: <BoxRow icon={null} title="Question" /> }
const row = () => screen.queryByRole('group', { name: 'Background work' })
const bubble = () => document.querySelector<HTMLElement>('.m-box-bubble')
const count = () => bubble()?.querySelector('.m-box-bubble__count')?.textContent

/** A pointer event at `x`, `y`, `ms` after the finger came down. jsdom has no PointerEvent and stamps events itself. */
function touch(on: Element, type: string, x: number, y = 20, ms = 0, pointerId = 1) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y })
  for (const [name, value] of Object.entries({ pointerId, isPrimary: pointerId === 1, timeStamp: 1000 + ms })) Object.defineProperty(event, name, { value })
  fireEvent(on, event)
}

/** A finger that comes down at 200,20 on the row's words, and is at each of `moves` from there, 16 ms apart. */
function swipe(moves: [number, number][], end = 'pointerup') {
  const on = document.querySelector('.m-box-bar__row[data-swipe] .m-box-row__words')!
  touch(on, 'pointerdown', 200)
  moves.forEach(([x, y], index) => touch(on, 'pointermove', 200 + x, 20 + y, (index + 1) * 16))
  const [x, y] = moves.at(-1)!
  touch(on, end, 200 + x, 20 + y, (moves.length + 1) * 16)
  if (end === 'pointerup') fireEvent.click(on)
}
const across = (dx: number, steps = 10): [number, number][] => Array.from({ length: steps }, (_, index) => [(dx * (index + 1)) / steps, 0])

describe('a swipe on the background work', () => {
  it('makes it a bubble on the side it went to, with its ring and how many there are, and a tap brings the row back', () => {
    const onOpen = vi.fn()
    render(<BoxBar items={[backgroundItem({ jobs: [job('npm test'), job('Deploy log', { kind: 'monitor' })], threadId: 't', onOpen })]} />)
    expect(bubble()).toBeNull()
    swipe(across(-120))
    expect(row()).toBeNull()
    expect(bubble()).toHaveAttribute('data-side', 'left')
    expect(bubble()).toHaveAccessibleName('Show background work: 2 running')
    expect(count()).toBe('2')
    expect(bubble()!.querySelectorAll('.m-bg-ring')).toHaveLength(1)
    expect(bubble()!.querySelector('.m-bg-ring')).toHaveAttribute('data-turning')
    fireEvent.click(bubble()!)
    expect(bubble()).toBeNull()
    expect(row()).toBeInTheDocument()
    swipe(across(120))
    expect(bubble()).toHaveAttribute('data-side', 'right')
    // Neither the swipes nor the tap opened the work.
    expect(onOpen).not.toHaveBeenCalled()
    fireEvent.click(bubble()!)
    fireEvent.click(row()!.querySelector('button')!)
    expect(onOpen).toHaveBeenCalledOnce()
  })

  it('leaves the row where it is when it is short, turns back, goes up or is cut off, and the next tap opens it', () => {
    const onOpen = vi.fn()
    render(<BoxBar items={[backgroundItem({ jobs: [job('npm test')], threadId: 't', onOpen })]} />)
    const card = document.querySelector<HTMLElement>('.m-box-bar__card')!
    swipe(across(-50, 20))
    swipe([...across(-140), [-120, 0], [-90, 0], [-84, 0]])
    swipe([[0, -20], [-40, -40], [-120, -60]])
    swipe(across(-120), 'pointercancel')
    expect(bubble()).toBeNull()
    expect(card.style.transform + card.style.opacity + card.style.willChange).toBe('')
    // A lift that the browser made no click of, and a tap right after it.
    const words = row()!.querySelector('button')!
    touch(words, 'pointerdown', 200)
    touch(words, 'pointermove', 170, 20, 16)
    touch(words, 'pointerup', 170, 20, 32)
    onOpen.mockClear()
    touch(words, 'pointerdown', 200, 20, 60)
    touch(words, 'pointerup', 200, 20, 90)
    fireEvent.click(words)
    expect(onOpen).toHaveBeenCalledOnce()
  })

  it('is no swipe any more once a second finger comes down, anywhere', () => {
    render(<><p>Elsewhere</p><BoxBar items={[backgroundItem({ jobs: [job('npm test')], threadId: 't' })]} /></>)
    const on = document.querySelector('[data-swipe]')!
    for (const second of [on, screen.getByText('Elsewhere')]) {
      touch(on, 'pointerdown', 200)
      touch(on, 'pointermove', 90, 20, 100)
      touch(second, 'pointerdown', 40, 20, 110, 2)
      touch(on, 'pointermove', 60, 20, 120)
      touch(on, 'pointerup', 60, 20, 130)
      expect(bubble()).toBeNull()
      expect(document.querySelector<HTMLElement>('.m-box-bar__card')!.style.transform).toBe('')
    }
  })

  it('goes by how far and how fast it ends', () => {
    expect(swipedAside(-80, 0)).toBe('left')
    expect(swipedAside(80, 0)).toBe('right')
    expect(swipedAside(-60, -0.1)).toBeUndefined()
    // A short fling is enough; one that turned back is not.
    expect(swipedAside(-30, -0.8)).toBe('left')
    expect(swipedAside(-10, -2)).toBeUndefined()
    expect(swipedAside(-90, 0.6, 120)).toBeUndefined()
    expect(swipedAside(-110, 0.1, 120)).toBe('left')
  })

  it('moves only what is swiped: the card when it holds nothing else, else the row in it', () => {
    const work = backgroundItem({ jobs: [job('npm test')], threadId: 't' })!
    const { rerender } = render(<BoxBar items={[work]} />)
    const on = () => document.querySelector<HTMLElement>('[data-swipe]')!
    const drag = () => {
      touch(on(), 'pointerdown', 200)
      touch(on(), 'pointermove', 150, 20, 16)
    }
    drag()
    expect(on().parentElement!.style.transform).toBe('translate3d(-42px, 0, 0)')
    touch(on(), 'pointercancel', 150, 20, 32)
    rerender(<BoxBar items={[work, { key: 'done', rank: BOX_RANK.done, row: <BoxRow icon={null} title="Shared" /> }]} />)
    drag()
    expect(on().style.transform).toBe('translate3d(-42px, 0, 0)')
    expect(on().parentElement!.style.transform).toBe('')
  })

  it('puts nothing else out of place when something comes, or the work ends, under the finger', () => {
    const work = backgroundItem({ jobs: [job('npm test')], threadId: 't' })
    const { rerender } = render(<BoxBar items={[work]} />)
    const on = document.querySelector<HTMLElement>('[data-swipe]')!
    touch(on, 'pointerdown', 200)
    touch(on, 'pointermove', 120, 20, 16)
    expect(document.querySelector<HTMLElement>('.m-box-bar__card')!.style.transform).toBe('translate3d(-72px, 0, 0)')
    rerender(<BoxBar items={[work, question]} />)
    // The question leads the card now: it is in its place at once, and the finger moves nothing more.
    expect(document.querySelector<HTMLElement>('.m-box-bar__card')!.style.transform).toBe('')
    touch(on, 'pointermove', 60, 20, 32)
    touch(on, 'pointerup', 60, 20, 48)
    expect(document.querySelector<HTMLElement>('.m-box-bar__card')!.style.transform + on.style.transform).toBe('')
    expect(bubble()).toBeNull()
    rerender(<BoxBar items={[question]} />)
    expect(screen.getByText('Question')).toBeVisible()
  })

  it('waits for the row to go before the bubble comes, and keeps the choice when the work ends meanwhile', () => {
    const played: { onfinish?: () => void; cancel(): void }[] = []
    Object.assign(HTMLElement.prototype, { animate: () => { const one = { cancel: vi.fn() }; played.push(one); return one } })
    const work = backgroundItem({ jobs: [job('npm test')], threadId: 't' })
    const { rerender } = render(<BoxBar items={[work]} />)
    swipe(across(120))
    expect(bubble()).toBeNull()
    act(() => played[0]!.onfinish!())
    expect(bubble()).toHaveAttribute('data-side', 'right')
    fireEvent.click(bubble()!)
    swipe(across(-120))
    rerender(<BoxBar items={[]} />)
    rerender(<BoxBar items={[work]} />)
    expect(bubble()).toHaveAttribute('data-side', 'left')
  })

  it('closes an open list in the same step as the row goes from it', () => {
    const played: { onfinish?: () => void; cancel(): void }[] = []
    Object.assign(HTMLElement.prototype, { animate: () => { const one = { cancel: vi.fn() }; played.push(one); return one } })
    const reading: BoxBarItem = { key: 'reading', rank: BOX_RANK.reading, row: <BoxRow icon={null} title="Reading aloud" /> }
    render(<BoxBar items={[backgroundItem({ jobs: [job('npm test')], threadId: 't' }), question, reading]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }))
    swipe(across(120))
    expect(document.querySelectorAll('.m-box-bar__row')).toHaveLength(3)
    // Not in act, which would draw all that was left to draw.
    played[0]!.onfinish!()
    expect(bubble()).toBeInTheDocument()
    expect(document.querySelector('.m-box-bar[data-open]')).toBeNull()
  })
})

describe('the bubble', () => {
  it('stays as work starts and ends, says when it needs an answer, and goes with the last of it', () => {
    putWorkAside('right')
    const show = (jobs: BackgroundJob[]) => <BoxBar items={[backgroundItem({ jobs, threadId: 't' })]} />
    const { rerender } = render(show([job('npm test')]))
    expect(bubble()).toHaveAccessibleName('Show background work: npm test, running')
    expect(count()).toBeUndefined()
    const place = bubble()
    rerender(show([job('npm test'), job('Check CI', { kind: 'wake', working: false }), job('Lint')]))
    expect(bubble()).toBe(place)
    expect(count()).toBe('3')
    expect(bubble()).toHaveAccessibleName('Show background work: 3 in the background')
    const asks = job('Review the layout', { kind: 'subagent', working: false, asks: true })
    rerender(show([job('npm test'), asks]))
    expect(bubble()).toHaveAccessibleName('Show background work: 2 in the background, 1 needs your answer')
    expect(bubble()!.querySelector('.m-bg-ring')).toHaveAttribute('data-tone', 'attention')
    expect(bubble()!.querySelector('.m-box-bubble__count')).toHaveAttribute('data-asks')
    rerender(show([asks]))
    expect(count()).toBe('!')
    rerender(show([]))
    expect(bubble()).toBeNull()
    expect(document.querySelector('.m-box-bar')).toBeNull()
    rerender(show([job('npm run build')]))
    expect(bubble()).toHaveAttribute('data-side', 'right')
  })

  it('leaves the rest of the bar as it was, and its row comes back where it is seen', () => {
    putWorkAside()
    const work = backgroundItem({ jobs: [job('npm test')], threadId: 't' })
    render(<BoxBar items={[work, question]} />)
    expect(bubble()).toHaveAttribute('data-side', 'left')
    expect(screen.getByText('Question')).toBeVisible()
    // Nothing more to list: the work is not counted there.
    expect(document.querySelector('.m-box-bar__toggle')).toBeNull()
    fireEvent.click(bubble()!)
    expect(screen.getByRole('button', { name: 'Show less' })).toBeInTheDocument()
    expect(row()).toBeVisible()
  })

  it.each(['a swipe', 'its button'])('closes the open list when %s puts the row aside there, so the bubble is seen', (by) => {
    const reading: BoxBarItem = { key: 'reading', rank: BOX_RANK.reading, row: <BoxRow icon={null} title="Reading aloud" /> }
    render(<div className="m-thread__composer"><BoxBar items={[backgroundItem({ jobs: [job('npm test')], threadId: 't' }), question, reading]} /></div>)
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }))
    if (by === 'a swipe') swipe(across(-120))
    else {
      const button = screen.getByRole('button', { name: 'Shrink to a bubble' })
      button.focus()
      fireEvent.click(button)
      expect(bubble()).toHaveFocus()
    }
    expect(bubble()).toBeInTheDocument()
    // The open list lies over the bubble (box-bar.css hides it then).
    expect(document.querySelector('.m-box-bar[data-open]')).toBeNull()
    expect(screen.getByRole('button', { name: 'Show 1 more' })).toBeInTheDocument()
  })

  it('takes its room in the conversation along when the message box goes', () => {
    putWorkAside()
    const conversation = { current: document.createElement('div') }
    const land = vi.fn()
    const { rerender, unmount } = render(<BubbleRoom on conversation={conversation} land={land} />)
    expect(conversation.current).toHaveAttribute('data-work-bubble')
    rerender(<BubbleRoom on={false} conversation={conversation} land={land} />)
    expect(conversation.current).not.toHaveAttribute('data-work-bubble')
    rerender(<BubbleRoom on conversation={conversation} land={land} />)
    expect(conversation.current).toHaveAttribute('data-work-bubble')
    unmount()
    expect(conversation.current).not.toHaveAttribute('data-work-bubble')
  })

  it('is not drawn again while nothing in it changes: no clock runs for it, only a slow one for a wait', () => {
    vi.useFakeTimers()
    const every = vi.spyOn(window, 'setInterval')
    putWorkAside()
    const now = Date.now()
    const jobs = [job('npm test')]
    function Host() {
      const [words, setWords] = useState(0)
      // The chat draws the bar again with each word of a reply.
      return <><button onClick={() => setWords(words + 1)}>Word</button><BoxBar items={[backgroundItem({ jobs, threadId: 't' })]} /></>
    }
    const { unmount } = render(<Host />)
    const seen = vi.fn()
    new MutationObserver(seen).observe(bubble()!, { subtree: true, childList: true, attributes: true, characterData: true })
    for (let word = 0; word < 20; word += 1) fireEvent.click(screen.getByText('Word'))
    act(() => { vi.advanceTimersByTime(10_000) })
    expect(every).not.toHaveBeenCalled()
    expect(seen).not.toHaveBeenCalled()
    unmount()
    render(<BoxBar items={[backgroundItem({ jobs: [job('Check CI', { kind: 'wake', working: false, since: undefined, due: { from: now, at: now + 600_000 } })], threadId: 't' })]} />)
    expect(every.mock.calls.map(([, ms]) => ms)).toEqual([6000])
  })
})

describe('in the app', () => {
  const THREAD = [{ name: 'home' as const }, { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-redesign' }]
  const background = (connection: unknown) => (connection as FakeMousseConnection).sessions.get('node-studio')!.background

  it('is remembered with its side by the next launch, and leaves room for itself at the end of the thread while it shows', async () => {
    const first = renderApp({ signedIn: true, routes: THREAD })
    await waitFor(() => expect(row()).toBeInTheDocument())
    const transcript = () => document.querySelector('.m-transcript')
    expect(transcript()).not.toHaveAttribute('data-work-bubble')
    swipe(across(120))
    expect(transcript()).toHaveAttribute('data-work-bubble')
    first.unmount()
    resetWorkBubbleForTests()
    const { connection } = renderApp({ signedIn: true, routes: THREAD })
    await waitFor(() => expect(bubble()).toHaveAttribute('data-side', 'right'))
    expect(row()).toBeNull()
    expect(count()).toBe('4')
    act(() => background(connection).set('t-redesign', { subagents: [], work: { items: [], providerWork: false } }))
    await waitFor(() => expect(bubble()).toBeNull())
    expect(transcript()).not.toHaveAttribute('data-work-bubble')
  })

  it('keeps the work’s own sheet, with Stop, one tap after the row is back', async () => {
    putWorkAside()
    const { connection } = renderApp({ signedIn: true, routes: THREAD })
    await waitFor(() => expect(bubble()).toBeInTheDocument())
    fireEvent.click(bubble()!)
    fireEvent.click(row()!.querySelector('button')!)
    fireEvent.click(await screen.findByRole('button', { name: 'Stop npm test' }))
    await waitFor(() => expect(background(connection).stops.map(({ threadId }) => threadId)).toEqual(['t-redesign']))
  })

  it('does not open the thread’s page with a swipe to the right', async () => {
    renderApp({ signedIn: true, routes: THREAD })
    await waitFor(() => expect(row()).toBeInTheDocument())
    expect(document.querySelector('.m-box-bar__row[data-swipe]')).toHaveAttribute('data-no-page-swipe')
  })
})
