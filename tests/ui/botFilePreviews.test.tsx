import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installMatchMedia } from './helpers'
import { fakeFollow } from '../../src/ui/dev/fakeFollow'
import { LONG_PRESS_MS } from '../../src/ui/components/MessageSelection'
import { BOT_FIRST_PAGE_REUSE_MS, BotsUnsupportedError, MAX_BOT_LARGE_READ_BYTES, MAX_BOT_READ_BYTES, parseBotMessage, SessionBots, type BotChatMessage, type ComputerBots, type ListBot } from '../../src/connection/bots'
import type { HandedFilePiece } from '../../src/connection/handedFiles'
import { BotChat } from '../../src/ui/bots/BotChat'
import { BOT_IMAGE_LIMITS, BotFilesComputer, BotImageFiles, BotMarkdownImage, BotOtherFiles, GIF_ANIMATED_BYTES, resetBotFileImages } from '../../src/ui/bots/BotImages'
import { botFileInfo, botFileKind, earlierFiles, inlinePicturePaths, refreshBotFileInfo, resetBotFileInfo, shownFiles, useBotFileInfo } from '../../src/ui/bots/botFiles'
import { resetMadeThumbs } from '../../src/ui/bots/BotFilePreviews'
import { isBotRead } from '../../src/connection/computerStore'
import { MEDIA_THUMB_LIMITS, botMediaKey, clearMediaThumbs, keepMediaThumb, mediaThumb, resetMediaThumbs } from '../../src/ui/lib/mediaThumbs'
import { pauseOtherMedia } from '../../src/ui/lib/playOne'
import { resetReplyFiles } from '../../src/ui/lib/replyFiles'
import { resetBotFiles } from '../../src/ui/bots/saveBotFile'

const pdfFirstPage = vi.hoisted(() => vi.fn(async () => ({ src: 'data:image/jpeg;base64,cGRm', pages: 3 })))
vi.mock('../../src/ui/lib/pdfThumb', () => ({ pdfFirstPage }))
const video = vi.hoisted(() => ({
  readVideoPreview: vi.fn(async () => ({ poster: 'data:image/jpeg;base64,cG9zdGVy', durationMs: 12_000 })),
  readVideoPreviewAt: vi.fn(async () => ({ poster: 'data:image/jpeg;base64,ZGlzaw==', durationMs: 90_000 })),
  videoFrame: vi.fn(async () => new Blob(['frame'], { type: 'image/png' })),
}))
vi.mock('../../src/ui/lib/videoPreview', async (actual) => ({ ...(await actual<typeof import('../../src/ui/lib/videoPreview')>()), ...video }))

const b64 = (text: string) => btoa(text)

function memoryStorage(): Storage {
  const entries = new Map<string, string>()
  return {
    get length() { return entries.size },
    key: (index) => [...entries.keys()][index] ?? null,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => void entries.set(key, String(value)),
    removeItem: (key) => void entries.delete(key),
    clear: () => entries.clear(),
  }
}

/** A computer whose bot files folder holds `files` (place → type and bytes as text). */
function folderBots(files: Record<string, { mime: string; text: string; size?: number }>, extra: Partial<ComputerBots> = {}) {
  const none = vi.fn(async () => { throw new Error('unused') })
  const file = vi.fn(async (_botId: string, path: string) => ({ mime: files[path]!.mime, bytes: new TextEncoder().encode(files[path]!.text) }))
  const fileInfo = vi.fn(async (_botId: string, path: string) => ({ size: files[path]!.size ?? files[path]!.text.length, mime: files[path]!.mime }))
  const filePieces = vi.fn(async (_botId: string, path: string, sink: (piece: HandedFilePiece) => Promise<void> | void) => {
    const entry = files[path]!
    await sink({ offset: 0, size: entry.text.length, data: b64(entry.text), bytes: entry.text.length, mimeType: entry.mime })
    return { size: entry.text.length, mimeType: entry.mime }
  })
  const bots = {
    ...fakeFollow, chat: vi.fn(async () => ({ messages: [] })), send: none, stop: none, stopWork: none, markRead: vi.fn(async () => undefined), answer: none,
    get: vi.fn(async () => { throw new Error('offline') }), pause: none, resume: none, create: none, cancelReminder: none, memory: none,
    forgetMemory: none, removeSchedule: none, revokePermission: none,
    attachment: vi.fn(async () => ({ mimeType: 'image/gif', bytes: new Uint8Array([71, 73, 70]) })),
    file, fileInfo, filePieces, ...extra,
  } as unknown as ComputerBots
  return { bots, file, fileInfo, filePieces }
}

beforeEach(() => {
  installMatchMedia()
  vi.stubGlobal('localStorage', memoryStorage())
  Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() })
})
afterEach(() => {
  resetBotFileImages()
  resetBotFileInfo()
  resetMadeThumbs()
  resetMediaThumbs()
  resetReplyFiles()
  resetBotFiles()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('what each bot file shows as', () => {
  it('previews videos, GIFs, pictures, sounds and PDFs, and never HTML or SVG', () => {
    for (const name of ['a.mp4', 'b.webm', 'c.mov', 'd.M4V']) expect(botFileKind({ name })).toBe('video')
    expect(botFileKind({ name: 'fun.gif' })).toBe('gif')
    expect(botFileKind({ name: 'shot.png' })).toBe('image')
    expect(botFileKind({ name: 'song.mp3' })).toBe('audio')
    expect(botFileKind({ name: 'report.pdf' })).toBe('pdf')
    expect(botFileKind({ name: 'page.html' })).toBe('other')
    expect(botFileKind({ name: 'logo.svg' })).toBe('other')
    // A type that says page or drawing wins over a name that says picture.
    expect(botFileKind({ name: 'trick.png', mime: 'image/svg+xml' })).toBe('other')
    expect(botFileKind({ name: 'trick.pdf', mime: 'text/html' })).toBe('other')
  })

  it('shows each place once per message, and not again a picture its words show', () => {
    const files = [
      { name: 'chart.png', image: true as const, path: 'out/chart.png' },
      { name: 'a.pdf', path: 'out/a.pdf' },
      { name: 'a.pdf', path: 'out/a.pdf' },
      { name: 'note.txt' },
    ]
    const folder = '/home/me/.mousse/bots/files/bot-1'
    expect(inlinePicturePaths(`Here: ![chart](${folder}/out/chart.png)`, 'bot-1')).toEqual(new Set(['out/chart.png']))
    expect(shownFiles(files, `Here: ![chart](${folder}/out/chart.png)`, 'bot-1').map((entry) => entry.index)).toEqual([1, 3])
    expect(shownFiles(files, '', 'bot-1').map((entry) => entry.index)).toEqual([0, 1, 3])
  })

  it('links a picture or video a later bot message sends again to the first message that shows it', () => {
    const repeats = earlierFiles([
      { id: 'm1', author: 'bot', attachments: [{ name: 'a.png', path: 'a.png' }] },
      { id: 'o1', author: 'owner', attachments: [{ name: 'a.png', path: 'a.png' }] },
      { id: 'm2', author: 'bot', attachments: [{ name: 'a.png', path: 'a.png' }, { name: 'b.pdf', path: 'b.pdf' }] },
      // Any other file is a small card each time.
      { id: 'm3', author: 'bot', attachments: [{ name: 'b.pdf', path: 'b.pdf' }] },
    ])
    expect([...repeats.keys()]).toEqual(['m2'])
    expect(repeats.get('m2')).toEqual(new Map([['a.png', 'm1']]))
  })

  it('keeps a preview on screen when older messages with the same file load above it', () => {
    const decided = new Map<string, Map<string, string | null>>()
    const m2 = { id: 'm2', author: 'bot' as const, attachments: [{ name: 'a.png', path: 'a.png' }] }
    const m3 = { id: 'm3', author: 'bot' as const, attachments: [{ name: 'a.png', path: 'a.png' }] }
    expect(earlierFiles([m2], decided).size).toBe(0)
    const m1 = { id: 'm1', author: 'bot' as const, attachments: [{ name: 'a.png', path: 'a.png' }] }
    // m2 was a preview before m1 loaded: it stays one. A new message links to the first preview.
    const repeats = earlierFiles([m1, m2, m3], decided)
    expect(repeats.has('m2')).toBe(false)
    expect(repeats.get('m3')).toEqual(new Map([['a.png', 'm1']]))
    // A link whose message is no longer loaded shows the preview again.
    expect(earlierFiles([m2, m3], decided).has('m3')).toBe(false)
  })

  it('still shows a file its words name only inside code', () => {
    const folder = '/home/me/.mousse/bots/files/bot-1'
    expect(inlinePicturePaths(`Write \`![chart](${folder}/chart.png)\` to show it`, 'bot-1').size).toBe(0)
    expect(inlinePicturePaths(`\`\`\`md\n![chart](${folder}/chart.png)\n\`\`\`\nDone`, 'bot-1').size).toBe(0)
    expect(inlinePicturePaths(`\`code\` and ![chart](${folder}/chart.png)`, 'bot-1')).toEqual(new Set(['chart.png']))
    // An indented block is code too.
    expect(inlinePicturePaths(`    ![chart](${folder}/chart.png)`, 'bot-1').size).toBe(0)
    // A place is read as the chat draws it: decoded once, never twice.
    expect(inlinePicturePaths(`![x](${folder}/a%2520b.png)`, 'bot-1')).toEqual(new Set(['a%20b.png']))
  })
})

describe('reading bot files', () => {
  it('tells a file’s size from its first page alone, and says when it is too large to give', async () => {
    const calls: unknown[] = []
    const bots = new SessionBots(async (method, params) => {
      calls.push([method, params])
      return { size: 30 * 1024 * 1024, offset: 0, mime: 'video/mp4', dataB64: b64('x') }
    })
    expect(await bots.fileInfo('bot-1', 'clip.mp4')).toEqual({ size: 30 * 1024 * 1024, mime: 'video/mp4', head: expect.stringMatching(/^[0-9a-f]{8}$/) })
    expect(calls).toEqual([['bots.chat.file', { botId: 'bot-1', path: 'clip.mp4' }]])
    const refusing = new SessionBots(async () => { throw Object.assign(new Error('too large'), { code: 'too_large' }) })
    expect(await refusing.fileInfo('bot-1', 'huge.mp4')).toEqual({ mime: 'application/octet-stream', tooLarge: true })
  })

  it('reads a file’s first page once for what it is and the read that follows, and asks again after a failure', async () => {
    const calls: unknown[] = []
    let fail = false
    const bots = new SessionBots(async (method, params) => {
      calls.push([method, params])
      if (fail) throw Object.assign(new Error('offline'), { code: 'peer_offline' })
      return { size: 3, offset: 0, mime: 'image/png', dataB64: b64('png') }
    })
    await bots.fileInfo('bot-1', 'a.png')
    expect(new TextDecoder().decode((await bots.file('bot-1', 'a.png')).bytes)).toBe('png')
    expect(calls).toHaveLength(1)
    // Another file, or one whose first page failed, is asked for.
    fail = true
    await expect(bots.fileInfo('bot-1', 'b.png')).rejects.toBeTruthy()
    fail = false
    await bots.file('bot-1', 'b.png')
    expect(calls).toHaveLength(3)
  })

  it('asks for a file’s first page again once the one it read is a few seconds old', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const calls: unknown[] = []
      const bots = new SessionBots(async (method, params) => {
        calls.push([method, params])
        return { size: 3, offset: 0, mime: 'image/png', dataB64: b64('png') }
      })
      await bots.fileInfo('bot-1', 'a.png')
      vi.setSystemTime(Date.now() + BOT_FIRST_PAGE_REUSE_MS + 1)
      await bots.fileInfo('bot-1', 'a.png')
      expect(calls).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('streams a file page by page, up to 50 MB from a computer that gives large files and 25 MB from an older one', async () => {
    const page = 40 * 1024
    const size = page + 10
    const pieces: HandedFilePiece[] = []
    const serve = (version: number, fileSize = size) => new SessionBots(async (method, params) => {
      if (method === 'net.info') return { bots: { 'bots.chat.file': version } }
      const offset = (params.offset as number | undefined) ?? 0
      return { size: fileSize, offset, mime: 'video/mp4', dataB64: btoa(String.fromCharCode(...new Uint8Array(Math.min(page, fileSize - offset)))) }
    })
    expect(await serve(3).filePieces('bot-1', 'clip.mp4', (piece) => { pieces.push(piece) })).toEqual({ size, mimeType: 'video/mp4' })
    expect(pieces.map((piece) => [piece.offset, piece.bytes])).toEqual([[0, page], [page, 10]])
    await expect(serve(3, MAX_BOT_LARGE_READ_BYTES + 1).filePieces('bot-1', 'clip.mp4', () => undefined)).rejects.toMatchObject({ code: 'file_too_large' })
    await expect(serve(2, MAX_BOT_READ_BYTES + 1).filePieces('bot-1', 'clip.mp4', () => undefined)).rejects.toMatchObject({ code: 'file_too_large' })
  })

  it('keeps posters and first pages across runs, letting the oldest go past its budget', () => {
    keepMediaThumb(botMediaKey('node:n1', 'bot-1', 'a.pdf', 10), { src: 'data:image/jpeg;base64,AA==', pages: 2 })
    vi.useFakeTimers()
    for (let index = 0; index < MEDIA_THUMB_LIMITS.entries + 5; index++) keepMediaThumb(botMediaKey('node:n1', 'bot-1', `${index}.mp4`, 1), { src: 'data:image/jpeg;base64,AA==' })
    vi.runAllTimers()
    expect(mediaThumb(botMediaKey('node:n1', 'bot-1', 'a.pdf', 10))).toBeUndefined()
    expect(mediaThumb(botMediaKey('node:n1', 'bot-1', `${MEDIA_THUMB_LIMITS.entries + 4}.mp4`, 1))).toBeDefined()
    const stored = JSON.parse(localStorage.getItem('mousse.mediaThumbs.v1')!) as unknown[]
    expect(stored).toHaveLength(MEDIA_THUMB_LIMITS.entries)
    // A size change is another file: its thumbnail is made again.
    expect(botMediaKey('node:n1', 'bot-1', 'a.pdf', 10)).not.toBe(botMediaKey('node:n1', 'bot-1', 'a.pdf', 11))
  })

  it('waits for the link while it comes back to tell or read a file, as other reads do', () => {
    expect(isBotRead('fileInfo', [])).toBe(true)
    expect(isBotRead('filePieces', [])).toBe(true)
    expect(isBotRead('filePicture', [])).toBe(true)
  })

  it('reads what a file is again when its chat opens, as it may have been written again at its place', async () => {
    const { bots, fileInfo } = folderBots({ 'a.pdf': { mime: 'application/pdf', text: '%PDF' } })
    await botFileInfo(bots, 'bot-1', 'a.pdf')
    await botFileInfo(bots, 'bot-1', 'a.pdf')
    expect(fileInfo).toHaveBeenCalledTimes(1)
    refreshBotFileInfo('bot-1')
    await botFileInfo(bots, 'bot-1', 'a.pdf')
    expect(fileInfo).toHaveBeenCalledTimes(2)
    // A file written again with the same size but other bytes is another file: its poster and copy are made again.
    expect(botMediaKey('node:n1', 'bot-1', 'a.pdf', 10, 'aaaaaaaa')).not.toBe(botMediaKey('node:n1', 'bot-1', 'a.pdf', 10, 'bbbbbbbb'))
  })

  it('keeps what the latest read says of a file when an older read answers after it', async () => {
    const answers: Array<(info: { size: number; mime: string; head: string }) => void> = []
    const { bots, fileInfo } = folderBots({ 'a.pdf': { mime: 'application/pdf', text: '%PDF' } })
    fileInfo.mockImplementation(() => new Promise((resolve) => { answers.push(resolve) }))
    const first = botFileInfo(bots, 'bot-1', 'a.pdf')!
    refreshBotFileInfo('bot-1')
    const second = botFileInfo(bots, 'bot-1', 'a.pdf')!
    answers[1]!({ size: 4, mime: 'application/pdf', head: 'bbbbbbbb' })
    await second
    answers[0]!({ size: 4, mime: 'application/pdf', head: 'aaaaaaaa' })
    await first
    // What a preview shows of it before reading it again is the latest answer.
    function Head() { return <span>{useBotFileInfo(bots, 'bot-1', 'a.pdf', false)?.head}</span> }
    render(<Head />)
    expect(screen.getByText('bbbbbbbb')).toBeInTheDocument()
    expect(fileInfo).toHaveBeenCalledTimes(2)
  })

  it('lets only one video or sound play at a time', () => {
    const first = document.createElement('audio')
    const second = document.createElement('video')
    document.body.append(first, second)
    Object.defineProperty(first, 'paused', { value: false })
    const pause = vi.spyOn(first, 'pause').mockImplementation(() => undefined)
    pauseOtherMedia(second)
    expect(pause).toHaveBeenCalled()
    first.remove()
    second.remove()
  })
})

describe('previews in the chat', () => {
  it('shows a PDF as a card with its first page and page count, drawn once and kept', async () => {
    const { bots, file } = folderBots({ 'out/report.pdf': { mime: 'application/pdf', text: '%PDF-1.7 report' } })
    const view = render(<BotOtherFiles files={[{ name: 'report.pdf', path: 'out/report.pdf' }]} images={false} bots={bots} botId="bot-1" message={{ id: 'm1' }} />)
    const card = await screen.findByRole('button', { name: 'Open report.pdf, 3 pages · 15 B' })
    expect(card.querySelector('img')).toHaveAttribute('src', 'data:image/jpeg;base64,cGRm')
    expect(pdfFirstPage).toHaveBeenCalledTimes(1)
    view.unmount()
    render(<BotOtherFiles files={[{ name: 'report.pdf', path: 'out/report.pdf' }]} images={false} bots={bots} botId="bot-1" message={{ id: 'm2' }} />)
    await screen.findByRole('button', { name: /3 pages/ })
    expect(pdfFirstPage).toHaveBeenCalledTimes(1)
    expect(file).toHaveBeenCalledTimes(1)
  })

  it('shows a file with words as a card that says how it starts, from its first page alone', async () => {
    const calls: string[] = []
    const bots = new SessionBots(async (method, params) => {
      calls.push(`${method} ${params.path as string}`)
      return params.path === 'spent.csv'
        ? { size: 149, offset: 0, mime: 'text/csv', dataB64: b64('Day,Paid'), start: { text: 'Day\tPaid\nMonday\t4200' } }
        // A file with nothing to read, and a start that is not one.
        : { size: 2048, offset: 0, mime: 'application/zip', dataB64: b64('PK'), start: { text: 7 } }
    }) as unknown as ComputerBots
    render(<BotOtherFiles files={[{ name: 'spent.csv', path: 'spent.csv' }, { name: 'photos.zip', path: 'photos.zip' }]} images={false} bots={bots} botId="bot-1" message={{ id: 'm1' }} />)
    const table = await screen.findByRole('button', { name: 'Open spent.csv, 149 B' })
    expect([...table.querySelectorAll('.is-table > span')].map((row) => [...row.children].map((cell) => cell.textContent))).toEqual([['Day', 'Paid'], ['Monday', '4200']])
    expect((await screen.findByRole('button', { name: 'Open photos.zip, 2 KB' })).querySelector('.bot-file-card__words')).toBeNull()
    expect(calls).toEqual(['bots.chat.file spent.csv', 'bots.chat.file photos.zip'])
  })

  it('plays a sound in its card once it is read to the phone', async () => {
    const { bots, filePieces } = folderBots({ 'song.mp3': { mime: 'audio/mpeg', text: 'ID3 song' } })
    render(<BotOtherFiles files={[{ name: 'song.mp3', path: 'song.mp3' }]} images={false} bots={bots} botId="bot-1" message={{ id: 'm1' }} />)
    expect(document.querySelector('audio')).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: 'Play song.mp3' }))
    await waitFor(() => expect(document.querySelector('audio')).toHaveAttribute('src'))
    expect(filePieces).toHaveBeenCalledWith('bot-1', 'song.mp3', expect.any(Function), expect.any(AbortSignal))
  })

  it('plays a sound on its own only after its play button, never after a menu action read it', async () => {
    const { bots } = folderBots({ 'song.mp3': { mime: 'audio/mpeg', text: 'ID3 song' } })
    const view = render(<BotOtherFiles files={[{ name: 'song.mp3', path: 'song.mp3' }]} images={false} bots={bots} botId="bot-1" message={{ id: 'm1' }} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Play song.mp3' }))
    const player = await waitFor(() => {
      const found = document.querySelector('audio')
      expect(found).not.toBeNull()
      return found!
    })
    expect(player.autoplay).toBe(true)
    // Its controls keep their presses: a drag on the seek bar never swipes the message.
    expect(player.closest('[data-own-taps]')).not.toBeNull()
    view.unmount()
    // Shown again (the chat opened again) on the sound already read: it waits for a tap.
    render(<BotOtherFiles files={[{ name: 'song.mp3', path: 'song.mp3' }]} images={false} bots={bots} botId="bot-1" message={{ id: 'm1' }} />)
    await waitFor(() => expect(document.querySelector('audio')).not.toBeNull())
    expect(document.querySelector('audio')!.autoplay).toBe(false)
  })

  it('reads a video whose poster this phone can’t draw once, not each time it comes near', async () => {
    video.readVideoPreview.mockResolvedValueOnce({} as never)
    const { bots, file } = folderBots({ 'odd.mov': { mime: 'video/quicktime', text: 'hevc' } })
    const view = render(<BotImageFiles files={[{ name: 'odd.mov', path: 'odd.mov' }]} bots={bots} botId="bot-1" messageId="m1" />)
    await waitFor(() => expect(video.readVideoPreview).toHaveBeenCalledTimes(1))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    view.unmount()
    render(<BotImageFiles files={[{ name: 'odd.mov', path: 'odd.mov' }]} bots={bots} botId="bot-1" messageId="m2" />)
    await screen.findByRole('button', { name: 'Open Video: odd.mov' })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    expect(file).toHaveBeenCalledTimes(1)
  })

  it('reads a PDF again once the link is back when a read failed, and draws it then', async () => {
    const { bots, file } = folderBots({ 'r.pdf': { mime: 'application/pdf', text: '%PDF' } })
    file.mockRejectedValueOnce(new Error('The computer isn’t reachable.'))
    const view = render(<BotOtherFiles files={[{ name: 'r.pdf', path: 'r.pdf' }]} images={false} bots={bots} botId="bot-1" message={{ id: 'm1' }} />)
    await waitFor(() => expect(file).toHaveBeenCalledTimes(1))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    view.unmount()
    render(<BotOtherFiles files={[{ name: 'r.pdf', path: 'r.pdf' }]} images={false} bots={bots} botId="bot-1" message={{ id: 'm2' }} />)
    await waitFor(() => expect(pdfFirstPage).toHaveBeenCalledTimes(1))
    expect(file).toHaveBeenCalledTimes(2)
  })

  it('still draws a PDF whose preview left and came back while others were being drawn', async () => {
    let release!: () => void
    const { bots, file } = folderBots({ 'a.pdf': { mime: 'application/pdf', text: '%PDF a' }, 'b.pdf': { mime: 'application/pdf', text: '%PDF b' } })
    const read = file.getMockImplementation()!
    file.mockImplementation(async (botId: string, path: string) => {
      if (path === 'a.pdf') await new Promise<void>((resolve) => { release = resolve })
      return read(botId, path)
    })
    render(<BotOtherFiles files={[{ name: 'a.pdf', path: 'a.pdf' }]} images={false} bots={bots} botId="bot-1" message={{ id: 'm1' }} />)
    await waitFor(() => expect(file).toHaveBeenCalledTimes(1))
    const b = render(<BotOtherFiles files={[{ name: 'b.pdf', path: 'b.pdf' }]} images={false} bots={bots} botId="bot-1" message={{ id: 'm2' }} />)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    b.unmount()
    render(<BotOtherFiles files={[{ name: 'b.pdf', path: 'b.pdf' }]} images={false} bots={bots} botId="bot-1" message={{ id: 'm2' }} />)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    await act(async () => { release() })
    await waitFor(() => expect(file).toHaveBeenCalledWith('bot-1', 'b.pdf', undefined, undefined, expect.any(Number)))
    await waitFor(() => expect(pdfFirstPage).toHaveBeenCalledTimes(2))
  })

  it('reads a sound tapped before its size is known once, under the place it keeps', async () => {
    let tell!: () => void
    const { bots, fileInfo, filePieces } = folderBots({ 'song.mp3': { mime: 'audio/mpeg', text: 'ID3' } })
    const info = fileInfo.getMockImplementation()!
    fileInfo.mockImplementation(async (botId: string, path: string) => {
      await new Promise<void>((resolve) => { tell = resolve })
      return info(botId, path)
    })
    render(<BotOtherFiles files={[{ name: 'song.mp3', path: 'song.mp3' }]} images={false} bots={bots} botId="bot-1" message={{ id: 'm1' }} />)
    const play = await screen.findByRole('button', { name: 'Play song.mp3' })
    await waitFor(() => expect(fileInfo).toHaveBeenCalled())
    fireEvent.click(play)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    expect(filePieces).not.toHaveBeenCalled()
    await act(async () => { tell() })
    await waitFor(() => expect(document.querySelector('audio')).not.toBeNull())
    expect(filePieces).toHaveBeenCalledTimes(1)
  })

  it('never plays a sound a Download read after a Play that failed', async () => {
    const { bots, filePieces } = folderBots({ 'song.mp3': { mime: 'audio/mpeg', text: 'ID3' } })
    filePieces.mockRejectedValueOnce(new Error('This file couldn’t be read. Try again.'))
    render(<BotOtherFiles files={[{ name: 'song.mp3', path: 'song.mp3' }]} images={false} bots={bots} botId="bot-1" message={{ id: 'm1' }} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Play song.mp3' }))
    await screen.findByRole('alert')
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Play song.mp3' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /Download/ }))
    await waitFor(() => expect(document.querySelector('audio')).not.toBeNull())
    expect(document.querySelector('audio')!.autoplay).toBe(false)
  })

  it('never begins reading a video whose player was closed while its size was looked up', async () => {
    let tell!: () => void
    const { bots, fileInfo, filePieces } = folderBots({ 'clip.mp4': { mime: 'video/mp4', text: 'mp4', size: 3 } })
    const info = fileInfo.getMockImplementation()!
    fileInfo.mockImplementation(async (botId: string, path: string) => {
      await new Promise<void>((resolve) => { tell = resolve })
      return info(botId, path)
    })
    render(<BotImageFiles files={[{ name: 'clip.mp4', path: 'clip.mp4' }]} bots={bots} botId="bot-1" messageId="m1" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open Video: clip.mp4' }))
    await waitFor(() => expect(document.querySelector('.m-tl-video')).not.toBeNull())
    fireEvent.keyDown(window, { key: 'Escape' })
    await act(async () => { tell() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    expect(filePieces).not.toHaveBeenCalled()
  })

  it('never shows one computer’s PDF first page for another computer’s file of the same name', async () => {
    const one = folderBots({ 'r.pdf': { mime: 'application/pdf', text: '%PDF' } })
    const two = folderBots({ 'r.pdf': { mime: 'application/pdf', text: '%PDF' } })
    render(<BotFilesComputer.Provider value="n1"><BotOtherFiles files={[{ name: 'r.pdf', path: 'r.pdf' }]} images={false} bots={one.bots} botId="bot-1" message={{ id: 'm1' }} /></BotFilesComputer.Provider>)
    await waitFor(() => expect(pdfFirstPage).toHaveBeenCalledTimes(1))
    render(<BotFilesComputer.Provider value="n2"><BotOtherFiles files={[{ name: 'r.pdf', path: 'r.pdf' }]} images={false} bots={two.bots} botId="bot-1" message={{ id: 'm1' }} /></BotFilesComputer.Provider>)
    await waitFor(() => expect(two.file).toHaveBeenCalled())
    await waitFor(() => expect(pdfFirstPage).toHaveBeenCalledTimes(2))
  })

  it('reads a large picture from the files folder once, after learning what it is', async () => {
    let tell!: () => void
    const { bots, file, fileInfo } = folderBots({ 'big.png': { mime: 'image/png', text: 'png' } })
    const info = fileInfo.getMockImplementation()!
    fileInfo.mockImplementation(async (botId: string, path: string) => {
      await new Promise<void>((resolve) => { tell = resolve })
      return { ...(await info(botId, path)), head: 'aaaaaaaa' }
    })
    render(<BotOtherFiles files={[{ name: 'big.png', path: 'big.png' }]} images={false} bots={bots} botId="bot-1" message={{ id: 'm1' }} />)
    await waitFor(() => expect(fileInfo).toHaveBeenCalled())
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    expect(file).not.toHaveBeenCalled()
    await act(async () => { tell() })
    await waitFor(() => expect(file).toHaveBeenCalledTimes(1))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(file).toHaveBeenCalledTimes(1)
  })

  it('draws a PDF again when it is asked for after Clear media cache while its old drawing was still going', async () => {
    let finish!: () => void
    pdfFirstPage.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve({ src: 'data:image/jpeg;base64,b2xk', pages: 1 }) }))
    const { bots } = folderBots({ 'r.pdf': { mime: 'application/pdf', text: '%PDF' } })
    const first = render(<BotOtherFiles files={[{ name: 'r.pdf', path: 'r.pdf' }]} images={false} bots={bots} botId="bot-1" message={{ id: 'm1' }} />)
    await waitFor(() => expect(pdfFirstPage).toHaveBeenCalledTimes(1))
    first.unmount()
    clearMediaThumbs()
    render(<BotOtherFiles files={[{ name: 'r.pdf', path: 'r.pdf' }]} images={false} bots={bots} botId="bot-1" message={{ id: 'm1' }} />)
    await act(async () => { finish() })
    await waitFor(() => expect(pdfFirstPage).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(document.querySelector('.bot-file-card__face img')).toHaveAttribute('src', 'data:image/jpeg;base64,cGRm'))
  })

  it('shows a folder picture drawn small, read while what it is is still being learned, and reads it whole to view', async () => {
    let tell!: () => void
    const { bots, file, fileInfo } = folderBots({ 'big.png': { mime: 'image/png', text: 'whole png' } })
    const info = fileInfo.getMockImplementation()!
    fileInfo.mockImplementation(async (botId: string, path: string) => {
      await new Promise<void>((resolve) => { tell = resolve })
      return { ...(await info(botId, path)), head: 'aaaaaaaa' }
    })
    const filePicture = vi.fn(async () => ({ mime: 'image/webp', bytes: new TextEncoder().encode('small webp'), drawn: true as const }))
    Object.assign(bots, { filePicture })
    render(<BotOtherFiles files={[{ name: 'big.png', path: 'big.png' }]} images={false} bots={bots} botId="bot-1" message={{ id: 'm1' }} />)
    // Both asked at once: the box waits one round trip, not two.
    await waitFor(() => expect(fileInfo).toHaveBeenCalled())
    expect(filePicture).toHaveBeenCalledWith('bot-1', 'big.png', expect.any(Number))
    await act(async () => { tell() })
    const tile = await screen.findByRole('button', { name: 'Open image: big.png' })
    await waitFor(() => expect(tile.querySelector('img')).toHaveAttribute('src', 'blob:x'))
    // The early read is the one shown, never read again, and the whole file only to view it.
    expect(filePicture).toHaveBeenCalledTimes(1)
    expect(file).not.toHaveBeenCalled()
    fireEvent.click(tile)
    await waitFor(() => expect(file).toHaveBeenCalledWith('bot-1', 'big.png', expect.any(Set), expect.any(Function), undefined, { first: true }))
  })

  it('reads a folder picture again when its early read failed, or the chat opened again since', async () => {
    for (const how of ['failed', 'reopened'] as const) {
      resetBotFileImages()
      resetBotFileInfo()
      let tell!: () => void
      const { bots, fileInfo } = folderBots({ 'big.png': { mime: 'image/png', text: 'whole png' } })
      fileInfo.mockImplementation(async () => {
        await new Promise<void>((resolve) => { tell = resolve })
        return { size: 9, mime: 'image/png', head: 'aaaaaaaa' }
      })
      const picture = { mime: 'image/webp', bytes: new TextEncoder().encode('small webp'), drawn: true as const }
      const filePicture = vi.fn(async () => picture)
      if (how === 'failed') filePicture.mockRejectedValueOnce(Object.assign(new Error('offline'), { code: 'peer_offline' }))
      Object.assign(bots, { filePicture })
      const shown = render(<BotOtherFiles files={[{ name: 'big.png', path: 'big.png' }]} images={false} bots={bots} botId="bot-1" message={{ id: 'm1' }} />)
      await waitFor(() => expect(filePicture).toHaveBeenCalledTimes(1))
      await act(async () => { await Promise.resolve() })
      if (how === 'reopened') refreshBotFileInfo('bot-1')
      await act(async () => { tell() })
      await waitFor(() => expect(filePicture).toHaveBeenCalledTimes(2))
      shown.unmount()
    }
  })

  it('shows a picture a reply names in its text drawn small', async () => {
    const { bots, file } = folderBots({ 'chart.png': { mime: 'image/png', text: 'whole png' } })
    const filePicture = vi.fn(async () => ({ mime: 'image/webp', bytes: new TextEncoder().encode('small webp'), drawn: true as const }))
    Object.assign(bots, { filePicture })
    render(<BotMarkdownImage src="/home/me/.mousse/bots/files/bot-1/chart.png" alt="chart" bots={bots} botId="bot-1" />)
    await waitFor(() => expect(filePicture).toHaveBeenCalledWith('bot-1', 'chart.png', expect.any(Number)))
    expect(file).not.toHaveBeenCalled()
  })

  it('reads a large folder picture at once when Load image is tapped, before what it is is known', async () => {
    // Where the webview can't tell what is near the screen, the pictures past the first few wait for a tap.
    const names = Array.from({ length: 8 }, (_, index) => `big${index}.png`)
    const { bots, file, fileInfo } = folderBots(Object.fromEntries(names.map((name) => [name, { mime: 'image/png', text: 'png' }])))
    fileInfo.mockImplementation(() => new Promise(() => undefined))
    render(<BotOtherFiles files={names.map((name) => ({ name, path: name }))} images={false} bots={bots} botId="bot-1" message={{ id: 'm1' }} />)
    const load = (await screen.findAllByRole('button', { name: /^Load image: / }))[0]!
    const name = load.getAttribute('aria-label')!.replace('Load image: ', '')
    fireEvent.click(load)
    await waitFor(() => expect(file).toHaveBeenCalledWith('bot-1', name, expect.anything()))
  })

  it('gives another file a chip with its type icon and size', async () => {
    const { bots } = folderBots({ 'data.zip': { mime: 'application/zip', text: 'PK', size: 2048 } })
    render(<BotOtherFiles files={[{ name: 'data.zip', path: 'data.zip' }]} images={false} bots={bots} botId="bot-1" message={{ id: 'm1' }} />)
    const chip = await screen.findByRole('button', { name: 'Open data.zip, 2 KB' })
    expect(chip.querySelector('svg')).not.toBeNull()
  })

  it('shows a video by a poster made once from it, and plays it full screen with the system’s controls on a tap', async () => {
    const { bots } = folderBots({ 'clip.mp4': { mime: 'video/mp4', text: 'mp4 bytes' } })
    render(<BotImageFiles files={[{ name: 'clip.mp4', path: 'clip.mp4' }]} bots={bots} botId="bot-1" messageId="m1" />)
    const tile = await screen.findByRole('button', { name: 'Open Video: clip.mp4' })
    await waitFor(() => expect(tile.querySelector('img')).toHaveAttribute('src', 'data:image/jpeg;base64,cG9zdGVy'))
    expect(tile).toHaveTextContent('0:12')
    expect(document.querySelector('video')).toBeNull()
    fireEvent.click(tile)
    const player = await waitFor(() => {
      const found = document.querySelector('video')
      expect(found).not.toBeNull()
      return found!
    })
    expect(player).toHaveAttribute('controls')
    expect(player.hasAttribute('autoplay')).toBe(true)
    // A press on the player's controls is the player's: the file menu stays shut.
    fireEvent.contextMenu(player)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('reads a video too large for memory to the phone first, on Load preview, then plays it from there', async () => {
    const { bots, file, filePieces } = folderBots({ 'big.mp4': { mime: 'video/mp4', text: 'big', size: MAX_BOT_READ_BYTES + 1 } })
    render(<BotImageFiles files={[{ name: 'big.mp4', path: 'big.mp4' }]} bots={bots} botId="bot-1" messageId="m1" />)
    const tile = await screen.findByRole('button', { name: 'Open Video: big.mp4' })
    await screen.findByText(/^Load preview · 25\.0 MB$/)
    expect(file).not.toHaveBeenCalled()
    fireEvent.click(tile)
    await waitFor(() => expect(filePieces).toHaveBeenCalled())
    await waitFor(() => expect(tile.querySelector('img')).toHaveAttribute('src', 'data:image/jpeg;base64,ZGlzaw=='))
    expect(screen.queryByText(/Load preview/)).toBeNull()
    fireEvent.click(tile)
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull())
  })

  it('animates a small GIF as it is, drawn only while on screen', async () => {
    const tells: Array<(shown: boolean) => void> = []
    const onScreen = (shown: boolean) => act(() => { for (const tell of tells) tell(shown) })
    class Observer {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        const tell = (shown: boolean) => this.callback([{ isIntersecting: shown, target } as IntersectionObserverEntry], this as unknown as IntersectionObserver)
        tells.push(tell)
        tell(true)
      }
      disconnect() {}
    }
    vi.stubGlobal('IntersectionObserver', Observer)
    const bitmap = vi.fn()
    vi.stubGlobal('createImageBitmap', bitmap)
    const { bots } = folderBots({})
    render(<BotImageFiles files={[{ name: 'fun.gif', image: true }]} bots={bots} botId="bot-1" messageId="m1" />)
    const tile = await screen.findByRole('button', { name: 'Open image: fun.gif' })
    await waitFor(() => expect(tile.querySelector('img')).not.toBeNull())
    // Never scaled: a scaled copy would be its first frame only.
    expect(bitmap).not.toHaveBeenCalled()
    expect(tile).toHaveClass('is-animated')
    onScreen(false)
    expect(tile.querySelector('img')).toBeNull()
    onScreen(true)
    expect(tile.querySelector('img')).not.toBeNull()
    expect(GIF_ANIMATED_BYTES).toBe(8 * 1024 * 1024)
  })

  it('shows a large GIF as its first frame even when it is small on screen, never the whole animation', async () => {
    const bitmap = { width: 200, height: 100, close: vi.fn() }
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap))
    const drawn: unknown[] = []
    class Canvas {
      constructor(public width: number, public height: number) {}
      getContext() { return { drawImage: (...args: unknown[]) => drawn.push(args) } }
      async convertToBlob() { return new Blob(['frame'], { type: 'image/webp' }) }
    }
    vi.stubGlobal('OffscreenCanvas', Canvas)
    const big = new Uint8Array(GIF_ANIMATED_BYTES + 1)
    const { bots } = folderBots({}, { attachment: vi.fn(async () => ({ mimeType: 'image/gif', bytes: big })) as never })
    render(<BotImageFiles files={[{ name: 'big.gif', image: true }]} bots={bots} botId="bot-1" messageId="m1" />)
    const tile = await screen.findByRole('button', { name: /big\.gif/ })
    await waitFor(() => expect(tile.querySelector('img')).not.toBeNull())
    expect(drawn).toHaveLength(1)
    expect(tile).not.toHaveClass('is-animated')
  })

  it('opens a file menu on a long press of a preview, with Copy image for a picture and Save frame for a video', async () => {
    const { bots } = folderBots({ 'clip.mp4': { mime: 'video/mp4', text: 'mp4' } })
    render(<BotImageFiles files={[{ name: 'fun.gif', image: true }, { name: 'clip.mp4', path: 'clip.mp4' }]} bots={bots} botId="bot-1" messageId="m1" />)
    const picture = await screen.findByRole('button', { name: /fun\.gif/ })
    fireEvent.contextMenu(picture)
    let menu = await screen.findByRole('menu', { name: 'fun.gif actions' })
    expect(within(menu).getAllByRole('menuitem').map((item) => item.querySelector('.m-option__title')!.textContent)).toEqual(['Open', 'Download', 'Copy image'])
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu', { name: 'fun.gif actions' })).toBeNull())
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Open Video: clip.mp4' }))
    menu = await screen.findByRole('menu', { name: 'clip.mp4 actions' })
    expect(within(menu).getAllByRole('menuitem').map((item) => item.querySelector('.m-option__title')!.textContent)).toEqual(['Open', 'Download', 'Save frame'])
  })
})

describe('one preview per file in a bot chat', () => {
  const bot: ListBot = { id: 'bot-1', name: 'Pip', description: '', look: { colour: 'amber', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z' }
  const message = (overrides: Partial<BotChatMessage>): BotChatMessage => ({ seq: 1, id: 'm1', at: '2026-11-12T10:00:00.000Z', author: 'bot', kind: 'text', text: 'Here', chips: [], ...overrides })

  it('shows a file sent twice in a message once, and a later message’s video as a link to the first', async () => {
    const files = { 'out/tour.mp4': { mime: 'video/mp4', text: 'mp4' }, 'out/report.pdf': { mime: 'application/pdf', text: '%PDF report' } }
    const { bots } = folderBots(files, {
      chat: vi.fn(async () => ({
        messages: [
          message({ attachments: [{ name: 'report.pdf', path: 'out/report.pdf' }, { name: 'report.pdf', path: 'out/report.pdf' }, { name: 'tour.mp4', path: 'out/tour.mp4' }] }),
          message({ seq: 2, id: 'm2', text: 'Again', attachments: [{ name: 'report.pdf', path: 'out/report.pdf' }, { name: 'tour.mp4', path: 'out/tour.mp4' }] }),
        ],
      })),
    })
    render(<BotChat bot={bot} bots={bots} />)
    const first = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-message-id="m1"]')
      expect(found).not.toBeNull()
      return found!
    })
    expect(within(first).getAllByRole('button', { name: /^Open report\.pdf/ })).toHaveLength(1)
    const later = document.querySelector<HTMLElement>('[data-message-id="m2"]')!
    // A small card is the same card again; only what is large becomes a link.
    expect(within(later).getAllByRole('button', { name: /^Open report\.pdf/ })).toHaveLength(1)
    expect(within(later).queryByRole('button', { name: /^Open Video: tour\.mp4/ })).toBeNull()
    const link = within(later).getByRole('button', { name: 'tour.mp4: same file as above. Show it' })
    const scroll = vi.fn()
    first.scrollIntoView = scroll
    fireEvent.click(link)
    await waitFor(() => expect(scroll).toHaveBeenCalled())
  })

  it('shows a gallery card’s pictures once, in the card, not again among the files', async () => {
    const { bots } = folderBots({})
    ;(bots.chat as ReturnType<typeof vi.fn>).mockResolvedValue({ messages: [message({
      text: 'Two shots',
      cards: [{ type: 'gallery', files: [{ name: 'a.png', index: 0 }, { name: 'b.png', index: 1 }] }],
      attachments: [{ name: 'a.png', image: true, path: 'a.png' }, { name: 'b.png', image: true, path: 'b.png' }],
    })] })
    render(<BotChat bot={bot} bots={bots} />)
    await screen.findByText(/Two shots/)
    await waitFor(() => expect(document.querySelectorAll('[aria-label*="a.png"]').length).toBeGreaterThan(0))
    expect(document.querySelector('.bot-you-files')).toBeNull()
  })

  it('shows a picture its words show inline once, not again among its files', async () => {
    const folder = '/home/me/.mousse/bots/files/bot-1'
    const { bots } = folderBots({ 'chart.png': { mime: 'image/png', text: 'png' } })
    ;(bots.chat as ReturnType<typeof vi.fn>).mockResolvedValue({ messages: [message({ text: `Look ![chart](${folder}/chart.png)`, attachments: [{ name: 'chart.png', image: true, path: 'chart.png' }] })] })
    render(<BotChat bot={bot} bots={bots} />)
    await screen.findByText(/Look/)
    await waitFor(() => expect(document.querySelectorAll('[aria-label*="chart"]')).toHaveLength(1))
  })

  it('keeps the message’s own long press on its words while a preview keeps its own', async () => {
    const { bots } = folderBots({ 'a.pdf': { mime: 'application/pdf', text: '%PDF' } })
    ;(bots.chat as ReturnType<typeof vi.fn>).mockResolvedValue({ messages: [message({ text: 'Your report', attachments: [{ name: 'a.pdf', path: 'a.pdf' }] })] })
    render(<BotChat bot={bot} bots={bots} />)
    const card = await screen.findByRole('button', { name: /^Open a\.pdf/ })
    expect(card.closest('[data-own-taps]')).not.toBeNull()
    const words = screen.getByText('Your report')
    expect(words.closest('[data-own-taps]')).toBeNull()
    vi.useFakeTimers()
    fireEvent.touchStart(words, { touches: [{ identifier: 0, clientX: 80, clientY: 80 }] })
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 10) })
    fireEvent.touchEnd(words, { touches: [], changedTouches: [{ identifier: 0 }] })
    vi.useRealTimers()
    expect(document.querySelector('[data-message-id="m1"]')).toHaveClass('is-selected')
  })
})

describe('an attached picture too large to hand over as the message’s file', () => {
  const tooLarge = () => Object.assign(new Error('too large'), { code: 'too_large' })

  it('shows it drawn small from the files folder, and reads it whole to view full screen', async () => {
    const { bots, file } = folderBots({ 'attachments/2026-12-13/image-1 (2).png': { mime: 'image/png', text: 'whole png' } }, {
      attachment: vi.fn(async () => { throw tooLarge() }),
    })
    const filePicture = vi.fn(async () => ({ mime: 'image/webp', bytes: new TextEncoder().encode('small webp'), drawn: true as const }))
    Object.assign(bots, { filePicture })
    render(<BotImageFiles files={[{ name: 'image-1.png', mime: 'image/png', image: true, path: 'attachments/2026-12-13/image-1 (2).png' }]} bots={bots} botId="bot-1" messageId="m1" />)
    const tile = await screen.findByRole('button', { name: 'Open image: image-1.png' })
    expect(tile.querySelector('img')).toHaveAttribute('src', 'blob:x')
    expect(filePicture).toHaveBeenCalledWith('bot-1', 'attachments/2026-12-13/image-1 (2).png', expect.any(Number))
    expect(file).not.toHaveBeenCalled()
    fireEvent.click(tile)
    await waitFor(() => expect(file).toHaveBeenCalledWith('bot-1', 'attachments/2026-12-13/image-1 (2).png', expect.any(Set), expect.any(Function), undefined, { first: true }))
  })

  it('opens on the small copy with how far the read got, swaps in the full picture, and opens it again at once', async () => {
    let made = 0
    Object.assign(URL, { createObjectURL: vi.fn(() => `blob:${++made}`) })
    const path = 'attachments/2026-12-13/photo.jpg'
    const attachment = vi.fn(async () => { throw tooLarge() })
    const { bots, file } = folderBots({}, { attachment })
    let progress!: (received: number, size: number) => void
    let finish!: () => void
    file.mockImplementation(async (_botId: string, _path: string, _types?: unknown, onProgress?: (received: number, size: number) => void) => {
      progress = onProgress!
      await new Promise<void>((resolve) => { finish = resolve })
      return { mime: 'image/jpeg', bytes: new TextEncoder().encode('whole jpeg') }
    })
    Object.assign(bots, { filePicture: vi.fn(async () => ({ mime: 'image/webp', bytes: new TextEncoder().encode('small webp'), drawn: true as const })) })
    render(<BotImageFiles files={[{ name: 'photo.jpg', mime: 'image/jpeg', image: true, path }]} bots={bots} botId="bot-1" messageId="m1" />)
    const tile = await screen.findByRole('button', { name: 'Open image: photo.jpg' })
    await waitFor(() => expect(tile.querySelector('img')).toHaveAttribute('src', 'blob:1'))
    fireEvent.click(tile)
    // The small copy at once, with a bar that follows the read, and no spinner.
    const viewer = await screen.findByRole('dialog')
    expect(viewer.querySelector('.m-tl-lightbox__preview img')).toHaveAttribute('src', 'blob:1')
    expect(viewer.querySelector('.m-tl-lightbox__state')).toBeNull()
    await waitFor(() => expect(file).toHaveBeenCalled())
    act(() => progress(2_000_000, 4_000_000))
    expect(within(viewer).getByRole('progressbar', { name: 'Loading full picture' })).toHaveAttribute('aria-valuenow', '50')
    // Once refused as too large, the full read goes to the files folder without asking for the attachment again.
    expect(attachment).toHaveBeenCalledTimes(1)
    await act(async () => finish())
    const full = viewer.querySelector('.m-tl-lightbox > img')!
    expect(full).toHaveAttribute('src', 'blob:2')
    expect(full).toHaveAttribute('decoding', 'async')
    expect(within(viewer).queryByRole('progressbar')).toBeNull()
    fireEvent.load(full)
    await waitFor(() => expect(viewer.querySelector('.m-tl-lightbox__preview')).toBeNull())
    fireEvent.click(within(viewer).getByRole('button', { name: 'Close image' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // Kept: the second open shows the full picture at once, with nothing read again.
    fireEvent.click(tile)
    const again = await screen.findByRole('dialog')
    expect(again.querySelector('.m-tl-lightbox > img')).toHaveAttribute('src', 'blob:3')
    expect(within(again).queryByRole('progressbar')).toBeNull()
    expect(file).toHaveBeenCalledTimes(1)
  })

  it('keeps a full picture only once the viewer has drawn it', async () => {
    const path = 'attachments/2026-12-13/photo.jpg'
    const { bots, file } = folderBots({ [path]: { mime: 'image/jpeg', text: 'jpeg' } }, { attachment: vi.fn(async () => { throw tooLarge() }) })
    Object.assign(bots, { filePicture: vi.fn(async () => ({ mime: 'image/webp', bytes: new TextEncoder().encode('small webp'), drawn: true as const })) })
    render(<BotImageFiles files={[{ name: 'photo.jpg', mime: 'image/jpeg', image: true, path }]} bots={bots} botId="bot-1" messageId="m1" />)
    const tile = await screen.findByRole('button', { name: 'Open image: photo.jpg' })
    await waitFor(() => expect(tile.querySelector('img')).toHaveAttribute('src', 'blob:x'))
    const openAndClose = async (draw: boolean) => {
      fireEvent.click(tile)
      const full = await waitFor(() => {
        const element = screen.getByRole('dialog').querySelector('.m-tl-lightbox > img')
        expect(element).toBeTruthy()
        return element!
      })
      if (draw) fireEvent.load(full)
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close image' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    }
    // Read but never drawn: read again on the next open.
    await openAndClose(false)
    await openAndClose(true)
    expect(file).toHaveBeenCalledTimes(2)
    // Drawn: the next open reads nothing.
    await openAndClose(false)
    expect(file).toHaveBeenCalledTimes(2)
  })

  it('lets go of a kept full picture the phone cannot draw, so the next open reads it again', async () => {
    const path = 'attachments/2026-12-13/photo.jpg'
    const { bots, file } = folderBots({ [path]: { mime: 'image/jpeg', text: 'not really a jpeg' } }, { attachment: vi.fn(async () => { throw tooLarge() }) })
    Object.assign(bots, { filePicture: vi.fn(async () => ({ mime: 'image/webp', bytes: new TextEncoder().encode('small webp'), drawn: true as const })) })
    render(<BotImageFiles files={[{ name: 'photo.jpg', mime: 'image/jpeg', image: true, path }]} bots={bots} botId="bot-1" messageId="m1" />)
    const tile = await screen.findByRole('button', { name: 'Open image: photo.jpg' })
    await waitFor(() => expect(tile.querySelector('img')).toHaveAttribute('src', 'blob:x'))
    fireEvent.click(tile)
    const full = await waitFor(() => {
      const element = screen.getByRole('dialog').querySelector('.m-tl-lightbox > img')
      expect(element).toBeTruthy()
      return element!
    })
    fireEvent.error(full)
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('status')).toHaveTextContent("This image can't be shown"))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close image' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(tile)
    await waitFor(() => expect(file).toHaveBeenCalledTimes(2))
  })

  it('lets go of a kept full picture once its thumbnail is read again (it may have been written again)', async () => {
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly report: (entries: Array<{ isIntersecting: boolean }>) => void) {}
      observe() { this.report([{ isIntersecting: true }]) }
      disconnect() {}
    })
    const path = 'attachments/2026-12-13/photo.jpg'
    const { bots, file } = folderBots({ [path]: { mime: 'image/jpeg', text: 'whole jpeg' } }, {
      attachment: vi.fn(async (_botId: string, messageId: string) => {
        if (messageId === 'm1') throw tooLarge()
        return { mimeType: 'image/gif', bytes: new Uint8Array([71, 73, 70]) }
      }) as never,
    })
    const filePicture = vi.fn(async () => ({ mime: 'image/webp', bytes: new TextEncoder().encode('small webp'), drawn: true as const }))
    Object.assign(bots, { filePicture })
    const picture = <BotImageFiles files={[{ name: 'photo.jpg', mime: 'image/jpeg', image: true, path }]} bots={bots} botId="bot-1" messageId="m1" />
    const first = render(picture)
    const tile = await screen.findByRole('button', { name: 'Open image: photo.jpg' })
    await waitFor(() => expect(tile.querySelector('img')).toHaveAttribute('src', 'blob:x'))
    const view = async (draw: boolean) => {
      const full = await waitFor(() => {
        const element = screen.getByRole('dialog').querySelector('.m-tl-lightbox > img')
        expect(element).toBeTruthy()
        return element!
      })
      if (draw) fireEvent.load(full)
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close image' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    }
    // Drawn, so kept: opened again, nothing is read.
    fireEvent.click(tile)
    await view(true)
    fireEvent.click(tile)
    await view(false)
    expect(file).toHaveBeenCalledTimes(1)
    first.unmount()
    // Enough other pictures that its thumbnail is let go.
    const others = Array.from({ length: BOT_IMAGE_LIMITS.entries + 1 }, (_, i) => ({ name: `o${i}.gif`, mime: 'image/gif', image: true }))
    const crowd = render(<BotImageFiles files={others as never} bots={bots} botId="bot-1" messageId="m2" />)
    await waitFor(() => expect(document.querySelectorAll('.bot-images img').length).toBeGreaterThan(BOT_IMAGE_LIMITS.entries))
    crowd.unmount()
    render(picture)
    const again = await screen.findByRole('button', { name: 'Open image: photo.jpg' })
    await waitFor(() => expect(filePicture).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(again.querySelector('img')).toHaveAttribute('src', 'blob:x'))
    fireEvent.click(again)
    await waitFor(() => expect(file).toHaveBeenCalledTimes(2))
  })

  it('keeps nothing from a full read that its thumbnail, read again meanwhile, made out of date', async () => {
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly report: (entries: Array<{ isIntersecting: boolean }>) => void) {}
      observe() { this.report([{ isIntersecting: true }]) }
      disconnect() {}
    })
    const path = 'attachments/2026-12-13/photo.jpg'
    const { bots, file } = folderBots({}, {
      attachment: vi.fn(async (_botId: string, messageId: string) => {
        if (messageId === 'm1') throw tooLarge()
        return { mimeType: 'image/gif', bytes: new Uint8Array([71, 73, 70]) }
      }) as never,
    })
    const finishes: Array<() => void> = []
    file.mockImplementation(async () => {
      await new Promise<void>((resolve) => finishes.push(resolve))
      return { mime: 'image/jpeg', bytes: new TextEncoder().encode('jpeg') }
    })
    const filePicture = vi.fn(async () => ({ mime: 'image/webp', bytes: new TextEncoder().encode('small webp'), drawn: true as const }))
    Object.assign(bots, { filePicture })
    const picture = <BotImageFiles files={[{ name: 'photo.jpg', mime: 'image/jpeg', image: true, path }]} bots={bots} botId="bot-1" messageId="m1" />
    const first = render(picture)
    const tile = await screen.findByRole('button', { name: 'Open image: photo.jpg' })
    await waitFor(() => expect(tile.querySelector('img')).toHaveAttribute('src', 'blob:x'))
    // A full read starts, and the viewer closes before it ends.
    fireEvent.click(tile)
    await waitFor(() => expect(file).toHaveBeenCalledTimes(1))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close image' }))
    first.unmount()
    const others = Array.from({ length: BOT_IMAGE_LIMITS.entries + 1 }, (_, i) => ({ name: `o${i}.gif`, mime: 'image/gif', image: true }))
    const crowd = render(<BotImageFiles files={others as never} bots={bots} botId="bot-1" messageId="m2" />)
    await waitFor(() => expect(document.querySelectorAll('.bot-images img').length).toBeGreaterThan(BOT_IMAGE_LIMITS.entries))
    crowd.unmount()
    // Its thumbnail is read again; only then does the old full read end.
    render(picture)
    await waitFor(() => expect(filePicture).toHaveBeenCalledTimes(2))
    await act(async () => finishes[0]!())
    fireEvent.click(await screen.findByRole('button', { name: 'Open image: photo.jpg' }))
    await waitFor(() => expect(file).toHaveBeenCalledTimes(2))
  })

  it('lets a viewer opened again while the picture is still being read join that read', async () => {
    const path = 'attachments/2026-12-13/photo.jpg'
    const { bots, file } = folderBots({}, { attachment: vi.fn(async () => { throw tooLarge() }) })
    let finish!: () => void
    file.mockImplementation(async () => {
      await new Promise<void>((resolve) => { finish = resolve })
      return { mime: 'image/jpeg', bytes: new TextEncoder().encode('whole jpeg') }
    })
    Object.assign(bots, { filePicture: vi.fn(async () => ({ mime: 'image/webp', bytes: new TextEncoder().encode('small webp'), drawn: true as const })) })
    render(<BotImageFiles files={[{ name: 'photo.jpg', mime: 'image/jpeg', image: true, path }]} bots={bots} botId="bot-1" messageId="m1" />)
    const tile = await screen.findByRole('button', { name: 'Open image: photo.jpg' })
    await waitFor(() => expect(tile.querySelector('img')).toHaveAttribute('src', 'blob:x'))
    fireEvent.click(tile)
    await waitFor(() => expect(file).toHaveBeenCalledTimes(1))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close image' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(tile)
    await screen.findByRole('dialog')
    await act(async () => finish())
    await waitFor(() => expect(screen.getByRole('dialog').querySelector('.m-tl-lightbox > img')).toHaveAttribute('src', 'blob:x'))
    expect(file).toHaveBeenCalledTimes(1)
  })

  it('asks a computer that draws pictures smaller for one that wide, and an older one for the whole file', async () => {
    const calls: Array<[string, Record<string, unknown>]> = []
    const serve = (version: number) => new SessionBots(async (method, params) => {
      calls.push([method, params])
      if (method === 'net.info') return { bots: { 'bots.chat.file': version } }
      return { size: 4, offset: 0, mime: version >= 2 ? 'image/webp' : 'image/png', dataB64: b64('pict'), ...(version >= 2 ? { thumb: { width: 480, height: 320, of: 'h' } } : {}) }
    })
    expect(await serve(4).filePicture('bot-1', 'shot.png', 480)).toMatchObject({ mime: 'image/webp', drawn: true })
    expect(calls.at(-1)).toEqual(['bots.chat.file', { botId: 'bot-1', path: 'shot.png', width: 480 }])
    expect(await serve(1).filePicture('bot-1', 'shot.png', 480)).not.toHaveProperty('drawn')
    expect(calls.at(-1)).toEqual(['bots.chat.file', { botId: 'bot-1', path: 'shot.png' }])
  })

  it('asks a computer that draws attached pictures smaller for one that wide, and an older one for the whole picture', async () => {
    const calls: Array<[string, Record<string, unknown>]> = []
    // Each with its `net.info` already answered (`canReact` asks it), as once its chat page has loaded.
    const serve = async (version: number) => {
      const bots = new SessionBots(async (method, params) => {
        calls.push([method, params])
        if (method === 'net.info') return { bots: { 'bots.chat.attachment': version } }
        const drawn = version >= 2 && params.width !== undefined
        return { size: 4, offset: 0, mime: drawn ? 'image/webp' : 'image/png', dataB64: b64('pict'), ...(drawn ? { thumb: { width: 480, height: 320, of: 'h' } } : {}) }
      })
      await bots.canReact()
      return bots
    }
    expect(await (await serve(2)).attachmentPicture('bot-1', 'm1', 0, 480)).toMatchObject({ mimeType: 'image/webp', drawn: true })
    expect(calls.at(-1)).toEqual(['bots.chat.attachment', { botId: 'bot-1', messageId: 'm1', index: 0, width: 480 }])
    // A picture already that small comes as itself: not a drawing.
    const plain = new SessionBots(async (method) => (method === 'net.info' ? { bots: { 'bots.chat.attachment': 2 } } : { size: 4, offset: 0, mime: 'image/png', dataB64: b64('pict') }))
    await plain.canReact()
    expect(await plain.attachmentPicture('bot-1', 'm1', 0, 480)).not.toHaveProperty('drawn')
    expect(await (await serve(1)).attachmentPicture('bot-1', 'm1', 0, 480)).not.toHaveProperty('drawn')
    expect(calls.at(-1)).toEqual(['bots.chat.attachment', { botId: 'bot-1', messageId: 'm1', index: 0 }])
  })

  it('does not hold an attached picture up for a version check that has not answered: it reads it whole and asks once', async () => {
    const calls: string[] = []
    const bots = new SessionBots(async (method) => {
      calls.push(method)
      if (method === 'net.info') return new Promise(() => {}) // never answers
      return { size: 4, offset: 0, mime: 'image/png', dataB64: b64('pict') }
    })
    expect(await bots.attachmentPicture('bot-1', 'm1', 0, 480)).toMatchObject({ mimeType: 'image/png' })
    expect(await bots.attachmentPicture('bot-1', 'm1', 0, 480)).toMatchObject({ mimeType: 'image/png' })
    expect(calls.filter((call) => call === 'net.info')).toHaveLength(1)
  })

  it('shows an attached picture drawn small, and reads it whole to view full screen', async () => {
    const attachment = vi.fn(async () => ({ mimeType: 'image/png', bytes: new TextEncoder().encode('whole png') }))
    const attachmentPicture = vi.fn(async () => ({ mimeType: 'image/webp', bytes: new TextEncoder().encode('small webp'), drawn: true as const }))
    const { bots } = folderBots({}, { attachment, attachmentPicture } as Partial<ComputerBots>)
    render(<BotImageFiles files={[{ name: 'photo.png', mime: 'image/png', image: true }]} bots={bots} botId="bot-1" messageId="m1" />)
    const tile = await screen.findByRole('button', { name: 'Open image: photo.png' })
    await waitFor(() => expect(tile.querySelector('img')).toHaveAttribute('src', 'blob:x'))
    expect(attachmentPicture).toHaveBeenCalledWith('bot-1', 'm1', 0, expect.any(Number))
    expect(attachment).not.toHaveBeenCalled()
    fireEvent.click(tile)
    await waitFor(() => expect(attachment).toHaveBeenCalledWith('bot-1', 'm1', 0, expect.any(Function), { first: true }))
  })

  it('reads a gallery’s too-large picture from its place too', async () => {
    const parsed = parseBotMessage({ id: 'm1', seq: 1, at: '2026-12-13T10:00:00Z', author: 'bot', kind: 'text', text: '', chips: [],
      cards: [{ type: 'gallery', files: [{ name: 'shot.png', index: 0, path: 'out/shot.png' }] }] })
    expect(parsed?.cards?.[0]).toEqual({ type: 'gallery', files: [{ name: 'shot.png', index: 0, path: 'out/shot.png' }] })
    const { bots } = folderBots({}, { attachment: vi.fn(async () => { throw tooLarge() }) })
    const filePicture = vi.fn(async () => ({ mime: 'image/webp', bytes: new TextEncoder().encode('small webp') }))
    Object.assign(bots, { filePicture })
    render(<BotImageFiles indexedFiles={[{ name: 'shot.png', index: 0, path: 'out/shot.png' }]} bots={bots} botId="bot-1" messageId="m1" />)
    await screen.findByRole('button', { name: 'Open image: shot.png' })
    expect(filePicture).toHaveBeenCalledWith('bot-1', 'out/shot.png', expect.any(Number))
  })

  it('shows only that picture by name when the computer doesn’t hand over its files folder', async () => {
    const { bots, file } = folderBots({}, { attachment: vi.fn(async (_botId: string, _messageId: string, index: number) => {
      if (index === 0) throw tooLarge()
      return { mimeType: 'image/png', bytes: new Uint8Array([1]) }
    }) })
    file.mockRejectedValue(new BotsUnsupportedError())
    render(<BotImageFiles files={[{ name: 'big.png', image: true, path: 'big.png' }, { name: 'small.png', image: true }]} bots={bots} botId="bot-1" messageId="m1" />)
    await screen.findByRole('img', { name: 'big.png (can\'t be shown)' })
    await screen.findByRole('button', { name: 'Open image: small.png' })
  })
})

