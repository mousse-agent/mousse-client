import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { AddressBar, NOT_WEB_TEXT, navigableUrl } from '../../src/ui/browser/AddressBar'
import { ReconnectChip, RECONNECTING_TEXT } from '../../src/ui/browser/ReconnectChip'
import { closeTopLayer, resetBackLayers, useBackLayer } from '../../src/ui/state/backLayers'
import type { BrowserInput } from '../../src/connection/browserInput'
import { QUIET_RECONNECT_MS, RECONNECTING_HINT_MS } from '../../src/connection/computerStore'

beforeEach(() => resetBackLayers())
afterEach(() => {
  cleanup()
  resetBackLayers()
  vi.useRealTimers()
})

function bar(held: boolean, url = 'https://a.test/') {
  const sent: BrowserInput[] = []
  let hints = 0
  const view = render(<AddressBar url={url} loading={false} held={held} backActive send={(input) => sent.push(input)} hint={() => { hints += 1 }} />)
  return { sent, hints: () => hints, view }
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
})

describe('the address bar', () => {
  it('sends back, forward, reload and a typed address while held', () => {
    const { sent, hints } = bar(true)
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(screen.getByRole('button', { name: 'Forward' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
    fireEvent.click(screen.getByRole('button', { name: 'Address: https://a.test/' }))
    const field = screen.getByRole('textbox', { name: 'Address' })
    expect(field).toHaveAttribute('inputmode', 'url')
    expect(field).toHaveAttribute('autocorrect', 'off')
    fireEvent.change(field, { target: { value: 'example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Go' }))
    expect(sent).toEqual([{ kind: 'back' }, { kind: 'forward' }, { kind: 'reload' }, { kind: 'navigate', url: 'https://example.com/' }])
    expect(hints()).toBe(0)
  })

  it('refuses a non-web address calmly and sends nothing', () => {
    const { sent } = bar(true)
    fireEvent.click(screen.getByRole('button', { name: 'Address: https://a.test/' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Address' }), { target: { value: 'javascript:alert(1)' } })
    fireEvent.click(screen.getByRole('button', { name: 'Go' }))
    expect(screen.getByRole('status')).toHaveTextContent(NOT_WEB_TEXT)
    expect(sent).toEqual([])
  })

  it('without control, sends nothing, keeps the address read only and asks to take control', () => {
    const { sent, hints } = bar(false)
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(screen.getByRole('button', { name: 'Forward' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
    fireEvent.click(screen.getByRole('button', { name: 'Address: https://a.test/' }))
    expect(screen.queryByRole('textbox', { name: 'Address' })).toBeNull()
    expect(sent).toEqual([])
    expect(hints()).toBe(4)
  })

  it('shows reload busy while the page loads', () => {
    render(<AddressBar url="https://a.test/" loading held backActive send={() => undefined} hint={() => undefined} />)
    expect(screen.getByRole('button', { name: 'Loading…' })).toHaveAttribute('aria-busy', 'true')
  })
})

describe('Android Back on the Browser screen', () => {
  function Screen({ url, held }: { url: string; held: boolean }) {
    const [fullscreen, setFullscreen] = useState(false)
    useBackLayer(fullscreen, () => setFullscreen(false))
    return (
      <>
        <button type="button" onClick={() => setFullscreen(true)}>Full screen</button>
        <AddressBar url={url} loading={false} held={held} backActive={!fullscreen} send={(input) => sent.push(input)} hint={() => undefined} />
      </>
    )
  }
  let sent: BrowserInput[] = []
  beforeEach(() => { sent = [] })

  it('leaves full screen first, then goes back in the page while held, and never traps the person', () => {
    const { rerender } = render(<Screen url="https://a.test/" held />)
    // Nothing to go back to yet: Back is the app's.
    expect(closeTopLayer()).toBe(false)
    rerender(<Screen url="https://b.test/" held />)
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }))
    act(() => { expect(closeTopLayer()).toBe(true) })
    expect(sent).toEqual([])
    act(() => { expect(closeTopLayer()).toBe(true) })
    expect(sent).toEqual([{ kind: 'back' }])
    // Back at the first page: the next Back leaves the screen.
    rerender(<Screen url="https://a.test/" held />)
    expect(closeTopLayer()).toBe(false)
  })

  it('works as before without control', () => {
    const { rerender } = render(<Screen url="https://a.test/" held={false} />)
    rerender(<Screen url="https://b.test/" held={false} />)
    expect(closeTopLayer()).toBe(false)
    expect(sent).toEqual([])
  })
})

describe('the reconnect chip', () => {
  it('shows calmly after a few seconds of a lost stream, goes with a fresh picture, and gives way after the quiet window', () => {
    vi.useFakeTimers()
    const { rerender } = render(<ReconnectChip lost />)
    expect(screen.queryByText(RECONNECTING_TEXT)).toBeNull()
    act(() => { vi.advanceTimersByTime(RECONNECTING_HINT_MS) })
    expect(screen.getByRole('status')).toHaveTextContent(RECONNECTING_TEXT)
    rerender(<ReconnectChip lost={false} />)
    expect(screen.queryByText(RECONNECTING_TEXT)).toBeNull()
    rerender(<ReconnectChip lost />)
    act(() => { vi.advanceTimersByTime(QUIET_RECONNECT_MS) })
    expect(screen.queryByText(RECONNECTING_TEXT)).toBeNull()
  })
})

describe('the page’s problem', () => {
  it('shows as an info card, not a red alert', async () => {
    const { BrowserView } = await import('../../src/ui/browser/BrowserView')
    render(<BrowserView state={{ open: true, control: 'bot', tab: { url: 'https://a.test/', title: 'A' }, tabs: [], loading: false, windowed: false, problem: 'a.test can’t be reached.' }} />)
    const card = screen.getByText('a.test can’t be reached.')
    expect(card).toHaveClass('m-notice--info')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('the address bar with the rest of the Browser screen', () => {
  const held = { phase: 'held' as const, health: 'ok' as const, usable: true, typable: true, focus: { kind: 'text' as const, generation: 1 } }
  const state = { open: true, control: 'owner' as const, tab: { url: 'https://a.test/', title: 'A' }, tabs: [], loading: false, windowed: false, holder: 'this-view' as const, focus: { kind: 'text' as const, generation: 1 } }

  it('never sends a typed address to the page as text, with the page’s keyboard on screen', async () => {
    const { BrowserView } = await import('../../src/ui/browser/BrowserView')
    const sent: BrowserInput[] = []
    const control = { send: (input: BrowserInput) => { sent.push(input); return { seq: 1, done: new Promise(() => undefined) } }, setInputReady: () => undefined, current: held } as never
    render(<BrowserView state={state} live control={{ state: held, control, focusChecks: true }} />)
    expect(screen.getByRole('button', { name: 'Keyboard' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Address: https://a.test/' }))
    const field = screen.getByRole('textbox', { name: 'Address' })
    fireEvent.keyDown(field, { key: 'e' })
    fireEvent.input(field, { target: { value: 'example.com' } })
    fireEvent.change(field, { target: { value: 'example.com' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: 'Go' }))
    expect(sent).toEqual([{ kind: 'navigate', url: 'https://example.com/' }])
  })

  it('shows no address bar, hint or reconnect chip in picture in picture', async () => {
    vi.useFakeTimers()
    const { BrowserView } = await import('../../src/ui/browser/BrowserView')
    const control = { send: () => ({ seq: 1, done: new Promise(() => undefined) }), setInputReady: () => undefined, current: held } as never
    const picture = { bytes: new Uint8Array([1]), type: 'image/jpeg', width: 360, height: 640, at: 1 }
    render(<BrowserView state={state} live={false} stale picture={picture} control={{ state: held, control, focusChecks: true }} pip />)
    act(() => { vi.advanceTimersByTime(RECONNECTING_HINT_MS + 100) })
    expect(screen.queryByRole('button', { name: /^Address/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
    expect(screen.queryByText(RECONNECTING_TEXT)).toBeNull()
    expect(screen.queryByText('Take control to use the page')).toBeNull()
  })
})

describe('the address bar, round two', () => {
  const held = { phase: 'held' as const, health: 'ok' as const, usable: true, typable: true }
  const stateAt = (url: string) => ({ open: true, control: 'owner' as const, tab: { url, title: url }, tabs: [], loading: false, windowed: false, holder: 'this-view' as const })

  it('keeps the pages seen while held across full screen: Back after leaving it goes to the page before', async () => {
    const { BrowserView } = await import('../../src/ui/browser/BrowserView')
    const sent: BrowserInput[] = []
    const control = { send: (input: BrowserInput) => { sent.push(input); return { seq: 1, done: new Promise(() => undefined) } }, setInputReady: () => undefined, current: held } as never
    const handle = { state: held, control }
    const view = render(<BrowserView state={stateAt('https://a.test/')} live control={handle} onFullscreen={() => undefined} />)
    view.rerender(<BrowserView state={stateAt('https://b.test/')} live control={handle} onFullscreen={() => undefined} />)
    // Full screen hides the address bar, then it comes back.
    view.rerender(<BrowserView state={stateAt('https://b.test/')} live control={handle} fullscreen onFullscreen={() => undefined} />)
    expect(screen.queryByRole('button', { name: /^Address/ })).toBeNull()
    view.rerender(<BrowserView state={stateAt('https://b.test/')} live control={handle} onFullscreen={() => undefined} />)
    act(() => { expect(closeTopLayer()).toBe(true) })
    expect(sent).toEqual([{ kind: 'back' }])
  })

  it('sends the address on a pointer tap of Go: the button never takes focus from the field', () => {
    const { sent } = bar(true)
    fireEvent.click(screen.getByRole('button', { name: 'Address: https://a.test/' }))
    const field = screen.getByRole('textbox', { name: 'Address' })
    field.focus()
    fireEvent.change(field, { target: { value: 'example.com' } })
    const go = screen.getByRole('button', { name: 'Go' })
    // The browser moves focus on a press unless the press's default is stopped.
    expect(fireEvent.pointerDown(go)).toBe(false)
    expect(fireEvent.mouseDown(go)).toBe(false)
    expect(document.activeElement).toBe(field)
    fireEvent.click(go)
    expect(sent).toEqual([{ kind: 'navigate', url: 'https://example.com/' }])
  })
})
