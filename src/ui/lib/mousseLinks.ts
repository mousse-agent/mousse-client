// `mousse://` thread and bot addresses, read with the desktop's rules (src/shared/threadLink.ts,
// src/shared/botLink.ts) so a link means the same on the phone as in Mousse:
//
// - `mousse://thread/<id>`: a thread on the computer whose text holds the link;
// - `mousse://thread/<node>:<id>`: a thread on another of the person's computers, named by its node id;
// - `mousse://bot/<id>` (also `<node>:<id>`): a bot, as in a mention `[@Name](mousse://bot/<id>)`;
// - `mousse://bot/<id>/message/<message>`: one message in a bot's chat.
//
// Pairing invitations and other `mousse://` addresses are not read here. Reading an address never does
// anything but name a place to go.

const SCHEME = 'mousse://'
const MAX_ADDRESS = 4096
const MAX_ID = 200

export type MousseLink =
  | { kind: 'thread'; href: string; node?: string; id: string }
  | { kind: 'bot'; href: string; node?: string; id: string; message?: string }

const ID = /^[A-Za-z0-9_-]+$/
/** `nod_` and 26 characters of the desktop's id alphabet (src/shared/net/ids.ts): lowercase, no i, l, o or u. */
const NODE_ID = /^nod_[0-9a-hjkmnp-tv-z]{26}$/

function isId(id: string): boolean {
  return id.length >= 1 && id.length <= MAX_ID && ID.test(id)
}

/** `<id>` or `<node>:<id>`, as the desktop's parseQualifiedId reads them. */
function qualified(id: string): { node?: string; id: string } | undefined {
  if (isId(id)) return { id }
  const colon = id.indexOf(':')
  if (colon < 0) return undefined
  const node = id.slice(0, colon)
  const rest = id.slice(colon + 1)
  return NODE_ID.test(node) && isId(rest) ? { node, id: rest } : undefined
}

/** The thread or bot a `mousse://` address names, else undefined. */
export function parseMousseLink(value: string | undefined): MousseLink | undefined {
  const href = value?.trim()
  if (!href || href.length > MAX_ADDRESS || !/^[!-~]+$/.test(href)) return undefined
  if (href.slice(0, SCHEME.length).toLowerCase() !== SCHEME) return undefined
  const rest = href.slice(SCHEME.length)
  const hostEnd = rest.search(/[/?#]/)
  const host = (hostEnd < 0 ? rest : rest.slice(0, hostEnd)).toLowerCase()
  const tail = hostEnd < 0 ? '' : rest.slice(hostEnd)
  if (!tail.startsWith('/')) return undefined
  const path = tail.slice(1).replace(/\/$/, '')
  if (host === 'thread') {
    const target = qualified(path)
    return target ? { kind: 'thread', href: `mousse://thread/${path}`, id: target.id, ...(target.node ? { node: target.node } : {}) } : undefined
  }
  if (host === 'bot') {
    const slash = path.indexOf('/')
    const idPart = slash < 0 ? path : path.slice(0, slash)
    let message: string | undefined
    if (slash >= 0) {
      const after = path.slice(slash + 1)
      if (!after.startsWith('message/')) return undefined
      message = after.slice('message/'.length)
      if (!isId(message)) return undefined
    }
    const target = qualified(idPart)
    if (!target) return undefined
    return {
      kind: 'bot',
      href: message ? `mousse://bot/${idPart}/message/${message}` : `mousse://bot/${idPart}`,
      id: target.id,
      ...(target.node ? { node: target.node } : {}),
      ...(message ? { message } : {}),
    }
  }
  return undefined
}

const ADDRESS_CHAR = /[!-~]/
const STOP_CHARS = new Set(['<', '>', '[', ']', '`', '"', "'", '(', ')'])
const TRAILING = new Set(['.', ',', ';', ':', '!', '?', ')', '*', '~'])

/** How long the bare address starting at `start` is, 0 when none starts there. */
function addressLength(text: string, start: number): number {
  if (text.slice(start, start + SCHEME.length).toLowerCase() !== SCHEME) return 0
  let end = start
  while (end < text.length && end - start <= MAX_ADDRESS && ADDRESS_CHAR.test(text[end]) && !STOP_CHARS.has(text[end])) end++
  while (end > start + SCHEME.length && TRAILING.has(text[end - 1])) end--
  // `mousse://thread/t-ü` is some other text, not a cut-short link.
  if (end < text.length && /[\p{L}\p{N}]/u.test(text[end])) return 0
  if (end - start > MAX_ADDRESS) return 0
  return end - start
}

export type TextPiece = string | { link: MousseLink; text: string }

/**
 * Splits prose into plain text and the bare thread and bot addresses in it. An address counts only where a word
 * starts, so `xmousse://thread/a` stays text.
 */
export function splitBareLinks(text: string): TextPiece[] {
  if (!text.toLowerCase().includes(SCHEME)) return [text]
  const out: TextPiece[] = []
  let plain = ''
  let index = 0
  while (index < text.length) {
    const before = index > 0 ? text[index - 1] : ''
    const startsWord = !before || !/[\p{L}\p{N}_]/u.test(before)
    const length = startsWord ? addressLength(text, index) : 0
    const link = length ? parseMousseLink(text.slice(index, index + length)) : undefined
    if (link) {
      if (plain) out.push(plain)
      plain = ''
      out.push({ link, text: text.slice(index, index + length) })
      index += length
      continue
    }
    plain += text[index]
    index++
  }
  if (plain) out.push(plain)
  return out
}

/** A link's own words worth showing, without a mention's `@` and unless they only repeat the address. */
export function linkLabel(words: string | undefined, link: MousseLink): string | undefined {
  let label = words?.trim()
  if (!label) return undefined
  if (label.length > 1 && label.startsWith('@')) label = label.slice(1)
  const plain = label.replace(/^<|>$/g, '')
  if (!plain || plain.toLowerCase() === link.href.toLowerCase() || parseMousseLink(plain)) return undefined
  return label.length > 120 ? `${label.slice(0, 119)}…` : label
}
