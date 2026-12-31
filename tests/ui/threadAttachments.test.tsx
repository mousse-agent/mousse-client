import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { installMatchMedia, renderApp } from './helpers'
import { FakeSession, type FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { NetError } from '../../src/net/errors'
import { endUpload, reportUpload, resetUploads } from '../../src/connection/uploadProgress'
import type { SendOptions } from '../../src/connection/types'
import { resetPictures } from '../../src/ui/timeline/pictureStore'
import { sendFailure, type SendReceipt, type ThreadFilesSupport } from '../../src/connection/threadFiles'
import { videoPreviewOf } from '../../src/ui/lib/videoPreview'
import { resetSentAttachments } from '../../src/ui/lib/sentAttachments'
import { resetSendingDrafts } from '../../src/ui/components/Composer'
import { setSendModeWhileReplying } from '../../src/ui/lib/composerPrefs'

// No video decoder here: a test that needs a video's frame gives it.
vi.mock('../../src/ui/lib/videoPreview', async (load) => {
  const real = await load<typeof import('../../src/ui/lib/videoPreview')>()
  return { ...real, videoPreviewOf: vi.fn(real.videoPreviewOf) }
})
const FRAME = 'data:image/jpeg;base64,FRAME'

beforeEach(() => installMatchMedia())
afterEach(() => {
  setSendModeWhileReplying('queue')
  vi.restoreAllMocks()
  resetSendingDrafts()
  resetPictures()
  resetUploads()
  resetSentAttachments()
})

const MB = 1024 * 1024
/** The thread's saved draft words. */
const DRAFT = 'mousse.composer.draft.node-studio.t-voices'
const takes = (support: Partial<ThreadFilesSupport>) =>
  vi.spyOn(FakeSession.prototype, 'threadFiles').mockResolvedValue({ files: true, videos: true, maxFiles: 10, maxBytes: 18 * MB, ...support })

async function open(threadId = 't-voices', options: { tickMs?: number; steerReadMs?: number } = {}) {
  const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId }], ...options })
  await screen.findByRole('button', { name: /^Thread settings: / })
  const session = () => (connection as FakeMousseConnection).lastSession!
  // What the computer takes arrives as the thread opens.
  await waitFor(() => expect(screen.getByTestId('composer-file-input')).toBeInTheDocument())
  const studio = () => (connection as FakeMousseConnection).sessions.get('node-studio')!
  const leave = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await screen.findByPlaceholderText('Search threads')
  }
  const returnToThread = async () => {
    fireEvent.change(screen.getByPlaceholderText('Search threads'), { target: { value: 'Kokoro voices' } })
    fireEvent.click(await screen.findByText('Fetch extra Kokoro voices on first use'))
    await screen.findByLabelText('Message')
  }
  return { connection: connection as FakeMousseConnection, session, studio, leave, returnToThread }
}

/** A promise settled from outside, for a send that is still uploading. */
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

/** What a send or queued message went with (a steer's options carry no attachments). */
const optionsOf = (entry: { options?: unknown } | undefined) => entry?.options as SendOptions | undefined
const pick = (...files: File[]) => fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files } })
const type = (text: string) => fireEvent.change(screen.getByLabelText('Message'), { target: { value: text } })
const sized = (file: File, size: number) => Object.defineProperty(file, 'size', { value: size })
const png = (name = 'shot.png') => new File([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], name, { type: 'image/png' })
const mp4 = (name = 'clip.mp4') => new File([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])], name, { type: 'video/mp4' })
const pdf = (name = 'Q4 report.pdf') => new File(['%PDF-1.4'], name, { type: 'application/pdf' })

describe('a thread’s attachments', () => {
  it('opens a waiting picture on a tap, with its other pictures a swipe away, and a PDF in the app’s viewer', async () => {
    Object.assign(URL, { createObjectURL: () => 'blob:draft', revokeObjectURL: () => undefined })
    onTestFinished(() => { for (const name of ['createObjectURL', 'revokeObjectURL']) Reflect.deleteProperty(URL, name) })
    await open()
    pick(png('first.png'), new File([new Uint8Array([137, 80, 78, 71, 9])], 'second.png', { type: 'image/png' }), pdf())
    fireEvent.click(await screen.findByRole('button', { name: 'Open second.png' }))
    const viewer = await screen.findByRole('dialog', { name: 'second.png' })
    expect(viewer).toHaveTextContent('2 / 2')
    fireEvent.click(within(viewer).getByRole('button', { name: 'Close image' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'second.png' })).not.toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Open Q4 report.pdf' }))
    expect(await screen.findByRole('dialog', { name: 'Q4 report.pdf' })).toBeInTheDocument()
    // Looking at them takes nothing out of the message.
    expect(document.querySelectorAll('.m-composer__attachments .m-tile')).toHaveLength(3)
  })

  it('keeps pictures and files when Backspace is pressed in the empty box', async () => {
    await open()
    pick(png(), pdf())
    await screen.findByRole('button', { name: 'Remove shot.png' })
    for (let press = 0; press < 3; press++) fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Backspace' })
    expect(screen.getByRole('button', { name: 'Remove shot.png' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove Q4 report.pdf' })).toBeInTheDocument()
  })

  it('shows a picture, a video and a PDF as tiles in one row, and sends the picture as an image and the rest as files', async () => {
    const { session } = await open()
    pick(png(), mp4(), pdf('2026-12-08 Mousse phone release checklist (final, v3).docx'))
    // A picture is its thumbnail; a video is a tile with a play mark; a file shows its icon and a short name with its type.
    const row = await screen.findByRole('group', { name: 'clip.mp4, video' })
    expect(row.querySelector('.m-tile__play')).not.toBeNull()
    expect(document.querySelector('.m-tile--picture img')).toHaveAttribute('alt', 'shot.png')
    const doc = screen.getByRole('group', { name: '2026-12-08 Mousse phone release checklist (final, v3).docx' })
    expect(doc).toHaveTextContent('2026-12-…v3).docx')
    expect(doc.closest('.m-composer__attachments')).toBe(row.closest('.m-composer__attachments'))
    // Each has Remove on its corner.
    for (const name of ['shot.png', 'clip.mp4', '2026-12-08 Mousse phone release checklist (final, v3).docx']) expect(screen.getByRole('button', { name: `Remove ${name}` })).toBeInTheDocument()

    type('All from today')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(session().sent).toHaveLength(1))
    const sent = session().sent[0]!
    expect(sent).toMatchObject({ kind: 'send', text: 'All from today', options: { images: [{ name: 'shot.png', mimeType: 'image/png' }] } })
    expect(optionsOf(sent)?.files?.map((file) => file.name)).toEqual(['clip.mp4', '2026-12-08 Mousse phone release checklist (final, v3).docx'])
    // The chat finds the size of what this phone sent.
    // Once the message is back in the thread, the chat finds what this phone sent by the path it was kept at: its size.
    expect(await screen.findByRole('group', { name: '2026-12-08 Mousse phone release checklist (final, v3).docx, 8 B' })).toHaveTextContent('8 B')
    // The composer's row empties; the chat shows them in the sent message.
    expect(document.querySelector('.m-composer__attachments')).toBeNull()
  })

  it('sends files with no words, and names a video picked without a type', async () => {
    const { session } = await open()
    pick(new File([new Uint8Array([0, 0, 0, 24])], 'recording', { type: 'video/mp4' }))
    expect(await screen.findByRole('group', { name: 'recording.mp4, video' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(session().sent).toHaveLength(1))
    expect(session().sent[0]).toMatchObject({ kind: 'send', text: '' })
    expect(optionsOf(session().sent[0])?.files?.map((file) => file.name)).toEqual(['recording.mp4'])
  })

  it('keeps to 10 files and 18 MB together, and says what was left out', async () => {
    await open()
    pick(...Array.from({ length: 11 }, (_, index) => pdf(`page-${index + 1}.pdf`)))
    expect(await screen.findByRole('alert')).toHaveTextContent('Up to 10 files per message. 1 wasn’t added.')
    expect(document.querySelectorAll('.m-tile')).toHaveLength(10)
    expect(screen.getByText('10 of 10 files')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    for (let index = 1; index <= 9; index++) fireEvent.click(screen.getByRole('button', { name: `Remove page-${index}.pdf` }))

    // Sizes count only near the limit; a file that does not fit is left out with its size, calmly, and the computer's
    // own limit (an older one: an update takes larger files).
    pick(sized(mp4('walkthrough.mp4'), 15 * MB), sized(mp4('site-tour-4k.mov'), 64 * MB))
    expect(await screen.findByRole('status', { name: '' })).toHaveTextContent(
      'site-tour-4k.mov wasn’t added. It’s 64 MB, and Studio Mac takes up to 18 MB of files in a message. Update Mousse there to send larger ones.',
    )
    expect(screen.getByText('15.0 of 18 MB')).toBeInTheDocument()
    expect(screen.getByText('2 files')).toBeInTheDocument()
  })

  it('takes videos up to what a computer that streams files says, and says its limit calmly beyond that', async () => {
    takes({ sentFiles: true, maxBytes: 2 * 1024 * MB, maxFileBytes: 2 * 1024 * MB })
    const { session } = await open()
    // A 500 MB video goes in like any file: no note, and no size shown so far from the limit.
    pick(sized(mp4('holiday.mp4'), 500 * MB))
    expect(await screen.findByRole('group', { name: 'holiday.mp4, video' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('status', { name: '' })).toBeNull()
    // One over the computer's limit for a file is left out with that limit, and no update to suggest.
    pick(sized(mp4('whole-day.mov'), 3 * 1024 * MB))
    const note = await screen.findByRole('status', { name: '' })
    expect(note).toHaveTextContent('whole-day.mov wasn’t added. It’s 3 GB, and Studio Mac takes up to 2 GB in one file.')
    expect(note).not.toHaveTextContent('Update Mousse')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(session().sent).toHaveLength(1))
    expect(optionsOf(session().sent[0])?.files?.map((file) => [file.name, file.size])).toEqual([['holiday.mp4', 500 * MB]])
  })

  it('says a computer too old for videos or files can’t receive them, and to update Mousse there', async () => {
    takes({ videos: false })
    const view = await open()
    fireEvent.click(screen.getByRole('button', { name: 'Attach' }))
    const sheet = await screen.findByRole('dialog', { name: 'Attach' })
    await waitFor(() => expect(within(sheet).getByRole('button', { name: /Photos/ })).toHaveTextContent('Pictures only. Update Mousse on Studio Mac to send videos'))
    expect(within(sheet).getByRole('button', { name: /Camera/ })).toHaveTextContent('Take a photo')
    expect(within(sheet).getByRole('button', { name: /Camera/ })).not.toHaveTextContent('video')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }))
    pick(mp4(), pdf())
    expect(await screen.findByRole('status', { name: '' })).toHaveTextContent('clip.mp4 wasn’t added. Studio Mac can’t receive videos. Update Mousse there to send them.')
    // The PDF is still taken.
    expect(screen.getByRole('group', { name: 'Q4 report.pdf' })).toBeInTheDocument()
    expect((screen.getByTestId('composer-photo-input') as HTMLInputElement).accept).toBe('image/*')
    void view
  })

  it('says a computer that takes no files yet can’t receive them', async () => {
    takes({ files: false, videos: false })
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Attach' }))
    const sheet = await screen.findByRole('dialog', { name: 'Attach' })
    const files = await within(sheet).findByRole('button', { name: /Files/ })
    await waitFor(() => expect(files).toHaveTextContent('Update Mousse on Studio Mac to send files'))
    expect(within(sheet).queryByText(/per message/)).not.toBeInTheDocument()
    fireEvent.click(files)
    expect(await screen.findByText(/Studio Mac can’t receive files\./)).toBeInTheDocument()
    // A picture still goes, as before.
    pick(png())
    expect(await screen.findByRole('button', { name: 'Remove shot.png' })).toBeInTheDocument()
  })

  it('leaves out a type the computer doesn’t take, by its name', async () => {
    takes({ extensions: new Set(['pdf', 'mp4']) })
    await open()
    pick(new File(['PK'], 'mousse.apk', { type: 'application/vnd.android.package-archive' }), pdf())
    expect(await screen.findByRole('alert')).toHaveTextContent('mousse.apk wasn’t added. Studio Mac doesn’t take .apk files.')
    expect(screen.getByRole('group', { name: 'Q4 report.pdf' })).toBeInTheDocument()
  })

  it('keeps the draft when the computer refuses a file, and marks that file until it is removed', async () => {
    vi.spyOn(FakeSession.prototype, 'send').mockRejectedValue(new NetError('file_unsupported', 'Q4 report.pdf doesn’t hold what its name says.', { details: { file: 'Q4 report.pdf' } }))
    await open()
    pick(pdf(), mp4())
    await screen.findByRole('group', { name: 'Q4 report.pdf' })
    type('Here they are')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Q4 report.pdf wasn’t sent. Q4 report.pdf doesn’t hold what its name says. Remove it to send the rest.')
    // Nothing is lost: the words and both files are back, and the refused one is marked.
    expect(screen.getByLabelText('Message')).toHaveValue('Here they are')
    expect(screen.getByRole('group', { name: 'Q4 report.pdf, not sent' })).toHaveAttribute('data-refused')
    expect(screen.getByRole('group', { name: 'clip.mp4, video' })).not.toHaveAttribute('data-refused')
    // Said once, on the composer, not again as the thread's error.
    expect(screen.getAllByText(/doesn’t hold what its name says/)).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Remove Q4 report.pdf' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('marks no tile when the file the computer refused shares its name with another, and says so', async () => {
    vi.spyOn(FakeSession.prototype, 'send').mockRejectedValue(new NetError('file_unsupported', 'report.pdf doesn’t hold what its name says.', { details: { file: 'report.pdf' } }))
    await open()
    pick(pdf('report.pdf'), pdf('report.pdf'))
    await waitFor(() => expect(screen.getAllByRole('group', { name: 'report.pdf' })).toHaveLength(2))
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('report.pdf wasn’t sent. report.pdf doesn’t hold what its name says. 2 files have that name: remove the one it means to send the rest.')
    // Both are back, neither marked: the computer's answer does not say which one it was.
    expect(screen.getAllByRole('group', { name: 'report.pdf' })).toHaveLength(2)
    expect(document.querySelector('[data-refused]')).toBeNull()
  })

  it('sends a command picked from the list alone, while a message with files is on its way', async () => {
    const upload = deferred<void>()
    vi.spyOn(FakeSession.prototype, 'send').mockReturnValue(upload.promise)
    const { session } = await open()
    pick(pdf())
    await screen.findByRole('group', { name: 'Q4 report.pdf' })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
    pick(pdf('notes.pdf'))
    await screen.findByRole('group', { name: 'notes.pdf' })
    type('/sta')
    fireEvent.click(within(await screen.findByRole('listbox', { name: 'Commands' })).getByRole('option', { name: /\/status/ }))
    await waitFor(() => expect(session().sent.some((entry) => entry.text === '/status')).toBe(true))
    const command = session().sent.find((entry) => entry.text === '/status')!
    expect(optionsOf(command)?.files).toBeUndefined()
    // The second PDF stays in the box for a message of its own.
    expect(screen.getByRole('group', { name: 'notes.pdf' })).toBeInTheDocument()
  })

  it('queues files while a reply runs, and in Steer sends them into the reply', async () => {
    const { session } = await open('t-voices', { tickMs: 200 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })

    pick(pdf())
    await screen.findByRole('group', { name: 'Q4 report.pdf' })
    type('Later')
    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
    await waitFor(() => expect(optionsOf(session().sent.find((entry) => entry.kind === 'queue'))?.files?.map((file) => file.name)).toEqual(['Q4 report.pdf']))

    act(() => setSendModeWhileReplying('steer'))
    pick(mp4())
    await screen.findByRole('group', { name: 'clip.mp4, video' })
    type('Check this clip')
    fireEvent.click(screen.getByRole('button', { name: 'Steer message' }))
    // Queued with the file, then moved into the running reply.
    await waitFor(() => expect(session().sent.some((entry) => entry.kind === 'steer' && entry.text.startsWith('Check this clip'))).toBe(true))
    const queued = session().sent.filter((entry) => entry.kind === 'queue').at(-1)!
    expect(queued.text).toBe('Check this clip')
    expect(optionsOf(queued)?.files?.map((file) => file.name)).toEqual(['clip.mp4'])
  })

  it.each([
    ['one picture', 1, ''],
    ['one picture with words', 1, 'Like this'],
    ['several pictures with words', 3, 'Like these']
  ])('in Steer sends %s into the reply', async (_, count, words) => {
    const { session } = await open('t-voices', { tickMs: 200, steerReadMs: 300 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    act(() => setSendModeWhileReplying('steer'))
    const names = Array.from({ length: count }, (_, at) => `shot-${at + 1}.png`)
    pick(...names.map((name) => png(name)))
    await screen.findByRole('button', { name: `Remove ${names.at(-1)}` })
    if (words) type(words)
    fireEvent.click(screen.getByRole('button', { name: 'Steer message' }))
    await waitFor(() => expect(session().sent.at(-1)).toMatchObject({ kind: 'steer', text: words || '[Image attachment]' }))
    const queued = session().sent.filter((entry) => entry.kind === 'queue')
    expect(queued).toHaveLength(1)
    expect(optionsOf(queued[0])?.images?.map((image) => image.name)).toEqual(names)
    const steer = await screen.findByRole('group', { name: 'Steered message' })
    for (const name of names) expect(within(steer).getByRole('img', { name })).toBeInTheDocument()
    await waitFor(async () => expect(await session().listQueue('t-voices')).toEqual([]))
  })

  it('does the other one with Ctrl+Enter for a picture too', async () => {
    installMatchMedia((query) => query.includes('pointer: fine'))
    const { session } = await open('t-voices', { tickMs: 200 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    pick(png())
    await screen.findByRole('button', { name: 'Remove shot.png' })
    fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Enter', ctrlKey: true })
    await waitFor(() => expect(session().sent.at(-1)).toMatchObject({ kind: 'steer' }))

    act(() => setSendModeWhileReplying('steer'))
    pick(png('later.png'))
    await screen.findByRole('button', { name: 'Remove later.png' })
    fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Enter', ctrlKey: true })
    await waitFor(async () => expect((await session().listQueue('t-voices')).at(-1)).toMatchObject({ intent: 'normal', images: [{ name: 'later.png' }] }))
    expect(session().sent.filter((entry) => entry.kind === 'steer')).toHaveLength(1)
  })

  it('holds Send while a picked picture is still read off the phone, so the words never go without it', async () => {
    installMatchMedia((query) => query.includes('pointer: fine'))
    const { session } = await open('t-voices', { tickMs: 200 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    act(() => setSendModeWhileReplying('steer'))
    const slow = deferred<void>()
    const readAsDataURL = FileReader.prototype.readAsDataURL
    vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader, file) { void slow.promise.then(() => readAsDataURL.call(this, file)) })
    pick(png())
    // Never Stop here: a tap meant for the picture must not end the reply.
    expect(await screen.findByRole('button', { name: 'Steer message' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
    type('Like this')
    fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Enter' })
    expect(screen.getByLabelText('Message')).toHaveValue('Like this')
    expect(session().sent.some((entry) => entry.text === 'Like this')).toBe(false)
    await act(async () => slow.resolve())
    await waitFor(() => expect(screen.getByRole('button', { name: 'Steer message' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Steer message' }))
    await waitFor(() => expect(session().sent.at(-1)).toMatchObject({ kind: 'steer', text: 'Like this' }))
    expect(optionsOf(session().sent.filter((entry) => entry.kind === 'queue').at(-1))?.images).toHaveLength(1)
  })

  it('keeps a picture and its words queued, and says so, when the reply cannot take them', async () => {
    const { session } = await open('t-voices', { tickMs: 200 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    act(() => setSendModeWhileReplying('steer'))
    vi.spyOn(FakeSession.prototype, 'steerQueued').mockRejectedValue(new NetError('steer_rejected', 'The agent refused it.'))
    pick(png())
    await screen.findByRole('button', { name: 'Remove shot.png' })
    type('Like this')
    fireEvent.click(screen.getByRole('button', { name: 'Steer message' }))
    expect(await screen.findByText('The reply couldn’t take it now, so your message is queued to go next.')).toBeInTheDocument()
    expect((await session().listQueue('t-voices'))[0]).toMatchObject({ content: 'Like this', images: [{ name: 'shot.png' }] })
    const queue = await screen.findByRole('region', { name: 'Queued messages' })
    expect(within(queue).getByText('Like this')).toBeInTheDocument()
    expect(within(queue).getByRole('img', { name: 'shot.png' })).toBeInTheDocument()
  })

  it.each([['queue', 'Queue message'], ['steer', 'Steer message']] as const)('sent during a reply (%s), a video shows at once with how far it is, also after the thread was left, until the computer has it', async (way, button) => {
    const { session, leave, returnToThread } = await open('t-voices', { tickMs: 1500, steerReadMs: 300 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    act(() => setSendModeWhileReplying(way))
    const up = deferred<void>()
    let key = ''
    const real = session().enqueue.bind(session())
    vi.spyOn(session(), 'enqueue').mockImplementation(async (threadId, text, options) => { key = options!.clientRequestId!; await up.promise; return real(threadId, text, options) })
    pick(mp4())
    await screen.findByRole('group', { name: 'clip.mp4, video' })
    type('Look at this')
    fireEvent.click(screen.getByRole('button', { name: button }))

    await waitFor(() => expect(key).not.toBe(''))
    const row = () => screen.getByTestId('outgoing-message')
    expect(row()).toHaveTextContent('Look at this')
    expect(row().querySelectorAll('.m-tile--video')).toHaveLength(1)
    expect(screen.getAllByText('Look at this')).toHaveLength(1)
    // The phone reads the file first, then its bytes go up.
    act(() => reportUpload(key, 0, 100))
    expect(row()).toHaveTextContent('Preparing…')
    act(() => reportUpload(key, 60, 100))
    expect(row()).toHaveTextContent('60%')
    expect(row()).not.toHaveTextContent('Preparing…')

    await leave()
    await returnToThread()
    await waitFor(() => expect(row()).toHaveTextContent('60%'))
    expect(row().querySelectorAll('.m-tile--video')).toHaveLength(1)
    act(() => reportUpload(key, 100, 100))
    // All of it is there; the computer's answer is still on its way.
    act(() => endUpload(key))
    expect(row()).toHaveTextContent('100%')

    await act(async () => up.resolve())
    await waitFor(() => expect(screen.queryByTestId('outgoing-message')).toBeNull())
    if (way === 'queue') await within(await screen.findByRole('region', { name: 'Queued messages' })).findByText('Look at this')
    else await waitFor(() => expect(session().sent.some((entry) => entry.kind === 'steer' && entry.text.startsWith('Look at this'))).toBe(true))
  })

  it('keeps a queued video’s first frame while it waits, also when the queue has it before the computer answers, and after the thread was left', async () => {
    vi.mocked(videoPreviewOf).mockResolvedValueOnce({ poster: FRAME, durationMs: 4_000 })
    const { session, leave, returnToThread } = await open('t-voices', { tickMs: 1500 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    const answer = deferred<void>()
    const real = session().enqueue.bind(session())
    vi.spyOn(session(), 'enqueue').mockImplementation(async (threadId, text, options) => {
      const receipts: SendReceipt[] = []
      const id = await real(threadId, text, { ...options, accepted: (receipt) => receipts.push(receipt) })
      await answer.promise
      for (const receipt of receipts) options!.accepted!(receipt)
      return id
    })
    pick(mp4())
    await screen.findByRole('group', { name: 'clip.mp4, video, 0:04' })
    type('Look at this')
    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))

    const queued = () => within(screen.getByRole('region', { name: 'Queued messages' })).getByRole('group', { name: 'clip.mp4, video, 0:04' })
    // The queue has it; the answer that says where its files went is still on its way.
    await screen.findByRole('button', { name: 'Remove queued message' })
    expect(screen.queryByTestId('outgoing-message')).toBeNull()
    expect(queued().querySelector('img')).toHaveAttribute('src', FRAME)
    await act(async () => answer.resolve())
    expect(queued().querySelector('img')).toHaveAttribute('src', FRAME)

    await leave()
    await returnToThread()
    await waitFor(() => expect(queued().querySelector('img')).toHaveAttribute('src', FRAME))
  })

  it('shows a clock on a picture that waits behind a message still going up, in the order they were sent', async () => {
    const { session } = await open('t-voices', { tickMs: 1500 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    let key = ''
    vi.spyOn(session(), 'enqueue').mockImplementation((_threadId, _text, options) => { key = options!.clientRequestId!; return new Promise(() => undefined) })
    pick(mp4())
    await screen.findByRole('group', { name: 'clip.mp4, video' })
    type('First')
    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
    await waitFor(() => expect(key).not.toBe(''))
    act(() => reportUpload(key, 40, 100))
    pick(png())
    await screen.findByRole('button', { name: 'Remove shot.png' })
    type('Second')
    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
    await waitFor(() => expect(screen.getAllByTestId('outgoing-message')).toHaveLength(2))
    const [first, second] = screen.getAllByTestId('outgoing-message')
    expect(first).toHaveTextContent('40%')
    expect(second).toHaveTextContent('Second')
    expect(within(second!).getByRole('img', { name: 'Waiting to send shot.png' })).toBeInTheDocument()
    expect(within(second!).queryByRole('progressbar')).toBeNull()
  })

  it('shows a picture queued under a running reply once, with the picture, while the computer still answers', async () => {
    const { session } = await open('t-voices', { tickMs: 200 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    // The computer lists the message at once, and its answer to the send is slow.
    const enqueue = session().enqueue.bind(session())
    vi.spyOn(session(), 'enqueue').mockImplementation(async (...args) => { await enqueue(...args); return new Promise<string>(() => undefined) })
    pick(png())
    await screen.findByRole('button', { name: 'Remove shot.png' })
    type('Unable to enable')
    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
    const queue = await screen.findByRole('region', { name: 'Queued messages' })
    await within(queue).findByRole('button', { name: 'Edit queued message' })
    expect(within(queue).getAllByText('Unable to enable')).toHaveLength(1)
    fireEvent.click(within(queue).getByRole('button', { name: 'Open shot.png' }))
    expect(within(screen.getByRole('dialog')).getByRole('img', { name: 'shot.png' })).toHaveAttribute('src', 'data:image/png;base64,iVBORwECAw==')
  })

  it.each([['on its own', ''], ['with words', 'Like this']])('shows a picture sent into the reply (%s) from the tap on, also after the thread was left, and through its copy', async (_, words) => {
    const { session, leave, returnToThread } = await open('t-voices', { tickMs: 200, steerReadMs: 1500 })
    // What the message is for the agent when it is pictures alone never shows, whatever draws the message.
    const placeholder = vi.fn()
    const observer = new MutationObserver(() => { if (document.body.textContent?.includes('[Image attachment]')) placeholder() })
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    try {
      type('Long job')
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
      await screen.findByRole('button', { name: 'Stop' })
      pick(png())
      await screen.findByRole('button', { name: 'Remove shot.png' })
      if (words) type(words)
      fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
      const queue = await screen.findByRole('region', { name: 'Queued messages' })
      const sendNow = await within(queue).findByRole('button', { name: 'Send now' })
      await waitFor(() => expect(sendNow).toBeEnabled())
      expect(within(queue).getByRole('img', { name: 'shot.png' })).toBeInTheDocument()
      fireEvent.click(sendNow)
      // At the tap, before the computer answers: in the reply, with its picture.
      const steer = () => screen.getByRole('group', { name: 'Steered message' })
      expect(within(steer()).getByRole('img', { name: 'shot.png' })).toHaveAttribute('src', 'data:image/png;base64,iVBORwECAw==')
      expect(steer()).toHaveTextContent(words ? /Like this.*Steering…/ : /^Steered: sent into the reply while it ranSteering…$/)
      expect(screen.queryByRole('region', { name: 'Queued messages' })).not.toBeInTheDocument()

      // Left and opened again while it waits: the picture is there with the message.
      const read = vi.spyOn(session(), 'queuedImage')
      await leave()
      await returnToThread()
      await waitFor(() => expect(steer()).toHaveTextContent('Steering…'))
      const picture = within(steer()).getByRole('img', { name: 'shot.png' })
      expect(picture).toHaveAttribute('src', 'data:image/png;base64,iVBORwECAw==')
      expect(read).not.toHaveBeenCalled()

      // The reply reads it: the computer's copy is the same row, with the picture.
      const row = picture.closest('.m-tl-user')
      await waitFor(() => expect(steer()).not.toHaveTextContent('Steering…'), { timeout: 4000 })
      expect(within(steer()).getByRole('img', { name: 'shot.png' }).closest('.m-tl-user')).toBe(row)
      expect(session().sent.at(-1)).toMatchObject({ kind: 'steer', text: words || '[Image attachment]' })
      expect(placeholder).not.toHaveBeenCalled()
    } finally {
      observer.disconnect()
    }
  })

  it('edits a queued picture that came without words, and adds some', async () => {
    const { session } = await open('t-voices', { tickMs: 200 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    pick(png())
    await screen.findByRole('button', { name: 'Remove shot.png' })
    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
    const queue = await screen.findByRole('region', { name: 'Queued messages' })
    fireEvent.click(await within(queue).findByRole('button', { name: 'Edit queued message' }))
    const editor = within(queue).getByLabelText('Edit queued message')
    expect(editor).toHaveValue('')
    fireEvent.change(editor, { target: { value: 'Like this' } })
    fireEvent.click(within(queue).getByRole('button', { name: 'Save' }))
    await waitFor(async () => expect((await session().listQueue('t-voices'))[0]).toMatchObject({ content: 'Like this', images: [{ name: 'shot.png' }] }))
  })

  it('edits a queued message’s words and keeps its files', async () => {
    const { session } = await open('t-voices', { tickMs: 200 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    pick(pdf())
    await screen.findByRole('group', { name: 'Q4 report.pdf' })
    type('Read this after')
    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
    const queue = await screen.findByRole('region', { name: 'Queued messages' })
    // The file shows as its tile over the words, never as the line that names it.
    expect(await within(queue).findByRole('group', { name: /^Q4 report\.pdf/ })).toBeInTheDocument()
    expect(queue).not.toHaveTextContent('[Attached files')
    fireEvent.click(await within(queue).findByRole('button', { name: 'Edit queued message' }))
    const editor = within(queue).getByLabelText('Edit queued message')
    expect(editor).toHaveValue('Read this after')
    fireEvent.change(editor, { target: { value: 'Read this first' } })
    fireEvent.click(within(queue).getByRole('button', { name: 'Save' }))
    await waitFor(async () => {
      const [item] = await session().listQueue('t-voices')
      expect(item!.content).toMatch(/^Read this first\n\n\[Attached files: Q4 report\.pdf \(\/tmp\/mousse-attachments\/t-voices\/[a-z0-9]+-Q4 report\.pdf\)\]$/)
    })
  })

  it('counts two quick picks of files together against the limits', async () => {
    await open()
    const six = (batch: string) => Array.from({ length: 6 }, (_, index) => pdf(`${batch}-${index}.pdf`))
    pick(...six('a'))
    pick(...six('b'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Up to 10 files per message. 2 weren’t added.')
    expect(document.querySelectorAll('.m-composer__attachments .m-tile')).toHaveLength(10)
  })

  it('keeps pictures to their own limit of 16, beside up to 10 files', async () => {
    const { session } = await open()
    const pictures = (count: number, batch = 'shot') => Array.from({ length: count }, (_, index) => new File([new Uint8Array([137, 80, 78, 71, index])], `${batch}-${index}.png`, { type: 'image/png' }))
    pick(...pictures(16), ...Array.from({ length: 10 }, (_, index) => pdf(`page-${index}.pdf`)))
    await waitFor(() => expect(document.querySelectorAll('.m-composer__attachments .m-tile')).toHaveLength(26))
    expect(screen.queryByRole('alert')).toBeNull()
    // The files' count shows near their limit; the pictures are not in it.
    expect(screen.getByText('10 of 10 files')).toBeInTheDocument()
    // A 17th picture is refused as on any composer.
    pick(...pictures(1, 'extra'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Up to 16 images per message.')
    type('All of them')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(session().sent).toHaveLength(1))
    expect(optionsOf(session().sent[0])?.images).toHaveLength(16)
    expect(optionsOf(session().sent[0])?.files).toHaveLength(10)
  })

  it('steers only into the reply that was running when Steer was pressed; once it ended, the message stays queued', async () => {
    const { session } = await open('t-voices', { tickMs: 200 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    act(() => setSendModeWhileReplying('steer'))
    // While the clip uploads, the reply ends and the next queued one starts.
    const enqueue = FakeSession.prototype.enqueue
    vi.spyOn(FakeSession.prototype, 'enqueue').mockImplementation(async function (this: FakeSession, threadId, text, options) {
      const id = await enqueue.call(this, threadId, text, options)
      this.switchRun(threadId)
      return id
    })
    pick(mp4())
    await screen.findByRole('group', { name: 'clip.mp4, video' })
    type('Check this clip')
    fireEvent.click(screen.getByRole('button', { name: 'Steer message' }))
    await waitFor(async () => expect((await session().listQueue('t-voices')).map((item) => item.content.split('\n')[0])).toEqual(['Check this clip']))
    expect(session().sent.some((entry) => entry.kind === 'steer')).toBe(false)
    expect(screen.queryByText(/not the thread’s active run|not the thread's active run/)).not.toBeInTheDocument()
  })

  it('goes on with a message whose upload is cut off by a reconnect, with the same key, through the screen that opens next', async () => {
    const upload = deferred<void>()
    const send = vi.spyOn(FakeSession.prototype, 'send').mockReturnValueOnce(upload.promise).mockResolvedValue(undefined)
    const first = await open()
    pick(pdf())
    await screen.findByRole('group', { name: 'Q4 report.pdf' })
    type('Keep me')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
    const previous = first.studio()
    await first.leave()
    act(() => previous.close('The computer went offline.', 'lost'))
    await waitFor(() => expect(first.studio()).not.toBe(previous), { timeout: 3_000 })
    await first.returnToThread()
    // The link came back while the old attempt was still winding down. It must not start a second upload yet.
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]?.[2]?.signal?.aborted).toBe(false)
    upload.reject(new NetError('peer_offline', 'The computer went offline.'))
    // Tried again quietly, as the same send: the computer goes on from the bytes it holds.
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    const keys = send.mock.calls.map((call) => call[2]?.clientRequestId)
    expect(keys[0]).toEqual(expect.any(String))
    expect(keys[1]).toBe(keys[0])
    expect(send.mock.calls[1]?.[2]?.signal).toBe(send.mock.calls[0]?.[2]?.signal)
    await waitFor(() => expect(localStorage.getItem(DRAFT)).toBeNull())
    expect(screen.getByLabelText('Message')).toHaveValue('')
    expect(screen.queryByText(/may have been sent/)).toBeNull()
  })

  it('takes back a message with a file that waits for a computer out of reach: it never goes', async () => {
    const send = vi.spyOn(FakeSession.prototype, 'send')
    const first = await open()
    pick(pdf())
    await screen.findByRole('group', { name: 'Q4 report.pdf' })
    act(() => first.connection.goOffline('node-studio'))
    type('The wrong report')
    fireEvent.click(screen.getByRole('button', { name: /^(Send|Queue message)$/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }, { timeout: 6_000 }))
    await waitFor(() => expect(screen.queryByText('The wrong report')).toBeNull())
    await waitFor(() => expect(localStorage.getItem(DRAFT)).toBeNull())
    first.connection.comeBack('node-studio')
    await act(() => new Promise((resolve) => setTimeout(resolve, 3_000)))
    expect(send).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Message')).toHaveValue('')
  }, 15_000)

  it('goes on with a cut-off upload through the computer’s session open now after the person left the thread', async () => {
    const upload = deferred<void>()
    const send = vi.spyOn(FakeSession.prototype, 'send').mockReturnValueOnce(upload.promise).mockResolvedValue(undefined)
    const first = await open()
    pick(pdf())
    await screen.findByRole('group', { name: 'Q4 report.pdf' })
    type('Keep going')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
    const previous = first.studio()
    await first.leave()
    act(() => previous.close('The computer went offline.', 'lost'))
    upload.reject(new NetError('peer_offline', 'The computer went offline.'))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2), { timeout: 3_000 })
    expect(send.mock.calls[1]![2]?.clientRequestId).toBe(send.mock.calls[0]![2]?.clientRequestId)
  })

  it('resumes a queued attachment under the same grant only after the old upload ends', async () => {
    const thread = await open('t-voices', { tickMs: 200 })
    type('Start a reply')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    const upload = deferred<string>()
    const enqueue = vi.spyOn(FakeSession.prototype, 'enqueue').mockReturnValueOnce(upload.promise).mockResolvedValue('q1')
    pick(pdf())
    await screen.findByRole('group', { name: 'Q4 report.pdf' })
    type('Queue this file')
    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
    await waitFor(() => expect(enqueue).toHaveBeenCalledTimes(1))
    const previous = thread.studio()
    act(() => previous.close('The computer went offline.', 'lost'))
    await waitFor(() => expect(thread.studio()).not.toBe(previous), { timeout: 3_000 })
    expect(enqueue).toHaveBeenCalledTimes(1)
    upload.reject(new NetError('peer_offline'))
    await waitFor(() => expect(enqueue).toHaveBeenCalledTimes(2))
    expect(enqueue.mock.contexts[1]).toBe(thread.studio())
    expect(enqueue.mock.calls[1]?.[2]?.clientRequestId).toBe(enqueue.mock.calls[0]?.[2]?.clientRequestId)
    expect(enqueue.mock.calls[1]?.[2]?.signal).toBe(enqueue.mock.calls[0]?.[2]?.signal)
    expect(enqueue.mock.calls[1]?.[2]?.signal?.aborted).toBe(false)
  })

  it('forgets a message once the computer took it, even when its composer went meanwhile', async () => {
    const upload = deferred<void>()
    vi.spyOn(FakeSession.prototype, 'send').mockReturnValue(upload.promise)
    const first = await open()
    pick(pdf())
    await screen.findByRole('group', { name: 'Q4 report.pdf' })
    type('Sent once')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
    await first.leave()
    upload.resolve()
    await first.returnToThread()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.getByLabelText('Message')).toHaveValue('')
    expect(document.querySelector('.m-composer__attachments')).toBeNull()
    expect(localStorage.getItem(DRAFT)).toBeNull()
  })

  it('sends one message with files at a time: another waits in the box until the first is there', async () => {
    const upload = deferred<void>()
    const send = vi.spyOn(FakeSession.prototype, 'send').mockReturnValue(upload.promise)
    const enqueue = vi.spyOn(FakeSession.prototype, 'enqueue')
    await open()
    pick(pdf())
    await screen.findByRole('group', { name: 'Q4 report.pdf' })
    type('The report')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
    pick(mp4())
    await screen.findByRole('group', { name: 'clip.mp4, video' })
    type('And the clip')
    fireEvent.click(screen.getByRole('button', { name: /^(Send|Queue message)$/ }))
    expect(await screen.findByText('A message with files is still on its way.')).toBeInTheDocument()
    expect(screen.getByLabelText('Message')).toHaveValue('And the clip')
    expect(screen.getByRole('group', { name: 'clip.mp4, video' })).toBeInTheDocument()
    expect(send).toHaveBeenCalledTimes(1)
    expect(enqueue).not.toHaveBeenCalled()
    // Once the first is taken, the saved draft is the box's again, ready to send.
    upload.resolve()
    await waitFor(() => expect(localStorage.getItem(DRAFT)).toBe('And the clip'))
  })

  it('never writes over words typed since: a refused message waits in a note with Restore', async () => {
    const upload = deferred<void>()
    vi.spyOn(FakeSession.prototype, 'send').mockReturnValue(upload.promise)
    await open()
    pick(pdf(), mp4())
    await screen.findByRole('group', { name: 'Q4 report.pdf' })
    type('Here they are')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
    type('Something new')
    upload.reject(new NetError('file_unsupported', 'Studio Mac doesn’t take .pdf files.', { details: { file: 'Q4 report.pdf' } }))
    const note = await screen.findByText('Couldn’t send:')
    expect(note.closest('[role="status"]')).toHaveTextContent('Couldn’t send: Here they are Studio Mac doesn’t take .pdf files.')
    // The new words and an empty row stay as they are.
    expect(screen.getByLabelText('Message')).toHaveValue('Something new')
    expect(document.querySelector('.m-composer__attachments')).toBeNull()
    // Until it is restored or let go, the saved draft is the message that was not sent.
    expect(localStorage.getItem(DRAFT)).toBe('Here they are')
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    // Back before what was typed since, with the refused file marked and said why.
    expect(screen.getByLabelText('Message')).toHaveValue('Here they are\n\nSomething new')
    expect(screen.getByRole('group', { name: 'Q4 report.pdf, not sent' })).toHaveAttribute('data-refused')
    expect(screen.getByRole('group', { name: 'clip.mp4, video' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Q4 report.pdf wasn’t sent. Studio Mac doesn’t take .pdf files. Remove it to send the rest.')
    expect(screen.queryByText('Couldn’t send:')).toBeNull()
    await waitFor(() => expect(localStorage.getItem(DRAFT)).toBe('Here they are\n\nSomething new'))
  })

  it('keeps the refused file’s mark on a queued message refused after its screen went', async () => {
    const { session, leave, returnToThread } = await open('t-voices', { tickMs: 200 })
    type('Long job')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    const upload = deferred<string>()
    vi.spyOn(FakeSession.prototype, 'enqueue').mockReturnValue(upload.promise)
    pick(pdf())
    await screen.findByRole('group', { name: 'Q4 report.pdf' })
    type('Read this after')
    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
    expect(session()).toBeDefined()
    await leave()
    upload.reject(new NetError('file_unsupported', 'Q4 report.pdf doesn’t hold what its name says.', { details: { file: 'Q4 report.pdf' } }))
    await returnToThread()
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('Read this after'))
    expect(screen.getByRole('group', { name: 'Q4 report.pdf, not sent' })).toHaveAttribute('data-refused')
    expect(screen.getByRole('alert')).toHaveTextContent('Q4 report.pdf wasn’t sent. Q4 report.pdf doesn’t hold what its name says.')
  })

  it('asks again with the same key when the computer cannot tell yet whether it took a message, and says nothing', async () => {
    const send = vi.spyOn(FakeSession.prototype, 'send').mockRejectedValueOnce(sendFailure(new NetError('outcome_uncertain', 'The computer went offline.')))
    const { session } = await open()
    pick(pdf())
    await screen.findByRole('group', { name: 'Q4 report.pdf' })
    type('Only once')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(session().sent).toHaveLength(1), { timeout: 5_000 })
    expect(send.mock.calls.map((call) => call[2]?.clientRequestId)).toEqual(Array(2).fill(send.mock.calls[0]![2]!.clientRequestId))
    expect(screen.queryByText('This message may have been sent.')).toBeNull()
    expect(screen.getByLabelText('Message')).toHaveValue('')
  })

  it('says a message may have been sent when it fails on its way for good, and never sends it again by itself', async () => {
    const dropped = () => sendFailure(new NetError('internal', 'The computer went offline.'))
    const send = vi.spyOn(FakeSession.prototype, 'send').mockRejectedValueOnce(dropped())
    await open()
    pick(pdf())
    await screen.findByRole('group', { name: 'Q4 report.pdf' })
    type('Maybe twice')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('Maybe twice'))
    expect(screen.getByText('This message may have been sent.')).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Q4 report.pdf' })).toBeInTheDocument()
    // Not the thread's error: said once, in the composer.
    expect(screen.queryByText('The computer went offline.')).toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(send).toHaveBeenCalledTimes(1)
    // Sent again only when the person sends it.
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
    expect(screen.queryByText('This message may have been sent.')).toBeNull()
  })

  it('shows a sent file’s details when the computer’s answer comes after the thread shows the message', async () => {
    const original = FakeSession.prototype.send
    vi.spyOn(FakeSession.prototype, 'send').mockImplementation(async function (this: FakeSession, threadId, text, options) {
      const { accepted, ...rest } = options ?? {}
      let runId: string | undefined
      await original.call(this, threadId, text, { ...rest, accepted: (receipt) => { runId = receipt.runId } })
      // The thread shows the message first; the computer's answer comes after, and nothing else changes meanwhile.
      await new Promise((resolve) => setTimeout(resolve, 50))
      accepted?.(runId ? { runId } : {})
    })
    await open('t-voices', { tickMs: 60_000 })
    pick(pdf())
    await screen.findByRole('group', { name: 'Q4 report.pdf' })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByRole('group', { name: 'Q4 report.pdf, 8 B' })).toHaveTextContent('8 B')
  })
})
