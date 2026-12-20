import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { useZoomPan, type TouchHooks } from '../../src/ui/browser/useZoomPan'

/** A 360×640 stage at the screen's corner, as jsdom lays nothing out. */
function stage() {
  const element = document.createElement('div')
  Object.defineProperty(element, 'clientWidth', { value: 360 })
  Object.defineProperty(element, 'clientHeight', { value: 640 })
  element.getBoundingClientRect = () => ({ left: 0, top: 0, width: 360, height: 640, right: 360, bottom: 640, x: 0, y: 0, toJSON: () => ({}) })
  element.setPointerCapture = () => undefined
  document.body.append(element)
  return element
}

function setup(holding = false) {
  const element = stage()
  const moves: Array<{ x: number; y: number; scroll?: { dx: number; dy: number } }> = []
  const hooks: TouchHooks = {
    down: () => undefined,
    move: (_id, x, y, scroll) => moves.push({ x, y, ...(scroll ? { scroll } : {}) }),
    up: () => undefined,
    cancel: () => undefined,
    holding: () => holding,
  }
  const { result } = renderHook(() => useZoomPan({ current: element }, { width: 360, height: 640 }, () => undefined, undefined, { current: hooks }))
  // Zoom 2, panned 100 px down into the page.
  result.current.view.current = { z: 2, panX: 0, panY: -100 }
  const pointer = (type: string, y: number) => act(() => {
    element.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { pointerId: 1, clientX: 100, clientY: y, button: 0, pointerType: 'touch' }))
  })
  return { view: result.current.view, moves, pointer }
}

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('zoomed-in one-finger pan', () => {
  it('pans back at once after an edge, and sends only the true overflow as page scroll', () => {
    const { view, moves, pointer } = setup()
    pointer('pointerdown', 200)
    // Down 150: the local pan takes 100 (to its top edge), the page gets 50.
    pointer('pointermove', 350)
    expect(view.current.panY).toBe(0)
    expect(moves.at(-1)!.scroll).toEqual({ dx: 0, dy: 50 })
    // Back up 20: the local pan takes it all.
    pointer('pointermove', 330)
    expect(view.current.panY).toBe(-20)
    expect(moves.at(-1)!.scroll).toBeUndefined()
    pointer('pointerup', 330)
  })

  it('moves a held long-press on the page without panning the local view', () => {
    const { view, moves, pointer } = setup(true)
    pointer('pointerdown', 200)
    pointer('pointermove', 240)
    pointer('pointermove', 280)
    expect(view.current).toEqual({ z: 2, panX: 0, panY: -100 })
    expect(moves).toEqual([{ x: 100, y: 240 }, { x: 100, y: 280 }])
    pointer('pointerup', 280)
  })
})

describe('the box getting shorter or taller', () => {
  it('keeps the page in place and the touch going when the keyboard opens, and fits it again when the phone turns', () => {
    const element = document.createElement('div')
    let height = 640
    let width = 360
    Object.defineProperty(element, 'clientWidth', { get: () => width })
    Object.defineProperty(element, 'clientHeight', { get: () => height })
    element.getBoundingClientRect = () => ({ left: 0, top: 0, width, height, right: width, bottom: height, x: 0, y: 0, toJSON: () => ({}) })
    element.setPointerCapture = () => undefined
    document.body.append(element)
    let observed: (() => void) | undefined
    vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { observed = callback } observe() {} disconnect() {} })
    const cancel = vi.fn()
    const hooks: TouchHooks = { down: () => undefined, move: () => undefined, up: () => undefined, cancel }
    const { result } = renderHook(() => useZoomPan({ current: element }, { width: 360, height: 640 }, () => undefined, undefined, { current: hooks }))
    cancel.mockClear()
    // A tap on a field low on the page, then the keyboard leaves 340 px.
    act(() => { element.dispatchEvent(Object.assign(new Event('pointerdown', { bubbles: true }), { pointerId: 1, clientX: 100, clientY: 500, button: 0, pointerType: 'touch' })) })
    height = 340
    act(() => observed!())
    expect(cancel).not.toHaveBeenCalled()
    const view = result.current.view.current
    // Drawn at the same size; moved up just enough that the field shows above the keyboard.
    expect(view.z).toBeCloseTo(640 / 340)
    expect(500 + view.panY).toBe(340 - 56)
    // Turned sideways: a new width fits the page whole again, ending the touch.
    width = 640
    height = 360
    act(() => observed!())
    expect(cancel).toHaveBeenCalled()
    expect(result.current.view.current.z).toBe(1)
    vi.unstubAllGlobals()
  })
})
