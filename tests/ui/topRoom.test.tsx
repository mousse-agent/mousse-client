import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render } from '@testing-library/react'
import { useTopRoom } from '../../src/ui/hooks/useTopRoom'

const TITLE = 56
const NOTICE = 74
const VIEW = 500

/**
 * A thread as the browser lays it out, which jsdom does not: a bar over the view as tall as its title and notice, and a
 * conversation of `height` under the room left for it. `reading` is where on screen something in it is.
 */
function thread(height: number, notice = 0) {
  let resized: () => void = () => undefined
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resized = callback }
    observe() {}
    disconnect() {}
  })
  const size = { notice }
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.className === 'bar' ? TITLE + size.notice : this.className === 'm-thread-notice' ? size.notice : 0
  })
  let top = 0
  const px = (name: string) => parseFloat(root().style.getPropertyValue(name)) || 0
  const end = () => Math.max(px('--m-thread-room') + height, VIEW + px('--m-thread-over')) - VIEW
  vi.spyOn(HTMLElement.prototype, 'scrollTop', 'get').mockImplementation(() => top)
  vi.spyOn(HTMLElement.prototype, 'scrollTop', 'set').mockImplementation((value) => { top = Math.max(0, Math.min(value, end())) })
  function Thread() {
    const bar = useRef<HTMLDivElement>(null)
    const view = useRef<HTMLDivElement>(null)
    useTopRoom(bar, view)
    return <div className="thread"><div ref={bar} className="bar"><div className="m-thread-notice" /></div><div ref={view} className="view" /></div>
  }
  const { container } = render(<Thread />)
  const root = () => container.querySelector<HTMLElement>('.thread')!
  const view = container.querySelector<HTMLElement>('.view')!
  return {
    end,
    reading: () => px('--m-thread-room') - top,
    scrollTo(value: number) { view.scrollTop = value; fireEvent.scroll(view) },
    show(value: number) { size.notice = value; act(() => resized()) },
    covers: () => px('--m-thread-top'),
  }
}

describe('the offline notice over a conversation', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it.each([['at the end', 1500], ['scrolled up', 600], ['at the start', 0]])('comes without moving what is read %s', (_where, at) => {
    const it = thread(2000 - TITLE)
    it.scrollTo(at)
    const before = it.reading()
    it.show(35)
    expect(it.reading()).toBe(before)
    it.show(NOTICE)
    expect(it.reading()).toBe(before)
    expect(it.covers()).toBe(TITLE + NOTICE)
    it.show(0)
    expect(it.reading()).toBe(before)
    expect(it.covers()).toBe(TITLE)
  })

  it('leaves its room while the reader is at the very start, until they scroll past it', () => {
    const it = thread(2000)
    it.show(NOTICE)
    it.scrollTo(0)
    const before = it.reading()
    it.show(0)
    expect(it.reading()).toBe(before)
    it.scrollTo(50)
    expect(it.reading()).toBe(before - 50)
    it.scrollTo(90)
    expect(it.reading()).toBe(before - 90)
    it.scrollTo(0)
    expect(it.reading()).toBe(TITLE)
  })

  it('stays off a conversation that fits the view, and lets it scroll by as much', () => {
    const it = thread(200)
    const before = it.reading()
    it.show(NOTICE)
    expect(it.reading()).toBe(before)
    expect(it.end()).toBe(NOTICE)
    it.show(0)
    expect(it.reading()).toBe(before)
    expect(it.end()).toBe(0)
  })

  it('covers nothing in a short thread that opens with it there', () => {
    const it = thread(200, NOTICE)
    expect(it.reading()).toBe(TITLE + NOTICE)
    expect(it.end()).toBe(0)
  })
})
