// What the chat's own finger gestures (swipe to reply, the page swiped in, the stretch at an end, following the end)
// share: which sideways drags are not theirs, and a finger whose element is redrawn under it.

/**
 * Whether a sideways drag that starts on `target` belongs to what it started on, inside `root`: a table, or anything
 * else that scrolls sideways (code that does not wrap, a diff, a row of pictures). A table's always does: whether it is
 * wide enough to scroll cannot be seen, so a drag on one that fits, or is at its end already, does nothing.
 */
export function ownsSidewaysDrag(target: EventTarget | null, root: Element): boolean {
  for (let node = target instanceof Element ? target : null; node && node !== root; node = node.parentElement) {
    if (node.tagName === 'TABLE') return true
    if (node.scrollWidth > node.clientWidth + 1) {
      const overflow = getComputedStyle(node).overflowX
      if (overflow === 'auto' || overflow === 'scroll') return true
    }
  }
  return false
}

/** The event an applet's frame sends up while a finger on it pulls the conversation down: the finger's own never leave the frame. */
export const PULLED_EVENT = 'mousse-pulled'

const LATER = ['touchmove', 'touchend', 'touchcancel'] as const

/**
 * Hands `heard` the rest of the touch that `start` began once what it started on has left `root`. A finger's events go
 * to the element it came down on for as long as it is down. When that is redrawn meanwhile (a reply being written, code
 * getting its colours) it is out of the page and they reach no listener on `root`: a gesture would never end, and what
 * it moved would stay moved. Its listeners are passive, so the browser never waits for them to scroll: `heard` cannot
 * prevent anything.
 */
export function keepTouch(root: Node, start: TouchEvent, heard: (event: TouchEvent) => void): void {
  const target = start.target
  if (!(target instanceof Node) || target === root) return
  const hear = (event: Event) => {
    const touch = event as TouchEvent
    if (!root.contains(target)) heard(touch)
    if (touch.type !== 'touchmove' && touch.touches.length === 0) for (const type of LATER) target.removeEventListener(type, hear)
  }
  for (const type of LATER) target.addEventListener(type, hear, { passive: true })
}
