import { useCallback, useRef, useState, type PointerEvent } from 'react'

/** How far, in CSS pixels, a row must travel left before letting go swipes it away. */
export const SWIPE_COMMIT_PX = 96
/** Movement before the gesture counts as a swipe rather than a tap or a scroll. */
const SWIPE_START_PX = 12

export interface SwipeHandlers {
  onPointerDown(event: PointerEvent<HTMLElement>): void
  onPointerMove(event: PointerEvent<HTMLElement>): void
  onPointerUp(event?: PointerEvent<HTMLElement>): void
  onPointerCancel(): void
}

/**
 * Swipe a row to the left: the row follows the finger, and letting go past `SWIPE_COMMIT_PX` runs `onSwipe`. A mostly
 * vertical move is a scroll and is left alone; the click a swipe's lift makes does not also open the row. Without
 * `onSwipe` the handlers do nothing. `offset` is how far the row is drawn to the left now.
 */
export function useSwipe(onSwipe: (() => void) | undefined): { handlers: SwipeHandlers; offset: number; cancel(): void } {
  const [offset, setOffset] = useState(0)
  const start = useRef<{ x: number; y: number; swiping: boolean; pointerId: number; row: HTMLElement }>(undefined)
  const swipe = useRef(onSwipe)
  swipe.current = onSwipe

  const reset = useCallback(() => {
    start.current = undefined
    setOffset(0)
  }, [])

  const handlers: SwipeHandlers = {
    onPointerDown(event) {
      if (!swipe.current || event.isPrimary === false || event.pointerType === 'mouse') return
      start.current = { x: event.clientX, y: event.clientY, swiping: false, pointerId: event.pointerId, row: event.currentTarget }
    },
    onPointerMove(event) {
      const from = start.current
      // Only the finger that started the swipe moves the row.
      if (!from || event.pointerId !== from.pointerId) return
      const dx = event.clientX - from.x
      const dy = event.clientY - from.y
      if (!from.swiping) {
        if (Math.abs(dy) > SWIPE_START_PX && Math.abs(dy) > Math.abs(dx)) { start.current = undefined; return }
        if (dx > -SWIPE_START_PX) return
        from.swiping = true
      }
      setOffset(Math.max(0, -dx))
    },
    onPointerUp(event) {
      const from = start.current
      // Another finger lifting neither ends nor commits this swipe.
      if (from && event && event.pointerId !== from.pointerId) return
      if (!from?.swiping) { reset(); return }
      const commit = offset >= SWIPE_COMMIT_PX
      reset()
      // The lift's click lands on the row: it must not open it. Only that row's click is dropped, and only right
      // after the lift, so a tap elsewhere (Undo) still works if the WebView never sends the lift's click.
      const row = from.row
      const drop = (event: Event) => { event.preventDefault(); event.stopPropagation() }
      row.addEventListener('click', drop, { capture: true, once: true })
      setTimeout(() => row.removeEventListener('click', drop, { capture: true }), 300)
      if (commit) swipe.current?.()
    },
    onPointerCancel: reset,
  }
  return { handlers, offset, cancel: reset }
}
