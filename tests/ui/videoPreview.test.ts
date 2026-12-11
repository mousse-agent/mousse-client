import { describe, expect, it } from 'vitest'
import { isBlankFrame } from '../../src/ui/lib/videoPreview'

const pixels = (...rgba: number[][]) => Uint8ClampedArray.from(rgba.flat())

describe('a video poster frame', () => {
  it('counts a frame drawn before the decoder had it (all black, or clear) as blank, so it is not kept as the poster', () => {
    expect(isBlankFrame(pixels([0, 0, 0, 255], [8, 10, 12, 255]))).toBe(true)
    expect(isBlankFrame(pixels([0, 0, 0, 0], [200, 200, 200, 0]))).toBe(true)
    expect(isBlankFrame(pixels([0, 0, 0, 255], [40, 120, 200, 255]))).toBe(false)
    // Pixels that can't be read (a tainted canvas) never hold a poster back.
    expect(isBlankFrame(undefined)).toBe(false)
  })
})
