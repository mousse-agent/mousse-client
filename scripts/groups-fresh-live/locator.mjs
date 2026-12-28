// Spaces locators (mousse-spaces spec/locators.md): the prefix and one canonical CBOR map, base64url. Enough to read a
// Join link back and to change one field of it; the app's own parser stays the judge of what it accepts.
//
// From the desktop's Groups bench at mousse-agent/mousse fca3fa6d51e5f71e2d56e25b9b5b30faf7efb778:
// scripts/groups-bench/cbor.mjs (decodeCbor, encodeCbor) and the locator part of scripts/groups-bench/joint-fresh.mjs.

/** The part of CBOR a locator uses: whole numbers, bytes, text, lists and maps with number keys. */
export function decodeCbor(bytes) {
  let at = 0
  const take = (length) => {
    if (at + length > bytes.length) throw new Error('a record ends too soon')
    return bytes.subarray(at, (at += length))
  }
  const value = () => {
    const [first] = take(1)
    const kind = first >> 5
    const small = first & 31
    if (small > 27) throw new Error('a record has an unknown length')
    const n = small < 24 ? small : Number(BigInt('0x' + Buffer.from(take(2 ** (small - 24))).toString('hex')))
    if (kind === 0) return n
    if (kind === 2) return Buffer.from(take(n))
    if (kind === 3) return new TextDecoder('utf-8', { fatal: true }).decode(take(n))
    if (kind === 4) return Array.from({ length: n }, value)
    if (kind === 5) return new Map(Array.from({ length: n }, () => [value(), value()]))
    throw new Error('a record has an unknown value')
  }
  const result = value()
  if (at !== bytes.length) throw new Error('a record has more after its end')
  return result
}

/** Writes the same part, in the one form its readers take: shortest lengths, a map's keys in rising order. */
export function encodeCbor(value) {
  const head = (kind, n) => {
    if (n < 24) return Buffer.from([(kind << 5) | n])
    const size = n < 2 ** 8 ? 0 : n < 2 ** 16 ? 1 : n < 2 ** 32 ? 2 : 3
    return Buffer.concat([Buffer.from([(kind << 5) | (24 + size)]), Buffer.from(n.toString(16).padStart(2 ** (size + 1), '0'), 'hex')])
  }
  if (Number.isSafeInteger(value) && value >= 0) return head(0, value)
  if (value instanceof Uint8Array) return Buffer.concat([head(2, value.length), value])
  if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)])
  if (Array.isArray(value)) return Buffer.concat([head(4, value.length), ...value.map(encodeCbor)])
  if (value instanceof Map) return Buffer.concat([head(5, value.size), ...[...value].sort(([a], [b]) => a - b).flat().map(encodeCbor)])
  throw new TypeError('not a value a record can hold')
}

export const LOCATOR_PREFIXES = ['mousse://spaces/connect#msc2_', 'mousse://spaces/join#msj2_', 'mousse://spaces/device#msd2_', 'msc2_', 'msj2_', 'msd2_']

export function readLocator(text) {
  const prefix = LOCATOR_PREFIXES.find((one) => text.startsWith(one))
  if (!prefix) throw new Error('not a locator of spec/locators.md')
  const bytes = Buffer.from(text.slice(prefix.length), 'base64url')
  if (bytes.toString('base64url') !== text.slice(prefix.length)) throw new Error('a locator that is not unpadded base64url')
  return { prefix, map: decodeCbor(bytes), bytes }
}
export const writeLocator = (prefix, map) => prefix + encodeCbor(map).toString('base64url')

/** The connection map inside a locator: the setup itself, a standalone invite's field 6, or a device link's field 1. */
export function connectionOf(map) {
  if (map.get(6) === 'creator') return map
  if (map.get(2) === 'standalone') return map.get(6)
  if (map.get(1) instanceof Map) return map.get(1)
  throw new Error('a locator with no connection')
}

/** What a standalone Join link names: its Group, its expiry, and the server's origin and fingerprint (hex). */
export function joinLinkFacts(text) {
  const { prefix, map } = readLocator(text)
  if (map.get(2) !== 'standalone') throw new Error(`not a standalone Join link (${map.get(2)})`)
  const connection = connectionOf(map)
  return { prefix, group: map.get(3).toString('hex'), expires: map.get(5), origin: connection.get(2), fingerprint: connection.get(3).toString('hex'), trust: connection.get(4), purpose: connection.get(6) }
}

/** The same link, naming another server fingerprint: each byte flipped, so never the right one and never all zero. */
export function withWrongFingerprint(text) {
  const { prefix, map } = readLocator(text)
  const connection = connectionOf(map)
  connection.set(3, Buffer.from(connection.get(3).map((byte) => byte ^ 0xff)))
  return writeLocator(prefix, map)
}
