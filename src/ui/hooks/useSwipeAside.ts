// Swipe a row to either side to put it aside (background work above the message box, components/BoxBar.tsx). It follows
// the finger, and let go far enough, or flung, it goes on to that side and fades. The finger moves it through its style,
// not through React, and only by transform and opacity: a frame of it costs no render, no layout and no paint.
import { useCallback, useEffect, useRef, type PointerEvent } from 'react'
import { prefersReducedMotion } from '../lib/transitions'
import type { BubbleSide } from '../lib/workBubble'

/** Movement before it counts as a swipe rather than a tap or a scroll. */
const START_PX = 8
/** Let go this far out, the row goes. */
const COMMIT_PX = 72
/** A fling: at least this fast (px/ms) over at least `FLING_MIN` px. */
const FLING_SPEED = 0.5
const FLING_MIN = 24
/** A finger that came back this far from its farthest keeps the row, however far out it still is. */
const BACK_PX = 24
/** The speed at the end is taken over at least this long (ms). */
const SPEED_MS = 50
const LEAVE_MS = 140
const RETURN_MS = 200
const EASE = 'cubic-bezier(.2, .8, .2, 1)'

/**
 * Which way a swipe puts the row, if it does: it ends `dx` px out (right is positive) at `speed` px/ms, and was `far` px
 * out on that side at its farthest.
 */
export function swipedAside(dx: number, speed: number, far = Math.abs(dx)): BubbleSide | undefined {
  const out = Math.abs(dx)
  return (out >= COMMIT_PX && far - out < BACK_PX) || (out >= FLING_MIN && speed * Math.sign(dx) >= FLING_SPEED) ? (dx < 0 ? 'left' : 'right') : undefined
}

interface Swipe {
  pointer: number
  x: number
  y: number
  /** What moves, from when it does, and how wide that is. */
  moves?: { element: HTMLElement; width: number }
  dx: number
  /** The farthest it was on the side it is on. */
  far: number
  /** Where the finger was `SPEED_MS` or more ago, for its speed, and the place that comes after it. */
  before: { x: number; at: number }
  next: { x: number; at: number }
}

const drawn = (dx: number, width: number) => ({ transform: `translate3d(${dx}px, 0, 0)`, opacity: Math.max(0.35, 1 - Math.abs(dx) / (width || 1)) })

function letGo({ style }: HTMLElement): void {
  style.transform = style.opacity = style.willChange = ''
}

/**
 * The handlers for the row; none of them does anything while there is no row (`on`). `moved` names what the finger
 * moves, from the row it is on, and `onAside` runs once that is out of sight.
 */
export function useSwipeAside(on: boolean, moved: (row: HTMLElement) => HTMLElement, onAside: (side: BubbleSide) => void) {
  const swipe = useRef<Swipe>()
  /** It is on its way out: finishes that at once. */
  const leaving = useRef<() => void>()
  const latest = useRef({ moved, onAside })
  latest.current = { moved, onAside }

  const back = useCallback((animated: boolean) => {
    const moves = swipe.current?.moves, dx = swipe.current?.dx ?? 0
    swipe.current = undefined
    if (!moves) return
    letGo(moves.element)
    if (animated && !prefersReducedMotion()) moves.element.animate?.([drawn(dx, moves.width), { transform: 'none', opacity: 1 }], { duration: RETURN_MS, easing: EASE })
  }, [])

  // The work ended, or the screen went, under the finger: what it moved can hold something else now.
  useEffect(() => {
    if (!on) return undefined
    return () => {
      back(false)
      leaving.current?.()
    }
  }, [on, back])

  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (!on || leaving.current || swipe.current?.moves || event.isPrimary === false || event.button !== 0) return
      const at = { x: event.clientX, at: event.timeStamp }
      swipe.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, far: 0, before: at, next: at }
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const from = swipe.current
      if (!from || from.pointer !== event.pointerId) return
      const dx = event.clientX - from.x
      if (!from.moves) {
        const down = Math.abs(event.clientY - from.y)
        if (down > START_PX && down >= Math.abs(dx)) { swipe.current = undefined; return }
        if (Math.abs(dx) <= START_PX) return
        // The row keeps the finger, also when a part of it is drawn anew.
        try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* It follows while the finger is on it. */ }
        const element = latest.current.moved(event.currentTarget)
        from.moves = { element, width: element.offsetWidth }
        // From where it was told apart, so the row does not jump.
        from.x += Math.sign(dx) * START_PX
        element.style.willChange = 'transform, opacity'
      }
      if (event.timeStamp - from.next.at >= SPEED_MS) {
        from.before = from.next
        from.next = { x: event.clientX, at: event.timeStamp }
      }
      const now = event.clientX - from.x
      from.far = now * from.dx < 0 ? Math.abs(now) : Math.max(from.far, Math.abs(now))
      from.dx = now
      const { transform, opacity } = drawn(from.dx, from.moves.width)
      from.moves.element.style.transform = transform
      from.moves.element.style.opacity = `${opacity}`
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      const from = swipe.current
      if (!from || from.pointer !== event.pointerId) return
      if (!from.moves) { swipe.current = undefined; return }
      // The lift's click lands on the row: it must not open it.
      const row = event.currentTarget
      const drop = (click: Event) => { click.preventDefault(); click.stopPropagation() }
      row.addEventListener('click', drop, { capture: true, once: true })
      setTimeout(() => row.removeEventListener('click', drop, { capture: true }), 300)
      const ms = event.timeStamp - from.before.at
      const side = swipedAside(from.dx, ms > 0 ? (event.clientX - from.before.x) / ms : 0, from.far)
      if (!side) { back(true); return }
      swipe.current = undefined
      const { element, width } = from.moves
      const out = prefersReducedMotion() ? undefined : element.animate?.(
        [drawn(from.dx, width), { transform: `translate3d(${from.dx + (side === 'left' ? -56 : 56)}px, 0, 0)`, opacity: 0 }],
        { duration: LEAVE_MS, easing: 'ease-out', fill: 'forwards' },
      )
      const done = () => {
        if (leaving.current !== done) return
        leaving.current = undefined
        latest.current.onAside(side)
        // Something else can be in it now.
        out?.cancel()
        letGo(element)
      }
      leaving.current = done
      if (out) out.onfinish = done
      else done()
    },
    onPointerCancel(event: PointerEvent<HTMLElement>) {
      if (swipe.current?.pointer === event.pointerId) back(true)
    },
  }
}
