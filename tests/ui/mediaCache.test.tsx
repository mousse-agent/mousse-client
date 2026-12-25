import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ChatItem, ThreadDisplayState } from '../../src/connection/types'
import type { HandedFilePiece } from '../../src/connection/handedFiles'
import type { ComputerBots } from '../../src/connection/bots'
import { formatAttachedFilesMarker } from '../../src/connection/attachedFilesMarker'
import { fakeFollow } from '../../src/ui/dev/fakeFollow'
import { Timeline } from '../../src/ui/timeline/Timeline'
import { ThreadPicturesContext, type ThreadPictureSource } from '../../src/ui/timeline/replyImageSources'
import { keepSentAttachments, resetSentAttachments, sentFileMediaKey } from '../../src/ui/lib/sentAttachments'
import { fetchReplyFile, replyFileState, resetReplyFiles } from '../../src/ui/lib/replyFiles'
import { MEDIA_CACHE_LIMIT, cachedMedia, clearMediaCache, hasCachedMedia, keepMedia, mediaCacheBytes, resetMediaCacheMemory } from '../../src/ui/lib/mediaCache'
import { BotFilesComputer, BotImageFiles, BotOtherFiles } from '../../src/ui/bots/BotImages'
import { botFileMediaKey, forgetSentBotFiles, keepSentBotFiles, resetBotFiles } from '../../src/ui/bots/saveBotFile'
import { Outbox } from '../../src/connection/outbox'
import { LinkDownError } from '../../src/connection/types'
import type { ListBot } from '../../src/connection/bots'
import { BotChat } from '../../src/ui/bots/BotChat'
import { fakeIndexedDb } from './fakeIndexedDb'
import { botMediaKey, keepMediaThumb, mediaThumb, resetMediaThumbs } from '../../src/ui/lib/mediaThumbs'
import { refreshBotFileInfo, resetBotFileInfo } from '../../src/ui/bots/botFiles'
import { installMatchMedia, renderApp } from './helpers'
import { ConnectionProvider } from '../../src/ui/hooks/connection'

const FOLDER = '/tmp/mousse-attachments/t1'
const VIDEO = `${FOLDER}/1a-site-walkthrough.mp4`
const idle: ThreadDisplayState = { questions: [] }
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')

let urls = 0
beforeEach(() => {
  urls = 0
  vi.stubGlobal('indexedDB', fakeIndexedDb().factory)
  resetMediaCacheMemory()
  resetSentAttachments()
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:file-${urls++}`, revokeObjectURL: () => undefined }))
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
})
afterEach(() => {
  cleanup()
  resetReplyFiles()
  resetBotFileInfo()
  resetMediaThumbs()
  resetBotFiles()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** As if the app restarted: nothing in memory, what is stored on the phone stays. */
function restart() {
  cleanup()
  resetReplyFiles()
  resetSentAttachments()
  resetMediaCacheMemory()
}

const message = (): ChatItem => ({
  id: 'u1',
  role: 'user',
  kind: 'message',
  text: 'The walkthrough.',
  createdAt: Date.parse('2026-12-08T10:42:00Z'),
  status: 'done',
  files: [{ name: 'site-walkthrough.mp4', path: VIDEO }],
})

function source(attachedFile: ThreadPictureSource['attachedFile']): ThreadPictureSource {
  return { prefix: 'node-1\nt1\n', computer: 'Studio Mac', threadId: 't1', sentScope: 'node-1.t1', attachedFile }
}

const reader = () => vi.fn(async (_path: string, sink: (piece: HandedFilePiece) => Promise<void> | void) => {
  await sink({ offset: 0, size: 4, data: b64(new Uint8Array([1, 2, 3, 4])), bytes: 4, mimeType: 'video/mp4' })
  return { size: 4, mimeType: 'video/mp4' }
})

function renderThread(value: ThreadPictureSource) {
  return render(
    <ThreadPicturesContext.Provider value={value}>
      <Timeline items={[message()]} display={idle} active={false} />
    </ThreadPicturesContext.Provider>,
  )
}

async function playVideo() {
  fireEvent.click(screen.getByRole('button', { name: /^Open site-walkthrough\.mp4, video/ }))
  const viewer = screen.getByRole('dialog', { name: 'site-walkthrough.mp4' })
  await within(viewer).findByLabelText('site-walkthrough.mp4', { selector: 'video' })
  fireEvent.click(within(viewer).getByRole('button', { name: 'Close video' }))
}

/** A Blob that says it is `size` bytes, without holding them. */
function sized(size: number): Blob {
  const blob = new Blob(['x'])
  Object.defineProperty(blob, 'size', { value: size })
  return blob
}

describe('the media cache in a thread', () => {
  it('plays a video read once from the phone after leaving the thread and after a restart, without reading it again', async () => {
    const attachedFile = reader()
    renderThread(source(attachedFile))
    await playVideo()
    expect(attachedFile).toHaveBeenCalledTimes(1)
    await waitFor(async () => expect(await hasCachedMedia(`thread\nnode-1.t1\n${VIDEO}`)).toBe(true))

    restart()
    renderThread(source(attachedFile))
    await playVideo()
    expect(attachedFile).toHaveBeenCalledTimes(1)
  })

  it('opens a video this phone sent from its own copy, with no read at all, also after a restart', async () => {
    const attachedFile = reader()
    const original = new File([new Uint8Array(6)], 'site-walkthrough.mp4', { type: 'video/mp4' })
    keepSentAttachments('node-1.t1', { content: formatAttachedFilesMarker([{ name: 'site-walkthrough.mp4', path: VIDEO }]) }, [
      { size: 6, mimeType: 'video/mp4', durationMs: 42_000, poster: 'data:image/png;base64,AAAA', original },
    ])
    await waitFor(async () => expect(await hasCachedMedia(`thread\nnode-1.t1\n${VIDEO}`)).toBe(true))
    renderThread(source(attachedFile))
    await playVideo()

    restart()
    renderThread(source(attachedFile))
    // Its length comes back from the details kept with the file.
    await screen.findByRole('button', { name: 'Open site-walkthrough.mp4, video, 0:42' })
    await playVideo()
    expect(attachedFile).not.toHaveBeenCalled()
  })

  it('reads a file again when its size on the computer changed', async () => {
    await keepMedia('k', 'a.bin', new Blob([new Uint8Array(4)]))
    expect(await cachedMedia('k', 4)).toBeDefined()
    expect(await cachedMedia('k', 5)).toBeUndefined()
    expect(await hasCachedMedia('k')).toBe(false)
  })
})

describe('the media cache limit', () => {
  it('lets go of the files used least recently once over about 500 MB', async () => {
    const third = Math.floor(MEDIA_CACHE_LIMIT / 3)
    await keepMedia('a', 'a.mp4', sized(third))
    await keepMedia('b', 'b.mp4', sized(third))
    await keepMedia('c', 'c.mp4', sized(third))
    // Opening `a` makes `b` the least recently used.
    expect(await cachedMedia('a')).toBeDefined()
    await keepMedia('d', 'd.mp4', sized(third))
    expect(await hasCachedMedia('b')).toBe(false)
    for (const key of ['a', 'c', 'd']) expect(await hasCachedMedia(key)).toBe(true)
    expect(await mediaCacheBytes()).toBeLessThanOrEqual(MEDIA_CACHE_LIMIT)
    // Kept across a restart.
    resetMediaCacheMemory()
    expect(await hasCachedMedia('d')).toBe(true)
  })

  it('never keeps a file larger than the whole cache', async () => {
    expect(await keepMedia('huge', 'huge.mp4', sized(MEDIA_CACHE_LIMIT + 1))).toBeUndefined()
    expect(await mediaCacheBytes()).toBe(0)
  })
})

describe('Clear media cache', () => {
  beforeEach(() => installMatchMedia())

  it('empties the cache from Settings', async () => {
    await keepMedia('a', 'a.mp4', new Blob([new Uint8Array(2048)]))
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })
    const row = await screen.findByTestId('media-cache')
    await waitFor(() => expect(row).toHaveTextContent('Using 2 KB of 500 MB'))
    fireEvent.click(screen.getByRole('button', { name: 'Clear media cache' }))
    await waitFor(() => expect(row).toHaveTextContent('Using 0 B'))
    expect(await hasCachedMedia('a')).toBe(false)
    expect(await mediaCacheBytes()).toBe(0)
  })

  it('also forgets video posters and PDF first pages, and counts them in what it uses', async () => {
    resetMediaThumbs()
    keepMediaThumb('bot\nbot-1\nclip.mp4\n4', { src: `data:image/jpeg;base64,${'A'.repeat(2048)}` })
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })
    const row = await screen.findByTestId('media-cache')
    await waitFor(() => expect(row).toHaveTextContent(/Using 2 KB/))
    fireEvent.click(screen.getByRole('button', { name: 'Clear media cache' }))
    await waitFor(() => expect(row).toHaveTextContent('Using 0 B'))
    expect(mediaThumb('bot\nbot-1\nclip.mp4\n4')).toBeUndefined()
  })

  it('also removes stored bytes that lost their index entry', async () => {
    const db = fakeIndexedDb()
    vi.stubGlobal('indexedDB', db.factory)
    resetMediaCacheMemory()
    await keepMedia('a', 'a.mp4', new Blob([new Uint8Array(16)]))
    db.rows.set('blob\nleft-behind', new Blob([new Uint8Array(16)]))
    await clearMediaCache()
    expect([...db.rows.keys()].filter((key) => key.startsWith('blob\n'))).toEqual([])
  })
})

describe('a computer whose access ended', () => {
  it('leaves none of its files on the phone, and keeps the others’', async () => {
    const { connection } = renderApp({ signedIn: true })
    let ended!: (nodeId: string, state: 'ended' | 'available') => void
    cleanup()
    connection.onComputerAccessChange = (listener) => { ended = listener; return () => undefined }
    render(<ConnectionProvider connection={connection}>{null}</ConnectionProvider>)
    const keys = (node: string) => [sentFileMediaKey(`${node}.t1`, '/a.png'), botFileMediaKey(node, 'b', 'm', 0, 'a.png')]
    for (const key of [...keys('desk'), ...keys('desk2')]) await keepMedia(key, 'a.png', new Blob(['x']), 'image/png')
    for (const node of ['desk', 'desk2']) keepMediaThumb(botMediaKey(node, 'b', 'a.mp4', 1), { durationMs: 1 })
    // A file another computer is still sending goes on.
    let finish!: () => void
    const other = fetchReplyFile('files\ndesk2\nt1\na.zip\n1', { name: 'a.zip', size: 1 }, async (sink) => {
      await new Promise<void>((resolve) => { finish = resolve })
      await sink({ offset: 0, size: 1, data: 'eA==', bytes: 1, mimeType: 'application/zip' })
      return { size: 1, mimeType: 'application/zip' }
    })
    await waitFor(() => expect(finish).toBeDefined())
    ended('desk', 'ended')
    finish()
    expect(await other).toMatchObject({ step: 'ready', size: 1 })
    await waitFor(async () => expect(await Promise.all(keys('desk').map(hasCachedMedia))).toEqual([false, false]))
    expect(await Promise.all(keys('desk2').map(hasCachedMedia))).toEqual([true, true])
    expect([mediaThumb(botMediaKey('desk', 'b', 'a.mp4', 1)), mediaThumb(botMediaKey('desk2', 'b', 'a.mp4', 1))]).toEqual([undefined, { durationMs: 1 }])
    // One that was got stays while its own computer shares it.
    const got = () => replyFileState('files\ndesk2\nt1\na.zip\n1').step
    ended('desk', 'ended')
    expect(got()).toBe('ready')
    ended('desk2', 'ended')
    expect(got()).toBe('idle')
  })
})

describe('a computer that stops sharing a project', () => {
  it('takes the files of its threads with it, also one still coming, and nothing else', async () => {
    const { connection } = renderApp({ signedIn: true })
    cleanup()
    let shared!: (nodeId: string, threadIds: ReadonlySet<string>) => void
    connection.onSharedThreads = (listener) => { shared = listener; return () => undefined }
    render(<ConnectionProvider connection={connection}>{null}</ConnectionProvider>)
    const media = ['desk.t1', 'desk.t2', 'desk2.t2'].map((scope) => sentFileMediaKey(scope, '/a.png'))
    for (const key of media) await keepMedia(key, 'a.png', new Blob(['x']), 'image/png')
    let finish!: () => void
    const coming = fetchReplyFile('desk\nt2\nfile\nm\n1', { name: 'a.zip', size: 1 }, async (sink) => {
      await new Promise<void>((resolve) => { finish = resolve })
      await sink({ offset: 0, size: 1, data: 'eA==', bytes: 1, mimeType: 'application/zip' })
      return { size: 1, mimeType: 'application/zip' }
    })
    await waitFor(() => expect(finish).toBeDefined())
    shared('desk', new Set(['t1']))
    finish()
    expect(await coming).toEqual({ step: 'failed', reason: 'cancelled' })
    await waitFor(async () => expect(await Promise.all(media.map(hasCachedMedia))).toEqual([true, false, true]))
  })
})

describe('the media cache in a bot chat', () => {
  const files = [{ name: 'clip.mp4', mime: 'video/mp4', path: 'uploads/clip.mp4' }]
  function renderChip(bots: ComputerBots, clientRequestId?: string) {
    return render(
      <BotFilesComputer.Provider value="node-1">
        <BotOtherFiles files={files} images={false} bots={bots} botId="bot-1" message={{ id: 'm1', ...(clientRequestId ? { clientRequestId } : {}) }} />
      </BotFilesComputer.Provider>,
    )
  }

  it('opens a file this phone sent from its own copy, without reading it', async () => {
    const file = vi.fn(async () => ({ mime: 'video/mp4', bytes: new Uint8Array(4) }))
    keepSentBotFiles('node-1', 'bot-1', 'req-1', [new File([new Uint8Array(4)], 'clip.mp4', { type: 'video/mp4' })])
    await waitFor(async () => expect(await hasCachedMedia('bot-sent\nnode-1\nbot-1\nreq-1\n0')).toBe(true))
    renderChip({ file } as unknown as ComputerBots, 'req-1')
    fireEvent.click(screen.getByRole('button', { name: /^Open clip\.mp4/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: /^Open clip\.mp4/ })).toHaveTextContent('Downloaded · 4 B'))
    expect(file).not.toHaveBeenCalled()
  })

  it('plays a video this phone sent from its own copy, without reading it from the computer', async () => {
    const filePieces = vi.fn(async () => ({ size: 4, mimeType: 'video/mp4' }))
    keepSentBotFiles('node-1', 'bot-1', 'req-1', [new File([new Uint8Array(4)], 'clip.mp4', { type: 'video/mp4' })])
    await waitFor(async () => expect(await hasCachedMedia('bot-sent\nnode-1\nbot-1\nreq-1\n0')).toBe(true))
    render(
      <BotFilesComputer.Provider value="node-1">
        <BotImageFiles files={files} bots={{ file: vi.fn(), filePieces } as unknown as ComputerBots} botId="bot-1" messageId="m1" clientRequestId="req-1" />
      </BotFilesComputer.Provider>,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Open Video: clip.mp4' }))
    await waitFor(() => expect(document.querySelector('video')?.getAttribute('src')).toMatch(/^blob:/))
    expect(filePieces).not.toHaveBeenCalled()
  })

  it('plays a sound read once from the copy kept on the phone after leaving the chat', async () => {
    const song = [{ name: 'song.mp3', path: 'out/song.mp3' }]
    const filePieces = vi.fn(async (_botId: string, _path: string, sink: (piece: HandedFilePiece) => Promise<void> | void) => {
      await sink({ offset: 0, size: 3, data: b64(new Uint8Array([73, 68, 51])), bytes: 3, mimeType: 'audio/mpeg' })
      return { size: 3, mimeType: 'audio/mpeg' }
    })
    const bots = { file: vi.fn(), filePieces } as unknown as ComputerBots
    const show = () => render(
      <BotFilesComputer.Provider value="node-1">
        <BotOtherFiles files={song} images={false} bots={bots} botId="bot-1" message={{ id: 'm1', attachments: song }} />
      </BotFilesComputer.Provider>,
    )
    show()
    fireEvent.click(screen.getByRole('button', { name: 'Play song.mp3' }))
    await waitFor(() => expect(document.querySelector('audio')).not.toBeNull())
    await waitFor(async () => expect(await hasCachedMedia('bot\nnode-1\nbot-1\nm1\n0\nout/song.mp3')).toBe(true))
    cleanup()
    resetReplyFiles()
    resetMediaCacheMemory()
    show()
    fireEvent.click(screen.getByRole('button', { name: 'Play song.mp3' }))
    await waitFor(() => expect(document.querySelector('audio')).not.toBeNull())
    expect(filePieces).toHaveBeenCalledTimes(1)
  })

  it('reads a file written again at its place, never opening the copy kept of the old one', async () => {
    const report = [{ name: 'data.zip', path: 'out/data.zip' }]
    let head = 'aaaaaaaa'
    const file = vi.fn(async () => ({ mime: 'application/zip', bytes: new Uint8Array(4) }))
    const fileInfo = vi.fn(async () => ({ size: 4, mime: 'application/zip', head }))
    const bots = { file, fileInfo } as unknown as ComputerBots
    const show = () => render(
      <BotFilesComputer.Provider value="node-1">
        <BotOtherFiles files={report} images={false} bots={bots} botId="bot-1" message={{ id: 'm1', attachments: report }} />
      </BotFilesComputer.Provider>,
    )
    show()
    await waitFor(() => expect(screen.getByRole('button', { name: /^Open data\.zip, 4 B/ })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /^Open data\.zip/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: /^Open data\.zip/ })).toHaveTextContent('Downloaded'))
    cleanup()
    // Written again with the same size; the chat opens again and reads what the file is now.
    head = 'bbbbbbbb'
    refreshBotFileInfo('bot-1')
    show()
    await waitFor(() => expect(fileInfo).toHaveBeenCalledTimes(2))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    fireEvent.click(screen.getByRole('button', { name: /^Open data\.zip/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: /^Open data\.zip/ })).toHaveTextContent('Downloaded'))
    expect(file).toHaveBeenCalledTimes(2)
  })

  it('opens a file read once again after leaving the chat, without reading it again', async () => {
    const file = vi.fn(async () => ({ mime: 'video/mp4', bytes: new Uint8Array(4) }))
    const bots = { file } as unknown as ComputerBots
    renderChip(bots)
    fireEvent.click(screen.getByRole('button', { name: /^Open clip\.mp4/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: /^Open clip\.mp4/ })).toHaveTextContent('Downloaded'))
    cleanup()
    resetMediaCacheMemory()
    renderChip(bots)
    fireEvent.click(screen.getByRole('button', { name: /^Open clip\.mp4/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: /^Open clip\.mp4/ })).toHaveTextContent('Downloaded'))
    expect(file).toHaveBeenCalledTimes(1)
  })
})

describe('a message to a bot that is deleted after it was not sent', () => {
  beforeEach(() => installMatchMedia())
  const sentKey = (index: number) => `bot-sent\nnode-1\nbot-1\nk1\n${index}`

  it('lets go of its files kept on this phone, also a copy still being written when it is deleted', async () => {
    const files = [new File([new Uint8Array(4)], 'clip.mp4', { type: 'video/mp4' }), new File([new Uint8Array(2)], 'plan.pdf', { type: 'application/pdf' })]
    keepSentBotFiles('node-1', 'bot-1', 'k1', files)
    // Deleted at once, while both copies are still on their way into the cache.
    await forgetSentBotFiles('node-1', 'bot-1', 'k1', files.length)
    expect(await hasCachedMedia(sentKey(0))).toBe(false)
    expect(await hasCachedMedia(sentKey(1))).toBe(false)
    // Nothing a late write finishes later brings back.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(await hasCachedMedia(sentKey(0))).toBe(false)
    expect(await mediaCacheBytes()).toBe(0)
  })

  it('takes its files out of the media cache when Delete is tapped', async () => {
    const files = [new File([new Uint8Array(4)], 'clip.mp4', { type: 'video/mp4' })]
    keepSentBotFiles('node-1', 'bot-1', 'k1', files)
    await waitFor(async () => expect(await hasCachedMedia(sentKey(0))).toBe(true))
    const outbox = new Outbox({ whenOpen: () => Promise.reject(new LinkDownError('Couldn’t reach Studio.')) })
    await outbox.enqueue('bot.send', 'k1', { botId: 'bot-1', text: 'The clip', files, attachments: [{ name: 'clip.mp4', mime: 'video/mp4' }] }, async () => undefined).catch(() => undefined)
    const bot: ListBot = { id: 'bot-1', name: 'Pip', description: '', look: { colour: 'amber', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z' }
    const none = vi.fn(async () => { throw new Error('unused') })
    const bots = { ...fakeFollow, chat: vi.fn(async () => ({ messages: [] })), send: none, stop: none, markRead: vi.fn(async () => undefined) } as unknown as ComputerBots
    render(<BotChat bot={bot} bots={bots} outbox={outbox} live={false} nodeId="node-1" />)
    const line = await waitFor(() => document.querySelector<HTMLElement>('.bot-failed-send')!)
    fireEvent.click(within(line).getByRole('button', { name: 'Delete' }))
    await waitFor(async () => expect(await hasCachedMedia(sentKey(0))).toBe(false))
    expect(outbox.items()).toEqual([])
  })
})
