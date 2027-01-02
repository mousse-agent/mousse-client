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

/** In lower case letter by letter, so each keeps its place. */
const lower = (text: string) => Array.from({ length: text.length }, (_, index) => {
  const letter = text[index]!.toLowerCase()
  return letter.length === 1 ? letter : text[index]
}).join('')
/** Words as they stand, without white space: the nodes have none between blocks. */
const asShown = (text: string) => lower(solid(text))
/** And without the marks of Markdown, for a quote that came with them. */
const MARK = /[`*_~#>|]/g
const readable = (text: string) => asShown(text).replace(MARK, '')

/** Letters in a row, each with its place in the message's text. */
interface Letters { text: string; at: number[] }

/** The words of every part of the message in `row`, as they stand and without the marks of Markdown. */
function lettersOf(row: Element) {
  const nodes: Array<{ node: Text; from: number }> = []
  const parts = new Map<number, number>()
  const shown: Letters = { text: '', at: [] }
  const read: Letters = { text: '', at: [] }
  let length = 0
  const add = (letters: Letters, letter: string, at: number) => {
    letters.text += letter
    letters.at.push(at)
  }
  for (const words of row.querySelectorAll<HTMLElement>(WORDS)) {
    if (words.closest('[inert]')) continue
    const part = Number(words.dataset.words ?? '0')
    if (!parts.has(part)) parts.set(part, length)
    for (const node of textNodes(words)) {
      nodes.push({ node, from: length })
      const data = lower(node.data)
      for (let index = 0; index < data.length; index += 1) {
        const letter = data[index]!
        if (!letter.trim()) continue
        add(shown, letter, length + index)
        if (letter.replace(MARK, '')) add(read, letter, length + index)
      }
      length += node.length
    }
    // No quote goes from one part into the next: a place of its own between them.
    add(shown, '\n', length)
    add(read, '\n', length)
    length += 1
  }
  /** From the letter at `first` to the one at `last`. */
  const rangeOf = (first: number, last: number): Range => {
    const range = row.ownerDocument.createRange()
    for (const { node, from } of nodes) {
      if (from <= first && first < from + node.length) range.setStart(node, first - from)
      if (from <= last && last < from + node.length) range.setEnd(node, last - from + 1)
    }
    return range
  }
  return { shown, read, parts, rangeOf }
}

/**
 * Where the words of `quote` are in the message drawn in `row`, for lighting them: at the `place` they were selected at
 * when it is known and still holds them, else nearest to it, else where they come first; else each of its lines that is
 * there, in order (text selected on into another message). Empty when none is.
 */
export function quotedRanges(row: Element, quote: string, place?: Pick<QuotePlace, 'part' | 'start' | 'goesOn'> & { end?: number }): Range[] {
  const { shown, read, parts, rangeOf } = lettersOf(row)
  const part = place && parts.get(place.part)
  const near = part === undefined ? undefined : part + place!.start
  if (part !== undefined && place!.end !== undefined) {
    const from = shown.at.findIndex((at) => at >= near!)
    const to = shown.at.findIndex((at) => at >= part + place!.end!)
    const words = shown.text.slice(from, to)
    // All of the quote, or only its opening where it was selected on into the next message.
    if (from >= 0 && to > from && (place!.goesOn ? asShown(quote).startsWith(words) : asShown(quote) === words)) return [rangeOf(shown.at[from]!, shown.at[to - 1]!)]
  }
  /** After `from`, nearest to `to`: the words as the page shows them, then without marks, then as their Markdown reads. */
  const find = (words: string, to: number | undefined, from = -1): { first: number; last: number } | undefined => {
    const uncut = words.trim().replace(/…$/, '')
    const tries: ReadonlyArray<[Letters, string]> = [[shown, asShown(words)], [shown, asShown(uncut)], [read, readable(uncut)], [read, readable(looseWords(uncut))]]
    for (const [letters, wanted] of tries) {
      let best = -1
      for (let found = wanted ? letters.text.indexOf(wanted) : -1; found >= 0; found = letters.text.indexOf(wanted, found + 1)) {
        if (letters.at[found]! <= from) continue
        if (best >= 0 && Math.abs(letters.at[found]! - to!) >= Math.abs(letters.at[best]! - to!)) break
        best = found
        if (to === undefined) break
      }
      if (best >= 0) return { first: letters.at[best]!, last: letters.at[best + wanted.length - 1]! }
    }
    return undefined
  }
  const whole = find(quote, near)
  if (whole) return [rangeOf(whole.first, whole.last)]
  const ranges: Range[] = []
  let from = -1
  for (const line of quote.split('\n')) {
    const found = find(line, ranges.length ? undefined : near, from)
    if (!found) continue
    ranges.push(rangeOf(found.first, found.last))
    from = found.last
  }
  return ranges
}
