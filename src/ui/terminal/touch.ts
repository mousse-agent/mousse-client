// What a finger on the terminal does. xterm knows only mice, so every touch is taken here: a tap, a drag up or down
// (scroll, with a fling), a drag sideways (another terminal), a hold then drag (select), and two fingers (text size).

export interface TouchTarget {
  tap(x: number, y: number): void
  /** The finger moved this many pixels down (negative: up) since the last call. */
  scroll(dy: number, x: number, y: number): void
  /** Whether scrolling may go on by itself after a fling. */
  flings(): boolean
  /** A finger rested at a place; moves then go to `selectTo` until it lifts. */
  hold(x: number, y: number): void
  selectTo(x: number, y: number): void
  selected(): void
  /** Dragged `dx` pixels sideways so far. */
  slide(dx: number): void
  /** Let go: to the terminal on that side (1: the next, -1: the one before), or back. */
  slid(step: -1 | 0 | 1): void
  /** Two fingers are `scale` times as far apart as when they came down. */
  pinch(scale: number): void
  pinched(): void
}

const SLOP = 10
const HOLD_MS = 400
/** A sideways drag this far goes to the next terminal, or a shorter one that was fast (px per ms). */
const SLIDE_PX = 90
const SLIDE_SPEED = 0.5
/** A fling slower than this (px per ms) stops. */
const FLING_MIN = 0.03
/** How much of its speed a fling keeps each millisecond. */
const FLING_KEEP = 0.997

const between = (touches: TouchList) => Math.hypot(touches[0]!.clientX - touches[1]!.clientX, touches[0]!.clientY - touches[1]!.clientY)

export function followTouches(element: HTMLElement, target: TouchTarget): () => void {
  let mode: 'none' | 'pending' | 'scroll' | 'slide' | 'select' | 'pinch' = 'none'
  let start = { x: 0, y: 0 }
  let last = { x: 0, y: 0, at: 0 }
  let speed = 0
  let apart = 1
  let timer: ReturnType<typeof setTimeout> | undefined
  let frame = 0

  const stopFling = () => { cancelAnimationFrame(frame); frame = 0 }

  const fling = (x: number, y: number) => {
    let at = performance.now()
    const step = (now: number) => {
      const ms = Math.min(50, now - at)
      at = now
      target.scroll(speed * ms, x, y)
      speed *= FLING_KEEP ** ms
      frame = Math.abs(speed) > FLING_MIN ? requestAnimationFrame(step) : 0
    }
    frame = requestAnimationFrame(step)
  }

  /** Ends what the fingers were doing without acting on it. */
  const drop = () => {
    clearTimeout(timer)
    if (mode === 'slide') target.slid(0)
    else if (mode === 'select') target.selected()
    else if (mode === 'pinch') target.pinched()
    mode = 'none'
  }

  const onStart = (event: TouchEvent) => {
    // No click, focus change, system menu or text selection of its own comes from a touch on the terminal: after half a
    // second the web view would select, and take the focus from the keyboard.
    event.preventDefault()
    // A touch that stops a fling is not also a tap.
    const stopping = frame !== 0
    stopFling()
    if (event.touches.length === 2 && mode !== 'select') {
      drop()
      mode = 'pinch'
      apart = Math.max(1, between(event.touches))
      return
    }
    if (event.touches.length !== 1) return
    const touch = event.touches[0]!
    start = { x: touch.clientX, y: touch.clientY }
    last = { ...start, at: event.timeStamp }
    speed = 0
    mode = stopping ? 'scroll' : 'pending'
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (mode !== 'pending') return
      mode = 'select'
      target.hold(start.x, start.y)
    }, HOLD_MS)
  }

  const onMove = (event: TouchEvent) => {
    if (mode === 'none') return
    event.preventDefault()
    if (mode === 'pinch') {
      if (event.touches.length === 2) target.pinch(between(event.touches) / apart)
      return
    }
    const touch = event.touches[0]!
    const { clientX: x, clientY: y } = touch
    if (mode === 'pending') {
      const dx = Math.abs(x - start.x)
      const dy = Math.abs(y - start.y)
      if (Math.max(dx, dy) < SLOP) return
      clearTimeout(timer)
      mode = dx > dy * 1.5 ? 'slide' : 'scroll'
      last = { x, y, at: event.timeStamp }
    }
    const ms = Math.max(1, event.timeStamp - last.at)
    if (mode === 'scroll') {
      target.scroll(y - last.y, x, y)
      speed = speed * 0.4 + ((y - last.y) / ms) * 0.6
    } else if (mode === 'slide') {
      target.slide(x - start.x)
      speed = speed * 0.4 + ((x - last.x) / ms) * 0.6
    } else target.selectTo(x, y)
    last = { x, y, at: event.timeStamp }
  }

  const onEnd = (event: TouchEvent) => {
    if (mode === 'none') return
    event.preventDefault()
    clearTimeout(timer)
    if (mode === 'pinch' && event.touches.length === 1) return
    if (event.touches.length) return
    const was = mode
    mode = 'none'
    // A finger that rested before it lifted flings nothing.
    const still = event.timeStamp - last.at > 80
    if (was === 'pending') target.tap(start.x, start.y)
    else if (was === 'scroll' && !still && target.flings()) fling(last.x, last.y)
    else if (was === 'select') target.selected()
    else if (was === 'pinch') target.pinched()
    else if (was === 'slide') {
      const dx = last.x - start.x
      const far = Math.abs(dx) >= SLIDE_PX || (!still && Math.abs(speed) >= SLIDE_SPEED && speed * dx > 0)
      target.slid(far ? (dx < 0 ? 1 : -1) : 0)
    }
  }

  element.addEventListener('touchstart', onStart, { passive: false })
  element.addEventListener('touchmove', onMove, { passive: false })
  element.addEventListener('touchend', onEnd, { passive: false })
  element.addEventListener('touchcancel', drop)
  return () => {
    stopFling()
    clearTimeout(timer)
    element.removeEventListener('touchstart', onStart)
    element.removeEventListener('touchmove', onMove)
    element.removeEventListener('touchend', onEnd)
    element.removeEventListener('touchcancel', drop)
  }
}
