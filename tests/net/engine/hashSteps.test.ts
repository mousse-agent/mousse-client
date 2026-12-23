// A picked file's digest is read before it goes up. Hashing a whole piece at once held the page for about 75 ms on a
// phone, so every animation stuttered while a large file was hashed; it is hashed a step at a time, with turns between.
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'

const probe = vi.hoisted(() => ({ updates: [] as Array<{ size: number; turn: number }>, turn: 0 }))

vi.mock('../../../src/net/crypto', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/net/crypto')>()
  return {
    ...real,
    sha256Hasher: () => {
      const hash = real.sha256Hasher()
      return {
        update: (bytes: Uint8Array) => {
          probe.updates.push({ size: bytes.byteLength, turn: probe.turn })
          return hash.update(bytes)
        },
        digest: () => hash.digest(),
      }
    },
  }
})

import { FILE_PIECE_BYTES, HASH_STEP_BYTES, nextTask, stagedFileOf } from '../../../src/net/engine/stagedFiles'

describe('hashing a large file', () => {
  it('hashes each piece a step at a time and lets other work run between the steps', async () => {
    let ticking = true
    const ticker = (async () => {
      while (ticking) {
        await nextTask()
        probe.turn++
      }
    })()
    const bytes = new Uint8Array(FILE_PIECE_BYTES * 2 + 1000)
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31) & 0xff

    const value = await stagedFileOf(new File([bytes], 'clip.mp4'), { changed: () => new Error('changed'), variant: 'hash-steps' })
    ticking = false
    await ticker

    expect(value.blob).toBe(`blb_${createHash('sha256').update(bytes).digest('hex')}`)
    expect(Math.max(...probe.updates.map((update) => update.size))).toBeLessThanOrEqual(HASH_STEP_BYTES)
    // Other work ran while one piece was being hashed, not only between pieces.
    const firstPiece = probe.updates.slice(0, FILE_PIECE_BYTES / HASH_STEP_BYTES)
    expect(firstPiece.at(-1)!.turn).toBeGreaterThan(firstPiece[0]!.turn)
  })
})
