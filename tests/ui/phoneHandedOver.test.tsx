// A computer's owner gives this phone to somebody else, or takes it back: nothing the last person wrote there waits in a
// message box for the next one. A change of level for the same person keeps the words (accessLowered.test.tsx).
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AccessListener } from '../../src/connection/types'
import { resetSendingDrafts } from '../../src/ui/components/Composer'
import { NetError } from '../../src/net/errors'
import { FakeMousseConnection, FakeSession } from '../../src/ui/dev/fakeConnection'
import { addOutgoing, outgoingMessages, resetOutgoing, updateOutgoing } from '../../src/ui/lib/outgoingMessages'
import { handOverComposers, loadDraft, loadDraftSending, saveDraft, saveDraftSending } from '../../src/ui/lib/composerPrefs'
import { saveDraftAttachments } from '../../src/ui/lib/draftAttachments'
import { loadDraftQuotes, saveDraftQuotes } from '../../src/ui/lib/composerQuotes'
import { fakeIndexedDb } from './fakeIndexedDb'
import { installMatchMedia, renderApp } from './helpers'

const THREAD = { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-voices' }
const phone = FakeMousseConnection.prototype as { onComputerAccessChange?: unknown }
/** The draft store's pictures and files. The app opens it once, so every test here shares it. */
const files = fakeIndexedDb()

beforeEach(() => {
  localStorage.clear()
  files.rows.clear()
  vi.stubGlobal('indexedDB', files.factory)
  installMatchMedia()
  resetOutgoing()
})
afterEach(() => {
  delete phone.onComputerAccessChange
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetSendingDrafts()
  files.releaseWrites()
})

/** The app, and the owner's hand on whose the phone is on Studio Mac. */
function open(routes: NonNullable<Parameters<typeof renderApp>[0]>['routes'] = [{ name: 'home' }, THREAD]) {
  let tell!: AccessListener
  phone.onComputerAccessChange = (listener: AccessListener) => { tell = listener; return () => undefined }
  const { connection } = renderApp({ signedIn: true, routes })
  const end = (handedOver: boolean) => act(async () => {
    tell('node-studio', 'ended', handedOver ? { handedOver: true } : undefined)
    tell('node-studio', 'available')
  })
  return { connection: connection as FakeMousseConnection, handOver: () => end(true), sameHolder: () => end(false), tell: (...args: Parameters<AccessListener>) => tell(...args) }
}

/** What the last person left saved in message boxes: Studio's threads, its new thread and its bot, and elsewhere. */
function leaveDrafts() {
  for (const key of ['node-studio.t-voices', 'node-studio.new', 'bot:bot-inbox', 'node-laptop.t1', 'bot:elsewhere']) {
    saveDraft(key, `words in ${key}`)
    localStorage.setItem(`mousse.composer.sending.${key}`, '1')
    localStorage.setItem(`mousse.composer.skill.${key}`, JSON.stringify({ id: 's', name: 'skill' }))
    localStorage.setItem(`mousse.composer.botTags.${key}`, '[]')
    localStorage.setItem(`mousse.composer.unsent.${key}`, JSON.stringify([{ key: 'k', text: `held in ${key}`, process: 'killed' }]))
  }
}
const kept = () => Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!).filter((key) => key.startsWith('mousse.composer.')).sort()

it('drops what the last person left saved for that computer, its bots’ too; another computer’s and other bots’ stay', async () => {
  const { handOver } = open([{ name: 'home' }])
  await screen.findAllByText('Studio Mac')
  // Studio's lists, with its bots, have been read.
  await waitFor(() => expect(localStorage.getItem('mousse.lists.v2::node-studio')).not.toBeNull())
  leaveDrafts()
  const picture = { id: 'img-1', name: 'photo.jpg', mimeType: 'image/jpeg', data: 'AAAA', preview: '' }
  for (const key of ['node-studio.t-voices', 'bot:bot-inbox', 'node-laptop.t1']) await saveDraftAttachments(key, { images: [picture], files: [] })
  await handOver()
  await waitFor(() => expect([...files.rows.keys()]).toEqual(['node-laptop.t1']))
  expect(kept()).toEqual(['bot:elsewhere', 'node-laptop.t1'].flatMap((key) =>
    ['botTags', 'draft', 'sending', 'skill', 'unsent'].map((kind) => `mousse.composer.${kind}.${key}`)).sort())
})

it('drops the draft of a bot read live once a removal took the computer’s lists, when the phone is paired again by somebody else', async () => {
  const { tell } = open([{ name: 'home' }])
  await screen.findAllByText('Studio Mac')
  // Nothing was saved before: Studio's bots were read live.
  await waitFor(() => expect(localStorage.getItem('mousse.lists.v2::node-studio')).not.toBeNull())
  saveDraft('bot:bot-inbox', 'The owner’s note to the bot')
  saveDraft('bot:elsewhere', 'Another computer’s bot')
  await act(async () => tell('node-studio', 'ended'))
  await act(async () => tell('node-studio', 'ended', { handedOver: true }))
  expect(loadDraft('bot:bot-inbox')).toBe('')
  expect(loadDraft('bot:elsewhere')).toBe('Another computer’s bot')
})

it('keeps them all for a change of level of the same person', async () => {
  const { sameHolder } = open([{ name: 'home' }])
  await screen.findAllByText('Studio Mac')
  leaveDrafts()
  const before = kept()
  await sameHolder()
  expect(kept()).toEqual(before)
  expect(loadDraft('node-studio.t-voices')).toBe('words in node-studio.t-voices')
})

it('empties the message box on screen', async () => {
  const { handOver } = open()
  const field = await screen.findByLabelText('Message')
  await waitFor(() => expect(field).not.toBeDisabled())
  fireEvent.change(field, { target: { value: 'The owner’s half-written note' } })
  await handOver()
  await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
  expect(loadDraft('node-studio.t-voices')).toBe('')
})

/** A send the computer has not answered yet; it ends as its grant does. */
const unanswered = () => vi.spyOn(FakeSession.prototype, 'send').mockImplementation((_thread, _text, options) =>
  new Promise((_, reject) => options?.signal?.addEventListener('abort', () => reject(new NetError('cancelled')))))

const write = async (text: string) => {
  const field = await screen.findByLabelText('Message')
  await waitFor(() => expect(field).not.toBeDisabled())
  fireEvent.change(field, { target: { value: text } })
}

it('puts no words of a message on its way back, in the box or its draft', async () => {
  const { handOver } = open()
  await write('Try the other voice')
  const send = unanswered()
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  await handOver()
  expect(await screen.findByLabelText('Message')).toHaveValue('')
  expect(loadDraft('node-studio.t-voices')).toBe('')
  expect(loadDraftSending('node-studio.t-voices')).toBe(false)
})

it('puts no words of a message with a file back, nor its file', async () => {
  const { handOver } = open()
  await write('See the report')
  await waitFor(() => expect(screen.getByTestId('composer-file-input')).toBeInTheDocument())
  fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [new File(['%PDF-1.4'], 'report.pdf', { type: 'application/pdf' })] } })
  await screen.findByRole('group', { name: 'report.pdf' })
  const send = unanswered()
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  await handOver()
  expect(await screen.findByLabelText('Message')).toHaveValue('')
  expect(screen.queryByRole('group', { name: 'report.pdf' })).toBeNull()
  expect(loadDraft('node-studio.t-voices')).toBe('')
})

it('puts no words back of a message that had failed before', async () => {
  const { handOver } = open()
  await write('Failed before')
  const send = vi.spyOn(FakeSession.prototype, 'send').mockRejectedValue(new Error('The computer refused it.'))
  await waitFor(() => expect(screen.getByTestId('composer-file-input')).toBeInTheDocument())
  fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [new File(['%PDF-1.4'], 'first.pdf', { type: 'application/pdf' })] } })
  await screen.findByRole('group', { name: 'first.pdf' })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument()
  send.mockRestore()
  await handOver()
  expect(await screen.findByLabelText('Message')).toHaveValue('')
  expect(loadDraft('node-studio.t-voices')).toBe('')
})

it('takes back no words of a failed message whose grant ends after its computer changed hands; another computer’s still come back', () => {
  const grant = new AbortController()
  addOutgoing('node-studio.t1', { id: 'a', text: 'The owner’s', tiles: [], createdAt: 1, state: 'sending' }, grant.signal)
  updateOutgoing('node-studio.t1', 'a', { state: 'failed', error: 'No answer' })
  addOutgoing('node-laptop.t1', { id: 'b', text: 'Still theirs', tiles: [], createdAt: 1, state: 'sending' }, grant.signal)
  updateOutgoing('node-laptop.t1', 'b', { state: 'failed', error: 'No answer' })
  handOverComposers('node-studio', [])
  grant.abort()
  expect(outgoingMessages('node-studio.t1')).toEqual([])
  expect(loadDraft('node-studio.t1')).toBe('')
  expect(loadDraft('node-laptop.t1')).toBe('Still theirs')
})

/** Back to the threads, and into the thread again. */
const leave = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  await screen.findByPlaceholderText('Search threads')
}
const returnToThread = async () => {
  fireEvent.change(screen.getByPlaceholderText('Search threads'), { target: { value: 'Kokoro voices' } })
  fireEvent.click(await screen.findByText('Fetch extra Kokoro voices on first use'))
  return screen.findByLabelText('Message')
}
/** A message with a file whose send the computer refuses once its thread was left. */
async function refusedWhileAway(words: string) {
  await write(words)
  await waitFor(() => expect(screen.getByTestId('composer-file-input')).toBeInTheDocument())
  fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [new File(['%PDF-1.4'], 'report.pdf', { type: 'application/pdf' })] } })
  await screen.findByRole('group', { name: 'report.pdf' })
  let refuse!: () => void
  vi.spyOn(FakeSession.prototype, 'send').mockReturnValueOnce(new Promise((_, reject) => {
    refuse = () => reject(new NetError('file_unsupported', 'Studio Mac doesn’t take .pdf files.', { details: { file: 'report.pdf' } }))
  }))
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
  await leave()
  await act(async () => refuse())
}

it('offers no message with a file refused while its thread was closed, once the phone changed hands', async () => {
  const { handOver } = open()
  await refusedWhileAway('The owner’s report')
  await handOver()
  const field = await returnToThread()
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
  expect(field).toHaveValue('')
  expect(screen.queryByRole('group', { name: /report\.pdf/ })).toBeNull()
  expect(screen.queryByText('Couldn’t send:')).toBeNull()
  expect(loadDraft('node-studio.t-voices')).toBe('')
})

it('still offers it back to the same person after a change of level', async () => {
  const { sameHolder } = open()
  await refusedWhileAway('Still my report')
  await sameHolder()
  const field = await returnToThread()
  await waitFor(() => expect(field).toHaveValue('Still my report'))
  expect(await screen.findByRole('group', { name: 'report.pdf, not sent' })).toBeInTheDocument()
})

it('gives the next person’s own failed message back to them', async () => {
  const { handOver } = open()
  await write('The owner’s words')
  await handOver()
  await write('The guest’s own words')
  vi.spyOn(FakeSession.prototype, 'send').mockRejectedValueOnce(new NetError('file_unsupported', 'Not taken.'))
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('The guest’s own words'))
})

it('drops that computer’s saved quotes when the phone changed hands, and keeps them for the same person', async () => {
  const { handOver, sameHolder } = open([{ name: 'home' }])
  await screen.findAllByText('Studio Mac')
  saveDraftQuotes('node-studio.t-voices', [{ text: 'what the owner quoted' }])
  saveDraftQuotes('node-laptop.t1', [{ text: 'quoted elsewhere' }])
  await sameHolder()
  expect(loadDraftQuotes('node-studio.t-voices')).toEqual([{ text: 'what the owner quoted' }])
  await handOver()
  expect(loadDraftQuotes('node-studio.t-voices')).toEqual([])
  expect(loadDraftQuotes('node-laptop.t1')).toEqual([{ text: 'quoted elsewhere' }])
})

/** A message with a file whose attachments are still being saved when the phone changes hands, or a level changes. */
async function savingSlowly(words: string) {
  await write(words)
  await waitFor(() => expect(screen.getByTestId('composer-file-input')).toBeInTheDocument())
  fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [new File(['%PDF-1.4'], 'report.pdf', { type: 'application/pdf' })] } })
  await screen.findByRole('group', { name: 'report.pdf' })
  const send = vi.spyOn(FakeSession.prototype, 'send')
  files.holdWrites()
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
  return send
}
const settled = () => act(async () => { files.releaseWrites(); await new Promise((resolve) => setTimeout(resolve, 50)) })

it('leaves the next person’s draft alone when the last person’s message with a file settles late, and never sends it', async () => {
  const { handOver } = open()
  const send = await savingSlowly('The owner’s report')
  await handOver()
  await write('The guest’s own draft')
  await waitFor(() => expect(loadDraft('node-studio.t-voices')).toBe('The guest’s own draft'))
  saveDraftQuotes('node-studio.t-voices', [{ text: 'the guest quoted' }])
  // The guest's own message that may have been sent.
  saveDraftSending('node-studio.t-voices', true)
  await settled()
  expect(send).not.toHaveBeenCalled()
  expect(loadDraftSending('node-studio.t-voices')).toBe(true)
  expect(screen.getByLabelText('Message')).toHaveValue('The guest’s own draft')
  expect(loadDraft('node-studio.t-voices')).toBe('The guest’s own draft')
  expect(loadDraftQuotes('node-studio.t-voices')).toEqual([{ text: 'the guest quoted' }])
})

it('sends a message once its file is saved, and clears its draft, when the phone stays in the same hands', async () => {
  open()
  const send = await savingSlowly('Still my report')
  await settled()
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(loadDraft('node-studio.t-voices')).toBe(''))
  expect(files.rows.has('node-studio.t-voices')).toBe(false)
})

it('leaves the next person’s draft alone when the computer takes the last person’s message with a file after the handover', async () => {
  const { handOver } = open()
  await write('The owner’s report')
  await waitFor(() => expect(screen.getByTestId('composer-file-input')).toBeInTheDocument())
  fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [new File(['%PDF-1.4'], 'report.pdf', { type: 'application/pdf' })] } })
  await screen.findByRole('group', { name: 'report.pdf' })
  let take!: () => void
  const send = vi.spyOn(FakeSession.prototype, 'send').mockReturnValueOnce(new Promise<void>((resolve) => { take = resolve }))
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  await handOver()
  await write('The guest’s own draft')
  await waitFor(() => expect(loadDraft('node-studio.t-voices')).toBe('The guest’s own draft'))
  await act(async () => { take(); await new Promise((resolve) => setTimeout(resolve, 50)) })
  expect(screen.getByLabelText('Message')).toHaveValue('The guest’s own draft')
  expect(loadDraft('node-studio.t-voices')).toBe('The guest’s own draft')
})
