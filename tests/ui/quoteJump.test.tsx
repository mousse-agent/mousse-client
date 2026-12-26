import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { createRoot, type Root } from 'react-dom/client'
import { installMatchMedia } from './helpers'
import { createFakeConnection } from '../../src/ui/dev/fakeConnection'
import { ThreadView } from '../../src/ui/screens/ThreadView'
import { RouterProvider } from '../../src/ui/state/router'
import type { ChatItem, ThreadDisplayState } from '../../src/connection/types'
import { registerQuote, resetQuoteRegistry } from '../../src/ui/lib/composerQuotes'
import { currentToasts, resetToasts } from '../../src/ui/toast/toastStore'
import { SEEK_MAX_PAGES, SEEK_PAGE_LIMIT, seekEarlier } from '../../src/ui/lib/seekEarlier'

/** Turn `n`: a question and its answer. */
/** Turn 5 also has work behind its Worked line when set: a reply in between and a command. */
let foldedTurn = false
/** The turn with that work. */
let foldedN = 5
const turn = (n: number): ChatItem[] => [
  { id: `q${n}`, role: 'user', kind: 'message', text: `Question ${n}`, createdAt: n * 10, status: 'done' },
  ...(foldedTurn && n === foldedN ? [
    { id: `mid${n}`, role: 'assistant', kind: 'message', text: 'Looking at it first', createdAt: n * 10 + 1, status: 'done' },
    { id: `tool${n}`, role: 'tool', kind: 'tool', text: '', createdAt: n * 10 + 2, status: 'done', toolName: 'Bash', tool: { name: 'Bash', title: 'Run', summary: '', details: [], input: { command: 'npm test' } } },
  ] as ChatItem[] : []),
  { id: `a${n}`, role: 'assistant', kind: 'message', text: `Answer ${n}`, createdAt: n * 10 + 5, status: 'done' },
]
const VIEW = 500
const ROW = 100

describe('finding older pages for a quote', () => {
  it('reads big pages back to back until the message is held, the thread ends, or the cap', async () => {
    const run = async (found: number, left: number) => {
      const reads: number[] = []
      let pages = 0
      const result = await seekEarlier({
        has: () => pages >= found,
        loadable: () => pages < left,
        progress: () => String(pages),
        load: async (limit) => { reads.push(limit ?? 0); pages += 1 },
      })
      return { result, reads }
    }
    // The first page at the computer's default size, then big ones.
    expect(await run(3, 99)).toEqual({ result: 'found', reads: [0, SEEK_PAGE_LIMIT, SEEK_PAGE_LIMIT] })
    expect(await run(0, 99)).toEqual({ result: 'found', reads: [] })
    expect((await run(99, 2)).result).toBe('end')
    expect((await run(99, 2)).reads).toHaveLength(2)
    const capped = await run(99, 99)
    expect(capped.result).toBe('cap')
    expect(capped.reads).toHaveLength(SEEK_MAX_PAGES)
  })

  it('stops when a read brings nothing new, and when it fails', async () => {
    expect(await seekEarlier({ has: () => false, loadable: () => true, progress: () => 'same', load: async () => undefined })).toBe('end')
    expect(await seekEarlier({ has: () => false, loadable: () => true, progress: () => 'x', load: async () => { throw new Error('down') } })).toBe('failed')
  })

  it('reads no further page once the search is no longer current', async () => {
    let owned = true
    let reads = 0
    let pages = 0
    const result = await seekEarlier({ has: () => false, loadable: () => true, progress: () => String(pages), load: async () => { reads += 1; pages += 1; owned = false }, current: () => owned })
    expect(result).toBe('stale')
    expect(reads).toBe(1)
  })
})

describe('a quote tapped on an old reply', () => {
  let root: Root | undefined
  let host: HTMLElement | undefined
  const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }

  beforeEach(() => {
    installMatchMedia()
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true
    resetQuoteRegistry()
    resetToasts()
  })
  afterEach(async () => {
    foldedTurn = false
    foldedN = 5
    await act(async () => root?.unmount())
    host?.remove()
    root = undefined
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = undefined
    vi.restoreAllMocks()
  })

  /**
   * The phone holds turns `first`..59 and a message quoting `quoted`; each read brings `step` turns before what it holds,
   * down to turn `floor`. Rows are 100 tall, one under another, in a view 500 tall.
   */
  async function open({ first, quoted, step = 4, floor = 0, hold = false, fail, words }: { first: number; quoted: string; step?: number; floor?: number; hold?: boolean; fail?: string; words?: string }) {
    // `words`: the message quotes them as the desktop sends a reply, a Markdown quote with no message id.
    if (!words) registerQuote({ text: 'That answer', sourceId: quoted })
    const scrolledTo: string[] = []
    Element.prototype.scrollIntoView = vi.fn(function (this: Element) { scrolledTo.push(this.getAttribute('data-item-id') ?? '') })
    const connection = createFakeConnection({ signedIn: true, latencyMs: 0 })
    const session = await connection.openComputer('node-studio')
    const question: ChatItem = { id: 'quote', role: 'user', kind: 'message', text: words ? `> ${words}\n\nWhy?` : '"That answer"\n\nWhy?', createdAt: 1000, status: 'done' }
    let notify: ((items: ChatItem[], state?: ThreadDisplayState) => void) | undefined
    let loadable = false
    const publish = () => notify?.(
      [...Array.from({ length: 60 - first }, (_, n) => turn(first + n)).flat(), question],
      { questions: [], ...(first > floor ? { earlier: { count: (first - floor) * 2, loadable } } : {}) },
    )
    session.openThread = (_threadId, onItems) => {
      notify = onItems
      publish()
      return () => undefined
    }
    // Frames drawn while reading: none may come between two reads.
    let frames = 0
    const raf = window.requestAnimationFrame.bind(window)
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => raf((time) => { frames += 1; callback(time) }))
    const reads: Array<{ limit: number | undefined; frames: number }> = []
    const held: Array<() => void> = []
    // Reads before the tap (the view filling itself) are not held.
    let quiet = Number.POSITIVE_INFINITY
    session.loadEarlier = async (_threadId, options) => {
      reads.push({ limit: options?.limit, frames })
      if (fail) throw new Error(fail)
      if (hold && reads.length === 1 + quiet) await new Promise<void>((done) => held.push(done))
      first = Math.max(floor, first - step)
      publish()
    }
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    let top = 0
    const scroller = () => host!.querySelector<HTMLElement>('.m-thread__scroll')!
    const rows = () => Array.from(scroller().querySelectorAll('[data-item-id]'))
    const height = () => rows().length * ROW
    const box = (y: number, size: number) => ({ top: y, bottom: y + size, left: 0, right: 390, width: 390, height: size, x: 0, y }) as DOMRect
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === scroller()) return box(0, VIEW)
      const target = rows().includes(this) ? this : this.querySelector('[data-item-id]')
      const index = target ? rows().indexOf(target) : -1
      // What holds rows (a turn) is as tall as they are.
      return index >= 0 ? box(index * ROW - top, target === this ? ROW : rows().filter((row) => this.contains(row)).length * ROW) : box(0, 0)
    })
    const original = HTMLElement.prototype.setAttribute
    vi.spyOn(HTMLElement.prototype, 'setAttribute').mockImplementation(function (this: HTMLElement, name: string, value: string) {
      original.call(this, name, value)
      if (name !== 'data-overscroll' || !this.classList.contains('m-thread__scroll')) return
      this.style.overflowY = 'auto'
      Object.defineProperty(this, 'clientHeight', { configurable: true, value: VIEW })
      Object.defineProperty(this, 'scrollHeight', { configurable: true, get: height })
      Object.defineProperty(this, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, height() - VIEW)) } })
    })
    await act(async () => root!.render(<RouterProvider><ThreadView session={session} threadId="t-long" /></RouterProvider>))
    loadable = true
    await act(async () => publish())
    const tap = async () => {
      if (quiet === Number.POSITIVE_INFINITY) quiet = reads.length
      const pill = host!.querySelector<HTMLElement>(`button[aria-label="Replying to: ${words ?? 'That answer'}. Show the quoted message"]`)!
      await act(async () => { fireEvent.click(pill) })
    }
    const shown = (id: string) => !!host!.querySelector(`[data-item-id="${id}"]`)
    const back = () => host!.querySelector<HTMLElement>('[data-testid="back-to-spot"]')
    const scrollBy = async (to: number) => {
      await act(async () => {
        fireEvent.wheel(scroller(), { deltaY: -120 })
        scroller().scrollTop = to
        fireEvent.scroll(scroller())
      })
    }
    const release = async () => { await act(async () => { for (const done of held.splice(0)) done() }) }
    const show = async (threadId: string) => { await act(async () => root!.render(<RouterProvider><ThreadView session={session} threadId={threadId} /></RouterProvider>)) }
    const rename = async (from: string, to: string) => {
      const inner = notify!
      notify = (items, state) => inner(items.map((item) => (item.id === from ? { ...item, id: to } : item)), state)
      await act(async () => publish())
    }
    return { release, show, rename, reads, tap, shown, back, scroller, scrolledTo, scrollBy, rowTop: (id: string) => host!.querySelector(`[data-item-id="${id}"]`)!.getBoundingClientRect().top }
  }

  it('reads big pages back to back, without waiting for a frame, then draws the message and flashes it', async () => {
    const view = await open({ first: 40, quoted: 'a29' })
    await view.tap()
    await waitFor(() => expect(view.scrolledTo).toContain('a29'))
    expect(new Set(view.reads.map((read) => read.frames)).size).toBe(1)
    expect(view.shown('a29')).toBe(true)
    expect(document.querySelector('[data-item-id="a29"]')!.hasAttribute('data-quote-shown')).toBe(true)
  })

  it('finds a quote sent with no message id by its words, reading older pages, and lights the nearest message holding them', async () => {
    const view = await open({ first: 40, quoted: '', words: 'Answer 29' })
    // A reply: the quote is one line over the bubble, the bubble holds the words alone.
    const chip = document.querySelector('button[aria-label="Replying to: Answer 29. Show the quoted message"]')!
    const row = chip.closest('[data-item-id="quote"]')!
    expect(row.querySelector('.m-tl-user__bubble')).toHaveTextContent(/^Why\?$/)
    await view.tap()
    await waitFor(() => expect(view.scrolledTo).toContain('a29'))
    expect(document.querySelector('[data-item-id="a29"]')!.hasAttribute('data-quote-shown')).toBe(true)
    expect(view.reads.length).toBeGreaterThan(0)
    expect(currentToasts().some((toast) => toast.message === 'Original not found')).toBe(false)
  })

  it('says "Original not found" when no message has a quote’s words, once the thread’s start is read', async () => {
    const view = await open({ first: 40, floor: 36, quoted: '', words: 'A socket kept open for voice' })
    await view.tap()
    await waitFor(() => expect(currentToasts()[0]?.message).toBe('Original not found'))
    expect(view.scrolledTo).toEqual([])
    expect(view.back()).toBeNull()
  })

  it('draws the turn of a message the phone holds in one step, with the turn before it', async () => {
    const view = await open({ first: 0, quoted: 'a5' })
    expect(view.shown('a5')).toBe(false)
    await view.tap()
    await waitFor(() => expect(view.scrolledTo).toContain('a5'))
    expect(view.reads).toEqual([])
    expect(view.shown('q4')).toBe(true)
    expect(view.shown('a3')).toBe(false)
  })

  it('says calmly when the message cannot be found, at the end of the thread or after the cap, and stays put', async () => {
    const atEnd = await open({ first: 40, floor: 36, quoted: 'gone' })
    await atEnd.tap()
    await waitFor(() => expect(currentToasts()[0]?.message).toBe('Original not found'))
    expect(atEnd.reads.filter((read) => read.limit === 500).length).toBeLessThanOrEqual(1)
    expect(atEnd.back()).toBeNull()
    await act(async () => root?.unmount())
    root = undefined
    resetToasts()
    const capped = await open({ first: 59, step: 1, quoted: 'gone' })
    const before = capped.reads.length
    await capped.tap()
    await waitFor(() => expect(currentToasts()[0]?.message).toBe('Original not found'))
    expect(capped.reads.length - before).toBe(10)
  })

  it('goes back to the latest when the reader was following it', async () => {
    const view = await open({ first: 0, quoted: 'a5' })
    await view.tap()
    await waitFor(() => expect(view.back()).not.toBeNull())
    expect(view.back()!.textContent).toBe('Back to where you were')
    await act(async () => { fireEvent.click(view.back()!) })
    expect(view.back()).toBeNull()
    expect(view.shown('a5')).toBe(false)
  })

  it('goes back to the row the reader saw at the top, where it was', async () => {
    const view = await open({ first: 0, quoted: 'a5' })
    // Up from the end, away from the latest: a row near the top, 30 px above the view's top.
    await view.scrollBy(view.scroller().scrollHeight - VIEW - 1230)
    const topId = Array.from(document.querySelectorAll('[data-item-id]')).find((row) => row.getBoundingClientRect().bottom > 0)!.getAttribute('data-item-id')!
    const at = view.rowTop(topId)
    await view.tap()
    await waitFor(() => expect(view.back()).not.toBeNull())
    await act(async () => { fireEvent.click(view.back()!) })
    await waitFor(() => expect(view.rowTop(topId)).toBe(at))
    expect(view.back()).toBeNull()
  })

  it('reads big pages only after a first page at the default size', async () => {
    const view = await open({ first: 40, quoted: 'a29' })
    await view.tap()
    await waitFor(() => expect(view.scrolledTo).toContain('a29'))
    expect(view.reads.map((read) => read.limit)).toEqual([undefined, 500, 500])
  })

  it("gives up a search when another thread opens: the new thread's quote works and the old search says nothing", async () => {
    // The first read (thread A's) hangs; thread B's reads go on.
    const view = await open({ first: 40, quoted: 'a5', hold: true })
    await view.tap()
    await view.show('t-other')
    await view.tap()
    await waitFor(() => expect(view.scrolledTo).toContain('a5'))
    await view.release()
    await act(async () => { await new Promise((done) => setTimeout(done, 50)) })
    expect(currentToasts().some((toast) => toast.message === 'Original not found')).toBe(false)
  })

  it('gives up a search when a message is sent: no Back, and the view stays at the latest', async () => {
    const view = await open({ first: 40, quoted: 'a29', hold: true })
    await view.tap()
    const reads = view.reads.length
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Next step' } })
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    })
    await view.release()
    await act(async () => { await new Promise((done) => setTimeout(done, 50)) })
    expect(view.reads.length).toBe(reads)
    expect(view.back()).toBeNull()
    expect(view.scrolledTo).not.toContain('a29')
  })

  it('shows a failed read as the error it is, not as not found', async () => {
    const view = await open({ first: 40, quoted: 'a29', fail: 'This computer cannot send older messages to the phone yet.' })
    await view.tap()
    await waitFor(() => expect(currentToasts()[0]?.message).toBe('This computer cannot send older messages to the phone yet.'))
    expect(currentToasts().some((toast) => toast.message === 'Original not found')).toBe(false)
  })

  it("goes back to the saved row's turn when the row itself is no longer drawn", async () => {
    const view = await open({ first: 0, quoted: 'a5' })
    await view.scrollBy(view.scroller().scrollHeight - VIEW - 1250)
    const topId = Array.from(document.querySelectorAll('[data-item-id]')).find((row) => row.getBoundingClientRect().bottom > 0)!.getAttribute('data-item-id')!
    expect(topId.startsWith('a')).toBe(true)
    const question = topId.replace('a', 'q')
    const at = view.rowTop(question)
    await view.tap()
    await waitFor(() => expect(view.back()).not.toBeNull())
    // Its row goes (as when its turn is drawn anew with its work folded); the turn stays.
    await view.rename(topId, `${topId}-gone`)
    await act(async () => { fireEvent.click(view.back()!) })
    // Its turn's top goes where the row was.
    await waitFor(() => expect(view.rowTop(question)).toBe(at))
  })

  it('opens the Worked fold that holds the quoted message, shows its row, and says nothing', async () => {
    foldedTurn = true
    const view = await open({ first: 0, quoted: 'mid5' })
    await view.tap()
    await waitFor(() => expect(view.scrolledTo).toContain('mid5'))
    expect(view.shown('mid5')).toBe(true)
    expect(document.querySelector('[data-item-id="mid5"]')!.hasAttribute('data-quote-shown')).toBe(true)
    expect(currentToasts().some((toast) => toast.message === 'Original not found')).toBe(false)
  })

  it('leaves the Worked line closed when the quoted message is the turn’s answer, so the answer does not move while lit', async () => {
    foldedTurn = true
    const view = await open({ first: 0, quoted: 'a5' })
    await view.tap()
    await waitFor(() => expect(view.scrolledTo).toContain('a5'))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
    expect(view.shown('mid5')).toBe(false)
    expect(document.querySelector('[data-item-id="a5"]')!.hasAttribute('data-quote-shown')).toBe(true)
  })

  it('lets a send made while Back waits for its row keep the view at the latest', async () => {
    foldedTurn = true
    foldedN = 50
    const view = await open({ first: 0, quoted: 'a5' })
    const turnOf = (id: string) => document.querySelector(`[data-item-id="${id}"]`)?.closest('.m-tl-turn') ?? null
    await act(async () => { fireEvent.click(turnOf('q50')!.querySelector<HTMLElement>('[data-testid="work-status"] button')!) })
    const rows = Array.from(document.querySelectorAll('[data-item-id]'))
    await view.scrollBy(rows.findIndex((row) => row.getAttribute('data-item-id') === 'mid50') * 100 + 30)
    await view.tap()
    await waitFor(() => expect(view.back()).not.toBeNull())
    await view.rename('q50', 'q50-again')
    // Back starts waiting for the row; a message is sent before it is drawn.
    await act(async () => {
      fireEvent.click(view.back()!)
      fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Next step' } })
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    })
    await act(async () => { await new Promise((done) => setTimeout(done, 100)) })
    expect(view.rowTop('mid50')).not.toBe(-30)
  })

  it('opens the Worked fold again on Back when the saved reply was behind it, and puts the reply where it was', async () => {
    foldedTurn = true
    foldedN = 50
    const view = await open({ first: 0, quoted: 'a5' })
    const turnOf = (id: string) => document.querySelector(`[data-item-id="${id}"]`)?.closest('.m-tl-turn') ?? null
    const toggle = () => turnOf('q50')!.querySelector<HTMLElement>('[data-testid="work-status"] button')!
    await act(async () => { fireEvent.click(toggle()) })
    expect(view.shown('mid50')).toBe(true)
    // The reader has the reply in between at the top, a little above the view's top.
    const rows = Array.from(document.querySelectorAll('[data-item-id]'))
    await view.scrollBy(rows.findIndex((row) => row.getAttribute('data-item-id') === 'mid50') * 100 + 30)
    expect(view.rowTop('mid50')).toBe(-30)
    await view.tap()
    await waitFor(() => expect(view.back()).not.toBeNull())
    // Its turn is drawn anew, with its work folded: the reply has no row.
    await view.rename('q50', 'q50-again')
    expect(view.shown('mid50')).toBe(false)
    await act(async () => { fireEvent.click(view.back()!) })
    await waitFor(() => expect(view.shown('mid50')).toBe(true))
    await waitFor(() => expect(view.rowTop('mid50')).toBe(-30))
  })
})
