// A person's own message drawn as Markdown, with the same renderer and styles as replies (Markdown.tsx), so bold,
// lists, code, links, headings, quotes and tables read the same. HTML shows as the text typed, `<br>` included.
import { Markdown } from './Markdown'

/** A line that is only a list marker: `1.`, `1)`, `*`, `-` or `+`, with nothing after it. */
const MARKER_ONLY = /^([ \t]*)(\d{1,9}[.)]|[*+-])[ \t]*$/
/** A line that starts a list item with words: its indent, its marker and the spaces after it. */
const LIST_ITEM = /^([ \t]*)(\d{1,9}[.)]|[*+-])([ \t]+)\S/
/** A setext heading underline: a run of `-` or `=` under a line of text. */
const UNDERLINE = /^([ \t]*)(-+|=+)[ \t]*$/
/** The `>` marks that start a quoted line. */
const QUOTE = /^(?: {0,3}>[ \t]?)+/
/** A code fence's opening or closing line. */
const FENCE = /^[ \t]*(`{3,}|~{3,})(.*)$/

/** The column a line's words start at, a tab reaching the next multiple of four. */
function indentOf(line: string): number {
  let column = 0
  for (const char of line) {
    if (char === ' ') column++
    else if (char === '\t') column += 4 - (column % 4)
    else break
  }
  return column
}

/**
 * Typed text that Markdown would turn into structure by accident, escaped so it shows as written: a line that is only
 * a list marker (an empty list item) and a `---` or `===` line right under a line of text (which would make that line
 * a heading). Code is left as written: fenced code, and indented code (four columns past the list item it is in, or
 * past the margin, after a blank line). Lists are followed by indent, as Markdown reads them; quoted lines get the same
 * two guards after their `>` marks.
 */
export function escapeCasualMarkdown(text: string): string {
  if (!/^(?:[ \t]*>)*[ \t]*(?:\d{1,9}[.)]|[*+=-])/m.test(text)) return text
  let fence: { char: string; length: number } | undefined
  let indented = false
  let previousText = false
  let previousBlank = true
  let quoteFence: string | undefined
  // The column each open list item's words start at, outermost first.
  const lists: number[] = []
  return text
    .split('\n')
    .map((line) => {
      const blank = !line.trim()
      const wasBlank = previousBlank
      previousBlank = blank
      const fenceMatch = FENCE.exec(line)
      if (fence) {
        if (fenceMatch && fenceMatch[1]![0] === fence.char && fenceMatch[1]!.length >= fence.length && !fenceMatch[2]!.trim()) fence = undefined
        previousText = false
        return line
      }
      if (blank) {
        previousText = false
        return line
      }
      const quote = QUOTE.exec(line)
      if (quote) {
        // In a quote the same two guards apply to the words after its `>` marks; a fence there keeps its lines.
        const rest = line.slice(quote[0].length)
        const restFence = FENCE.exec(rest)
        const wasText = previousText
        previousText = !!rest.trim() && !quoteFence
        if (restFence && (quoteFence ? restFence[1]![0] === quoteFence : !(restFence[1]![0] === '`' && restFence[2]!.includes('`')))) {
          quoteFence = quoteFence ? undefined : restFence[1]![0]
          previousText = false
          return line
        }
        if (quoteFence || !rest.trim() || /^(?: {4}|\t)/.test(rest)) return line
        return quote[0] + escapeLine(rest, wasText)
      }
      quoteFence = undefined
      const indent = indentOf(line)
      const marker = MARKER_ONLY.exec(line)
      const item = marker ? null : LIST_ITEM.exec(line)
      // A line indented less than a list item's words ends that item, after a blank line or as a fence (lazy text
      // straight under an item stays in it). A new item ends the items its marker sits left of.
      if (item) {
        while (lists.length && lists[lists.length - 1]! > indent) lists.pop()
      } else if (wasBlank || fenceMatch) {
        while (lists.length && lists[lists.length - 1]! > indent) lists.pop()
      }
      const base = lists[lists.length - 1] ?? 0
      if (indented && indent - base < 4) indented = false
      if (!indented && indent - base >= 4 && !previousText) indented = true
      if (indented) {
        previousText = false
        return line
      }
      if (fenceMatch && !(fenceMatch[1]![0] === '`' && fenceMatch[2]!.includes('`'))) {
        fence = { char: fenceMatch[1]![0]!, length: fenceMatch[1]!.length }
        previousText = false
        return line
      }
      if (item) {
        const after = indentOf(item[1]!) + item[2]!.length
        const gap = item[3]!.length
        lists.push(after + (gap > 4 ? 1 : gap))
      }
      const wasText = previousText
      previousText = true
      return escapeLine(line, wasText)
    })
    .join('\n')
}

/** One line outside code with a bare list marker, or a `---`/`===` under a line of text, escaped. */
function escapeLine(line: string, underText: boolean): string {
  const underline = underText ? UNDERLINE.exec(line) : null
  if (underline) return `${underline[1]}\\${underline[2]}`
  const marker = MARKER_ONLY.exec(line)
  if (!marker) return line
  const [, lead, mark] = marker
  return /\d/.test(mark![0]!) ? `${lead}${mark!.slice(0, -1)}\\${mark!.slice(-1)}` : `${lead}\\${mark}`
}

/**
 * The words of a message in a person's place (yours, or an agent's or bot's sent to the thread) as Markdown. The
 * person's own line breaks stay: the text keeps its single newlines (the bubble's `white-space: pre-wrap`).
 */
export function PersonMarkdown({ text }: { text: string }) {
  return <Markdown text={escapeCasualMarkdown(text)} className="m-md--person" literalHtml />
}
