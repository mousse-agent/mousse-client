import { afterEach, describe, expect, it, vi } from 'vitest'
import { avatarSize, browserPictureTools, pictureSize, prepareAvatar, type DecodedPicture, type PictureTools } from '../../src/plus/avatarImage'

function tools(picture: DecodedPicture | Error, type = 'image/webp') {
  const encode = vi.fn(async (_picture: DecodedPicture, width: number, height: number) => new Blob([`${width}x${height}`], { type }))
  const decode = vi.fn(async () => {
    if (picture instanceof Error) throw picture
    return picture
  })
  return { decode, encode } satisfies PictureTools
}

describe('a picture made small before it goes up', () => {
  it('scales the long side to at most 1024 pixels, never up', () => {
    expect(avatarSize(4032, 3024)).toEqual({ width: 1024, height: 768 })
    expect(avatarSize(3024, 4032)).toEqual({ width: 768, height: 1024 })
    expect(avatarSize(8000, 10)).toEqual({ width: 1024, height: 1 })
    expect(avatarSize(640, 480)).toEqual({ width: 640, height: 480 })
  })

  it('sends the re-encoded picture, not the original bytes', async () => {
    const close = vi.fn()
    const camera = tools({ width: 4032, height: 3024, close })
    const original = new Blob([new Uint8Array(12 * 1024 * 1024)], { type: 'image/jpeg' })
    const small = await prepareAvatar(original, camera)
    expect(camera.encode).toHaveBeenCalledWith(expect.anything(), 1024, 768)
    expect(small).not.toBe(original)
    expect(small.type).toBe('image/webp')
    expect(await small.text()).toBe('1024x768')
    expect(close).toHaveBeenCalled()
  })

  it('takes any picture the phone can decode, and refuses only one it can’t', async () => {
    const heic = new Blob(['ftypheic'], { type: 'image/heic' })
    await expect(prepareAvatar(heic, tools({ width: 300, height: 200 }, 'image/jpeg'))).resolves.toHaveProperty('type', 'image/jpeg')
    await expect(prepareAvatar(new Blob(['not a picture']), tools(new Error('decode')))).rejects.toMatchObject({ code: 'avatar_decode' })
    await expect(prepareAvatar(new Blob(['x']), tools({ width: 0, height: 0 }))).rejects.toMatchObject({ code: 'avatar_decode' })
  })
})

/** A PNG's first bytes, with its IHDR size. */
function pngHead(width: number, height: number): Uint8Array<ArrayBuffer> {
  const head = new Uint8Array(33)
  head.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  new DataView(head.buffer).setUint32(16, width)
  new DataView(head.buffer).setUint32(20, height)
  return head
}

/** A JPEG's first bytes: SOI, an EXIF segment of `exif` bytes, then a baseline frame header. */
function jpegHead(width: number, height: number, exif = 100): Uint8Array<ArrayBuffer> {
  const head = new Uint8Array(4 + exif + 13)
  const view = new DataView(head.buffer)
  head.set([0xff, 0xd8, 0xff, 0xe1])
  view.setUint16(4, exif)
  const sof = 4 + exif
  head.set([0xff, 0xc0], sof)
  view.setUint16(sof + 2, 11)
  head[sof + 4] = 8
  view.setUint16(sof + 5, height)
  view.setUint16(sof + 7, width)
  return head
}

/** A WebP's first bytes, for each kind of first chunk. */
function webpHead(kind: 'VP8 ' | 'VP8L' | 'VP8X', width: number, height: number): Uint8Array {
  const head = new Uint8Array(32)
  const ascii = (at: number, text: string) => head.set([...text].map((c) => c.charCodeAt(0)), at)
  ascii(0, 'RIFF')
  ascii(8, 'WEBP')
  ascii(12, kind)
  const view = new DataView(head.buffer)
  if (kind === 'VP8 ') {
    head.set([0x9d, 0x01, 0x2a], 23)
    view.setUint16(26, width, true)
    view.setUint16(28, height, true)
  } else if (kind === 'VP8L') {
    head[20] = 0x2f
    view.setUint32(21, ((width - 1) | ((height - 1) << 14)) >>> 0, true)
  } else {
    view.setUint16(24, (width - 1) & 0xffff, true)
    head[26] = (width - 1) >> 16
    view.setUint16(27, (height - 1) & 0xffff, true)
    head[29] = (height - 1) >> 16
  }
  return head
}

describe('a picture’s size from its header', () => {
  it('reads PNG, JPEG and WebP sizes without decoding', () => {
    expect(pictureSize(pngHead(16384, 12288))).toEqual({ width: 16384, height: 12288 })
    expect(pictureSize(jpegHead(4032, 3024, 60_000))).toEqual({ width: 4032, height: 3024 })
    expect(pictureSize(webpHead('VP8 ', 3000, 2000))).toEqual({ width: 3000, height: 2000 })
    expect(pictureSize(webpHead('VP8L', 5000, 4000))).toEqual({ width: 5000, height: 4000 })
    expect(pictureSize(webpHead('VP8X', 20000, 10000))).toEqual({ width: 20000, height: 10000 })
  })

  it('reads nothing from anything else', () => {
    expect(pictureSize(new TextEncoder().encode('GIF89a'))).toBeUndefined()
    expect(pictureSize(new Uint8Array(0))).toBeUndefined()
    // A JPEG cut off before its frame header.
    expect(pictureSize(jpegHead(4032, 3024, 60_000).subarray(0, 1000))).toBeUndefined()
  })
})

describe('the WebView decoder', () => {
  const bitmap = { width: 1024, height: 768, close() {} }
  afterEach(() => { vi.unstubAllGlobals() })

  it('decodes on a WebView that refuses imageOrientation (before Chrome 112)', async () => {
    const decode = vi.fn(async (_file: Blob, options?: ImageBitmapOptions) => {
      if (options?.imageOrientation !== undefined) throw new TypeError('The provided value \'from-image\' is not a valid enum value')
      return bitmap
    })
    vi.stubGlobal('createImageBitmap', decode)
    await expect(browserPictureTools.decode(new Blob([pngHead(640, 480)]))).resolves.toBe(bitmap)
    expect(decode).toHaveBeenLastCalledWith(expect.any(Blob))
  })

  it('scales a very large photo while decoding it, and a small one not at all', async () => {
    const decode = vi.fn(async () => bitmap)
    vi.stubGlobal('createImageBitmap', decode)
    await browserPictureTools.decode(new Blob([jpegHead(16000, 12000)]))
    expect(decode).toHaveBeenLastCalledWith(expect.any(Blob), { imageOrientation: 'from-image', resizeWidth: 1024, resizeQuality: 'high' })
    await browserPictureTools.decode(new Blob([pngHead(800, 600)]))
    expect(decode).toHaveBeenLastCalledWith(expect.any(Blob), { imageOrientation: 'from-image' })
  })
})
