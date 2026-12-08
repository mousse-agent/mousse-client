// Whether a touch belongs to picking words: text is selected (the system's handles are out), or the finger is on the
// message whose words are open for picking (Select text). Swipes, the page swipe and the edge stretch then stand aside,
// so they never take a drag that moves a handle or starts a selection.

/** True while some text is selected on the page. */
export function hasTextSelection(): boolean {
  const selection = typeof window.getSelection === 'function' ? window.getSelection() : null
  return Boolean(selection && !selection.isCollapsed && selection.toString().trim())
}

/** True when a touch on `target` picks words rather than moving the page. */
export function picksText(target?: EventTarget | null): boolean {
  if (hasTextSelection()) return true
  return target instanceof Element && !!target.closest('.is-picking')
}
