// The message a reply's quote took the reader to is lit: a soft tint behind it that holds a moment and fades
// (`[data-quote-shown]` in theme/quotes.css). Only its background changes, never its text or its opacity. The mark is
// an attribute React never writes, so the row drawing again (a class changing) does not cut the fade short.

/** How long a message stays lit, its fade included (theme/quotes.css). */
export const SHOWN_MS = 1500
export const SHOWN_ATTRIBUTE = 'data-quote-shown'

let lit: { element: Element; timer: number } | undefined

function putOut(): void {
  if (!lit) return
  window.clearTimeout(lit.timer)
  lit.element.removeAttribute(SHOWN_ATTRIBUTE)
  lit = undefined
}

/** Brings a message into the middle of `view`, its scrolling conversation, at once: one too long for that, from its start. */
export function bringInView(element: HTMLElement, view: HTMLElement | null): void {
  element.scrollIntoView?.({ block: view && element.offsetHeight > view.clientHeight * 0.7 ? 'start' : 'center' })
}

/** Lights `element` (the one lit before goes out); shown again, it starts over. */
export function lightUp(element: HTMLElement): void {
  putOut()
  // Read the layout once, so a message lit again starts its fade over.
  void element.offsetWidth
  element.setAttribute(SHOWN_ATTRIBUTE, '')
  const timer = window.setTimeout(() => {
    element.removeAttribute(SHOWN_ATTRIBUTE)
    if (lit?.element === element) lit = undefined
  }, SHOWN_MS)
  lit = { element, timer }
}
