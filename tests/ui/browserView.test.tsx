import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import type { MutableRefObject } from 'react'
import type { BrowserPicture, BrowserState } from '../../src/connection/threadPanels'
import { BrowserView, imageStyle, type BrowserPageHandle } from '../../src/ui/browser/BrowserView'
import { fitted, pageAt, pinched } from '../../src/ui/browser/viewTransform'

const state: BrowserState = { open: true, control: 'bot', tab: { url: 'https://a.test/', title: 'Page A', pageKey: 'a' }, tabs: [], loading: false, windowed: false }
const pictureOf = (id: number, viewport = { width: 400, height: 400 }): BrowserPicture => ({ bytes: new Uint8Array([id]), type: 'image/jpeg', width: viewport.width, height: viewport.height, at: id, pageKey: 'a', id, viewport })
const frame = () => document.querySelector('.m-browser__frame')!

/** A 400×400 box at the screen's corner, as jsdom lays nothing out. */
function boxOf400() {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 400, height: 400, right: 400, bottom: 400, x: 0, y: 0, toJSON: () => ({}) })
}

/** Bitmaps decode at once; the canvas draws unless `draw.fails`; animation frames run when `frames.run()` says. */
function bitmapsAndCanvas() {
  const draw = { fails: false }
  vi.stubGlobal('createImageBitmap', vi.fn(() => Promise.resolve({ width: 400, height: 400, close: () => undefined })))
  const context = { setTransform: () => undefined, clearRect: () => undefined, drawImage: () => { if (draw.fails) throw new Error('No draw') }, imageSmoothingQuality: 'low' }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => context) as never)
  const queued: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => queued.push(callback))
  vi.stubGlobal('cancelAnimationFrame', () => undefined)
  const frames = { run: () => act(() => { for (const callback of queued.splice(0)) callback(0) }) }
  return { draw, frames }
}

beforeEach(boxOf400)
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('the Browser screen’s view', () => {
  it('takes back Live and input readiness when a redraw fails after one that worked', async () => {
    const { draw, frames } = bitmapsAndCanvas()
    const handle: MutableRefObject<BrowserPageHandle | null> = { current: null }
    render(<BrowserView state={state} live picture={pictureOf(1)} handle={handle} />)
    await act(async () => { await Promise.resolve() })
    frames.run()
    expect(frame()).toHaveAttribute('data-live')
    expect(frame()).toHaveAttribute('data-input-ready')
    expect(handle.current!.frameId()).toBe(1)
    // A rotation refits and redraws; the canvas is cleared and the draw throws.
    draw.fails = true
    act(() => { window.dispatchEvent(new Event('orientationchange')) })
    frames.run()
    expect(frame()).not.toHaveAttribute('data-live')
    expect(frame()).not.toHaveAttribute('data-input-ready')
    expect(handle.current!.frameId()).toBeUndefined()
    expect(handle.current!.pageAt(200, 200)).toBeUndefined()
    // A later draw that works brings it back.
    draw.fails = false
    act(() => { window.dispatchEvent(new Event('orientationchange')) })
    frames.run()
    expect(frame()).toHaveAttribute('data-live')
    expect(handle.current!.frameId()).toBe(1)
  })

  it('aims pageAt and frameId at the picture drawn, while a newer one is decoded but not drawn yet', async () => {
    const { frames } = bitmapsAndCanvas()
    const handle: MutableRefObject<BrowserPageHandle | null> = { current: null }
    const view = render(<BrowserView state={state} live picture={pictureOf(1)} handle={handle} />)
    await act(async () => { await Promise.resolve() })
    frames.run()
    expect(handle.current!.frameId()).toBe(1)
    expect(handle.current!.pageAt(300, 200)).toEqual({ x: 300, y: 200 })
    // B lays the page out wider: decoded and refit, but its draw has not run.
    view.rerender(<BrowserView state={state} live picture={pictureOf(2, { width: 800, height: 400 })} handle={handle} />)
    await act(async () => { await Promise.resolve() })
    expect(handle.current!.frameId()).toBe(1)
    // A's matrix, not B's (B would give 600, 200).
    expect(handle.current!.pageAt(300, 200)).toEqual({ x: 300, y: 200 })
    // A is still on screen: the page stays live and takes input through the gap, so a gesture isn't cut.
    expect(frame()).toHaveAttribute('data-live')
    expect(frame()).toHaveAttribute('data-input-ready')
    frames.run()
    expect(handle.current!.frameId()).toBe(2)
    expect(handle.current!.pageAt(300, 200)).toEqual({ x: 600, y: 200 })
  })

  it('takes no input while a newer picture of another page hides the canvas', async () => {
    const { frames } = bitmapsAndCanvas()
    const ready: boolean[] = []
    const control = { setInputReady: (on: boolean) => { ready.push(on) }, send: () => ({ seq: 0, done: new Promise(() => undefined) }), current: { phase: 'held', health: 'ok', usable: true } }
    const handle = { state: { phase: 'held' as const, health: 'ok' as const, usable: true, typable: true }, control: control as never }
    const view = render(<BrowserView state={state} live picture={pictureOf(1)} control={handle} />)
    await act(async () => { await Promise.resolve() })
    frames.run()
    expect(ready.at(-1)).toBe(true)
    // A picture of page B comes while the state is back on page A: the canvas hides behind the wait until it is redrawn.
    view.rerender(<BrowserView state={state} live picture={{ ...pictureOf(2), pageKey: 'b' }} control={handle} />)
    await act(async () => { await Promise.resolve() })
    expect(frame()).toHaveAttribute('data-waiting')
    expect(ready.at(-1)).toBe(false)
  })

  it('places the image fallback by the same matrix, so a pinch shows what pageAt names', async () => {
    vi.stubGlobal('createImageBitmap', undefined)
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:page', revokeObjectURL: () => undefined }))
    const handle: MutableRefObject<BrowserPageHandle | null> = { current: null }
    render(<BrowserView state={state} live picture={pictureOf(1)} handle={handle} />)
    const image = await waitFor(() => document.querySelector<HTMLImageElement>('.m-browser__frame img')!)
    expect(image.style.transformOrigin).toBe('0 0')
    expect(image.style.transform).toBe('translate(0px, 0px) scale(1)')
    // A centred 2× pinch.
    const stage = frame()
    const pointer = (type: string, pointerId: number, clientX = 0, clientY = 0) => act(() => {
      stage.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { pointerId, clientX, clientY, button: 0, pointerType: 'touch' }))
    })
    pointer('pointerdown', 1, 150, 200)
    pointer('pointerdown', 2, 250, 200)
    pointer('pointermove', 1, 100, 200)
    pointer('pointermove', 2, 300, 200)
    pointer('pointerup', 1)
    pointer('pointerup', 2)
    expect(image.style.transform).toBe('translate(-200px, -200px) scale(2)')
    const point = handle.current!.pageAt(300, 200)!
    expect(point).toEqual({ x: 250, y: 200 })
    // Where the image shows that page point: (-200 + 2 × 250, -200 + 2 × 200).
    expect([-200 + 2 * point.x, -200 + 2 * point.y]).toEqual([300, 200])
  })

  it('places the image fallback again when it shows again after another page’s picture', async () => {
    vi.stubGlobal('createImageBitmap', undefined)
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:page', revokeObjectURL: () => undefined }))
    const view = render(<BrowserView state={state} live picture={pictureOf(1)} />)
    await waitFor(() => expect(document.querySelector('.m-browser__frame img')).not.toBeNull())
    // The browser moved to page B: A's picture hides until the state is back on A.
    view.rerender(<BrowserView state={{ ...state, tab: { ...state.tab!, pageKey: 'b' } }} live picture={pictureOf(1)} />)
    expect(document.querySelector('.m-browser__frame img')).toBeNull()
    view.rerender(<BrowserView state={state} live picture={pictureOf(1)} />)
    const image = document.querySelector<HTMLImageElement>('.m-browser__frame img')!
    expect(image.style.transform).toBe('translate(0px, 0px) scale(1)')
    expect(image.style.transformOrigin).toBe('0 0')
  })

  it('gives the image fallback’s style from the draw matrix', () => {
    const box = { width: 400, height: 400 }
    const page = { width: 400, height: 400 }
    const view = pinched(box, page, fitted(box, page), { x: 200, y: 200 }, { x: 200, y: 200 }, 2)
    expect(imageStyle(box, page, view)).toEqual({ width: '400px', height: '400px', transform: 'translate(-200px, -200px) scale(2)', transformOrigin: '0 0' })
    expect(pageAt({ left: 0, top: 0, ...box }, page, view, 300, 200)).toEqual({ x: 250, y: 200 })
  })

  it('floats lines about control and typing over the page, with the Keyboard icon and who uses the page in the bar', async () => {
    bitmapsAndCanvas()
    const current = { phase: 'held' as const, health: 'unreachable' as const, usable: true, typable: true, focus: { kind: 'text' as const, generation: 1 } }
    const control = { send: () => ({ seq: 1, done: new Promise(() => undefined) }), setInputReady: () => undefined, current } as never
    const view = render(<BrowserView state={{ ...state, control: 'owner', holder: 'this-view' }} live picture={pictureOf(1)} control={{ state: current, control, focusChecks: true }} />)
    await act(async () => { await Promise.resolve() })
    // Over the page: it keeps its box whatever the line says.
    const line = screen.getByText('Can’t reach the page')
    expect(line.closest('.m-browser__float')!.parentElement).toBe(frame())
    expect(document.querySelector('.m-browser__notes')!.textContent).toBe('')
    // No words for what an icon says.
    expect(screen.getByRole('img', { name: 'You have control' }).closest('.m-browser__head')).not.toBeNull()
    expect(screen.queryByText('You have control')).toBeNull()
    expect(screen.queryByText('Someone took it over')).toBeNull()
    expect(screen.getByRole('button', { name: 'Keyboard' }).closest('.m-browser__head')).not.toBeNull()
    expect(document.querySelector('.m-browser__keyboard')).toBeNull()
    // The agent's page: its icon, and no line of words either.
    const agent = { ...current, phase: 'view' as const, health: 'ok' as const, usable: false, typable: false }
    view.rerender(<BrowserView state={state} live picture={pictureOf(1)} control={{ state: agent, control, focusChecks: true }} />)
    expect(screen.getByRole('img', { name: 'The agent is using the page' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Keyboard' })).toBeNull()
  })
})
