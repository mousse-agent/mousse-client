// A photo sent to a bot goes as its own file: never resized or saved again in another format, so a PNG keeps its
// transparency and a camera JPEG or HEIC stays as it is. Only a JPEG's location is left out, by blanking the GPS
// entries of its EXIF in place; nothing else in the file changes.

/** The part of a picked file this needs: a `File` is one. */
export interface LocatedFile {
  readonly name: string
  readonly size: number
  readonly type?: string
  slice(start: number, end: number): Blob
}

/** Whether a file is a JPEG, by its type or its name. */
export function isJpegFile(file: { name: string; type?: string }): boolean {
  return file.type === 'image/jpeg' || /\.jpe?g$/i.test(file.name)
}

/**
 * A photo as it goes to a bot: its own bytes, never drawn again or resized. A JPEG's GPS entries are blanked in a copy
 * (an edit of its EXIF alone: the picture, its size and its orientation stay byte for byte); any other file, or a JPEG
 * with no location, goes exactly as it is.
 */
export async function withoutLocation<T extends LocatedFile>(file: T, read: (part: Blob) => Promise<Uint8Array>): Promise<T | File> {
  if (!isJpegFile(file)) return file
  const bytes = await read(file.slice(0, file.size))
  const scrubbed = stripJpegLocation(bytes)
  return scrubbed ? new File([scrubbed as Uint8Array<ArrayBuffer>], file.name, { type: 'image/jpeg' }) : file
}

const TYPE_BYTES: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 }
const GPS_POINTER = 0x8825

/**
 * Blanks the GPS entries of a JPEG's EXIF (APP1) in a copy: the GPS directory's entries and values are zeroed and its
 * count set to 0, and the pointer to it zeroed, so no reader finds a location. Everything else stays byte for byte, so
 * the orientation and the picture are unchanged. Undefined when there is no location to remove or the EXIF is unreadable.
 * `inPlace`: blank them in `input` itself (bytes the caller just read and owns), with no copy.
 */
export function stripJpegLocation(input: Uint8Array, inPlace = false): Uint8Array | undefined {
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) return undefined
  let at = 2
  for (;;) {
    const segment = segmentAt(input, at)
    if (segment === 'stop' || 'more' in segment) return undefined
    if (isExif(input, segment)) {
      const out = inPlace ? input : input.slice()
      return blankGps(out, segment.at + 10, segment.end) ? out : undefined
    }
    at = segment.end
  }
}

/**
 * How much of a file's metadata is read at once while looking for its EXIF: more than the longest segment (its 2-byte
 * marker and a length of up to 65535), so a window started at a segment always holds it whole.
 */
const SCAN_WINDOW_BYTES = 256 * 1024

/**
 * Where a JPEG's location is, as the byte ranges of the file to set to zero (`[start, end)`), wherever its EXIF starts:
 * its metadata segments are read a window at a time, so a large file is never read whole. Empty when there is no
 * location. A send blanks these ranges in every piece it reads, for its digest and its upload alike.
 */
export async function jpegLocationRanges(file: LocatedFile, read: (part: Blob) => Promise<Uint8Array>): Promise<Array<[number, number]>> {
  if (!isJpegFile(file) || file.size < 4) return []
  let base = 0
  let window = await read(file.slice(0, Math.min(file.size, SCAN_WINDOW_BYTES)))
  if (window[0] !== 0xff || window[1] !== 0xd8) return []
  let at = 2
  for (;;) {
    const segment = segmentAt(window, at - base)
    if (segment === 'stop') return []
    if ('more' in segment) {
      // It runs past what was read: read on from where it stands (past any fill bytes), so every read moves forward,
      // unless that is where this window started or the window already reached the end of the file.
      const from = base + segment.more
      if (from === base || base + window.length >= file.size) return []
      at = base = from
      window = await read(file.slice(from, Math.min(file.size, from + SCAN_WINDOW_BYTES)))
      continue
    }
    if (isExif(window, segment)) {
      const original = window.subarray(segment.at, segment.end)
      const blanked = original.slice()
      if (!blankGps(blanked, 10, blanked.length)) return []
      return changedRanges(original, blanked, base + segment.at)
    }
    at = base + segment.end
  }
}

/** The runs of bytes that differ between `before` and `after`, as ranges offset by `offset`. */
function changedRanges(before: Uint8Array, after: Uint8Array, offset: number): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  for (let index = 0; index < before.length; index++) {
    if (before[index] === after[index]) continue
    const last = ranges.at(-1)
    if (last && last[1] === offset + index) last[1]++
    else ranges.push([offset + index, offset + index + 1])
  }
  return ranges
}

interface Segment {
  marker: number
  /** Where its marker's FF is, after any fill bytes. */
  at: number
  /** Just past its last byte: where the next one starts. */
  end: number
}

/**
 * The metadata segment at `at` in `bytes`: 'stop' at the image data (start of scan, end of image) or bytes that are not
 * a segment; `more` when it runs past the end of `bytes`, with where it stands after any fill bytes.
 */
function segmentAt(bytes: Uint8Array, at: number): Segment | 'stop' | { more: number } {
  if (at + 4 > bytes.length) return { more: at }
  if (bytes[at] !== 0xff) return 'stop'
  // Fill bytes (FF) may come before a marker: skip them, so `at + 1` is the marker's code.
  while (at + 1 < bytes.length && bytes[at + 1] === 0xff) at++
  if (at + 4 > bytes.length) return { more: at }
  const marker = bytes[at + 1]!
  // Start of scan or end of image: no more metadata segments.
  if (marker === 0xda || marker === 0xd9) return 'stop'
  const length = (bytes[at + 2]! << 8) | bytes[at + 3]!
  if (length < 2) return 'stop'
  if (at + 2 + length > bytes.length) return { more: at }
  return { marker, at, end: at + 2 + length }
}

/** Whether a segment is EXIF: APP1 starting `Exif\0\0`, then its TIFF block (10 bytes after the marker). */
function isExif(bytes: Uint8Array, segment: Segment): boolean {
  const start = segment.at + 4
  return segment.marker === 0xe1 && segment.end - segment.at >= 18 && String.fromCharCode(...bytes.subarray(start, start + 4)) === 'Exif' && bytes[start + 4] === 0 && bytes[start + 5] === 0
}

/** Blanks the GPS directory of the TIFF block at `tiff` (up to `end`) in place; whether there was one. */
function blankGps(bytes: Uint8Array, tiff: number, end: number): boolean {
  const order = String.fromCharCode(bytes[tiff]!, bytes[tiff + 1]!)
  if (order !== 'II' && order !== 'MM') return false
  const little = order === 'II'
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u16 = (offset: number) => view.getUint16(offset, little)
  const u32 = (offset: number) => view.getUint32(offset, little)
  const inside = (offset: number, size: number) => offset >= tiff && offset + size <= end
  const ifd0 = tiff + u32(tiff + 4)
  if (!inside(ifd0, 2)) return false
  const count = u16(ifd0)
  if (!inside(ifd0 + 2, count * 12)) return false
  for (let index = 0; index < count; index++) {
    const entry = ifd0 + 2 + index * 12
    if (u16(entry) !== GPS_POINTER) continue
    const gps = tiff + u32(entry + 8)
    if (inside(gps, 2)) {
      const entries = u16(gps)
      if (inside(gps + 2, entries * 12)) {
        for (let item = 0; item < entries; item++) {
          const field = gps + 2 + item * 12
          const size = (TYPE_BYTES[u16(field + 2)] ?? 0) * u32(field + 4)
          if (size > 4) {
            const value = tiff + u32(field + 8)
            if (inside(value, size)) bytes.fill(0, value, value + size)
          }
        }
        bytes.fill(0, gps + 2, gps + 2 + entries * 12)
      }
      // An empty GPS directory: the pointer still leads to a valid one, with nothing in it.
      view.setUint16(gps, 0, little)
    }
    return true
  }
  return false
}
