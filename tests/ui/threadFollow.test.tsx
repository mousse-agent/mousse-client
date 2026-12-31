import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { createRoot, type Root } from 'react-dom/client'
import { dragConversation, installMatchMedia, renderApp } from './helpers'
import { PULLED_EVENT } from '../../src/ui/lib/touches'
import { FOLD_OPEN_EVENT } from '../../src/ui/components/FoldedText'
import { createFakeConnection } from '../../src/ui/dev/fakeConnection'
import { ThreadView } from '../../src/ui/screens/ThreadView'
import { SavedThreadPreview } from '../../src/ui/screens/SavedThreadPreview'
import { render } from '@testing-library/react'
import { RouterProvider } from '../../src/ui/state/router'
import type { ChatItem, ThreadDisplayState } from '../../src/connection/types'
import { registerQuote, resetQuoteRegistry } from '../../src/ui/lib/composerQuotes'

/**
 * jsdom draws nothing: the scroller gets a height the test sets, a view 500 tall, and a scroll position kept between
 * 0 and the end, as a browser keeps it.
 */
function layout(scroller: HTMLElement, height: number) {
  const view = { height, top: 0 }
  Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => view.height })
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 })
  Object.defineProperty(scroller, 'scrollTop', {
    configurable: true,
    get: () => view.top,
    set: (value: number) => { view.top = Math.max(0, Math.min(value, view.height - 500)) },
  })
  return { view, end: () => view.height - 500 }
}

/** jsdom has no ResizeObserver: this one records what is observed, and `resized` says when a size changed. */
function observeSizes() {
  type Changed = (changes: Array<{ target: Element }>) => void
  const observers: Array<{ callback: Changed; targets: Element[] }> = []
  vi.stubGlobal('ResizeObserver', class {
    private readonly entry: { callback: Changed; targets: Element[] }
    constructor(callback: Changed) {
      this.entry = { callback, targets: [] }
      observers.push(this.entry)
    }
    observe(target: Element) { this.entry.targets.push(target) }
    unobserve() {}
    disconnect() { this.entry.targets = [] }
  })
  // What `target` is in grows with it.
  return (target: Element) => { for (const observer of observers) if (observer.targets.some((observed) => observed.contains(target))) observer.callback([{ target }]) }
}

async function open(options: { tickMs?: number } = {}) {
  renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }], ...options })
  await screen.findByLabelText('Message')
  await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading thread' })).not.toBeInTheDocument())
  await screen.findByRole('button', { name: /^Thread settings: / })
  const scroller = document.querySelector<HTMLElement>('.m-thread__scroll')!
  return { scroller, transcript: scroller.querySelector('.m-transcript')! }
}

const jumpShown = () => !document.querySelector('.m-to-latest')!.hasAttribute('data-hidden')

function send(text: string) {
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
}

describe('following the end of a thread', () => {
  beforeEach(() => installMatchMedia())
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

  it('lands a reader who scrolled up exactly on the end when they send, though what is above the end is drawn taller after the jump', async () => {
    const resized = observeSizes()
    const { scroller, transcript } = await open()
    const { view, end } = layout(scroller, 4000)
    scroller.scrollTop = end()
    dragConversation(scroller, 1500)
    expect(jumpShown()).toBe(true)
    send('Hello')
    expect(scroller.scrollTop).toBe(end())
    // A turn the reader had not seen since it ended is drawn at its real height only once the view reaches it: the
    // conversation grows 1200 px above the end, and the view, kept in place, is short of it. That is not the reader.
    view.height += 1200
    fireEvent.scroll(scroller)
    resized(transcript)
    expect(scroller.scrollTop).toBe(end())
    expect(jumpShown()).toBe(false)
    // The reply that follows keeps the view on the end.
    await waitFor(() => expect(screen.getAllByText('Hello').length).toBeGreaterThan(0))
    view.height += 300
    resized(transcript)
    expect(scroller.scrollTop).toBe(end())
  })

  it('leaves a reader who moves up even a little while a reply streams, until they come back to the end', async () => {
    const resized = observeSizes()
    const { scroller, transcript } = await open({ tickMs: 150 })
    const { view, end } = layout(scroller, 3000)
    send('Long job')
    await screen.findByRole('button', { name: 'Stop' })
    expect(scroller.scrollTop).toBe(end())
    dragConversation(scroller, 30)
    const reading = scroller.scrollTop
    expect(reading).toBe(end() - 30)
    expect(jumpShown()).toBe(true)
    // The reply grows under them, word by word: nothing moves the reader.
    const reply = document.querySelector('[data-role="assistant"][aria-busy="true"]')!
    const words = reply.textContent
    view.height += 200
    resized(transcript)
    await waitFor(() => expect(reply.textContent).not.toBe(words))
    expect(scroller.scrollTop).toBe(reading)
    // Back at the end, the view follows the reply again.
    dragConversation(scroller, -(end() - reading))
    expect(jumpShown()).toBe(false)
    view.height += 200
    resized(transcript)
    expect(scroller.scrollTop).toBe(end())
  })

  it('stays while something at the end is unfolded, and follows the end again once it is folded', async () => {
    const resized = observeSizes()
    const { scroller, transcript } = await open()
    const { view, end } = layout(scroller, 3000)
    scroller.scrollTop = end()
    const reading = scroller.scrollTop
    act(() => { transcript.dispatchEvent(new CustomEvent(FOLD_OPEN_EVENT, { bubbles: true })) })
    view.height = 3216
    act(() => resized(transcript))
    expect(scroller.scrollTop).toBe(reading)
    expect(jumpShown()).toBe(true)
    view.height = 3000
    act(() => resized(transcript))
    expect(scroller.scrollTop).toBe(reading)
    expect(jumpShown()).toBe(false)
    view.height = 3400
    act(() => resized(transcript))
    expect(scroller.scrollTop).toBe(end())
  })

  it('leaves a reader who scrolls up with the finger on an applet, and only when that moved the view', async () => {
    const resized = observeSizes()
    const { scroller, transcript } = await open()
    const { view, end } = layout(scroller, 3000)
    act(() => resized(transcript))
    const pulled = () => act(() => { transcript.dispatchEvent(new CustomEvent(PULLED_EVENT, { bubbles: true })) })
    // The applet took the drag itself (a map, a slider), while the conversation grew below.
    view.height = 3100
    pulled()
    expect(jumpShown()).toBe(false)
    act(() => resized(transcript))
    expect(scroller.scrollTop).toBe(end())
    scroller.scrollTop = end() - 40
    pulled()
    expect(jumpShown()).toBe(true)
    const reading = scroller.scrollTop
    view.height = 3400
    act(() => resized(transcript))
    expect(scroller.scrollTop).toBe(reading)
  })

  it('does not follow the end again when the keyboard closes on a reader who moved up after an unfold', async () => {
    const resized = observeSizes()
    const { scroller, transcript } = await open()
    const { view, end } = layout(scroller, 3000)
    scroller.scrollTop = end()
    act(() => { transcript.dispatchEvent(new CustomEvent(FOLD_OPEN_EVENT, { bubbles: true })) })
    view.height = 3216
    act(() => resized(transcript))
    const taller = () => {
      const reading = view.top
      // The view grows until the end is in it.
      Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: view.height - reading })
      act(() => resized(scroller))
      Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 })
      expect(jumpShown()).toBe(true)
      view.height += 300
      act(() => resized(transcript))
      expect(scroller.scrollTop).toBe(reading)
    }
    taller()
    // Go to latest was the reader's choice: what was unfolded before no longer counts.
    fireEvent.click(screen.getByRole('button', { name: 'Go to latest' }))
    expect(jumpShown()).toBe(false)
    dragConversation(scroller, 50)
    expect(jumpShown()).toBe(true)
    taller()
  })

  it('leaves a reader who moves up though what is under the finger is redrawn as the reply streams', async () => {
    const resized = observeSizes()
    const { scroller, transcript } = await open()
    const { view, end } = layout(scroller, 3000)
    scroller.scrollTop = end()
    const words = transcript.appendChild(document.createElement('p'))
    const fire = (type: string, y: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [{ identifier: 1, clientX: 100, clientY: y }] })
      act(() => { words.dispatchEvent(event) })
    }
    fire('touchstart', 300)
    words.remove()
    fire('touchmove', 340)
    scroller.scrollTop -= 40
    fireEvent.scroll(scroller)
    fire('touchend', 340)
    expect(jumpShown()).toBe(true)
    view.height += 400
    resized(transcript)
    expect(scroller.scrollTop).toBe(end() - 440)
  })

  it('stops a long reply with its top under the header and lets it grow below, until the reader asks for the latest', async () => {
    const resized = observeSizes()
    const { scroller, transcript } = await open({ tickMs: 150 })
    const { view, end } = layout(scroller, 3000)
    send('Long job')
    await screen.findByRole('button', { name: 'Stop' })
    expect(scroller.scrollTop).toBe(end())
    // The reply starts at 3000; jsdom draws nothing, so its box is set here.
    const reply = await waitFor(() => document.querySelector('[data-role="assistant"][aria-busy="true"]')!.getAttribute('data-item-id')!)
    const original = Element.prototype.getBoundingClientRect
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this.getAttribute('data-item-id') === reply ? { top: 3000 - view.top, bottom: view.height - view.top, height: view.height - 3000 } as DOMRect : original.call(this)
    })
    // While it fits, the view follows the end as before.
    view.height = 3300
    resized(transcript)
    expect(scroller.scrollTop).toBe(end())
    expect(jumpShown()).toBe(false)
    // Taller than the view: its top stays just under the header, and it grows below.
    view.height = 4000
    act(() => resized(transcript))
    expect(scroller.scrollTop).toBe(3000 - 8)
    expect(jumpShown()).toBe(true)
    view.height = 5000
    fireEvent.scroll(scroller)
    resized(transcript)
    expect(scroller.scrollTop).toBe(3000 - 8)
    // Go to latest goes to the end, and follows it from there: the reply is not stopped on again.
    fireEvent.click(screen.getByRole('button', { name: 'Go to latest' }))
    expect(scroller.scrollTop).toBe(end())
    expect(jumpShown()).toBe(false)
    view.height = 5400
    act(() => resized(transcript))
    expect(scroller.scrollTop).toBe(end())
  })

  it('keeps following through a sideways swipe or a tap on a message', async () => {
    const resized = observeSizes()
    const { scroller, transcript } = await open()
    const { view, end } = layout(scroller, 3000)
    scroller.scrollTop = end()
    // Swipe to reply moves across; a tap barely moves.
    dragConversation(scroller, 6, 80)
    dragConversation(scroller, 0, 3)
    expect(jumpShown()).toBe(false)
    view.height += 400
    resized(transcript)
    expect(scroller.scrollTop).toBe(end())
  })

  it('keeps following when a finger scrolls a box inside the conversation that scrolls on its own', async () => {
    const resized = observeSizes()
    const { scroller, transcript } = await open()
    const { view, end } = layout(scroller, 3000)
    scroller.scrollTop = end()
    // An open group of work rows, scrolled part way: a finger on it scrolls the group, not the conversation.
    const group = transcript.appendChild(document.createElement('div'))
    group.style.overflowY = 'auto'
    Object.defineProperty(group, 'scrollHeight', { configurable: true, value: 600 })
    Object.defineProperty(group, 'clientHeight', { configurable: true, value: 200 })
    group.scrollTop = 300
    dragConversation(scroller, 60, 0, group)
    expect(group.scrollTop).toBe(240)
    expect(jumpShown()).toBe(false)
    view.height += 400
    resized(transcript)
    expect(scroller.scrollTop).toBe(end())
  })

  it('does not follow again when a taller view pulls a reader who moved up back to the end', async () => {
    const resized = observeSizes()
    const { scroller, transcript } = await open()
    const view = { height: 3000, client: 500, top: 0 }
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => view.height })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => view.client })
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => view.top,
      set: (value: number) => { view.top = Math.max(0, Math.min(value, view.height - view.client)) },
    })
    scroller.scrollTop = 2500
    dragConversation(scroller, 50)
    expect(jumpShown()).toBe(true)
    // The keyboard closes: the view is 100 px taller, and the browser pulls it back to the new end. The reader did not.
    view.client = 600
    scroller.scrollTop = view.top
    fireEvent.scroll(scroller)
    resized(scroller)
    expect(scroller.scrollTop).toBe(2400)
    expect(jumpShown()).toBe(true)
    view.height += 300
    resized(transcript)
    expect(scroller.scrollTop).toBe(2400)
  })

  it('takes the reader to the end at once with Go to latest, and follows from there', async () => {
    const resized = observeSizes()
    const { scroller, transcript } = await open()
    const { view, end } = layout(scroller, 3000)
    scroller.scrollTop = end()
    dragConversation(scroller, 900)
    fireEvent.click(screen.getByRole('button', { name: 'Go to latest' }))
    expect(scroller.scrollTop).toBe(end())
    expect(jumpShown()).toBe(false)
    view.height += 800
    fireEvent.scroll(scroller)
    resized(transcript)
    expect(scroller.scrollTop).toBe(end())
  })

  it('lets a live turn remember its drawn height, so one that ends off screen keeps it', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/ui/theme/timeline.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const remembering = [...css.matchAll(/([^{}]+)\{[^}]*contain-intrinsic-size:\s*auto\b/g)].map((rule) => rule[1]!.trim())
    const live = document.createElement('div')
    live.className = 'm-tl-turn'
    expect(remembering.some((selector) => live.matches(selector))).toBe(true)
  })
})

describe('a saved copy shown while the computer connects', () => {
  beforeEach(() => installMatchMedia())
  afterEach(() => vi.unstubAllGlobals())

  it('opens on the end and stays there as the turns near it are drawn at their real heights, until the reader moves', () => {
    const resized = observeSizes()
    const saved: ChatItem[] = Array.from({ length: 6 }, (_, n) => ({ id: `s${n}`, role: n % 2 ? 'assistant' : 'user', text: `Saved ${n}`, createdAt: n, kind: 'message', status: 'done' }))
    const { container, rerender } = render(<SavedThreadPreview threadId="t-saved" items={saved} computerName="Studio" />)
    const scroller = container.querySelector<HTMLElement>('.m-thread__scroll')!
    const transcript = scroller.querySelector('.m-transcript')!
    const { view, end } = layout(scroller, 3000)
    resized(scroller)
    expect(scroller.scrollTop).toBe(end())
    // The turns near the end were drawn at a guessed height first: drawn for real, the copy grows 1200 px above its end.
    view.height += 1200
    fireEvent.scroll(scroller)
    resized(transcript)
    expect(scroller.scrollTop).toBe(end())
    // A reader who moves up is left there.
    dragConversation(scroller, 300)
    const reading = scroller.scrollTop
    view.height += 500
    resized(transcript)
    expect(scroller.scrollTop).toBe(reading)
    // Another thread's copy in the same place (a wide screen) opens on its end.
    rerender(<SavedThreadPreview threadId="t-other" items={saved.slice(0, 4)} computerName="Studio" />)
    expect(scroller.scrollTop).toBe(end())
  })
})

describe('older messages put in front of the reader', () => {
  // Each shows a picture: one that does not would be behind the line of its turn, whose prompt is further up.
  const item = (n: number): ChatItem => ({ id: `m${n}`, role: 'assistant', text: `Reply ${n}\n\n![Screen](https://example.com/${n}.png)`, createdAt: n, kind: 'message', status: 'done' })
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
    vi.unstubAllGlobals()
  })

  /** A thread view showing m8..m19 of m0..m19, laid out as a browser lays it out; `deliver` brings m4..m7 in front. */
  async function openLong(options: { last?: boolean } = {}) {
    const connection = createFakeConnection({ signedIn: true, latencyMs: 0 })
    const session = await connection.openComputer('node-studio')
    // The computer holds m0..m19; the phone shows m8..m19, and a read brings the four before.
    // (Not readable until the test has laid the view out: jsdom's view is 0 tall, which reads on at once.)
    let shown = Array.from({ length: 12 }, (_, n) => n + 8)
    let loadable = false
    let notify: ((items: ChatItem[], state?: ThreadDisplayState) => void) | undefined
    const publish = () => notify?.(
      [...(shown[0] ? [{ id: 'local-earlier', role: 'system' as const, text: `${shown[0]} earlier messages`, createdAt: 0 }] : []), ...shown.map(item)],
      { questions: [], ...(shown[0] ? { earlier: { count: shown[0], loadable } } : {}) },
    )
    let deliver: () => void = () => undefined
    session.openThread = (_threadId, onItems) => {
      notify = onItems
      publish()
      return () => undefined
    }
    session.loadEarlier = () => new Promise<void>((done) => {
      deliver = () => {
        // The last page brings every older message, and the line saying there are more goes.
        shown = [...(options.last ? [0, 1, 2, 3] : []), 4, 5, 6, 7, ...shown]
        publish()
        done()
      }
    })
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root!.render(<RouterProvider><ThreadView session={session} threadId="t-long" /></RouterProvider>))
    const scroller = host.querySelector<HTMLElement>('.m-thread__scroll')!
    // As a browser lays it out: each message 100 tall unless `sizes` says otherwise, a spinner 40, one under another.
    // Like Chromium, a layout that something above the view grew in moves the view by as much, so what is on screen
    // stays (not at the very top, where it does not).
    const sizes = new Map<string, number>()
    const rows = () => Array.from(scroller.querySelectorAll('[data-item-id], .m-loading'))
    const sizeOf = (row: Element) => (row.classList.contains('m-loading') ? 40 : sizes.get(row.getAttribute('data-item-id')!) ?? 100)
    const height = () => rows().reduce((sum, row) => sum + sizeOf(row), 0)
    let laid = height()
    let top = 0
    // `holds` false: the browser held on to a row that is itself being drawn, and moved nothing.
    const browser = { holds: true }
    const lay = () => {
      const now = height()
      if (now !== laid && top > 0 && browser.holds) top += now - laid
      laid = now
    }
    const box = (y: number, size: number) => ({ top: y, bottom: y + size, left: 0, right: 390, width: 390, height: size, x: 0, y }) as DOMRect
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === scroller) return box(0, 500)
      lay()
      // A row, or what holds rows (a turn): where its first row is, as tall as they all are.
      const held = rows().filter((row) => this.contains(row))
      let y = -top
      for (const row of rows()) {
        if (row === held[0]) return box(y, held.reduce((sum, entry) => sum + sizeOf(entry), 0))
        y += sizeOf(row)
      }
      return box(0, 0)
    })
    // jsdom reads no style sheet: the box scrolls as app.css makes it.
    scroller.style.overflowY = 'auto'
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 })
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => { lay(); return laid } })
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => { lay(); return top },
      set: (value: number) => { lay(); top = Math.max(0, Math.min(value, laid - 500)) },
    })
    loadable = true
    await act(async () => publish())
    expect(scroller.scrollTop).toBe(700)
    return { scroller, sizes, browser, deliver: () => deliver() }
  }

  it('keep what the reader looks at in place, also when the browser already kept it there', async () => {
    const { scroller, deliver } = await openLong()
    // The reader scrolls up to near the top: the page before is asked for.
    await act(async () => {
      fireEvent.wheel(scroller, { deltaY: -120 })
      scroller.scrollTop = 150
      fireEvent.scroll(scroller)
    })
    // The spinner above the view moved it down by its height, as the browser does.
    expect(host!.querySelector('.m-loading')).not.toBeNull()
    expect(scroller.scrollTop).toBe(190)
    await act(async () => deliver())
    // What the reader looked at stays where it was on screen: four messages more above it, 400 px.
    expect(host!.querySelector('.m-loading')).toBeNull()
    expect(scroller.scrollTop).toBe(150 + 400)
  })

  it('keep what the reader looks at in place at the very top, though rows near it were drawn taller meanwhile', async () => {
    const { scroller, sizes, browser, deliver } = await openLong()
    await act(async () => {
      fireEvent.wheel(scroller, { deltaY: -120 })
      scroller.scrollTop = 0
      fireEvent.scroll(scroller)
    })
    // At the very top the browser holds on to nothing: the spinner still pushes no row down, m8 stays at the top.
    expect(host!.querySelector('.m-loading')).not.toBeNull()
    expect(scroller.scrollTop).toBe(40)
    // m8 is drawn at its real height, 700, while the page is on its way: the conversation grows under the reader.
    browser.holds = false
    sizes.set('m8', 700)
    await act(async () => deliver())
    // The four messages in front, and no spinner: m8 is where the reader saw it.
    expect(scroller.scrollTop).toBe(400)
  })

  it('keep what the reader looks at in place while they are drawn at their real height a frame later', async () => {
    const resized = observeSizes()
    const { scroller, sizes, browser, deliver } = await openLong()
    await act(async () => {
      fireEvent.wheel(scroller, { deltaY: -120 })
      scroller.scrollTop = 150
      fireEvent.scroll(scroller)
    })
    await act(async () => deliver())
    expect(scroller.scrollTop).toBe(150 + 400)
    // A message that came in is drawn at its real height, 700, a frame later, and the browser holds on to it, not to
    // what the reader looks at: the reader's row is put back all the same.
    browser.holds = false
    sizes.set('m5', 700)
    resized(scroller.querySelector('.m-tl')!)
    expect(scroller.scrollTop).toBe(150 + 400 + 600)
  })

  it('keep what the reader looks at in place when the last page comes and every row is drawn anew', async () => {
    const { scroller, sizes, browser, deliver } = await openLong({ last: true })
    await act(async () => {
      fireEvent.wheel(scroller, { deltaY: -120 })
      scroller.scrollTop = 0
      fireEvent.scroll(scroller)
    })
    const row = host!.querySelector('[data-item-id="m8"]')!
    browser.holds = false
    sizes.set('m8', 700)
    await act(async () => deliver())
    // Without the line saying there are more, the rows are another turn's, drawn anew: m8 is found again all the same.
    expect(row.isConnected).toBe(false)
    expect(scroller.scrollTop).toBe(800)
  })

  it('let go of what the reader looked at once their drag or fling moves the view on', async () => {
    const resized = observeSizes()
    const { scroller, sizes, browser, deliver } = await openLong()
    await act(async () => {
      fireEvent.wheel(scroller, { deltaY: -120 })
      scroller.scrollTop = 150
      fireEvent.scroll(scroller)
    })
    await act(async () => deliver())
    expect(scroller.scrollTop).toBe(550)
    // The fling that brought the reader up goes on after the page came in: the view is theirs.
    scroller.scrollTop = 300
    fireEvent.scroll(scroller)
    browser.holds = false
    sizes.set('m5', 700)
    resized(scroller.querySelector('.m-tl')!)
    expect(scroller.scrollTop).toBe(300)
  })

  it('keep what the reader sees where it is now, though a row above it was drawn taller while they were on their way', async () => {
    const resized = observeSizes()
    const { scroller, sizes, browser, deliver } = await openLong()
    await act(async () => {
      fireEvent.wheel(scroller, { deltaY: -120 })
      scroller.scrollTop = 150
      fireEvent.scroll(scroller)
    })
    // m8, above what the reader sees, is drawn 134 px taller, and nothing scrolls: m9 moves down the screen.
    browser.holds = false
    sizes.set('m8', 234)
    resized(scroller.querySelector('.m-tl')!)
    const m9 = () => host!.querySelector('[data-item-id="m9"]')!.getBoundingClientRect().top
    const seen = m9()
    browser.holds = true
    await act(async () => deliver())
    // m9 stays where the reader saw it last, not where it was when the page was asked for.
    expect(m9()).toBe(seen)
  })

  it('let Go to latest reach the end right after they came in', async () => {
    const resized = observeSizes()
    const { scroller, sizes, browser, deliver } = await openLong()
    await act(async () => {
      fireEvent.wheel(scroller, { deltaY: -120 })
      scroller.scrollTop = 150
      fireEvent.scroll(scroller)
    })
    await act(async () => deliver())
    fireEvent.click(host!.querySelector('.m-to-latest')!)
    // A message that came in is drawn at its real height while the view goes to the end: it stays at the end.
    browser.holds = false
    sizes.set('m5', 700)
    resized(scroller.querySelector('.m-tl')!)
    expect(scroller.scrollTop).toBe(scroller.scrollHeight - 500)
  })

  /**
   * The phone shows m8..m19 and a message quoting m1, and the reader taps the quote. Each read brings the four messages
   * before what the computer sent last; `shown` says which of them the phone shows. Returns what each read started from.
   */
  async function jumpToQuote(shown: (n: number) => boolean = () => true): Promise<number[]> {
    resetQuoteRegistry()
    registerQuote({ text: 'Reply 1', sourceId: 'm1' })
    Element.prototype.scrollIntoView = vi.fn()
    const connection = createFakeConnection({ signedIn: true, latencyMs: 0 })
    const session = await connection.openComputer('node-studio')
    // The phone shows m8..m19 and a message quoting m1; each read brings the four before what it shows. (Not readable
    // until the view is laid out: jsdom's view is 0 tall, which reads on at once.)
    let first = 8
    let loadable = false
    const question: ChatItem = { id: 'q', role: 'user', kind: 'message', text: '"Reply 1"\n\nWhy?', createdAt: 100, status: 'done' }
    let notify: ((items: ChatItem[], state?: ThreadDisplayState) => void) | undefined
    const publish = () => notify?.(
      [...(first ? [{ id: 'local-earlier', role: 'system' as const, text: `${first} earlier messages`, createdAt: 0 }] : []), ...Array.from({ length: 20 - first }, (_, n) => first + n).filter(shown).map(item), question],
      { questions: [], ...(first ? { earlier: { count: first, loadable } } : {}) },
    )
    const reads: number[] = []
    session.openThread = (_threadId, onItems) => {
      notify = onItems
      publish()
      return () => undefined
    }
    session.loadEarlier = async () => {
      reads.push(first)
      first = Math.max(0, first - 4)
      publish()
    }
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root!.render(<RouterProvider><ThreadView session={session} threadId="t-long" /></RouterProvider>))
    const scroller = host.querySelector<HTMLElement>('.m-thread__scroll')!
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 })
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 5000 })
    loadable = true
    await act(async () => publish())
    expect(host.querySelector('[data-item-id="m1"]')).toBeNull()
    const pill = host.querySelector<HTMLElement>('button[aria-label="Replying to: Reply 1. Show the quoted message"]')!
    await act(async () => { fireEvent.click(pill) })
    await waitFor(() => expect(host!.querySelector('[data-item-id="m1"]')?.hasAttribute('data-quote-shown')).toBe(true))
    return reads
  }

  it('go back two pages and more to a quoted message', async () => {
    expect(await jumpToQuote()).toEqual([8, 4])
  })

  it('go back past a page of messages the phone does not show to a quoted message', async () => {
    // m4..m7 are messages the phone leaves out: the first read adds no row, but the computer has fewer left.
    expect(await jumpToQuote((n) => n < 4 || n > 7)).toEqual([8, 4])
  })

  it('end at the end with Go to latest asked for while they were on their way', async () => {
    const { scroller, deliver } = await openLong()
    await act(async () => {
      fireEvent.wheel(scroller, { deltaY: -120 })
      scroller.scrollTop = 150
      fireEvent.scroll(scroller)
    })
    expect(host!.querySelector('.m-loading')).not.toBeNull()
    fireEvent.click(host!.querySelector('.m-to-latest')!)
    const end = () => scroller.scrollHeight - 500
    expect(scroller.scrollTop).toBe(end())
    await act(async () => deliver())
    expect(scroller.scrollTop).toBe(end())
    expect(host!.querySelector('.m-to-latest')).toHaveAttribute('data-hidden')
  })
})

