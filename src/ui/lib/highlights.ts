// Words painted in place with the CSS Custom Highlight API (`::highlight(name)` in the styles): the text itself is not
// touched, so nothing is drawn again and no layout changes. A WebView without it paints nothing.
type HighlightRegistry = Map<string, unknown>

function registry(): HighlightRegistry | undefined {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS
  return css?.highlights && typeof (globalThis as { Highlight?: unknown }).Highlight === 'function' ? css.highlights : undefined
}

/** Paints `ranges` as `name`, in place of what it painted before; none takes it away. Returns whether words can be painted here. */
export function paintWords(name: string, ranges: readonly Range[] = []): boolean {
  const highlights = registry()
  if (!highlights) return false
  const Highlight = (globalThis as unknown as { Highlight: new (...ranges: Range[]) => unknown }).Highlight
  if (ranges.length) highlights.set(name, new Highlight(...ranges))
  else highlights.delete(name)
  return true
}
