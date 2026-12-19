import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AddressPill, NOT_WEB_TEXT, navigableUrl, shownHost, type AddressStatus } from '../../src/ui/browser/AddressBar'
import { RECONNECTING_TEXT, useReconnectStage } from '../../src/ui/browser/reconnectStage'
import { BrowserView, NUDGE_MS } from '../../src/ui/browser/BrowserView'
import { closeTopLayer, resetBackLayers } from '../../src/ui/state/backLayers'
import type { BrowserInput } from '../../src/connection/browserInput'
import type { BrowserState } from '../../src/connection/threadPanels'
import type { ControlState } from '../../src/connection/browserControl'
import { QUIET_RECONNECT_MS, RECONNECTING_HINT_MS } from '../../src/connection/computerStore'

beforeEach(() => resetBackLayers())
afterEach(() => {
  cleanup()
  resetBackLayers()
  vi.useRealTimers()
})

const HELD: ControlState = { phase: 'held', health: 'ok', usable: true, typable: true }
const AGENT: ControlState = { phase: 'view', health: 'ok', usable: false, typable: false }
const stateAt = (url: string, extra: Partial<BrowserState> = {}): BrowserState => ({ open: true, control: 'owner', tab: { url, title: url }, tabs: [], loading: false, windowed: false, holder: 'this-view', ...extra })

/** The Browser screen with a control that records what it sends; `held` says who has the page. */
function screenWith(held: boolean, url = 'https://a.test/', extra: Partial<BrowserState> = {}) {
  const sent: BrowserInput[] = []
  const takes: Array<{ keep?: boolean }> = []
  const current = held ? HELD : AGENT
  const control = {
    send: (input: BrowserInput) => { sent.push(input); return { seq: 1, done: new Promise(() => undefined) } },
    setInputReady: () => undefined,
    take: (options: { keep?: boolean }) => { takes.push(options); return Promise.resolve() },
    takeOver: (options: { keep?: boolean }) => { takes.push(options); return Promise.resolve() },
    release: () => undefined,
    current,
  } as never
  const handle = { state: current, control }
  const view = render(<BrowserView state={stateAt(url, held ? extra : { control: 'bot', holder: 'bot', ...extra })} live control={handle} onRestart={() => undefined} />)
  return { sent, takes, view, handle }
}

const menuItem = (name: string) => {
  if (!screen.queryByRole('menu')) fireEvent.click(screen.getByRole('button', { name: 'More' }))
  return screen.getByRole('menuitem', { name })
}

describe('the address to open', () => {
  it('adds https:// without a scheme and refuses anything but http(s)', () => {
    expect(navigableUrl('example.com')).toEqual({ url: 'https://example.com/' })
    expect(navigableUrl('example.com/a?b=1')).toEqual({ url: 'https://example.com/a?b=1' })
    expect(navigableUrl('localhost:5173')).toEqual({ url: 'https://localhost:5173/' })
    expect(navigableUrl('http://x.test')).toEqual({ url: 'http://x.test/' })
    expect(navigableUrl('javascript:alert(1)')).toEqual({ error: NOT_WEB_TEXT })
    expect(navigableUrl('file:///etc/passwd')).toEqual({ error: NOT_WEB_TEXT })
    expect(navigableUrl('  ')).toEqual({ error: NOT_WEB_TEXT })
  })

  it('shows only the site’s host in the pill', () => {
    expect(shownHost('https://docs.acme.dev/guide/start?x=1')).toBe('docs.acme.dev')
    expect(shownHost('https://www.example.com/')).toBe('example.com')
    expect(shownHost('http://localhost:5173/')).toBe('localhost:5173')
    expect(shownHost('about:blank')).toBe('about:blank')
    expect(shownHost('')).toBe('New tab')
  })
})

describe('the address pill', () => {
  it('opens a typed address with the keyboard’s Go key while held, with no Go button', () => {
    const { sent } = screenWith(true)
    const pill = screen.getByRole('button', { name: 'Address: https://a.test/' })
    expect(pill).toHaveTextContent('a.test')
    fireEvent.click(pill)
    const field = screen.getByRole('textbox', { name: 'Address' })
    expect(field).toHaveAttribute('inputmode', 'url')
    expect(field).toHaveAttribute('enterkeyhint', 'go')
    expect(field).toHaveAttribute('autocorrect', 'off')
    expect(field).toHaveValue('https://a.test/')
    expect(screen.queryByRole('button', { name: 'Go' })).toBeNull()
    // The bar's other buttons and the dock step aside while the address is edited.
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull()
    expect(document.querySelector('.m-browser__dock')).toBeNull()
    fireEvent.change(field, { target: { value: 'example.com' } })
    fireEvent.submit(field.closest('form')!)
    expect(sent).toEqual([{ kind: 'navigate', url: 'https://example.com/' }])
    expect(screen.queryByRole('textbox', { name: 'Address' })).toBeNull()
  })

  it('clears with ✕ and cancels with ←, both without taking the field’s focus', () => {
    const { sent } = screenWith(true)
    fireEvent.click(screen.getByRole('button', { name: 'Address: https://a.test/' }))
    const field = screen.getByRole('textbox', { name: 'Address' })
    field.focus()
    const clear = screen.getByRole('button', { name: 'Clear' })
    expect(fireEvent.pointerDown(clear)).toBe(false)
    expect(fireEvent.mouseDown(clear)).toBe(false)
    fireEvent.click(clear)
    expect(field).toHaveValue('')
    expect(document.activeElement).toBe(field)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('textbox', { name: 'Address' })).toBeNull()
    expect(sent).toEqual([])
  })

  it('refuses a non-web address calmly in the toast and sends nothing', () => {
    const { sent } = screenWith(true)
    fireEvent.click(screen.getByRole('button', { name: 'Address: https://a.test/' }))
    const field = screen.getByRole('textbox', { name: 'Address' })
    fireEvent.change(field, { target: { value: 'javascript:alert(1)' } })
    fireEvent.submit(field.closest('form')!)
    expect(screen.getByText(NOT_WEB_TEXT).closest('.m-browser__toast')).toHaveAttribute('role', 'status')
    expect(screen.getByRole('textbox', { name: 'Address' })).toBeInTheDocument()
    expect(sent).toEqual([])
  })

  it('without control, never takes control: it points to the switch, which wiggles and rings', () => {
    vi.useFakeTimers()
    const { sent, takes } = screenWith(false)
    fireEvent.click(screen.getByRole('button', { name: 'Address: https://a.test/' }))
    expect(screen.queryByRole('textbox', { name: 'Address' })).toBeNull()
    expect(takes).toEqual([])
    expect(document.querySelector('.m-browser__dock')).toHaveAttribute('data-nudge')
    expect(screen.getByRole('button', { name: 'Take control' })).toHaveAttribute('data-ring')
    expect(screen.getByText('Take control to use the page')).toHaveClass('m-sr-only')
    act(() => { vi.advanceTimersByTime(NUDGE_MS) })
    expect(document.querySelector('.m-browser__dock')).not.toHaveAttribute('data-nudge')
    // Back, Forward and Reload in ⋮ are dimmed and point to the switch too.
    for (const name of ['Back', 'Forward', 'Reload']) {
      expect(menuItem(name)).toHaveAttribute('data-dim')
      fireEvent.click(menuItem(name))
      expect(screen.queryByRole('menu')).toBeNull()
      expect(document.querySelector('.m-browser__dock')).toHaveAttribute('data-nudge')
    }
    expect(sent).toEqual([])
  })

  it('says the status by a dot: live, reconnecting, or an eye where the page can only be watched', () => {
    const status = (value: AddressStatus) => render(<AddressPill url="https://a.test/" status={value} held={false} readOnly={false} editing={false} onEditing={() => undefined} navigate={() => undefined} nudge={() => undefined} say={() => undefined} />)
    status({ kind: 'live', label: 'Live' })
    expect(document.querySelector('.m-browser__dot')).toHaveAttribute('data-state', 'live')
    expect(screen.getByRole('button', { name: 'Address: https://a.test/' })).toHaveAccessibleDescription('Live')
    cleanup()
    status({ kind: 'reconnecting', label: RECONNECTING_TEXT })
    expect(document.querySelector('.m-browser__dot')).toHaveAttribute('data-state', 'reconnecting')
    cleanup()
    status({ kind: 'live', label: 'Live', viewOnly: 'This computer lets this phone view the page only.' })
    expect(document.querySelector('.m-browser__dot')).toBeNull()
    expect(document.querySelector('.m-browser__url-eye')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Address: https://a.test/' })).toHaveAccessibleDescription('Live This computer lets this phone view the page only.')
  })

  it('draws a thin loading line under the bar while the page loads', () => {
    screenWith(true, 'https://a.test/', { loading: true })
    expect(screen.getByRole('progressbar', { name: 'Loading the page' })).toBeInTheDocument()
  })
})

describe('the ⋮ menu', () => {
  it('sends Back, Forward and Reload while held, and closes after each', () => {
    const { sent } = screenWith(true)
    fireEvent.click(menuItem('Back'))
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(menuItem('Forward'))
    fireEvent.click(menuItem('Reload'))
    expect(sent).toEqual([{ kind: 'back' }, { kind: 'forward' }, { kind: 'reload' }])
  })

  it('holds Desktop site, Restart view and Panels, and closes on Back', () => {
    const layouts: number[] = []
    let restarts = 0
    let panels = 0
    render(<BrowserView state={stateAt('https://a.test/')} live layout={1} onLayout={(layout) => layouts.push(layout)} onRestart={() => { restarts += 1 }} onPanels={() => { panels += 1 }} />)
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    const desktop = screen.getByRole('menuitemcheckbox', { name: 'Desktop site' })
    expect(desktop).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(desktop)
    expect(layouts).toEqual([2])
    fireEvent.click(menuItem('Restart view'))
    fireEvent.click(menuItem('Panels'))
    expect([restarts, panels]).toEqual([1, 1])
    menuItem('Restart view')
    act(() => { expect(closeTopLayer()).toBe(true) })
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('Android Back on the Browser screen', () => {
  it('goes back in the page while held once there is a page before, never in full screen, and never traps the person', () => {
    const sent: BrowserInput[] = []
    const control = { send: (input: BrowserInput) => { sent.push(input); return { seq: 1, done: new Promise(() => undefined) } }, setInputReady: () => undefined, current: HELD } as never
    const handle = { state: HELD, control }
    const view = render(<BrowserView state={stateAt('https://a.test/')} live control={handle} onFullscreen={() => undefined} />)
    // Nothing to go back to yet: Back is the app's.
    expect(closeTopLayer()).toBe(false)
    view.rerender(<BrowserView state={stateAt('https://b.test/')} live control={handle} onFullscreen={() => undefined} />)
    // Full screen hides the bar and keeps the pages seen: its own Back leaves it first (the panel's), never the page's.
    view.rerender(<BrowserView state={stateAt('https://b.test/')} live control={handle} fullscreen onFullscreen={() => undefined} />)
    expect(screen.queryByRole('button', { name: /^Address/ })).toBeNull()
    expect(closeTopLayer()).toBe(false)
    view.rerender(<BrowserView state={stateAt('https://b.test/')} live control={handle} onFullscreen={() => undefined} />)
    act(() => { expect(closeTopLayer()).toBe(true) })
    expect(sent).toEqual([{ kind: 'back' }])
    // Back at the first page: the next Back leaves the screen.
    view.rerender(<BrowserView state={stateAt('https://a.test/')} live control={handle} onFullscreen={() => undefined} />)
    expect(closeTopLayer()).toBe(false)
  })

  it('works as before without control', () => {
    const { view } = screenWith(false)
    view.rerender(<BrowserView state={stateAt('https://b.test/', { control: 'bot', holder: 'bot' })} live />)
    expect(closeTopLayer()).toBe(false)
  })
})

describe('reconnecting', () => {
  function Stage({ lost }: { lost: boolean }) {
    return <span>{useReconnectStage(lost)}</span>
  }

  it('shows only after a few seconds of a lost stream, goes with a fresh picture, and gives way after the quiet window', () => {
    vi.useFakeTimers()
    const { rerender } = render(<Stage lost />)
    expect(screen.getByText('quiet')).toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(RECONNECTING_HINT_MS) })
    expect(screen.getByText('shown')).toBeInTheDocument()
    rerender(<Stage lost={false} />)
    expect(screen.getByText('quiet')).toBeInTheDocument()
    rerender(<Stage lost />)
    act(() => { vi.advanceTimersByTime(QUIET_RECONNECT_MS) })
    expect(screen.getByText('over')).toBeInTheDocument()
  })

  it('turns the dot amber after a few seconds of a lost stream, never a separate chip', () => {
    vi.useFakeTimers()
    const picture = { bytes: new Uint8Array([1]), type: 'image/jpeg', width: 360, height: 640, at: 1 }
    const state = stateAt('https://a.test/')
    const view = render(<BrowserView state={state} live picture={picture} />)
    view.rerender(<BrowserView state={state} live={false} picture={picture} stale />)
    act(() => { vi.advanceTimersByTime(RECONNECTING_HINT_MS - 100) })
    // A short blip shows no reconnecting, and a picture from before is never called Live.
    expect(document.querySelector('.m-browser__dot')).toHaveAttribute('data-state', 'idle')
    act(() => { vi.advanceTimersByTime(200) })
    expect(document.querySelector('.m-browser__dot')).toHaveAttribute('data-state', 'reconnecting')
    expect(screen.getByRole('button', { name: 'Address: https://a.test/' })).toHaveAccessibleDescription(RECONNECTING_TEXT)
    expect(document.querySelector('.m-browser__reconnect')).toBeNull()
  })
})

describe('the page’s problem', () => {
  it('shows in the toast, calmly, not as a red alert', () => {
    render(<BrowserView state={{ open: true, control: 'bot', tab: { url: 'https://a.test/', title: 'A' }, tabs: [], loading: false, windowed: false, problem: 'a.test can’t be reached.' }} />)
    const toast = screen.getByText('a.test can’t be reached.').closest('.m-browser__toast')
    expect(toast).toHaveAttribute('role', 'status')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('the address with the rest of the Browser screen', () => {
  const held = { phase: 'held' as const, health: 'ok' as const, usable: true, typable: true, focus: { kind: 'text' as const, generation: 1 } }
  const state = { open: true, control: 'owner' as const, tab: { url: 'https://a.test/', title: 'A' }, tabs: [], loading: false, windowed: false, holder: 'this-view' as const, focus: { kind: 'text' as const, generation: 1 } }

  it('never sends a typed address to the page as text, with the page’s keyboard on screen', () => {
    const sent: BrowserInput[] = []
    const control = { send: (input: BrowserInput) => { sent.push(input); return { seq: 1, done: new Promise(() => undefined) } }, setInputReady: () => undefined, current: held } as never
    render(<BrowserView state={state} live control={{ state: held, control, focusChecks: true }} />)
    expect(screen.getByRole('button', { name: 'Keyboard' }).closest('.m-browser__dock')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Address: https://a.test/' }))
    const field = screen.getByRole('textbox', { name: 'Address' })
    fireEvent.keyDown(field, { key: 'e' })
    fireEvent.input(field, { target: { value: 'example.com' } })
    fireEvent.change(field, { target: { value: 'example.com' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    fireEvent.submit(field.closest('form')!)
    expect(sent).toEqual([{ kind: 'navigate', url: 'https://example.com/' }])
  })

  it('shows no bar, dock, toast or reconnect dot in picture in picture', () => {
    vi.useFakeTimers()
    const control = { send: () => ({ seq: 1, done: new Promise(() => undefined) }), setInputReady: () => undefined, current: held } as never
    const picture = { bytes: new Uint8Array([1]), type: 'image/jpeg', width: 360, height: 640, at: 1 }
    render(<BrowserView state={state} live={false} stale picture={picture} control={{ state: held, control, focusChecks: true }} pip />)
    act(() => { vi.advanceTimersByTime(RECONNECTING_HINT_MS + 100) })
    expect(screen.queryByRole('button', { name: /^Address/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull()
    expect(document.querySelector('.m-browser__dock')).toBeNull()
    expect(screen.queryByText(RECONNECTING_TEXT)).toBeNull()
    expect(screen.queryByText('Take control to use the page')).toBeNull()
  })
})
