// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { NetError } from '../../src/net/errors'
import { sha256 } from '../../src/net/crypto'
import { DOWNLOAD_PIECE, downloadLimit, filesMessage, IMAGE_PIECE, SessionFiles } from '../../src/connection/workspaceFiles'
import type { HandedFilePiece } from '../../src/connection/handedFiles'

type Handler = (params: Record<string, unknown>) => unknown

const ROWS = { 'files.list': 1, 'files.read': 1, 'files.readAsset': 1 }

function fakeLink(handlers: Record<string, Handler>) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  const link = {
    rpc: vi.fn(async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params })
      const handler = handlers[method]
      if (!handler) throw new NetError('forbidden')
      return handler(params)
    }),
  }
  return { link, calls }
}

const ok = (result: unknown) => ({ ok: true, result })
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')

describe('a thread’s files', () => {
  it('reads an engine link’s answers, which come already unwrapped', async () => {
    const files = new SessionFiles(fakeLink({
      'net.info': () => ({ routed: ROWS }),
      'routed.files.list': () => ({ entries: [{ name: 'a.ts', path: 'a.ts', kind: 'file' }] }),
      'routed.files.read': () => ({ path: 'a.ts', content: 'x' }),
    }).link)
    expect(await files.supported('t1')).toBe(true)
    expect(await files.list('t1', '')).toEqual([{ name: 'a.ts', path: 'a.ts', directory: false }])
    expect(await files.preview('t1', 'a.ts')).toEqual({ kind: 'text', content: 'x' })
  })

  it('lists a folder of the thread with routed.files.list', async () => {
    const { link, calls } = fakeLink({
      'routed.files.list': () => ok({ entries: [{ name: 'src', path: 'src', kind: 'directory' }, { name: 'README.md', path: 'README.md', kind: 'file' }] }),
    })
    const files = new SessionFiles(link)
    expect(await files.list('t1', '')).toEqual([
      { name: 'src', path: 'src', directory: true },
      { name: 'README.md', path: 'README.md', directory: false },
    ])
    expect(calls).toEqual([{ method: 'routed.files.list', params: { threadId: 't1', path: '' } }])
  })

  it('refuses an entry of an unknown kind, and passes on the computer’s refusal', async () => {
    const odd = new SessionFiles(fakeLink({ 'routed.files.list': () => ok({ entries: [{ name: 'x', path: 'x', kind: 'socket' }] }) }).link)
    await expect(odd.list('t1', '')).rejects.toMatchObject({ code: 'bad_request' })
    const refused = new SessionFiles(fakeLink({ 'routed.files.list': () => ({ ok: false, error: { code: 'not_found', message: 'No such folder' } }) }).link)
    const error = await refused.list('t1', 'gone').catch((failure: unknown) => failure)
    expect(error).toMatchObject({ code: 'not_found', message: 'No such folder' })
    expect(filesMessage(error, 'Couldn’t open this folder.')).toBe('No such folder')
  })

  it('reads a file as text, and refuses one with a NUL in it', async () => {
    const { link, calls } = fakeLink({
      'routed.files.read': (params) => ok({ path: params.path, content: params.path === 'a.bin' ? 'a\0b' : 'one\ntwo\n' }),
    })
    const files = new SessionFiles(link)
    expect(await files.preview('t1', 'src/main.ts')).toEqual({ kind: 'text', content: 'one\ntwo\n' })
    expect(calls[0]).toEqual({ method: 'routed.files.read', params: { threadId: 't1', path: 'src/main.ts' } })
    const error = await files.preview('t1', 'a.bin').catch((failure: unknown) => failure)
    expect(filesMessage(error, 'fallback')).toBe('This file has no text preview.')
  })

  it('reads a picture piece by piece with routed.files.readAsset', async () => {
    const size = IMAGE_PIECE + 10
    const bytes = new Uint8Array(size).map((_, index) => index % 251)
    const { link, calls } = fakeLink({
      'routed.files.readAsset': (params) => {
        const offset = params.offset as number
        const piece = bytes.subarray(offset, Math.min(size, offset + (params.length as number)))
        return ok({ path: params.path, size, mtimeMs: 5, mimeType: 'image/png', offset, data: base64(piece) })
      },
    })
    const preview = await new SessionFiles(link).preview('t1', 'assets/Logo.PNG')
    expect(preview.kind).toBe('image')
    if (preview.kind !== 'image') return
    expect(preview.mimeType).toBe('image/png')
    expect(Buffer.from(preview.bytes).equals(Buffer.from(bytes))).toBe(true)
    expect(calls.map((call) => call.params.offset)).toEqual([0, IMAGE_PIECE])
    expect(calls[0].params).toMatchObject({ threadId: 't1', path: 'assets/Logo.PNG', length: IMAGE_PIECE })
  })

  it('stops a picture that changed while it was read, and never shows an SVG', async () => {
    const size = IMAGE_PIECE + 1
    let mtimeMs = 1
    const changing = new SessionFiles(fakeLink({
      'routed.files.readAsset': (params) => {
        const offset = params.offset as number
        return ok({ size, mtimeMs: mtimeMs++, mimeType: 'image/png', offset, data: base64(new Uint8Array(Math.min(IMAGE_PIECE, size - offset))) })
      },
    }).link)
    await expect(changing.preview('t1', 'a.png')).rejects.toMatchObject({ code: 'conflict' })
    const svg = new SessionFiles(fakeLink({ 'routed.files.readAsset': () => ok({ size: 3, mtimeMs: 1, mimeType: 'image/svg+xml', offset: 0, data: base64(new Uint8Array(3)) }) }).link)
    await expect(svg.preview('t1', 'a.webp')).rejects.toMatchObject({ code: 'not_an_image' })
  })

  it('joins a paged reply from routed.page and checks its hash', async () => {
    const whole = new TextEncoder().encode(JSON.stringify(ok({ path: 'big.txt', content: 'x'.repeat(5000) })))
    const pages = [whole.subarray(0, 3000), whole.subarray(3000)]
    const paged = (hash: string) => ({ ok: true, paged: { id: 'p1', bytes: whole.length, pages: 2, sha256: hash } })
    const handlers = {
      'routed.files.read': () => paged(hex(sha256(whole))),
      'routed.page': (params: Record<string, unknown>) => ok({ index: params.index, data: base64(pages[params.index as number]) }),
    }
    const { link, calls } = fakeLink(handlers)
    expect(await new SessionFiles(link).preview('t1', 'big.txt')).toEqual({ kind: 'text', content: 'x'.repeat(5000) })
    expect(calls.slice(1)).toEqual([
      { method: 'routed.page', params: { id: 'p1', index: 0 } },
      { method: 'routed.page', params: { id: 'p1', index: 1 } },
    ])
    const tampered = new SessionFiles(fakeLink({ ...handlers, 'routed.files.read': () => paged('0'.repeat(64)) }).link)
    await expect(tampered.preview('t1', 'big.txt')).rejects.toMatchObject({ code: 'bad_request' })
  })

  it('is offered only when the computer has the rows and lets this phone call them', async () => {
    const list = () => ok({ entries: [] })
    const offered = new SessionFiles(fakeLink({ 'net.info': () => ({ routed: ROWS }), 'routed.files.list': list }).link)
    expect(await offered.supported('t1')).toBe(true)
    const old = new SessionFiles(fakeLink({ 'net.info': () => ({ routed: { 'files.list': 1 } }), 'routed.files.list': list }).link)
    expect(await old.supported('t1')).toBe(false)
    const silent = new SessionFiles(fakeLink({ 'net.info': () => ({}) }).link)
    expect(await silent.supported('t1')).toBe(false)
    const ungranted = new SessionFiles(fakeLink({
      'net.info': () => ({ routed: ROWS }),
      'routed.files.list': () => ({ ok: false, error: { code: 'forbidden', message: 'forbidden', reason: 'capability' } }),
    }).link)
    expect(await ungranted.supported('t1')).toBe(false)
  })

  it('says why a call failed in plain words', () => {
    expect(filesMessage(new NetError('peer_offline'), 'fallback')).toBe('The computer didn’t answer.')
    expect(filesMessage(new NetError('upgrade_required'), 'fallback')).toBe('Update Mousse on this computer to see its files from the phone.')
    expect(filesMessage(new NetError('forbidden', 'forbidden', { reason: 'work_off' }), 'fallback')).toBe('This computer lets this phone view threads only.')
    expect(filesMessage(new Error('boom'), 'Couldn’t open this file.')).toBe('Couldn’t open this file.')
  })
})

describe('downloading a thread’s file', () => {
  const collect = () => {
    const pieces: HandedFilePiece[] = []
    return { pieces, sink: (piece: HandedFilePiece) => { pieces.push(piece) } }
  }

  it('reads a PDF, an Office file, a picture or a video whole with files.readAsset, a piece at a time', async () => {
    const bytes = new Uint8Array(DOWNLOAD_PIECE + 10)
    for (let index = 0; index < bytes.length; index++) bytes[index] = index % 251
    const { link, calls } = fakeLink({
      'routed.files.readAsset': (params) => {
        const offset = params.offset as number
        return ok({ size: bytes.length, mtimeMs: 7, mimeType: 'application/pdf', offset, data: base64(bytes.subarray(offset, offset + (params.length as number))) })
      },
    })
    const { pieces, sink } = collect()
    expect(await new SessionFiles(link).download('t1', 'docs/plan.pdf', sink)).toEqual({ size: bytes.length, mimeType: 'application/pdf' })
    expect(calls.map((call) => call.params)).toEqual([
      { threadId: 't1', path: 'docs/plan.pdf', offset: 0, length: DOWNLOAD_PIECE },
      { threadId: 't1', path: 'docs/plan.pdf', offset: DOWNLOAD_PIECE, length: DOWNLOAD_PIECE },
    ])
    expect(pieces.map((piece) => [piece.offset, piece.bytes, piece.size])).toEqual([[0, DOWNLOAD_PIECE, bytes.length], [DOWNLOAD_PIECE, 10, bytes.length]])
    expect(Buffer.concat(pieces.map((piece) => Buffer.from(piece.data, 'base64'))).equals(Buffer.from(bytes))).toBe(true)
  })

  it('stops between pieces when cancelled, and refuses a file that changed while it came', async () => {
    const bytes = new Uint8Array(DOWNLOAD_PIECE * 2)
    let mtimeMs = 1
    const answer = (params: Record<string, unknown>) => ok({ size: bytes.length, mtimeMs: mtimeMs++, mimeType: 'video/mp4', offset: params.offset, data: base64(bytes.subarray(0, DOWNLOAD_PIECE)) })
    const changing = new SessionFiles(fakeLink({ 'routed.files.readAsset': answer }).link)
    await expect(changing.download('t1', 'clip.mp4', () => undefined)).rejects.toMatchObject({ code: 'file_changed' })

    const steady = (params: Record<string, unknown>) => ok({ size: bytes.length, mtimeMs: 1, mimeType: 'video/mp4', offset: params.offset, data: base64(bytes.subarray(0, DOWNLOAD_PIECE)) })
    const controller = new AbortController()
    const { link, calls } = fakeLink({ 'routed.files.readAsset': steady })
    await expect(new SessionFiles(link).download('t1', 'clip.mp4', () => controller.abort(), controller.signal)).rejects.toMatchObject({ code: 'cancelled' })
    expect(calls).toHaveLength(1)
  })

  it('reads any other file as the text the computer sends, and refuses one that is not text', async () => {
    const { link, calls } = fakeLink({ 'routed.files.read': (params) => ok({ path: params.path, content: params.path === 'bin.dat' ? 'a\0b' : 'héllo\n' }) })
    const files = new SessionFiles(link)
    const { pieces, sink } = collect()
    expect(await files.download('t1', 'notes.md', sink)).toEqual({ size: 7, mimeType: 'text/plain' })
    expect(Buffer.from(pieces[0]!.data, 'base64').toString('utf8')).toBe('héllo\n')
    expect(calls[0]).toEqual({ method: 'routed.files.read', params: { threadId: 't1', path: 'notes.md' } })
    await expect(files.download('t1', 'bin.dat', sink)).rejects.toMatchObject({ code: 'file_refused' })
  })

  it('names the computer’s limits as too large, and a kind it does not send as refused', async () => {
    const refusing = new SessionFiles(fakeLink({
      'routed.files.readAsset': () => ({ ok: false, error: { code: 'internal', message: 'Preview exceeds 100MB limit' } }),
      'routed.files.read': () => ({ ok: false, error: { code: 'internal', message: 'File exceeds 512KB limit' } }),
    }).link)
    await expect(refusing.download('t1', 'big.pdf', () => undefined)).rejects.toMatchObject({ code: 'file_too_large' })
    await expect(refusing.download('t1', 'big.log', () => undefined)).rejects.toMatchObject({ code: 'file_too_large' })
    const odd = new SessionFiles(fakeLink({ 'routed.files.readAsset': () => ({ ok: false, error: { code: 'internal', message: 'This file type does not support binary preview' } }) }).link)
    await expect(odd.download('t1', 'x.png', () => undefined)).rejects.toMatchObject({ code: 'file_refused' })
    expect([downloadLimit('a.log'), downloadLimit('a.pdf'), downloadLimit('a.MOV')]).toEqual(['512 KB', '100 MB', '4 GB'])
  })
})
