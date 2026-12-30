// A computer's owner gives this phone to somebody else, or takes it back: nothing the last person wrote there waits in a
// message box for the next one. A change of level for the same person keeps the words (accessLowered.test.tsx).
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LinkDownError, type AccessListener } from '../../src/connection/types'
import { resetSendingDrafts } from '../../src/ui/components/Composer'
import { NetError } from '../../src/net/errors'
import { FakeBots } from '../../src/ui/dev/fakeBots'
import { FakeMousseConnection, FakeSession } from '../../src/ui/dev/fakeConnection'
import { addOutgoing, outgoingMessages, resetOutgoing, updateOutgoing } from '../../src/ui/lib/outgoingMessages'
import { ensureDraftOrigin, handOverComposers, holdUnsent, loadDraft, loadDraftSending, resetHandovers, saveDraft, saveDraftSending, saveDraftSkill, setSendModeWhileReplying } from '../../src/ui/lib/composerPrefs'
import { saveDraftAttachments } from '../../src/ui/lib/draftAttachments'
import { COMPOSER_QUOTE_EVENT, loadDraftQuotes, saveDraftQuotes } from '../../src/ui/lib/composerQuotes'
import { draftOf as pageDraft, reviewAttempt, saveDraft as savePageDraft, saveReviewAttempt } from '../../src/ui/github/drafts'
import { fakeIndexedDb } from './fakeIndexedDb'
import { installMatchMedia, renderApp, savedOnPhone } from './helpers'

/** Pictures picked are read as they are, unless a test holds them back until `read`. */
const pictureReads = vi.hoisted(() => ({ waiting: undefined as Promise<void> | undefined }))
vi.mock('../../src/ui/lib/images', async (original) => {
  const real = await original<typeof import('../../src/ui/lib/images')>()
  return { ...real, readImage: async (file: File) => { await pictureReads.waiting; return real.readImage(file) } }
})
function holdPictureReads() {
  let read!: () => void
  pictureReads.waiting = new Promise((resolve) => { read = resolve })
  return () => act(async () => { pictureReads.waiting = undefined; read(); await new Promise((resolve) => setTimeout(resolve, 50)) })
}

const THREAD = { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-voices' }
const phone = FakeMousseConnection.prototype as { onComputerAccessChange?: unknown }
/** The draft store's pictures and files. The app opens it once, so every test here shares it. */
const files = fakeIndexedDb()

beforeEach(() => {
  localStorage.clear()
  files.rows.clear()
  vi.stubGlobal('indexedDB', files.factory)
  resetHandovers()
  installMatchMedia()
  resetOutgoing()
})
afterEach(() => {
  delete phone.onComputerAccessChange
  setSendModeWhileReplying('queue')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetSendingDrafts()
  files.releaseWrites()
  files.releaseReads()
  pictureReads.waiting = undefined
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

it('drops what was written on that computer’s pull requests, sent or not; another computer’s stays', async () => {
  const { handOver, sameHolder } = open([{ name: 'home' }])
  await screen.findAllByText('Studio Mac')
  const [mine, other] = ['node-studio/github.com/o/r#7', 'node-laptop/github.com/o/r#7']
  for (const page of [mine, other]) {
    savePageDraft(page, 'comment', { text: 'Not for the next one' })
    saveReviewAttempt(page, { of: 'a review', send: { key: 'k' } })
  }
  // As when storage filled up between a page and its index.
  localStorage.removeItem('mousse.github.pages')
  await sameHolder()
  expect(pageDraft(mine, 'comment')?.text).toBe('Not for the next one')
  await handOver()
  expect([pageDraft(mine, 'comment'), reviewAttempt(mine), localStorage.getItem(`mousse.github.${mine}`)]).toEqual([undefined, undefined, null])
  expect([pageDraft(other, 'comment')?.text, reviewAttempt(other)?.send.key]).toEqual(['Not for the next one', 'k'])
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

/** Drafts of bots Studio's lists don't name (deleted there): Studio's, Laptop's, one both wrote in, and one from before. */
function leaveUnlistedBotDrafts() {
  for (const [key, nodes] of [['bot:bot-deleted', ['node-studio']], ['bot:bot-laptop', ['node-laptop']], ['bot:bot-shared', ['node-laptop', 'node-studio']], ['bot:bot-legacy', []]] as const) {
    saveDraft(key, `words in ${key}`)
    localStorage.setItem(`mousse.composer.skill.${key}`, JSON.stringify({ id: 's', name: 'skill' }))
    for (const node of nodes) ensureDraftOrigin(key, node)
  }
}
const unlisted = () => ['bot:bot-deleted', 'bot:bot-laptop', 'bot:bot-shared', 'bot:bot-legacy'].map(loadDraft)

it('drops the draft of a bot its computer no longer lists, by the computer saved with it, with its flags and attachments', async () => {
  const { handOver } = open([{ name: 'home' }])
  await screen.findAllByText('Studio Mac')
  leaveUnlistedBotDrafts()
  const picture = { id: 'img-1', name: 'photo.jpg', mimeType: 'image/jpeg', data: 'AAAA', preview: '' }
  for (const key of ['bot:bot-deleted', 'bot:bot-laptop']) await saveDraftAttachments(key, { images: [picture], files: [] })
  await handOver()
  await waitFor(() => expect([...files.rows.keys()]).toEqual(['bot:bot-laptop']))
  // A draft both computers' bots with one id wrote in goes with either's handover; one from before names none, and stays.
  expect(unlisted()).toEqual(['', 'words in bot:bot-laptop', '', 'words in bot:bot-legacy'])
  expect(kept().filter((key) => /bot-(deleted|laptop|shared|legacy)$/.test(key))).toEqual([
    'mousse.composer.draft.bot:bot-laptop', 'mousse.composer.draft.bot:bot-legacy', 'mousse.composer.origin.bot:bot-laptop',
    'mousse.composer.skill.bot:bot-laptop', 'mousse.composer.skill.bot:bot-legacy',
  ])
})

it('keeps them and the computers saved with them for a change of level of the same person', async () => {
  const { sameHolder } = open([{ name: 'home' }])
  await screen.findAllByText('Studio Mac')
  leaveUnlistedBotDrafts()
  const before = kept()
  await sameHolder()
  expect(kept()).toEqual(before)
  expect(unlisted()).toEqual(['words in bot:bot-deleted', 'words in bot:bot-laptop', 'words in bot:bot-shared', 'words in bot:bot-legacy'])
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
  // Once access ended the app connects again, and says so in place of the list until a computer's lists are back.
  fireEvent.change(await screen.findByPlaceholderText('Search threads'), { target: { value: 'Kokoro voices' } })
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

const NEW_THREAD = [{ name: 'home' as const }, { name: 'new' as const, nodeId: 'node-studio', projectId: 'p-mousse' }]

it('empties the new thread’s box on screen, and saves the next person’s words, not the last one’s', async () => {
  const { handOver } = open(NEW_THREAD)
  await write('The owner’s idea')
  await waitFor(() => expect(loadDraft('node-studio.new')).toBe('The owner’s idea'))
  await handOver()
  await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
  expect(loadDraft('node-studio.new')).toBe('')
  await write('The guest’s idea')
  await waitFor(() => expect(loadDraft('node-studio.new')).toBe('The guest’s idea'))
})

it('keeps the new thread’s words on screen for a change of level of the same person', async () => {
  const { sameHolder } = open(NEW_THREAD)
  await write('Still my idea')
  await sameHolder()
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(await screen.findByLabelText('Message')).toHaveValue('Still my idea')
  expect(loadDraft('node-studio.new')).toBe('Still my idea')
})

it('empties a thread’s box that stays on screen: its words, quote and file, and a message offered back with Restore', async () => {
  open()
  // A message with a file the computer refused while new words were written: offered back with Restore.
  await write('The owner’s report')
  await waitFor(() => expect(screen.getByTestId('composer-file-input')).toBeInTheDocument())
  const pick = (name: string) => fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [new File(['%PDF-1.4'], name, { type: 'application/pdf' })] } })
  pick('report.pdf')
  await screen.findByRole('group', { name: 'report.pdf' })
  let refuse!: () => void
  vi.spyOn(FakeSession.prototype, 'send').mockReturnValueOnce(new Promise((_, reject) => {
    refuse = () => reject(new NetError('file_unsupported', 'Studio Mac doesn’t take .pdf files.', { details: { file: 'report.pdf' } }))
  }))
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
  await write('More from the owner')
  await act(async () => refuse())
  expect(await screen.findByRole('button', { name: 'Restore' })).toBeInTheDocument()
  pick('notes.pdf')
  await screen.findByRole('group', { name: 'notes.pdf' })
  act(() => { window.dispatchEvent(new CustomEvent(COMPOSER_QUOTE_EVENT, { detail: { target: screen.getByLabelText('Message'), quote: { text: 'what the owner quoted' } } })) })
  await screen.findByRole('list', { name: 'Replying to' })
  // Another computer's phone changed hands: this box stays as it is.
  act(() => { handOverComposers('node-laptop', []) })
  expect(screen.getByLabelText('Message')).toHaveValue('More from the owner')
  expect(screen.getByRole('button', { name: 'Restore' })).toBeInTheDocument()
  act(() => { handOverComposers('node-studio', []) })
  await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
  expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull()
  expect(screen.queryByRole('group', { name: 'notes.pdf' })).toBeNull()
  expect(screen.queryByRole('list', { name: 'Replying to' })).toBeNull()
  await write('The guest’s words')
  await waitFor(() => expect(loadDraft('node-studio.t-voices')).toBe('The guest’s words'))
  expect(loadDraftQuotes('node-studio.t-voices')).toEqual([])
})

it('empties a box that stays on screen of the last person’s skill, picture and “may have been sent” warning', async () => {
  const key = 'node-studio.t-voices'
  saveDraft(key, 'Maybe sent before')
  saveDraftSending(key, true)
  saveDraftSkill(key, { id: 'skill-review', name: 'Code review', description: 'Reviews code' })
  await saveDraftAttachments(key, { images: [{ id: 'img-1', name: 'photo.jpg', mimeType: 'image/jpeg', data: 'AAAA', preview: '' }], files: [] })
  open()
  expect(await screen.findByRole('button', { name: 'Remove skill Code review' })).toBeInTheDocument()
  expect(await screen.findByRole('button', { name: 'Remove photo.jpg' })).toBeInTheDocument()
  expect(screen.getByText('This message may have been sent.')).toBeInTheDocument()
  act(() => { handOverComposers('node-studio', []) })
  await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
  expect(screen.queryByRole('button', { name: 'Remove skill Code review' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Remove photo.jpg' })).toBeNull()
  expect(screen.queryByText('This message may have been sent.')).toBeNull()
})

it('takes the last person’s note about a file not sent off a box that stays on screen', async () => {
  open()
  await write('The owner’s report')
  await waitFor(() => expect(screen.getByTestId('composer-file-input')).toBeInTheDocument())
  fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [new File(['%PDF-1.4'], 'report.pdf', { type: 'application/pdf' })] } })
  await screen.findByRole('group', { name: 'report.pdf' })
  vi.spyOn(FakeSession.prototype, 'send').mockRejectedValueOnce(new NetError('file_unsupported', 'Studio Mac doesn’t take .pdf files.', { details: { file: 'report.pdf' } }))
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('report.pdf wasn’t sent.')
  act(() => { handOverComposers('node-studio', []) })
  await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
  expect(screen.queryByText(/report\.pdf wasn’t sent/)).toBeNull()
})

const png = (name: string) => new File([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], name, { type: 'image/png' })
const pickPicture = async (name: string) => {
  await waitFor(() => expect(screen.getByTestId('composer-file-input')).toBeInTheDocument())
  fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [png(name)] } })
}
const savedPicture = { id: 'img-owner', name: 'owner.jpg', mimeType: 'image/jpeg', data: 'AAAA', preview: '' }

it('puts back no saved picture whose read comes after the phone changed hands, nor saves it again', async () => {
  await saveDraftAttachments('node-studio.new', { images: [savedPicture], files: [] })
  files.holdReads()
  const { handOver } = open(NEW_THREAD)
  await screen.findByLabelText('Message')
  await handOver()
  await act(async () => { files.releaseReads(); await new Promise((resolve) => setTimeout(resolve, 50)) })
  expect(screen.queryByRole('button', { name: 'Remove owner.jpg' })).toBeNull()
  expect(files.rows.has('node-studio.new')).toBe(false)
  // The next person's own picture is kept, and saved.
  await pickPicture('guest.png')
  expect(await screen.findByRole('button', { name: 'Remove guest.png' })).toBeInTheDocument()
  await waitFor(() => expect((files.rows.get('node-studio.new') as { images: { name: string }[] } | undefined)?.images.map((image) => image.name)).toEqual(['guest.png']))
})

it('puts a saved picture read late back for the same person', async () => {
  await saveDraftAttachments('node-studio.new', { images: [savedPicture], files: [] })
  files.holdReads()
  open(NEW_THREAD)
  await screen.findByLabelText('Message')
  await act(async () => { files.releaseReads(); await new Promise((resolve) => setTimeout(resolve, 50)) })
  expect(await screen.findByRole('button', { name: 'Remove owner.jpg' })).toBeInTheDocument()
})

it('adds no picture picked before the phone changed hands and read after; the next person’s own picture stays', async () => {
  const { handOver } = open(NEW_THREAD)
  await screen.findByLabelText('Message')
  const read = holdPictureReads()
  await pickPicture('owner.png')
  await handOver()
  await read()
  expect(screen.queryByRole('button', { name: 'Remove owner.png' })).toBeNull()
  await pickPicture('guest.png')
  expect(await screen.findByRole('button', { name: 'Remove guest.png' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Remove owner.png' })).toBeNull()
})

it('adds a picture read late for the same person', async () => {
  open(NEW_THREAD)
  await screen.findByLabelText('Message')
  const read = holdPictureReads()
  await pickPicture('mine.png')
  await read()
  expect(await screen.findByRole('button', { name: 'Remove mine.png' })).toBeInTheDocument()
})

/** A new thread whose making waits: `made` answers with it, `refused` fails it. */
function makingThread() {
  const real = FakeSession.prototype.createThread
  let answer!: (made: boolean) => void
  const create = vi.spyOn(FakeSession.prototype, 'createThread').mockImplementation(function (this: FakeSession, input) {
    return new Promise((resolve, reject) => { answer = (made) => (made ? resolve(real.call(this, input)) : reject(new Error('The computer refused it.'))) })
  })
  return { create, made: () => act(async () => answer(true)), refused: () => act(async () => answer(false)) }
}
const NEW = [{ name: 'home' as const }, { name: 'new' as const, nodeId: 'node-studio', projectId: 'p-mousse' }]

it('puts no words of a new thread’s first message back when the thread is made after the phone changed hands', async () => {
  const { handOver } = open(NEW)
  await write('Fix the upload test')
  const { create, made } = makingThread()
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
  await handOver()
  const send = vi.spyOn(FakeSession.prototype, 'send')
  await made()
  // The thread is made, and what follows it has run: the screen stays, as the thread was the last person's.
  const threadId = (await create.mock.results[0]!.value as { id: string }).id
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
  expect(screen.queryByRole('button', { name: /^Thread settings: / })).toBeNull()
  expect(outgoingMessages(`node-studio.${threadId}`)).toEqual([])
  expect([loadDraft(`node-studio.${threadId}`), loadDraft('node-studio.new')]).toEqual(['', ''])
  expect(send).not.toHaveBeenCalled()
})

it('shows none of the last person’s message while its thread is made after the phone changed hands, nor opens that thread', async () => {
  const { handOver } = open(NEW)
  await write('The owner’s idea')
  const { create, made } = makingThread()
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
  expect(screen.getByText('The owner’s idea')).toBeInTheDocument()
  await handOver()
  expect(screen.queryByText('The owner’s idea')).toBeNull()
  await made()
  await create.mock.results[0]!.value
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
  expect(screen.queryByText('The owner’s idea')).toBeNull()
  expect(screen.queryByRole('button', { name: /^Thread settings: / })).toBeNull()
  // The guest writes their own.
  await write('The guest’s idea')
  await waitFor(() => expect(loadDraft('node-studio.new')).toBe('The guest’s idea'))
})

it('shows the message while its thread is made, and opens it, when the phone stays in the same hands', async () => {
  open(NEW)
  await write('My idea')
  const { create, made } = makingThread()
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
  expect(screen.getByText('My idea')).toBeInTheDocument()
  await made()
  expect(await screen.findByRole('button', { name: /^Thread settings: / })).toBeInTheDocument()
})

/** A new thread whose first making fails on a dropped link; the next try, once the link is back, makes it. */
function droppedOnce() {
  const real = FakeSession.prototype.createThread
  return vi.spyOn(FakeSession.prototype, 'createThread')
    .mockImplementationOnce(async () => { throw new LinkDownError() })
    .mockImplementation(function (this: FakeSession, input) { return real.call(this, input) })
}

it('makes no thread for the last person when the phone changed hands while a dropped link waited to try again', async () => {
  const { handOver } = open(NEW)
  await write('The owner’s idea')
  const create = droppedOnce()
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
  // The link is back for the next person before the next try.
  await handOver()
  await act(() => new Promise((resolve) => setTimeout(resolve, 1500)))
  expect(create).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('button', { name: /^Thread settings: / })).toBeNull()
  expect(screen.queryByText('The owner’s idea')).toBeNull()
})

it('makes the thread once after a dropped link when the phone stays in the same hands', async () => {
  open(NEW)
  await write('My idea')
  const create = droppedOnce()
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(await screen.findByRole('button', { name: /^Thread settings: / }, { timeout: 4000 })).toBeInTheDocument()
  expect(create).toHaveBeenCalledTimes(2)
})

it('puts them back in the thread’s draft for the same person, as access ends before it is made', async () => {
  const { sameHolder } = open(NEW)
  await write('Fix the upload test')
  const { create, made } = makingThread()
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
  await sameHolder()
  await made()
  const threadId = (await create.mock.results[0]!.value as { id: string }).id
  await waitFor(() => expect(loadDraft(`node-studio.${threadId}`)).toBe('Fix the upload test'))
})

it('puts none back in the new thread’s box when making it fails after the phone changed hands', async () => {
  const { handOver } = open(NEW)
  await write('Fix the upload test')
  const { create, refused } = makingThread()
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
  await handOver()
  await refused()
  expect(await screen.findByLabelText('Message')).toHaveValue('')
  expect(loadDraft('node-studio.new')).toBe('')
  // Nor does the last person's failure show.
  expect(screen.queryByText('The computer refused it.')).toBeNull()
})

it('drops the draft of a bot chat opened here once its computer’s lists are gone, as after a removal and a new pairing', async () => {
  const { tell } = open([{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-inbox' }])
  const field = await screen.findByPlaceholderText('Message Pip', undefined, { timeout: 5000 })
  fireEvent.change(field, { target: { value: 'The owner’s note to Pip' } })
  await waitFor(() => expect(loadDraft('bot:bot-inbox')).toBe('The owner’s note to Pip'))
  saveDraft('bot:elsewhere', 'Another computer’s bot')
  // Removed: the lists go with the access. Paired again, the first hello says it is somebody else's phone.
  await act(async () => tell('node-studio', 'ended'))
  await act(async () => tell('node-studio', 'ended', { handedOver: true }))
  expect(loadDraft('bot:bot-inbox')).toBe('')
  expect(loadDraft('bot:elsewhere')).toBe('Another computer’s bot')
})

it('keeps a legacy bot draft, saved without its computer, whose computer this app never saw it on', async () => {
  // A limit: a bot draft key names no computer (`bot:<botId>`), and one saved before drafts kept their computer beside
  // them (`ensureDraftOrigin`) says nothing of whose it is. Without lists naming the bot, nor a chat of it opened since,
  // it stays: dropping it could drop another computer's draft, or the same person's.
  const { tell } = open([{ name: 'home' }])
  await screen.findAllByText('Studio Mac')
  await act(async () => tell('node-studio', 'ended'))
  saveDraft('bot:bot-from-before', 'Saved before this start')
  await act(async () => tell('node-studio', 'ended', { handedOver: true }))
  expect(loadDraft('bot:bot-from-before')).toBe('Saved before this start')
})

/**
 * A message waits while Studio is out of reach. The owner gives the phone away meanwhile, or not; then the link is back
 * (the computer says whose the phone is before anything can go, `sameAccess`). `sent` lists every word that reached it.
 */
async function waitingMessage(routes: Parameters<typeof open>[0], words: string, prepare: () => Promise<void> = async () => undefined) {
  const app = open(routes)
  const sent: string[] = []
  for (const way of ['send', 'enqueue', 'steer'] as const) {
    const real = FakeSession.prototype[way] as (...args: unknown[]) => unknown
    vi.spyOn(FakeSession.prototype, way).mockImplementation(function (this: FakeSession, ...args: unknown[]) {
      // The computer starting a queued message itself carries no key of the phone's.
      if ((args[2] as { clientRequestId?: string } | undefined)?.clientRequestId) sent.push(args[1] as string)
      return real.apply(this, args)
    } as never)
  }
  const realBots = FakeBots.prototype.send
  vi.spyOn(FakeBots.prototype, 'send').mockImplementation(function (this: FakeBots, ...args) {
    sent.push(args[1])
    return realBots.apply(this, args)
  })
  const bot = routes?.at(-1)?.name === 'bot'
  const box = () => (bot ? screen.findByPlaceholderText('Message Pip', undefined, { timeout: 5_000 }) : screen.findByLabelText('Message'))
  const field = await box()
  await waitFor(() => expect(field).not.toBeDisabled())
  await prepare()
  act(() => app.connection.goOffline('node-studio'))
  fireEvent.change(field, { target: { value: words } })
  fireEvent.click(screen.getByRole('button', { name: /^(Send|Queue message|Steer message)$/ }))
  // It waits, and the person can take it back.
  await screen.findByRole('button', { name: 'Delete' }, { timeout: 6_000 })
  expect(screen.getByText(words)).toBeInTheDocument()
  expect(sent).toEqual([])
  const linkBack = async () => {
    app.connection.comeBack('node-studio')
    await waitFor(() => expect(app.connection.lastSession?.state()).toBe('open'), { timeout: 15_000 })
    await act(() => new Promise((resolve) => setTimeout(resolve, 2_500)))
  }
  return { ...app, sent, box, linkBack }
}
const withFile = async () => {
  await waitFor(() => expect(screen.getByTestId('composer-file-input')).toBeInTheDocument())
  fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [new File(['%PDF-1.4'], 'report.pdf', { type: 'application/pdf' })] } })
  await screen.findByRole('group', { name: 'report.pdf' })
}
const WAITING = [
  ['in a thread', THREAD, undefined],
  ['in a thread whose reply runs, for its queue', { ...THREAD, threadId: 't-redesign' }, undefined],
  ['in a thread whose reply runs, to steer it', { ...THREAD, threadId: 't-redesign' }, async () => act(() => setSendModeWhileReplying('steer'))],
  ['with a file in a thread', THREAD, withFile],
  ['in a bot chat', { name: 'bot' as const, nodeId: 'node-studio', botId: 'bot-inbox' }, undefined],
] as const

it.each(WAITING)('never sends the last person’s message that waited %s, and keeps none of its words', async (_where, route, prepare) => {
  const words = 'The owner’s waiting words'
  const { sent, box, handOver, linkBack } = await waitingMessage([{ name: 'home' }, route], words, prepare)
  await handOver()
  await linkBack()
  expect(sent).toEqual([])
  expect(await box()).toHaveValue('')
  expect(document.body).not.toHaveTextContent(words)
  expect(savedOnPhone()).not.toContain(words)
  expect([...files.rows.keys()]).toEqual([])
}, 40_000)

it.each(WAITING)('sends it once when the phone stays in the same hands: %s', async (_where, route, prepare) => {
  const words = 'My waiting words'
  const { sent, linkBack } = await waitingMessage([{ name: 'home' }, route], words, prepare)
  await linkBack()
  await waitFor(() => expect(sent).toEqual([words]), { timeout: 8_000 })
}, 40_000)

it('drops a bot message that waited when the app was closed, also once nothing lists its bot', async () => {
  // What an app closed while the message waited leaves: the words, held with their computer.
  holdUnsent('bot:bot-deleted', 'k1', 'The owner’s waiting words', 'node-studio')
  resetHandovers()
  const { handOver } = open([{ name: 'home' }])
  await screen.findAllByText('Studio Mac')
  await handOver()
  expect(savedOnPhone()).not.toContain('waiting words')
})

it.each([['drops', true], ['sends once', false]] as const)('%s a new thread’s first message that waited, as the phone changed hands or not', async (_what, changedHands) => {
  const { connection, handOver } = open(NEW)
  const words = 'Fix the upload test'
  await write(words)
  const { create, made } = makingThread()
  const real = FakeSession.prototype.send
  const taken: string[] = []
  let tries = 0
  vi.spyOn(FakeSession.prototype, 'send').mockImplementation(async function (this: FakeSession, ...args) {
    // The computer goes out of reach as the message is on its way to it.
    if (tries++ === 0) {
      connection.goOffline('node-studio')
      throw new NetError('peer_offline')
    }
    // The computer starting the queued one itself carries no key of the phone's.
    if (args[2]?.clientRequestId) taken.push(args[1])
    return real.apply(this, args)
  })
  const queued = FakeSession.prototype.enqueue
  vi.spyOn(FakeSession.prototype, 'enqueue').mockImplementation(function (this: FakeSession, ...args) {
    taken.push(args[1])
    return queued.apply(this, args)
  })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
  await made()
  const { id } = await create.mock.results[0]!.value as { id: string }
  await screen.findByText('Waiting to send', undefined, { timeout: 6_000 })
  // One written after it waits behind it.
  await write('And bump the version')
  fireEvent.click(screen.getByRole('button', { name: /^(Send|Queue message)$/ }))
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Delete' })).toHaveLength(2), { timeout: 6_000 })
  if (changedHands) await handOver()
  connection.comeBack('node-studio')
  await waitFor(() => expect(connection.lastSession?.state()).toBe('open'), { timeout: 15_000 })
  await act(() => new Promise((resolve) => setTimeout(resolve, 2_500)))
  expect(taken).toEqual(changedHands ? [] : [words, 'And bump the version'])
  expect(screen.queryByText('Waiting to send')).toBeNull()
  if (!changedHands) return
  expect(outgoingMessages(`node-studio.${id}`)).toEqual([])
  for (const gone of [words, 'And bump the version']) {
    expect(document.body).not.toHaveTextContent(gone)
    expect(savedOnPhone()).not.toContain(gone)
  }
}, 40_000)
