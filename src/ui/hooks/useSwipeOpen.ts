// Swipe right on a chat to open the page that lies over it (a bot's page, BotPage.tsx; a thread's panels,
// ThreadPanels.tsx): a horizontal drag with the finger moving right, the page following it in from the left. It never
// takes a touch that scrolls the chat up or down, picks text, types, scrolls something sideways (a code block, a
// table), or starts at the screen's edges, where Android's back gesture lives.
import { useEffect, useRef, useState, type AnimationEvent, type RefObject } from 'react'
import { EDGE_ZONE } from '../components/MessageSelection'
import { useMotionScale } from '../bots/motion'

/** How far a finger moves before the gesture is told apart from a tap or a scroll. */
const SLOP = 10
/** A drag this far across the screen opens the page; a shorter one opens it only when flung. */
const OPEN_SHARE = 0.35
/** A fling: at least this fast (px/ms) over at least `FLING_MIN` px. */
const FLING_SPEED = 0.5
const FLING_MIN = 48

/** What a touch on `target` must leave alone: fields, the composer, bars over the chat, and opted-out areas. */
const IGNORE = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], .m-composer, .bot-chat__composer, .bot-find-bar, .m-selection-bar, [role="dialog"], [data-no-page-swipe]'

function scrollsSideways(target: EventTarget | null, root: HTMLElement): boolean {
  for (let node = target instanceof Element ? target : null; node && node !== root; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth + 1) {
      const overflow = getComputedStyle(node).overflowX
      if (overflow === 'auto' || overflow === 'scroll') return true
    }
  }
  return false
}

function picksText(): boolean {
  const selection = typeof window.getSelection === 'function' ? window.getSelection() : null
  return Boolean(selection && !selection.isCollapsed && selection.toString().trim())
}

/** Whether a drag of `dx` px across a `width` px screen, ending at `speed` px/ms to the right, opens the page. */
export function swipeOpens(dx: number, speed: number, width: number): boolean {
  return dx >= width * OPEN_SHARE || (dx >= FLING_MIN && speed >= FLING_SPEED)
}

export interface SwipeOpenHandlers {
  /** The finger is moving the page: `dx` px to the right of where the swipe began (never below 0). */
  onMove(dx: number): void
  /** The finger lifted (or the system took the touch): open the page, or let it slide back. */
  onEnd(open: boolean): void
}

export function useSwipeOpen(root: RefObject<HTMLElement | null>, enabled: boolean, handlers: SwipeOpenHandlers): void {
  const latest = useRef(handlers)
  latest.current = handlers
  useEffect(() => {
    const element = root.current
    if (!element || !enabled) return
    let start: { x: number; y: number; at: number; id: number } | undefined
    let mode: 'pending' | 'swipe' | 'off' = 'off'
    // The last moves, for a fling's speed at the end.
    let recent: Array<{ x: number; at: number }> = []
    let dx = 0

    const finish = (open: boolean) => {
      if (mode === 'swipe') latest.current.onEnd(open)
      mode = 'off'
      start = undefined
    }
    const onStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) { finish(false); return }
      const touch = event.touches[0]!
      const width = window.innerWidth || element.clientWidth
      mode = 'off'
      if (touch.clientX < EDGE_ZONE || touch.clientX > width - EDGE_ZONE) return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest(IGNORE) || scrollsSideways(target, element) || picksText()) return
      start = { x: touch.clientX, y: touch.clientY, at: event.timeStamp, id: touch.identifier }
      recent = [{ x: touch.clientX, at: event.timeStamp }]
      dx = 0
      mode = 'pending'
    }
    const onMove = (event: TouchEvent) => {
      if (!start || mode === 'off') return
      const touch = Array.from(event.touches).find((item) => item.identifier === start!.id)
      if (!touch || event.touches.length !== 1) { finish(false); return }
      const moveX = touch.clientX - start.x
      const moveY = touch.clientY - start.y
      if (mode === 'pending') {
        // Up or down first: it scrolls the chat. A long press that picked text is not a swipe either.
        if ((Math.abs(moveY) > SLOP && Math.abs(moveY) >= Math.abs(moveX)) || moveX < -SLOP || picksText()) { mode = 'off'; return }
        if (moveX <= SLOP || Math.abs(moveX) < Math.abs(moveY) * 1.5) return
        mode = 'swipe'
        // Measured from where it was told apart, so the page does not jump by the slop.
        start = { ...start, x: start.x + SLOP }
      }
      dx = Math.max(0, touch.clientX - start.x)
      recent = [...recent.filter((item) => event.timeStamp - item.at < 100), { x: touch.clientX, at: event.timeStamp }]
      latest.current.onMove(dx)
    }
    const onEnd = (event: TouchEvent) => {
      if (!start || mode !== 'swipe') { mode = 'off'; start = undefined; return }
      if (Array.from(event.touches).some((item) => item.identifier === start!.id)) return
      const first = recent[0]
      const last = recent[recent.length - 1]
      const ms = first && last ? last.at - first.at : 0
      const speed = first && last && ms > 0 ? (last.x - first.x) / ms : 0
      finish(swipeOpens(dx, speed, element.clientWidth || window.innerWidth))
    }
    const onCancel = () => finish(false)

    element.addEventListener('touchstart', onStart, { passive: true })
    element.addEventListener('touchmove', onMove, { passive: true })
    element.addEventListener('touchend', onEnd, { passive: true })
    element.addEventListener('touchcancel', onCancel, { passive: true })
    return () => {
      element.removeEventListener('touchstart', onStart)
      element.removeEventListener('touchmove', onMove)
      element.removeEventListener('touchend', onEnd)
      element.removeEventListener('touchcancel', onCancel)
      if (mode === 'swipe') latest.current.onEnd(false)
    }
  }, [root, enabled])
}

/**
 * A page over a chat, opened by a swipe right (useSwipeOpen) or a button, as the bot's page: while the finger drags it
 * peeks in from the left; let go far enough and `onOpen` opens it (the screen then sets `open`); otherwise it slides
 * back. Opened by a swipe it is already in place and does not slide in again. When `open` clears (Back, Android's
 * back), it slides back out to the left before it goes, unless motion is reduced. `open` is what the page shows (a
 * tab, a panel); `shown` is that, or what it showed while it slides away.
 */
export function useSwipePage<T>(screen: RefObject<HTMLElement | null>, open: T | undefined, enabled: boolean, onOpen: () => void) {
  const layer = useRef<HTMLDivElement>(null)
  const still = useMotionScale() === 0
  const [peek, setPeek] = useState(false)
  const [swiped, setSwiped] = useState(false)
  useEffect(() => { if (!open) setSwiped(false) }, [open])
  const [shownOpen, setShownOpen] = useState(open)
  const [leaving, setLeaving] = useState<T>()
  if (open !== shownOpen) {
    setShownOpen(open)
    setLeaving(!open && shownOpen && !still ? shownOpen : undefined)
  }
  useEffect(() => {
    if (!leaving) return
    // In case the animation never ends (a hidden page runs none).
    const timer = window.setTimeout(() => setLeaving(undefined), 400)
    return () => window.clearTimeout(timer)
  }, [leaving])
  useSwipeOpen(screen, enabled && !open, {
    onMove: (dx) => {
      setPeek(true)
      const element = layer.current
      if (element) {
        element.style.transition = 'none'
        element.style.transform = `translateX(${Math.min(0, dx - element.offsetWidth)}px)`
      }
    },
    onEnd: (opens) => {
      const element = layer.current
      if (opens) {
        setSwiped(true)
        if (element) { element.style.transition = ''; element.style.transform = '' }
        onOpen()
        setPeek(false)
        return
      }
      if (!element || still) { setPeek(false); return }
      element.style.transition = ''
      element.style.transform = 'translateX(-100%)'
      window.setTimeout(() => setPeek(false), 220)
    },
  })
  const shown = open ?? leaving
  const layerProps = {
    ref: layer,
    'data-state': open ? 'open' : leaving ? 'leaving' : 'peek',
    'data-enter': open && !swiped && !still ? '' : undefined,
    ...(open ? {} : { 'aria-hidden': true, inert: '' }),
    onAnimationEnd: (event: AnimationEvent<HTMLDivElement>) => { if (event.target === event.currentTarget && leaving) setLeaving(undefined) },
  }
  return { present: Boolean(open || peek || leaving), shown, layerProps }
}
