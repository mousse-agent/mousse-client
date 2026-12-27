import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, fireEvent } from '@testing-library/react'
import { installMatchMedia, renderApp } from './helpers'
import { fakeIndexedDb } from './fakeIndexedDb'
import { FakeSession } from '../../src/ui/dev/fakeConnection'
import { resetSendingDrafts } from '../../src/ui/components/Composer'

// The draft's attachments are kept in IndexedDB: this file has one, opened as the first composer reads its draft.
const store = fakeIndexedDb()
vi.stubGlobal('indexedDB', store.factory)
afterAll(() => vi.unstubAllGlobals())

beforeEach(() => {
  installMatchMedia()
  store.releaseWrites()
  store.rows.clear()
  resetSendingDrafts()
  vi.restoreAllMocks()
})

const KEY = 'node-studio.t-voices'
const pdf = () => new File(['%PDF-1.4'], 'Q4 report.pdf', { type: 'application/pdf' })

async function open() {
  const view = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }] })
  await screen.findByRole('button', { name: /^Thread settings: / })
  await waitFor(() => expect(screen.getByTestId('composer-file-input')).toBeInTheDocument())
  return view
}

/** Sends a message with a PDF whose upload never ends. */
async function sendPdf() {
  vi.spyOn(FakeSession.prototype, 'send').mockReturnValue(new Promise<void>(() => undefined))
  const first = await open()
  fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [pdf()] } })
  await screen.findByRole('group', { name: 'Q4 report.pdf' })
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Keep me' } })
  await waitFor(() => expect(store.rows.has(KEY)).toBe(true))
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
  return first
}

/** The same, and the app closes. */
async function sendAndLeave() {
  const app = await sendPdf()
  app.unmount()
}

describe('a message with files on its way', () => {
  it('keeps its saved draft, attachments included, while the computer has not answered', async () => {
    await sendPdf()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.change(await screen.findByPlaceholderText('Search threads'), { target: { value: 'Kokoro voices' } })
    expect(localStorage.getItem(`mousse.composer.draft.${KEY}`)).toBe('Keep me')
    expect(store.rows.has(KEY)).toBe(true)
    // Opened again before the answer, the box is empty: the message is still on its way.
    fireEvent.click(await screen.findByText('Fetch extra Kokoro voices on first use'))
    await screen.findByLabelText('Message')
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(screen.getByLabelText('Message')).toHaveValue('')
    expect(document.querySelector('.m-composer__attachments')).toBeNull()
    expect(localStorage.getItem(`mousse.composer.draft.${KEY}`)).toBe('Keep me')
    expect(store.rows.has(KEY)).toBe(true)
  })

  it('finds the draft after an app restart, and says it may have been sent', async () => {
    await sendAndLeave()
    // The app restarts: nothing in memory is left, only what was saved.
    resetSendingDrafts()
    await open()
    expect(screen.getByLabelText('Message')).toHaveValue('Keep me')
    expect(await screen.findByRole('group', { name: 'Q4 report.pdf' })).toBeInTheDocument()
    expect(screen.getByText('This message may have been sent.')).toBeInTheDocument()
    expect(screen.getByText(/Check the chat before you send it again\./)).toBeInTheDocument()
  })
  it('saves the attachments as sent before the send goes, so a restart right after still finds them', async () => {
    let storedAtSend: unknown
    const send = vi.spyOn(FakeSession.prototype, 'send').mockImplementation(() => {
      storedAtSend = store.rows.get(KEY)
      return new Promise<void>(() => undefined)
    })
    const first = await open()
    // A slow draft store: the PDF's save is still on its way when Send is tapped.
    store.holdWrites()
    fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [pdf()] } })
    await screen.findByRole('group', { name: 'Q4 report.pdf' })
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Keep me' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(send).not.toHaveBeenCalled()
    store.releaseWrites()
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect((storedAtSend as { files: Array<{ name: string }> }).files.map((file) => file.name)).toEqual(['Q4 report.pdf'])
    // The app is killed before the computer answers: the PDF comes back with the words.
    first.unmount()
    resetSendingDrafts()
    await open()
    expect(await screen.findByRole('group', { name: 'Q4 report.pdf' })).toBeInTheDocument()
    expect(screen.getByLabelText('Message')).toHaveValue('Keep me')
  })

  it('keeps the warning with the draft when the thread is left and opened again, until it is dismissed', async () => {
    await sendAndLeave()
    resetSendingDrafts()
    const second = await open()
    expect(screen.getByText('This message may have been sent.')).toBeInTheDocument()
    second.unmount()
    const third = await open()
    expect(screen.getByText('This message may have been sent.')).toBeInTheDocument()
    expect(screen.getByLabelText('Message')).toHaveValue('Keep me')
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText('This message may have been sent.')).toBeNull()
    third.unmount()
    await open()
    expect(screen.getByLabelText('Message')).toHaveValue('Keep me')
    expect(screen.queryByText('This message may have been sent.')).toBeNull()
  })
})
