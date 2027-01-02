// Where selected words sit in the message they are in, kept with the quote made of them, so the agent is told which of
// several places with the same words was meant: the desktop's `quoteSourceOf` (quote-source.ts). A place is only taken
// when the words there are the quote's. And back: where a quote's words are in a message on screen, to light them.
import { contextAfter, contextBefore, type QuotePlace } from '../../connection/quoteSources'
import { BLOCK, SKIP } from './preselect'
import { looseWords } from './quoteMatch'

/** A message's words: one text part of it (`data-words` says which), or a bot's reply. */
const WORDS = '[data-words], .bot-msg__text'

/** The text nodes of one message part, in reading order, the white space between its blocks too. A link's card is not the message's words. */
function textNodes(words: Element): Text[] {
  const nodes: Text[] = []
  const walker = document.createTreeWalker(words, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) =>
    node instanceof Element && node.matches(`${SKIP}, .m-link-preview, [inert]`) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
  while (walker.nextNode()) if (walker.currentNode instanceof Text) nodes.push(walker.currentNode)
  return nodes
}

/** Words without white space: a selection has line breaks between blocks that the text nodes do not. */
const solid = (text: string) => text.replace(/\s+/g, '')

interface Piece { node: Text; text: string }

/** The words of `pieces` as one text: a space where one block ends and the next begins, which the nodes have none for. */
function wordsOf(pieces: readonly Piece[]): string {
  const blockOf = (node: Text) => node.parentElement?.closest(`${BLOCK}, div`)
  return pieces.map(({ node, text }, index) => (index > 0 && blockOf(pieces[index - 1]!.node) !== blockOf(node) ? ` ${text}` : text)).join('')
}

/** Where `range`, the selection of `quote`, is in the message part it starts in; undefined outside a message's words. */
export function quotePlaceOf(range: Range, quote: string): QuotePlace | undefined {
  const from = range.startContainer
  const words = (from instanceof Element ? from : from.parentElement)?.closest<HTMLElement>(WORDS)
  if (!words) return undefined
  let length = 0
  let start = -1
  let end = -1
  let shown = ''
  const before: Piece[] = []
  let after: Piece[] = []
  for (const node of textNodes(words)) {
    const selected = range.intersectsNode(node)
    const first = selected && node === range.startContainer ? range.startOffset : 0
    const last = selected ? (node === range.endContainer ? range.endOffset : node.length) : 0
    const picked = node.data.slice(first, last)
    // White space at the selection's ends is not in the quote, so not in its place either.
    if (picked.trim()) {
      if (start < 0) {
        const opens = first + picked.length - picked.trimStart().length
        start = length + opens
        before.push({ node, text: node.data.slice(0, opens) })
      }
      const closes = first + picked.trimEnd().length
      end = length + closes
      shown += picked
      after = [{ node, text: node.data.slice(closes) }]
    } else (start < 0 ? before : after).push({ node, text: node.data })
    length += node.length
  }
  const rest = wordsOf(after)
  // A quote selected on into the next message opens with this one's last words.
  const whole = solid(shown)
  if (start < 0 || (whole !== solid(quote) && (rest.trim() || !solid(quote).startsWith(whole)))) return undefined
  return { part: Number(words.dataset.words ?? '0'), start, end, before: contextBefore(wordsOf(before)), after: contextAfter(rest), ...(whole === solid(quote) ? {} : { goesOn: true }) }
}

/** Left out when a quote is looked for: white space (the nodes have none between blocks) and the marks of Markdown. */
const UNREAD = /[\s`*_~#>|]/g
const readable = (text: string) => text.replace(UNREAD, '').toLowerCase()

/** The words of every part of the message in `row` as one text, with the node and place of each of its letters. */
function lettersOf(row: Element) {
  const nodes: Array<{ node: Text; from: number }> = []
  const at: number[] = []
  const parts = new Map<number, number>()
  let text = ''
  let length = 0
  for (const words of row.querySelectorAll<HTMLElement>(WORDS)) {
    if (words.closest('[inert]')) continue
    const part = Number(words.dataset.words ?? '0')
    if (!parts.has(part)) parts.set(part, length)
    for (const node of textNodes(words)) {
      nodes.push({ node, from: length })
      for (let index = 0; index < node.length; index += 1) {
        const letter = readable(node.data[index]!)
        if (letter.length !== 1) continue
        text += letter
        at.push(length + index)
      }
      length += node.length
    }
    // No quote goes from one part into the next.
    text += '\n'
    at.push(length)
  }
  const rangeOf = (from: number, count: number): Range => {
    const range = row.ownerDocument.createRange()
    const first = at[from]!
    const last = at[from + count - 1]!
    for (const { node, from: start } of nodes) {
      if (start <= first && first < start + node.length) range.setStart(node, first - start)
      if (start <= last && last < start + node.length) range.setEnd(node, last - start + 1)
    }
    return range
  }
  return { text, at, parts, rangeOf }
}

/**
 * Where the words of `quote` are in the message drawn in `row`, for lighting them: nearest to the `place` they were
 * selected at when that is known, else where they come first; else each of its lines that is there, in order (text
 * selected on into another message). Empty when none is.
 */
export function quotedRanges(row: Element, quote: string, place?: Pick<QuotePlace, 'part' | 'start'>): Range[] {
  const { text, at, parts, rangeOf } = lettersOf(row)
  const wanted = quote.trim().replace(/…$/, '')
  const near = place && (parts.get(place.part) ?? 0) + place.start
  // As the page showed the words, then as they are written.
  for (const words of new Set([readable(wanted), readable(looseWords(wanted))])) {
    if (!words) continue
    let best = -1
    for (let found = text.indexOf(words); found >= 0; found = text.indexOf(words, found + 1)) {
      if (best >= 0 && Math.abs(at[found]! - near!) >= Math.abs(at[best]! - near!)) break
      best = found
      if (near === undefined) break
    }
    if (best >= 0) return [rangeOf(best, words.length)]
  }
  const ranges: Range[] = []
  let from = 0
  for (const line of wanted.split('\n')) {
    const words = readable(looseWords(line))
    const found = words ? text.indexOf(words, from) : -1
    if (found < 0) continue
    ranges.push(rangeOf(found, words.length))
    from = found + words.length
  }
  return ranges
}
