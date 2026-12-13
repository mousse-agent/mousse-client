// Photos a bot message carries are made smaller on the phone before they go, as chat apps do: a camera photo of
// 4 to 12 MB becomes a JPEG of a few hundred KB, up to 2048 px on its longest side. "Full size" sends the photo as it
// is. Either way the photo's location is left out: a smaller copy is drawn anew and carries no metadata at all, and a
// full-size JPEG keeps its other metadata (its orientation among them) with the GPS entries blanked.

/** Longest side of a photo sent at the normal size. */
export const PHOTO_MAX_SIDE = 2048
/** JPEG quality of a photo sent at the normal size. */
export const PHOTO_QUALITY = 0.82
/** A picture this small that needs no scaling goes as it is (a screenshot, a sticker): drawing it again saves little. */
const KEEP_BELOW_BYTES = 400 * 1024
const DECODE_TIMEOUT_MS = 8000

/** Picture types drawn smaller. GIFs (maybe animated) and SVGs always go as they are. */
const SHRINKABLE = /^image\/(jpeg|png|webp|bmp|heic|heif)$/

/** Whether a picked file is a photo a bot message sends smaller (or at full size, without its location). */
export function isShrinkablePhoto(file: Pick<File, 'type'>): boolean {
  return SHRINKABLE.test(file.type)
}

interface Drawn { width: number; height: number; draw(context: CanvasRenderingContext2D, width: number, height: number): void; close(): void }

/** Decodes a picture upright (its EXIF orientation applied); undefined when this platform cannot. */
async function decode(file: Blob): Promise<Drawn | undefined> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
      return { width: bitmap.width, height: bitmap.height, draw: (context, width, height) => context.drawImage(bitmap, 0, 0, width, height), close: () => bitmap.close() }
    } catch {
      /* Fall back to an image element below. */
    }
  }
  if (typeof Image === 'undefined' || typeof URL.createObjectURL !== 'function') return undefined
  const url = URL.createObjectURL(file)
  const image = new Image()
  // A picture this platform never finishes reading goes as it is, rather than holding the message.
  const loaded = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), DECODE_TIMEOUT_MS)
    image.onload = () => { clearTimeout(timer); resolve(true) }
    image.onerror = () => { clearTimeout(timer); resolve(false) }
    image.src = url
  })
  if (!loaded || !image.naturalWidth || !image.naturalHeight) {
    URL.revokeObjectURL(url)
    return undefined
  }
  // An image element is drawn upright too (`image-orientation: from-image` is the default).
  return { width: image.naturalWidth, height: image.naturalHeight, draw: (context, width, height) => context.drawImage(image, 0, 0, width, height), close: () => URL.revokeObjectURL(url) }
}

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob | undefined> {
  return new Promise((resolve) => {
    if (typeof canvas.toBlob !== 'function') { resolve(undefined); return }
    canvas.toBlob((blob) => resolve(blob ?? undefined), 'image/jpeg', quality)
  })
}

function jpegName(name: string): string {
  const base = (name || 'photo').replace(/\.[^./]*$/, '')
  return `${base || 'photo'}.jpg`
}

/**
 * A photo as it goes to a bot at the normal size: drawn again as a JPEG no larger than PHOTO_MAX_SIDE, without its
 * metadata. A picture already under 400 KB, or one this phone cannot draw, goes as it is (a JPEG without its
 * location). The smaller one is used only when it really is smaller.
 */
export async function shrinkPhoto(file: File): Promise<File> {
  if (!SHRINKABLE.test(file.type)) return file
  // A picture this small gains little from being drawn again (a screenshot, a sticker).
  if (file.size <= KEEP_BELOW_BYTES) return withoutLocation(file)
  const drawn = await decode(file)
  if (!drawn) return withoutLocation(file)
  try {
    const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(drawn.width, drawn.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(drawn.width * scale))
    canvas.height = Math.max(1, Math.round(drawn.height * scale))
    const context = canvas.getContext('2d')
    if (!context) return withoutLocation(file)
    // A picture with transparency goes on white, as JPEG has none.
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    drawn.draw(context, canvas.width, canvas.height)
    const blob = await toJpeg(canvas, PHOTO_QUALITY)
    canvas.width = canvas.height = 0
    if (!blob || blob.type !== 'image/jpeg' || blob.size >= file.size) return withoutLocation(file)
    return new File([blob], jpegName(file.name), { type: 'image/jpeg', lastModified: file.lastModified })
  } finally {
    drawn.close()
  }
}

/** A photo sent at full size: as it is, a JPEG with its GPS entries blanked. */
export async function fullSizePhoto(file: File): Promise<File> {
  return withoutLocation(file)
}

async function withoutLocation(file: File): Promise<File> {
  if (file.type !== 'image/jpeg') return file
  const bytes = new Uint8Array(await file.arrayBuffer())
  const scrubbed = stripJpegLocation(bytes)
  return scrubbed ? new File([scrubbed], file.name, { type: file.type, lastModified: file.lastModified }) : file
}

const TYPE_BYTES: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 }
const GPS_POINTER = 0x8825

/**
 * Blanks the GPS entries of a JPEG's EXIF (APP1) in a copy: the GPS directory's entries and values are zeroed and its
 * count set to 0, and the pointer to it zeroed, so no reader finds a location. Everything else stays byte for byte, so
 * the orientation and the picture are unchanged. Undefined when there is no location to remove or the EXIF is unreadable.
 */
export function stripJpegLocation(input: Uint8Array): Uint8Array<ArrayBuffer> | undefined {
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) return undefined
  let at = 2
  while (at + 4 <= input.length) {
    if (input[at] !== 0xff) return undefined
    const marker = input[at + 1]!
    // Start of scan or end of image: no more metadata segments.
    if (marker === 0xda || marker === 0xd9) return undefined
    const length = (input[at + 2]! << 8) | input[at + 3]!
    if (length < 2 || at + 2 + length > input.length) return undefined
    const start = at + 4
    if (marker === 0xe1 && length >= 16 && String.fromCharCode(...input.subarray(start, start + 4)) === 'Exif' && input[start + 4] === 0 && input[start + 5] === 0) {
      const out = input.slice()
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
