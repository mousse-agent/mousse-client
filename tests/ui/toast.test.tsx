import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { installMatchMedia, renderApp } from './helpers'
import { Sheet } from '../../src/ui/components/Sheet'
import { BOX_RANK, BoxBar, BoxRow, type BoxBarItem } from '../../src/ui/components/BoxBar'
import { ToastHost, toastFloorMoved, useToastFloor } from '../../src/ui/toast/ToastHost'
import {
  ACTION_TOAST_MS,
  MAX_TOASTS,
  PLAIN_TOAST_MS,
  currentToasts,
  dismissToast,
  dismissToastByKey,
  isToastShown,
  showToast,
  toastDuration,
} from '../../src/ui/toast/toastStore'
import { closeTopLayer, resetBackLayers } from '../../src/ui/state/backLayers'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { VoiceChatBar } from '../../src/ui/speech/VoiceChat'
import type { VoiceModeController, VoiceState } from '../../src/ui/speech/voiceMode'
import { readAloud } from '../../src/ui/speech/readAloud'
import { SpeechError, type ComputerSpeech } from '../../src/connection/speech'

/** jsdom has no PointerEvent: a MouseEvent that carries what the gestures read. */
class TestPointerEvent extends MouseEvent {
  readonly pointerType: string
  readonly isPrimary: boolean
  readonly pointerId: number
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init)
    this.pointerType = init.pointerType ?? 'touch'
    this.isPrimary = init.isPrimary ?? true
    this.pointerId = init.pointerId ?? 1
  }
}

beforeEach(() => {
  if (typeof window.PointerEvent === 'undefined') vi.stubGlobal('PointerEvent', TestPointerEvent)
  installMatchMedia()
  resetBackLayers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  delete document.documentElement.dataset.keyboard
})

const region = () => screen.getByRole('region', { name: 'Notifications' })
const shown = () => [...document.querySelectorAll('.m-toast-item:not(.is-leaving) .m-toast__message')].map((node) => node.textContent)
const card = (text: string) => screen.getByText(text).closest<HTMLElement>('.m-toast-swipe')!

function show(...args: Parameters<typeof showToast>): number {
  let id = 0
  act(() => { id = showToast(...args) })
  return id
}

function swipe(element: HTMLElement, dx: number) {
  fireEvent.pointerDown(element, { clientX: 100, clientY: 100, button: 0 })
  fireEvent.pointerMove(element, { clientX: 100 + dx / 2, clientY: 101 })
  fireEvent.pointerMove(element, { clientX: 100 + dx, clientY: 102 })
  fireEvent.pointerUp(element, { clientX: 100 + dx, clientY: 102 })
}

describe('the toast API', () => {
  it('puts the newest first, replaces a toast with the same key and keeps at most five', () => {
    showToast({ message: 'One' })
    showToast({ key: 'copy', message: 'Copied' })
    showToast({ message: 'Two' })
    showToast({ key: 'copy', message: 'Copied again' })
    expect(currentToasts().map((toast) => toast.message)).toEqual(['Copied again', 'Two', 'One'])
    expect(isToastShown('copy')).toBe(true)
    dismissToastByKey('copy')
    expect(isToastShown('copy')).toBe(false)
    for (let index = 0; index < 7; index += 1) showToast({ message: `More ${index}` })
    expect(currentToasts()).toHaveLength(MAX_TOASTS)
    expect(currentToasts()[0]!.message).toBe('More 6')
    dismissToast(currentToasts()[0]!.id)
    expect(currentToasts()[0]!.message).toBe('More 5')
    dismissToast()
    expect(currentToasts()).toEqual([])
  })

  it('gives a plain toast 4 s, one with an action 8 s, and a long one more time to be read, up to 8 s', () => {
    expect(toastDuration({ message: 'Copied' })).toBe(PLAIN_TOAST_MS)
    expect(PLAIN_TOAST_MS).toBe(4_000)
    expect(toastDuration({ message: 'Archived “Fix tests”.', action: { label: 'Undo', run: () => undefined } })).toBe(ACTION_TOAST_MS)
    expect(ACTION_TOAST_MS).toBe(8_000)
    const long = toastDuration({ message: 'The computer couldn’t stop it: the thread is waiting on a tool that does not answer.' })
    expect(long).toBeGreaterThan(PLAIN_TOAST_MS)
    expect(long).toBeLessThan(ACTION_TOAST_MS)
    expect(toastDuration({ message: 'x'.repeat(400) })).toBe(ACTION_TOAST_MS)
    expect(toastDuration({ message: 'Copied', durationMs: 1_000 })).toBe(1_000)
  })
})

describe('the toast host', () => {
  it('draws nothing until a toast shows, then one region with a status, or an alert for an error', () => {
    render(<ToastHost />)
    expect(screen.queryByRole('region', { name: 'Notifications' })).toBeNull()
    show({ message: 'Copied' })
    expect(within(region()).getByRole('status')).toHaveTextContent('Copied')
    show({ tone: 'error', message: 'Couldn’t stop it.', detail: 'The computer is offline.' })
    const alert = within(region()).getByRole('alert')
    expect(alert).toHaveTextContent('Couldn’t stop it.')
    expect(alert).toHaveTextContent('The computer is offline.')
    expect(alert).toHaveClass('m-toast--error')
    // It is drawn over the page, outside the app's layout.
    expect(region().parentElement).toBe(document.body)
  })

  it('a plain toast leaves after 4 s and one with an action after 8 s', () => {
    vi.useFakeTimers()
    render(<ToastHost />)
    show({ message: 'Copied' })
    show({ message: 'Archived “Fix tests”.', action: { label: 'Undo', run: () => undefined } })
    act(() => { vi.advanceTimersByTime(PLAIN_TOAST_MS - 10) })
    expect(currentToasts().map((toast) => toast.message)).toEqual(['Archived “Fix tests”.', 'Copied'])
    act(() => { vi.advanceTimersByTime(20) })
    expect(currentToasts().map((toast) => toast.message)).toEqual(['Archived “Fix tests”.'])
    act(() => { vi.advanceTimersByTime(ACTION_TOAST_MS - PLAIN_TOAST_MS) })
    expect(currentToasts()).toEqual([])
    // The last one fades out, then the host is gone.
    act(() => { vi.advanceTimersByTime(400) })
    expect(screen.queryByRole('region', { name: 'Notifications' })).toBeNull()
  })

  it('runs its action once and closes', () => {
    const run = vi.fn()
    render(<ToastHost />)
    show({ message: 'Archived 3 threads.', action: { label: 'Undo', run } })
    fireEvent.click(within(region()).getByRole('button', { name: 'Undo' }))
    expect(run).toHaveBeenCalledTimes(1)
    expect(currentToasts()).toEqual([])
    expect(within(region()).queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('shows one toast per key: a second with the same key takes the first one’s place', () => {
    render(<ToastHost />)
    show({ key: 'copy', message: 'Copied' })
    show({ key: 'copy', tone: 'error', message: 'Could not copy' })
    expect(shown()).toEqual(['Could not copy'])
  })

  it('waits while a finger is on it, and counts on from where it was once it lifts', () => {
    vi.useFakeTimers()
    render(<ToastHost />)
    show({ message: 'Copied' })
    fireEvent.pointerDown(card('Copied'), { clientX: 100, clientY: 100, button: 0 })
    act(() => { vi.advanceTimersByTime(PLAIN_TOAST_MS * 3) })
    expect(shown()).toEqual(['Copied'])
    fireEvent.pointerUp(window, { clientX: 100, clientY: 100 })
    act(() => { vi.advanceTimersByTime(PLAIN_TOAST_MS + 10) })
    expect(currentToasts()).toEqual([])
  })

  it('goes with a sideways swipe either way; a short drag puts it back', () => {
    render(<ToastHost />)
    show({ message: 'Copied' })
    swipe(card('Copied'), 40)
    expect(shown()).toEqual(['Copied'])
    swipe(card('Copied'), 120)
    expect(currentToasts()).toEqual([])
    show({ message: 'Saved' })
    swipe(card('Saved'), -120)
    expect(currentToasts()).toEqual([])
  })

  it('stacks the newest in front: a tap opens the list, with × on each and Clear all; Back closes it', () => {
    vi.useFakeTimers()
    render(<ToastHost />)
    show({ message: 'One' })
    show({ message: 'Two' })
    show({ message: 'Three', action: { label: 'Undo', run: () => undefined } })
    // Closed: only the front toast takes taps and is read; the older ones are edges behind it.
    expect(within(region()).getAllByRole('status')).toHaveLength(1)
    expect(within(region()).getByRole('status')).toHaveTextContent('Three')
    expect(region()).not.toHaveClass('is-open')
    expect(within(region()).queryByRole('button', { name: 'Clear all' })).toBeNull()

    fireEvent.pointerDown(card('Three'), { clientX: 100, clientY: 100, button: 0 })
    fireEvent.pointerUp(card('Three'), { clientX: 100, clientY: 100 })
    expect(region()).toHaveClass('is-open')
    expect(within(region()).getAllByRole('status').map((toast) => toast.textContent?.replace(/(Undo)?$/, ''))).toEqual(['Three', 'Two', 'One'])
    expect(within(region()).getAllByRole('button', { name: 'Dismiss' })).toHaveLength(3)
    // Open, the timers wait.
    act(() => { vi.advanceTimersByTime(ACTION_TOAST_MS * 2) })
    expect(shown()).toEqual(['Three', 'Two', 'One'])
    fireEvent.click(within(region()).getAllByRole('button', { name: 'Dismiss' })[1]!)
    expect(shown()).toEqual(['Three', 'One'])

    let closed = false
    act(() => { closed = closeTopLayer() })
    expect(closed).toBe(true)
    expect(region()).not.toHaveClass('is-open')

    fireEvent.pointerDown(card('Three'), { clientX: 100, clientY: 100, button: 0 })
    fireEvent.pointerUp(card('Three'), { clientX: 100, clientY: 100 })
    fireEvent.click(within(region()).getByRole('button', { name: 'Clear all' }))
    expect(currentToasts()).toEqual([])
  })

  it('a tap elsewhere or Escape closes the open list', () => {
    render(<><button type="button">Elsewhere</button><ToastHost /></>)
    show({ message: 'One' })
    show({ message: 'Two' })
    fireEvent.pointerDown(card('Two'), { clientX: 100, clientY: 100, button: 0 })
    fireEvent.pointerUp(card('Two'), { clientX: 100, clientY: 100 })
    expect(region()).toHaveClass('is-open')
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Elsewhere' }), { clientX: 10, clientY: 10, button: 0 })
    expect(region()).not.toHaveClass('is-open')
    fireEvent.pointerDown(card('Two'), { clientX: 100, clientY: 100, button: 0 })
    fireEvent.pointerUp(card('Two'), { clientX: 100, clientY: 100 })
    expect(region()).toHaveClass('is-open')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(region()).not.toHaveClass('is-open')
  })

  it('Escape closes the open list and never dismisses the toast that has focus', () => {
    render(<ToastHost />)
    show({ message: 'One' })
    show({ message: 'Two' })
    fireEvent.pointerDown(card('Two'), { clientX: 100, clientY: 100, button: 0 })
    fireEvent.pointerUp(card('Two'), { clientX: 100, clientY: 100 })
    expect(region()).toHaveClass('is-open')
    const dismiss = within(region()).getAllByRole('button', { name: 'Dismiss' })[0]!
    dismiss.focus()
    fireEvent.keyDown(dismiss, { key: 'Escape' })
    expect(region()).not.toHaveClass('is-open')
    expect(shown()).toEqual(['Two', 'One'])
    // Focus stays on the stack, on what opens it again.
    expect(document.activeElement).toBe(within(region()).getByRole('button', { name: 'Show 2 notifications' }))
  })

  it('opens from a keyboard with "Show N notifications", which takes focus to the newest toast', () => {
    const undo = vi.fn()
    render(<ToastHost />)
    show({ message: 'Archived “Fix tests”.', action: { label: 'Undo', run: undo } })
    show({ message: 'Copied' })
    // Closed, the older toast's Undo can't be reached; the stack's own button can.
    expect(within(region()).queryByRole('button', { name: 'Undo' })).toBeNull()
    const expand = within(region()).getByRole('button', { name: 'Show 2 notifications' })
    expect(expand).toHaveAttribute('aria-expanded', 'false')
    expand.focus()
    fireEvent.click(expand)
    expect(region()).toHaveClass('is-open')
    expect(document.activeElement).toBe(within(region()).getAllByRole('button', { name: 'Dismiss' })[0])
    fireEvent.click(within(region()).getByRole('button', { name: 'Undo' }))
    expect(undo).toHaveBeenCalledTimes(1)
  })

  it('keeps the open list under the status bar: past the room it has, it scrolls, and Clear all stays on screen', async () => {
    const tall = window.innerHeight
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 420 })
    function Floor() {
      const ref = useRef<HTMLDivElement>(null)
      useToastFloor(ref)
      return <div ref={ref} className="floor" style={{ padding: '8px' }} />
    }
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('floor')) return DOMRect.fromRect({ x: 0, y: 420 - 72, width: 360, height: 72 })
      if (this.classList.contains('m-toast-swipe')) return DOMRect.fromRect({ x: 0, y: 0, width: 344, height: 100 })
      return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 })
    })
    try {
      render(<><Floor /><ToastHost /></>)
      for (let index = 1; index <= 5; index += 1) show({ message: `Couldn’t archive thread ${index}: the computer is offline, so it stays as it was.` })
      await waitFor(() => expect(region()).toHaveAttribute('data-floored'))
      fireEvent.pointerDown(card('Couldn’t archive thread 5: the computer is offline, so it stays as it was.'), { clientX: 100, clientY: 100, button: 0 })
      fireEvent.pointerUp(card('Couldn’t archive thread 5: the computer is offline, so it stays as it was.'), { clientX: 100, clientY: 100 })
      expect(region()).toHaveClass('is-open')
      // Five 100px toasts and their gaps (532px) don't fit over a 72px composer at 420px: the stack stops 12px under
      // the top, at 336px, and its list scrolls.
      expect(region().style.height).toBe('336px')
      expect(region().querySelector('.m-toaster__scroll')).toHaveClass('is-scrolling')
      expect(region().querySelector<HTMLElement>('.m-toaster__list')!.style.height).toBe('532px')
      expect(within(region()).getByRole('button', { name: 'Clear all' })).toBeInTheDocument()
    } finally {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: tall })
      vi.restoreAllMocks()
    }
  })

  it('opens at the newest toast, and stays there as the older ones take their own heights, with reduced motion too', async () => {
    installMatchMedia((query) => query.includes('reduce'))
    const tall = window.innerHeight
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 420 })
    // Each toast's height as the page lays it out, and the observers that report a change of it.
    let toastHeight = 52
    const observers: Array<() => void> = []
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: () => void) { observers.push(() => this.callback()) }
      observe() {}
      disconnect() {}
    })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('floor')) return DOMRect.fromRect({ x: 0, y: 420 - 72, width: 360, height: 72 })
      if (this.classList.contains('m-toast-swipe')) return DOMRect.fromRect({ x: 0, y: 0, width: 344, height: toastHeight })
      return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 })
    })
    // A scrolling list as the page has it: its content is the list's height, its window its own.
    const scrolled = new WeakMap<Element, number>()
    const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
    Object.defineProperty(Element.prototype, 'scrollTop', { configurable: true, get() { return scrolled.get(this) ?? 0 }, set(value: number) { scrolled.set(this, value) } })
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get() { return Number.parseFloat((this as HTMLElement).querySelector<HTMLElement>('.m-toaster__list')?.style.height ?? '') || 0 } })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get() { return Number.parseFloat((this as HTMLElement).style.height) || 0 } })
    function Floor() {
      const ref = useRef<HTMLDivElement>(null)
      useToastFloor(ref)
      return <div ref={ref} className="floor" style={{ padding: '8px' }} />
    }
    try {
      render(<><Floor /><ToastHost /></>)
      for (let index = 1; index <= 5; index += 1) show({ message: `Note ${index}` })
      await waitFor(() => expect(region()).toHaveAttribute('data-floored'))
      fireEvent.click(within(region()).getByRole('button', { name: 'Show 5 notifications' }))
      const list = region().querySelector<HTMLElement>('.m-toaster__scroll')!
      // Open, the older toasts grow to their own heights: the list stays at its newest toast, at the bottom.
      toastHeight = 100
      act(() => { for (const observer of observers) observer() })
      expect(list.style.height).toBe('302px')
      expect(list.scrollTop).toBe(532 - 302)
    } finally {
      Object.defineProperty(Element.prototype, 'scrollTop', scrollTop)
      delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight
      delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: tall })
      vi.restoreAllMocks()
    }
  })

  it('fits the open list into what little room there is, with Clear all outside the part that scrolls', async () => {
    const tall = window.innerHeight
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 420 })
    function Floor() {
      const ref = useRef<HTMLDivElement>(null)
      useToastFloor(ref)
      return <div ref={ref} className="floor" style={{ padding: '8px' }} />
    }
    // Only 50px over the bar, under the status bar's 12px gap.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('floor')) return DOMRect.fromRect({ x: 0, y: 62, width: 360, height: 358 })
      if (this.classList.contains('m-toast-swipe')) return DOMRect.fromRect({ x: 0, y: 0, width: 344, height: 60 })
      return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 })
    })
    try {
      render(<><Floor /><ToastHost /></>)
      show({ message: 'One' })
      show({ message: 'Two' })
      await waitFor(() => expect(region()).toHaveAttribute('data-floored'))
      fireEvent.click(within(region()).getByRole('button', { name: 'Show 2 notifications' }))
      expect(region().style.height).toBe('50px')
      const list = region().querySelector<HTMLElement>('.m-toaster__scroll')!
      expect(list.style.height).toBe('16px')
      const clear = within(region()).getByRole('button', { name: 'Clear all' })
      expect(list.contains(clear)).toBe(false)
      expect(clear.parentElement!.style.bottom).toBe('22px')
    } finally {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: tall })
      vi.restoreAllMocks()
    }
  })

  it('sits just above the screen’s floor, inset as it is, and lifts Go to latest above itself', async () => {
    function Floor({ hideWithKeyboard = false }: { hideWithKeyboard?: boolean }) {
      const ref = useRef<HTMLDivElement>(null)
      useToastFloor(ref, { hideWithKeyboard })
      return <div ref={ref} className="floor" style={{ padding: '8px 14px 20px' }} />
    }
    const height = window.innerHeight
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('floor')) return DOMRect.fromRect({ x: 0, y: height - 80, width: 390, height: 80 })
      if (this.classList.contains('m-toast-swipe')) return DOMRect.fromRect({ x: 0, y: 0, width: 362, height: 52 })
      return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 })
    })
    const { rerender } = render(<><Floor hideWithKeyboard /><ToastHost /></>)
    show({ message: 'Copied' })
    await waitFor(() => expect(region()).toHaveAttribute('data-floored'))
    // 8px over the floor's content (its top padding), at its side padding.
    expect(region().style.bottom).toBe(`${80 - 8 + 8}px`)
    expect(region().style.left).toBe('14px')
    expect(region().style.width).toBe(`${390 - 28}px`)
    expect(document.documentElement.style.getPropertyValue('--m-toast-space')).toBe('52px')

    // The dock steps away while the keyboard is up: the stack sits on the keyboard then.
    act(() => { document.documentElement.dataset.keyboard = 'open' })
    await waitFor(() => expect(region()).not.toHaveAttribute('data-floored'))
    expect(document.documentElement.style.getPropertyValue('--m-toast-space')).toBe('')
    // A composer stays over the keyboard.
    rerender(<><Floor /><ToastHost /></>)
    await waitFor(() => expect(region()).toHaveAttribute('data-floored'))
    vi.restoreAllMocks()
  })

  it('takes the place of the closed bar above a message box, and sits above the open one', async () => {
    const height = window.innerHeight
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('m-thread__composer')) return DOMRect.fromRect({ x: 0, y: height - 140, width: 390, height: 140 })
      if (this.classList.contains('m-box-bar')) return DOMRect.fromRect({ x: 8, y: height - 132, width: 374, height: 50 })
      // Open, its list grows up from the same foot.
      if (this.classList.contains('m-box-bar__card')) return DOMRect.fromRect({ x: 8, y: height - 82 - 160, width: 374, height: 160 })
      if (this.classList.contains('m-toast-swipe')) return DOMRect.fromRect({ x: 0, y: 0, width: 374, height: 64 })
      return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 })
    })
    function Page({ items }: { items: BoxBarItem[] }) {
      const ref = useRef<HTMLDivElement>(null)
      useToastFloor(ref)
      return <div ref={ref} className="m-thread__composer" style={{ padding: '8px 8px 20px' }}><BoxBar items={items} /></div>
    }
    const row = (key: string): BoxBarItem => ({ key, rank: BOX_RANK.work, row: <BoxRow icon={null} title={key} /> })
    const { rerender } = render(<><Page items={[row('One'), row('Two')]} /><ToastHost /></>)
    show({ message: 'Reacted' })
    // On the bar's own lower edge, as wide as it; the arrow over it rises by what the toast is taller.
    await waitFor(() => expect(region().style.bottom).toBe(`${140 - 8 - 50}px`))
    expect(region()).toHaveAttribute('data-box')
    expect(region().style.width).toBe('374px')
    expect(document.documentElement.style.getPropertyValue('--m-toast-space')).toBe('14px')

    // Open, the bar is a list in use: the toast goes over it, on none of its rows.
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 more' }))
    await waitFor(() => expect(region().style.bottom).toBe(`${82 + 160 + 8}px`))
    expect(document.documentElement.style.getPropertyValue('--m-toast-space')).toBe('64px')
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }))
    await waitFor(() => expect(region().style.bottom).toBe(`${140 - 8 - 50}px`))
    // No bar: as over any floor.
    rerender(<><Page items={[]} /><ToastHost /></>)
    act(() => { toastFloorMoved() })
    await waitFor(() => expect(region().style.bottom).toBe(`${140 - 8 + 8}px`))
    vi.restoreAllMocks()
  })

  it('sits on top of a sheet that asks for it while that is open, and leaves the others alone', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('m-sheet__panel') ? new DOMRect(0, window.innerHeight - 300, 400, 300) : new DOMRect(0, 0, 0, 0)
    })
    const page = (open: boolean, toastsAbove: boolean) => <><Sheet open={open} title="Not archived" onClose={() => undefined} toastsAbove={toastsAbove}>Words</Sheet><ToastHost /></>
    const { rerender } = render(page(false, true))
    act(() => { showToast({ message: 'Archived “Fix tests”.' }) })
    expect(region().style.bottom).toBe('')
    rerender(page(true, true))
    expect(parseFloat(region().style.bottom)).toBeGreaterThan(300)
    rerender(page(false, true))
    expect(region().style.bottom).toBe('')
    rerender(page(true, false))
    expect(region().style.bottom).toBe('')
  })

  it('keeps the action where it is under a touch: only a keyboard brings × into a closed stack', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/ui/toast/toast.css'), 'utf8')
    expect(css).toMatch(/\.m-toast:has\(:focus-visible\) \.m-toast__close \{ width: 36px/)
    expect(css).not.toMatch(/:focus-within[^{]*\.m-toast__close/)
  })

  it('moves Go to latest and the bot chat’s tasks up by the stack’s height, and respects reduced motion', () => {
    const bar = readFileSync(resolve(process.cwd(), 'src/ui/theme/box-bar.css'), 'utf8')
    const bots = readFileSync(resolve(process.cwd(), 'src/ui/bots/bots.css'), 'utf8')
    const toast = readFileSync(resolve(process.cwd(), 'src/ui/toast/toast.css'), 'utf8')
    expect(bar).toMatch(/\.m-to-latest \{[^}]*bottom: calc\(100% \+ 4px \+ var\(--m-toast-space, 0px\)\)/)
    expect(bots).toMatch(/\.bot-tasks-pill \{[^}]*bottom: calc\(100% \+ 4px \+ var\(--m-toast-space, 0px\)\)/)
    expect(toast).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[^@]*\.m-toast,[^@]*animation-duration: 0\.01s/)
    // The app's reduced motion eases every property over 1ms; the open list's sizes must not, or it opens scrolled to
    // the oldest toast.
    expect(toast).toMatch(/\.m-toaster__scroll,\s*\.m-toaster__list \{ transition-property: none; \}/)
  })
})

describe('statuses that are toasts now', () => {
  it('a voice chat note ("No reply came back") is a toast over the bar', () => {
    const controller = { levels: null, exit: vi.fn(), sendNow: vi.fn(), stopReply: vi.fn(), toggleMute: vi.fn(), interrupt: vi.fn(), start: vi.fn(), chosen: vi.fn(), closeChooser: vi.fn() } as unknown as VoiceModeController
    const state: VoiceState = { phase: 'listening', muted: false, heard: false, partial: '', said: '', notice: 'No reply came back.', shortNotice: null, error: null, chooser: null, preparing: null }
    render(<><VoiceChatBar voice={{ available: true, open: true, state, controller, start: () => undefined }} /><ToastHost /></>)
    expect(within(region()).getByRole('status')).toHaveTextContent('No reply came back.')
    expect(document.querySelector('.m-voice')).not.toHaveTextContent('No reply came back.')
  })

  it('a read aloud that cannot start shows no toast: its button just goes back to idle', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    render(<ToastHost />)
    const speech = { speak: () => Promise.reject(new SpeechError('invalid', 'The voice is busy.')) } as unknown as ComputerSpeech
    act(() => readAloud.toggle(speech, 'message-1', 'Hello there.'))
    await waitFor(() => expect(readAloud.get().status).toBe('idle'))
    expect(screen.queryByRole('region', { name: 'Notifications' })).toBeNull()
    expect(screen.queryByText('The voice is busy.')).toBeNull()
    vi.restoreAllMocks()
  })

  it('a Stop that reached a reply that had ended while another started says to tap Stop again, as a toast', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }], tickMs: 400 })
    await screen.findByLabelText('Message')
    await screen.findByRole('button', { name: /^Thread settings: / })
    const session = (connection as FakeMousseConnection).lastSession!
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'First' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    session.abort = async () => { throw new Error('That reply ended, and another one started before the Stop arrived. Tap Stop again to stop it.') }
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(await within(await screen.findByRole('region', { name: 'Notifications' })).findByRole('alert')).toHaveTextContent('Tap Stop again to stop it.')
  })

  it('a thread’s passing error is a toast; a message that did not send stays above the composer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }], tickMs: 40 })
    await screen.findByLabelText('Message')
    await screen.findByRole('button', { name: /^Thread settings: / })
    const session = (connection as FakeMousseConnection).lastSession!
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'First' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    session.abort = async () => { throw new Error('The computer couldn’t stop the reply.') }
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(await within(await screen.findByRole('region', { name: 'Notifications' })).findByRole('alert')).toHaveTextContent('The computer couldn’t stop the reply.')
    expect(document.querySelector('.m-thread__composer [data-tone=danger]')).toBeNull()

    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    session.send = async () => { throw new Error('The computer is offline.') }
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Second' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(document.querySelector('.m-thread__composer .m-box-row[data-tone=danger]')).toHaveTextContent('The computer is offline.'))
    expect(currentToasts().some((toast) => toast.message === 'The computer is offline.')).toBe(false)
  })
})
