// The words of a quoted message as the message itself shows them, not as their Markdown, ported from the desktop's
// BotChatView.tsx `shownWords`: "1. Quote fixes — Desktop #4443", not "**1. Quote fixes** — [Desktop #4443](https://…".
import type { Token, Tokens } from 'marked'
import type { BotChatQuote } from '../../connection/bots'
import { decode } from '../timeline/Markdown'
import { lexAllWords } from '../timeline/markdownLexer'

/** A quote is kept at this many characters, its last one "…" when it was cut. */
const CUT_AT = 160
/** Names of files alone, as a message of files is quoted: text, not Markdown (`__init__.py` is not bold). */
const FILE_NAMES = /^[\p{L}\p{N}_.][\p{L}\p{N}_. ()-]*\.\w+(?:, [\p{L}\p{N}_.][\p{L}\p{N}_. ()-]*\.\w+)*$/u

function wordsOf(tokens: Token[] | undefined): string {
  return (tokens ?? []).map((token) => {
    if (token.type === 'image') return ''
    if (token.type === 'br' || token.type === 'space') return ' '
    if (token.type === 'list') return (token as Tokens.List).items.map((item) => wordsOf(item.tokens)).join(' ')
    if ('tokens' in token && token.tokens?.length) return wordsOf(token.tokens)
    return 'text' in token && typeof token.text === 'string' ? (token.type === 'codespan' ? token.text : decode(token.text)) : ''
  }).join('')
}

/** Closes what the cut left open: a link keeps its label, and code and bold end with the line. */
function closed(text: string): string {
  let line = text.replace(/(!?)\[([^[\]]*)\]\([^()]*$/, (_match, image: string, label: string) => (image ? '' : label)).replace(/!?\[(?=[^[\]]*$)/, '')
  if ((line.match(/`/g)?.length ?? 0) % 2) line += '`'
  for (const mark of ['**', '__', '~~']) if ((line.split(mark).length - 1) % 2) line = line.endsWith(mark) ? line.slice(0, -2) : line.trimEnd() + mark
  return line
}

/** Each quote's words, read once: the one above the message box is drawn again and again while a reply is written. */
const read = new WeakMap<BotChatQuote, string>()

/** A quote's one line: its words, "photo" for pictures alone, "Files" for files alone, or that the message was removed. */
export function quoteLine(quote: BotChatQuote): string {
  if (quote.gone) return 'This message was removed.'
  const held = read.get(quote)
  if (held !== undefined) return held
  const text = quote.text.replace(/\s+/g, ' ').trim()
  const cut = text.length >= CUT_AT && text.endsWith('…')
  let line = text
  // (A list of them that was cut ends within a name.)
  if (!FILE_NAMES.test(cut ? text.slice(0, Math.max(0, text.lastIndexOf(', '))) : text)) {
    // A list item keeps its number.
    const written = (cut ? closed(text.slice(0, -1)) : text).replace(/^(\d{1,9})([.)])(?= )/, '$1\\$2')
    line = wordsOf(lexAllWords(written)).replace(/\s+/g, ' ').trim()
    if (line && cut) line += '…'
    const pictures = line ? 0 : text.split('![').length - 1
    if (pictures) line = pictures === 1 ? 'photo' : `${pictures} photos`
  }
  line ||= text || 'Files'
  read.set(quote, line)
  return line
}
