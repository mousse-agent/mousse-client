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

const TAG = /\uE000(\d+)\uE001/g

/**
 * The tagged lines Markdown reads in a way their escape would spoil: inside code (a block or a span) or raw HTML, where
 * the backslash would show (an underline aside in a code span, which it would have ended), and an underline that starts a paragraph of its own, as nothing above it is text (it was a
 * rule, as after a closing code fence).
 */
function escapesToUndo(tagged: string, underlines: ReadonlySet<number>): number[] {
  const undo: number[] = []
  const tags = (raw: string) => [...raw.matchAll(TAG)].map((match) => Number(match[1]))
  const walk = (tokens: Token[] | undefined) => {
    for (const token of tokens ?? []) {
      if (token.type === 'code' || (token.type === 'html' && (token as Tokens.HTML).block)) undo.push(...tags(token.raw))
      // An underline ends a paragraph before its code spans are read, so a span across one exists only by its escape.
      else if (token.type === 'codespan') undo.push(...tags(token.raw).filter((index) => !underlines.has(index)))
      else if (token.type === 'paragraph' || (token.type === 'text' && 'tokens' in token)) {
        undo.push(...tags(token.raw.split('\n', 1)[0]!).filter((index) => underlines.has(index)))
      }
      if ('tokens' in token) walk(token.tokens)
      if (token.type === 'list') for (const item of (token as Tokens.List).items) walk(item.tokens)
    }
  }
  walk(lexRaw(tagged))
  return undo
}

/**
 * Typed text that Markdown would turn into structure by accident, escaped so it shows as written: a line that is only
 * a list marker (an empty list item) and a `---` or `===` line right under a line of text (which would make that line
 * a heading), quoted lines included. Code is left as written: Markdown's own reading of the escaped text says which
 * lines are code (fenced, indented or a span, in a list or a quote) or raw HTML, and those go back to how they were typed,
 * as does an underline with no text right above it.
 */
export function escapeCasualMarkdown(text: string): string {
  if (!/^(?:[ \t]*>)*[ \t]*(?:\d{1,9}[.)]|[*+=-])/m.test(text)) return text
  const lines = text.split('\n')
  const escaped = new Map<number, string>()
  const underlines = new Set<number>()
  let previousText = false
  lines.forEach((line, index) => {
    const quote = QUOTE.exec(line)![0]
    const rest = line.slice(quote.length)
    const next = escapeLine(rest, previousText)
    if (next !== rest) {
      escaped.set(index, quote + next)
      if (!MARKER_ONLY.test(rest)) underlines.add(index)
    }
    previousText = !!rest.trim()
  })
  if (!escaped.size) return text
  const join = () => lines.map((line, index) => escaped.get(index) ?? line).join('\n')
  // Each escaped line is tagged and the text read as Markdown reads it; escapes it would spoil (escapesToUndo) go back
  // to how they were typed. Read again after undoing, as an undone line can change what follows it.
  // Every pass undoes at least one escape, so this ends.
  for (;;) {
    const tagged = lines.map((line, index) => (escaped.has(index) ? `${escaped.get(index)} \uE000${index}\uE001` : line)).join('\n')
    // Only escapes still in place count, so tag-like characters already in the text cannot keep this going.
    const undo = escapesToUndo(tagged, underlines).filter((index) => escaped.has(index))
    if (!undo.length) break
    for (const index of undo) escaped.delete(index)
  }
  return join()
}

/** A run with no spaces at least this long reads as a pasted key or token, not words. */
const KEY_RUN = 20
/** Characters Markdown may read as styling inside a run: emphasis, strike, a link, an entity. */
const KEY_MARKS = /[*_~[\]&]/
/**
 * A complete Markdown link (`[words](target)`, any target) or an autolink (`<…>`), left as written. It starts a word:
 * after a space, an opening bracket or quote, or the line's start, with at most a few emphasis or strike marks between
 * (`*[docs](…)*`, `~~**[docs](…)**~~`). So `…_[x](y)_…` or `…&amp;[x](y)…` inside a key stays part of the key.
 */
const LINK = /(?<=(?:^|[\s(>"'])[*_~]{0,6})!?\[[^\]\n]*\]\([^)\s]*(?:\s+"[^"]*")?\)|(?<=^|[\s(])<[^<>\s]+>/g
/** Characters after a backslash that the backslash pass (keepLiteralBackslashes) keeps as typed. */
const KEPT_AFTER_BACKSLASH = /["'/\\]/
/** ASCII punctuation: what Markdown lets a backslash escape. */
const PUNCTUATION = /[!-/:-@[-`{-~]/

/** A key run with each character Markdown would read escaped. */
function escapeRun(run: string): string {
  let out = ''
  for (let i = 0; i < run.length; i++) {
    const char = run[i]!
    const next = run[i + 1]
    if (char === '\\') {
      // Before a letter, a digit or `/ " ' \` the backslash already shows as typed (see keepLiteralBackslashes), so
      // escaping it would double it. Before other punctuation Markdown would read it as an escape: escape both.
      if (next !== undefined && PUNCTUATION.test(next) && !KEPT_AFTER_BACKSLASH.test(next)) {
        out += `\\\\\\${next}`
        i++
      } else out += char
      continue
    }
    out += KEY_MARKS.test(char) ? `\\${char}` : char
  }
  return out
}

/** The runs of a line outside links, escaped when long enough to read as a key. */
function escapeLineRuns(text: string): string {
  return text.replace(/\S+/g, (run) => {
    if (run.length < KEY_RUN || run.includes('`') || /:\/\/|^www\./i.test(run) || /^([*_~]+)[^*_~]+\1[.,;:!?]?$/.test(run)) return run
    return escapeRun(run)
  })
}

/**
 * A long run with no spaces (a pasted key or token) escaped so Markdown shows every character of it as typed: `*`,
 * `_` and `~` in a key must not become italics or strike, and an entity or escape must not be read. Code (fenced,
 * indented or a span), links and one word in emphasis (`**word**`) are left as they are.
 */
export function escapeKeyRuns(text: string): string {
  if (!/[\\*_~[\]&]/.test(text)) return text
  let fence: { char: string; length: number } | undefined
  return text.split('\n').map((line) => {
    if (fence) {
      // CommonMark: the same character, at least as many, and nothing after but spaces.
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
      if (close && close[1]![0] === fence.char && close[1]!.length >= fence.length) fence = undefined
      return line
    }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (open && !(open[1]![0] === '`' && line.slice(open[0].length).includes('`'))) {
      fence = { char: open[1]![0]!, length: open[1]!.length }
      return line
    }
    if (/^(?: {4}|\t)/.test(line)) return line
    let out = ''
    let from = 0
    for (const link of line.matchAll(LINK)) {
      out += escapeLineRuns(line.slice(from, link.index)) + link[0]
      from = link.index + link[0].length
    }
    return out + escapeLineRuns(line.slice(from))
  }).join('\n')
}

/**
 * The words of a message in a person's place (yours, or an agent's or bot's sent to the thread) as Markdown. The
 * person's own line breaks stay: the text keeps its single newlines (the bubble's `white-space: pre-wrap`).
 */
export function PersonMarkdown({ text }: { text: string }) {
  return <Markdown text={escapeCasualMarkdown(escapeKeyRuns(text))} className="m-md--person" literalHtml />
}
