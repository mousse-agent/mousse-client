import { expect, it } from 'vitest'
import { withoutPhotoDetails } from '../../src/ui/lib/photoDetails'
import { jpegWithGps } from '../fixtures/jpegWithGps'

const bytesIn = async (file: File) => Buffer.from(await file.arrayBuffer())
const text = (words: string) => [...Buffer.from(words)]

it('takes where a photo was taken out of it, and leaves the picture and which way up it goes', async () => {
  const { bytes } = jpegWithGps()
  const { file, left } = await withoutPhotoDetails(new File([bytes], 'p.jpg', { type: 'image/jpeg' }))
  const clean = await bytesIn(file)
  expect(left).toBe(false)
  expect([file.name, file.type]).toEqual(['p.jpg', 'image/jpeg'])
  // What is left of its details says which way up it goes (6), and nothing else.
  expect(clean.length).toBe(2 + 36 + 6)
  expect(clean[2 + 29]).toBe(6)
  expect(clean.subarray(-6).equals(Buffer.from(bytes).subarray(-6))).toBe(true)
  // Cleaned again it is the same.
  expect((await bytesIn((await withoutPhotoDetails(file)).file)).equals(clean)).toBe(true)
})

it('takes the details out of a PNG and leaves its other blocks as they were', async () => {
  const block = (name: string, ...data: number[]) => [0, 0, 0, data.length, ...text(name), ...data, 1, 2, 3, 4]
  const start = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], picture = [...block('IHDR', 5, 5), ...block('IDAT', 7, 8, 9), ...block('IEND')]
  const photo = new Uint8Array([...start, ...block('IHDR', 5, 5), ...block('eXIf', ...text('GPS')), ...block('tEXt', ...text('Camera')), ...block('IDAT', 7, 8, 9), ...block('IEND')])
  const { file, left } = await withoutPhotoDetails(new File([photo], 'p.png', { type: 'image/png' }))
  expect(left).toBe(false)
  expect([...await bytesIn(file)]).toEqual([...start, ...picture])
})

/** A WebP whose EXIF block has a GPS position and says that it lies on its side (orientation 6). */
function webp() {
  const block = (name: string, ...data: number[]) => [...text(name), data.length, 0, 0, 0, ...data, ...(data.length % 2 ? [0] : [])]
  const exif = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0, ...text('GPS 12.97N 77.59E')]
  const blocks = [...block('VP8X', 0x1c, 0, 0, 0, 1, 0, 0, 1, 0, 0), ...block('VP8L', 1, 2, 3), ...block('EXIF', ...exif), ...block('XMP ', ...text('GPS too'))]
  return new Uint8Array([...text('RIFF'), blocks.length + 4, 0, 0, 0, ...text('WEBP'), ...blocks])
}
it.each(['image/webp', '', 'image/png'])('takes them out of a WebP that says its type is "%s", and leaves a file whose blocks and sizes are right', async type => {
  const { file, left } = await withoutPhotoDetails(new File([webp()], 'p.webp', { type }))
  const clean = await bytesIn(file)
  expect(left).toBe(false)
  expect(clean.toString('latin1')).not.toMatch(/GPS|XMP /)
  expect(clean.readUInt32LE(4)).toBe(clean.length - 8)
  // Transparency (0x10) and its EXIF block (0x08), which now only says how the picture is turned; no XMP (0x04).
  expect(clean[20]).toBe(0x18)
  expect([...clean.subarray(30, 42)]).toEqual([...text('VP8L'), 3, 0, 0, 0, 1, 2, 3, 0])
  expect(clean.subarray(42, 46).toString()).toBe('EXIF')
  expect(clean[42 + 8 + 19]).toBe(6)
})

it('says when they may still be in a photo, and leaves any other file as it was', async () => {
  const { bytes } = jpegWithGps()
  for (const photo of [new File(['x'], 'beach.HEIC'), new File([bytes.subarray(0, 12)], 'cut.jpg', { type: 'image/jpeg' })]) expect(await withoutPhotoDetails(photo)).toEqual({ file: photo, left: true })
  const notes = new File(['GPS'], 'notes.txt', { type: 'text/plain' })
  expect(await withoutPhotoDetails(notes)).toEqual({ file: notes, left: false })
})
