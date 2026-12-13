import { describe, expect, it } from 'vitest'
import { stripJpegLocation, withoutLocation } from '../../src/connection/photoLocation'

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

const read = async (part: Blob) => new Uint8Array(await part.arrayBuffer())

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

  it('finds the location after fill bytes before a marker', () => {
    const { bytes, latitudeAt } = jpegWithGps()
    // One FF fill byte before APP1: everything after it moves by one.
    const padded = new Uint8Array([0xff, 0xd8, 0xff, ...bytes.subarray(2)])
    expect(padded[latitudeAt + 1]).toBe(52)
    const out = stripJpegLocation(padded)!
    expect(out).toBeDefined()
    expect([...out.subarray(latitudeAt + 1, latitudeAt + 25)].every((byte) => byte === 0)).toBe(true)
  })

  it('leaves a JPEG without a location alone', () => {
    expect(stripJpegLocation(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2, 0xff, 0xd9]))).toBeUndefined()
    expect(stripJpegLocation(new Uint8Array([1, 2, 3]))).toBeUndefined()
  })

  it('sends a photo as its own bytes: a JPEG without its location, anything else untouched', async () => {
    const { bytes, latitudeAt } = jpegWithGps()
    const sent = await withoutLocation(new File([bytes], 'photo.jpg', { type: 'image/jpeg' }), read)
    const out = new Uint8Array(await sent.arrayBuffer())
    expect(sent.name).toBe('photo.jpg')
    expect(sent.type).toBe('image/jpeg')
    expect(out.length).toBe(bytes.length)
    expect(out[latitudeAt]).toBe(0)
    // Only the GPS bytes differ.
    const changed = [...out].flatMap((byte, index) => (byte === bytes[index] ? [] : [index]))
    expect(changed.every((index) => index >= 4 + 2 + 6 + 38)).toBe(true)
    const png = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'clear.png', { type: 'image/png' })
    expect(await withoutLocation(png, read)).toBe(png)
    const plain = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2, 0xff, 0xd9])], 'plain.jpg', { type: 'image/jpeg' })
    expect(await withoutLocation(plain, read)).toBe(plain)
  })
})
