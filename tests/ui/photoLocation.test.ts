import { describe, expect, it } from 'vitest'
import { stripJpegLocation, withoutLocation } from '../../src/connection/photoLocation'
import { jpegWithGps } from '../fixtures/jpegWithGps'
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
