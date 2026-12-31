import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ChatItem, ThreadDisplayState } from '../../src/connection/types'
import type { HandedFilePiece } from '../../src/connection/handedFiles'
import { NetError } from '../../src/net/errors'
import { Timeline } from '../../src/ui/timeline/Timeline'
import { ThreadPicturesContext, type ThreadPictureSource } from '../../src/ui/timeline/replyImageSources'
import { sentFileFailureLine } from '../../src/ui/timeline/SentFiles'
import { bindSentAttachments, keepSentAttachments, resetSentAttachments, sentAttachment } from '../../src/ui/lib/sentAttachments'
import { resetReplyFiles } from '../../src/ui/lib/replyFiles'
import { QueuedMessages } from '../../src/ui/components/QueuedMessages'
import type { QueueRow, ThreadQueue } from '../../src/ui/hooks/useThreadQueue'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'
const FOLDER = '/tmp/mousse-attachments/t1'
const idle: ThreadDisplayState = { questions: [] }
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')

let scopes = 0
let urls = 0
let clicked: string[] = []
beforeEach(() => {
  urls = 0
  clicked = []
  resetSentAttachments()
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:file-${urls++}`, revokeObjectURL: () => undefined }))
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push(`${this.download} ${this.href}`)
  })
})
afterEach(() => {
  cleanup()
  resetReplyFiles()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** A thread of its own for each test, so what one test's phone sent is not another's. */
function source(overrides: Partial<ThreadPictureSource> = {}): ThreadPictureSource {
  const scope = `node-${++scopes}.t1`
  return {
    prefix: `node-${scopes}\nt1\n`,
    computer: 'Studio Mac',
    threadId: 't1',
    sentScope: scope,
    attachedFile: async (_path, sink) => {
      const bytes = new Uint8Array([1, 2, 3, 4])
      await sink({ offset: 0, size: 4, data: b64(bytes), bytes: 4, mimeType: 'application/octet-stream' })
      return { size: 4, mimeType: 'application/octet-stream' }
    },
    ...overrides,
  }
}

function sent(overrides: Partial<ChatItem> = {}): ChatItem {
  return {
    id: 'u1',
    role: 'user',
    kind: 'message',
    text: 'Here’s the walkthrough and the files from today.',
    createdAt: Date.parse('2026-12-08T10:42:00Z'),
    status: 'done',
    images: [
      { name: 'IMG_2041.png', mimeType: 'image/png', data: PNG },
      { name: 'shot.png', mimeType: 'image/png', data: PNG },
    ],
    files: [
      { name: 'site-walkthrough.mp4', path: `${FOLDER}/1a-site-walkthrough.mp4` },
      { name: 'Q4 report.pdf', path: `${FOLDER}/2b-Q4 report.pdf` },
      { name: '2026-12-08 Mousse phone release checklist (final, v3).docx', path: `${FOLDER}/3c-checklist.docx` },
    ],
    references: [{ kind: 'file', title: 'relay.ts', path: 'src/net/relay.ts' }],
    ...overrides,
  }
}

const renderThread = (items: ChatItem[], value: ThreadPictureSource | undefined) =>
  render(
    <ThreadPicturesContext.Provider value={value}>
      <Timeline items={items} display={idle} active={false} />
    </ThreadPicturesContext.Provider>,
  )

describe('a sent message with files', () => {
  it('shows pictures, videos and files as one row of tiles over its bubble, which holds its words, its references above', () => {
    const { container } = renderThread([sent()], source())
    const row = container.querySelector('[data-item-id="u1"]')!
    const pills = row.querySelector('.m-tl-user__pills')!
    const message = row.querySelector('.m-tl-user__message')!
    expect(pills.compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(pills as HTMLElement).getByText('relay.ts')).toBeInTheDocument()
    expect([...message.children].map((child) => child.className.split(' ')[0])).toEqual(['m-tile-row', 'm-tl-user__bubble'])
    expect(message.querySelector('.m-tl-user__bubble')).toHaveTextContent(/^Here’s the walkthrough and the files from today\.$/)
    const tiles = within(message as HTMLElement).getByRole('region', { name: 'Attachments' })
    expect([...tiles.querySelectorAll('.m-tile')].map((tile) => tile.className)).toEqual([
      'm-tile m-tile--picture',
      'm-tile m-tile--picture',
      'm-tile m-tile--video',
      'm-tile m-tile--file',
      'm-tile m-tile--file',
    ])
  })

  it('shows a video with a play mark, and other files by a short name, each opening on a tap', () => {
    renderThread([sent()], source())
    const video = screen.getByRole('button', { name: 'Open site-walkthrough.mp4, video' })
    expect(video.querySelector('.m-tile__play svg')).not.toBeNull()
    // Not sent from this phone: no length, no poster, no size.
    expect(video.querySelector('.m-tile__duration')).toBeNull()
    expect(video.querySelector('img')).toBeNull()
    expect(screen.getByRole('button', { name: 'Open Q4 report.pdf' }).querySelector('.m-tile__size')).toBeNull()
    // A long name keeps its start and its type.
    expect(screen.getByRole('button', { name: 'Open 2026-12-08 Mousse phone release checklist (final, v3).docx' })).toHaveTextContent('2026-12-…v3).docx')
  })

  it('shows the poster, length and size of files this phone sent', () => {
    const value = source()
    // The computer answered the send with the run it started; the message comes back in the thread with that run.
    keepSentAttachments(value.sentScope!, { runId: 'run-1' }, [
      { size: 9_800_000, mimeType: 'video/mp4', durationMs: 42_400, poster: `data:image/png;base64,${PNG}` },
      { size: 1_250_000, mimeType: 'application/pdf' },
      { size: 86_000 },
    ])
    bindSentAttachments(value.sentScope!, [sent({ turnId: 'run-1' })])
    renderThread([sent({ turnId: 'run-1' })], value)
    const video = screen.getByRole('button', { name: 'Open site-walkthrough.mp4, video, 0:42' })
    expect(video.querySelector('img')).toHaveAttribute('src', `data:image/png;base64,${PNG}`)
    expect(within(video).getByText('0:42')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open Q4 report.pdf, 1.2 MB' })).toHaveTextContent('1.2 MB')
  })

  it('keeps the details of two files of the same name apart, by where each went, never by their name', () => {
    const first = sent({ id: 'u1', turnId: 'run-1', files: [{ name: 'clip.mp4', path: `${FOLDER}/1a-clip.mp4` }] })
    const second = sent({ id: 'u2', turnId: 'run-2', files: [{ name: 'clip.mp4', path: `${FOLDER}/2b-clip.mp4` }] })
    // Two sends that each started a run: the thread shows them in the other order, and each finds its own run.
    keepSentAttachments('node-1.t1', { runId: 'run-1' }, [{ size: 100, durationMs: 1_000 }])
    keepSentAttachments('node-1.t1', { runId: 'run-2' }, [{ size: 200, durationMs: 2_000 }])
    bindSentAttachments('node-1.t1', [second, first])
    expect(sentAttachment('node-1.t1', `${FOLDER}/1a-clip.mp4`)).toMatchObject({ size: 100, durationMs: 1_000 })
    expect(sentAttachment('node-1.t1', `${FOLDER}/2b-clip.mp4`)).toMatchObject({ size: 200, durationMs: 2_000 })
    // Two queued messages, then moved around in the queue: each is found by the path its queued text names.
    keepSentAttachments('node-1.t2', { content: `First\n\n[Attached files: clip.mp4 (${FOLDER}/3c-clip.mp4)]` }, [{ size: 300 }])
    keepSentAttachments('node-1.t2', { content: `Second\n\n[Attached files: clip.mp4 (${FOLDER}/4d-clip.mp4)]` }, [{ size: 400 }])
    bindSentAttachments('node-1.t2', [
      sent({ id: 'u4', files: [{ name: 'clip.mp4', path: `${FOLDER}/4d-clip.mp4` }] }),
      sent({ id: 'u3', files: [{ name: 'clip.mp4', path: `${FOLDER}/3c-clip.mp4` }] }),
    ])
    expect(sentAttachment('node-1.t2', `${FOLDER}/3c-clip.mp4`)).toMatchObject({ size: 300 })
    expect(sentAttachment('node-1.t2', `${FOLDER}/4d-clip.mp4`)).toMatchObject({ size: 400 })
    // A message no send of this phone names learns nothing, even with a file of the same name.
    bindSentAttachments('node-1.t3', [sent({ id: 'u5', files: [{ name: 'clip.mp4', path: `${FOLDER}/5e-clip.mp4` }] })])
    expect(sentAttachment('node-1.t3', `${FOLDER}/5e-clip.mp4`)).toBeUndefined()
  })

  it('opens a picture in the viewer', () => {
    renderThread([sent()], source())
    fireEvent.click(screen.getByRole('button', { name: 'Open IMG_2041.png' }))
    expect(screen.getByRole('dialog', { name: 'IMG_2041.png' })).toBeInTheDocument()
  })

  it('shows files an older message names without paths, with nothing to open', () => {
    renderThread([sent({ files: [{ name: 'clip.mov' }, { name: 'notes.txt' }] })], source())
    expect(screen.getByRole('group', { name: 'clip.mov, video' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'notes.txt' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /clip\.mov|notes\.txt/ })).toBeNull()
  })

  it('opens only a file in this thread’s attachment folder', () => {
    renderThread([sent({ files: [{ name: 'a.pdf', path: '/tmp/mousse-attachments/t2/a.pdf' }, { name: 'b.mp4', path: '/home/ada/b.mp4' }] })], source())
    expect(screen.queryByRole('button', { name: /a\.pdf|b\.mp4/ })).toBeNull()
  })

  it('reads a video whole on a tap, with progress, then plays it full screen; Close stops a read under way', async () => {
    let release!: () => void
    const attachedFile = vi.fn(async (_path: string, sink: (piece: HandedFilePiece) => Promise<void> | void, signal?: AbortSignal) => {
      await sink({ offset: 0, size: 8, data: b64(new Uint8Array(4)), bytes: 4, mimeType: 'video/mp4' })
      await new Promise<void>((resolve) => (release = resolve))
      if (signal?.aborted) throw new NetError('cancelled')
      await sink({ offset: 4, size: 8, data: b64(new Uint8Array(4)), bytes: 4, mimeType: 'video/mp4' })
      return { size: 8, mimeType: 'video/mp4' }
    })
    renderThread([sent()], source({ attachedFile }))
    fireEvent.click(screen.getByRole('button', { name: 'Open site-walkthrough.mp4, video' }))
    const viewer = screen.getByRole('dialog', { name: 'site-walkthrough.mp4' })
    await waitFor(() => expect(attachedFile).toHaveBeenCalledWith(`${FOLDER}/1a-site-walkthrough.mp4`, expect.any(Function), expect.any(AbortSignal)))
    await waitFor(() => expect(within(viewer).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50'))
    expect(within(viewer).getByRole('status')).toHaveTextContent('Getting the video from Studio Mac… 50%')
    expect(within(viewer).getByRole('button', { name: 'Close video' })).toHaveFocus()
    // The tile says it is being read.
    expect(screen.getByRole('button', { name: 'Open site-walkthrough.mp4, video' })).toHaveAttribute('aria-busy', 'true')
    release()
    const player = await within(viewer).findByLabelText('site-walkthrough.mp4', { selector: 'video' })
    expect(player).toHaveAttribute('src', 'blob:file-0')
    expect(player).toHaveAttribute('controls')
    fireEvent.click(within(viewer).getByRole('button', { name: 'Close video' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('reads a video again when it is opened while the read it stopped mid-way is still ending', async () => {
    let releaseFirst!: () => void
    const attachedFile = vi.fn(async (_path: string, sink: (piece: HandedFilePiece) => Promise<void> | void, signal?: AbortSignal) => {
      const first = attachedFile.mock.calls.length === 1
      await sink({ offset: 0, size: 8, data: b64(new Uint8Array(4)), bytes: 4, mimeType: 'video/mp4' })
      // A slow connection: the first read takes a while to notice it was stopped.
      if (first) await new Promise<void>((resolve) => (releaseFirst = resolve))
      if (signal?.aborted) throw new NetError('cancelled')
      await sink({ offset: 4, size: 8, data: b64(new Uint8Array(4)), bytes: 4, mimeType: 'video/mp4' })
      return { size: 8, mimeType: 'video/mp4' }
    })
    renderThread([sent()], source({ attachedFile }))
    const tile = screen.getByRole('button', { name: 'Open site-walkthrough.mp4, video' })
    fireEvent.click(tile)
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50'))
    // Closed mid-way, then opened again before the stopped read has ended.
    fireEvent.click(screen.getByRole('button', { name: 'Close video' }))
    fireEvent.click(tile)
    const viewer = screen.getByRole('dialog', { name: 'site-walkthrough.mp4' })
    releaseFirst()
    expect(await within(viewer).findByLabelText('site-walkthrough.mp4', { selector: 'video' })).toHaveAttribute('src', 'blob:file-0')
    expect(attachedFile).toHaveBeenCalledTimes(2)
  })

  it('says to update Mousse when the computer is too old to hand the file over', async () => {
    const attachedFile = vi.fn(async () => {
      throw new NetError('unknown_method')
    })
    renderThread([sent()], source({ attachedFile }))
    fireEvent.click(screen.getByRole('button', { name: 'Open site-walkthrough.mp4, video' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Update Mousse on this computer to open this file from the phone.')
    fireEvent.click(screen.getByRole('button', { name: 'Close video' }))
    fireEvent.click(screen.getByRole('button', { name: 'Open Q4 report.pdf' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Q4 report.pdf: Update Mousse on this computer to open this file from the phone.')
  })

  it('gets another file on a tap and opens it as a file a reply hands over does', async () => {
    const attachedFile = vi.fn(source().attachedFile!)
    renderThread([sent()], source({ attachedFile }))
    fireEvent.click(screen.getByRole('button', { name: /^Open 2026-12-08 Mousse phone release checklist/ }))
    // On the web a fetched file the app can't show downloads under its own name.
    await waitFor(() => expect(clicked).toEqual(['2026-12-08 Mousse phone release checklist (final, v3).docx blob:file-0']))
    expect(attachedFile).toHaveBeenCalledWith(`${FOLDER}/3c-checklist.docx`, expect.any(Function), expect.any(AbortSignal))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows a message with files and no words as its tiles alone, with no bubble', () => {
    const { container } = renderThread([sent({ text: '', images: [], references: [] })], source())
    expect(container.querySelector('.m-tl-user__message > .m-tile-row')).not.toBeNull()
    expect(container.querySelector('.m-tl-user__bubble')).toBeNull()
    expect(sentFileFailureLine('gone', 'Studio Mac')).toBe('No longer on Studio Mac')
  })
})

describe('queued messages with files', () => {
  const noop = () => undefined
  const queueOf = (item: QueueRow): ThreadQueue => ({
    items: [item],
    busyIds: new Set(),
    clearError: noop,
    hold: null,
    refresh: noop,
    enqueue: async () => true, has: () => false,
    steer: noop,
    steersOnTheWay: [],
    beginSteer: () => false,
    endSteer: noop, sendSteersNow: async () => false,
    remove: noop,
    move: noop,
    startEdit: noop,
    updateEdit: noop,
    closeEdit: noop,
    saveEdit: noop,
  })
  const renderQueued = (item: QueueRow, value = source()) => {
    const at = (row: QueueRow) => <ThreadPicturesContext.Provider value={value}><QueuedMessages queue={queueOf(row)} /></ThreadPicturesContext.Provider>
    const view = render(at(item))
    return { bubble: view.container.querySelector<HTMLElement>('.m-queued__message')!, show: (row: QueueRow) => view.rerender(at(row)) }
  }

  it('show the tiles they will have in the thread, their words without the files line', () => {
    const { bubble } = renderQueued({
      id: 'q1',
      // A computer may name the picture among the files too: it shows once.
      content: `Check these too\n\n[Attached files: b.pdf (${FOLDER}/2-b.pdf), a.mp4 (${FOLDER}/1-a.mp4), shot.png (${FOLDER}/3-shot.png)]`,
      images: [{ name: 'shot.png', mimeType: 'image/png' }],
      enqueuedAt: 1,
      intent: 'normal',
      state: 'pending',
    })
    expect(bubble).toHaveTextContent('Check these too')
    expect(bubble.textContent).not.toContain('Attached files')
    const tiles = within(bubble).getByRole('region', { name: 'Attachments' })
    expect([...tiles.querySelectorAll('.m-tile')].map((tile) => tile.className)).toEqual(['m-tile m-tile--picture', 'm-tile m-tile--video', 'm-tile m-tile--file'])
    expect(within(tiles).getByRole('img', { name: /^shot\.png/ })).toBeInTheDocument()
    expect(within(tiles).getByRole('button', { name: 'Open a.mp4, video' })).toBeInTheDocument()
    expect(within(tiles).getByRole('button', { name: 'Open b.pdf' })).toBeInTheDocument()
  })

  it('open a file on a tap while they wait', async () => {
    const attachedFile = vi.fn(source().attachedFile!)
    const { bubble } = renderQueued({ id: 'q1', content: `Read this\n\n[Attached files: b.pdf (${FOLDER}/2-b.pdf)]`, enqueuedAt: 1, intent: 'normal', state: 'pending' }, source({ attachedFile }))
    fireEvent.click(within(bubble).getByRole('button', { name: 'Open b.pdf' }))
    await waitFor(() => expect(attachedFile).toHaveBeenCalledWith(`${FOLDER}/2-b.pdf`, expect.any(Function), expect.any(AbortSignal)))
  })

  it('sent from this phone, show what it showed on the way until each file is found by its path', () => {
    const value = source()
    const poster = `data:image/png;base64,${PNG}`
    const item: QueueRow = {
      id: 'q1',
      content: `Both\n\n[Attached files: b.pdf (${FOLDER}/2-b.pdf), a.mp4 (${FOLDER}/1-a.mp4)]`,
      enqueuedAt: 1,
      intent: 'normal',
      state: 'pending',
      sent: [{ kind: 'video', name: 'a.mp4', src: poster, durationMs: 4_000 }, { kind: 'file', name: 'b.pdf', size: 1_250_000 }],
    }
    const { bubble, show } = renderQueued(item, value)
    const video = () => within(bubble).getByRole('button', { name: 'Open a.mp4, video, 0:04' })
    expect(video().querySelector('img')).toHaveAttribute('src', poster)
    expect(within(bubble).getByRole('button', { name: 'Open b.pdf, 1.2 MB' })).toBeInTheDocument()
    // The computer's answer names where each went: from then on the tiles need nothing of the send.
    act(() => keepSentAttachments(value.sentScope!, { content: item.content }, [{ size: 1_250_000 }, { size: 9_800_000, durationMs: 4_000, poster }]))
    const { sent: _sent, ...listed } = item
    show(listed)
    expect(video().querySelector('img')).toHaveAttribute('src', poster)
    expect(within(bubble).getByRole('button', { name: 'Open b.pdf, 1.2 MB' })).toBeInTheDocument()
  })
})
