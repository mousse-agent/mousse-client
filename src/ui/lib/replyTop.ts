// Where a view goes to show a new reply from its start. A reply taller than what shows between the header and the end
// is read from its top: the view puts that top just under the header and leaves it there as the reply grows. A reply
// that fits shows whole at the end, so the end is where the view goes.

/** Room (px) left between the header and the top of the reply. */
export const REPLY_GAP = 8

/**
 * The scroll position that puts the top of `reply` just under the header of `scroller` (its scroll-padding-top), or
 * undefined when the end shows the reply whole or it is not drawn yet. `slack` is how close to the end the view still
 * counts as at it: a stop within it would read as the end again, so the end is where the view goes then. `glide`: where
 * the end is while the rows glide to it (endGlide.ts), and how far under their place they are drawn.
 */
export function replyTop(scroller: HTMLElement, reply: Element, slack = 0, glide?: { end: number; below: number }): number | undefined {
  const box = reply.getBoundingClientRect()
  // A row not drawn yet has no top to show.
  if (!box.height) return undefined
  const header = parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0
  const top = box.top - scroller.getBoundingClientRect().top + scroller.scrollTop - header - REPLY_GAP - (glide?.below ?? 0)
  const end = glide?.end ?? scroller.scrollHeight - scroller.clientHeight
  // A browser may round the position it scrolls to by up to a pixel: the stop keeps that pixel clear of the slack too.
  return top < end - slack - 1 ? Math.max(0, Math.floor(top)) : undefined
}
