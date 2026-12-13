import { describe, expect, it, vi } from 'vitest'
import { SessionBots, MAX_BOT_READ_BYTES, type BotFileStream } from '../../src/connection/bots'
import { NetError } from '../../src/net/errors'

const PNG = new Set(['image/png'])

/** A computer that serves `a.png` (3 bytes) in pages; `info` is its net.info answer. */
function computer(info: Record<string, unknown>) {
  const pages: string[] = []
  const rpc = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === 'net.info') return info
    pages.push(String(params.path))
    return { size: 3, offset: 0, mime: 'image/png', dataB64: btoa('\x09\x08\x07') }
  })
  return { rpc, pages }
}

const streamed = (): BotFileStream => vi.fn(async (_botId, _path, _max, options) => {
  options.onProgress?.(3, 3)
  return { bytes: new Uint8Array([1, 2, 3]), mime: 'image/png', name: 'a.png' }
})

const make = (info: Record<string, unknown>, stream?: BotFileStream) => {
  const c = computer(info)
  return { ...c, bots: new SessionBots(c.rpc, undefined, undefined, undefined, undefined, stream) }
}

describe('a bot’s file in one stream', () => {
  it('reads a file for the person in one stream from a computer that offers it, with the page cap and type check', async () => {
    const stream = streamed()
    const { bots, pages } = make({ botFileBlob: 1 }, stream)
    const progress = vi.fn()
    const file = await bots.file('bot-1', 'a.png', PNG, progress, undefined, { first: true })
    expect([...file.bytes]).toEqual([1, 2, 3])
    expect(pages).toEqual([])
    expect(progress).toHaveBeenCalledWith(3, 3)
    const [, , max, options] = (stream as ReturnType<typeof vi.fn>).mock.calls[0]!
    expect(max).toBe(MAX_BOT_READ_BYTES)
    expect(options.accept('image/png')).toBe(true)
    expect(options.accept('application/zip')).toBe(false)
    expect(bots.streamsFiles).toBe(true)
  })

  it('keeps background reads, and every read from a computer that doesn’t offer it, on pages', async () => {
    const stream = streamed()
    const offered = make({ botFileBlob: 1 }, stream)
    await offered.bots.file('bot-1', 'a.png', PNG)
    const older = make({ bots: {} }, stream)
    await older.bots.file('bot-1', 'a.png', PNG, undefined, undefined, { first: true })
    expect(stream).not.toHaveBeenCalled()
    expect(offered.pages).toEqual(['a.png'])
    expect(older.pages).toEqual(['a.png'])
    expect(older.bots.streamsFiles).toBe(false)
  })

  it.each([
    ['busy with two reads', new NetError('rate_limited')],
    ['a dropped stream', new NetError('bad_request')],
  ])('reads in pages after %s', async (_name, failure) => {
    const { bots, pages } = make({ botFileBlob: 1 }, vi.fn(async () => { throw failure }))
    const file = await bots.file('bot-1', 'a.png', PNG, undefined, undefined, { first: true })
    expect([...file.bytes]).toEqual([9, 8, 7])
    expect(pages).toEqual(['a.png'])
  })

  it('ends a refused read in the page path’s plain words', async () => {
    const c = computer({ botFileBlob: 1 })
    const rpc = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'net.info') return c.rpc(method, params)
      throw new NetError('forbidden')
    })
    const bots = new SessionBots(rpc, undefined, undefined, undefined, undefined, vi.fn(async () => { throw new NetError('forbidden') }))
    const error = await bots.file('bot-1', 'a.png', PNG, undefined, undefined, { first: true }).catch((e: unknown) => e as Error)
    expect(rpc).toHaveBeenCalledWith('bots.chat.file', expect.anything(), undefined)
    expect(error).toBeInstanceOf(Error)
    expect((error as { code?: unknown }).code).toBeUndefined()
  })

  it('says a file too large in the page path’s words, and a type it can’t show as is, without pages', async () => {
    const big = make({ botFileBlob: 1 }, vi.fn(async () => { throw new NetError('too_large') }))
    await expect(big.bots.file('bot-1', 'a.png', PNG, undefined, 10 * 1024 * 1024, { first: true })).rejects.toThrow('This file is larger than 10 MB. Open it on the computer.')
    const zip = make({ botFileBlob: 1 }, vi.fn(async () => { throw new Error('This file can’t be shown here.') }))
    await expect(zip.bots.file('bot-1', 'a.png', PNG, undefined, undefined, { first: true })).rejects.toThrow('This file can’t be shown here.')
    expect(big.pages).toEqual([])
    expect(zip.pages).toEqual([])
  })

  it('never reads in pages after the person stops the read', async () => {
    const stop = new AbortController()
    const { bots, pages } = make({ botFileBlob: 1 }, vi.fn(async () => {
      stop.abort()
      throw new NetError('cancelled')
    }))
    await expect(bots.file('bot-1', 'a.png', PNG, undefined, undefined, { first: true, signal: stop.signal })).rejects.toMatchObject({ code: 'cancelled' })
    expect(pages).toEqual([])
  })
})
