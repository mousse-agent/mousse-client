import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installMatchMedia } from './helpers'
import { ConnectionProvider, useComputers, useSpeechOffComputer } from '../../src/ui/hooks/connection'
import { memoryListsCache } from '../../src/connection/computerStore'
import { createFakeConnection } from '../../src/ui/dev/fakeConnection'
import { FAKE_TRANSCRIPT, FakeComputerSpeech } from '../../src/ui/dev/fakeSpeech'
import { SpeechError } from '../../src/connection/speech'
import { ChannelChat, forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import type { ChannelInfo, Request } from '../../src/ui/groups/contract'
import { atlas, design } from './atlas'
import { resetVoicePrefs, setSpeechComputer } from '../../src/ui/lib/voicePrefs'

// Dictation in a Group channel goes to a computer (the one picked for voice, else the first), with the same guard as a
// thread's: whose the phone is there is read as a recording begins, and words from a recording that ended in another
// channel, or before a sign-out, never land anywhere.

class FakeRecorder {
  static isTypeSupported = (type: string) => type.startsWith('audio/webm')
  state: 'inactive' | 'recording' = 'inactive'
  mimeType: string
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(readonly stream: MediaStream, options: { mimeType?: string } = {}) { this.mimeType = options.mimeType ?? 'audio/webm' }
  start() { this.state = 'recording'; this.ondataavailable?.({ data: new Blob([new Uint8Array(2000)], { type: this.mimeType }) }) }
  stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob([new Uint8Array(500)], { type: this.mimeType }) }); this.onstop?.() }
}

beforeEach(() => {
  installMatchMedia()
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: () => {} }] })) } })
  vi.stubGlobal('MediaRecorder', FakeRecorder)
})
afterEach(() => { cleanup(); forgetUnconfirmedSends(); resetVoicePrefs(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const page = (channelId: string) => ({ groupId: 'atlas', channelId, head: '0', messages: [] })
const request = vi.fn(async (_method: string, input: { channelId: string }) => page(input.channelId)) as unknown as Request
const group = atlas()
const other: ChannelInfo = { ...design(group), channelId: 'e', name: 'Release' }

function Computers() { useComputers(); return null }
function Chat({ channel }: { channel: ChannelInfo }) {
  return <ChannelChat key={channel.channelId} group={group} channel={channel} request={request} writable />
}
function renderChat(connection = createFakeConnection({ latencyMs: 0, signedIn: true })) {
  const view = render(<ConnectionProvider connection={connection} listsCache={memoryListsCache()}><Computers /><Chat channel={design(group)} /></ConnectionProvider>)
  const rerender = (channel: ChannelInfo) => view.rerender(<ConnectionProvider connection={connection} listsCache={memoryListsCache()}><Computers /><Chat channel={channel} /></ConnectionProvider>)
  return { connection, rerender }
}

async function startDictation() {
  const mic = await screen.findByRole('button', { name: 'Voice input' })
  await waitFor(() => expect(mic).toBeEnabled())
  fireEvent.click(mic)
  expect(await screen.findByRole('group', { name: 'Recording' })).toBeInTheDocument()
}

it('reads whose the phone is on the computer as a Group recording begins, and dictates into the box', async () => {
  const started = vi.spyOn(FakeComputerSpeech.prototype, 'startRecording')
  renderChat()
  await startDictation()
  await waitFor(() => expect(started).toHaveBeenCalled())
  // The third argument is the guard: the holder as the recording began.
  expect((started.mock.calls[0] as unknown[])[2]).toEqual({ began: expect.objectContaining({ level: 'full', isMe: true, generation: expect.any(Number) }) })
  fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue(FAKE_TRANSCRIPT))
})

it('reads the holder anew for each Group recording, so one begun after the phone changed hands carries the new one', async () => {
  const started = vi.spyOn(FakeComputerSpeech.prototype, 'startRecording')
  const { connection } = renderChat()
  await startDictation()
  fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue(FAKE_TRANSCRIPT))
  // The phone is given to someone else with Read-only on that computer.
  ;(connection as unknown as { opts: { access: string } }).opts.access = 'read'
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: '' } })
  await startDictation()
  await waitFor(() => expect(started).toHaveBeenCalledTimes(2))
  const [first, second] = started.mock.calls.map(call => (call as unknown[])[2] as { began: { isMe: boolean } })
  expect(first!.began.isMe).toBe(true)
  expect(second!.began.isMe).toBe(false)
})

it('guards a Group recording on the computer picked for voice, else on the first computer', async () => {
  const started = vi.spyOn(FakeComputerSpeech.prototype, 'startRecording')
  const sessionOf = (connection: unknown) => (connection as { lastSession?: { nodeId: string } }).lastSession?.nodeId
  const first = createFakeConnection({ latencyMs: 0, signedIn: true })
  renderChat(first)
  await startDictation()
  await waitFor(() => expect(started).toHaveBeenCalledTimes(1))
  expect(sessionOf(first)).toBe('node-studio')
  expect((started.mock.calls[0] as unknown[])[2]).toEqual({ began: expect.objectContaining({ generation: expect.any(Number) }) })
  cleanup()
  setSpeechComputer('node-laptop')
  const picked = createFakeConnection({ latencyMs: 0, signedIn: true })
  ;(picked as unknown as { setOnline(id: string, on: boolean): void }).setOnline('node-laptop', true)
  renderChat(picked)
  await startDictation()
  await waitFor(() => expect(started).toHaveBeenCalledTimes(2))
  expect(sessionOf(picked)).toBe('node-laptop')
  expect((started.mock.calls[1] as unknown[])[2]).toEqual({ began: expect.objectContaining({ generation: expect.any(Number) }) })
})

it('keeps nothing of a Group dictation the computer stopped because the phone changed hands: no words, no Retry', async () => {
  const stopped = 'This recording was stopped, because whose device this is has changed. Say it again.'
  vi.spyOn(FakeComputerSpeech.prototype, 'startRecording').mockImplementation((_type, onWords) => {
    let bytes = 0
    return {
      add: (chunk: Uint8Array) => { bytes += chunk.length; onWords({ settled: 'Words from before', open: '' }) },
      get bytes() { return bytes },
      finish: async () => { throw new SpeechError('failed', stopped, true) },
      cancel: () => undefined,
    }
  })
  renderChat()
  await startDictation()
  fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
  const alert = await screen.findByRole('alert')
  expect(alert).toHaveTextContent(stopped)
  expect(within(alert).queryByRole('button', { name: 'Send the recording again' })).toBeNull()
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('')
})

it('puts no words from a recording begun in one channel into another, nor back into the first', async () => {
  let finish: (() => void) | undefined
  vi.spyOn(FakeComputerSpeech.prototype, 'startRecording').mockImplementation(() => ({
    add: () => {}, bytes: 2500,
    finish: () => new Promise<string>(resolve => { finish = () => resolve(FAKE_TRANSCRIPT) }),
    cancel: () => {},
  }))
  const { rerender } = renderChat()
  await startDictation()
  fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
  await waitFor(() => expect(finish).toBeDefined())
  // The person goes to another channel while the words are on their way.
  rerender(other)
  await act(async () => finish!())
  const box = await screen.findByRole('textbox', { name: 'Message' })
  expect(box).toHaveAttribute('placeholder', 'Message #Release')
  expect(box).toHaveValue('')
  rerender(design(group))
  expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('')
})

it('puts no words from a recording begun before a sign-out into the chat opened after it', async () => {
  let finish: (() => void) | undefined
  vi.spyOn(FakeComputerSpeech.prototype, 'startRecording').mockImplementation(() => ({
    add: () => {}, bytes: 2500,
    finish: () => new Promise<string>(resolve => { finish = () => resolve(FAKE_TRANSCRIPT) }),
    cancel: () => {},
  }))
  renderChat()
  await startDictation()
  fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
  await waitFor(() => expect(finish).toBeDefined())
  cleanup()
  forgetUnconfirmedSends()
  await act(async () => finish!())
  renderChat()
  expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('')
})

it('gives a new sign-in its own speech, never the one routed through the last person\'s computers', async () => {
  const seen: unknown[] = []
  function Probe() { useComputers(); const speech = useSpeechOffComputer(); if (speech) seen.push(speech); return null }
  const first = render(<ConnectionProvider connection={createFakeConnection({ latencyMs: 0, signedIn: true })} listsCache={memoryListsCache()}><Probe /></ConnectionProvider>)
  await waitFor(() => expect(seen.length).toBeGreaterThan(0))
  const before = seen.at(-1)
  first.unmount()
  render(<ConnectionProvider connection={createFakeConnection({ latencyMs: 0, signedIn: true })} listsCache={memoryListsCache()}><Probe /></ConnectionProvider>)
  await waitFor(() => expect(seen.at(-1)).not.toBe(before))
  expect(seen.at(-1)).toBeDefined()
})
