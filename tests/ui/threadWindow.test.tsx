import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent } from '@testing-library/react'
import { useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { installMatchMedia } from './helpers'
import { createFakeConnection } from '../../src/ui/dev/fakeConnection'
import { ThreadView } from '../../src/ui/screens/ThreadView'
import { SavedThreadPreview } from '../../src/ui/screens/SavedThreadPreview'
import type { ReadingPlace } from '../../src/ui/lib/readingPlace'
import type { ComputerSession } from '../../src/connection/types'
import { SETTLED_MS } from '../../src/ui/lib/keepInPlace'
import { TURN_STEP, TURN_WINDOW } from '../../src/ui/timeline/Timeline'
import { RouterProvider } from '../../src/ui/state/router'
import type { ChatItem, ThreadDisplayState } from '../../src/connection/types'

/** Turn `n`: a question and its answer. */
const turn = (n: number): ChatItem[] => [
  { id: `q${n}`, role: 'user', kind: 'message', text: `Question ${n}`, createdAt: n * 10, status: 'done' },
  { id: `a${n}`, role: 'assistant', kind: 'message', text: `Answer ${n}`, createdAt: n * 10 + 5, status: 'done' },
]
const VIEW = 500

/** The saved copy of a thread, then the live thread in its place, as the thread's screen shows them. */
function Pane({ session, saved, grant = 0 }: { session?: ComputerSession; saved?: ChatItem[]; grant?: number }) {
  const place = useRef<ReadingPlace>()
  return session ? <ThreadView key={grant} session={session} threadId="t-long" place={place} /> : <SavedThreadPreview threadId="t-long" items={saved!} computerName="Studio" place={place} />
}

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
   * the view grew in moves the view by as much (`browser.holds`), except at the very top. With `saved`, the saved copy
   * of these turns shows first, until `connect`.
   */
  async function open({ saved, last = 60 }: { saved?: [number, number]; last?: number } = {}) {
    const connection = createFakeConnection({ signedIn: true, latencyMs: 0 })
    const session = await connection.openComputer('node-studio')
    let first = 10
    let notify: ((items: ChatItem[], state?: ThreadDisplayState) => void) | undefined
    const publish = (items?: ChatItem[], state?: Partial<ThreadDisplayState>) => notify?.(
      items ?? Array.from({ length: last - first }, (_, n) => turn(first + n)).flat(),
      { questions: [], ...(first > 0 ? { earlier: { count: first * 2, loadable: true } } : {}), ...state },
    )
    let deliver: () => void = () => undefined
    session.openThread = (_threadId, onItems) => {
      notify = onItems
      publish()
      return () => undefined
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
    const sizeOf = (row: Element) => (row.classList.contains('m-loading') ? 40 : row.closest('[data-saved-copy]') ? 100 : browser.sizes.get(row.getAttribute('data-item-id')!) ?? browser.row)
    const height = () => rows().reduce((sum, row) => sum + sizeOf(row), 0)
    let laid = 0
    let top = 0
    const browser = { holds: true, row: 100, sizes: new Map<string, number>() }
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
        if (row === target) return box(y, target === this ? sizeOf(row) : rows().filter((entry) => this.contains(entry)).reduce((sum, entry) => sum + sizeOf(entry), 0))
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
    const connect = (grant?: number) => act(async () => root!.render(<RouterProvider><Pane session={session} grant={grant} /></RouterProvider>))
    if (saved) await act(async () => root!.render(<RouterProvider><Pane saved={Array.from({ length: saved[1] - saved[0] }, (_, n) => turn(saved[0] + n)).flat()} /></RouterProvider>))
    else await connect()
    const turns = () => host!.querySelectorAll('.m-tl-turn').length
    const rowTop = (id: string) => host!.querySelector(`[data-item-id="${id}"]`)!.getBoundingClientRect().top
    const scrollTo = async (to: number) => {
      await act(async () => {
        fireEvent.wheel(scroller(), { deltaY: -120 })
        scroller().scrollTop = to
        fireEvent.scroll(scroller())
      })
    }
    const show = (items: ChatItem[], state?: Partial<ThreadDisplayState>) => act(async () => publish(items, state))
    return { scroller, turns, rowTop, browser, scrollTo, connect, show, deliver: () => deliver() }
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

  it('keeps what the reader sees in place while a turn further up is drawn at its real height right after a load', async () => {
    const observers = new Set<() => void>()
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: () => void) {}
      observe() { observers.add(this.callback) }
      unobserve() {}
      disconnect() { observers.delete(this.callback) }
    })
    const { turns, rowTop, browser, scrollTo } = await open()
    await scrollTo(1400)
    expect(turns()).toBe(TURN_WINDOW + TURN_STEP)
    const reading = rowTop('q47')
    // A turn between the newly drawn ones and the view turns out taller. The browser makes up for it by itself.
    browser.sizes.set('a42', 148)
    await act(async () => { for (const callback of [...observers]) callback() })
    expect(rowTop('q47')).toBe(reading)
    vi.unstubAllGlobals()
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
    await act(async () => fireEvent.click(host!.querySelector('.m-to-latest')!))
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
      fireEvent.click(host!.querySelector('.m-to-latest')!)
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

  const held = Array.from({ length: 50 }, (_, n) => turn(10 + n)).flat()
  const shows = (id: string) => host!.querySelector(`[data-item-id="${id}"]`) !== null

  it('leaves out none of the drawn turns as new ones come, while the reader is away from the end', async () => {
    const { rowTop, turns, browser, scrollTo, show } = await open()
    await scrollTo(1600)
    // What comes is below the view: the browser has nothing to make up for.
    browser.holds = false
    const reading = rowTop('q48')
    await show([...held, ...Array.from({ length: 12 }, (_, n) => turn(60 + n)).flat()])
    expect(rowTop('q48')).toBe(reading)
    expect(turns()).toBe(TURN_WINDOW + 12)
    // Back at the latest, the newest turns are drawn.
    await act(async () => fireEvent.click(host!.querySelector('.m-to-latest')!))
    expect(turns()).toBe(TURN_WINDOW)
  })

  it('leaves the turn the reader is in as it is when it ends, and folds its work once they go to the latest', async () => {
    const { rowTop, browser, scrollTo, scroller, show } = await open()
    const running: ChatItem[] = [turn(60)[0]!, ...Array.from({ length: 12 }, (_, n): ChatItem => ({ id: `w${n}`, role: 'assistant', kind: 'message', text: `Step ${n}`, createdAt: 700 + n, status: 'done' }))]
    const done: ChatItem[] = [...running, { id: 'a60', role: 'assistant', kind: 'message', text: 'All done', createdAt: 800, status: 'done' }]
    await show([...held, ...running], { phase: 'thinking' })
    await scrollTo(scroller().scrollHeight - VIEW - 400)
    const row = host!.querySelector('[data-item-id="w5"]')
    const reading = rowTop('w5')
    browser.holds = false
    await show([...held, ...done])
    expect(host!.querySelector('[data-item-id="w5"]')).toBe(row)
    expect(rowTop('w5')).toBe(reading)
    await act(async () => fireEvent.click(host!.querySelector('.m-to-latest')!))
    expect(shows('w5')).toBe(false)
    expect(shows('a60')).toBe(true)
  })

  /** A run of twelve messages in the turn of question 60: the prompt's, or one that a result woke. While it is at work only its first message names it. */
  const run = (name: string, from: number, live = false): ChatItem[] => [
    name === 'a' ? { ...turn(60)[0]!, turnId: name } : { id: `n${name}`, role: 'user', kind: 'message', text: '<mousse_notice kind="subagent_result">done</mousse_notice>', createdAt: from, status: 'done', turnId: name, notice: { subagent: [{ delegationId: name, childThreadId: name, title: 'Review', runStatus: 'completed', fullyShown: true }] } },
    ...Array.from({ length: 12 }, (_, n): ChatItem => ({ id: `${name}${n}`, role: 'assistant', kind: 'message', text: `${name}${n}`, createdAt: from + 1 + n, status: 'done', ...(live ? {} : { turnId: name }) })),
  ]
  const at = (runId: string, turnStartedAt: number) => ({ phase: 'thinking' as const, runId, turnStartedAt })

  it('leaves open the run the reader is in as it ends, and neither what the turn said before it nor what it says next', async () => {
    const { rowTop, browser, scrollTo, scroller, show } = await open()
    await show([...held, ...run('a', 700)])
    expect(shows('a5')).toBe(false)
    await show([...held, ...run('a', 700), ...run('b', 800, true)], at('b', 800))
    expect(shows('a5')).toBe(false)
    await scrollTo(scroller().scrollHeight - VIEW - 400)
    const reading = rowTop('b6')
    browser.holds = false
    await show([...held, ...run('a', 700), ...run('b', 800)])
    expect(rowTop('b6')).toBe(reading)
    expect([shows('a5'), shows('b0')]).toEqual([false, true])
    // It is woken again, and once more, below what the reader reads.
    for (const [index, name] of ['c', 'd', 'e', 'f', 'g', 'h'].entries()) {
      const before = ['c', 'd', 'e', 'f', 'g', 'h'].slice(0, index).flatMap((earlier, n) => run(earlier, 900 + n * 100))
      const from = 900 + index * 100
      await show([...held, ...run('a', 700), ...run('b', 800), ...before, ...run(name, from, true)], at(name, from))
      expect(shows(`${name}0`)).toBe(true)
      await show([...held, ...run('a', 700), ...run('b', 800), ...before, ...run(name, from)])
      expect(rowTop('b6')).toBe(reading)
      expect([shows('a5'), shows('b0'), shows(`${name}0`), shows(`${name}11`)]).toEqual([false, true, false, true])
    }
    await act(async () => fireEvent.click(host!.querySelector('.m-to-latest')!))
    expect([shows('b0'), shows('b11'), shows('h11')]).toEqual([false, false, true])
  })

  it('leaves an answer in full under its reader when the next one comes, and makes it a row once they go to the latest', async () => {
    const { rowTop, browser, scrollTo, scroller, show } = await open()
    const long = (id: string, runId: string, createdAt: number): ChatItem => ({ id, role: 'assistant', kind: 'message', text: 'What was found, and what was done about it since.\n'.repeat(9), createdAt, status: 'done', turnId: runId })
    const woken = run('c', 900)[0]!
    const first = [...held, { ...turn(60)[0]!, turnId: 'a' }, long('a-says', 'a', 701), run('b', 800)[0]!, long('b-says', 'b', 801)]
    const titles = () => host!.querySelectorAll('[data-testid="older-answer"]').length
    browser.sizes.set('b-says', 1200)
    await show(first)
    expect([shows('a-says'), shows('b-says'), titles()]).toEqual([false, true, 1])
    await show([...first, woken], at('c', 900))
    await scrollTo(scroller().scrollHeight - VIEW - 700)
    const reading = rowTop('b-says')
    browser.holds = false
    await show([...first, woken, long('c-says', 'c', 901)])
    expect(rowTop('b-says')).toBe(reading)
    expect([shows('b-says'), shows('c-says'), titles()]).toEqual([true, true, 1])
    await act(async () => fireEvent.click(host!.querySelector('.m-to-latest')!))
    expect([shows('b-says'), shows('c-says'), titles()]).toEqual([false, true, 2])
    // One who follows the end has the newest answer in full, and the one before it as a row, at once.
    const again = run('d', 1000)[0]!
    await show([...first, woken, long('c-says', 'c', 901), again], at('d', 1000))
    await show([...first, woken, long('c-says', 'c', 901), again, long('d-says', 'd', 1001)])
    expect([shows('c-says'), shows('d-says'), titles()]).toEqual([false, true, 3])
  })

  const answer = (name: string, n: number): ChatItem => ({ id: `${name}-says`, role: 'assistant', kind: 'message', text: `This is answer ${name}.\n\n${'What was found, and what was done about it since.\n\n'.repeat(5)}`, createdAt: 700 + n * 100 + 50, status: 'done', turnId: name })
  const answers = (names: string) => [...names].flatMap((name, n) => [run(name, 700 + n * 100)[0]!, answer(name, n)])
  const older = () => [...host!.querySelectorAll('[data-testid="older-answer"]')].map((row) => row.textContent)

  it('leaves the row of an answer under its reader when the next one makes it one of the oldest', async () => {
    const { browser, scrollTo, scroller, show } = await open()
    const four = [...held, ...answers('abcd')]
    await show([...four, run('e', 1100)[0]!], at('e', 1100))
    expect(older()).toEqual(['This is answer a', 'This is answer b', 'This is answer c'])
    browser.sizes.set('d-says', 1200)
    await scrollTo(scroller().scrollHeight - VIEW - 700)
    browser.holds = false
    await show([...held, ...answers('abcde')])
    expect(older()).toEqual(['This is answer a', 'This is answer b', 'This is answer c'])
    expect(shows('d-says')).toBe(true)
    await act(async () => fireEvent.click(host!.querySelector('.m-to-latest')!))
    expect(older()).toEqual(['This is answer b', 'This is answer c', 'This is answer d'])
    expect(shows('d-says')).toBe(false)
  })

  it('makes what it left open under the reader a row at the latest, also when the prompt came since', async () => {
    const { browser, scrollTo, scroller, show } = await open()
    const note: ChatItem = { id: 'local-earlier', role: 'system', text: 'Earlier messages', createdAt: 1, status: 'done' }
    const partial = (names: string) => [note, ...answers(names).slice(1)]
    await show([...partial('ab'), run('c', 900)[0]!], at('c', 900))
    browser.sizes.set('b-says', 1200)
    await scrollTo(scroller().scrollHeight - VIEW - 700)
    browser.holds = false
    await show(partial('abc'))
    expect([shows('b-says'), older()]).toEqual([true, ['This is answer a']])
    await show([...held, ...answers('abc')])
    expect([shows('b-says'), older()]).toEqual([true, ['This is answer a']])
    await act(async () => fireEvent.click(host!.querySelector('.m-to-latest')!))
    expect([shows('b-says'), older()]).toEqual([false, ['This is answer a', 'This is answer b']])
  })

  it('reads on for a reader at the top while what comes is all behind the line of a finished turn', async () => {
    const { scrollTo, show, deliver } = await open()
    const note: ChatItem = { id: 'local-earlier', role: 'system', text: 'Earlier messages', createdAt: 1, status: 'done' }
    const earlier = { earlier: { count: 100, loadable: true } }
    const long = run('a', 700).slice(1)
    await show([note, ...long, ...Array.from({ length: 10 }, (_, n) => turn(80 + n)).flat()], earlier)
    await scrollTo(0)
    expect(host!.querySelector('.m-loading')).not.toBeNull()
    await act(async () => deliver())
    expect(shows('a5')).toBe(false)
  })

  it('folds the work of a turn that ends while the view follows the end, or while the reader is in another turn', async () => {
    const { scrollTo, show } = await open()
    const running = (n: number): ChatItem[] => [turn(n)[0]!, { id: `w${n}`, role: 'assistant', kind: 'message', text: 'Step', createdAt: n * 10 + 1, status: 'done' }]
    await show([...held, ...running(60)], { phase: 'thinking' })
    await show([...held, ...running(60), turn(60)[1]!])
    expect(shows('w60')).toBe(false)
    await show([...held, ...turn(60), ...running(61)], { phase: 'thinking' })
    await scrollTo(2000)
    await show([...held, ...turn(60), ...running(61), turn(61)[1]!])
    expect(shows('w61')).toBe(false)
  })

  it.each([
    ['with what came since', [10, 58] as [number, number], 1700],
    ['far up among turns the live thread does not draw at first', [10, 60] as [number, number], 300],
  ])('goes on where the reader was when the live thread takes the place of its saved copy, %s', async (_why, saved, to) => {
    const { rowTop, scroller, scrollTo, connect } = await open({ saved })
    if (to < 1000) await act(async () => fireEvent.click(host!.querySelector('[data-testid="show-earlier-turns"]')!))
    await scrollTo(to)
    const top = Array.from(host!.querySelectorAll('[data-item-id]')).find((row) => row.getBoundingClientRect().bottom > 0)!.getAttribute('data-item-id')!
    const reading = rowTop(top)
    await connect()
    expect(host!.querySelector('[data-saved-copy]')).toBeNull()
    expect(rowTop(top)).toBe(reading)
    expect(scroller().scrollTop).toBeLessThan(scroller().scrollHeight - VIEW)
    expect(host!.querySelector('.m-to-latest')!.hasAttribute('data-hidden')).toBe(false)
  })

  it('goes on where the reader was when the live thread opens anew', async () => {
    const { rowTop, scrollTo, connect } = await open()
    await scrollTo(1700)
    const reading = rowTop('q48')
    await connect(1)
    expect(rowTop('q48')).toBe(reading)
  })

  it('stays where the reader was in a short thread too, whose guessed heights end there at first', async () => {
    const observers: Array<() => void> = []
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: () => void) {}
      observe() { if (!observers.includes(this.callback)) observers.push(this.callback) }
      unobserve() {}
      disconnect() { observers.splice(observers.indexOf(this.callback) >>> 0, 1) }
    })
    const resized = () => act(async () => { for (const callback of [...observers]) callback() })
    const { scroller, browser, scrollTo, connect } = await open({ saved: [10, 14], last: 14 })
    await scrollTo(150)
    // Its turns are drawn at a guessed height first: the reader's place is at the end of that.
    browser.holds = false
    browser.row = 65
    await connect()
    // Some are drawn at their real height, then the rest: the view moves down with them, to the end again.
    browser.row = 70
    await resized()
    expect(scroller().scrollTop).toBe(scroller().scrollHeight - VIEW)
    await act(async () => { fireEvent.scroll(scroller()) })
    browser.row = 100
    await resized()
    expect(scroller().scrollTop).toBe(150)
    // Nor does it go to the end once the place is no longer held.
    await act(async () => { await new Promise((done) => setTimeout(done, SETTLED_MS + 50)) })
    await resized()
    expect(scroller().scrollTop).toBe(150)
    vi.unstubAllGlobals()
  })

  it('opens the live thread on its end when the reader never left the end of its saved copy', async () => {
    const { scroller, connect } = await open({ saved: [10, 58] })
    await connect()
    expect(scroller().scrollTop).toBe(scroller().scrollHeight - VIEW)
  })
})
