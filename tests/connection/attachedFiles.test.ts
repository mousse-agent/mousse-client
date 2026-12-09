import { describe, expect, it } from 'vitest'
import { NetError } from '../../src/net/errors'
import { ATTACHED_FILE_MAX_BYTES, isThreadAttachmentPath, readAttachedFile } from '../../src/connection/attachedFiles'
import { withoutAttachedFiles } from '../../src/connection/attachedFilesMarker'
import type { HandedFilePiece } from '../../src/connection/handedFiles'
import { replyFileFailure } from '../../src/ui/lib/replyFiles'

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const PATH = '/tmp/mousse-attachments/t1/9f-clip.mp4'

/** A computer that answers `thread.attachedFile` in pages of `page` bytes, each after `delay(offset)` ms. */
function computer(bytes: Uint8Array, options: { page?: number; mtime?: (offset: number) => number; delay?: (offset: number) => number } = {}) {
  const page = options.page ?? 4
  const calls: Array<Record<string, unknown>> = []
  const call = async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, ...params })
    const offset = params.offset as number
    const wait = options.delay?.(offset) ?? 0
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait))
    return { name: 'clip.mp4', mime: 'video/mp4', size: bytes.length, offset, dataB64: b64(bytes.slice(offset, offset + page)), mtimeMs: options.mtime?.(offset) ?? 7 }
  }
  return { call, calls }
}

const BYTES = Uint8Array.from({ length: 10 }, (_, index) => index + 1)

describe('isThreadAttachmentPath', () => {
  it('takes only a file directly in the thread’s attachment folder, by an absolute path', () => {
    expect(isThreadAttachmentPath('t1', '/tmp/mousse-attachments/t1/9f-clip.mp4')).toBe(true)
    expect(isThreadAttachmentPath('t1', 'C:\\Users\\Ada\\AppData\\Local\\Temp\\mousse-attachments\\t1\\9f-clip.mp4')).toBe(true)
    expect(isThreadAttachmentPath('t1', '\\\\server\\share\\mousse-attachments\\t1\\a.pdf')).toBe(true)
    expect(isThreadAttachmentPath('t1', '/tmp/mousse-attachments/t2/a.pdf')).toBe(false)
    expect(isThreadAttachmentPath('t1', '/tmp/mousse-attachments/t1/sub/a.pdf')).toBe(false)
    expect(isThreadAttachmentPath('t1', 'mousse-attachments/t1/a.pdf')).toBe(false)
    expect(isThreadAttachmentPath('t1', '/tmp/mousse-attachments/t1/..')).toBe(false)
    expect(isThreadAttachmentPath('../t1', '/tmp/mousse-attachments/../t1/a.pdf')).toBe(false)
    expect(isThreadAttachmentPath('t1', '/home/ada/notes.pdf')).toBe(false)
  })
})

describe('readAttachedFile', () => {
  it('reads the file whole by its path, a few pages at once, and hands the pieces over in order', async () => {
    // Later pages answer first: the pieces still reach the sink in order.
    const { call, calls } = computer(BYTES, { delay: (offset) => (offset === 4 ? 20 : 0) })
    const pieces: HandedFilePiece[] = []
    const done = await readAttachedFile(call, 't1', PATH, (piece) => void pieces.push(piece), undefined, { pagesAtOnce: 2 })
    expect(done).toEqual({ size: 10, mimeType: 'video/mp4', name: 'clip.mp4' })
    expect(calls).toEqual([
      { method: 'thread.attachedFile', threadId: 't1', path: PATH, offset: 0 },
      { method: 'thread.attachedFile', threadId: 't1', path: PATH, offset: 4 },
      { method: 'thread.attachedFile', threadId: 't1', path: PATH, offset: 8 },
    ])
    expect(pieces.map((piece) => [piece.offset, piece.bytes, piece.size, piece.mimeType])).toEqual([
      [0, 4, 10, 'video/mp4'],
      [4, 4, 10, 'video/mp4'],
      [8, 2, 10, 'video/mp4'],
    ])
    expect(Buffer.concat(pieces.map((piece) => Buffer.from(piece.data, 'base64')))).toEqual(Buffer.from(BYTES))
  })

  it('stops when the file changes between pages, says too large or broken, and stops when asked', async () => {
    const changing = computer(BYTES, { mtime: (offset) => (offset === 8 ? 9 : 7) })
    await expect(readAttachedFile(changing.call, 't1', PATH, () => undefined)).rejects.toMatchObject({ code: 'file_changed' })
    const huge = async (_method: string, params: Record<string, unknown>) => ({ name: 'big.mp4', mime: 'video/mp4', size: ATTACHED_FILE_MAX_BYTES + 1, offset: params.offset, dataB64: b64(new Uint8Array(4)) })
    await expect(readAttachedFile(huge, 't1', PATH, () => undefined)).rejects.toMatchObject({ code: 'file_too_large' })
    const misplaced = async () => ({ name: 'a', mime: 'video/mp4', size: 3, offset: 5, dataB64: '' })
    await expect(readAttachedFile(misplaced, 't1', PATH, () => undefined)).rejects.toMatchObject({ code: 'bad_answer' })
    const garbled = async () => ({ name: 'a', mime: 'video/mp4', size: 3, offset: 0, dataB64: '%%%%' })
    await expect(readAttachedFile(garbled, 't1', PATH, () => undefined)).rejects.toMatchObject({ code: 'bad_answer' })
    const controller = new AbortController()
    const { call, calls } = computer(BYTES)
    await expect(readAttachedFile(call, 't1', PATH, () => controller.abort(), controller.signal)).rejects.toMatchObject({ code: 'cancelled' })
    expect(calls.length).toBeLessThan(4)
  })

  it('asks a page again while the computer is busy', async () => {
    let busy = 1
    const { call } = computer(BYTES)
    const pieces: number[] = []
    await readAttachedFile(
      async (method, params) => {
        if (params.offset === 4 && busy-- > 0) throw new NetError('rate_limited')
        return call(method, params)
      },
      't1',
      PATH,
      (piece) => void pieces.push(piece.offset),
      undefined,
      { busyWaitsMs: [0] },
    )
    expect(pieces).toEqual([0, 4, 8])
  })

  it('names a computer that refuses the read as too old to open it from the phone', async () => {
    const refused = readAttachedFile(async () => {
      throw new NetError('unknown_method')
    }, 't1', PATH, () => undefined)
    await expect(refused).rejects.toMatchObject({ code: 'unknown_method' })
    const reason = replyFileFailure(await refused.catch((error: unknown) => error))
    expect(reason).toBe('update')
    expect(replyFileFailure(new NetError('upgrade_required'))).toBe('update')
  })
})

describe('withoutAttachedFiles', () => {
  it('takes the marker out of a queued message’s text and counts its files', () => {
    expect(withoutAttachedFiles('Look at these\n\n[Attached files: a.mp4 (/tmp/mousse-attachments/t1/1-a.mp4), b.pdf (/tmp/mousse-attachments/t1/2-b.pdf)]')).toEqual({
      text: 'Look at these',
      files: [
        { name: 'a.mp4', path: '/tmp/mousse-attachments/t1/1-a.mp4' },
        { name: 'b.pdf', path: '/tmp/mousse-attachments/t1/2-b.pdf' },
      ],
    })
    expect(withoutAttachedFiles('  plain words  ')).toEqual({ text: '  plain words  ', files: [] })
  })

  it('reads the computer’s files line even after a code block the words leave open', () => {
    const text = 'Here is how it starts:\n```ts\nconst a = 1\n\n[Attached files: a.pdf (/tmp/mousse-attachments/t1/1-a.pdf)]'
    expect(withoutAttachedFiles(text)).toEqual({ text: 'Here is how it starts:\n```ts\nconst a = 1', files: [{ name: 'a.pdf', path: '/tmp/mousse-attachments/t1/1-a.pdf' }] })
    // A line pasted inside a closed code block is still the person's text.
    const pasted = 'A log:\n```\n[Attached files: b.pdf (/tmp/b.pdf)]\n```'
    expect(withoutAttachedFiles(pasted)).toEqual({ text: pasted, files: [] })
  })
})
