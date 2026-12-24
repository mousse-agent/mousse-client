import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ROWS_MS, RowMotion, type ThreadPlaces } from '../../src/ui/sidebar/RowMotion'

const ROW = 40
const VIEW = 400

interface Played { row: string; from: Keyframe; to: Keyframe; finish: () => void; cancelled: boolean }
let played: Played[]
let measured: number

/** Rows of 40px under each other in a view of 400px, as jsdom has no layout. */
beforeEach(() => {
  played = []
  measured = 0
  vi.useFakeTimers()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('m-scroll')) return new DOMRect(0, 0, 300, VIEW)
    if (this.dataset.thread === undefined) return new DOMRect(0, 0, 300, 0)
    measured += 1
    const rows = [...document.querySelectorAll('.m-sidebar__panel > .m-sb-row')]
    return new DOMRect(0, rows.indexOf(this) * ROW - (this.closest('.m-scroll')?.scrollTop ?? 0), 300, ROW)
  })
  const running = new Map<Element, Animation[]>()
  Object.assign(HTMLElement.prototype, {
    animate(this: HTMLElement, [from, to]: Keyframe[]) {
      const animation = { id: '', playState: 'running', onfinish: null as null | (() => void), cancel: () => { entry.cancelled = true; animation.playState = 'idle' } }
      const entry: Played = { row: this.dataset.thread!, from: from!, to: to!, finish: () => { animation.playState = 'finished'; animation.onfinish?.() }, cancelled: false }
      played.push(entry)
      running.set(this, [...(running.get(this) ?? []), animation as unknown as Animation])
      return animation
    },
    getAnimations(this: HTMLElement) { return running.get(this) ?? [] },
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(HTMLElement.prototype, 'animate')
  Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations')
})

const open = vi.fn()
const ids = (count: number) => Array.from({ length: count }, (_, index) => `t${index}`)

function List({ rows, archived = [], view = 'all' }: { rows: string[]; archived?: string[]; view?: string }) {
  const places: ThreadPlaces = new Map([...rows.map((id) => [id, 'listed'] as const), ...archived.map((id) => [id, 'archived'] as const)])
  return (
    <div className="m-scroll">
      <RowMotion id="panel" labelledBy="tab" places={places} view={view}>
        {rows.map((id) => <button key={id} className="m-sb-row" data-thread={id} onClick={() => open(id)}>{id}</button>)}
      </RowMotion>
    </div>
  )
}

const without = (rows: string[], ...gone: string[]) => rows.filter((id) => !gone.includes(id))
const leaving = () => [...document.querySelectorAll<HTMLElement>('.m-sb-leaving > *')].map((row) => row.dataset.thread)
const tap = (id: string) => {
  const row = screen.getByText(id)
  fireEvent.pointerDown(row)
  fireEvent.click(row, { detail: 1 })
}

describe('RowMotion', () => {
  beforeEach(() => open.mockReset())

  it('slides the archived row away while the rows below close its space', () => {
    const rows = ids(5)
    const { rerender } = render(<List rows={rows} />)
    expect(played).toEqual([])
    rerender(<List rows={without(rows, 't1')} archived={['t1']} />)
    expect(played.map(({ row, from }) => [row, from.transform])).toEqual([
      ['t1', 'none'],
      ['t2', 'translate3d(0, 40px, 0)'],
      ['t3', 'translate3d(0, 40px, 0)'],
      ['t4', 'translate3d(0, 40px, 0)'],
    ])
    expect(played[0]!.to).toEqual({ transform: 'translate3d(-100%, 0, 0)', opacity: 0 })
    expect(leaving()).toEqual(['t1'])
    expect(document.querySelector<HTMLElement>('.m-sb-leaving > *')!.style.top).toBe('40px')
    played[0]!.finish()
    expect(leaving()).toEqual([])
  })

  it('closes the space of several rows at once', () => {
    const rows = ids(6)
    const { rerender } = render(<List rows={rows} />)
    rerender(<List rows={without(rows, 't0', 't2')} archived={['t0', 't2']} />)
    expect(played.map(({ row, from }) => [row, from.transform])).toEqual([
      ['t0', 'none'],
      ['t2', 'none'],
      ['t1', 'translate3d(0, 40px, 0)'],
      ['t3', 'translate3d(0, 80px, 0)'],
      ['t4', 'translate3d(0, 80px, 0)'],
      ['t5', 'translate3d(0, 80px, 0)'],
    ])
  })

  it('brings a refused row back over its own way out, and the rows make room', () => {
    const rows = ids(3)
    const { rerender } = render(<List rows={rows} />)
    rerender(<List rows={without(rows, 't0')} archived={['t0']} />)
    const first = played.splice(0)
    rerender(<List rows={rows} />)
    expect(leaving()).toEqual([])
    expect(first.filter(({ row }) => row !== 't0').every(({ cancelled }) => cancelled)).toBe(true)
    expect(played.map(({ row, from, to }) => [row, from.transform, to.transform])).toEqual([
      ['t0', 'translate3d(0px, 0, 0)', 'none'],
      ['t1', 'translate3d(0, -40px, 0)', 'none'],
      ['t2', 'translate3d(0, -40px, 0)', 'none'],
    ])
  })

  it('moves only the rows in view of a long list and measures each row once before and once after', () => {
    const rows = ids(300)
    const { rerender } = render(<List rows={rows} />)
    rerender(<List rows={without(rows, 't2')} archived={['t2']} />)
    expect(played.map(({ row }) => row)).toEqual(['t2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't10'])
    expect(measured).toBe(300 + 299)
  })

  it('keeps the rows in view where they are when a row above the view leaves', () => {
    const rows = ids(100)
    const { container, rerender } = render(<List rows={rows} />)
    const scroller = container.querySelector('.m-scroll')!
    scroller.scrollTop = 800
    rerender(<List rows={without(rows, 't3')} archived={['t3']} />)
    expect(scroller.scrollTop).toBe(760)
    expect(played).toEqual([])
  })

  it('brings the first row in view back into view, not above it', () => {
    const rows = ids(100)
    const { container, rerender } = render(<List rows={rows} />)
    const scroller = container.querySelector('.m-scroll')!
    scroller.scrollTop = 800
    rerender(<List rows={without(rows, 't20')} archived={['t20']} />)
    expect(scroller.scrollTop).toBe(800)
    played = []
    rerender(<List rows={rows} />)
    expect(scroller.scrollTop).toBe(800)
    expect(played.slice(0, 2).map(({ row, from }) => [row, from.transform])).toEqual([['t20', 'translate3d(0px, 0, 0)'], ['t21', 'translate3d(0, -40px, 0)']])
  })

  it('plays a row out of the list and into an open Archived', () => {
    const page = (rows: string[], archived: string[]) => (
      <div className="m-scroll">
        <RowMotion id="panel" labelledBy="tab" view="all" places={new Map([...rows.map((id) => [id, 'listed'] as const), ...archived.map((id) => [id, 'archived'] as const)])}>
          {rows.map((id) => <button key={id} className="m-sb-row" data-thread={id}>{id}</button>)}
          {archived.map((id) => <button key={`archived-${id}`} className="m-sb-row" data-thread={id}>{id}</button>)}
        </RowMotion>
      </div>
    )
    const { rerender } = render(page(['t0', 't1'], ['t2']))
    rerender(page(['t1'], ['t0', 't2']))
    expect(leaving()).toEqual(['t0'])
    expect(played.filter(({ row }) => row === 't0').map(({ from }) => from)).toEqual([{ transform: 'none', opacity: 1 }, { opacity: 0, transform: 'translate3d(-30%, 0, 0)' }])
  })

  it('leaves no row behind on another tab, and gives the scroll position back when it goes', () => {
    const rows = ids(3)
    const { container, rerender } = render(<List rows={rows} />)
    const scroller = container.querySelector<HTMLElement>('.m-scroll')!
    rerender(<List rows={without(rows, 't1')} archived={['t1']} />)
    expect(leaving()).toEqual(['t1'])
    expect(scroller.style.overflowAnchor).toBe('none')
    rerender(<List rows={without(rows, 't1')} archived={['t1']} view="bots" />)
    expect(leaving()).toEqual([])
    cleanup()
    expect(scroller.style.overflowAnchor).toBe('')
  })

  it('does not move the rows when only what the list shows changed, or a thread is new', () => {
    const rows = ids(5)
    const { rerender } = render(<List rows={rows} />)
    rerender(<List rows={without(rows, 't1')} archived={['t1']} view="search" />)
    rerender(<List rows={[...without(rows, 't1'), 'new']} archived={['t1']} view="search" />)
    expect(played).toEqual([])
  })

  it('moves nothing for someone who asked for less motion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const rows = ids(5)
    const { rerender } = render(<List rows={rows} />)
    rerender(<List rows={without(rows, 't1')} archived={['t1']} />)
    expect(played).toEqual([])
    expect(leaving()).toEqual([])
  })

  it('drops a tap for as long as a slow phone still moves the rows', () => {
    const rows = ids(5)
    const { rerender } = render(<List rows={rows} />)
    rerender(<List rows={without(rows, 't1')} archived={['t1']} />)
    act(() => { vi.advanceTimersByTime(ROWS_MS * 3) })
    tap('t2')
    expect(open).not.toHaveBeenCalled()
    for (const { finish } of played) finish()
    tap('t2')
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('opens nothing for a tap while the rows move, but does for a keyboard and right after', () => {
    const rows = ids(5)
    const { rerender } = render(<List rows={rows} />)
    tap('t2')
    expect(open).toHaveBeenCalledTimes(1)
    rerender(<List rows={without(rows, 't1')} archived={['t1']} />)
    tap('t2')
    expect(open).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByText('t2'), { detail: 0 })
    expect(open).toHaveBeenCalledTimes(2)
    // Pressed while they moved, lifted after.
    fireEvent.pointerDown(screen.getByText('t3'))
    for (const { finish } of played) finish()
    fireEvent.click(screen.getByText('t3'), { detail: 1 })
    expect(open).toHaveBeenCalledTimes(2)
    tap('t3')
    expect(open).toHaveBeenCalledTimes(3)
  })
})
