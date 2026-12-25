// A computer's owner lowers this phone from Full while something of the person's is on its way: it is never sent again
// by itself, and its words wait as the thread's draft for when the phone may write there again.
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resetSendingDrafts } from '../../src/ui/components/Composer'
import { FakeMousseConnection, FakeSession } from '../../src/ui/dev/fakeConnection'
import { addOutgoing, outgoingMessages, resetOutgoing, updateOutgoing } from '../../src/ui/lib/outgoingMessages'
import { loadDraft, loadDraftSending } from '../../src/ui/lib/composerPrefs'
import { NetError } from '../../src/net/errors'
import { readAloud } from '../../src/ui/speech/readAloud'
import { installMatchMedia, renderApp } from './helpers'

const THREAD = { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-voices' }
const DRAFT = 'node-studio.t-voices'
const READS = 'The owner lets you read on this computer. Ask them for Full.'
const phone = FakeMousseConnection.prototype as { onComputerAccessChange?: unknown }

beforeEach(() => {
  localStorage.clear()
  installMatchMedia()
  resetOutgoing()
})
afterEach(() => {
  delete phone.onComputerAccessChange
  vi.restoreAllMocks()
  resetSendingDrafts()
})

/** The app, and the owner's hand on what it may do on Studio Mac. */
function open(routes: NonNullable<Parameters<typeof renderApp>[0]>['routes'] = [{ name: 'home' }, THREAD]) {
  let tell!: (nodeId: string, state: 'ended' | 'available') => void
  phone.onComputerAccessChange = (listener: typeof tell) => { tell = listener; return () => undefined }
  const { connection } = renderApp({ signedIn: true, routes })
  const allow = (access: 'read' | 'full') => act(async () => {
    ;(connection as unknown as { opts: { access: string } }).opts.access = access
    tell('node-studio', 'ended')
    tell('node-studio', 'available')
  })
  return { connection: connection as FakeMousseConnection, allow }
}

/** A send the computer has not answered yet; it ends as its grant does. */
const unanswered = () => vi.spyOn(FakeSession.prototype, 'send').mockImplementation((_thread, _text, options) =>
  new Promise((_, reject) => options?.signal?.addEventListener('abort', () => reject(new NetError('cancelled')))))

const write = async (text: string) => {
  const field = await screen.findByLabelText('Message')
  await waitFor(() => expect(field).not.toBeDisabled())
  fireEvent.change(field, { target: { value: text } })
}

it('keeps words that were on their way as the thread’s draft', async () => {
  const { allow } = open()
  await write('Try the other voice')
  const send = unanswered()
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  expect(loadDraft(DRAFT)).toBe('')
  await allow('read')
  expect(await screen.findByText(READS)).toBeInTheDocument()
  expect(loadDraft(DRAFT)).toBe('Try the other voice')
  await allow('full')
  expect(await screen.findByLabelText('Message')).toHaveValue('Try the other voice')
  expect(screen.getByText('This message may have been sent.')).toBeInTheDocument()
  expect(send).toHaveBeenCalledTimes(1)
})

it('keeps a message with a file that was still going up', async () => {
  const { allow } = open()
  await write('See the report')
  await waitFor(() => expect(screen.getByTestId('composer-file-input')).toBeInTheDocument())
  fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [new File(['%PDF-1.4'], 'report.pdf', { type: 'application/pdf' })] } })
  await screen.findByRole('group', { name: 'report.pdf' })
  const send = unanswered()
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  await allow('read')
  expect(await screen.findByText(READS)).toBeInTheDocument()
  expect(screen.queryByTestId('outgoing-message')).toBeNull()
  await allow('full')
  expect(await screen.findByLabelText('Message')).toHaveValue('See the report')
  expect(await screen.findByRole('group', { name: 'report.pdf' })).toBeInTheDocument()
  expect(send).toHaveBeenCalledTimes(1)
})

it('takes a new thread’s first message back to that thread’s draft', async () => {
  const { connection, allow } = open([{ name: 'home' }, { name: 'new', nodeId: 'node-studio', projectId: 'p-mousse' }])
  await write('Fix the upload test')
  const send = unanswered()
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  const [threadId] = send.mock.calls[0]!
  await allow('read')
  await waitFor(() => expect(screen.queryByTestId('outgoing-message')).toBeNull())
  expect(outgoingMessages(`node-studio.${threadId}`)).toEqual([])
  expect(loadDraft(`node-studio.${threadId}`)).toBe('Fix the upload test')
  // The computer may have taken it.
  expect(loadDraftSending(`node-studio.${threadId}`)).toBe(true)
  expect(connection.sessions.get('node-studio')!.sent).toEqual([])
})

it('keeps the words of messages that had failed, beside a message with a file on its way', async () => {
  const { allow } = open()
  await write('Failed before')
  const send = vi.spyOn(FakeSession.prototype, 'send').mockRejectedValue(new Error('The computer refused it.'))
  await waitFor(() => expect(screen.getByTestId('composer-file-input')).toBeInTheDocument())
  const pick = (name: string) => fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [new File(['%PDF-1.4'], name, { type: 'application/pdf' })] } })
  pick('first.pdf')
  await screen.findByRole('group', { name: 'first.pdf' })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument()
  await write('On its way')
  pick('second.pdf')
  await screen.findByRole('group', { name: 'second.pdf' })
  send.mockRestore()
  const second = unanswered()
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(second).toHaveBeenCalledTimes(1))
  await allow('read')
  expect(await screen.findByText(READS)).toBeInTheDocument()
  await waitFor(() => expect(loadDraft(DRAFT)).toBe('On its way\n\nFailed before'))
  await allow('full')
  expect(await screen.findByLabelText('Message')).toHaveValue('On its way\n\nFailed before')
  expect(await screen.findByRole('group', { name: 'second.pdf' })).toBeInTheDocument()
})

it('takes back the words of a message that had failed, and leaves one the message box still holds to it', () => {
  const grant = new AbortController()
  const row = (id: string, text: string) => addOutgoing(DRAFT, { id, text, tiles: [], createdAt: 1, state: 'sending' }, grant.signal)
  row('a', 'Failed before')
  updateOutgoing(DRAFT, 'a', { state: 'failed', error: 'No answer' })
  updateOutgoing(DRAFT, 'a', { state: 'sending' })
  row('b', 'Still the composer’s')
  grant.abort()
  expect(outgoingMessages(DRAFT)).toEqual([])
  expect(loadDraft(DRAFT)).toBe('Failed before')
})

it('stops reading a thread aloud once the thread isn’t shared any more', async () => {
  const follow = vi.spyOn(FakeSession.prototype, 'openThread')
  open()
  await screen.findByLabelText('Message')
  const stop = vi.spyOn(readAloud, 'stop')
  const show = follow.mock.calls.at(-1)![1]
  act(() => show([], { questions: [], accessError: 'This thread isn’t shared.' }))
  expect(stop).toHaveBeenCalledTimes(1)
})
