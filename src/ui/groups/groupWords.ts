// The words of a Group's messages, read as Markdown. They were written by other people and their bots, for a chat: what
// nobody means as a mark there stays as typed, and a message can show words, lists, tables, code and links to websites
// and nothing else. The desktop has the same rules (mousse/src/shared/groupWords.ts and
// src/renderer/components/groups/GroupMessageText.tsx), so a change here is a change there.
import type { Token, Tokens } from 'marked'
import { fencedBlocks } from '../../connection/chatOnly'
import { safeHref } from '../timeline/actions'
import { BoundedCache } from '../lib/boundedCache'
import { decode } from '../timeline/Markdown'
import { lexAllWords } from '../timeline/markdownLexer'
import { escapeCasualMarkdown } from '../timeline/PersonText'

/** Characters that turn the direction of the words after them around: another person's words could read as something else. */
export const TURNS = /[\u202a-\u202e\u2066-\u2069]/g

const QUOTED = /^ {0,3}>(?=\s|$)/
/** More than anybody writes, and what takes seconds to draw: anyone in a Group could hold up the others with one message. */
const MOST_MARKS = 600
const MOST_CODE_BLOCKS = 100
const NESTED = /^[ \t]*(?:>[ \t]*|(?:[-*+]|\d{1,9}[.)])[ \t]+){40}/m
const DEEPEST = 40
/** A line of nothing but a mark: `-`, `1.`, `---`. */
const BARE = /^[ \t>]*(?:\d{1,9}[.)]|[*+]|-+|=+)[ \t]*$/gm
const PARAGRAPHS = /\n(?=[ \t]*(?:\n|[-*+>#|]|\d))/

/** Blank lines, which end a table. Those before a list item are left out when a message is drawn, so they do not. */
const TABLE_ENDS = /\n{2,}(?!\n|[ \t]*(?:[-*+]|\d+[.)])\s)/

/**
 * How many cells the tables of `text` come to, at most. Drawing one fills each row up to its header's columns, so a wide
 * header and thousands of rows of a single `|` ask for millions. Counted in the text: reading it as Markdown makes them.
 */
function cellsIn(text: string): number {
  let cells = 0
  for (const stretch of text.replace(/\r\n?/g, '\n').split(TABLE_ENDS)) {
    let columns = 0
    for (const line of stretch.split('\n')) {
      cells += columns
      if (!/[^\s>|:-]/.test(line)) columns = Math.max(columns, line.match(/-+/g)?.length ?? 0)
    }
  }
  return cells
}

const NUMBERED = /^( {0,3}(\d{1,9}))(?=[.)](?:\s|$))/

/**
 * `text` with a backslash before the marks at the start of a line that are none in a chat, outside code:
 * - a number opens a list only at 1, so `24. December` is a day; a list that began goes on after other words;
 * - a quote is `> ` with words, so `>5 people` and `>>>` are not one, and it ends with its line: an answer typed right
 *   under it is not the quoted person's;
 * - `#` alone would show nothing; a mark alone and a line of dashes under words are those characters
 *   (`escapeCasualMarkdown`).
 *
 * Undefined for a message made of marks, which shows as typed.
 */
export function groupMarkdown(text: string): string | undefined {
  const code = fencedBlocks(text)
  // A cell somebody wrote takes at least one character.
  if (code.length > MOST_CODE_BLOCKS || cellsIn(text) > text.length || (text.match(BARE)?.length ?? 0) > MOST_MARKS) return undefined
  let counting = false
  const prose = (part: string) => {
    if (!/^ {0,3}[>#\d]/m.test(part)) return part
    const lines = part.split('\n')
    return lines
      .map((line, i) => {
        const quoted = [lines[i - 1], line, lines[i + 1]].map((one) => one !== undefined && QUOTED.test(one))
        if (quoted[1] && (/>\s*\S/.test(line) || quoted[0] || quoted[2])) return line
        const number = NUMBERED.exec(line)
        counting ||= !!number && Number(number[2]) <= 1
        const typed = number && !counting ? line.replace(number[1]!, '$&\\') : line.replace(/^( {0,3})(?=>|#{1,6}\s*$)/, '$1\\')
        return quoted[0] && line.trim() ? `\n${typed}` : typed
      })
      .join('\n')
  }
  let marked = ''
  let at = 0
  for (const { start, end } of [...code, { start: text.length, end: text.length }]) {
    const part = text.slice(at, start)
    if (NESTED.test(part) || part.split(PARAGRAPHS).some((one) => (one.match(/[*_~[]/g)?.length ?? 0) > MOST_MARKS)) return undefined
    marked += prose(part) + text.slice(start, end)
    at = end
  }
  return escapeCasualMarkdown(marked)
}

/** How many characters a mark takes, where this one is a name, a path, a sum or "about" and not a mark. */
function notMeant({ type, raw }: Token, before: string): number {
  if (type !== 'em' && type !== 'strong' && type !== 'del') return 0
  const mark = type === 'strong' || raw.startsWith('~~') ? 2 : 1
  return (type === 'del' && mark === 1) || // 3~4 days, 5~6
    /[\p{L}\p{N}]/u.test(before) || // 5*3*2
    (before === '/' && (raw[0] === '_' || !/[\p{L}\p{N}]/u.test(raw[mark]!))) || // src/*.ts, test/*.ts
    (/^_+\w+$/.test(raw) && (mark === 2 || raw.slice(1, -1).includes('_'))) // __init__.py
    ? mark
    : 0
}

/** Words as they are, with nothing in them left to read. `names`: somebody may be named in them (`MarkdownNames`). */
const words = (text: string): Tokens.Escape => ({ type: 'escape', raw: text, text: text.replace(TURNS, '') })
const line = (text: string): Tokens.Paragraph => ({ type: 'paragraph', raw: text, text, tokens: [words(text)] })

/** The address of a website, or undefined: nothing else in a message can be pressed. */
function site(address: string): URL | undefined {
  const href = safeHref(address)
  const url = href ? new URL(href) : undefined
  return url?.host ? url : undefined
}

/** Whether a link's own words are its address, so they say where it goes. */
function isAddress(text: string, { href, host, username }: URL): boolean {
  const same = (a: string) => a.replace(/^https?:\/\/|\/$/gi, '')
  return !username && text.toLowerCase().includes(host) && same(text) === same(href)
}

const THREAD = /^mousse:\/\/thread\//i

/** A link to a website, with where it goes when its words do not say it (`WebLink`). */
function linkTo(url: URL, raw: string, tokens: Token[]): Token {
  const text = textOf(tokens)
  return { type: 'link', raw, href: url.href, title: null, text, tokens, ...(isAddress(text, url) ? {} : { site: url.host }) }
}

/**
 * What a message's parsed Markdown shows: what was not meant as a mark is words again, a picture is a link to it, and a
 * link to anything but a website its words. Only in the person's `own` words is a thread they tagged its chip.
 */
function asTyped(tokens: readonly Token[], own: boolean, inLink = false, depth = 0): Token[] {
  if (depth > DEEPEST) throw new Error('A message is nested too deep to draw')
  let last = ''
  return tokens.flatMap((token): Token[] => {
    const before = last
    last = token.raw.slice(-1)
    const read = (children: readonly Token[] | undefined, link = inLink) => asTyped(children ?? [], own, link, depth + 1)
    switch (token.type) {
      case 'text':
        return token.tokens ? [{ ...token, tokens: read(token.tokens) }] : [{ ...words(decode(token.text)), names: !inLink && token.text.includes('@') }]
      case 'br':
        return [words('\n')]
      case 'escape':
        // An arm of ¯\_(ツ)_/¯.
        return [words(before === '¯' ? token.raw : token.text)]
      case 'em':
      case 'strong':
      case 'del': {
        const mark = notMeant(token, before)
        const typed = words(token.raw.slice(0, mark))
        return mark ? [typed, ...read(token.tokens), typed] : [{ ...token, tokens: read(token.tokens) }]
      }
      case 'code':
        return [{ ...token, text: token.text.replace(TURNS, ''), lang: /^[\w#+.-]+/.exec(token.lang ?? '')?.[0] }]
      case 'codespan':
        return [{ ...token, text: token.text.replace(TURNS, '') }]
      case 'html':
        return [token.block ? line(token.raw.trimEnd()) : words(token.raw)]
      case 'mousseBareLink':
        return [own && THREAD.test(token.text) ? token : words(token.text)]
      case 'link': {
        const url = site(token.href)
        if (url) return [linkTo(url, token.raw, read(token.tokens, true))]
        return own && THREAD.test(token.href) ? [token] : read(token.tokens, true)
      }
      case 'image': {
        const name = words(decode(token.text) || token.href)
        const url = site(token.href)
        return [inLink || !url ? name : linkTo(url, token.raw, [name])]
      }
      case 'list':
        return [{ ...token, items: token.items.map((item: Tokens.ListItem) => ({ ...item, tokens: asTyped(item.tokens, own, inLink, depth + 2) })) }]
      case 'table': {
        const cell = (one: Tokens.TableCell) => ({ ...one, tokens: read(one.tokens) })
        return [{ ...token, header: token.header.map(cell), rows: token.rows.map((row: Tokens.TableCell[]) => row.map(cell)) }]
      }
      default:
        return ['tokens' in token && token.tokens ? { ...token, tokens: read(token.tokens) } : token]
    }
  })
}

/** Messages read before, so one that shows again is not read again. By count and length, as a reply's (`markdownTokens`). */
const kept = new BoundedCache<string, Token[]>(300, 2_000_000, (text) => text.length)

/** What `groupMarkdown` made of a message, or a part of that, ready to draw. Throws when it is nested too deep. */
export function groupTokens(marked: string, own: boolean): Token[] {
  const key = (own ? '1' : '0') + marked
  const tokens = kept.get(key) ?? asTyped(lexAllWords(marked), own)
  kept.set(key, tokens)
  return tokens
}

/** What tokens read by `asTyped` say: the words alone, on one line. The numbers of a list stay. */
function textOf(tokens: readonly Token[]): string {
  return tokens.map((token) => {
    switch (token.type) {
      case 'code':
        return ' [code] '
      case 'list':
        return token.items.map((item: Tokens.ListItem, i: number) => ` ${token.ordered ? `${Number(token.start) + i}. ` : ''}${textOf(item.tokens)}`).join('') + ' '
      case 'table':
        return [token.header, ...token.rows].map((row: Tokens.TableCell[]) => row.map((cell) => textOf(cell.tokens)).join(' ')).join(' ') + ' '
      case 'paragraph':
      case 'heading':
      case 'blockquote':
        return textOf(token.tokens ?? []) + ' '
      default:
        return 'tokens' in token && token.tokens ? textOf(token.tokens) : 'text' in token ? token.text : ''
    }
  }).join('')
}

/** What a message says, on one line and without its marks, as the message shows it. */
export function groupLine(text: string): string {
  const flat = (said: string) => said.replace(/\s+/g, ' ').trim()
  if (!mayHaveMarks(text)) return flat(text)
  try {
    const marked = groupMarkdown(text)
    if (marked !== undefined) return flat(textOf(groupTokens(marked, false))) || flat(text)
  } catch {
    // Too deep to read: its words as typed.
  }
  return flat(text.replace(TURNS, ''))
}

/** Whether `text` has what may be a mark, an address or a paragraph. Most messages have none and are their own words, which cost nothing to read. */
export function mayHaveMarks(text: string): boolean {
  return /[*_~`[\]<>|#&\\@\u202a-\u202e\u2066-\u2069]|:\/\/|www\.|\n[ \t]*\n|^[ \t]*(?:[-+=]|\d+[.)])|^[ \t]/im.test(text)
}
