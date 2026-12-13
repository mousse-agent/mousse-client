import { describe, expect, it } from 'vitest'
import { isShrinkablePhoto, shrinkPhoto, stripJpegLocation } from '../../src/ui/lib/photoShrink'

/**
 * A JPEG with an EXIF block (little-endian): IFD0 holds Orientation (6) and a pointer to a GPS directory with
 * GPSLatitudeRef 'N' (inline) and GPSLatitude (three rationals, stored out of line).
 */
function jpegWithGps(): { bytes: Uint8Array<ArrayBuffer>; latitudeAt: number; orientationAt: number } {
  const tiff: number[] = []
  const u16 = (value: number) => tiff.push(value & 0xff, (value >> 8) & 0xff)
  const u32 = (value: number) => tiff.push(value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff)
  tiff.push(0x49, 0x49) // II
  u16(42)
  u32(8) // IFD0 at 8
  // IFD0: 2 entries.
  u16(2)
  u16(0x0112); u16(3); u32(1); u16(6); u16(0) // Orientation = 6
  const orientationAt = tiff.length - 4
  u16(0x8825); u16(4); u32(1); u32(38) // GPS IFD at 38
  u32(0) // next IFD
  // GPS IFD at 38: 2 entries.
  u16(2)
  u16(0x0001); u16(2); u32(2); tiff.push(0x4e, 0, 0, 0) // GPSLatitudeRef 'N'
  u16(0x0002); u16(5); u32(3); u32(68) // GPSLatitude at 68
  u32(0)
  // Latitude at 68: 3 rationals.
  for (const value of [52, 1, 31, 1, 7, 1]) u32(value)
  const exif = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff]
  const length = exif.length + 2
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, length >> 8, length & 0xff, ...exif, 0xff, 0xda, 0, 2, 0xff, 0xd9])
  const tiffAt = 4 + 2 + 6
  return { bytes, latitudeAt: tiffAt + 68, orientationAt: tiffAt + orientationAt }
}

describe('photos sent to a bot', () => {
  it('blanks the location of a full-size JPEG and keeps its orientation', () => {
    const { bytes, latitudeAt, orientationAt } = jpegWithGps()
    expect(bytes[latitudeAt]).toBe(52)
    const out = stripJpegLocation(bytes)!
    expect(out).toBeDefined()
    expect(out.length).toBe(bytes.length)
    // The latitude and its reference are gone; the GPS directory is empty.
    expect([...out.subarray(latitudeAt, latitudeAt + 24)].every((byte) => byte === 0)).toBe(true)
    expect(String.fromCharCode(...out).includes('N\0\0\0')).toBe(false)
    expect(out[4 + 2 + 6 + 38]).toBe(0)
    // The orientation stays, so the photo still shows upright.
    expect(out[orientationAt]).toBe(6)
    // The input is left alone.
    expect(bytes[latitudeAt]).toBe(52)
  })

  it('leaves a JPEG without a location alone', () => {
    expect(stripJpegLocation(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2, 0xff, 0xd9]))).toBeUndefined()
    expect(stripJpegLocation(new Uint8Array([1, 2, 3]))).toBeUndefined()
  })

  it('sends a small picture as it is, a JPEG without its location', async () => {
    const { bytes, latitudeAt } = jpegWithGps()
    const sent = await shrinkPhoto(new File([bytes], 'small.jpg', { type: 'image/jpeg' }))
    expect(sent.name).toBe('small.jpg')
    expect(new Uint8Array(await sent.arrayBuffer())[latitudeAt]).toBe(0)
    const gif = new File([new Uint8Array([71, 73, 70])], 'cat.gif', { type: 'image/gif' })
    expect(await shrinkPhoto(gif)).toBe(gif)
  })

  it('makes photos smaller but never GIFs or SVGs', () => {
    expect(isShrinkablePhoto({ type: 'image/jpeg' })).toBe(true)
    expect(isShrinkablePhoto({ type: 'image/png' })).toBe(true)
    expect(isShrinkablePhoto({ type: 'image/heic' })).toBe(true)
    expect(isShrinkablePhoto({ type: 'image/gif' })).toBe(false)
    expect(isShrinkablePhoto({ type: 'image/svg+xml' })).toBe(false)
    expect(isShrinkablePhoto({ type: 'application/pdf' })).toBe(false)
  })
})
