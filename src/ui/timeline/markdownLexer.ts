// Markdown lexing without React or the highlighter, so the Markdown worker (markdownWorker.ts) and
// the main thread share one set of rules.
import { Marked, type MarkedExtension, type Token } from 'marked'
import { bareLinkLength, bareLinkStart, WORD_CHAR } from '../lib/mousseLinks'

/** Characters that mean nothing to Markdown, so a backslash before one is part of the text. */
const LITERAL_AFTER_BACKSLASH = new Set(['/', '"', "'", '\\'])
/** ASCII punctuation: what Markdown lets a backslash escape. */
const ESCAPABLE = /[!-/:-@[-`{-~]/
/** The text before a backslash ends inside a drive path (`C:\…`) or a network path (`\\host\…`). */
const IN_PATH = /(?:^|[^\w\\])(?:[A-Za-z]:[\\/]?|\\\\[\w.$-])\S*$/
/** Math, where a backslash belongs to TeX: `\(`, `\[`, `\begin{` or a pair of `$`. Such a line is left as written. */
const MATH = /\\[([]|\\begin\{|\$[^$]*\$/

/**
 * Markdown drops the backslash of an escape in prose, so `/^a\/b$/` showed as `/^a/b$/`, `\\server` as `\server` and
 * `C:\me\.cache` as `C:\me.cache` (desktop markdown.tsx keepLiteralBackslashes). The backslash is kept before `/`,
 * `"`, `'` and `\`, and before any punctuation inside a drive or network path; `\*` and `\_` still escape. Code
 * spans, math and indented lines are left as written; fences never reach here.
 */
export function keepLiteralBackslashes(prose: string): string {
  if (!prose.includes('\\')) return prose
  let span = 0
  let math = false
  return prose
    .split('\n')
    .map((line) => {
      if (math || /^\s*\$\$/.test(line)) {
        if ((line.match(/\$\$/g)?.length ?? 0) % 2 === 1) math = !math
        return line
      }
      if (!line.trim()) span = 0
      if ((/^(?: {4}|\t)/.test(line) && !span) || MATH.test(line)) return line
      let out = ''
      for (let i = 0; i < line.length; i++) {
        const char = line[i]
        if (char === '`') {
          let run = 1
          while (line[i + run] === '`') run++
          if (!span) span = run
          else if (run === span) span = 0
          out += line.slice(i, i + run)
          i += run - 1
          continue
        }
        if (char !== '\\' || span) {
          out += char
          continue
        }
        const next = line[i + 1]
        if (next === undefined) {
          out += char
          continue
        }
        const literal = LITERAL_AFTER_BACKSLASH.has(next) || (ESCAPABLE.test(next) && IN_PATH.test(line.slice(0, i)))
        if (!literal) out += char + next
        else if (next === '\\') out += '\\\\\\\\'
        else out += '\\\\' + next
        i++
      }
      return out
    })
    .join('\n')
}

/** The desktop's list clean-ups: "1." lines split by blank lines stay one list; 3+ newlines collapse. */
function prepare(source: string): string {
  const parts = source.split(/(^(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?^(?:`{3,}|~{3,})[ \t]*$)/m)
  return parts
    .map((part, index) =>
      index % 2 ? part : keepLiteralBackslashes(part.replace(/\n{3,}/g, '\n\n').replace(/^(\s*\d+\.\s[^\n]*)\n\n(?=\s*\d+\.\s)/gm, '$1\n')),
    )
    .join('')
}

/**
 * Bare `mousse://thread/…` and `mousse://bot/…` addresses, read while tokenizing so Markdown inside them
 * (`_draft_`) stays part of the address. Code spans, autolinks and `[words](…)` links are read before it.
 */
const bareLinks: MarkedExtension = {
  extensions: [{
    name: 'mousseBareLink',
    level: 'inline',
    start(src: string) {
      const at = bareLinkStart(src)
      return at < 0 ? undefined : at
    },
    tokenizer(src: string, tokens: Token[]) {
      const previous = tokens[tokens.length - 1]?.raw.slice(-1) ?? ''
      if (previous && WORD_CHAR.test(previous)) return undefined
      const length = bareLinkLength(src)
      return length ? { type: 'mousseBareLink', raw: src.slice(0, length), text: src.slice(0, length) } : undefined
    },
  }],
}
const md = new Marked({ gfm: true, breaks: false }, bareLinks)
/** Without link definitions: a line such as `[ETA]: tomorrow` is one, and marked leaves it out of what it read. */
const allWords = new Marked({ gfm: true, breaks: false }, bareLinks, { tokenizer: { def: () => undefined } })

/** Tokens for a Markdown text, after the desktop's clean-ups. Plain data, so it crosses to and from a worker. */
export function lexMarkdown(text: string): Token[] {
  return md.lexer(prepare(text))
}

/** The same for a text whose every word shows (a Group's message): one that names a link's address is words too. */
export function lexAllWords(text: string): Token[] {
  return allWords.lexer(prepare(text))
}

/** Lexes only, for measuring blocks (shortenedText). */
export function lexRaw(text: string): Token[] {
  return md.lexer(text)
}

