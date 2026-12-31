import { Capacitor, registerPlugin } from '@capacitor/core'
// Select text starts with words already picked, so the phone's handles show at once and can be dragged: the sentence
// of the message nearest the middle of its visible part, wholly on screen and clear of the bars over and under the
// conversation. In a code block it picks a line; when no sentence fits, a word.

/** Bars that cover the conversation from above or below. */
const TOP_BARS = '.m-topbar, .m-select-bar'
const BOTTOM_BARS = '.m-thread__composer, .bot-chat__composer, .m-composer'
/** Text in these is not the message's words (`data-not-words`: a sender's name, a chip, a screen reader's prefix). */
export const SKIP = 'button, time, [aria-hidden="true"], [data-not-words], .m-tl-toolbar, .m-tl-actions, input, textarea'

export interface VisibleBand {
  top: number
  bottom: number
}

/** The part of `row` the person can see: inside the window, under the top bars and above the composer. */
export function visibleBand(row: HTMLElement, doc: Document = row.ownerDocument): VisibleBand | null {
  const box = row.getBoundingClientRect()
  let top = Math.max(box.top, 0)
  let bottom = Math.min(box.bottom, doc.defaultView?.innerHeight ?? box.bottom)
  for (const bar of doc.querySelectorAll<HTMLElement>(TOP_BARS)) {
    const edge = bar.getBoundingClientRect()
    if (edge.height > 0 && edge.top <= top + 1) top = Math.max(top, edge.bottom)
  }
  for (const bar of doc.querySelectorAll<HTMLElement>(BOTTOM_BARS)) {
    if (row.contains(bar)) continue
    const edge = bar.getBoundingClientRect()
    if (edge.height > 0 && edge.bottom >= bottom - 1) bottom = Math.min(bottom, edge.top)
  }
  return bottom - top > 4 ? { top, bottom } : null
}

const SENTENCE = /[^.!?\n]+[.!?]*/g
const LINE = /[^\n]+/g
const WORD = /\S+/g

function textNodes(row: HTMLElement): Text[] {
  const nodes: Text[] = []
  const walker = row.ownerDocument.createTreeWalker(row, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text
    if (!text.data.trim() || text.parentElement?.closest(SKIP)) continue
    nodes.push(text)
  }
  return nodes
}

/** Paragraph-like blocks that hold no other block: a sentence is matched across their bold, links and plain text. */
export const BLOCK = 'p, li, h1, h2, h3, h4, h5, h6, td, th, blockquote, pre, dd, dt'

function blocks(row: HTMLElement, nodes: Text[]): Text[][] {
  const groups = new Map<Element, Text[]>()
  for (const node of nodes) {
    const block = node.parentElement?.closest(BLOCK)
    const key = block && row.contains(block) ? block : row
    const group = groups.get(key)
    if (group) group.push(node)
    else groups.set(key, [node])
  }
  return [...groups.values()]
}

/** A range over `text` (the group's text joined) from `start` to `end`, mapped back onto its text nodes. */
function rangeOf(group: Text[], start: number, end: number): Range {
  const range = group[0]!.ownerDocument.createRange()
  let at = 0
  let started = false
  for (const node of group) {
    const next = at + node.data.length
    if (!started && start <= next) { range.setStart(node, start - at); started = true }
    if (started && end <= next) { range.setEnd(node, end - at); break }
    at = next
  }
  return range
}

/** The block nearest the band's middle that lies wholly inside it, by `pattern`, or null. */
function nearest(nodes: Text[], pattern: RegExp, band: VisibleBand, inCode: boolean | null, row: HTMLElement): Range | null {
  const middle = (band.top + band.bottom) / 2
  let best: { range: Range; distance: number } | null = null
  for (const group of blocks(row, nodes)) {
    const code = !!group[0]!.parentElement?.closest('pre, code')
    if (inCode !== null && code !== inCode) continue
    const text = group.map((node) => node.data).join('')
    for (const match of text.matchAll(pattern)) {
      const lead = match[0].length - match[0].trimStart().length
      const words = match[0].trim()
      if (!words) continue
      const start = match.index! + lead
      const range = rangeOf(group, start, start + words.length)
      const box = range.getBoundingClientRect()
      if (box.height <= 0 || box.top < band.top || box.bottom > band.bottom) continue
      const distance = Math.abs((box.top + box.bottom) / 2 - middle)
      if (!best || distance < best.distance) best = { range, distance }
    }
  }
  return best?.range ?? null
}

/** The words to start Select text with: a visible sentence (a line in code), else a visible word; null when none shows. */
export function visibleBlock(row: HTMLElement): Range | null {
  const band = visibleBand(row)
  if (!band) return null
  const nodes = textNodes(row)
  return nearest(nodes, SENTENCE, band, false, row) ?? nearest(nodes, LINE, band, true, row) ?? nearest(nodes, WORD, band, null, row)
}

export interface Point { x: number; y: number }

/** How far (CSS px) beside its letters a tap still means a word: the gap between two lines or two words. */
const TAP_SLOP = 8

/** The word of the message under a tap at `at`, or null when the tap is clear of its words. */
export function wordAt(row: HTMLElement, at: Point): Range | null {
  const distance = (range: Range) => Math.min(...[...range.getClientRects()].map((box) =>
    Math.max(box.left - at.x, at.x - box.right, box.top - at.y, at.y - box.bottom, 0)))
  let best: { range: Range; away: number } | null = null
  for (const node of textNodes(row)) {
    const range = row.ownerDocument.createRange()
    range.selectNodeContents(node)
    if (!(distance(range) <= TAP_SLOP)) continue
    for (const match of node.data.matchAll(WORD)) {
      const word = rangeOf([node], match.index!, match.index! + match[0].length)
      const away = distance(word)
      if (away <= TAP_SLOP && (!best || away < best.away)) best = { range: word, away }
    }
  }
  return best?.range ?? null
}

/** Selects `visibleBlock(row)`, so the selection bar shows. Returns whether it did. */
export function preselectVisible(row: HTMLElement): boolean {
  const range = visibleBlock(row)
  const selection = row.ownerDocument.getSelection()
  if (!range || !selection) return false
  selection.removeAllRanges()
  selection.addRange(range)
  return true
}

interface MousseSelectionPlugin {
  pressAt(point: { x: number; y: number }): Promise<void>
  drag(path: { fromX: number; fromY: number; toX: number; toY: number }): Promise<void>
}
let selectionPlugin: MousseSelectionPlugin | undefined

/**
 * Preselects as preselectVisible, or the word tapped at `at`, with the system's drag handles on Android: the WebView draws them only for a
 * selection a finger made, so the app presses and holds on the sentence's first word, then widens the selection to
 * the sentence; the handles follow it.
 */
export async function preselectWithHandles(row: HTMLElement, at?: Point): Promise<boolean> {
  const range = (at && wordAt(row, at)) ?? visibleBlock(row)
  const selection = row.ownerDocument.getSelection()
  if (!range || !selection) return false
  if (Capacitor.getPlatform() === 'android' && (await pressAndStretch(range, selection))) return true
  selection.removeAllRanges()
  selection.addRange(range)
  return true
}

/**
 * Picks `range` the way a finger would, so the WebView draws its handles: a press and hold on its first word, then
 * the end handle dragged to its last word. Script changes to a touch selection hide the handles, so none are made.
 */
async function pressAndStretch(range: Range, selection: Selection): Promise<boolean> {
  const edge = (atStart: boolean) => {
    const point = range.cloneRange()
    point.collapse(atStart)
    const rects = (atStart ? range : point).getClientRects()
    return atStart ? rects[0] : point.getClientRects()[0] ?? rects[rects.length - 1]
  }
  const first = edge(true)
  const last = edge(false)
  if (!first || !last) return false
  try {
    selectionPlugin ??= registerPlugin<MousseSelectionPlugin>('MousseSelection')
    await selectionPlugin.pressAt({ x: first.left + 4, y: first.top + first.height / 2 })
    if (!selection.rangeCount || selection.isCollapsed) return false
    const picked = selection.getRangeAt(0).getClientRects()
    const end = picked[picked.length - 1]
    if (!end) return false
    // The end handle hangs just under the end of the picked word; it is dragged to just under the sentence's end.
    const drop = HANDLE_DROP
    if (range.toString().trim() !== selection.toString().trim()) {
      await selectionPlugin.drag({ fromX: end.right, fromY: end.bottom + drop, toX: last.right + 1, toY: last.bottom + drop })
    }
    return !selection.isCollapsed
  } catch {
    return false
  }
}

/** How far under its line the middle of an Android selection handle sits, in CSS pixels. */
const HANDLE_DROP = 10

/** All of a message's words, from its first to its last (toolbar and buttons left out): the bar's Select all. */
export function selectAllOf(row: HTMLElement): boolean {
  const nodes = textNodes(row)
  const first = nodes[0]
  const last = nodes[nodes.length - 1]
  const selection = row.ownerDocument.getSelection()
  if (!first || !last || !selection) return false
  const range = row.ownerDocument.createRange()
  range.setStart(first, first.data.length - first.data.trimStart().length)
  range.setEnd(last, last.data.trimEnd().length)
  selection.removeAllRanges()
  selection.addRange(range)
  return true
}
