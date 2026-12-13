import { withRelease } from '../../src/connection/threadOpening'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, waitFor } from '@testing-library/react'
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
const turn = (n: number): ChatItem[] => [
  { id: `q${n}`, role: 'user', kind: 'message', text: `Question ${n}`, createdAt: n * 10, status: 'done' },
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
        load: async (limit) => { reads.push(limit); pages += 1 },
      })
      return { result, reads }
    }
    expect(await run(3, 99)).toEqual({ result: 'found', reads: [SEEK_PAGE_LIMIT, SEEK_PAGE_LIMIT, SEEK_PAGE_LIMIT] })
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
  async function open({ first, quoted, step = 4, floor = 0 }: { first: number; quoted: string; step?: number; floor?: number }) {
    registerQuote({ text: 'That answer', sourceId: quoted })
    const scrolledTo: string[] = []
    Element.prototype.scrollIntoView = vi.fn(function (this: Element) { scrolledTo.push(this.getAttribute('data-item-id') ?? '') })
    const connection = createFakeConnection({ signedIn: true, latencyMs: 0 })
    const session = await connection.openComputer('node-studio')
    const question: ChatItem = { id: 'quote', role: 'user', kind: 'message', text: '"That answer"\n\nWhy?', createdAt: 1000, status: 'done' }
    let notify: ((items: ChatItem[], state?: ThreadDisplayState) => void) | undefined
    let loadable = false
    const publish = () => notify?.(
      [...Array.from({ length: 60 - first }, (_, n) => turn(first + n)).flat(), question],
      { questions: [], ...(first > floor ? { earlier: { count: (first - floor) * 2, loadable } } : {}) },
    )
    session.openThread = (_threadId, onItems) => {
      notify = onItems
      publish()
      return withRelease(Promise.resolve(() => undefined), () => undefined)
    }
    // Frames drawn while reading: none may come between two reads.
    let frames = 0
    const raf = window.requestAnimationFrame.bind(window)
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => raf((time) => { frames += 1; callback(time) }))
    const reads: Array<{ limit: number | undefined; frames: number }> = []
    session.loadEarlier = async (_threadId, options) => {
      reads.push({ limit: options?.limit, frames })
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
      const index = rows().indexOf(this)
      return index >= 0 ? box(index * ROW - top, ROW) : box(0, 0)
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
      const pill = host!.querySelector<HTMLElement>('button[aria-label="Replying to: That answer. Show the quoted message"]')!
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
    return { reads, tap, shown, back, scroller, scrolledTo, scrollBy, rowTop: (id: string) => host!.querySelector(`[data-item-id="${id}"]`)!.getBoundingClientRect().top }
  }

  it('reads big pages back to back, without waiting for a frame, then draws the message and flashes it', async () => {
    const view = await open({ first: 40, quoted: 'a29' })
    await view.tap()
    await waitFor(() => expect(view.scrolledTo).toContain('a29'))
    expect(view.reads.map((read) => read.limit)).toEqual([500, 500, 500])
    expect(new Set(view.reads.map((read) => read.frames)).size).toBe(1)
    expect(view.shown('a29')).toBe(true)
    expect(document.querySelector('[data-item-id="a29"]')!.classList.contains('is-shown')).toBe(true)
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
    await waitFor(() => expect(currentToasts()[0]?.message).toBe("Couldn't find that message. It may be too far back or deleted."))
    expect(atEnd.reads.filter((read) => read.limit === 500).length).toBeLessThanOrEqual(1)
    expect(atEnd.back()).toBeNull()
    await act(async () => root?.unmount())
    root = undefined
    resetToasts()
    const capped = await open({ first: 59, step: 1, quoted: 'gone' })
    await capped.tap()
    await waitFor(() => expect(currentToasts()[0]?.message).toMatch(/Couldn't find that message/))
    expect(capped.reads.filter((read) => read.limit === 500)).toHaveLength(10)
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
})
