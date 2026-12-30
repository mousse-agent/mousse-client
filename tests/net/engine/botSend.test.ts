// A bot message's files over an engine pairing: one send (`bots.send.open`, each file's bytes as one stream on
// `mousse.put`, then `bots.chat.send` naming them as `sent`), as a Mousse window sends them; a computer without it gets
// the older parts (`bots.stage`).
import { describe, expect, it, vi } from 'vitest'
import { RealComputerSession } from '../../../src/connection/computerSession'
import { sha256 } from '../../../src/net/crypto'
import { EngineClient, fromEngineError } from '../../../src/net/engine/client'
import { MAX_BOT_FILE_BYTES, plainBotError, SessionBots } from '../../../src/connection/bots'
import { RoutedSessionLink, sendIdOf } from '../../../src/net/engine/routedSession'
import { FakeConnection, type ServerStream } from './harness'
import type { EngineMessage } from '../../../src/net/engine/frame'
import { jpegWithGps, jpegWithGpsAfter } from '../../fixtures/jpegWithGps'
import { resetUploads, subscribeUploads, uploadProgress } from '../../../src/connection/uploadProgress'
import { FULL } from '../../access'

const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
const STAGE = `stg_${'5'.repeat(32)}`
const MESSAGE = { seq: 9, id: 'bm_1', at: '2026-12-13T13:20:07.845Z', author: 'owner', kind: 'text', text: 'Look', chips: [] }

function owner(bots: Record<string, number>, options: { held?: number; loseStageOnce?: boolean } = {}) {
  const calls: Array<{ method: string; params: Record<string, unknown>; idem?: string }> = []
  const puts: Array<{ stage: string; offset: number; bytes: number; data: Uint8Array[] }> = []
  let lose = options.loseStageOnce
  const handler = (stream: ServerStream, message: EngineMessage) => {
    const h = message.header
    if (h.t === 'call') {
      const method = h.method as string
      const params = (h.params ?? {}) as Record<string, unknown>
      calls.push({ method, params, ...(typeof h.idem === 'string' ? { idem: h.idem } : {}) })
      if (method === 'net.info') return stream.send({ t: 'result', result: { bots } })
      if (method === 'bots.send.open') {
        const opens = calls.filter((call) => call.method === 'bots.send.open').length
        const items = params.items as Array<{ size: number }>
        return stream.send({ t: 'result', result: { state: 'receiving', items: items.map(() => ({ stage: STAGE, received: opens === 1 ? (options.held ?? 0) : 0 })) } })
      }
      if (method === 'bots.stage') {
        const received = (params.offset as number) + atob(params.dataB64 as string).length
        return stream.send({ t: 'result', result: { stage: `bst_${'b'.repeat(32)}`, received } })
      }
      if (method === 'bots.chat.send') {
        if (lose) {
          lose = false
          return stream.send({ t: 'error', error: { code: 'conflict', reason: 'stage_not_found' } })
        }
        return stream.send({ t: 'result', result: { message: { ...MESSAGE, clientRequestId: params.clientRequestId, attachments: [{ name: 'photo.jpg', image: true }] } } })
      }
      return stream.send({ t: 'error', error: { code: 'method_not_found' } })
    }
    if (h.t === 'stage.put') return void puts.push({ stage: h.stage as string, offset: h.offset as number, bytes: h.bytes as number, data: [] })
    if (h.t === 'bytes') return void puts.at(-1)!.data.push(message.parts[0]!)
    if (h.t === 'commit') {
      const put = puts.at(-1)!
      return stream.send({ t: 'stored', received: put.offset + put.bytes })
    }
  }
  return { calls, puts, handler }
}

function open(handler: (stream: ServerStream, message: EngineMessage) => void) {
  const link = new RoutedSessionLink(new EngineClient(new FakeConnection(handler)), FULL)
  return new RealComputerSession({ nodeId: 'node-1', leaf: link })
}

const photo = (size: number) => {
  const bytes = new Uint8Array(size)
  for (let index = 0; index < size; index++) bytes[index] = (index * 31) & 0xff
  return { bytes, file: new File([bytes], 'photo.jpg', { type: 'image/jpeg' }) }
}

const NEW_DESKTOP = { 'bots.send.open': 2, 'bots.chat.send': 5, 'bots.stage': 2 }

describe('bot files over an engine pairing', () => {
  it('sends a photo as one stream on the bulk lane, not a call per 32 KiB part', async () => {
    const remote = owner(NEW_DESKTOP)
    const session = open(remote.handler)
    const { bytes, file } = photo(600_000)
    const sent = await session.bots!.send('bot-1', 'Look', undefined, 'req-1', [file])

    expect(sent.id).toBe('bm_1')
    expect(remote.calls.map((call) => call.method)).toEqual(['net.info', 'bots.send.open', 'bots.chat.send'])
    const opened = remote.calls[1]!
    expect(opened.params).toEqual({ botId: 'bot-1', send: sendIdOf('bots.chat.send', 'req-1'), items: [{ size: 600_000, blob: `blb_${hex(sha256(bytes))}` }] })
    expect(remote.puts).toHaveLength(1)
    expect(remote.puts[0]!.stage).toBe(STAGE)
    expect(remote.puts[0]!.data.reduce((n, part) => n + part.byteLength, 0)).toBe(600_000)
    const chat = remote.calls[2]!
    expect(chat.params).toEqual({ botId: 'bot-1', text: 'Look', clientRequestId: 'req-1', sent: [{ stage: STAGE, name: 'photo.jpg' }] })
    // A retry of the same message is answered from the computer's ledger, never taken twice.
    expect(chat.idem).toBe('req-1')
  })

  it('sends a JPEG without its location, read as it goes up', async () => {
    const remote = owner(NEW_DESKTOP)
    const session = open(remote.handler)
    const { bytes, latitudeAt } = jpegWithGps()
    await session.bots!.send('bot-1', 'Here', undefined, 'req-gps', [new File([bytes], 'trip.jpg', { type: 'image/jpeg' })])
    const sent = remote.puts[0]!.data.reduce((all, part) => new Uint8Array([...all, ...part]), new Uint8Array())
    expect(sent.length).toBe(bytes.length)
    expect(sent[latitudeAt]).toBe(0)
    // The digest the send opened with is of the bytes that went: without the location.
    expect((remote.calls[1]!.params.items as Array<{ blob: string }>)[0]!.blob).toBe(`blb_${hex(sha256(sent))}`)
  })

  it('sends a JPEG without its location when its EXIF starts past the first piece, across a piece boundary', async () => {
    // APP2 segments first, so the latitude straddles the end of the first 1.5 MiB piece.
    const { bytes, latitudeAt, orientationAt } = jpegWithGpsAfter([...Array(23).fill(0xffff), 65421])
    expect(latitudeAt).toBeLessThan(3 * 512 * 1024)
    expect(latitudeAt + 24).toBeGreaterThan(3 * 512 * 1024)
    const remote = owner(NEW_DESKTOP)
    const session = open(remote.handler)
    await session.bots!.send('bot-1', 'Here', undefined, 'req-late-gps', [new File([bytes], 'trip.jpg', { type: 'image/jpeg' })])
    const sent = new Uint8Array(Buffer.concat(remote.puts[0]!.data))
    expect(sent.length).toBe(bytes.length)
    expect([...sent.subarray(latitudeAt, latitudeAt + 24)].every((byte) => byte === 0)).toBe(true)
    expect(sent[orientationAt]).toBe(6)
    // Only the location differs, and the digest the send opened with is of the bytes that went.
    const changed = [...sent].flatMap((byte, index) => (byte === bytes[index] ? [] : [index]))
    expect(changed.every((index) => index >= latitudeAt - 80)).toBe(true)
    expect((remote.calls[1]!.params.items as Array<{ blob: string }>)[0]!.blob).toBe(`blb_${hex(sha256(sent))}`)
  })

  it('goes on from the bytes the computer already holds', async () => {
    const remote = owner(NEW_DESKTOP, { held: 200_000 })
    const session = open(remote.handler)
    await session.bots!.send('bot-1', 'Look', undefined, 'req-2', [photo(300_000).file])
    expect(remote.puts).toEqual([expect.objectContaining({ offset: 200_000, bytes: 100_000 })])
  })

  it('shows a retried message’s progress from what the computer holds, never back at 0 first', async () => {
    resetUploads()
    const seen: number[] = []
    const stop = subscribeUploads(() => {
      const now = uploadProgress('req-again')
      if (now) seen.push(now.sent)
    })
    const file = photo(300_000).file
    await open(owner(NEW_DESKTOP).handler).bots!.send('bot-1', 'Look', undefined, 'req-again', [file])
    expect(seen[0]).toBe(0)
    // The same message tried again (its answer was lost): the computer already holds 200,000 bytes of it.
    seen.length = 0
    await open(owner(NEW_DESKTOP, { held: 200_000 }).handler).bots!.send('bot-1', 'Look', undefined, 'req-again', [file])
    stop()
    expect(seen[0]).toBe(200_000)
    expect(seen).not.toContain(0)
  })

  it('sends the files again when the computer let go of them before the message', async () => {
    const remote = owner(NEW_DESKTOP, { loseStageOnce: true })
    const session = open(remote.handler)
    await session.bots!.send('bot-1', 'Look', undefined, 'req-3', [photo(50_000).file])
    expect(remote.calls.map((call) => call.method)).toEqual(['net.info', 'bots.send.open', 'bots.chat.send', 'bots.send.open', 'bots.chat.send'])
  })

  it('uses the older parts for a computer without bots.send.open', async () => {
    const remote = owner({ 'bots.chat.send': 1, 'bots.stage': 1 })
    const session = open(remote.handler)
    await session.bots!.send('bot-1', 'Look', undefined, 'req-4', [photo(70_000).file])
    expect(remote.calls.map((call) => call.method)).toEqual(['net.info', 'bots.stage', 'bots.stage', 'bots.stage', 'bots.chat.send'])
    expect(remote.puts).toHaveLength(0)
  })
})

describe('a bot message’s files the computer refuses', () => {
  const said = (wire: Record<string, unknown>) => (plainBotError('bots.send.open', fromEngineError(wire)) as Error).message

  it('says no room on the computer in the phone’s words, with the free space when the computer names it', () => {
    expect(said({ code: 'conflict', reason: 'stage_no_room' })).toBe('The computer doesn’t have enough free space for this. Free up some space there, then send it again.')
    expect(said({ code: 'conflict', reason: 'stage_no_room', details: { freeBytes: 1_288_490_189 } })).toBe('The computer has only 1.2 GB free. Free up some space there, then send it again.')
    expect(said({ code: 'conflict', reason: 'stage_no_room', freeBytes: 300 * 1024 * 1024 })).toBe('The computer has only 300 MB free. Free up some space there, then send it again.')
  })

  it('says a file over the limit with the limit when named, and too many files on their way', () => {
    expect(said({ code: 'too_large', reason: 'stage_too_large' })).toBe('A file is larger than this computer takes.')
    expect(said({ code: 'too_large', reason: 'stage_too_large', details: { limitBytes: 2 * 1024 ** 3 } })).toBe('A file is larger than the 2 GB this computer takes.')
    expect(said({ code: 'conflict', reason: 'stage_full' })).toBe('The computer is taking as many files as it can right now. Send this again once the others are through.')
  })
})

describe('a voice chat message to a bot', () => {
  function sendTo(versions: Record<string, unknown> | 'none') {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = []
    const rpc = vi.fn(async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params })
      if (method === 'net.info') {
        if (versions === 'none') throw new Error('The link dropped.')
        return { bots: versions }
      }
      return { message: { ...MESSAGE, clientRequestId: params.clientRequestId } }
    })
    return { bots: new SessionBots(rpc as never, undefined, undefined, undefined, vi.fn() as never), calls }
  }
  const sent = (calls: Array<{ method: string; params: Record<string, unknown> }>) => calls.find((call) => call.method === 'bots.chat.send')!.params

  // [the computer's bots.chat.send version, sent spoken, whether the computer is told]
  const rows: Array<[Record<string, unknown> | 'none', boolean, boolean]> = [
    [{ 'bots.chat.send': 5 }, true, true],
    [{ 'bots.chat.send': 6 }, true, true],
    // An older computer refuses keys it does not know: the message goes without it.
    [{ 'bots.chat.send': 4 }, true, false],
    [{}, true, false],
    ['none', true, false],
    // A typed message never carries it, and asks no version for it.
    [{ 'bots.chat.send': 5 }, false, false],
  ]
  it.each(rows)('to a computer with %j, spoken %s, is marked spoken: %s', async (versions, spoken, marked) => {
    const { bots, calls } = sendTo(versions)
    await bots.send('bot-1', 'What is next?', undefined, 'req-v', [], spoken ? { spoken: true } : undefined)
    expect(sent(calls).spoken).toBe(marked ? true : undefined)
    if (!spoken) expect(calls.map((call) => call.method)).toEqual(['bots.chat.send'])
  })
})

describe('where the quotes of a message to a bot were selected', () => {
  const quotes = [{ quote: 0, messageId: 'm7', part: 0, start: 4, end: 19, before: 'Now ', after: '' }]
  // An older computer refuses keys it does not know: the message goes without them.
  it.each([[7, quotes], [6, undefined]])('goes to a computer whose bots.chat.send is version %d: %j', async (version, told) => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = []
    const rpc = vi.fn(async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params })
      return method === 'net.info' ? { bots: { 'bots.chat.send': version } } : { message: { ...MESSAGE, quotes } }
    })
    const bots = new SessionBots(rpc as never, undefined, undefined, undefined, vi.fn() as never)
    const sent = await bots.send('bot-1', '> retry the build\n\nwhy?', undefined, 'req-q', [], { quotes })
    expect(calls.find((call) => call.method === 'bots.chat.send')!.params.quotes).toEqual(told)
    expect(sent.quotes).toEqual(quotes)
  })
})

describe('the largest file a bot chat takes', () => {
  it('is read from the computer again each time the chat asks, so a computer updated while the link recovered counts', async () => {
    let info: Record<string, unknown> = { bots: { 'bots.send.open': 1, 'bots.chat.send': 2 } }
    const rpc = vi.fn(async (method: string) => {
      if (method === 'net.info') return info
      throw new Error(`unexpected ${method}`)
    })
    const bots = new SessionBots(rpc as never, undefined, undefined, undefined, vi.fn() as never)
    expect(await bots.fileLimit()).toBe(MAX_BOT_FILE_BYTES)
    info = { bots: { 'bots.send.open': 2, 'bots.chat.send': 5 }, botFiles: { v: 1, maxFileBytes: 2 * 1024 ** 3, maxBytes: 4 * 1024 ** 3 } }
    expect(await bots.fileLimit()).toBe(2 * 1024 ** 3)
    expect(rpc).toHaveBeenCalledTimes(2)
  })
})
