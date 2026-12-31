// A message with pictures shows them at once while it goes up, in bot chats and threads: the real thumbnails in the
// boxes the sent message has, with how far the upload has come, a clock while it waits, and Retry when it was not sent.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installMatchMedia, renderApp } from './helpers'
import type { BotChatMessage, ComputerBots, ListBot } from '../../src/connection/bots'
import { Outbox } from '../../src/connection/outbox'
import { LinkDownError } from '../../src/connection/types'
import { endUpload, reportUpload, resetUploads, uploadProgress } from '../../src/connection/uploadProgress'
import { fakeFollow } from '../../src/ui/dev/fakeFollow'
import { BotChat } from '../../src/ui/bots/BotChat'
import { keepSentBotImages, resetBotFileImages } from '../../src/ui/bots/BotImages'
import { FakeSession, type FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { resetSendingDrafts } from '../../src/ui/components/Composer'
import { NetError } from '../../src/net/errors'
import { knownVideoPreview } from '../../src/ui/lib/videoPreview'
import { addOutgoing, outgoingMessages, resetOutgoing, settleOutgoing, unshownOutgoing, updateOutgoing, type OutgoingMessage } from '../../src/ui/lib/outgoingMessages'

vi.mock('../../src/ui/lib/videoPreview', async (load) => ({
  ...(await load<typeof import('../../src/ui/lib/videoPreview')>()),
  videoPreviewOf: vi.fn(async () => ({ poster: 'data:image/jpeg;base64,FRAME', durationMs: 4_000 })),
  knownVideoPreview: vi.fn(() => undefined),
}))

let urls = 0
beforeEach(() => {
  installMatchMedia()
  urls = 0
  URL.createObjectURL = vi.fn(() => `blob:local-${++urls}`)
  URL.revokeObjectURL = vi.fn()
})
afterEach(() => {
  vi.restoreAllMocks()
  resetUploads()
  resetOutgoing()
  resetBotFileImages()
  resetSendingDrafts()
})

const bot: ListBot = { id: 'bot-1', name: 'Pip', description: '', look: { colour: 'amber', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z' }
const photo = () => new File([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], 'photo.png', { type: 'image/png' })

function stubBots(): ComputerBots {
  const none = vi.fn(async () => { throw new Error('unused') })
  const messages: BotChatMessage[] = [{ seq: 1, id: 'm1', at: '2026-11-12T10:00:00.000Z', author: 'bot', kind: 'text', text: 'Hello there', chips: [] }]
  return {
    ...fakeFollow, chat: vi.fn(async () => ({ messages })), send: none, stop: none, retry: none, stopWork: none, markRead: vi.fn(async () => undefined), answer: none,
    get: none, pause: none, resume: none, create: none, cancelReminder: none, memory: none, forgetMemory: none, attachment: none, removeSchedule: none, setSchedulePaused: none, restoreReminder: none, revokePermission: none,
  } as ComputerBots
}

/** What a bot message on its way carries in the outbox (`ComputerStore.bots`). */
const meta = (files: File[], text = '') => ({ botId: 'bot-1', text, files, attachments: files.map((file) => ({ name: file.name, mime: file.type })) })

describe('a bot message with pictures on its way', () => {
  it('shows its pictures from the phone while it waits for the link, with a waiting mark and no file chip', async () => {
    const outbox = new Outbox({ whenOpen: () => new Promise(() => undefined) })
    void outbox.enqueue('bot.send', 'k1', meta([photo()], 'Look'), async () => undefined)
    render(<BotChat bot={bot} bots={stubBots()} outbox={outbox} live={false} />)
    await screen.findByText('Hello there')
    const row = document.querySelector('[data-message-id="pending:k1"]')!
    const picture = row.querySelector('.bot-images .bot-image.is-local img')
    expect(picture).toHaveAttribute('src', 'blob:local-1')
    expect(screen.getByRole('img', { name: 'Waiting to send photo.png' })).toBeInTheDocument()
    expect(row.querySelector('.bot-file-pill')).toBeNull()
  })

  it('keeps the ring moving during preparation and shows the first acknowledged part below one percent', async () => {
    const outbox = new Outbox({ whenOpen: () => Promise.resolve() })
    void outbox.enqueue('bot.send', 'large', meta([photo()]), () => new Promise(() => undefined))
    render(<BotChat bot={bot} bots={stubBots()} outbox={outbox} />)
    const ring = await screen.findByRole('progressbar', { name: 'Sending photo.png' })
    act(() => reportUpload('large', 0, 43_916_369))
    expect(ring).not.toHaveAttribute('aria-valuenow')
    expect(ring).toHaveAttribute('aria-valuetext', 'Preparing')
    expect(screen.getByText('Preparing…')).toBeInTheDocument()
    expect(screen.queryByText('0%')).not.toBeInTheDocument()
    act(() => reportUpload('large', 32_768, 43_916_369))
    expect(screen.getByText('<1%')).toBeInTheDocument()
    expect(screen.queryByText('Preparing…')).not.toBeInTheDocument()
    expect(ring).toHaveAttribute('aria-valuetext', 'Less than 1%')
    act(() => reportUpload('large', 2_097_152, 43_916_369))
    expect(screen.getByText('4%')).toBeInTheDocument()
    expect(ring).not.toHaveAttribute('aria-valuetext')
  })

  it('shows how far its files have gone up while it sends', async () => {
    const outbox = new Outbox({ whenOpen: () => Promise.resolve() })
    void outbox.enqueue('bot.send', 'k1', meta([photo(), photo()]), () => new Promise(() => undefined))
    render(<BotChat bot={bot} bots={stubBots()} outbox={outbox} />)
    await screen.findByText('Hello there')
    await waitFor(() => expect(outbox.items()[0]!.state).toBe('sending'))
    act(() => reportUpload('k1', 42, 100))
    const rings = await screen.findAllByRole('progressbar', { name: 'Sending photo.png' })
    expect(rings).toHaveLength(2)
    expect(rings[0]).toHaveAttribute('aria-valuenow', '42')
    expect(document.querySelector('.bot-images')).toHaveAttribute('data-count', '2')
    expect(screen.getAllByText('42%')).toHaveLength(2)
  })

  it('keeps a picture that was not sent, with Retry on it that sends it again with the same key', async () => {
    let open = false
    const outbox = new Outbox({ whenOpen: () => (open ? Promise.resolve() : Promise.reject(new LinkDownError('Couldn’t reach Studio.'))) })
    const keys: string[] = []
    const run = async (key: string) => {
      keys.push(key)
      return { seq: 5, id: 'sent-1', at: '2026-11-12T10:05:00.000Z', author: 'owner', kind: 'text', text: '', chips: [], clientRequestId: key, attachments: [{ name: 'photo.png', image: true }] } as BotChatMessage
    }
    await outbox.enqueue('bot.send', 'k1', meta([photo()]), run).catch(() => undefined)
    const bots = stubBots()
    render(<BotChat bot={bot} bots={bots} outbox={outbox} />)
    const retry = await screen.findByRole('button', { name: 'Retry sending photo.png' })
    expect(document.querySelector('[data-message-id="pending:k1"] .bot-image.is-local img')).toHaveAttribute('src', 'blob:local-1')
    open = true
    fireEvent.click(retry)
    await waitFor(() => expect(keys).toEqual(['k1']))
    // The sent message shows its picture from the file sent at once: the computer's copy is not read for it.
    await waitFor(() => expect(document.querySelector('[data-message-id="sent-1"] .bot-image img')).toHaveAttribute('src', expect.stringMatching(/^blob:local-/)))
    expect(bots.attachment).not.toHaveBeenCalled()
    expect(document.querySelector('[data-message-id="pending:k1"]')).toBeNull()
  })

  it('sends from the composer: the picture shows at once, and the sent message takes the same box', async () => {
    const outbox = new Outbox({ whenOpen: () => Promise.resolve() })
    const bots = stubBots()
    let finish: () => void = () => undefined
    bots.send = (botId, text, replyTo, key, files) => outbox.enqueue('bot.send', key!, { botId, text, files, attachments: files!.map((file) => ({ name: file.name })) }, async (id) => {
      await new Promise<void>((resolve) => { finish = resolve })
      return { seq: 5, id: 'sent-1', at: '2026-11-12T10:05:00.000Z', author: 'owner', kind: 'text', text, chips: [], clientRequestId: id, attachments: [{ name: 'photo.png', image: true }] } as BotChatMessage
    })
    render(<BotChat bot={bot} bots={bots} outbox={outbox} />)
    await screen.findByPlaceholderText('Message Pip')
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [photo()] } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByRole('progressbar', { name: 'Sending photo.png' })).toBeInTheDocument()
    const box = document.querySelector('[data-message-id^="pending:"] .bot-images')!
    expect(box).toHaveAttribute('data-count', '1')
    await act(async () => finish())
    await waitFor(() => expect(document.querySelector('[data-message-id="sent-1"] .bot-images[data-count="1"] .bot-image img')).not.toBeNull())
    expect(bots.attachment).not.toHaveBeenCalled()
    expect(screen.queryByRole('progressbar')).toBeNull()
  })
})

describe('a bot picture the computer refuses', () => {
  it('stops the ring at once on a final refusal and shows Not sent with Retry and Delete', async () => {
    const outbox = new Outbox({ whenOpen: () => Promise.resolve() })
    const bots = stubBots()
    bots.send = (botId, text, replyTo, key, files) => outbox.enqueue('bot.send', key!, { botId, text, files, attachments: files!.map((file) => ({ name: file.name })) }, async () => {
      throw new NetError('forbidden', 'Not allowed')
    })
    render(<BotChat bot={bot} bots={bots} outbox={outbox} />)
    await screen.findByPlaceholderText('Message Pip')
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [photo()] } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByText(/^Not sent/)
    const row = document.querySelector('[data-message-id^="pending:"]')!
    expect(row.querySelector('.m-upload[data-phase="failed"]')).not.toBeNull()
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(row.querySelector('.m-upload[data-phase="sending"], .m-upload[data-phase="waiting"]')).toBeNull()
  })
})

describe('a bot message with a video on its way', () => {
  const clip = () => new File([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])], 'Record_2026-12-11-16-22-15_580a26f1c07205ce395d924999109ced.mp4', { type: 'video/mp4' })

  it('shows the video’s first frame with the ring, never its name as a chip or “Sending…”, then keeps the frame once sent', async () => {
    const outbox = new Outbox({ whenOpen: () => Promise.resolve() })
    const bots = stubBots()
    let finish: () => void = () => undefined
    const video = clip()
    bots.send = (botId, text, replyTo, key, files) => outbox.enqueue('bot.send', key!, { botId, text, files, attachments: files!.map((file) => ({ name: file.name })) }, async (id) => {
      await new Promise<void>((resolve) => { finish = resolve })
      return { seq: 5, id: 'sent-1', at: '2026-11-12T10:05:00.000Z', author: 'owner', kind: 'text', text, chips: [], clientRequestId: id, attachments: [{ name: video.name, mime: 'video/mp4' }] } as BotChatMessage
    })
    render(<BotChat bot={bot} bots={bots} outbox={outbox} />)
    await screen.findByPlaceholderText('Message Pip')
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [video] } })
    fireEvent.change(screen.getByPlaceholderText('Message Pip'), { target: { value: 'Testing video' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    const ring = await screen.findByRole('progressbar', { name: `Sending ${video.name}` })
    const row = ring.closest('[data-message-id^="pending:"]')!
    await waitFor(() => expect(row.querySelector('.bot-media.is-video img')).toHaveAttribute('src', 'data:image/jpeg;base64,FRAME'))
    expect(row.querySelector('.bot-media__duration')).toHaveTextContent('0:04')
    expect(row.querySelector('.bot-file-pill')).toBeNull()
    expect(screen.queryByText('Sending…')).toBeNull()
    await act(async () => finish())
    const sent = await waitFor(() => {
      const box = document.querySelector('[data-message-id="sent-1"] .bot-images .bot-media.is-video')
      expect(box).not.toBeNull()
      return box!
    })
    await waitFor(() => expect(sent.querySelector('img')).toHaveAttribute('src', 'data:image/jpeg;base64,FRAME'))
    // The ring, now full, fades out over the frame; the name is never the main element.
    expect(document.querySelector('[data-message-id="sent-1"] .m-upload[data-phase="done"]')).not.toBeNull()
    expect(document.querySelector('[data-message-id="sent-1"] .bot-file-pill')).toBeNull()
    // Many more sent videos push its frame out of the small budget: the box on screen keeps showing it.
    // Frames already read are kept at once, with no word to the boxes; the last is read first, and its word reaches them.
    await act(async () => {
      vi.mocked(knownVideoPreview).mockReturnValue({ poster: 'data:image/jpeg;base64,OTHER' })
      for (let n = 0; n < 30; n++) keepSentBotImages(bots, 'bot-1', [{ name: `more-${n}.mp4` }], `other-${n}`, [clip()])
      vi.mocked(knownVideoPreview).mockReturnValue(undefined)
      keepSentBotImages(bots, 'bot-1', [{ name: 'last.mp4' }], 'other-last', [clip()])
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(sent.querySelector('img')).toHaveAttribute('src', 'data:image/jpeg;base64,FRAME')
  })

  it('shares a sent video from its box, as its file chip did', async () => {
    const bots = stubBots()
    const filePieces = vi.fn(() => new Promise<never>(() => undefined))
    Object.assign(bots, { filePieces })
    bots.chat = vi.fn(async () => ({ messages: [{ seq: 1, id: 'm9', at: '2026-11-12T10:00:00.000Z', author: 'owner', kind: 'text', text: 'Clip', chips: [], attachments: [{ name: 'walk.mov', path: 'walk.mov' }] } as BotChatMessage] }))
    render(<BotChat bot={bot} bots={bots} />)
    // Download on the web (Share in the app): the file is read to the phone page by page, then handed on.
    fireEvent.click(await screen.findByRole('button', { name: 'Download walk.mov' }))
    await waitFor(() => expect(filePieces).toHaveBeenCalledWith('bot-1', 'walk.mov', expect.any(Function), expect.anything()))
    expect(screen.getByRole('button', { name: 'Open Video: walk.mov' })).toBeInTheDocument()
  })

  it('shows a video of a message from elsewhere as a video box, not its file name', async () => {
    const bots = stubBots()
    bots.chat = vi.fn(async () => ({ messages: [{ seq: 1, id: 'm9', at: '2026-11-12T10:00:00.000Z', author: 'owner', kind: 'text', text: 'From the laptop', chips: [], attachments: [{ name: 'walk.mov' }] } as BotChatMessage] }))
    render(<BotChat bot={bot} bots={bots} />)
    await screen.findByText('From the laptop')
    expect(screen.getByRole('img', { name: 'Video: walk.mov' })).toBeInTheDocument()
    expect(document.querySelector('.bot-file-pill')).toBeNull()
  })
})

describe('upload progress', () => {
  it('is kept by the message’s key until its send ends', () => {
    reportUpload('k', 30, 120)
    expect(uploadProgress('k')).toEqual({ sent: 30, total: 120 })
    reportUpload('k', 500, 120)
    expect(uploadProgress('k')).toEqual({ sent: 120, total: 120 })
    endUpload('k')
    expect(uploadProgress('k')).toBeUndefined()
  })
})

describe('a thread message with pictures on its way', () => {
  const entry = (id: string, state: OutgoingMessage['state'], after = 'u1'): OutgoingMessage =>
    ({ id, text: '', tiles: [{ kind: 'picture', name: 'a.png', src: 'data:image/png;base64,AA==' }], createdAt: 1, state, after })
  const user = (id: string, turnId?: string) => ({ id, role: 'user', images: [{}], ...(turnId ? { turnId } : {}) })
  const words = (id: string) => ({ id, role: 'user' })

  it('goes once the thread shows a message of the person’s after the one that was last; one not sent stays', () => {
    addOutgoing('s', entry('one', 'sent'))
    addOutgoing('s', entry('two', 'failed'))
    expect(unshownOutgoing(outgoingMessages('s'), [user('u1')]).map((message) => message.id)).toEqual(['one', 'two'])
    settleOutgoing('s', [user('u1'), user('u2')])
    expect(outgoingMessages('s').map((message) => message.id)).toEqual(['two'])
  })

  it('still going up, is never hidden or let go for another message with pictures; once taken, its copy by place lets it go', () => {
    addOutgoing('s', entry('one', 'sending'))
    // Another message with pictures arrives while it goes up (a Retry, say): it stays, with its progress.
    const rows = [user('u1'), user('u2')]
    expect(unshownOutgoing(outgoingMessages('s'), rows).map((message) => message.id)).toEqual(['one'])
    settleOutgoing('s', rows)
    expect(outgoingMessages('s').map((message) => message.id)).toEqual(['one'])
    // It fails after all: still there, with why.
    updateOutgoing('s', 'one', { state: 'failed', error: 'Lost the link' })
    expect(unshownOutgoing(outgoingMessages('s'), rows).map((message) => message.error)).toEqual(['Lost the link'])
    // Sent again and taken by the computer: now a message with pictures after its last row is its copy.
    updateOutgoing('s', 'one', { state: 'sent', after: 'u2' })
    settleOutgoing('s', [...rows, user('u3')])
    expect(outgoingMessages('s')).toEqual([])
  })


  it('is never taken for older history loaded while it goes up, nor for another run’s message', () => {
    addOutgoing('s', entry('one', 'sending'))
    // A page of older messages arrives before the last row.
    settleOutgoing('s', [user('old-1'), user('old-2'), user('u1')])
    expect(outgoingMessages('s').map((message) => message.id)).toEqual(['one'])
    // Once the computer names the run, only that run's message is its copy.
    addOutgoing('s', { ...entry('one', 'sent'), runId: 'run-7' })
    settleOutgoing('s', [user('u1'), user('u2', 'run-6')])
    expect(outgoingMessages('s').map((message) => message.id)).toEqual(['one'])
    settleOutgoing('s', [user('u1'), user('u2', 'run-6'), user('u3', 'run-7')])
    expect(outgoingMessages('s')).toEqual([])
  })

  it('on Retry, is never taken for a message the person sent after it failed', async () => {
    vi.spyOn(FakeSession.prototype, 'send').mockRejectedValueOnce(new Error('The computer is not connected.'))
    const session = await open()
    pick(photo())
    await screen.findByRole('img', { name: 'photo.png' })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Retry sending photo.png' })
    // Another message goes after the failure, then the picture is sent again; its upload hangs.
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Meanwhile' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(session().sent.map((entry) => entry.text)).toEqual(['Meanwhile']))
    await screen.findByText('Meanwhile')
    vi.mocked(FakeSession.prototype.send).mockImplementationOnce(() => new Promise(() => undefined))
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.getByTestId('outgoing-message')).toHaveAttribute('data-state', 'sending'))
    // The thread goes on changing (the reply to "Meanwhile" streams in): the message on its way stays.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)) })
    expect(screen.getByTestId('outgoing-message')).toHaveAttribute('data-state', 'sending')
  })

  it('sent while the thread was still loading, is never taken for the history that arrives, only for its run', () => {
    addOutgoing('s', { ...entry('one', 'sending'), after: undefined })
    settleOutgoing('s', [user('old-1'), user('old-2')])
    expect(outgoingMessages('s').map((message) => message.id)).toEqual(['one'])
    addOutgoing('s', { ...entry('one', 'sending'), after: undefined, runId: 'run-9' })
    settleOutgoing('s', [user('old-1'), user('old-2'), user('new', 'run-9')])
    expect(outgoingMessages('s')).toEqual([])
  })

  async function open() {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }] })
    await screen.findByRole('button', { name: /^Thread settings: / })
    await waitFor(() => expect(screen.getByTestId('composer-file-input')).toBeInTheDocument())
    return () => (connection as FakeMousseConnection).lastSession!
  }
  const pick = (...files: File[]) => fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files } })

  it('shows the picture at once in a sent message’s tile, with its progress, then the thread’s copy in its place', async () => {
    let progress: ((sent: number, total: number) => void) | undefined
    let finish: () => void = () => undefined
    const real = FakeSession.prototype.send
    vi.spyOn(FakeSession.prototype, 'send').mockImplementation(function (this: FakeSession, threadId, text, options) {
      progress = options?.onProgress
      return new Promise<void>((resolve) => { finish = () => resolve(real.call(this, threadId, text, options)) })
    })
    await open()
    pick(photo())
    await screen.findByRole('img', { name: 'photo.png' })
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'The view' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    const outgoing = await screen.findByTestId('outgoing-message')
    expect(outgoing).toHaveTextContent('The view')
    expect(outgoing.querySelector('.m-tile--picture img')).toHaveAttribute('src', expect.stringMatching(/^data:image\//))
    act(() => progress?.(60, 100))
    expect(await screen.findByRole('progressbar', { name: 'Sending photo.png' })).toHaveAttribute('aria-valuenow', '60')
    await act(async () => finish())
    await waitFor(() => expect(screen.queryByTestId('outgoing-message')).toBeNull())
    const sent = [...document.querySelectorAll('[data-role="user"]')].at(-1)!
    expect(sent).toHaveTextContent('The view')
    expect(sent.querySelector('.m-tile--picture img')).toHaveAttribute('src', expect.stringMatching(/^data:image\//))
  })

  it('shows the reply’s Thinking once the computer took a message with pictures, under it, never above it', async () => {
    let finish: () => void = () => undefined
    let take: () => void = () => undefined
    const real = FakeSession.prototype.send
    vi.spyOn(FakeSession.prototype, 'send').mockImplementation(function (this: FakeSession, threadId, text, options) {
      take = () => options?.accepted?.({})
      return new Promise<void>((resolve) => { finish = () => resolve(real.call(this, threadId, text, options)) })
    })
    await open()
    pick(photo())
    await screen.findByRole('img', { name: 'photo.png' })
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'The view' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    const outgoing = await screen.findByTestId('outgoing-message')
    expect(screen.queryByTestId('turn-live')).toBeNull()
    act(() => take())
    const live = screen.getByTestId('turn-live')
    expect(outgoing.compareDocumentPosition(live) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(live.closest('.m-tl-turn')).toBe(outgoing.closest('.m-tl-turn'))
    await act(async () => finish())
    await waitFor(() => expect(screen.queryByTestId('outgoing-message')).toBeNull())
  })

  it('shows a small clock by its time while it goes up, with no words, and none once the computer has it', async () => {
    let finish: () => void = () => undefined
    const real = FakeSession.prototype.send
    vi.spyOn(FakeSession.prototype, 'send').mockImplementation(function (this: FakeSession, threadId, text, options) {
      return new Promise<void>((resolve) => { finish = () => resolve(real.call(this, threadId, text, options)) })
    })
    await open()
    pick(photo())
    await screen.findByRole('img', { name: 'photo.png' })
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'The view' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    const outgoing = await screen.findByTestId('outgoing-message')
    const status = outgoing.querySelector<HTMLElement>('.m-tl-outgoing__status')!
    const clock = within(status).getByRole('img', { name: 'Sending' })
    expect(clock).toHaveAttribute('width', '10')
    expect(status.querySelector('time')).toBeTruthy()
    expect(status).not.toHaveTextContent(/Sending/)
    await act(async () => finish())
    await waitFor(() => expect(screen.queryByTestId('outgoing-message')).toBeNull())
  })

  it('keeps a message that was not sent in the thread with why, and Retry sends it again', async () => {
    const real = FakeSession.prototype.send
    const send = vi.spyOn(FakeSession.prototype, 'send').mockRejectedValueOnce(new Error('A reply is already running in this thread.'))
    const session = await open()
    pick(photo())
    await screen.findByRole('img', { name: 'photo.png' })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    const outgoing = await screen.findByTestId('outgoing-message')
    await waitFor(() => expect(outgoing).toHaveAttribute('data-state', 'failed'))
    expect(outgoing).toHaveTextContent('Not sent: A reply is already running in this thread.')
    expect(screen.getByRole('button', { name: 'Retry sending photo.png' })).toBeInTheDocument()
    // The composer is free for the next message: the picture is not put back there.
    expect(document.querySelector('.m-composer__attachments')).toBeNull()
    send.mockImplementation(function (this: FakeSession, ...args) { return real.apply(this, args) })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(session().sent).toHaveLength(1))
    await waitFor(() => expect(screen.queryByTestId('outgoing-message')).toBeNull())
  })

  it('is gone for good once a message that was not sent is deleted', async () => {
    const send = vi.spyOn(FakeSession.prototype, 'send').mockRejectedValueOnce(new Error('The computer is busy.'))
    await open()
    pick(photo())
    await screen.findByRole('img', { name: 'photo.png' })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByText('Not sent: The computer is busy.')
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(screen.queryByTestId('outgoing-message')).toBeNull()
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('keeps a message whose Retry is refused in the thread, with why and no Retry, since the composer let it go', async () => {
    vi.spyOn(FakeSession.prototype, 'send')
      .mockRejectedValueOnce(new Error('A reply is already running in this thread.'))
      .mockRejectedValueOnce(new NetError('file_unsupported', 'This type of file is not taken.', { details: { file: 'photo.png' } }))
    await open()
    pick(photo())
    await screen.findByRole('img', { name: 'photo.png' })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Retry sending photo.png' })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    const outgoing = await screen.findByTestId('outgoing-message')
    await waitFor(() => expect(outgoing).toHaveTextContent('Not sent: photo.png: This type of file is not taken.'))
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument()
  })

  it('sends a Retry through the thread as it is when pressed, after its screen opened again', async () => {
    const send = vi.spyOn(FakeSession.prototype, 'send').mockRejectedValueOnce(new Error('The computer is not connected.'))
    const session = await open()
    pick(photo())
    await screen.findByRole('img', { name: 'photo.png' })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Retry sending photo.png' })
    const before = session()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    act(() => before.close('Synthetic link drop.', 'lost'))
    fireEvent.click(await screen.findByText('Fetch extra Kokoro voices on first use'))
    await waitFor(() => expect(session()).not.toBe(before))
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(session().sent).toHaveLength(1))
    const keys = send.mock.calls.map(([, , options]) => options?.clientRequestId)
    expect(keys).toEqual([expect.any(String), keys[0]])
    expect(before.sent).toHaveLength(0)
  })
})
