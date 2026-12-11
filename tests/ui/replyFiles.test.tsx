import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { NetError } from '../../src/net/errors'
import {
  HANDED_FILE_LARGE_PIECE_BYTES,
  HANDED_FILE_PIECE_BYTES,
  handedFilesOf,
  readHandedFile,
  readHandedFileStates,
  type HandedFilePiece,
  type HandedFileRef,
  type HandedFileState,
} from '../../src/connection/handedFiles'
import { toChatItem } from '../../src/connection/timelineItems'
import { ReplyFiles, fileIconOf, forgetReplyFileStates } from '../../src/ui/timeline/ReplyFiles'
import { ThreadPicturesContext, type ThreadPictureSource } from '../../src/ui/timeline/replyImageSources'
import { fetchReplyFile, openTypeOf, replyFileFailure, replyFileState, resetReplyFiles } from '../../src/ui/lib/replyFiles'

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const BYTES = Uint8Array.from({ length: 10 }, (_, index) => index + 1)

let urls = 0
let clicked: string[] = []
beforeEach(() => {
  urls = 0
  clicked = []
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:file-${urls++}`, revokeObjectURL: () => undefined }))
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push(`${this.download} ${this.href}`)
  })
})
afterEach(() => {
  cleanup()
  resetReplyFiles()
  forgetReplyFileStates()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('handedFilesOf', () => {
  it('skips a file whose size is not a number without failing the reply', () => {
    expect(() => handedFilesOf([{ id: 'a', name: 'a.pdf', path: '/a.pdf', size: { toString: null } }])).not.toThrow()
    expect(handedFilesOf([{ id: 'a', name: 'a.pdf', path: '/a.pdf', size: { toString: null } }, { id: 'b', name: 'b.pdf', path: '/b.pdf', size: 5 }]).map((file) => file.id)).toEqual(['b'])
  })

  it('keeps well-formed records without their paths, at most ten', () => {
    const files = handedFilesOf([
      { id: 'hf_1', name: 'app-debug.apk', path: '/tmp/app-debug.apk', size: 150_000_000, modifiedAt: 'x', type: 'other', caption: 'The build' },
      { id: 'hf_2', name: 'shot.png', path: '/tmp/shot.png', size: 10, modifiedAt: 'x', type: 'image' },
      { id: 'hf_3', name: '', path: '/a', size: 1, type: 'other' },
      { id: 'hf_4', name: 'odd', path: '/a', size: -1, type: 'other' },
      'garbage',
      { id: 'hf_5', name: 'what.bin', path: '/a', size: 1, type: 'weird' },
    ])
    expect(files).toEqual([
      { id: 'hf_1', name: 'app-debug.apk', size: 150_000_000, type: 'other', caption: 'The build' },
      { id: 'hf_2', name: 'shot.png', size: 10, type: 'image' },
      { id: 'hf_5', name: 'what.bin', size: 1, type: 'other' },
    ])
    expect(handedFilesOf(Array.from({ length: 12 }, (_, index) => ({ id: `hf_${index}`, name: 'a', size: 1, type: 'other' })))).toHaveLength(10)
  })

  it('shows a file handed twice in one reply once: the same place, size and change time', () => {
    const files = handedFilesOf([
      { id: 'hf_1', name: 'a.pdf', path: '/out/a.pdf', size: 5, modifiedAt: 't1', type: 'pdf' },
      { id: 'hf_2', name: 'a.pdf', path: '/out/a.pdf', size: 5, modifiedAt: 't1', type: 'pdf' },
      { id: 'hf_3', name: 'a.pdf', path: '/out/a.pdf', size: 6, modifiedAt: 't2', type: 'pdf' },
      { id: 'hf_3', name: 'b.pdf', size: 1, type: 'pdf' },
    ])
    expect(files.map((file) => file.id)).toEqual(['hf_1', 'hf_3'])
  })

  it('reaches the timeline on a reply, even one with no words', () => {
    const item = toChatItem({ id: 'm1', role: 'assistant', content: '', timestamp: '2026-12-08T00:00:00Z', handedFiles: [{ id: 'hf_1', name: 'a.apk', path: '/a.apk', size: 3, modifiedAt: 'x', type: 'other' }] })
    expect(item?.handedFiles).toEqual([{ id: 'hf_1', name: 'a.apk', size: 3, type: 'other' }])
    const user = toChatItem({ id: 'u1', role: 'user', content: 'hi', timestamp: '2026-12-08T00:00:00Z', handedFiles: [{ id: 'hf_1', name: 'a', size: 3, type: 'other' }] })
    expect(user?.handedFiles).toBeUndefined()
  })
})

/** A computer that hands `bytes` over in pieces of the asked length. */
function computer(bytes: Uint8Array, options: { mtime?: () => number } = {}) {
  const calls: Array<Record<string, unknown>> = []
  const call = async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, ...params })
    const offset = params.offset as number
    const piece = bytes.slice(offset, offset + (params.length as number))
    return { mimeType: 'application/octet-stream', size: bytes.length, mtimeMs: options.mtime?.() ?? 7, offset, data: b64(piece), changed: false }
  }
  return { call, calls }
}

describe('readHandedFile', () => {
  it('reads a file in pieces from the start, in order, by the reply and the file id', async () => {
    const big = new Uint8Array(HANDED_FILE_PIECE_BYTES + 5)
    big[HANDED_FILE_PIECE_BYTES + 4] = 9
    const { call, calls } = computer(big)
    const pieces: HandedFilePiece[] = []
    const done = await readHandedFile(call, 't1', 'm1', { id: 'hf_1', size: big.length }, (piece) => void pieces.push(piece))
    expect(done).toEqual({ size: big.length, mimeType: 'application/octet-stream' })
    expect(calls.map(({ method, threadId, messageId, fileId, offset, length }) => ({ method, threadId, messageId, fileId, offset, length }))).toEqual([
      { method: 'thread.handedFile', threadId: 't1', messageId: 'm1', fileId: 'hf_1', offset: 0, length: HANDED_FILE_PIECE_BYTES },
      { method: 'thread.handedFile', threadId: 't1', messageId: 'm1', fileId: 'hf_1', offset: HANDED_FILE_PIECE_BYTES, length: HANDED_FILE_PIECE_BYTES },
    ])
    expect(pieces.map((piece) => [piece.offset, piece.bytes])).toEqual([[0, HANDED_FILE_PIECE_BYTES], [HANDED_FILE_PIECE_BYTES, 5]])
  })

  it('asks a file over 25 MB in 1 MiB pieces, as the computer allows', async () => {
    const lengths: number[] = []
    await expect(readHandedFile(async (_method, params) => {
      lengths.push(params.length as number)
      throw new NetError('peer_offline')
    }, 't', 'm', { id: 'hf_1', size: 150 * 1024 * 1024 }, () => undefined)).rejects.toMatchObject({ code: 'peer_offline' })
    expect(lengths).toEqual([HANDED_FILE_LARGE_PIECE_BYTES])
  })

  it('stops when the file changes between pieces, or the answer is broken', async () => {
    let mtime = 1
    const big = new Uint8Array(HANDED_FILE_PIECE_BYTES + 1)
    const { call } = computer(big, { mtime: () => mtime++ })
    await expect(readHandedFile(call, 't', 'm', { id: 'hf_1', size: big.length }, () => undefined)).rejects.toMatchObject({ code: 'file_changed' })
    await expect(readHandedFile(async () => ({ size: 3, offset: 5, data: '' }), 't', 'm', { id: 'hf_1', size: 3 }, () => undefined)).rejects.toMatchObject({ code: 'bad_answer' })
    await expect(readHandedFile(async () => ({ size: 3, offset: 0, data: '%%%%' }), 't', 'm', { id: 'hf_1', size: 3 }, () => undefined)).rejects.toMatchObject({ code: 'bad_answer' })
  })

  it('reads what each file is now', async () => {
    const states = await readHandedFileStates(async (method, params) => {
      expect(method).toBe('thread.handedFileStates')
      expect(params).toEqual({ threadId: 't', messageId: 'm' })
      return { files: [{ id: 'hf_1', state: 'gone' }, { id: 'hf_2', state: 'ready' }, { id: 'hf_3', state: 'odd' }] }
    }, 't', 'm')
    expect([...states]).toEqual([['hf_1', 'gone'], ['hf_2', 'ready']])
  })
})

describe('types and reasons', () => {
  it('opens an .apk in the package installer and a video in the player', () => {
    expect(openTypeOf('app-debug.apk', 'application/octet-stream')).toBe('application/vnd.android.package-archive')
    expect(openTypeOf('clip.MP4')).toBe('video/mp4')
    expect(openTypeOf('blob', 'application/pdf')).toBe('application/pdf')
    expect(fileIconOf({ name: 'a.apk', type: 'other' })).not.toBe(fileIconOf({ name: 'a.bin', type: 'other' }))
  })

  it('names why from the computer’s code', () => {
    expect(replyFileFailure(new NetError('file_not_found'))).toBe('gone')
    expect(replyFileFailure(new NetError('file_refused'))).toBe('refused')
    expect(replyFileFailure(new NetError('peer_offline'))).toBe('offline')
    expect(replyFileFailure(new Error('x'))).toBe('unreadable')
  })
})

const APK: HandedFileRef = { id: 'hf_apk', name: 'app-debug.apk', size: BYTES.length, type: 'other' }
const PICTURE: HandedFileRef = { id: 'hf_pic', name: 'shot.png', size: BYTES.length, type: 'image' }

function source(overrides: Partial<ThreadPictureSource> = {}): ThreadPictureSource {
  return {
    prefix: 'node\nthread\n',
    computer: 'Desk',
    handedFile: async (_messageId, file, sink) => {
      await sink({ offset: 0, size: file.size, data: b64(BYTES), bytes: BYTES.length, mimeType: file.id === 'hf_pic' ? 'image/png' : 'application/octet-stream' })
      return { size: file.size, mimeType: file.id === 'hf_pic' ? 'image/png' : 'application/octet-stream' }
    },
    ...overrides,
  }
}

const renderFiles = (files: HandedFileRef[], value: ThreadPictureSource | undefined) =>
  render(
    <ThreadPicturesContext.Provider value={value}>
      <ReplyFiles files={files} messageId="m1" />
    </ThreadPicturesContext.Provider>,
  )

describe('reply file cards', () => {
  it('shows each file with its name and size, and gets and opens it on a tap', async () => {
    const handedFile = vi.fn(source().handedFile!)
    renderFiles([APK], source({ handedFile }))
    expect(screen.getByRole('list', { name: 'Attached file' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Get app-debug.apk, 10 B' }))
    await screen.findByRole('button', { name: 'Open app-debug.apk' })
    expect(handedFile).toHaveBeenCalledWith('m1', APK, expect.any(Function), expect.any(AbortSignal))
    // On the web a fetched file downloads under its own name.
    expect(clicked).toEqual(['app-debug.apk blob:file-0'])
    expect(screen.getByRole('button', { name: 'Share app-debug.apk' })).toBeInTheDocument()
  })

  it('shows progress while a file comes, and stops on a second tap', async () => {
    let next!: () => void
    const handedFile = vi.fn(async (_m: string, file: Pick<HandedFileRef, 'id' | 'size'>, sink: (piece: HandedFilePiece) => Promise<void> | void, signal?: AbortSignal) => {
      await sink({ offset: 0, size: 4, data: b64(BYTES.slice(0, 1)), bytes: 1, mimeType: 'application/octet-stream' })
      await new Promise<void>((resolve) => { next = resolve })
      if (signal?.aborted) throw new NetError('cancelled')
      return { size: file.size, mimeType: 'application/octet-stream' }
    })
    renderFiles([{ ...APK, size: 4 }], source({ handedFile }))
    fireEvent.click(screen.getByRole('button', { name: 'Get app-debug.apk, 4 B' }))
    expect(await screen.findByRole('progressbar', { name: 'Getting app-debug.apk' })).toHaveAttribute('aria-valuenow', '25')
    fireEvent.click(screen.getByRole('button', { name: 'Stop getting app-debug.apk, 25%' }))
    await act(async () => next())
    expect(await screen.findByRole('button', { name: 'Get app-debug.apk again, 4 B' })).toBeInTheDocument()
    expect(clicked).toEqual([])
  })

  it('opens a picture in the viewer', async () => {
    renderFiles([PICTURE], source())
    fireEvent.click(screen.getByRole('button', { name: 'Get shot.png, 10 B' }))
    await waitFor(() => expect(screen.getByRole('dialog').querySelector('img')).toHaveAttribute('src', 'blob:file-0'))
    expect(clicked).toEqual([])
  })

  it('says why a file could not be had, with a way to try again when that may help', async () => {
    renderFiles([APK], source({ handedFile: async () => { throw new NetError('peer_offline') } }))
    fireEvent.click(screen.getByRole('button', { name: 'Get app-debug.apk, 10 B' }))
    expect(await screen.findByText('Desk is offline')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Get app-debug.apk again, 10 B' })).toBeInTheDocument()
  })

  it('points to the computer when a file was handed before phones could read it', async () => {
    renderFiles([APK], source({ handedFile: async () => { throw new NetError('file_refused', 'x', { reason: 'unchecked' }) } }))
    fireEvent.click(screen.getByRole('button', { name: 'Get app-debug.apk, 10 B' }))
    expect(await screen.findByText('Get it on Desk')).toBeInTheDocument()
  })

  it('shows a gone file, and one the phone can’t read, without an action', async () => {
    const handedFileStates = vi.fn(async () => new Map<string, HandedFileState>([['hf_apk', 'gone'], ['hf_pic', 'changed']]))
    renderFiles([APK, PICTURE], source({ handedFileStates }))
    expect(await screen.findByText('No longer on Desk')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /app-debug\.apk/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Get shot.png, 10 B' })).toHaveTextContent('Changed since')
    cleanup()
    renderFiles([APK], { prefix: 'n\nt\n', computer: 'Desk' })
    expect(screen.getByText('Get it on Desk')).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('fetched files in a browser', () => {
  it('keeps one in memory at a time: fetching another lets the last one go', async () => {
    const revoked: string[] = []
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:file-${urls++}`, revokeObjectURL: (url: string) => revoked.push(url) }))
    const read = async (sink: (piece: HandedFilePiece) => Promise<void> | void) => {
      await sink({ offset: 0, bytes: BYTES.length, size: BYTES.length, data: b64(BYTES), mimeType: 'application/octet-stream' })
      return { size: BYTES.length, mimeType: 'video/mp4' }
    }
    const first = await fetchReplyFile('a', { name: 'a.mp4', size: BYTES.length }, read)
    expect(first).toMatchObject({ step: 'ready', url: 'blob:file-0' })
    await fetchReplyFile('b', { name: 'b.mp4', size: BYTES.length }, read)
    // Ten 18 MB clips opened one after another never hold more than one.
    expect(revoked).toEqual(['blob:file-0'])
    expect(replyFileState('a').step).toBe('idle')
    expect(replyFileState('b')).toMatchObject({ step: 'ready', url: 'blob:file-1' })
  })

  it('keeps only the newest of two fetches that overlap, whichever ends first', async () => {
    for (const newestFirst of [true, false]) {
      resetReplyFiles()
      const made: string[] = []
      const revoked: string[] = []
      vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => { made.push(`blob:file-${urls}`); return `blob:file-${urls++}` }, revokeObjectURL: (url: string) => revoked.push(url) }))
      const gates: Record<string, () => void> = {}
      const read = (name: string) => async (sink: (piece: HandedFilePiece) => Promise<void> | void) => {
        await new Promise<void>((resolve) => (gates[name] = resolve))
        await sink({ offset: 0, bytes: BYTES.length, size: BYTES.length, data: b64(BYTES), mimeType: 'application/octet-stream' })
        return { size: BYTES.length, mimeType: 'video/mp4' }
      }
      const older = fetchReplyFile('a', { name: 'a.mp4', size: BYTES.length }, read('a'))
      const newer = fetchReplyFile('b', { name: 'b.mp4', size: BYTES.length }, read('b'))
      await vi.waitFor(() => expect(Object.keys(gates)).toHaveLength(2))
      if (newestFirst) {
        gates.b!()
        await newer
        gates.a!()
        await older
      } else {
        gates.a!()
        await older
        gates.b!()
        await newer
      }
      // One file held, the newest: the older one is read again when tapped.
      expect(made.filter((url) => !revoked.includes(url))).toHaveLength(1)
      expect(replyFileState('a').step).toBe('idle')
      expect(replyFileState('b')).toMatchObject({ step: 'ready' })
    }
  })
})
