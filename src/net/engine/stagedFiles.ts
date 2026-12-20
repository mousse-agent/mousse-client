// Picked files as values of a send (`routed.send.open`, `bots.send.open`), read from the phone's storage a piece at a
// time: once for their digest, then again from where the computer stands while they go up. A file is never read
// whole or turned into base64 at once, so a 2 GB video costs a few megabytes of memory, not gigabytes.
import { utf8 } from '../bytes'
import { sha256Hasher } from '../crypto'
import { checkCancelled } from '../errors'
import type { StagedValue } from './routedSession'

/** How much of a file is read at once. A multiple of 3, so each piece's base64 joins the next with no padding. */
export const FILE_PIECE_BYTES = 3 * 512 * 1024

/** The part of a picked file a send needs: a `File` is one. */
export interface PieceSource {
  readonly size: number
  slice(start: number, end: number): Blob
}

/** A piece's bytes; `FileReader` where a WebView's `Blob` has no `arrayBuffer` (older Android and iOS). */
export async function blobBytes(part: Blob): Promise<Uint8Array> {
  if (typeof part.arrayBuffer === 'function') return new Uint8Array(await part.arrayBuffer())
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'))
    reader.readAsArrayBuffer(part)
  })
}

export interface FilePieceOptions {
  signal?: AbortSignal
  /** The error when the file is no longer what was picked (shorter, gone). */
  changed: () => Error
  /**
   * Byte ranges of the file (`[start, end)`) set to zero in every piece that holds them, before it is hashed or sent (a
   * JPEG's location, `jpegLocationRanges`): the same edit on every read, so the digest and the bytes sent always agree,
   * wherever in the file the ranges fall.
   */
  blank?: ReadonlyArray<readonly [number, number]>
}

/**
 * The file's bytes from `from` on, a piece at a time, with the `blank` ranges zeroed in each. Pieces start at whole
 * multiples of `FILE_PIECE_BYTES`, so a resumed send that starts inside a piece reads that piece whole, as before.
 */
async function* filePieces(file: PieceSource, from: number, options: FilePieceOptions): AsyncGenerator<Uint8Array> {
  let at = Math.floor(from / FILE_PIECE_BYTES) * FILE_PIECE_BYTES
  while (at < file.size) {
    checkCancelled(options.signal)
    const end = Math.min(file.size, at + FILE_PIECE_BYTES)
    let bytes: Uint8Array
    try {
      bytes = await blobBytes(file.slice(at, end))
    } catch {
      throw options.changed()
    }
    checkCancelled(options.signal)
    if (bytes.byteLength !== end - at) throw options.changed()
    for (const [start, stop] of options.blank ?? []) {
      if (start < end && stop > at) bytes.fill(0, Math.max(start, at) - at, Math.min(stop, end) - at)
    }
    yield at < from ? bytes.subarray(from - at) : bytes
    at = end
  }
}

const hexOf = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

/**
 * How much of a piece is hashed before the page gets a turn. A whole piece took about 70 ms on an emulator with a 4x
 * CPU slowdown, a held frame each time; this much takes about 12 ms there.
 */
export const HASH_STEP_BYTES = 256 * 1024

/**
 * Lets the page run (draw a frame, take a tap) before going on. A message to itself, not a timer: the app's timers wait
 * while it is in the background, and a send goes on there.
 */
export function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel()
    channel.port1.onmessage = () => {
      channel.port1.close()
      resolve()
    }
    channel.port2.postMessage(null)
  })
}

/** The `blb_` digest of the bytes `pieces` yields, hashed as they come, a step at a time. */
async function hashOf(pieces: AsyncIterable<Uint8Array>): Promise<string> {
  const hash = sha256Hasher()
  for await (const piece of pieces) {
    for (let at = 0; at < piece.byteLength; at += HASH_STEP_BYTES) {
      if (at) await nextTask()
      hash.update(piece.subarray(at, at + HASH_STEP_BYTES))
    }
  }
  return `blb_${hexOf(hash.digest())}`
}

/** Digests read so far, by file and the edit made to it: a send tried again does not read a large file twice more. */
const digests = new WeakMap<object, Map<string, string | { signal?: AbortSignal; reading: Promise<string> }>>()

/** The `blb_` digest of what `pieces` yields, read once and kept for `file` under `variant`. */
function digestOf(file: object, variant: string, pieces: () => AsyncIterable<Uint8Array>, signal?: AbortSignal): Promise<string> {
  let kept = digests.get(file)
  if (!kept) digests.set(file, (kept = new Map()))
  const known = kept.get(variant)
  if (typeof known === 'string') return Promise.resolve(known)
  if (known && known.signal === signal) return known.reading
  const reading = hashOf(pieces())
  const entry = { signal, reading }
  kept.set(variant, entry)
  void reading.then(
    (digest) => { if (kept.get(variant) === entry) kept.set(variant, digest) },
    () => { if (kept.get(variant) === entry) kept.delete(variant) },
  )
  return reading
}

/**
 * A file as one raw value of a send: its size, its digest (read once, a piece at a time) and its bytes from any offset,
 * read from the phone's storage only while they go up. `variant` names the edit `blank` makes, for the kept digest.
 */
export async function stagedFileOf(file: PieceSource, options: FilePieceOptions & { variant?: string }): Promise<StagedValue> {
  const blob = await digestOf(file, options.variant ?? 'raw', () => filePieces(file, 0, options), options.signal)
  return { size: file.size, blob, chunks: (from) => filePieces(file, from, options) }
}

const ALPHABET = utf8('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/')
const PAD = 0x3d

/** Base64 of `bytes` as ASCII bytes, straight into a byte array (no string of the whole piece). */
export function base64Bytes(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(Math.ceil(bytes.length / 3) * 4)
  let o = 0
  let i = 0
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!
    out[o++] = ALPHABET[n >>> 18]!
    out[o++] = ALPHABET[(n >>> 12) & 63]!
    out[o++] = ALPHABET[(n >>> 6) & 63]!
    out[o++] = ALPHABET[n & 63]!
  }
  const left = bytes.length - i
  if (left === 1) {
    const n = bytes[i]! << 16
    out[o++] = ALPHABET[n >>> 18]!
    out[o++] = ALPHABET[(n >>> 12) & 63]!
    out[o++] = PAD
    out[o++] = PAD
  } else if (left === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8)
    out[o++] = ALPHABET[n >>> 18]!
    out[o++] = ALPHABET[(n >>> 12) & 63]!
    out[o++] = ALPHABET[(n >>> 6) & 63]!
    out[o++] = PAD
  }
  return out
}

/** The base64 of a file's bytes from character `from` on, a piece of the file at a time. */
async function* base64Pieces(file: PieceSource, from: number, options: FilePieceOptions): AsyncGenerator<Uint8Array> {
  // Each piece is a whole multiple of 3 bytes: its base64 starts at character `start / 3 * 4` and has no padding.
  const byteFrom = Math.floor(Math.floor(from / 4) * 3 / FILE_PIECE_BYTES) * FILE_PIECE_BYTES
  let at = byteFrom
  for await (const piece of filePieces(file, byteFrom, options)) {
    const text = base64Bytes(piece)
    const start = (at / 3) * 4
    yield start < from ? text.subarray(from - start) : text
    at += piece.byteLength
  }
}

/** A file of a message as the older thread send carries it, with the name it goes by. */
export interface NamedFile {
  readonly file: PieceSource
  readonly name: string
}

type JsonPart = { text: Uint8Array } | { file: PieceSource; length: number; index: number }

/**
 * A thread message's files as the routed send's `files` value that older computers take (`[{ name, data }]`, each
 * file's bytes as base64 in the value's JSON text), streamed: the JSON text is made a piece at a time as it is hashed
 * and sent, so neither the files nor their base64 are ever in memory whole. Its bytes are the same as
 * `JSON.stringify` of that value.
 */
export async function stagedFilesJsonOf(files: readonly NamedFile[], changed: (index: number) => Error, signal?: AbortSignal): Promise<StagedValue> {
  const parts: JsonPart[] = []
  files.forEach(({ file, name }, index) => {
    parts.push({ text: utf8(`${index ? ',' : '['}{"name":${JSON.stringify(name)},"data":"`) })
    parts.push({ file, length: Math.ceil(file.size / 3) * 4, index })
    parts.push({ text: utf8('"}') })
  })
  parts.push({ text: utf8(files.length ? ']' : '[]') })
  const size = parts.reduce((sum, part) => sum + ('text' in part ? part.text.byteLength : part.length), 0)
  async function* chunks(from: number): AsyncGenerator<Uint8Array> {
    let start = 0
    for (const part of parts) {
      checkCancelled(signal)
      const length = 'text' in part ? part.text.byteLength : part.length
      const end = start + length
      if (end > from) {
        const skip = Math.max(0, from - start)
        if ('text' in part) yield part.text.subarray(skip)
        else yield* base64Pieces(part.file, skip, { changed: () => changed(part.index), signal })
      }
      start = end
    }
  }
  // One file's digest is kept by the file, under its name (a send tried again carries the same file); several files'
  // is read each time, since a digest kept by one of them could not tell the others apart.
  const blob =
    files.length === 1 ? await digestOf(files[0]!.file, `json:${files[0]!.name}`, () => chunks(0), signal) : await hashOf(chunks(0))
  return { size, blob, chunks }
}
