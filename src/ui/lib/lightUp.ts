// The message a reply's quote took the reader to is lit: a soft tint behind it that holds a moment and fades
// (`[data-quote-shown]` in theme/quotes.css). Only its background changes, never its text or its opacity. The mark is
// an attribute React never writes, so the row drawing again (a class changing) does not cut the fade short.
// A quote of selected words lights those words alone, for the same time (`::highlight(mousse-quote)`): a highlight takes
// no animation, so it goes to a softer shade before it goes out.
import { paintWords } from './highlights'

/** How long a message stays lit, its fade included (theme/quotes.css). */
export const SHOWN_MS = 1500
export const SHOWN_ATTRIBUTE = 'data-quote-shown'

export const QUOTE_HIGHLIGHT = 'mousse-quote'
const QUOTE_HIGHLIGHT_SOFT = 'mousse-quote-soft'
/** When the words go to their softer shade. */
const SOFTER_MS = 1000

/** What is lit, a message or words in one, and the timers that fade it and put it out. */
let lit: { element?: Element; timers: number[] } | undefined

function putOut(): void {
  if (!lit) return
  for (const timer of lit.timers) window.clearTimeout(timer)
  lit.element?.removeAttribute(SHOWN_ATTRIBUTE)
  if (!lit.element) paintShade(undefined)
  lit = undefined
}

/** Paints words in one of the two shades, or takes both away. */
function paintShade(shade: string | undefined, words?: readonly Range[]): boolean {
  for (const name of [QUOTE_HIGHLIGHT, QUOTE_HIGHLIGHT_SOFT]) if (name !== shade) paintWords(name)
  return shade !== undefined && paintWords(shade, words)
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
  lit = { element, timers: [window.setTimeout(putOut, SHOWN_MS)] }
}

/** Lights the words in `ranges` and nothing around them; false where words can't be painted. */
export function lightUpWords(ranges: readonly Range[]): boolean {
  putOut()
  if (!ranges.length || !paintShade(QUOTE_HIGHLIGHT, ranges)) return false
  const still = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  lit = { timers: [...(still ? [] : [window.setTimeout(() => paintShade(QUOTE_HIGHLIGHT_SOFT, ranges), SOFTER_MS)]), window.setTimeout(putOut, SHOWN_MS)] }
  return true
}
