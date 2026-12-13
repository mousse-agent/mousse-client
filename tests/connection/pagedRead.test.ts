import { describe, expect, it } from 'vitest'
import { BOT_PAGES_AT_ONCE, BOT_PAGES_IN_FLIGHT, SessionBots } from '../../src/connection/bots'
import { Gate, readInOrder, restOffsets } from '../../src/connection/pagedRead'

const PAGE = 40 * 1024
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

/** A computer that answers bot pages only when the test lets it, so how many are asked for at once shows. */
function heldComputer(size: number, options: { mime?: string; short?: number } = {}) {
  const waiting: Array<() => void> = []
  let active = 0
  let peak = 0
  const asked: number[] = []
  const rpc = (method: string, params: Record<string, unknown>) => {
    const offset = (params.offset as number | undefined) ?? 0
    asked.push(offset)
    active++
    peak = Math.max(peak, active)
    return new Promise<unknown>((resolve) => {
      waiting.push(() => {
        active--
        const length = offset === options.short ? 10 : Math.min(PAGE, size - offset)
        const dataB64 = btoa(String.fromCharCode(...new Uint8Array(length).fill(offset / PAGE)))
        const mime = options.mime ?? 'image/png'
        resolve(method === 'bots.chat.attachment' ? { name: 'a.png', mime, size, offset, dataB64 } : { size, offset, mime, dataB64 })
      })
    })
  }
  const answerAll = async () => {
    for (;;) {
      await flush()
      const next = waiting.shift()
      if (!next) return
      next()
    }
  }
  const answerOne = async () => { await flush(); waiting.shift()?.(); await flush() }
  return { rpc, answerAll, answerOne, peak: () => peak, asked }
}

describe('reading a file in pages', () => {
  it('asks for the pages after the first several at once and puts them together in order', async () => {
    const size = 20 * PAGE + 7
    const computer = heldComputer(size)
    const bots = new SessionBots(computer.rpc)
    const progress: number[] = []
    const read = bots.file('bot-1', 'shot.png', undefined, (received) => progress.push(received))
    await computer.answerAll()
    const file = await read
    expect(computer.peak()).toBe(BOT_PAGES_AT_ONCE)
    expect(file.bytes.length).toBe(size)
    // Each page holds its own index, so a page out of place shows.
    for (let page = 0; page <= 20; page++) expect(file.bytes[page * PAGE]).toBe(page)
    expect(progress).toEqual([...Array.from({ length: 20 }, (_, page) => (page + 1) * PAGE), size])
  })

  it('reads an attached picture several parts at once', async () => {
    const size = 30 * PAGE
    const computer = heldComputer(size)
    const read = new SessionBots(computer.rpc).attachment('bot-1', 'm1', 0)
    await computer.answerAll()
    const picture = await read
    expect(picture).toMatchObject({ mimeType: 'image/png' })
    expect(picture.bytes.length).toBe(size)
    expect(picture.bytes[29 * PAGE]).toBe(29)
    expect(computer.peak()).toBe(BOT_PAGES_AT_ONCE)
  })

  it('keeps every read of one computer within one cap', async () => {
    const computer = heldComputer(20 * PAGE)
    const bots = new SessionBots(computer.rpc)
    const reads = [bots.attachment('bot-1', 'm1', 0), bots.attachment('bot-1', 'm2', 0), bots.file('bot-1', 'a.png')]
    await computer.answerAll()
    await Promise.all(reads)
    // First pages too.
    expect(computer.peak()).toBe(BOT_PAGES_IN_FLIGHT)
  })

  it('refuses a file whose page in the middle is short, and asks for nothing more after', async () => {
    const computer = heldComputer(40 * PAGE, { short: 3 * PAGE })
    const read = new SessionBots(computer.rpc).file('bot-1', 'a.png')
    const settled = read.catch((error: unknown) => error)
    await computer.answerAll()
    expect(await settled).toMatchObject({ message: 'This file couldn’t be read. Try again.' })
    expect(computer.asked.length).toBeLessThan(4 + BOT_PAGES_AT_ONCE + 1)
  })

  it('stops a streamed read between pages when it is cancelled', async () => {
    const computer = heldComputer(20 * PAGE)
    const bots = new SessionBots(async (method, params) => (method === 'net.info' ? { bots: { 'bots.chat.file': 3 } } : computer.rpc(method, params)))
    const stop = new AbortController()
    const pieces: number[] = []
    const read = bots.filePieces('bot-1', 'clip.mp4', (piece) => {
      pieces.push(piece.offset)
      if (pieces.length === 3) stop.abort()
    }, stop.signal)
    const settled = read.catch((error: unknown) => error)
    await computer.answerAll()
    expect(await settled).toMatchObject({ code: 'cancelled' })
    expect(pieces).toEqual([0, PAGE, 2 * PAGE])
  })
})

describe('a read the person waits on', () => {
  it('has its pages asked for ahead of a thumbnail read already queued', async () => {
    const waiting: Array<() => void> = []
    const asked: string[] = []
    const size = 40 * PAGE
    const rpc = async (_method: string, params: Record<string, unknown>) => {
      const offset = (params.offset as number | undefined) ?? 0
      asked.push(`${params.path as string}@${offset / PAGE}`)
      await new Promise<void>((resolve) => waiting.push(resolve))
      return { size, offset, mime: 'image/png', dataB64: btoa(String.fromCharCode(...new Uint8Array(Math.min(PAGE, size - offset)))) }
    }
    const bots = new SessionBots(rpc)
    const thumbs = bots.file('bot-1', 'thumb.png')
    // The thumbnail's first page, then a window of its pages, fill every place.
    await flush(); waiting.shift()!(); await flush()
    expect(asked).toHaveLength(1 + BOT_PAGES_IN_FLIGHT)
    const full = bots.file('bot-1', 'full.png', undefined, undefined, undefined, { first: true })
    for (;;) { await flush(); await flush(); const next = waiting.shift(); if (!next) break; next() }
    // Its pages took each place that freed, ahead of the thumbnail's, so it was read whole first.
    expect(asked[1 + BOT_PAGES_IN_FLIGHT]).toBe('full.png@0')
    expect(asked.indexOf('full.png@39')).toBeLessThan(asked.indexOf('thumb.png@39'))
    expect((await full).bytes.length).toBe(size)
    expect((await thumbs).bytes.length).toBe(size)
  })
})

describe('a streamed read stopped before its first page', () => {
  it('asks for nothing once stopped while its first page waited for a place', async () => {
    const busy = heldComputer(20 * PAGE)
    const asked: string[] = []
    const bots = new SessionBots(async (method, params) => {
      if (method === 'net.info') return { bots: { 'bots.chat.file': 3 } }
      asked.push(params.path as string)
      return busy.rpc(method, params)
    })
    // Another read holds every place: its first page is answered, its next eight wait.
    const other = bots.file('bot-1', 'big.png')
    await busy.answerOne()
    const stop = new AbortController()
    const pieces: number[] = []
    const read = bots.filePieces('bot-1', 'one.txt', (piece) => { pieces.push(piece.offset) }, stop.signal).catch((error: unknown) => error)
    await flush()
    stop.abort()
    await busy.answerAll()
    await other
    expect(await read).toMatchObject({ code: 'cancelled' })
    expect(pieces).toEqual([])
    expect(asked).not.toContain('one.txt')
  })
})

describe('Gate', () => {
  it('runs at most its limit at once and every waiter in turn', async () => {
    const gate = new Gate(2)
    let active = 0
    let peak = 0
    const done = await Promise.all(Array.from({ length: 6 }, (_, index) => gate.run(async () => {
      active++
      peak = Math.max(peak, active)
      await flush()
      active--
      return index
    })))
    expect(done).toEqual([0, 1, 2, 3, 4, 5])
    expect(peak).toBe(2)
  })

  it('lets a call marked first wait ahead of every call queued without it, in turn among the first', async () => {
    const gate = new Gate(1)
    const order: string[] = []
    let release!: () => void
    const held = gate.run(() => new Promise<void>((resolve) => { release = resolve }))
    const runs = [['a', false], ['b', false], ['c', true], ['d', true]].map(([name, first]) => gate.run(async () => { order.push(name as string) }, first as boolean))
    release()
    await Promise.all([held, ...runs])
    expect(order).toEqual(['c', 'd', 'a', 'b'])
  })

  it('lets an ordinary call go after a few first calls in a row, so a stream of them never starves it', async () => {
    const gate = new Gate(1)
    const order: string[] = []
    let release!: () => void
    const held = gate.run(() => new Promise<void>((resolve) => { release = resolve }))
    const runs = [gate.run(async () => { order.push('other') })]
    for (let i = 0; i < 10; i++) runs.push(gate.run(async () => { order.push(`first${i}`) }, true))
    release()
    await Promise.all([held, ...runs])
    expect(order.indexOf('other')).toBe(Gate.FIRST_IN_A_ROW)
  })

  it('fails at once when a later page fails while an earlier one is still on its way', async () => {
    const used: number[] = []
    let answerFirst!: () => void
    const read = readInOrder([1, 2], (offset) => (offset === 1
      ? new Promise<number>((resolve) => { answerFirst = () => resolve(1) })
      : Promise.reject(new Error('broken'))), (page) => { used.push(page) }, { atOnce: 2 })
    await expect(read).rejects.toThrow('broken')
    answerFirst()
    await flush()
    expect(used).toEqual([])
  })

  it('lets a read that failed ask for nothing still waiting at the gate', async () => {
    const gate = new Gate(1)
    const asked: number[] = []
    const read = readInOrder(restOffsets(1, 6), async (offset) => {
      asked.push(offset)
      await flush()
      if (offset === 1) throw new Error('broken')
      return offset
    }, () => undefined, { atOnce: 4, gate })
    await expect(read).rejects.toThrow('broken')
    await flush()
    await flush()
    expect(asked).toEqual([1])
  })
})
