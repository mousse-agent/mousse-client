// Keeping what the reader sees in place while older messages come in above it. The browser keeps what is on screen in
// place when content above it grows, but not at the very top of a box, and not when the row it holds on to is itself
// being drawn: a turn that comes in is drawn at a guessed height first (content-visibility), and at its real height a
// frame later. So the row the reader saw is put back where it was now, and again whenever the content changes size,
// until the reader scrolls or a moment has passed.
//
// The row's place is taken when older messages are asked for, and they are drawn a little later. A fling goes on
// meanwhile, so the row is put back where the reader's own scrolling has taken it since, never where it was then:
// putting it back there would pull the view back against the fling, a jump.

/** How long a row is held in place after older messages came in above it, at most. */
export const HOLD_MS = 1000
/** A row is let go once the content has not changed size for this long: what came in is drawn. */
export const SETTLED_MS = 150

const GESTURES = ['touchstart', 'touchmove', 'wheel', 'pointerdown', 'keydown'] as const
/** A scroll this long after the reader's last touch or wheel can be their fling still running. */
const MOMENTUM_MS = 3000

/** When the reader last touched or turned a wheel, anywhere: a drag or fling may have started before a hold did. */
let lastInput = -Infinity
/** Each box's scroll position at its last scroll event, and when: where the reader had it before content came in above. */
const scrolledTo = new WeakMap<EventTarget, ScrollMark>()
let watching = false
function watchInput(): void {
  if (watching || typeof document === 'undefined') return
  watching = true
  const seen = () => { lastInput = performance.now() }
  for (const type of ['touchstart', 'touchmove', 'touchend', 'wheel'] as const) document.addEventListener(type, seen, { capture: true, passive: true })
  document.addEventListener('scroll', (event) => {
    if (event.target instanceof Element) scrolledTo.set(event.target, markScroll(event.target))
  }, { capture: true, passive: true })
}
// From the start: a row's place is taken before any hold, and the reader's scrolling after that counts.
watchInput()

/** A scroller's position, and when it was read. */
export interface ScrollMark { top: number; at: number }
export const markScroll = (scroller: Element): ScrollMark => ({ top: scroller.scrollTop, at: performance.now() })

/**
 * Puts `row` back at `at` (its top on screen) in `scroller`, and keeps it there while `content` changes size: until it
 * has not for SETTLED_MS, for HOLD_MS at most, or until the reader moves the view (a new touch, a drag or fling already
 * under way). With `from`, the scroller's position when `at` was taken, the reader's scrolling since then is kept: the
 * row goes where that scrolling took it. Returns what lets go early (the view is sent elsewhere); `onEnd` hears when it
 * is let go.
 */
export function keepInPlace(scroller: HTMLElement, row: Element, at: number, content: Element | null, from?: ScrollMark, onEnd?: () => void): () => void {
  watchInput()
  // A scroll event since `at` was taken came before the new content was drawn (it is dispatched a frame later), so it
  // is the reader's own scrolling.
  const last = scrolledTo.get(scroller)
  if (from && last && last.at >= from.at) at -= last.top - from.top
  let observer: ResizeObserver | undefined
  let settled: ReturnType<typeof setTimeout> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  // Where the hold left the view: a scroll elsewhere soon after the reader's touch is their drag or fling going on.
  let left = scroller.scrollTop
  const onScroll = () => {
    if (Math.abs(scroller.scrollTop - left) >= 1 && performance.now() - lastInput < MOMENTUM_MS) stop()
  }
  const stop = () => {
    observer?.disconnect()
    observer = undefined
    clearTimeout(settled)
    clearTimeout(timer)
    for (const type of GESTURES) scroller.removeEventListener(type, stop)
    scroller.removeEventListener('scroll', onScroll)
    onEnd?.()
  }
  const put = () => {
    if (!row.isConnected) return stop()
    const moved = row.getBoundingClientRect().top - at
    if (Math.abs(moved) >= 1) scroller.scrollTop += moved
    left = scroller.scrollTop
    clearTimeout(settled)
    settled = setTimeout(stop, SETTLED_MS)
  }
  put()
  if (!content || typeof ResizeObserver === 'undefined') return stop
  observer = new ResizeObserver(put)
  observer.observe(content)
  for (const type of GESTURES) scroller.addEventListener(type, stop, { passive: true })
  scroller.addEventListener('scroll', onScroll, { passive: true })
  timer = setTimeout(stop, HOLD_MS)
  return stop
}
