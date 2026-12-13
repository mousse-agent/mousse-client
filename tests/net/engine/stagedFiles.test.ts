// Files as values of a send, read a piece at a time: the older thread form (`files`, base64 in JSON) made as it goes,
// and a raw file with byte ranges blanked (a JPEG's location), each the same bytes from any offset.
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { fromUtf8, utf8 } from '../../../src/net/bytes'
import { base64Bytes, FILE_PIECE_BYTES, stagedFileOf, stagedFilesJsonOf } from '../../../src/net/engine/stagedFiles'

const noise = (size: number, seed: number) => {
  const bytes = new Uint8Array(size)
  let x = seed | 1
  for (let i = 0; i < size; i++) {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    bytes[i] = x & 0xff
  }
  return bytes
}

const collect = async (chunks: AsyncIterable<Uint8Array>) => {
  const parts: Uint8Array[] = []
  for await (const chunk of chunks) parts.push(chunk.slice())
  return Buffer.concat(parts)
}

const blobOf = (bytes: Uint8Array) => `blb_${createHash('sha256').update(bytes).digest('hex')}`

describe('files read a piece at a time', () => {
  it('writes base64 as Node does, for every length of the last group', () => {
    for (let size = 0; size < 12; size++) {
      const bytes = noise(size, size + 7)
      expect(fromUtf8(base64Bytes(bytes))).toBe(Buffer.from(bytes).toString('base64'))
    }
  })

  it('makes the older `files` value as JSON.stringify would, the same from any offset', async () => {
    // Sizes that cross pieces and end on each kind of base64 group, with names that need escaping.
    const first = noise(FILE_PIECE_BYTES * 2 + 1, 1)
    const second = noise(1000, 2)
    const files = [
      { file: new File([first], 'a.mp4'), name: 'clip "one".mp4' },
      { file: new File([second], 'b.txt'), name: 'notes – é.txt' },
    ]
    const whole = utf8(JSON.stringify(files.map(({ name }, index) => ({ name, data: Buffer.from(index ? second : first).toString('base64') }))))
    const value = await stagedFilesJsonOf(files, () => new Error('changed'))
    expect(value.size).toBe(whole.byteLength)
    expect(value.blob).toBe(blobOf(whole))
    const base64Start = whole.indexOf(0x22, whole.indexOf(utf8('"data":')[0]!, 2) + 7) + 1
    for (const from of [0, 1, base64Start - 1, base64Start, base64Start + 3, base64Start + 4 * (FILE_PIECE_BYTES / 3) + 2, whole.byteLength - 600, whole.byteLength - 1, whole.byteLength])
      expect(Buffer.compare(await collect(value.chunks(from)), Buffer.from(whole.subarray(from)))).toBe(0)
  })

  it('blanks the same ranges on every read, also across pieces and when a resumed send starts inside one', async () => {
    const bytes = noise(FILE_PIECE_BYTES * 2 + 5000, 3)
    const ranges: Array<[number, number]> = [[10, 20], [FILE_PIECE_BYTES - 7, FILE_PIECE_BYTES + 9], [FILE_PIECE_BYTES * 2 + 100, FILE_PIECE_BYTES * 2 + 101]]
    const edited = bytes.slice()
    for (const [start, end] of ranges) edited.fill(0, start, end)
    const value = await stagedFileOf(new File([bytes], 'photo.jpg'), { changed: () => new Error('changed'), blank: ranges, variant: 'test-edit' })
    expect(value.blob).toBe(blobOf(edited))
    for (const from of [0, 15, 4096, FILE_PIECE_BYTES - 3, FILE_PIECE_BYTES, FILE_PIECE_BYTES + 4, FILE_PIECE_BYTES * 2 + 100, FILE_PIECE_BYTES * 2 + 4999])
      expect(Buffer.compare(await collect(value.chunks(from)), Buffer.from(edited.subarray(from)))).toBe(0)
  })

  it('says a file changed when it reads shorter than it was picked', async () => {
    const file = new File([noise(5000, 4)], 'gone.mp4')
    const shrunk = { size: 6000, slice: (start: number, end: number) => file.slice(start, end) }
    await expect(stagedFileOf(shrunk, { changed: () => new Error('gone.mp4 changed') })).rejects.toThrow('gone.mp4 changed')
  })
})
