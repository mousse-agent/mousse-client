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
  while (at + 4 <= input.length) {
    if (input[at] !== 0xff) return undefined
    // Fill bytes (FF) may come before a marker: skip them, so `at + 1` is the marker's code.
    while (at + 1 < input.length && input[at + 1] === 0xff) at++
    if (at + 4 > input.length) return undefined
    const marker = input[at + 1]!
    // Start of scan or end of image: no more metadata segments.
    if (marker === 0xda || marker === 0xd9) return undefined
    const length = (input[at + 2]! << 8) | input[at + 3]!
    if (length < 2 || at + 2 + length > input.length) return undefined
    const start = at + 4
    if (marker === 0xe1 && length >= 16 && String.fromCharCode(...input.subarray(start, start + 4)) === 'Exif' && input[start + 4] === 0 && input[start + 5] === 0) {
      const out = inPlace ? input : input.slice()
      return blankGps(out, start + 6, at + 2 + length) ? out : undefined
    }
    at += 2 + length
  }
  return undefined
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
