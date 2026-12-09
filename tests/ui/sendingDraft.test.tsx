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

/** Sends a message with a PDF whose upload never ends, and leaves the thread. */
async function sendAndLeave() {
  vi.spyOn(FakeSession.prototype, 'send').mockReturnValue(new Promise<void>(() => undefined))
  const first = await open()
  fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [pdf()] } })
  await screen.findByRole('group', { name: 'Q4 report.pdf' })
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Keep me' } })
  await waitFor(() => expect(store.rows.has(KEY)).toBe(true))
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
  first.unmount()
}

describe('a message with files on its way', () => {
  it('keeps its saved draft, attachments included, while the computer has not answered', async () => {
    await sendAndLeave()
    expect(localStorage.getItem(`mousse.composer.draft.${KEY}`)).toBe('Keep me')
    expect(store.rows.has(KEY)).toBe(true)
    // Opened again before the answer, the box is empty: the message is still on its way.
    await open()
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
})
