// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { BrowserPicture } from '../../src/connection/threadPanels'
import { LatestPictureDecoder } from '../../src/ui/browser/frameDecoder'

const picture = (id: number): BrowserPicture => ({ bytes: new Uint8Array([id]), type: 'image/jpeg', width: 1, height: 1, at: id, id })

describe('LatestPictureDecoder', () => {
  it('keeps at most two images alive through a burst, frees each replaced one, and shows the newest', async () => {
    let alive = 0
    let most = 0
    const pending: Array<() => void> = []
    const decoder = new LatestPictureDecoder<{ id: number; close(): void }>(
      (each) => new Promise((resolve) => {
        pending.push(() => {
          alive += 1
          most = Math.max(most, alive)
          let closed = false
          resolve({ id: each.id!, close: () => { if (!closed) { closed = true; alive -= 1 } } })
        })
      }),
      (shown) => drawn.push(shown.picture.id!),
    )
    const drawn: number[] = []
    for (let id = 1; id <= 10; id += 1) decoder.push(picture(id))
    // One decode in flight: the first; the rest wait as the newest alone.
    expect(pending).toHaveLength(1)
    while (pending.length) {
      pending.shift()!()
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    expect(drawn).toEqual([1, 10])
    expect(most).toBeLessThanOrEqual(2)
    expect(alive).toBe(1)
    decoder.stop()
    expect(alive).toBe(0)
  })

  it('skips a picture that does not decode and frees an image decoded after stop', async () => {
    let release!: () => void
    const closed: number[] = []
    const decoder = new LatestPictureDecoder<{ close(): void }>(
      (each) => each.id === 1 ? Promise.reject(new Error('bad')) : new Promise((resolve) => { release = () => resolve({ close: () => closed.push(each.id!) }) }),
      () => undefined,
    )
    decoder.push(picture(1))
    await new Promise((resolve) => setTimeout(resolve, 0))
    decoder.push(picture(2))
    decoder.stop()
    release()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(closed).toEqual([2])
  })
})
