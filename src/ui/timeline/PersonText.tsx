// A person's own message drawn as Markdown, with the same renderer and styles as replies (Markdown.tsx), so bold,
// lists, code, links, headings, quotes and tables read the same. HTML shows as the text typed, `<br>` included.
import type { Token, Tokens } from 'marked'
import { Markdown } from './Markdown'
import { lexRaw } from './markdownLexer'

/** A line that is only a list marker: `1.`, `1)`, `*`, `-` or `+`, with nothing after it. */
const MARKER_ONLY = /^([ \t]*)(\d{1,9}[.)]|[*+-])[ \t]*$/
/** A setext heading underline: a run of `-` or `=` under a line of text. */
const UNDERLINE = /^([ \t]*)(-+|=+)[ \t]*$/
/** The `>` marks that start a quoted line. */
const QUOTE = /^(?: {0,3}>[ \t]?)*/

/** The words of a line after its quote marks: a bare marker or an underline under text, escaped. */
function escapeLine(rest: string, underText: boolean): string {
  const underline = underText ? UNDERLINE.exec(rest) : null
  if (underline) return `${underline[1]}\\${underline[2]}`
  const marker = MARKER_ONLY.exec(rest)
  if (!marker) return rest
  const [, lead, mark] = marker
  return /\d/.test(mark![0]!) ? `${lead}${mark!.slice(0, -1)}\\${mark!.slice(-1)}` : `${lead}\\${mark}`
}

/** The text of every code block and raw HTML block in the text, as Markdown reads it. */
function textShownAsWritten(text: string): string {
  const parts: string[] = []
  const walk = (tokens: Token[] | undefined) => {
    for (const token of tokens ?? []) {
      if (token.type === 'code' || (token.type === 'html' && (token as Tokens.HTML).block)) parts.push(token.raw)
      if ('tokens' in token) walk(token.tokens)
      if (token.type === 'list') for (const item of (token as Tokens.List).items) walk(item.tokens)
    }
  }
  walk(lexRaw(text))
  return parts.join('\n')
}

/**
 * Typed text that Markdown would turn into structure by accident, escaped so it shows as written: a line that is only
 * a list marker (an empty list item) and a `---` or `===` line right under a line of text (which would make that line
 * a heading), quoted lines included. Code is left as written: Markdown's own reading of the escaped text says which
 * lines are code (fenced or indented, in a list or a quote) or raw HTML, and those go back to how they were typed.
 */
export function escapeCasualMarkdown(text: string): string {
  if (!/^(?:[ \t]*>)*[ \t]*(?:\d{1,9}[.)]|[*+=-])/m.test(text)) return text
  const lines = text.split('\n')
  const escaped = new Map<number, string>()
  let previousText = false
  lines.forEach((line, index) => {
    const quote = QUOTE.exec(line)![0]
    const rest = line.slice(quote.length)
    const next = escapeLine(rest, previousText)
    if (next !== rest) escaped.set(index, quote + next)
    previousText = !!rest.trim()
  })
  if (!escaped.size) return text
  const join = () => lines.map((line, index) => escaped.get(index) ?? line).join('\n')
  // An escape that landed in code would show its backslash there. Each escaped line is tagged and the text read as
  // Markdown reads it; the lines whose tag shows up in code or raw HTML go back to how they were typed. Read again
  // after undoing, as an undone line can change what follows it.
  for (let pass = 0; pass < 3; pass++) {
    const tagged = lines.map((line, index) => (escaped.has(index) ? `${escaped.get(index)} \uE000${index}\uE001` : line)).join('\n')
    const inCode = [...textShownAsWritten(tagged).matchAll(/\uE000(\d+)\uE001/g)].map((match) => Number(match[1]))
    if (!inCode.length) break
    for (const index of inCode) escaped.delete(index)
  }
  return join()
}

/**
 * The words of a message in a person's place (yours, or an agent's or bot's sent to the thread) as Markdown. The
 * person's own line breaks stay: the text keeps its single newlines (the bubble's `white-space: pre-wrap`).
 */
export function PersonMarkdown({ text }: { text: string }) {
  return <Markdown text={escapeCasualMarkdown(text)} className="m-md--person" literalHtml />
}
