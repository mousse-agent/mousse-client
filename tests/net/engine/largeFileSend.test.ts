// Large videos from the phone (100 MB and 500 MB) through the real send code: a thread message whose computer takes
// files as raw bytes (`sentFiles`), and a bot message (`bots.send.open`). Each file is read a piece at a time, never
// whole and never as base64 at once; a send cut off by a dropped link goes on from what the computer holds; and an
// older computer's smaller limit is said in plain words before anything goes.
import { createHash, type Hash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { RealComputerSession } from '../../../src/connection/computerSession'
import { isUncertainSend } from '../../../src/connection/threadFiles'
import { isUnreachable } from '../../../src/connection/types'
import { EngineClient } from '../../../src/net/engine/client'
import { RoutedSessionLink, sendIdOf } from '../../../src/net/engine/routedSession'
import { FILE_PIECE_BYTES } from '../../../src/net/engine/stagedFiles'
import { FakeConnection, type ServerStream } from './harness'
import type { EngineMessage } from '../../../src/net/engine/frame'
import { FULL } from '../../access'

const MB = 1024 * 1024

/** A 64 KiB run of fixed noise: a file's byte at `i` is `NOISE[i % 65536] ^ (i >>> 16)`, the same on every read. */
const NOISE = (() => {
  const bytes = new Uint8Array(65536)
  let x = 0x9e3779b9
  for (let i = 0; i < bytes.length; i++) {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    bytes[i] = x & 0xff
  }
  return bytes
})()

function fill(out: Uint8Array, start: number): Uint8Array {
  for (let i = 0; i < out.length; i++) {
    const at = start + i
    out[i] = NOISE[at & 0xffff]! ^ ((at >>> 16) & 0xff)
  }
  return out
}

/**
 * A video on the phone's storage that is never in memory: each slice makes its bytes when it is read. It records the
 * largest piece read and how much was read in all, and has no way to read itself whole.
 */
class DiskVideo {
  readonly type = 'video/mp4'
  readonly lastModified = 1
  largestRead = 0
  bytesRead = 0
  reads: Array<[number, number]> = []
  constructor(
    readonly name: string,
    readonly size: number,
  ) {}
  slice(start: number, end: number): Blob {
    const from = Math.max(0, Math.min(start, this.size))
    const to = Math.max(from, Math.min(end, this.size))
    return {
      size: to - from,
      arrayBuffer: async () => {
        this.largestRead = Math.max(this.largestRead, to - from)
        this.bytesRead += to - from
        this.reads.push([from, to])
        return fill(new Uint8Array(to - from), from).buffer
      },
    } as unknown as Blob
  }
  /** Its SHA-256, made a piece at a time here too. */
  digest(): string {
    const hash = createHash('sha256')
    const piece = new Uint8Array(4 * MB)
    for (let at = 0; at < this.size; at += piece.length) hash.update(fill(piece.subarray(0, Math.min(piece.length, this.size - at)), at))
    return `blb_${hash.digest('hex')}`
  }
  asFile(): File {
    return this as unknown as File
  }
}

interface Received {
  stage: string
  held: number
  hash: Hash
}

/**
 * A desktop that streams uploads to disk: answers `net.info`, opens sends for threads (`routed.send.open`) and bots
 * (`bots.send.open`), takes each value's bytes on `stage.put` and keeps only a running digest of them, so a 500 MB file
 * costs the test no memory. `dropAfter` drops the link once the first put has carried that many bytes.
 */
function computer(options: { info: Record<string, unknown>; dropAfter?: number; full?: string }) {
  const calls: Array<{ method: string; params: Record<string, unknown>; idem?: string }> = []
  const puts: Array<{ stage: string; offset: number; bytes: number }> = []
  const values = new Map<string, Received>()
  const sends = new Map<string, string[]>()
  let connection: FakeConnection | undefined
  let dropAt = options.dropAfter
  let current: { value: Received; offset: number; bytes: number; sent: number; sinceHeld: number } | undefined
  const openSend = (send: string, items: Array<{ size: number; blob: string }>) => {
    let stages = sends.get(send)
    if (!stages) {
      stages = items.map((_, index) => `stg_${(index + 1).toString(16).padStart(32, '0')}`)
      sends.set(send, stages)
      stages.forEach((stage) => values.set(stage, { stage, held: 0, hash: createHash('sha256') }))
    }
    return { state: 'receiving', items: stages.map((stage) => ({ stage, received: values.get(stage)!.held })) }
  }
  const handler = (stream: ServerStream, message: EngineMessage) => {
    const h = message.header
    if (h.t === 'call') {
      const method = h.method as string
      const params = (h.params ?? {}) as Record<string, unknown>
      calls.push({ method, params, ...(typeof h.idem === 'string' ? { idem: h.idem } : {}) })
      if (method === 'net.info') return stream.send({ t: 'result', result: options.info })
      // Not enough free disk for the send: refused as it opens. A thread's refusal carries the computer's words; a bot
      // call's carries only its code and reason, as the computer's engine sends any error.
      if (options.full && method === 'routed.send.open') return stream.send({ t: 'result', result: { ok: false, error: { code: 'stage_no_room', message: options.full } } })
      if (options.full && method === 'bots.send.open') return stream.send({ t: 'error', error: { code: 'conflict', reason: 'stage_no_room' } })
      if (method === 'routed.send.open') return stream.send({ t: 'result', result: { ok: true, result: openSend(params.send as string, params.items as never) } })
      if (method === 'bots.send.open') return stream.send({ t: 'result', result: openSend(params.send as string, params.items as never) })
      if (method === 'routed.orchestrator.send') return stream.send({ t: 'result', result: { ok: true, result: { text: '', silent: false } } })
      if (method === 'routed.queue.enqueue') return stream.send({ t: 'result', result: { ok: true, result: { item: { id: 'q1' } } } })
      if (method === 'bots.chat.send')
        return stream.send({ t: 'result', result: { message: { seq: 9, id: 'bm_1', at: '2026-12-13T13:20:07.845Z', author: 'owner', kind: 'text', text: '', chips: [], clientRequestId: params.clientRequestId } } })
      return stream.send({ t: 'error', error: { code: 'method_not_found' } })
    }
    if (h.t === 'stage.put') {
      const value = values.get(h.stage as string)!
      // A write must go on from what is held: a resumed one starts there, never from 0.
      expect(h.offset).toBe(value.held)
      puts.push({ stage: value.stage, offset: h.offset as number, bytes: h.bytes as number })
      current = { value, offset: h.offset as number, bytes: h.bytes as number, sent: 0, sinceHeld: 0 }
      return
    }
    if (h.t === 'bytes') {
      // The test keeps no bytes: the harness's log of what came is emptied as it goes.
      stream.received.length = 0
      const part = message.parts[0]!
      const put = current!
      put.value.hash.update(part)
      put.value.held += part.byteLength
      put.sent += part.byteLength
      put.sinceHeld += part.byteLength
      // Saved every 256 KiB, as the desktop says it holds them (`uploadSaveBytes`).
      if (put.sinceHeld >= 256 * 1024) {
        put.sinceHeld = 0
        stream.send({ t: 'held', received: put.value.held })
      }
      if (dropAt !== undefined && put.value.held >= dropAt) {
        dropAt = undefined
        connection!.drop('lost')
      }
      return
    }
    if (h.t === 'commit') return stream.send({ t: 'stored', received: current!.value.held })
  }
  return {
    calls,
    puts,
    values,
    handler,
    attach(next: FakeConnection) {
      connection = next
    },
    digestOf(stage: string) {
      return `blb_${values.get(stage)!.hash.copy().digest('hex')}`
    },
  }
}

function session(remote: ReturnType<typeof computer>) {
  const connection = new FakeConnection(remote.handler)
  remote.attach(connection)
  return new RealComputerSession({ nodeId: 'node-1', leaf: new RoutedSessionLink(new EngineClient(connection), FULL) })
}

/**
 * A computer that streams files to disk: files as raw bytes up to 2 GiB each and 4 GiB a message, for threads
 * (`threadFiles.sentFiles`, beside the older form's 18 MiB) and bots (`botFiles`).
 */
const STREAMING = {
  routed: { 'send.open': 1, 'orchestrator.send': 14, 'queue.enqueue': 7 },
  threadFiles: { maxFiles: 10, maxBytes: 18 * MB, sentFiles: { maxFileBytes: 2 * 1024 * MB, maxBytes: 4 * 1024 * MB } },
  bots: { 'bots.send.open': 2, 'bots.chat.send': 5, 'bots.stage': 2 },
  botFiles: { v: 1, maxFileBytes: 2 * 1024 * MB, maxBytes: 4 * 1024 * MB },
}

/** Progress a send reported is in order and ends at the whole size. */
function expectProgress(progress: Array<[number, number]>, size: number) {
  expect(progress.length).toBeGreaterThan(10)
  for (let i = 1; i < progress.length; i++) expect(progress[i]![0]).toBeGreaterThanOrEqual(progress[i - 1]![0])
  expect(progress.every(([, total]) => total === size)).toBe(true)
  expect(progress.at(-1)![0]).toBe(size)
}

describe('large videos from the phone', () => {
  for (const size of [100 * MB, 500 * MB]) {
    it(`sends a ${size / MB} MB video to a thread as raw bytes, a piece at a time`, async () => {
      const remote = computer({ info: STREAMING })
      const phone = session(remote)
      const video = new DiskVideo('clip.mp4', size)
      const progress: Array<[number, number]> = []
      await phone.send('t1', 'Watch this', { files: [video.asFile()], clientRequestId: 'msg-big', onProgress: (sent, total) => progress.push([sent, total]) })

      const opened = remote.calls.find((call) => call.method === 'routed.send.open')!
      expect(opened.params).toEqual({ send: sendIdOf('orchestrator.send', 'msg-big'), method: 'orchestrator.send', items: [{ size, blob: video.digest() }] })
      const sent = remote.calls.find((call) => call.method === 'routed.orchestrator.send')!
      expect(sent.params).toMatchObject({ threadId: 't1', content: 'Watch this', sentFiles: [{ name: 'clip.mp4', stage: `stg_${'1'.padStart(32, '0')}` }] })
      expect(sent.params).not.toHaveProperty('stagedValues')
      // Every byte arrived, in order, and only once.
      expect(remote.puts).toEqual([{ stage: `stg_${'1'.padStart(32, '0')}`, offset: 0, bytes: size }])
      expect(remote.digestOf(`stg_${'1'.padStart(32, '0')}`)).toBe(video.digest())
      // Never read whole: at most one piece at a time, once for the digest and once to send.
      expect(video.largestRead).toBeLessThanOrEqual(FILE_PIECE_BYTES)
      expect(video.bytesRead).toBe(2 * size)
      expectProgress(progress, size)
      phone.close()
    }, 120_000)

    it(`sends a ${size / MB} MB video to a bot as one stream, a piece at a time`, async () => {
      const remote = computer({ info: STREAMING })
      const phone = session(remote)
      const video = new DiskVideo('clip.mp4', size)
      const { subscribeUploads, uploadsNow } = await import('../../../src/connection/uploadProgress')
      const progress: Array<[number, number]> = []
      const off = subscribeUploads(() => {
        const now = uploadsNow().get('bot-big')
        if (now) progress.push([now.sent, now.total])
      })
      await phone.bots!.send('bot-1', '', undefined, 'bot-big', [video.asFile()])
      off()

      const opened = remote.calls.find((call) => call.method === 'bots.send.open')!
      expect(opened.params).toEqual({ botId: 'bot-1', send: sendIdOf('bots.chat.send', 'bot-big'), items: [{ size, blob: video.digest() }] })
      expect(remote.calls.find((call) => call.method === 'bots.chat.send')!.params).toMatchObject({ sent: [{ stage: `stg_${'1'.padStart(32, '0')}`, name: 'clip.mp4' }] })
      expect(remote.digestOf(`stg_${'1'.padStart(32, '0')}`)).toBe(video.digest())
      expect(video.largestRead).toBeLessThanOrEqual(FILE_PIECE_BYTES)
      expect(video.bytesRead).toBe(2 * size)
      expectProgress(progress, size)
      phone.close()
    }, 120_000)
  }

  it('keeps the app running from the start of a large send, while the file is still read for its digest', async () => {
    const { uploadsNow } = await import('../../../src/connection/uploadProgress')
    const remote = computer({ info: STREAMING })
    const phone = session(remote)
    const video = new DiskVideo('clip.mp4', 20 * MB)
    const slice = video.slice.bind(video)
    const during: boolean[] = []
    // Each piece read before the send opens is the digest pass: the send counts as going up already.
    video.slice = (start, end) => {
      if (!remote.calls.some((call) => call.method === 'routed.send.open')) during.push(uploadsNow().has('msg-early'))
      return slice(start, end)
    }
    await phone.send('t1', '', { files: [video.asFile()], clientRequestId: 'msg-early' })
    expect(during.length).toBeGreaterThan(5)
    expect(during.every(Boolean)).toBe(true)
    expect(uploadsNow().has('msg-early')).toBe(false)
    phone.close()
  })

  it('sends a queued message’s pictures as their staged value and its files as raw bytes, in one send', async () => {
    const remote = computer({ info: STREAMING })
    const phone = session(remote)
    const image = { name: 'shot.png', mimeType: 'image/png', data: 'iVBORw0KGgo'.padEnd(4000, 'A') }
    const clip = new DiskVideo('clip.mp4', 3 * MB + 7)
    const notes = new File(['%PDF-1.4 notes'], 'notes.pdf', { type: 'application/pdf' })
    await phone.enqueue('t1', 'Later', { images: [image], files: [clip.asFile(), notes], clientRequestId: 'msg-queue' })

    const opened = remote.calls.find((call) => call.method === 'routed.send.open')!
    const items = opened.params.items as Array<{ size: number; blob: string }>
    expect(opened.params.method).toBe('queue.enqueue')
    expect(items.map((item) => item.size)).toEqual([JSON.stringify([image]).length, 3 * MB + 7, notes.size])
    expect(items[1]!.blob).toBe(clip.digest())
    const queued = remote.calls.find((call) => call.method === 'routed.queue.enqueue')!
    const stage = (n: number) => `stg_${String(n).padStart(32, '0')}`
    expect(queued.params).toMatchObject({
      threadId: 't1',
      content: 'Later',
      stagedValues: { images: stage(1) },
      sentFiles: [{ name: 'clip.mp4', stage: stage(2) }, { name: 'notes.pdf', stage: stage(3) }],
    })
    expect(queued.params).not.toHaveProperty('files')
    expect(remote.digestOf(stage(2))).toBe(clip.digest())
    phone.close()
  })

  it('goes on from what the computer holds after the link drops halfway, without reading the file again from the start', async () => {
    const size = 100 * MB
    const remote = computer({ info: STREAMING, dropAfter: 43 * MB })
    const video = new DiskVideo('clip.mp4', size)
    const first = session(remote)
    await expect(first.send('t1', '', { files: [video.asFile()], clientRequestId: 'msg-drop' })).rejects.toThrow()
    const held = remote.values.get(`stg_${'1'.padStart(32, '0')}`)!.held
    expect(held).toBeGreaterThanOrEqual(43 * MB)
    expect(held).toBeLessThan(size)
    const readBefore = video.bytesRead
    video.reads = []

    // The outbox tries again with the same key, through the session open once the link is back.
    const progress: Array<[number, number]> = []
    const second = session(remote)
    await second.send('t1', '', { files: [video.asFile()], clientRequestId: 'msg-drop', onProgress: (sent, total) => progress.push([sent, total]) })

    expect(remote.puts.map((put) => put.offset)).toEqual([0, held])
    expect(remote.puts[1]!.bytes).toBe(size - held)
    expect(remote.digestOf(`stg_${'1'.padStart(32, '0')}`)).toBe(video.digest())
    // The digest was kept from the first try, and the bytes read again start at the piece holding `held`.
    const from = Math.floor(held / FILE_PIECE_BYTES) * FILE_PIECE_BYTES
    expect(video.reads[0]).toEqual([from, from + FILE_PIECE_BYTES])
    expect(video.bytesRead - readBefore).toBe(size - from)
    // Its progress starts from what was held, not from 0.
    expect(progress[0]).toEqual([held, size])
    expect(progress.at(-1)).toEqual([size, size])
    second.close()
  }, 60_000)

  it('says plainly when the computer has no room for the video, as a refusal that is not tried again', async () => {
    // The words a computer's staging says it in (`stage_no_room`).
    const full = "The computer has 1.2 GB free, which isn't enough for this. Free up some space there and send it again."
    const remote = computer({ info: STREAMING, full })
    const phone = session(remote)
    const thread = await phone.send('t1', '', { files: [new DiskVideo('clip.mp4', 100 * MB).asFile()] }).catch((error: unknown) => error)
    expect(thread).toMatchObject({ code: 'stage_no_room', message: full })
    // A refusal, not a dropped link: the outbox shows it with Retry and Delete instead of trying again by itself.
    expect(isUnreachable(thread)).toBe(false)
    expect(isUncertainSend(thread)).toBe(false)
    const bot = await phone.bots!.send('bot-1', '', undefined, 'bot-full', [new DiskVideo('clip.mp4', 100 * MB).asFile()]).catch((error: unknown) => error)
    expect(bot).toMatchObject({ message: 'The computer doesn’t have enough free space for this. Free up some space there, then send it again.' })
    expect(isUnreachable(bot)).toBe(false)
    expect(remote.puts).toEqual([])
    phone.close()
  })

  it('says an older computer’s limit before anything goes: 18 MB of files in a thread message', async () => {
    const remote = computer({ info: { routed: STREAMING.routed, threadFiles: { maxFiles: 10 } } })
    const phone = session(remote)
    const video = new DiskVideo('clip.mp4', 100 * MB)
    await expect(phone.send('t1', '', { files: [video.asFile()] })).rejects.toThrow('A message takes up to 18 MB of files.')
    expect(remote.calls.map((call) => call.method)).toEqual(['net.info'])
    expect(video.bytesRead).toBe(0)
    phone.close()
  })

  it('keeps the older form and its 18 MB where the calls that name raw files are older, even with sentFiles said', async () => {
    const remote = computer({ info: { ...STREAMING, routed: { 'send.open': 1, 'orchestrator.send': 13, 'queue.enqueue': 6 } } })
    const phone = session(remote)
    const video = new DiskVideo('clip.mp4', 100 * MB)
    await expect(phone.send('t1', '', { files: [video.asFile()] })).rejects.toThrow('A message takes up to 18 MB of files.')
    expect(video.bytesRead).toBe(0)
    phone.close()
  })

  it('follows the limit a computer says for one file', async () => {
    const remote = computer({ info: { ...STREAMING, threadFiles: { ...STREAMING.threadFiles, sentFiles: { maxFileBytes: 64 * MB, maxBytes: 4 * 1024 * MB } } } })
    const phone = session(remote)
    await expect(phone.send('t1', '', { files: [new DiskVideo('clip.mp4', 100 * MB).asFile()] })).rejects.toThrow(
      'clip.mp4 is larger than 64 MB, the most this computer takes in one file.',
    )
    phone.close()
  })

  it('takes a bot file up to what the computer takes: 25 MB, 50 MB from version 2, or what it says', async () => {
    const limitOf = async (info: Record<string, unknown>) => {
      const phone = session(computer({ info }))
      try {
        return await phone.bots!.fileLimit!()
      } finally {
        phone.close()
      }
    }
    expect(await limitOf({ bots: { 'bots.send.open': 1, 'bots.chat.send': 2, 'bots.stage': 1 } })).toBe(25 * MB)
    expect(await limitOf({ bots: { 'bots.send.open': 2, 'bots.chat.send': 5, 'bots.stage': 2 } })).toBe(50 * MB)
    expect(await limitOf(STREAMING)).toBe(2 * 1024 * MB)
    // A `botFiles` the phone can't read is not a limit to follow: the version's still holds.
    expect(await limitOf({ ...STREAMING, botFiles: { v: 1 } })).toBe(50 * MB)
    // Without the one-stream send, the older parts' own limit.
    expect(await limitOf({ bots: { 'bots.stage': 2, 'bots.chat.send': 1 } })).toBe(50 * MB)

    const remote = computer({ info: { bots: { 'bots.send.open': 2, 'bots.chat.send': 5, 'bots.stage': 2 } } })
    const phone = session(remote)
    const video = new DiskVideo('clip.mp4', 100 * MB)
    await expect(phone.bots!.send('bot-1', '', undefined, 'bot-old', [video.asFile()])).rejects.toThrow('clip.mp4 is larger than 50 MB, the most this computer takes in one file.')
    expect(remote.calls.map((call) => call.method)).toEqual(['net.info'])
    expect(video.bytesRead).toBe(0)
    phone.close()
  })
})
