import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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

  it('says control notes in one toast over the page, with the Keyboard in the dock and who uses the page on the switch', async () => {
    bitmapsAndCanvas()
    const current = { phase: 'held' as const, health: 'unreachable' as const, usable: true, typable: true, focus: { kind: 'text' as const, generation: 1 } }
    const control = { send: () => ({ seq: 1, done: new Promise(() => undefined) }), setInputReady: () => undefined, release: vi.fn(), current } as never
    const view = render(<BrowserView state={{ ...state, control: 'owner', holder: 'this-view' }} live picture={pictureOf(1)} control={{ state: current, control, focusChecks: true }} />)
    await act(async () => { await Promise.resolve() })
    // Over the page, beside it rather than in it: the page keeps its box whatever the toast says.
    const line = screen.getByText('Can’t reach the page')
    expect(line.closest('.m-browser__toast')).toHaveAttribute('role', 'status')
    expect(frame().contains(line)).toBe(false)
    expect(document.querySelector('.m-browser__notes')).toBeNull()
    // No words for what an icon says: the switch's person side is pressed, in the accent.
    expect(screen.getByRole('button', { name: 'You have control' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Hand back to the agent' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByText('You have control')).toBeNull()
    expect(screen.getByRole('button', { name: 'Keyboard' }).closest('.m-browser__dock')).not.toBeNull()
    expect(document.querySelector('.m-browser__keyboard')).toBeNull()
    // The agent's page: the bot side is pressed, and no Keyboard.
    const agent = { ...current, phase: 'view' as const, health: 'ok' as const, usable: false, typable: false }
    view.rerender(<BrowserView state={state} live picture={pictureOf(1)} control={{ state: agent, control, focusChecks: true }} />)
    expect(screen.getByRole('button', { name: 'The agent has control' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Take control' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByRole('button', { name: 'Keyboard' })).toBeNull()
  })
})

describe('a tap the page can’t take', () => {
  const tap = (x = 200, y = 200) => {
    const stage = frame()
    for (const type of ['pointerdown', 'pointerup']) act(() => {
      stage.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { pointerId: 1, clientX: x, clientY: y, button: 0, pointerType: 'touch' }))
    })
  }
  const heldControl = () => {
    const sent: unknown[] = []
    // Held, but no picture ready for input: nothing a finger does may go to the page.
    const current = { phase: 'held' as const, health: 'ok' as const, usable: false, typable: true }
    const control = { send: (input: unknown) => { sent.push(input); return { seq: 1, done: new Promise(() => undefined) } }, setInputReady: () => undefined, release: vi.fn(), current } as never
    return { sent, handle: { state: current, control, focusChecks: true } }
  }

  it('says the page is updating while this phone holds it, never to take control', async () => {
    const { frames } = bitmapsAndCanvas()
    const { sent, handle } = heldControl()
    // The picture on screen came before the view opened again: not ready for input until a new one comes.
    render(<BrowserView state={{ ...state, control: 'owner', holder: 'this-view' }} live picture={pictureOf(1)} stale control={handle} />)
    await act(async () => { await Promise.resolve() })
    frames.run()
    expect(frame()).not.toHaveAttribute('data-input-ready')
    tap()
    expect(sent).toEqual([])
    expect(screen.getByText('The page is updating. Tap again.').closest('.m-browser__toast')).toHaveAttribute('role', 'status')
    expect(document.querySelector('.m-browser__dock[data-nudge]')).toBeNull()
    expect(document.body.textContent).not.toContain('Take control')
  })

  it('says so with no picture on screen yet too', () => {
    const { sent, handle } = heldControl()
    render(<BrowserView state={{ ...state, control: 'owner', holder: 'this-view' }} live control={handle} />)
    tap()
    expect(sent).toEqual([])
    expect(screen.getByText('The page is updating. Tap again.')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('Take control')
  })

  it('still points to the switch while the agent has the page', async () => {
    const { frames } = bitmapsAndCanvas()
    const current = { phase: 'view' as const, health: 'ok' as const, usable: false, typable: false }
    const control = { send: () => ({ seq: 1, done: new Promise(() => undefined) }), setInputReady: () => undefined, take: () => Promise.resolve(), current } as never
    render(<BrowserView state={state} live picture={pictureOf(1)} control={{ state: current, control }} />)
    await act(async () => { await Promise.resolve() })
    frames.run()
    tap()
    expect(document.querySelector('.m-browser__dock[data-nudge]')).not.toBeNull()
    expect(screen.queryByText('The page is updating. Tap again.')).toBeNull()
  })
})

describe('the bot | person switch', () => {
  const VIEW = { phase: 'view' as const, health: 'ok' as const, usable: false, typable: false }
  const HELD = { phase: 'held' as const, health: 'ok' as const, usable: true, typable: true }
  function controlOf() {
    const calls: string[] = []
    const control = {
      send: () => ({ seq: 1, done: new Promise(() => undefined) }),
      setInputReady: () => undefined,
      take: (options: { keep?: boolean }) => { calls.push(`take${options.keep ? ' kept' : ''}`); return Promise.resolve() },
      takeOver: (options: { keep?: boolean }) => { calls.push(`take over${options.keep ? ' kept' : ''}`); return Promise.resolve() },
      release: () => { calls.push('release') },
      current: VIEW,
    }
    return { calls, control: control as never }
  }

  it('takes control kept from the person side, and hands back from the bot side', () => {
    const { calls, control } = controlOf()
    const view = render(<BrowserView state={state} live control={{ state: VIEW, control }} />)
    fireEvent.click(screen.getByRole('button', { name: 'The agent has control' }))
    fireEvent.click(screen.getByRole('button', { name: 'Take control' }))
    expect(calls).toEqual(['take kept'])
    view.rerender(<BrowserView state={state} live control={{ state: { ...VIEW, phase: 'taking' }, control }} />)
    const taking = screen.getByRole('button', { name: 'Taking control…' })
    expect(taking).toBeDisabled()
    expect(taking).toHaveAttribute('aria-busy', 'true')
    view.rerender(<BrowserView state={{ ...state, control: 'owner', holder: 'this-view' }} live control={{ state: HELD, control }} />)
    fireEvent.click(screen.getByRole('button', { name: 'You have control' }))
    fireEvent.click(screen.getByRole('button', { name: 'Hand back to the agent' }))
    expect(calls).toEqual(['take kept', 'release'])
  })

  it('shows a monitor while the page is in use on another device, where the person side takes it over', () => {
    const { calls, control } = controlOf()
    render(<BrowserView state={{ ...state, control: 'owner', holder: 'another-view' }} live control={{ state: { ...VIEW, phase: 'elsewhere' }, control }} />)
    expect(screen.getByRole('button', { name: 'In use on another device' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('In use on another device', { selector: '.m-browser__toast span' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Take over' }))
    expect(calls).toEqual(['take over kept'])
  })

  it('answers the agent’s ask from the bot side (Resume), with an accent dot on it', () => {
    const { calls, control } = controlOf()
    const resume = { busy: false, run: vi.fn() }
    const view = render(<BrowserView state={{ ...state, control: 'owner', holder: 'this-view', asks: 'Sign in' }} live control={{ state: HELD, control }} resume={resume} />)
    const bot = screen.getByRole('button', { name: 'Resume agent' })
    expect(bot.querySelector('.m-browser__side-dot')).not.toBeNull()
    fireEvent.click(bot)
    expect(resume.run).toHaveBeenCalledOnce()
    expect(calls).toEqual([])
    view.rerender(<BrowserView state={{ ...state, control: 'owner', holder: 'this-view', asks: 'Sign in' }} live control={{ state: HELD, control }} resume={{ busy: true, run: vi.fn() }} />)
    expect(screen.getByRole('button', { name: 'Resume agent' })).toBeDisabled()
  })

  it('shows the agent’s ask as one card over the dock that takes control, and rings the person side', () => {
    const { calls, control } = controlOf()
    render(<BrowserView state={{ ...state, asks: 'Sign in to GitHub so I can open the pull request.' }} live control={{ state: VIEW, control }} />)
    const card = screen.getByRole('button', { name: 'The agent needs a person: Sign in to GitHub so I can open the pull request.. Take control' })
    expect(card.closest('.m-browser__foot')).not.toBeNull()
    expect(card).toHaveTextContent('Sign in to GitHub so I can open the pull request.')
    expect(screen.getByRole('button', { name: 'Take control' })).toHaveAttribute('data-ring')
    fireEvent.click(card)
    expect(calls).toEqual(['take kept'])
  })

  it('shows the reason a computer with shared pages gives for the page shown (`hostAsks`), never another page’s', () => {
    const { calls, control } = controlOf()
    const asking = { ...state, tabId: 't1', ask: { tabId: 't1', requestId: 'r1' }, hostAsks: [{ tabId: 't2', requestId: 'r2', reason: 'Pick a seat' }, { tabId: 't1', requestId: 'r1', reason: 'Solve the captcha' }] }
    const view = render(<BrowserView state={asking} live control={{ state: VIEW, control }} />)
    fireEvent.click(screen.getByRole('button', { name: 'The agent needs a person: Solve the captcha. Take control' }))
    expect(calls).toEqual(['take kept'])
    expect(screen.queryByText('Pick a seat')).toBeNull()
    view.rerender(<BrowserView state={{ ...asking, tabId: 't2' }} live control={{ state: VIEW, control }} />)
    expect(document.querySelector('.m-browser__ask')).toBeNull()
  })

  it('has no switch where the page can only be watched, and only Leave full screen in the dock then', () => {
    const view = render(<BrowserView state={state} live viewOnly="This computer lets this phone view the page only." onFullscreen={() => undefined} />)
    expect(screen.queryByRole('group', { name: 'Who uses the page' })).toBeNull()
    expect(document.querySelector('.m-browser__dock')).toBeNull()
    view.rerender(<BrowserView state={state} live viewOnly="This computer lets this phone view the page only." fullscreen onFullscreen={() => undefined} />)
    const dock = document.querySelector('.m-browser__dock')!
    expect(within(dock as HTMLElement).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Leave full screen'])
  })
})
