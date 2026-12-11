// A person's own message drawn as Markdown, with the same renderer and styles as replies (Markdown.tsx), so bold,
// lists, code, links, headings, quotes and tables read the same. HTML shows as the text typed, `<br>` included.
import { Markdown } from './Markdown'

/** A line that is only a list marker: `1.`, `1)`, `*`, `-` or `+`, with nothing after it. */
const MARKER_ONLY = /^([ \t]*)(\d{1,9}[.)]|[*+-])[ \t]*$/
/** A line that starts a list item. */
const LIST_ITEM = /^[ \t]*(?:\d{1,9}[.)]|[*+-])(?:[ \t]|$)/
/** A setext heading underline: a run of `-` or `=` under a line of text. */
const UNDERLINE = /^( {0,3})(-+|=+)[ \t]*$/
/** A code fence's opening or closing line. */
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/

/**
 * Typed text that Markdown would turn into structure by accident, escaped so it shows as written: a line that is only
 * a list marker (an empty list item) and a `---` or `===` line right under a line of text (which would make that line
 * a heading). Code fences are left as written.
 */
export function escapeCasualMarkdown(text: string): string {
  if (!/^[ \t]*(?:\d{1,9}[.)]|[*+=-])/m.test(text)) return text
  let fence: { char: string; length: number } | undefined
  let previousText = false
  // An indented code block (four spaces or a tab, after a blank line, outside a list) runs until a line indented less.
  // Inside a list the same indent continues the list item, so markers there are still escaped.
  let indented = false
  let inList = false
  let previousBlank = true
  return text
    .split('\n')
    .map((line) => {
      const fenceMatch = FENCE.exec(line)
      if (fence) {
        if (fenceMatch && fenceMatch[1]![0] === fence.char && fenceMatch[1]!.length >= fence.length && !fenceMatch[2]!.trim()) fence = undefined
        previousText = false
        return line
      }
      if (fenceMatch && !(fenceMatch[1]![0] === '`' && fenceMatch[2]!.includes('`'))) {
        fence = { char: fenceMatch[1]![0]!, length: fenceMatch[1]!.length }
        previousText = false
        return line
      }
      const blank = !line.trim()
      const codeIndent = /^(?: {4}|\t)/.test(line)
      if (indented && !blank && !codeIndent) indented = false
      if (!indented && !blank && codeIndent && !previousText && !inList) indented = true
      const wasBlank = previousBlank
      previousBlank = blank
      if (indented) {
        previousText = false
        return line
      }
      if (LIST_ITEM.test(line)) inList = true
      else if (!blank && wasBlank && !/^[ \t]/.test(line)) inList = false
      const underline = previousText ? UNDERLINE.exec(line) : null
      const marker = MARKER_ONLY.exec(line)
      previousText = !blank
      if (underline) return `${underline[1]}\\${underline[2]}`
      if (marker) {
        const [, indent, mark] = marker
        return /\d/.test(mark![0]!) ? `${indent}${mark!.slice(0, -1)}\\${mark!.slice(-1)}` : `${indent}\\${mark}`
      }
      return line
    })
    .join('\n')
}

/**
 * The words of a message in a person's place (yours, or an agent's or bot's sent to the thread) as Markdown. The
 * person's own line breaks stay: the text keeps its single newlines (the bubble's `white-space: pre-wrap`).
 */
export function PersonMarkdown({ text }: { text: string }) {
  return <Markdown text={escapeCasualMarkdown(text)} className="m-md--person" literalHtml />
}
