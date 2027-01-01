// Swipe a row to either side to put it aside (background work above the message box, components/BoxBar.tsx). It follows
// the finger, and let go far enough, or flung, it goes on to that side and fades. The finger moves it through its style,
// not through React, and only by transform and opacity: a frame of it costs no render, no layout and no paint.
import { useCallback, useLayoutEffect, useRef, type PointerEvent as RowPointerEvent } from 'react'
import { flushSync } from 'react-dom'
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
  /** Stops listening for another finger. */
  stop(): void
}

const drawn = (dx: number, width: number) => ({ transform: `translate3d(${dx}px, 0, 0)`, opacity: Math.max(0.35, 1 - Math.abs(dx) / (width || 1)) })

function letGo({ style }: HTMLElement): void {
  style.transform = style.opacity = style.willChange = ''
}

/**
 * The handlers for the row. `rows` says what is listed with it, and is empty while there is none to swipe: nothing
 * happens then. `moved` names what the finger moves, from the row it is on, and `onAside` runs once that is out of sight.
 */
export function useSwipeAside(rows: string, moved: (row: HTMLElement) => HTMLElement, onAside: (side: BubbleSide) => void) {
  const swipe = useRef<Swipe>()
  /** It is on its way out: finishes that at once. */
  const leaving = useRef<() => void>()
  /** Lets the row be tapped again after a swipe's own click. */
  const tappable = useRef<() => void>()
  const latest = useRef({ moved, onAside })
  latest.current = { moved, onAside }

  /** The finger is done with the row: what it moved, and how far out that is. */
  const end = useCallback(() => {
    const from = swipe.current
    swipe.current = undefined
    from?.stop()
    return from
  }, [])
  const back = useCallback((animated: boolean) => {
    const from = end()
    if (!from?.moves) return
    const { element, width } = from.moves
    letGo(element)
    if (animated && !prefersReducedMotion()) element.animate?.([drawn(from.dx, width), { transform: 'none', opacity: 1 }], { duration: RETURN_MS, easing: EASE })
  }, [end])

  // Something came to the bar or went from it under the finger, or the screen went: what the finger moved can hold
  // something else now, and that is never out of its place.
  useLayoutEffect(() => {
    if (!rows) return undefined
    return () => {
      back(false)
      leaving.current?.()
    }
  }, [rows, back])

  return {
    onPointerDown(event: RowPointerEvent<HTMLElement>) {
      tappable.current?.()
      if (!rows || leaving.current || event.isPrimary === false || event.button !== 0) return
      // One whose end never came (a mouse let go elsewhere).
      back(false)
      const at = { x: event.clientX, at: event.timeStamp }
      // A second finger, anywhere, makes it no swipe.
      const other = (down: PointerEvent) => { if (down.pointerId !== event.pointerId) back(true) }
      document.addEventListener('pointerdown', other, true)
      swipe.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, far: 0, before: at, next: at, stop: () => document.removeEventListener('pointerdown', other, true) }
    },
    onPointerMove(event: RowPointerEvent<HTMLElement>) {
      const from = swipe.current
      if (!from || from.pointer !== event.pointerId) return
      const dx = event.clientX - from.x
      if (!from.moves) {
        const down = Math.abs(event.clientY - from.y)
        if (down > START_PX && down >= Math.abs(dx)) { end(); return }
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
    onPointerUp(event: RowPointerEvent<HTMLElement>) {
      const from = swipe.current
      if (!from || from.pointer !== event.pointerId) return
      if (!from.moves) { end(); return }
      // The lift's click, if it comes, lands on the row: it must not open it. The next tap does.
      const row = event.currentTarget
      const drop = (click: Event) => { click.preventDefault(); click.stopPropagation() }
      row.addEventListener('click', drop, { capture: true, once: true })
      tappable.current = () => row.removeEventListener('click', drop, { capture: true })
      setTimeout(tappable.current, 300)
      const ms = event.timeStamp - from.before.at
      const side = swipedAside(from.dx, ms > 0 ? (event.clientX - from.before.x) / ms : 0, from.far)
      if (!side) { back(true); return }
      end()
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
      // All that `onAside` changes is drawn at once: an open list that closes does not first close up around the row.
      if (out) out.onfinish = () => flushSync(done)
      else done()
    },
    onPointerCancel(event: RowPointerEvent<HTMLElement>) {
      if (swipe.current?.pointer === event.pointerId) back(true)
    },
  }
}
