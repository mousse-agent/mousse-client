// Images sent from a thread over an engine pairing: the values go ahead as one send (`routed.send.open`, the bytes on
// `mousse.put`), then the call names them in `stagedValues`, as desktop's routed client and the native app send them.
import { describe, expect, it } from 'vitest'
import { RealComputerSession } from '../../../src/connection/computerSession'
import { fromUtf8, utf8 } from '../../../src/net/bytes'
import { sha256 } from '../../../src/net/crypto'
import { EngineClient } from '../../../src/net/engine/client'
import { RoutedSessionLink, sendIdOf, stagedValueOf } from '../../../src/net/engine/routedSession'
import { FakeConnection, type ServerStream } from './harness'
import { fileRefusalOf, isUncertainSend, threadFilesSupportOf, type SendReceipt } from '../../../src/connection/threadFiles'
import type { EngineMessage } from '../../../src/net/engine/frame'
import { FULL } from '../../access'

const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')

interface Call {
  method: string
  params: Record<string, unknown>
  idem?: string
}

/** A desktop owner that takes staged sends: answers `net.info`, `routed.send.open`, `stage.put` and the routed calls. */
function owner(options: { routed?: Record<string, number>; held?: number[]; failFirstPut?: string; threadFiles?: unknown; refuse?: unknown; answerAfterMs?: number; sendResult?: Record<string, unknown>; queuedContent?: string; dropSend?: boolean } = {}) {
  const calls: Call[] = []
  const puts: Array<{ stage: string; offset: number; bytes: number; data: Uint8Array[] }> = []
  let failPut = options.failFirstPut
  const stageOf = (index: number) => `stg_${String(index).repeat(32)}`
  const handler = (stream: ServerStream, message: EngineMessage) => {
    const h = message.header
    if (h.t === 'call') {
      const method = h.method as string
      const params = (h.params ?? {}) as Record<string, unknown>
      calls.push({ method, params, ...(typeof h.idem === 'string' ? { idem: h.idem } : {}) })
      if (method === 'net.info')
        return stream.send({ t: 'result', result: { routed: options.routed ?? { 'send.open': 1, 'orchestrator.send': 13, 'queue.enqueue': 5 }, ...(options.threadFiles ? { threadFiles: options.threadFiles } : {}) } })
      if (method === 'routed.send.open') {
        const items = params.items as Array<{ size: number }>
        const opens = calls.filter((call) => call.method === 'routed.send.open').length
        return stream.send({
          t: 'result',
          result: {
            ok: true,
            result: { state: 'receiving', items: items.map((_, index) => ({ stage: stageOf(index), received: opens === 1 ? (options.held?.[index] ?? 0) : 0 })) },
          },
        })
      }
      if (options.refuse && (method === 'routed.orchestrator.send' || method === 'routed.queue.enqueue')) {
        const answer = () => stream.send({ t: 'result', result: { ok: false, error: options.refuse } })
        if (options.answerAfterMs) return void setTimeout(answer, options.answerAfterMs)
        return answer()
      }
      if (options.dropSend && (method === 'routed.orchestrator.send' || method === 'routed.queue.enqueue'))
        return stream.send({ t: 'error', error: { code: 'peer_offline', reason: 'The computer went offline.' } })
      if (method === 'routed.queue.enqueue') return stream.send({ t: 'result', result: { ok: true, result: { item: { id: 'q1', ...(options.queuedContent ? { content: options.queuedContent } : {}) } } } })
      return stream.send({ t: 'result', result: { ok: true, result: { text: '', silent: false, ...options.sendResult } } })
    }
    if (h.t === 'stage.put') {
      if (failPut) {
        stream.send({ t: 'error', error: { code: 'conflict', reason: failPut } })
        failPut = undefined
        return
      }
      puts.push({ stage: h.stage as string, offset: h.offset as number, bytes: h.bytes as number, data: [] })
      return
    }
    if (h.t === 'bytes') return void puts.at(-1)!.data.push(message.parts[0]!)
    if (h.t === 'commit') {
      const put = puts.at(-1)!
      return stream.send({ t: 'stored', received: put.offset + put.bytes })
    }
  }
  return { calls, puts, handler }
}

function open(handler: (stream: ServerStream, message: EngineMessage) => void) {
  const connection = new FakeConnection(handler)
  const link = new RoutedSessionLink(new EngineClient(connection), FULL)
  return { connection, link, session: new RealComputerSession({ nodeId: 'node-1', leaf: link }) }
}

const joined = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.byteLength
  }
  return out
}

const IMAGE = { name: 'shot.png', mimeType: 'image/png', data: 'iVBORw0KGgo'.padEnd(120_000, 'A') }

describe('staged image sends over an engine pairing', () => {
  it('sends a thread message’s images ahead and names them in stagedValues', async () => {
    const remote = owner()
    const { connection, session } = open(remote.handler)
    await session.send('t1', 'Look', { mode: 'plan', images: [IMAGE] })

    const methods = remote.calls.map((call) => call.method)
    expect(methods).toEqual(['net.info', 'routed.send.open', 'routed.orchestrator.send'])
    expect(methods).not.toContain('routed.attachments.stage')

    const sent = remote.calls.find((call) => call.method === 'routed.orchestrator.send')!
    const value = stagedValueOf([IMAGE])
    const openCall = remote.calls.find((call) => call.method === 'routed.send.open')!
    expect(openCall.params).toEqual({ send: sendIdOf('orchestrator.send', sent.idem!), method: 'orchestrator.send', items: [{ size: value.size, blob: value.blob }] })
    expect(openCall.params.send).toMatch(/^snd_[0-9a-f]{32}$/)
    expect(value.blob).toBe(`blb_${hex(sha256(utf8(JSON.stringify([IMAGE]))))}`)

    expect(sent.params).toEqual({
      threadId: 't1',
      content: 'Look',
      mode: 'plan',
      stagedValues: { images: `stg_${'0'.repeat(32)}` },
      clientRequestId: expect.any(String),
    })
    expect(sent.params).not.toHaveProperty('images')
    expect(sent.params).not.toHaveProperty('attachments')

    // The bytes go on the bulk lane: the JSON text of the images, as the computer reads them back.
    expect(remote.puts).toHaveLength(1)
    expect(remote.puts[0]).toMatchObject({ stage: `stg_${'0'.repeat(32)}`, offset: 0, bytes: value.size })
    expect(JSON.parse(fromUtf8(joined(remote.puts[0]!.data)))).toEqual([IMAGE])
    expect(connection.opened.filter((o) => o.label === 'mousse.put')).toHaveLength(1)
    session.close()
  })

  it('stages a queued message’s images for queue.enqueue', async () => {
    const remote = owner()
    const { session } = open(remote.handler)
    await session.enqueue('t1', 'Later', { images: [IMAGE] })
    const openCall = remote.calls.find((call) => call.method === 'routed.send.open')!
    const queued = remote.calls.find((call) => call.method === 'routed.queue.enqueue')!
    expect(openCall.params.method).toBe('queue.enqueue')
    expect(openCall.params.send).toBe(sendIdOf('queue.enqueue', queued.idem!))
    // The send's key goes with it: the queue's item carries it back.
    expect(queued.params).toEqual({ threadId: 't1', content: 'Later', requestId: queued.idem, stagedValues: { images: `stg_${'0'.repeat(32)}` } })
    session.close()
  })

  it.each(['send', 'enqueue'] as const)('cancels the bulk upload and skips admission when a %s loses its grant', async (method) => {
    const remote = owner()
    const grant = new AbortController()
    let upload: ServerStream | undefined
    const { session } = open((stream, message) => {
      remote.handler(stream, message)
      if (message.header.t === 'bytes') {
        upload = stream
        grant.abort()
      }
    })
    try {
      await expect(session[method]('t1', 'Synthetic attachment', { images: [IMAGE], signal: grant.signal })).rejects.toMatchObject({ code: 'cancelled' })
      expect(upload?.resetReason).toBe('cancelled')
      expect(upload?.received.map(({ header }) => header.t)).not.toContain('commit')
      expect(remote.puts).toHaveLength(1)
      expect(remote.calls.map((call) => call.method)).toEqual(['net.info', 'routed.send.open'])
    } finally {
      session.close()
    }
  })

  it('keeps the message’s own key on every attempt, so a retry goes on as the same send', async () => {
    const remote = owner({ held: [40_000] })
    const { session } = open(remote.handler)
    await session.send('t1', 'Look', { images: [IMAGE], clientRequestId: 'msg-1' })
    const openCall = remote.calls.find((call) => call.method === 'routed.send.open')!
    const sent = remote.calls.find((call) => call.method === 'routed.orchestrator.send')!
    expect(sent.idem).toBe('msg-1')
    expect(openCall.params.send).toBe(sendIdOf('orchestrator.send', 'msg-1'))
    // What the computer held from the attempt before is not sent again.
    expect(remote.puts).toEqual([expect.objectContaining({ offset: 40_000, bytes: stagedValueOf([IMAGE]).size - 40_000 })])
    session.close()
  })

  it.each(['send', 'enqueue'] as const)('reports the bytes of a thread message (%s) by its key while they go up, so the app keeps going in the background', async (way) => {
    const { subscribeUploads, uploadsNow } = await import('../../../src/connection/uploadProgress')
    const remote = owner()
    const { session } = open(remote.handler)
    const seen: Array<number | undefined> = []
    const off = subscribeUploads(() => seen.push(uploadsNow().get('msg-2')?.sent))
    await session[way]('t1', 'Look', { images: [IMAGE], clientRequestId: 'msg-2' })
    off()
    expect(seen[0]).toBe(0)
    expect(seen).toContain(stagedValueOf([IMAGE]).size)
    // Done: nothing of it is going up any more.
    expect(seen.at(-1)).toBeUndefined()
    expect(uploadsNow().has('msg-2')).toBe(false)
    session.close()
  })

  it('sends only the bytes the computer does not hold yet', async () => {
    const remote = owner({ held: [1000] })
    const { session } = open(remote.handler)
    await session.send('t1', 'Look', { images: [IMAGE] })
    const whole = stagedValueOf([IMAGE]).bytes
    expect(remote.puts[0]).toMatchObject({ offset: 1000, bytes: whole.byteLength - 1000 })
    expect(fromUtf8(joined(remote.puts[0]!.data))).toBe(fromUtf8(whole.subarray(1000)))
    session.close()
  })

  it('opens the send again when the computer lost track of the bytes', async () => {
    const remote = owner({ failFirstPut: 'stage_offset' })
    const { session } = open(remote.handler)
    await session.send('t1', 'Look', { images: [IMAGE] })
    expect(remote.calls.filter((call) => call.method === 'routed.send.open')).toHaveLength(2)
    expect(remote.calls.at(-1)!.method).toBe('routed.orchestrator.send')
    session.close()
  })

  it('refuses in plain words when the computer does not take staged sends, and sends nothing', async () => {
    const remote = owner({ routed: { 'orchestrator.send': 13 } })
    const { session } = open(remote.handler)
    await expect(session.send('t1', 'Look', { images: [IMAGE] })).rejects.toThrow('Update Mousse on this computer to send images from the phone.')
    expect(remote.calls.map((call) => call.method)).toEqual(['net.info'])
    session.close()
  })

  it('sends a message without images inline, with no staging', async () => {
    const remote = owner()
    const { session } = open(remote.handler)
    await session.send('t1', 'Hi')
    expect(remote.calls.map((call) => call.method)).toEqual(['routed.orchestrator.send'])
    session.close()
  })
})

const pdf = () => new File(['%PDF-1.4 hello'], 'Q4 report.pdf', { type: 'application/pdf' })
const video = () => new File([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])], 'clip.mp4', { type: 'video/mp4' })

describe('files sent with a thread message over an engine pairing', () => {

  it('sends the files ahead as their own staged value, beside the images', async () => {
    const remote = owner()
    const { session } = open(remote.handler)
    await session.send('t1', 'Look', { images: [IMAGE], files: [pdf(), video()] })
    const sent = remote.calls.find((call) => call.method === 'routed.orchestrator.send')!
    expect(sent.params).toMatchObject({ content: 'Look', stagedValues: { images: `stg_${'0'.repeat(32)}`, files: `stg_${'1'.repeat(32)}` } })
    expect(sent.params).not.toHaveProperty('files')
    const openCall = remote.calls.find((call) => call.method === 'routed.send.open')!
    expect(openCall.params.items).toHaveLength(2)
    // The second value is the files, each `{ name, data }` with its bytes as base64.
    const files = JSON.parse(fromUtf8(joined(remote.puts[1]!.data))) as Array<{ name: string; data: string }>
    expect(files.map((file) => file.name)).toEqual(['Q4 report.pdf', 'clip.mp4'])
    expect(atob(files[0]!.data)).toBe('%PDF-1.4 hello')
    session.close()
  })

  it('sends files alone, with no words, and a queued message gives its id back', async () => {
    const remote = owner()
    const { session } = open(remote.handler)
    expect(await session.enqueue('t1', '', { files: [pdf()] })).toBe('q1')
    const queued = remote.calls.find((call) => call.method === 'routed.queue.enqueue')!
    expect(queued.params).toMatchObject({ content: '', stagedValues: { files: `stg_${'0'.repeat(32)}` } })
    session.close()
  })

  it('reads what the computer takes from net.info: files, videos, the limits and the types', async () => {
    const remote = owner({ threadFiles: { v: 1, maxFiles: 8, maxBytes: 1000, extensions: ['pdf', 'MP4'] } })
    const { session } = open(remote.handler)
    const support = await session.threadFiles()
    expect(support).toMatchObject({ files: true, videos: true, maxFiles: 8, maxBytes: 1000 })
    expect([...support.extensions!]).toEqual(['pdf', 'mp4'])
    // Asked once.
    await session.threadFiles()
    expect(remote.calls.filter((call) => call.method === 'net.info')).toHaveLength(1)
    session.close()
  })

  it('never sends a video to a computer too old for videos, nor files to one too old for files', async () => {
    const videosOff = owner({ routed: { 'send.open': 1, 'orchestrator.send': 11, 'queue.enqueue': 4 } })
    const first = open(videosOff.handler)
    expect(await first.session.threadFiles()).toMatchObject({ files: true, videos: false })
    await expect(first.session.send('t1', 'Look', { files: [video()] })).rejects.toThrow('Update Mousse on this computer to send videos from the phone.')
    expect(videosOff.calls.map((call) => call.method)).toEqual(['net.info'])
    first.session.close()

    const filesOff = owner({ routed: { 'send.open': 1, 'orchestrator.send': 10, 'queue.enqueue': 3 } })
    const second = open(filesOff.handler)
    expect(await second.session.threadFiles()).toMatchObject({ files: false, videos: false })
    await expect(second.session.enqueue('t1', 'Later', { files: [pdf()] })).rejects.toThrow('Update Mousse on this computer to send files from the phone.')
    expect(filesOff.calls.map((call) => call.method)).toEqual(['net.info'])
    second.session.close()
  })

  it('names the file the computer refused', async () => {
    const remote = owner({ refuse: { code: 'file_unsupported', message: 'Q4 report.pdf doesn’t hold what its name says.', details: { file: 'Q4 report.pdf' } } })
    const { session } = open(remote.handler)
    const failure = await session.send('t1', 'Look', { files: [pdf()] }).catch((error: unknown) => error)
    expect(fileRefusalOf(failure)).toEqual({ file: 'Q4 report.pdf', message: 'Q4 report.pdf doesn’t hold what its name says.' })
    expect(fileRefusalOf(new Error('other'))).toBeUndefined()
    session.close()
  })
})

describe('what a computer says its threads take', () => {
  it('needs staged sends and the row versions, and reads `*` as any type', () => {
    const routed = { 'send.open': 1, 'orchestrator.send': 12, 'queue.enqueue': 5 }
    expect(threadFilesSupportOf({ routed }, false)).toMatchObject({ files: false })
    expect(threadFilesSupportOf({ routed: { ...routed, 'send.open': undefined } }, true)).toMatchObject({ files: false })
    expect(threadFilesSupportOf({ routed: { ...routed, 'queue.enqueue': 4 } }, true)).toMatchObject({ files: true, videos: false })
    expect(threadFilesSupportOf({ routed, threadFiles: { extensions: ['pdf'] } }, true).extensions).toEqual(new Set(['pdf']))
    expect(threadFilesSupportOf({ routed, threadFiles: { extensions: ['*'] } }, true).extensions).toBeUndefined()
    expect(threadFilesSupportOf({ routed, threadFiles: { maxFiles: -1, maxBytes: 'big' } }, true)).toMatchObject({ maxFiles: 10, maxBytes: 18 * 1024 * 1024 })
  })

  it('waits for the computer to take a message with files, so a refusal that comes late still reaches the composer', async () => {
    // A slow relay: the computer checks the files and answers after the first moments a send is waited for.
    const remote = owner({ answerAfterMs: 1_800, refuse: { code: 'file_unsupported', message: 'Q4 report.pdf doesn’t hold what its name says.', details: { file: 'Q4 report.pdf' } } })
    const { session } = open(remote.handler)
    const failure = await session.send('t1', 'Look', { files: [pdf()] }).then(() => 'sent', (error: unknown) => error)
    expect(fileRefusalOf(failure)).toEqual({ file: 'Q4 report.pdf', message: 'Q4 report.pdf doesn’t hold what its name says.' })
    session.close()
  })

  it('checks a message’s files against the limits before sending anything, and leaves its pictures to their own', async () => {
    const remote = owner({ threadFiles: { v: 1, maxFiles: 10, maxBytes: 18 * 1024 * 1024 } })
    const { session } = open(remote.handler)
    const pdfs = (count: number) => Array.from({ length: count }, () => pdf())
    await expect(session.send('t1', 'Look', { files: pdfs(11) })).rejects.toThrow('Up to 10 files per message.')
    const large = Object.defineProperty(pdf(), 'size', { value: 18 * 1024 * 1024 + 1 })
    await expect(session.enqueue('t1', 'Later', { files: [large] })).rejects.toThrow('A message takes up to 18 MB of files.')
    expect(remote.calls.map((call) => call.method)).not.toContain('routed.send.open')
    // Pictures do not count toward the files' limits: 16 pictures go, and so do 8 beside 10 files.
    const images = (count: number) => Array.from({ length: count }, (_, index) => ({ ...IMAGE, name: `shot-${index}.png` }))
    await session.enqueue('t1', 'Album', { images: images(16) })
    await session.enqueue('t1', 'Both', { images: images(8), files: pdfs(10) })
    expect(remote.calls.filter((call) => call.method === 'routed.queue.enqueue')).toHaveLength(2)
    session.close()
  })
})

describe('the computer’s answer to a message with files', () => {
  it('tells the sender the run a message started, or the text the computer queued it with', async () => {
    const queued = 'Later\n\n[Attached files: Q4 report.pdf (/tmp/mousse-attachments/t1/1a-Q4 report.pdf)]'
    const remote = owner({ sendResult: { runId: 'run-7', accepted: true }, queuedContent: queued })
    const { session } = open(remote.handler)
    const receipts: SendReceipt[] = []
    await session.send('t1', 'Look', { files: [pdf()], accepted: (receipt) => receipts.push(receipt) })
    await session.enqueue('t1', 'Later', { files: [pdf()], accepted: (receipt) => receipts.push(receipt) })
    expect(receipts).toEqual([{ runId: 'run-7' }, { content: queued }])
    session.close()
  })

  it('says when a send failed in a way that leaves open whether the computer took it', async () => {
    const dropped = owner({ dropSend: true })
    const first = open(dropped.handler)
    expect(isUncertainSend(await first.session.send('t1', 'Look', { files: [pdf()] }).catch((error: unknown) => error))).toBe(true)
    expect(isUncertainSend(await first.session.enqueue('t1', 'Later', { files: [pdf()] }).catch((error: unknown) => error))).toBe(true)
    first.session.close()
    // A refusal is an answer: the computer did not take it.
    const refused = owner({ refuse: { code: 'file_unsupported', message: 'Studio Mac doesn’t take .pdf files.', details: { file: 'Q4 report.pdf' } } })
    const second = open(refused.handler)
    expect(isUncertainSend(await second.session.send('t1', 'Look', { files: [pdf()] }).catch((error: unknown) => error))).toBe(false)
    second.session.close()
    // Words and pictures fail as they always have: the phone says nothing about whether they went.
    const plain = owner({ dropSend: true })
    const third = open(plain.handler)
    expect(isUncertainSend(await third.session.send('t1', 'Look', { images: [IMAGE] }).catch((error: unknown) => error))).toBe(false)
    expect(isUncertainSend(await third.session.enqueue('t1', 'Later').catch((error: unknown) => error))).toBe(false)
    third.session.close()
  })
})
