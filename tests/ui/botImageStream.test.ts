import { describe, expect, it, vi } from 'vitest'
import { attachedPictureReads } from '../../src/ui/bots/BotImages'
import type { ComputerBots } from '../../src/connection/bots'

const PNG = { mimeType: 'image/png', bytes: new Uint8Array([4, 5]) }

function bots(streamsFiles: boolean, file: ComputerBots['file']): ComputerBots {
  return {
    streamsFiles,
    attachment: vi.fn(async () => PNG),
    file,
  } as unknown as ComputerBots
}

describe('an attached picture read full size', () => {
  it('is read from its place in one stream first, from a computer that streams files', async () => {
    const file = vi.fn(async () => ({ mime: 'image/png', bytes: new Uint8Array([1]) }))
    const api = bots(true, file)
    const picture = await attachedPictureReads(api, 'bot-1', 'm-stream', 0, 'out/a.png').full()
    expect([...picture.bytes]).toEqual([1])
    expect(file).toHaveBeenCalledWith('bot-1', 'out/a.png', expect.any(Set), undefined, undefined, { first: true })
    expect(api.attachment).not.toHaveBeenCalled()
  })

  it('falls back to the message’s parts when the stream fails', async () => {
    const api = bots(true, vi.fn(async () => { throw new Error('dropped') }))
    const picture = await attachedPictureReads(api, 'bot-1', 'm-fallback', 0, 'out/a.png').full()
    expect(picture.bytes).toEqual(PNG.bytes)
    expect(api.attachment).toHaveBeenCalledOnce()
  })

  it('reads the message’s parts first from a computer that doesn’t stream files', async () => {
    const file = vi.fn()
    const api = bots(false, file)
    await attachedPictureReads(api, 'bot-1', 'm-parts', 0, 'out/a.png').full()
    expect(api.attachment).toHaveBeenCalledOnce()
    expect(file).not.toHaveBeenCalled()
  })

  it('takes the stream once the computer says it streams files, even for a box made before that was known', async () => {
    const file = vi.fn(async () => ({ mime: 'image/png', bytes: new Uint8Array([1]) }))
    const api = bots(false, file)
    const reads = attachedPictureReads(api, 'bot-1', 'm-late', 0, 'out/a.png')
    ;(api as { streamsFiles: boolean }).streamsFiles = true
    await reads.full()
    expect(file).toHaveBeenCalledOnce()
    expect(api.attachment).not.toHaveBeenCalled()
  })
})
