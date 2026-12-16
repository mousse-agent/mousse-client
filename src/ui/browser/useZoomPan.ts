// Pinch zoom and pan of the Browser screen's picture, kept on the phone: two fingers zoom about their centre (1 to 4)
// and move the page with them; one finger pans while zoomed in. At zoom 1 one finger does nothing yet (later it scrolls
// the page on the computer). There is no double-tap zoom, so a tap can be sent at once. A gesture ends without a jump
// when the box changes width (a rotation) or a third finger comes; the view then fits the new box. When only its height
// changes (the soft keyboard, a line above the page), the page keeps its size and place, and the spot last touched (the
// field being typed in) stays in view.
import { useCallback, useEffect, useRef } from 'react'
import { fitScale, fitted, heightChanged, panned, pageAt as pageAtView, pinched, type Size, type ViewTransform } from './viewTransform'

/** How far above the box's foot the spot last touched is kept as the box gets shorter: clear of the lines over it. */
export const KEEP_IN_VIEW_MARGIN = 56

interface Gesture {
  kind: 'pan' | 'pinch'
  start: ViewTransform
  /** Where each finger went down (box pixels), by pointer id. */
  downs: Map<number, { x: number; y: number }>
}

/**
 * One finger's input to the page (`PageTouch`), told by the zoom: when a first finger goes down, moves (with how much of
 * the move is the page's to scroll), lifts, and when the gesture must end (a second finger, a new box).
 */
export interface TouchHooks {
  down(id: number, clientX: number, clientY: number): void
  move(id: number, clientX: number, clientY: number, scroll?: { dx: number; dy: number }): void
  up(id: number): void
  cancel(): void
  /** A long-press is down on the page: its moves are the page's, not the local view's. */
  holding?(): boolean
}

export interface ZoomPan {
  /** The view now: read when drawing. */
  readonly view: { current: ViewTransform }
  /** The box's size now (CSS pixels). */
  readonly box: { current: Size }
  /** The page point under a screen point, or undefined in the letterbox or with no picture. */
  pageAt(clientX: number, clientY: number): { x: number; y: number } | undefined
}

/**
 * Zoom and pan of a picture of page size `page` in `stage`; `changed` runs after each change of the view or the box (to
 * draw again). The stage must have `touch-action: none`.
 */
export function useZoomPan(stage: { current: HTMLElement | null }, page: Size | undefined, changed: () => void, resized?: () => void, touch?: { current: TouchHooks | null }): ZoomPan {
  const view = useRef<ViewTransform>({ z: 1, panX: 0, panY: 0 })
  const box = useRef<Size>({ width: 0, height: 0 })
  const shape = useRef(page)
  const gesture = useRef<Gesture | undefined>(undefined)
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  /** The page point a single finger last went down on: the field being typed in, as a rule. */
  const touched = useRef<{ x: number; y: number } | undefined>(undefined)
  const latest = useRef(changed)
  latest.current = changed
  const boxed = useRef(resized)
  boxed.current = resized

  const refit = useCallback(() => {
    touch?.current?.cancel()
    gesture.current = undefined
    pointers.current.clear()
    view.current = shape.current ? fitted(box.current, shape.current) : { z: 1, panX: 0, panY: 0 }
    latest.current()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A new page size (the page laid out again, or the first picture) fits whole again; the same one keeps the zoom.
  const width = page?.width
  const height = page?.height
  useEffect(() => {
    shape.current = width && height ? { width, height } : undefined
    refit()
  }, [width, height, refit])

  useEffect(() => {
    const element = stage.current
    if (!element) return undefined
    const local = (event: PointerEvent) => {
      const rect = element.getBoundingClientRect()
      return { x: event.clientX - rect.left, y: event.clientY - rect.top }
    }
    const begin = () => {
      const at = pointers.current
      if (at.size === 1 && view.current.z > 1) gesture.current = { kind: 'pan', start: { ...view.current }, downs: new Map(at) }
      else if (at.size === 2) gesture.current = { kind: 'pinch', start: { ...view.current }, downs: new Map(at) }
      else gesture.current = undefined
    }
    const measure = () => {
      const next = { width: element.clientWidth, height: element.clientHeight }
      const was = box.current
      if (next.width === was.width && next.height === was.height) return
      box.current = next
      const page = shape.current
      if (page && next.width === was.width && was.height > 0 && next.height > 0) {
        // Only taller or shorter (the keyboard came or went): the page stays put, at its size, the spot last touched in
        // view. A finger on the page goes on; a pinch starts again from here.
        view.current = heightChanged(was, next, page, view.current, touched.current, KEEP_IN_VIEW_MARGIN)
        begin()
        latest.current()
      } else {
        // Rotated, or first measured: any gesture ends, and the picture fits the new box.
        refit()
      }
      boxed.current?.()
    }
    measure()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : undefined
    observer?.observe(element)
    window.addEventListener('orientationchange', refit)

    const down = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return
      pointers.current.set(event.pointerId, local(event))
      if (pointers.current.size === 1) {
        const at = local(event)
        const page = shape.current
        const scale = page ? fitScale(box.current, page) * view.current.z : 0
        touched.current = scale > 0 ? { x: (at.x - view.current.panX) / scale, y: (at.y - view.current.panY) / scale } : undefined
      }
      try {
        element.setPointerCapture(event.pointerId)
      } catch {
        // A pointer the page can't capture still moves the view while it stays over it.
      }
      // A third finger ends the gesture where it is; lifting back to two starts a fresh one.
      if (pointers.current.size > 2) gesture.current = undefined
      else begin()
      // One finger may be input to the page; a second makes it a local pinch, and ends that input.
      if (pointers.current.size === 1) touch?.current?.down(event.pointerId, event.clientX, event.clientY)
      else touch?.current?.cancel()
    }
    const move = (event: PointerEvent) => {
      const before = pointers.current.get(event.pointerId)
      if (!before) return
      const here = local(event)
      pointers.current.set(event.pointerId, here)
      const now = gesture.current
      const page = shape.current
      const single = pointers.current.size === 1
      if (!now || !page) {
        // Zoom 1: the page scrolls with the finger.
        if (single) touch?.current?.move(event.pointerId, event.clientX, event.clientY, { dx: here.x - before.x, dy: here.y - before.y })
        return
      }
      const was = view.current
      if (now.kind === 'pan') {
        // A long-press held on the page: the finger moves the page's button, never the local view.
        if (single && touch?.current?.holding?.()) {
          touch.current.move(event.pointerId, event.clientX, event.clientY)
          return
        }
        // Zoomed in, the local view pans first, move by move (so a reversal after an edge pans back at once); what it
        // can't take at its top or bottom edge scrolls the page.
        const dx = here.x - before.x
        const dy = here.y - before.y
        view.current = panned(box.current, page, was, dx, dy)
        const rest = dy - (view.current.panY - was.panY)
        if (single) touch?.current?.move(event.pointerId, event.clientX, event.clientY, Math.abs(rest) > 0.01 ? { dx: 0, dy: rest } : undefined)
      } else {
        const ids = [...now.downs.keys()]
        const a0 = now.downs.get(ids[0]!)!
        const b0 = now.downs.get(ids[1]!)!
        const a = pointers.current.get(ids[0]!)
        const b = pointers.current.get(ids[1]!)
        if (!a || !b) return
        const apart0 = Math.hypot(a0.x - b0.x, a0.y - b0.y)
        const apart = Math.hypot(a.x - b.x, a.y - b.y)
        if (apart0 < 1) return
        view.current = pinched(box.current, page, now.start, { x: (a0.x + b0.x) / 2, y: (a0.y + b0.y) / 2 }, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, apart / apart0)
      }
      latest.current()
    }
    const up = (event: PointerEvent) => {
      if (!pointers.current.delete(event.pointerId)) return
      if (event.type === 'pointercancel') touch?.current?.cancel()
      else touch?.current?.up(event.pointerId)
      // The fingers left go on from where the view is now.
      if (pointers.current.size <= 2) begin()
    }
    element.addEventListener('pointerdown', down)
    element.addEventListener('pointermove', move)
    element.addEventListener('pointerup', up)
    element.addEventListener('pointercancel', up)
    return () => {
      observer?.disconnect()
      window.removeEventListener('orientationchange', refit)
      element.removeEventListener('pointerdown', down)
      element.removeEventListener('pointermove', move)
      element.removeEventListener('pointerup', up)
      element.removeEventListener('pointercancel', up)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, refit])

  const pageAt = useCallback((clientX: number, clientY: number) => {
    const element = stage.current
    const page = shape.current
    if (!element || !page) return undefined
    const rect = element.getBoundingClientRect()
    return pageAtView({ left: rect.left, top: rect.top, width: rect.width, height: rect.height }, page, view.current, clientX, clientY)
  }, [stage])

  return { view, box, pageAt }
}
