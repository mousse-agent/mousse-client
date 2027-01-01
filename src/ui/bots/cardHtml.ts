// What a bot's HTML card says, read as text: the pictures from the web it shows, and its words for everywhere cards
// aren't drawn. After the desktop's shared/bots/personal/cardHtml.ts and, for the pictures, the markup part of its
// shared/appletPictures.ts: the bot's computer hands over only the pictures it finds by the same rule.
//
// The source is untrusted text. So each pattern reads a comment, a string or a tag that never closes up to the end of
// the text instead of giving up and trying again: the time grows with the length of the text and no faster.
import { webImageAddress } from '../../connection/webImageAddress'

/** An address in the source: where it is written, and the one spelling it is read by. */
interface Found { start: number; end: number; address: string }

/** A comment, or a tag's name and the rest of it. A quote opens a value only after `=`. */
const PICTURE_TAG = /<!--[\s\S]*?(?:-->|$)|<([a-z][^\s/>]*)((?:=\s*"[^"]*"?|=\s*'[^']*'?|[^>])*)/gi
const ATTRIBUTE = /([^\s"'/=][^\s/=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']\S*)))?/g
/** The attributes that show a picture, each after its tag. */
const PICTURE_ATTRIBUTES = new Set(['img src', 'img srcset', 'source srcset', 'image href', 'image xlink:href', 'video poster', 'input src'])
/** Tags whose content is no markup. */
const TEXT_TAGS = new Set(['style', 'script', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes'])
/**
 * A comment, a `url(…)`, a string, the start of a rule whose address is no picture (a style sheet's, a font's), any other
 * word whole (so `--src:` is none of those), or the end of a rule.
 */
const STYLE = /\/\*[\s\S]*?(?:\*\/|$)|url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s"')]*))|"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?|(@import\b|src\s*:)|[\w-]+|[;{}]/gi

/** The most pictures from the web one card loads. */
const MAX_CARD_PICTURES = 64

/** The address `written` names, when it is written out whole. */
const wholeAddress = (written: string): string | null => (/\\|\$\{/.test(written) ? null : webImageAddress(written))

/** Picture addresses in styles; `at` is where `text` starts in the source. */
function inStyles(text: string, at: number): Found[] {
  const found: Found[] = []
  let other = false
  for (const match of text.matchAll(STYLE)) {
    const written = match[1] ?? match[2] ?? match[3]
    if (match[4]) other = true
    else if (written === undefined) other = other && !/^[;{}]/.test(match[0])
    else if (!other) {
      const end = match.index + match[0].length - (match[3] === undefined ? 1 : 0)
      const start = end - written.trimStart().length
      // An address that runs to the end of the text goes on in whatever is put after it.
      const address = end < text.length ? wholeAddress(written) : null
      if (address) found.push({ start: at + start, end: at + start + written.trim().length, address })
    }
  }
  return found
}

/** The source's picture addresses in the order they are written, each place once. */
function picturesIn(text: string): Found[] {
  if (!/https:\/\//i.test(text)) return []
  const found: Found[] = []
  const tags = new RegExp(PICTURE_TAG)
  for (let match = tags.exec(text); match; match = tags.exec(text)) {
    if (!match[1]) continue
    const tag = match[1].toLowerCase()
    for (const attribute of match[2]!.matchAll(ATTRIBUTE)) {
      const value = attribute[2] ?? attribute[3] ?? attribute[4]
      if (!value) continue
      const name = attribute[1]!.toLowerCase()
      const end = match.index + 1 + match[1].length + attribute.index + attribute[0].length - (attribute[4] === undefined ? 1 : 0)
      const start = end - value.length
      if (name === 'style') found.push(...inStyles(value, start))
      if (end === text.length || !PICTURE_ATTRIBUTES.has(`${tag} ${name}`)) continue
      for (const one of value.matchAll(name === 'srcset' ? /https:\S*[^\s,]/gi : /\S[\s\S]*/g)) {
        const written = one[0].trimEnd()
        const address = wholeAddress(written.replace(/&(?:amp|#0*38|#x0*26);/gi, '&'))
        if (address) found.push({ start: start + one.index, end: start + one.index + written.length, address })
      }
    }
    if (!TEXT_TAGS.has(tag)) continue
    const close = new RegExp(`</${tag}`, 'gi')
    close.lastIndex = tags.lastIndex
    const end = close.exec(text)?.index ?? text.length
    if (tag === 'style') found.push(...inStyles(text.slice(tags.lastIndex + 1, end), tags.lastIndex + 1))
    tags.lastIndex = end
  }
  return found.sort((a, b) => a.start - b.start).filter((one, index, sorted) => index === 0 || one.start >= sorted[index - 1]!.end)
}

/** The addresses of the pictures from the web it shows, each once. */
export const cardWebPictures = (html: string): string[] => [...new Set(picturesIn(html).map((found) => found.address))].slice(0, MAX_CARD_PICTURES)

/** The source with each of those pictures by the address `urlOf` gives it; one it gives none stays as written. */
export function cardWithPictures(html: string, urlOf: (address: string) => string | undefined): string {
  let out = ''
  let at = 0
  for (const found of picturesIn(html)) {
    const url = urlOf(found.address)
    if (!url) continue
    out += html.slice(at, found.start) + url
    at = found.end
  }
  return out + html.slice(at)
}

/** A comment, or a tag's name and the rest of it, where a quote opens a value only after `=`. One left open runs to the end. */
const TAG = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-z][^\s/>]*)((?:=\s*"[^"]*"?|=\s*'[^']*'?|[^>])*)(?:>|$)/gi
const ALT = /\salt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/i
/** Tags that begin and end on a line of their own. */
const LINES = new Set(['address', 'article', 'aside', 'blockquote', 'br', 'caption', 'center', 'dd', 'div', 'dl', 'dt', 'figcaption', 'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'ol', 'p', 'pre', 'section', 'svg', 'table', 'text', 'title', 'tr', 'ul'])
const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', bull: '•', ndash: '–', mdash: '—', hellip: '…', deg: '°', times: '×', rarr: '→', larr: '←', euro: '€', pound: '£', copy: '©' }

const decoded = (text: string): string => text.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|([a-z]+));/gi, (written, hex?: string, number?: string, name?: string) => {
  if (name) return ENTITIES[name.toLowerCase()] ?? written
  const code = hex ? Number.parseInt(hex, 16) : Number(number)
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : written
})

/** Its words, line by line; a table's cells side by side, and a picture by its `alt`. */
export function cardHtmlText(html: string): string {
  let out = ''
  let at = 0
  const tags = new RegExp(TAG)
  for (let match = tags.exec(html); match; match = tags.exec(html)) {
    out += html.slice(at, match.index)
    at = tags.lastIndex
    const tag = match[2]?.toLowerCase()
    if (!tag) continue
    if (LINES.has(tag)) out += '\n'
    else if (match[1] && (tag === 'td' || tag === 'th')) out += '  '
    else if (tag === 'img') {
      const alt = ALT.exec(match[3]!)
      out += ` ${alt?.[1] ?? alt?.[2] ?? alt?.[3] ?? ''} `
    } else if (!match[1] && (tag === 'style' || tag === 'script')) {
      const close = new RegExp(`</${tag}[^>]*(?:>|$)`, 'gi')
      close.lastIndex = at
      at = tags.lastIndex = close.exec(html) ? close.lastIndex : html.length
    }
  }
  return decoded(out + html.slice(at)).split('\n').map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n')
}
