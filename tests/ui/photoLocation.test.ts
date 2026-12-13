import { describe, expect, it } from 'vitest'
import { jpegLocationRanges, stripJpegLocation, withoutLocation } from '../../src/connection/photoLocation'
import { jpegWithGps, jpegWithGpsAfter } from '../fixtures/jpegWithGps'
import { keepCapturedPhoto } from '../../src/ui/lib/nativePhotos'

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

  it('finds the location of a large file a window at a time, wherever its EXIF starts', async () => {
    // 24 full APP2 segments first: the EXIF starts past 1.5 MiB, beyond a send's first piece.
    const { bytes, latitudeAt, orientationAt } = jpegWithGpsAfter(Array(24).fill(0xffff))
    expect(latitudeAt).toBeGreaterThan(3 * 512 * 1024)
    const file = new File([bytes], 'late.jpg', { type: 'image/jpeg' })
    const reads: number[] = []
    const ranges = await jpegLocationRanges(file, async (part) => {
      reads.push(part.size)
      return read(part)
    })
    // Only the metadata is read, never the file whole at once.
    expect(Math.max(...reads)).toBeLessThanOrEqual(256 * 1024)
    // Blanking those ranges gives the same bytes as blanking the whole file in memory.
    const blanked = bytes.slice()
    for (const [start, end] of ranges) blanked.fill(0, start, end)
    expect(Buffer.compare(Buffer.from(blanked), Buffer.from(stripJpegLocation(bytes)!))).toBe(0)
    expect(blanked[latitudeAt]).toBe(0)
    expect(blanked[orientationAt]).toBe(6)
  })

  it('finds the location after more fill bytes than one window holds', async () => {
    const { bytes, latitudeAt } = jpegWithGps()
    const fill = 256 * 1024 + 7
    const padded = new Uint8Array(bytes.length + fill)
    padded.set([0xff, 0xd8])
    padded.fill(0xff, 2, 2 + fill)
    padded.set(bytes.subarray(2), 2 + fill)
    const reads: number[] = []
    const ranges = await jpegLocationRanges(new File([padded], 'trip.jpg', { type: 'image/jpeg' }), async (part) => {
      reads.push(part.size)
      return read(part)
    })
    expect(Math.max(...reads)).toBeLessThanOrEqual(256 * 1024)
    const blanked = padded.slice()
    for (const [start, end] of ranges) blanked.fill(0, start, end)
    expect(blanked[latitudeAt + fill]).toBe(0)
    expect(Buffer.compare(Buffer.from(blanked), Buffer.from(stripJpegLocation(padded)!))).toBe(0)
  })

  it('finds no location to blank in a JPEG without one or any other file', async () => {
    const plain = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2, 0xff, 0xd9])], 'plain.jpg', { type: 'image/jpeg' })
    expect(await jpegLocationRanges(plain, read)).toEqual([])
    const video = { name: 'clip.mp4', type: 'video/mp4', size: 500 * 1024 * 1024, slice: () => { throw new Error('read') } }
    expect(await jpegLocationRanges(video, read)).toEqual([])
    // A segment that runs past the end of the file: nothing to blank.
    const cut = jpegWithGpsAfter([0xffff]).bytes.subarray(0, 40_000)
    expect(await jpegLocationRanges(new File([cut], 'cut.jpg', { type: 'image/jpeg' }), read)).toEqual([])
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

  it('keeps a camera photo without its location, so a saved draft never holds it', async () => {
    const { bytes, latitudeAt, orientationAt } = jpegWithGps()
    const kept = await keepCapturedPhoto(new File([bytes], 'JPEG_20261213_190000_1.jpg', { type: 'image/jpeg' }))
    const out = new Uint8Array(await kept.arrayBuffer())
    expect(out[latitudeAt]).toBe(0)
    expect(out[orientationAt]).toBe(6)
    expect(kept.name).toBe('JPEG_20261213_190000_1.jpg')
  })

  it('passes on a photo too large for any composer without copying it', async () => {
    const huge = { name: 'big.jpg', type: 'image/jpeg', size: 26 * 1024 * 1024, arrayBuffer: () => { throw new Error('read') } } as unknown as File
    expect(await keepCapturedPhoto(huge)).toBe(huge)
  })
})
