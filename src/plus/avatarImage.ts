// A photo picked for the Mousse ID picture, made small on the phone before it goes up. Plus keeps only a 256×256
// square and asks apps to send at most about 1024 pixels on the long side as JPEG or WebP (mousse-plus
// docs/profile-api.md, "Apps should downscale before uploading"), which stays inside its size and memory caps: a
// camera photo sent whole would be refused, or go up in full, and either way count toward the 10 uploads an hour.

/** The long side of the picture the app sends, in pixels. */
export const AVATAR_MAX_SIDE = 1024
/** The encoder quality the picture is sent at. */
export const AVATAR_QUALITY = 0.9

/** A decoded picture: its size in pixels, and what the encoder draws. */
export interface DecodedPicture {
  width: number
  height: number
  close?(): void
}

/** How the app decodes and re-encodes a picture; the browser's by default, a stand-in in tests. */
export interface PictureTools {
  decode(file: Blob): Promise<DecodedPicture>
  encode(picture: DecodedPicture, width: number, height: number): Promise<Blob>
}

/** `width`×`height` scaled to at most `max` on the long side, never up. */
export function avatarSize(width: number, height: number, max = AVATAR_MAX_SIDE): { width: number; height: number } {
  const long = Math.max(width, height)
  if (long <= max) return { width, height }
  const scale = max / long
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

function unusable(code: 'avatar_decode' | 'avatar_type', message: string): Error {
  return Object.assign(new Error(message), { code })
}

/**
 * `file` decoded on the phone, scaled to at most `AVATAR_MAX_SIDE` on the long side and encoded again (WebP, or JPEG
 * where the WebView can't write WebP). Any picture the phone can decode will do; one it can't rejects as
 * `avatar_decode`.
 */
export async function prepareAvatar(file: Blob, tools: PictureTools = browserPictureTools): Promise<Blob> {
  let picture: DecodedPicture
  try {
    picture = await tools.decode(file)
  } catch {
    throw unusable('avatar_decode', 'The picture could not be decoded')
  }
  try {
    if (!(picture.width > 0 && picture.height > 0)) throw unusable('avatar_decode', 'The picture has no pixels')
    const { width, height } = avatarSize(picture.width, picture.height)
    const encoded = await tools.encode(picture, width, height).catch(() => undefined)
    if (!encoded || (encoded.type !== 'image/webp' && encoded.type !== 'image/jpeg')) {
      throw unusable('avatar_type', 'The picture could not be encoded')
    }
    return encoded
  } finally {
    picture.close?.()
  }
}

function canvasBlob(canvas: HTMLCanvasElement, type: string): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, AVATAR_QUALITY))
}

/** How much of a file `pictureSize` reads: past a JPEG's EXIF and colour profile to its frame header. */
export const PICTURE_HEAD_BYTES = 256 * 1024

/**
 * A PNG's, JPEG's or WebP's size in pixels, read from its header (`head`, the file's first bytes) without decoding
 * it; undefined for anything else or a header it can't find. A JPEG's EXIF rotation is not applied.
 */
export function pictureSize(head: Uint8Array): { width: number; height: number } | undefined {
  const at = (i: number) => head[i] ?? 0
  const be16 = (i: number) => (at(i) << 8) | at(i + 1)
  const le16 = (i: number) => at(i) | (at(i + 1) << 8)
  const le24 = (i: number) => at(i) | (at(i + 1) << 8) | (at(i + 2) << 16)
  const ascii = (i: number, text: string) => [...text].every((c, k) => at(i + k) === c.charCodeAt(0))
  const found = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : undefined)
  // PNG: the IHDR chunk comes first.
  if (at(0) === 0x89 && ascii(1, 'PNG') && ascii(12, 'IHDR')) {
    return found(((at(16) << 24) >>> 0) + (at(17) << 16) + (at(18) << 8) + at(19), ((at(20) << 24) >>> 0) + (at(21) << 16) + (at(22) << 8) + at(23))
  }
  // WebP: the first chunk is the frame (VP8, VP8L) or the extended header with the canvas size (VP8X).
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) {
    if (ascii(12, 'VP8 ') && at(23) === 0x9d && at(24) === 0x01 && at(25) === 0x2a) return found(le16(26) & 0x3fff, le16(28) & 0x3fff)
    if (ascii(12, 'VP8L') && at(20) === 0x2f) {
      const bits = (at(21) | (at(22) << 8) | (at(23) << 16) | (at(24) << 24)) >>> 0
      return found((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1)
    }
    if (ascii(12, 'VP8X')) return found(le24(24) + 1, le24(27) + 1)
    return undefined
  }
  // JPEG: walk the segments to the frame header (SOFn), which holds the height and width.
  if (at(0) !== 0xff || at(1) !== 0xd8) return undefined
  let i = 2
  while (i + 3 < head.length) {
    if (at(i) !== 0xff) return undefined
    const marker = at(i + 1)
    if (marker === 0xff) { i++; continue }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue }
    if (marker === 0xda || marker === 0xd9) return undefined
    const sof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (sof) return i + 8 < head.length ? found(be16(i + 7), be16(i + 5)) : undefined
    i += 2 + be16(i + 2)
  }
  return undefined
}

/**
 * Decodes `file` the way it is meant to be seen (a photo's EXIF rotation applied), scaled while it is decoded when its
 * header tells its size, so a very large photo never sits in memory at full size. Only the width is asked for, so the
 * height follows the picture's own proportions whichever way it is turned; `prepareAvatar` scales the rest.
 */
async function decodePicture(file: Blob): Promise<ImageBitmap> {
  const size = pictureSize(new Uint8Array(await file.slice(0, PICTURE_HEAD_BYTES).arrayBuffer()))
  const resize: ImageBitmapOptions = size && Math.max(size.width, size.height) > AVATAR_MAX_SIDE
    ? { resizeWidth: avatarSize(size.width, size.height).width, resizeQuality: 'high' }
    : {}
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image', ...resize })
  } catch {
    // A WebView before Chrome 112 refuses `from-image` (it applies the rotation anyway): ask without it, then plainly.
  }
  if (resize.resizeWidth) {
    try {
      return await createImageBitmap(file, resize)
    } catch {
      /* Plainly, below. */
    }
  }
  return createImageBitmap(file)
}

/** The WebView's own decoder and canvas. */
export const browserPictureTools: PictureTools = {
  decode: decodePicture,
  async encode(picture, width, height) {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('No canvas')
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    context.drawImage(picture as ImageBitmap, 0, 0, width, height)
    // WebP keeps a transparent picture transparent; a WebView that can't write it hands back a PNG instead.
    const webp = await canvasBlob(canvas, 'image/webp')
    if (webp?.type === 'image/webp') return webp
    const jpeg = await canvasBlob(canvas, 'image/jpeg')
    if (!jpeg) throw new Error('No JPEG')
    return jpeg
  },
}
