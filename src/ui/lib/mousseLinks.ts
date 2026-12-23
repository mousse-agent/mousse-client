// `mousse://` thread and bot addresses, read with the desktop's rules (src/shared/threadLink.ts,
// src/shared/botLink.ts) so a link means the same on the phone as in Mousse:
//
// - `mousse://thread/<id>`: a thread on the computer whose text holds the link;
// - `mousse://thread/<node>:<id>`: a thread on another of the person's computers, named by its node id;
// - `mousse://thread/cmp_<26>:<id>`: a thread on the computer with that computer id (an absolute reference, the
//   same on every device; `src/net/ref.ts`);
// - `mousse://bot/<id>` (also `<node>:<id>`): a bot, as in a mention `[@Name](mousse://bot/<id>)`;
// - `mousse://bot/<id>/message/<message>`: one message in a bot's chat.
//
// Pairing invitations and other `mousse://` addresses are not read here. Reading an address never does
// anything but name a place to go.

import { parseRef } from '../../net/ref'

const SCHEME = 'mousse://'
const MAX_ADDRESS = 4096
const MAX_ID = 200

export type MousseLink =
  | { kind: 'thread'; href: string; node?: string; computer?: string; id: string }
  | { kind: 'bot'; href: string; node?: string; computer?: string; id: string; message?: string }

const ID = /^[A-Za-z0-9_-]+$/
/** `nod_` and 26 characters of the desktop's id alphabet (src/shared/net/ids.ts): lowercase, no i, l, o or u. */
const NODE_ID = /^nod_[0-9a-hjkmnp-tv-z]{26}$/

function isId(id: string): boolean {
  return id.length >= 1 && id.length <= MAX_ID && ID.test(id)
}

/** `<id>`, `<node>:<id>` as the desktop's parseQualifiedId reads them, or a reference `cmp_<26>:<id>`. */
function qualified(id: string): { node?: string; computer?: string; id: string } | undefined {
  if (isId(id)) return { id }
  const ref = parseRef(id)
  if (ref) return { computer: ref.computer, id: ref.id }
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
    return target ? { kind: 'thread', href: `mousse://thread/${path}`, id: target.id, ...(target.node ? { node: target.node } : {}), ...(target.computer ? { computer: target.computer } : {}) } : undefined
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
      ...(target.computer ? { computer: target.computer } : {}),
      ...(message ? { message } : {}),
    }
  }
  return undefined
}

/**
 * The link to a thread by its id, `<id>` or `<node>:<id>`. `computer`: the id its computer has on every device, which
 * places the thread even when nothing here knows that node.
 */
export function threadLink(threadId: string, computer?: string): MousseLink | undefined {
  const link = parseMousseLink(`mousse://thread/${threadId}`)
  const placed = link?.node && computer ? parseMousseLink(`mousse://thread/${computer}:${link.id}`) : undefined
  return placed?.computer ? { ...placed, node: link!.node } : link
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

/** Letters, digits and `_`: an address right after one is part of a word, not a link. */
export const WORD_CHAR = /[\p{L}\p{N}_]/u

/**
 * How many characters at `start` are a bare thread or bot address, 0 when none is. The caller checks that a word
 * starts there.
 */
export function bareLinkLength(text: string, start = 0): number {
  const length = addressLength(text, start)
  return length && parseMousseLink(text.slice(start, start + length)) ? length : 0
}

/** Where the first bare address that starts a word begins in `text`, else -1. */
export function bareLinkStart(text: string, before = ''): number {
  const lower = text.toLowerCase()
  for (let at = lower.indexOf(SCHEME); at >= 0; at = lower.indexOf(SCHEME, at + 1)) {
    const previous = at > 0 ? text[at - 1] : before
    if ((!previous || !WORD_CHAR.test(previous)) && bareLinkLength(text, at)) return at
  }
  return -1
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
