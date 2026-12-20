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

/** The WebView's own decoder and canvas. */
export const browserPictureTools: PictureTools = {
  // Decoded the way it is meant to be seen (a photo's EXIF orientation applied).
  decode: (file) => createImageBitmap(file, { imageOrientation: 'from-image' }),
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
