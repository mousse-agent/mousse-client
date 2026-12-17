import { withRelease } from '../../src/connection/threadOpening'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent } from '@testing-library/react'
import { createRoot, type Root } from 'react-dom/client'
import { installMatchMedia } from './helpers'
import { createFakeConnection } from '../../src/ui/dev/fakeConnection'
import { ThreadView } from '../../src/ui/screens/ThreadView'
import { TURN_STEP, TURN_WINDOW } from '../../src/ui/timeline/Timeline'
import { RouterProvider } from '../../src/ui/state/router'
import type { ChatItem, ThreadDisplayState } from '../../src/connection/types'

/** Turn `n`: a question and its answer. */
const turn = (n: number): ChatItem[] => [
  { id: `q${n}`, role: 'user', kind: 'message', text: `Question ${n}`, createdAt: n * 10, status: 'done' },
  { id: `a${n}`, role: 'assistant', kind: 'message', text: `Answer ${n}`, createdAt: n * 10 + 5, status: 'done' },
]
const VIEW = 500

describe('a long thread drawn as the reader scrolls up', () => {
  let root: Root | undefined
  let host: HTMLElement | undefined
  const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }

  beforeEach(() => {
    installMatchMedia()
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true
  })
  afterEach(async () => {
    await act(async () => root?.unmount())
    host?.remove()
    root = undefined
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = undefined
    vi.restoreAllMocks()
  })

  /**
   * A thread view of turns 10..59 the phone holds; the computer has 0..9, which a read brings. Laid out as a browser
   * lays it out: each message 100 tall, a spinner 40, one under another. Like Chromium, a layout that something above
   * the view grew in moves the view by as much (`browser.holds`), except at the very top.
   */
  async function open() {
    const connection = createFakeConnection({ signedIn: true, latencyMs: 0 })
    const session = await connection.openComputer('node-studio')
    let first = 10
    let notify: ((items: ChatItem[], state?: ThreadDisplayState) => void) | undefined
    const publish = () => notify?.(
      Array.from({ length: 60 - first }, (_, n) => turn(first + n)).flat(),
      { questions: [], ...(first > 0 ? { earlier: { count: first * 2, loadable: true } } : {}) },
    )
    let deliver: () => void = () => undefined
    session.openThread = (_threadId, onItems) => {
      notify = onItems
      publish()
      return withRelease(Promise.resolve(() => undefined), () => undefined)
    }
    session.loadEarlier = () => new Promise<void>((done) => {
      deliver = () => {
        first = 0
        publish()
        done()
      }
    })
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    const scroller = () => host!.querySelector<HTMLElement>('.m-thread__scroll')!
    const rows = () => Array.from(scroller().querySelectorAll('[data-item-id], .m-loading'))
    const sizeOf = (row: Element) => (row.classList.contains('m-loading') ? 40 : 100)
    const height = () => rows().reduce((sum, row) => sum + sizeOf(row), 0)
    let laid = 0
    let top = 0
    const browser = { holds: true }
    const lay = () => {
      const now = height()
      if (now !== laid && top > 0 && browser.holds) top += now - laid
      laid = now
    }
    const box = (y: number, size: number) => ({ top: y, bottom: y + size, left: 0, right: 390, width: 390, height: size, x: 0, y }) as DOMRect
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === scroller()) return box(0, VIEW)
      lay()
      // A row, or what holds rows (a turn): where its first row is.
      const target = rows().includes(this) ? this : this.querySelector('[data-item-id]')
      let y = -top
      for (const row of rows()) {
        if (row === target) return box(y, sizeOf(row))
        y += sizeOf(row)
      }
      return box(0, 0)
    })
    // Laid out before the thread is drawn, as the screen is.
    const define = (element: HTMLElement) => {
      // jsdom reads no style sheet: the box scrolls as app.css makes it.
      element.style.overflowY = 'auto'
      Object.defineProperty(element, 'clientHeight', { configurable: true, value: VIEW })
      Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => { lay(); return laid } })
      Object.defineProperty(element, 'scrollTop', {
        configurable: true,
        get: () => { lay(); return top },
        set: (value: number) => { lay(); top = Math.max(0, Math.min(value, laid - VIEW)) },
      })
    }
    const original = HTMLElement.prototype.setAttribute
    vi.spyOn(HTMLElement.prototype, 'setAttribute').mockImplementation(function (this: HTMLElement, name: string, value: string) {
      original.call(this, name, value)
      if (name === 'data-overscroll' && this.classList.contains('m-thread__scroll')) define(this)
    })
    await act(async () => root!.render(<RouterProvider><ThreadView session={session} threadId="t-long" /></RouterProvider>))
    const turns = () => host!.querySelectorAll('.m-tl-turn').length
    const rowTop = (id: string) => host!.querySelector(`[data-item-id="${id}"]`)!.getBoundingClientRect().top
    const scrollTo = async (to: number) => {
      await act(async () => {
        fireEvent.wheel(scroller(), { deltaY: -120 })
        scroller().scrollTop = to
        fireEvent.scroll(scroller())
      })
    }
    return { scroller, turns, rowTop, browser, scrollTo, deliver: () => deliver() }
  }

  it('opens on the newest turns, at the end', async () => {
    const { scroller, turns } = await open()
    expect(turns()).toBe(TURN_WINDOW)
    expect(scroller().scrollTop).toBe(TURN_WINDOW * 200 - VIEW)
  })

  it('draws older turns the phone holds as the reader nears the top, keeping what they see in place', async () => {
    const { scroller, turns, rowTop, scrollTo } = await open()
    await scrollTo(600)
    const reading = rowTop('q40')
    // Within three screens of the top: the next turns are drawn above, out of sight.
    expect(turns()).toBe(TURN_WINDOW + TURN_STEP)
    expect(rowTop('q40')).toBe(reading)
    expect(scroller().scrollTop).toBe(600 + TURN_STEP * 200)
  })

  it('lets a fling go on while older turns are drawn, never pulling the view back to where it was asked for', async () => {
    const { scroller, turns, rowTop, scrollTo } = await open()
    await scrollTo(2000)
    expect(turns()).toBe(TURN_WINDOW)
    await act(async () => {
      fireEvent.wheel(scroller(), { deltaY: -120 })
      // The fling passes three screens from the top: older turns are asked for here...
      scroller().scrollTop = 1400
      fireEvent.scroll(scroller())
      // ...and it goes on before they are drawn.
      scroller().scrollTop = 1100
      fireEvent.scroll(scroller())
    })
    expect(turns()).toBe(TURN_WINDOW + TURN_STEP)
    // Where the fling took the view, with the new turns above it; not back at 1400.
    expect(scroller().scrollTop).toBe(1100 + TURN_STEP * 200)
    expect(rowTop('q45')).toBe(-100)
  })

  it('keeps what the reader sees in place at the very top too, where the browser does not', async () => {
    const { scroller, turns, rowTop, browser, scrollTo } = await open()
    browser.holds = false
    await scrollTo(0)
    expect(turns()).toBe(TURN_WINDOW + TURN_STEP)
    expect(rowTop('q40')).toBe(0)
    expect(scroller().scrollTop).toBe(TURN_STEP * 200)
  })

  it('draws the newest turns only again at Go to latest', async () => {
    const { scroller, turns, scrollTo } = await open()
    await scrollTo(600)
    expect(turns()).toBe(TURN_WINDOW + TURN_STEP)
    await act(async () => fireEvent.click(host!.querySelector('.m-tl-jump')!))
    expect(turns()).toBe(TURN_WINDOW)
    expect(scroller().scrollTop).toBe(TURN_WINDOW * 200 - VIEW)
  })

  it('draws older turns again after Go to latest was tapped while some were about to be drawn', async () => {
    const { scroller, turns, scrollTo } = await open()
    // The reader nears the top and taps Go to latest before the older turns are drawn.
    await act(async () => {
      fireEvent.wheel(scroller(), { deltaY: -120 })
      scroller().scrollTop = 600
      fireEvent.scroll(scroller())
      fireEvent.click(host!.querySelector('.m-tl-jump')!)
    })
    expect(turns()).toBe(TURN_WINDOW)
    // Scrolling up later, and Show earlier messages, draw them.
    await scrollTo(600)
    expect(turns()).toBe(TURN_WINDOW + TURN_STEP)
    await act(async () => fireEvent.click(host!.querySelector('[data-testid="show-earlier-turns"]')!))
    expect(turns()).toBe(TURN_WINDOW + 2 * TURN_STEP)
  })

  it('reads older turns from the computer once every turn the phone holds is drawn, and draws them as they come', async () => {
    const { scroller, turns, rowTop, browser, scrollTo, deliver } = await open()
    browser.holds = false
    // Up through the turns the phone holds, a step at a time, to all 50.
    for (let step = 0; step < 10 && turns() < 50; step += 1) await scrollTo(0)
    expect(turns()).toBe(50)
    expect(host!.querySelector('.m-loading')).toBeNull()
    await scrollTo(0)
    expect(host!.querySelector('.m-loading')).not.toBeNull()
    const reading = rowTop('q10')
    await act(async () => deliver())
    // The ten turns read are drawn above, and the reader's row is where it was.
    expect(turns()).toBe(60)
    expect(rowTop('q10')).toBe(reading)
    expect(scroller().scrollTop).toBe(10 * 200 - reading)
  })
})
