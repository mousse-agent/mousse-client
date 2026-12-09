// Keeping what the reader sees in place while older messages come in above it. The browser keeps what is on screen in
// place when content above it grows, but not at the very top of a box, and not when the row it holds on to is itself
// being drawn: a turn that comes in is drawn at a guessed height first (content-visibility), and at its real height a
// frame later. So the row the reader saw is put back where it was now, and again whenever the content changes size,
// until the reader scrolls or a moment has passed.

/** How long a row is held in place after older messages came in above it, at most. */
export const HOLD_MS = 1000
/** A row is let go once the content has not changed size for this long: what came in is drawn. */
export const SETTLED_MS = 150

const GESTURES = ['touchstart', 'wheel', 'pointerdown', 'keydown'] as const

/**
 * Puts `row` back at `at` (its top on screen) in `scroller`, and keeps it there while `content` changes size: until it
 * has not for SETTLED_MS, for HOLD_MS at most. Returns what lets go early (the view is sent elsewhere).
 */
export function keepInPlace(scroller: HTMLElement, row: Element, at: number, content: Element | null): () => void {
  let observer: ResizeObserver | undefined
  let settled: ReturnType<typeof setTimeout> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    observer?.disconnect()
    observer = undefined
    clearTimeout(settled)
    clearTimeout(timer)
    for (const type of GESTURES) scroller.removeEventListener(type, stop)
  }
  const put = () => {
    if (!row.isConnected) return stop()
    const moved = row.getBoundingClientRect().top - at
    if (Math.abs(moved) >= 1) scroller.scrollTop += moved
    clearTimeout(settled)
    settled = setTimeout(stop, SETTLED_MS)
  }
  put()
  if (!content || typeof ResizeObserver === 'undefined') return stop
  observer = new ResizeObserver(put)
  observer.observe(content)
  for (const type of GESTURES) scroller.addEventListener(type, stop, { passive: true })
  timer = setTimeout(stop, HOLD_MS)
  return stop
}
