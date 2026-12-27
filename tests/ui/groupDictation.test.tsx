import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installMatchMedia } from './helpers'
import { ConnectionProvider, useComputers, useSpeechOffComputer } from '../../src/ui/hooks/connection'
import { memoryListsCache } from '../../src/connection/computerStore'
import { createFakeConnection, FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { FAKE_TRANSCRIPT, FakeComputerSpeech } from '../../src/ui/dev/fakeSpeech'
import { SpeechError } from '../../src/connection/speech'
import { LinkDownError, type AccessListener } from '../../src/connection/types'
import { COMPOSER_HANDOVER_EVENT, handOverComposers, resetHandovers } from '../../src/ui/lib/composerPrefs'
import { ChannelChat, channelAnswered, channelRead, forgetUnconfirmedSends, loseChannel } from '../../src/ui/groups/ChannelChat'
import type { ChannelInfo, Request, Session } from '../../src/ui/groups/contract'
import { bindUnsent, UnsentMessages } from '../../src/ui/groups/unsent'
import { ChannelScreen } from '../../src/ui/groups/ChannelScreen'
import type { Directory } from '../../src/ui/groups/useGroups'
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

describe('when the voice computer\'s phone changes hands', () => {
  // A Group channel dictates on the computer picked for voice (else the first). A draft that holds words dictated on a
  // computer goes, as a thread's box of that computer does, once that computer's phone changes hands
  // (`handOverComposers`): the words, the Retry, and a recording or text still on its way. A draft only typed is the
  // Groups account's and stays. The same person's, and another computer's handover, keep it all.
  const phone = FakeMousseConnection.prototype as { onComputerAccessChange?: unknown }
  let tell!: AccessListener
  beforeEach(() => {
    resetHandovers()
    phone.onComputerAccessChange = (listener: AccessListener) => { tell = listener; return () => undefined }
  })
  afterEach(() => { delete phone.onComputerAccessChange })

  /** The link comes back to `nodeId`, given to somebody else meanwhile (`handedOver`) or still in the same hands. */
  const linkBack = (nodeId: string, handedOver: boolean) => act(async () => {
    tell(nodeId, 'ended', handedOver ? { handedOver: true } : undefined)
    tell(nodeId, 'available')
  })
  const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' })
  // What the device showed: the link dropped while the recording was being turned into text.
  const linkDown = () => Promise.reject(new LinkDownError())
  const STOPPED = 'This recording was stopped, because whose device this is has changed. Say it again.'

  /** Each recording hears "the logging"; `finish` gives its text, try by try (the last one again once they run out). */
  function recordings(...finish: Array<() => Promise<string>>) {
    const hear: Array<() => void> = []
    let tries = 0
    const started = vi.spyOn(FakeComputerSpeech.prototype, 'startRecording').mockImplementation((_type, onWords) => {
      let bytes = 0
      hear.push(() => onWords({ settled: 'the', open: ' logging' }))
      return {
        add: (chunk: Uint8Array) => { bytes += chunk.length },
        get bytes() { return bytes },
        finish: () => finish[Math.min(tries++, finish.length - 1)]!(),
        cancel: () => undefined,
      }
    })
    return { started, hear: () => act(() => hear.at(-1)!()) }
  }
  /** Dictates until the words were heard, then taps Done; the recording fails or lands as `recordings` says. */
  async function dictateHeard(rec: ReturnType<typeof recordings>) {
    await startDictation()
    await waitFor(() => expect(rec.started).toHaveBeenCalled())
    await rec.hear()
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
  }
  const retryOffered = () => screen.queryByRole('button', { name: 'Send the recording again' })

  /** Switches Settings › Voice to `nodeId` (null: back to the first computer) while the chat is open. */
  const pickVoice = (nodeId: string | null) => act(() => { setSpeechComputer(nodeId) })
  const online = (connection: ReturnType<typeof createFakeConnection>) => {
    ;(connection as unknown as { setOnline(id: string, on: boolean): void }).setOnline('node-laptop', true)
    return connection
  }

  it('empties a box that holds only the heard words of a failed recording, and closes its Retry', async () => {
    const rec = recordings(linkDown)
    renderChat()
    await dictateHeard(rec)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The computer is not connected. The recording is kept.')
    expect(box()).toHaveValue('the logging')
    expect(retryOffered()).toBeInTheDocument()
    await linkBack('node-studio', true)
    expect(box()).toHaveValue('')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(retryOffered()).not.toBeInTheDocument()
  })

  it('empties a mixed draft, typed and dictated, entirely on the speech computer\'s handover', async () => {
    const rec = recordings(linkDown)
    renderChat()
    // Typed, then dictated over "this": the heard words of the failed recording go after the selection, which stays.
    fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'Fix this now' } })
    box().focus()
    box().setSelectionRange(4, 8)
    await dictateHeard(rec)
    await waitFor(() => expect(retryOffered()).toBeInTheDocument())
    expect(box()).toHaveValue('Fix this the logging now')
    fireEvent.change(box(), { target: { value: 'Fix this the logging now, please' } })
    await linkBack('node-studio', true)
    expect(box()).toHaveValue('')
    expect(retryOffered()).not.toBeInTheDocument()
  })

  // A stated limit: whether every dictated word is gone cannot be told (the same words could be typed again), so a draft
  // dictated into keeps its mark until the box is empty.
  it('empties a fully replaced draft, every dictated word typed over in one edit, on the speech computer\'s handover', async () => {
    const rec = recordings(linkDown)
    renderChat()
    await dictateHeard(rec)
    await waitFor(() => expect(retryOffered()).toBeInTheDocument())
    fireEvent.change(box(), { target: { value: 'My typed replacement' } })
    await linkBack('node-studio', true)
    expect(box()).toHaveValue('')
  })

  it('neither sends nor keeps dictated words that are being saved while the computer changes hands', async () => {
    let saved!: () => void
    const disk = new Map<string, string>()
    const storage = {
      ids: async () => [...disk.keys()], get: async (_: string, id: string) => disk.get(id) ?? null,
      set: (_: string, id: string, words: string) => new Promise<void>(resolve => { saved = () => { disk.set(id, words); resolve() } }),
      remove: async (_: string, id: string) => { disk.delete(id) },
    }
    const own = vi.fn(request)
    bindUnsent(own, new UnsentMessages('one', storage))
    render(<ConnectionProvider connection={createFakeConnection({ latencyMs: 0, signedIn: true })} listsCache={memoryListsCache()}>
      <Computers /><ChannelChat group={group} channel={design(group)} request={own as unknown as Request} writable />
    </ConnectionProvider>)
    await dictateHeard(recordings(async () => 'the logging'))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(saved).toBeDefined())
    await linkBack('node-studio', true)
    await act(async () => saved())
    await waitFor(() => expect(disk.size).toBe(0))
    expect(own).not.toHaveBeenCalledWith('groups.send', expect.anything())
    expect(box()).toHaveValue('')
    expect(screen.queryByText('the logging')).toBeNull()
  })

  it('keeps a typed-only draft on the speech computer\'s handover: it is the Groups account\'s', async () => {
    renderChat()
    await screen.findByRole('button', { name: 'Voice input' })
    fireEvent.change(box(), { target: { value: 'Typed only' } })
    await linkBack('node-studio', true)
    expect(box()).toHaveValue('Typed only')
  })

  it('keeps the heard words and Retry when the link comes back in the same hands, or another computer changed hands', async () => {
    const rec = recordings(linkDown)
    renderChat()
    await dictateHeard(rec)
    await waitFor(() => expect(retryOffered()).toBeInTheDocument())
    await linkBack('node-studio', false)
    await linkBack('node-laptop', true)
    expect(box()).toHaveValue('the logging')
    expect(retryOffered()).toBeInTheDocument()
  })

  it.each([
    ['the first computer, then one picked', null, 'node-studio', 'node-laptop'],
    ['a picked computer, then back to the first', 'node-laptop', 'node-laptop', 'node-studio'],
  ])('drops the Retry on a switch from %s in Settings › Voice, and the heard words on their own computer\'s handover', async (_name, pickedFirst, owner, pickedAfter) => {
    if (pickedFirst) setSpeechComputer(pickedFirst)
    const rec = recordings(linkDown)
    renderChat(online(createFakeConnection({ latencyMs: 0, signedIn: true })))
    await dictateHeard(rec)
    await waitFor(() => expect(retryOffered()).toBeInTheDocument())
    await pickVoice(pickedAfter === 'node-studio' ? null : pickedAfter)
    // The kept recording was the last computer's: it goes with the switch. Its heard words keep their mark.
    expect(retryOffered()).not.toBeInTheDocument()
    expect(box()).toHaveValue('the logging')
    // The computer picked now changes hands: the words were dictated on the other one, and stay.
    await linkBack(pickedAfter, true)
    expect(box()).toHaveValue('the logging')
    await linkBack(owner, true)
    expect(box()).toHaveValue('')
    expect(retryOffered()).not.toBeInTheDocument()
  })

  it('drops the dictated draft of a channel left during the handover before it shows again', async () => {
    const rec = recordings(linkDown)
    const { rerender } = renderChat()
    await dictateHeard(rec)
    await waitFor(() => expect(retryOffered()).toBeInTheDocument())
    rerender(other)
    expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveAttribute('placeholder', 'Message #Release')
    await linkBack('node-studio', true)
    rerender(design(group))
    await waitFor(() => expect(box()).toHaveAttribute('placeholder', `Message #${design(group).name}`))
    expect(box()).toHaveValue('')
    expect(retryOffered()).not.toBeInTheDocument()
  })

  it('drops the dictated draft while posting is refused, so it is neither kept to copy nor back once allowed', async () => {
    const rec = recordings(linkDown)
    renderChat()
    await dictateHeard(rec)
    await waitFor(() => expect(retryOffered()).toBeInTheDocument())
    const { channelId } = design(group)
    act(() => loseChannel('atlas', channelId))
    expect(await screen.findByRole('textbox', { name: 'What you wrote' })).toHaveValue('the logging')
    await linkBack('node-studio', true)
    expect(screen.queryByRole('textbox', { name: 'What you wrote' })).toBeNull()
    act(() => { channelAnswered('atlas', channelId, channelRead('atlas', channelId)) })
    expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('')
    expect(retryOffered()).not.toBeInTheDocument()
  })

  it('empties a draft whose recording failed twice', async () => {
    const rec = recordings(linkDown)
    renderChat()
    await dictateHeard(rec)
    await waitFor(() => expect(retryOffered()).toBeInTheDocument())
    fireEvent.change(box(), { target: { value: 'the logging, then' } })
    // Retry fails too: the link is still down.
    fireEvent.click(retryOffered()!)
    await act(() => new Promise(resolve => setTimeout(resolve, 50)))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The computer is not connected. The recording is kept.'))
    expect(retryOffered()).toBeInTheDocument()
    expect(box()).toHaveValue('the logging, then')
    await linkBack('node-studio', true)
    expect(box()).toHaveValue('')
    expect(retryOffered()).not.toBeInTheDocument()
  })

  it('clears again when the phone goes back to the first person (A to B to A), each time keeping the next person\'s words', async () => {
    const rec = recordings(linkDown)
    renderChat()
    await dictateHeard(rec)
    await waitFor(() => expect(retryOffered()).toBeInTheDocument())
    await linkBack('node-studio', true)
    expect(box()).toHaveValue('')
    // The next person dictates too, and the link drops on theirs.
    await dictateHeard(rec)
    await waitFor(() => expect(retryOffered()).toBeInTheDocument())
    expect(box()).toHaveValue('the logging')
    await linkBack('node-studio', true)
    expect(box()).toHaveValue('')
    expect(retryOffered()).not.toBeInTheDocument()
    fireEvent.change(box(), { target: { value: 'Back in my hands' } })
    await linkBack('node-studio', false)
    await linkBack('node-studio', true)
    expect(box()).toHaveValue('Back in my hands')
  })

  it('refuses a Retry tapped before the phone learned of the handover, and the heard words go once it does', async () => {
    const rec = recordings(linkDown, () => Promise.reject(new SpeechError('failed', STOPPED, true)))
    renderChat()
    await dictateHeard(rec)
    await waitFor(() => expect(retryOffered()).toBeInTheDocument())
    fireEvent.click(retryOffered()!)
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(STOPPED))
    expect(retryOffered()).not.toBeInTheDocument()
    await linkBack('node-studio', true)
    expect(box()).toHaveValue('')
    expect(retryOffered()).not.toBeInTheDocument()
  })

  it('puts in nothing of a recording whose text comes after the handover, and keeps what the next person typed', async () => {
    let land!: () => void
    const rec = recordings(() => new Promise<string>(resolve => { land = () => resolve(FAKE_TRANSCRIPT) }))
    renderChat()
    await dictateHeard(rec)
    await waitFor(() => expect(land).toBeTypeOf('function'))
    await linkBack('node-studio', true)
    fireEvent.change(box(), { target: { value: 'The guest’s own words' } })
    await act(async () => land())
    expect(box()).toHaveValue('The guest’s own words')
    expect(retryOffered()).not.toBeInTheDocument()
    // Nothing of the last person's recording marks the guest's draft: a later handover keeps it.
    await linkBack('node-studio', true)
    expect(box()).toHaveValue('The guest’s own words')
  })

  it('ends a recording under way with the link up, so none of its words land for the next person', async () => {
    const rec = recordings(async () => FAKE_TRANSCRIPT)
    renderChat()
    await startDictation()
    await waitFor(() => expect(rec.started).toHaveBeenCalled())
    await rec.hear()
    act(() => { handOverComposers('node-studio', []) })
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Recording' })).not.toBeInTheDocument())
    await act(() => new Promise(resolve => setTimeout(resolve, 50)))
    expect(box()).toHaveValue('')
    expect(retryOffered()).not.toBeInTheDocument()
  })

  it('keeps the mark of a dictated message Send could not take while another is on its way', async () => {
    const answer = request as unknown as ReturnType<typeof vi.fn>
    answer.mockImplementation(async (method: string, input: { channelId: string }) => (method === 'groups.send' ? new Promise(() => {}) : page(input.channelId)))
    try {
      const rec = recordings(async () => FAKE_TRANSCRIPT)
      renderChat()
      await screen.findByRole('button', { name: 'Voice input' })
      fireEvent.change(box(), { target: { value: 'First, on its way' } })
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
      await waitFor(() => expect(box()).toHaveValue(''))
      await dictateHeard(rec)
      await waitFor(() => expect(box()).toHaveValue(FAKE_TRANSCRIPT))
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
      expect(await screen.findByText('Your last message is still on its way.')).toBeInTheDocument()
      expect(box()).toHaveValue(FAKE_TRANSCRIPT)
      await linkBack('node-studio', true)
      expect(box()).toHaveValue('')
    } finally {
      answer.mockImplementation(async (_method: string, input: { channelId: string }) => page(input.channelId))
    }
  })

  it('keeps the mark of a dictated message too long to send', async () => {
    const rec = recordings(async () => FAKE_TRANSCRIPT)
    renderChat()
    await dictateHeard(rec)
    await waitFor(() => expect(box()).toHaveValue(FAKE_TRANSCRIPT))
    const long = `${FAKE_TRANSCRIPT} ${'x'.repeat(17 * 1024)}`
    fireEvent.change(box(), { target: { value: long } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await act(() => new Promise(resolve => setTimeout(resolve, 20)))
    expect(box()).toHaveValue(long)
    await linkBack('node-studio', true)
    expect(box()).toHaveValue('')
  })

  it('gives a fresh recording on the computer picked now its own computer, once the last one\'s was cleared away', async () => {
    const rec = recordings(linkDown, async () => FAKE_TRANSCRIPT)
    renderChat(online(createFakeConnection({ latencyMs: 0, signedIn: true })))
    await dictateHeard(rec)
    await waitFor(() => expect(retryOffered()).toBeInTheDocument())
    fireEvent.change(box(), { target: { value: '' } })
    await pickVoice('node-laptop')
    await startDictation()
    await waitFor(() => expect(rec.started).toHaveBeenCalledTimes(2))
    // The first computer changes hands while the new recording runs on the other one: it goes on.
    await linkBack('node-studio', true)
    expect(screen.getByRole('group', { name: 'Recording' })).toBeInTheDocument()
    await rec.hear()
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    await waitFor(() => expect(box()).toHaveValue(FAKE_TRANSCRIPT))
    await linkBack('node-studio', true)
    expect(box()).toHaveValue(FAKE_TRANSCRIPT)
    await linkBack('node-laptop', true)
    expect(box()).toHaveValue('')
  })

  it('brings no Retry back from before a voice computer switch when the new computer cannot look up its model', async () => {
    const rec = recordings(linkDown)
    renderChat(online(createFakeConnection({ latencyMs: 0, signedIn: true })))
    await dictateHeard(rec)
    await waitFor(() => expect(retryOffered()).toBeInTheDocument())
    fireEvent.change(box(), { target: { value: '' } })
    await pickVoice('node-laptop')
    expect(retryOffered()).not.toBeInTheDocument()
    vi.spyOn(FakeComputerSpeech.prototype, 'options').mockRejectedValueOnce(new SpeechError('no_host', 'No computer runs speech right now.'))
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    await act(() => new Promise(resolve => setTimeout(resolve, 20)))
    expect(retryOffered()).not.toBeInTheDocument()
  })

  it('closes a model chooser open for a start when the voice computer switches, and records nothing', async () => {
    const rec = recordings(async () => FAKE_TRANSCRIPT)
    vi.spyOn(FakeComputerSpeech.prototype, 'options').mockResolvedValueOnce({ kind: 'dictation', selection: null, providers: [], local: [] })
    renderChat(online(createFakeConnection({ latencyMs: 0, signedIn: true })))
    const button = await screen.findByRole('button', { name: 'Voice input' })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)
    await screen.findByRole('dialog', { name: 'Choose a dictation model' })
    await pickVoice('node-laptop')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Choose a dictation model' })).not.toBeInTheDocument())
    await act(() => new Promise(resolve => setTimeout(resolve, 50)))
    expect(screen.queryByRole('group', { name: 'Recording' })).not.toBeInTheDocument()
    expect(rec.started).not.toHaveBeenCalled()
  })

  /** Each microphone request waits until the test answers it, in any order. */
  function heldMicrophone() {
    const answers: Array<() => void> = []
    const getUserMedia = navigator.mediaDevices.getUserMedia as unknown as ReturnType<typeof vi.fn>
    getUserMedia.mockImplementation(() => new Promise(resolve => answers.push(() => resolve({ getTracks: () => [{ stop: () => {} }] }))))
    return { answers, answer: (index: number) => act(async () => answers[index]!()) }
  }
  const see = (state: 'visible' | 'hidden') => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state })
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  }

  it('stops only a start still waiting for the microphone when its computer changes hands', async () => {
    const rec = recordings(async () => FAKE_TRANSCRIPT)
    const mic = heldMicrophone()
    renderChat()
    const button = await screen.findByRole('button', { name: 'Voice input' })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)
    await waitFor(() => expect(mic.answers).toHaveLength(1))
    act(() => { handOverComposers('node-studio', []) })
    // The box is ready again at once, for the next person, without waiting for the microphone's answer.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Voice input' })).toBeEnabled())
    await mic.answer(0)
    expect(screen.queryByRole('group', { name: 'Recording' })).not.toBeInTheDocument()
    expect(rec.started).not.toHaveBeenCalled()
  })

  it('stops a newer start waiting for the microphone on a handover, after an older one cut off by hiding the app was answered', async () => {
    const rec = recordings(async () => FAKE_TRANSCRIPT)
    const mic = heldMicrophone()
    renderChat()
    const button = await screen.findByRole('button', { name: 'Voice input' })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)
    await waitFor(() => expect(mic.answers).toHaveLength(1))
    see('hidden')
    see('visible')
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    await waitFor(() => expect(mic.answers).toHaveLength(2))
    await mic.answer(0)
    act(() => { handOverComposers('node-studio', []) })
    await mic.answer(1)
    expect(screen.queryByRole('group', { name: 'Recording' })).not.toBeInTheDocument()
    expect(rec.started).not.toHaveBeenCalled()
  })

  /** Groups' send answers as sent. */
  function sendsGo() {
    const answer = request as unknown as ReturnType<typeof vi.fn>
    answer.mockImplementation(async (method: string, input: { channelId: string; clientMessageId?: string }) => (method === 'groups.send'
      ? { clientMessageId: input.clientMessageId, groupId: 'atlas', channelId: input.channelId, messageId: 'sent-1', sequence: '1' }
      : page(input.channelId)))
    return () => answer.mockImplementation(async (_method: string, input: { channelId: string }) => page(input.channelId))
  }

  it('keeps the same words written again after a dictated message was sent: the sent one took its mark', async () => {
    const restore = sendsGo()
    try {
      const rec = recordings(async () => FAKE_TRANSCRIPT)
      renderChat()
      await dictateHeard(rec)
      await waitFor(() => expect(box()).toHaveValue(FAKE_TRANSCRIPT))
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
      await waitFor(() => expect(box()).toHaveValue(''))
      fireEvent.change(box(), { target: { value: FAKE_TRANSCRIPT } })
      await linkBack('node-studio', true)
      expect(box()).toHaveValue(FAKE_TRANSCRIPT)
    } finally {
      restore()
    }
  })

  it('keeps a recording on the computer picked now going when the one a sent message was dictated on changes hands', async () => {
    const restore = sendsGo()
    try {
      const rec = recordings(async () => FAKE_TRANSCRIPT)
      renderChat(online(createFakeConnection({ latencyMs: 0, signedIn: true })))
      await dictateHeard(rec)
      await waitFor(() => expect(box()).toHaveValue(FAKE_TRANSCRIPT))
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
      await waitFor(() => expect(box()).toHaveValue(''))
      await pickVoice('node-laptop')
      await startDictation()
      await waitFor(() => expect(rec.started).toHaveBeenCalledTimes(2))
      await linkBack('node-studio', true)
      expect(screen.getByRole('group', { name: 'Recording' })).toBeInTheDocument()
    } finally {
      restore()
    }
  })

  it('takes the last person\'s dictated words off the channel screen shown while the channel is refused', async () => {
    const rec = recordings(linkDown)
    renderChat()
    await dictateHeard(rec)
    await waitFor(() => expect(retryOffered()).toBeInTheDocument())
    cleanup()
    const { channelId } = design(group)
    loseChannel('atlas', channelId)
    const never = vi.fn(() => new Promise(() => {})) as unknown as Session['request']
    const directory: Directory = {
      session: { profileId: 'me', sessionId: 's', writable: true, request: never },
      sessionVersion: 1, version: 1, groups: [group], status: 'ready',
      current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined,
    }
    render(<ChannelScreen directory={directory} summary={group} target={{ groupId: 'atlas', channelId }} show={() => {}} reload={() => {}} />)
    expect(await screen.findByRole('textbox', { name: 'What you wrote' })).toHaveValue('the logging')
    act(() => { handOverComposers('node-studio', []) })
    expect(screen.queryByRole('textbox', { name: 'What you wrote' })).toBeNull()
  })

  it('stops a start waiting for the microphone when the voice computer switches', async () => {
    const rec = recordings(async () => FAKE_TRANSCRIPT)
    const mic = heldMicrophone()
    renderChat(online(createFakeConnection({ latencyMs: 0, signedIn: true })))
    const button = await screen.findByRole('button', { name: 'Voice input' })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)
    await waitFor(() => expect(mic.answers).toHaveLength(1))
    await pickVoice('node-laptop')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Voice input' })).toBeEnabled())
    await mic.answer(0)
    expect(screen.queryByRole('group', { name: 'Recording' })).not.toBeInTheDocument()
    expect(rec.started).not.toHaveBeenCalled()
  })

  it('discards a recording under way when the voice computer switches, and none of its text lands', async () => {
    let land!: () => void
    const rec = recordings(() => new Promise<string>(resolve => { land = () => resolve(FAKE_TRANSCRIPT) }))
    renderChat(online(createFakeConnection({ latencyMs: 0, signedIn: true })))
    await startDictation()
    await waitFor(() => expect(rec.started).toHaveBeenCalled())
    await rec.hear()
    await pickVoice('node-laptop')
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Recording' })).not.toBeInTheDocument())
    if (land) await act(async () => land())
    await act(() => new Promise(resolve => setTimeout(resolve, 50)))
    expect(box()).toHaveValue('')
    expect(retryOffered()).not.toBeInTheDocument()
  })

  it('empties a dictated draft with some words edited on the speech computer\'s handover', async () => {
    const rec = recordings(async () => FAKE_TRANSCRIPT)
    renderChat()
    await dictateHeard(rec)
    await waitFor(() => expect(box()).toHaveValue(FAKE_TRANSCRIPT))
    fireEvent.change(box(), { target: { value: FAKE_TRANSCRIPT.replace('phone', 'tablet') } })
    await linkBack('node-studio', true)
    expect(box()).toHaveValue('')
  })

  it('keeps a draft typed after the box was emptied of dictated words: an empty box holds no dictation', async () => {
    const rec = recordings(async () => FAKE_TRANSCRIPT)
    renderChat()
    await dictateHeard(rec)
    await waitFor(() => expect(box()).toHaveValue(FAKE_TRANSCRIPT))
    fireEvent.change(box(), { target: { value: '' } })
    fireEvent.change(box(), { target: { value: 'Typed anew' } })
    await linkBack('node-studio', true)
    expect(box()).toHaveValue('Typed anew')
  })

  it('keeps a typed-only draft on a speech computer switch', async () => {
    renderChat(online(createFakeConnection({ latencyMs: 0, signedIn: true })))
    await screen.findByRole('button', { name: 'Voice input' })
    fireEvent.change(box(), { target: { value: 'Typed only' } })
    await pickVoice('node-laptop')
    expect(box()).toHaveValue('Typed only')
  })

  it('keeps a mixed draft\'s text on a speech computer switch, discarding its dictation in flight, and empties it on the old computer\'s handover', async () => {
    const rec = recordings(linkDown)
    renderChat(online(createFakeConnection({ latencyMs: 0, signedIn: true })))
    await dictateHeard(rec)
    await waitFor(() => expect(retryOffered()).toBeInTheDocument())
    fireEvent.change(box(), { target: { value: 'the logging, and typed words' } })
    await pickVoice('node-laptop')
    expect(box()).toHaveValue('the logging, and typed words')
    expect(retryOffered()).not.toBeInTheDocument()
    await linkBack('node-studio', true)
    expect(box()).toHaveValue('')
  })

  it.each([
    ['a typed-only draft', false],
    ['a mixed draft', true],
  ])('keeps %s on another computer\'s handover', async (_name, mixed) => {
    const rec = recordings(async () => FAKE_TRANSCRIPT)
    renderChat()
    if (mixed) {
      await dictateHeard(rec)
      await waitFor(() => expect(box()).toHaveValue(FAKE_TRANSCRIPT))
    } else {
      await screen.findByRole('button', { name: 'Voice input' })
    }
    const draft = mixed ? `${FAKE_TRANSCRIPT}, and typed words` : 'Typed only'
    fireEvent.change(box(), { target: { value: draft } })
    await linkBack('node-laptop', true)
    expect(box()).toHaveValue(draft)
  })

  it('keeps a typed draft written after an explicit Remove of the kept text, on the old computer\'s handover', async () => {
    const rec = recordings(async () => FAKE_TRANSCRIPT)
    renderChat()
    await dictateHeard(rec)
    await waitFor(() => expect(box()).toHaveValue(FAKE_TRANSCRIPT))
    const { channelId } = design(group)
    act(() => loseChannel('atlas', channelId))
    expect(await screen.findByRole('textbox', { name: 'What you wrote' })).toHaveValue(FAKE_TRANSCRIPT)
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    act(() => { channelAnswered('atlas', channelId, channelRead('atlas', channelId)) })
    expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('')
    fireEvent.change(box(), { target: { value: 'New words' } })
    await linkBack('node-studio', true)
    expect(box()).toHaveValue('New words')
  })

  /** A handover cleared the box of a dictated draft, and the next person typed. */
  async function clearedThenTyped(finish: () => Promise<string> = linkDown) {
    const rec = recordings(finish)
    const view = renderChat()
    await dictateHeard(rec)
    await waitFor(() => expect(box()).toHaveValue('the logging'))
    await linkBack('node-studio', true)
    expect(box()).toHaveValue('')
    fireEvent.change(box(), { target: { value: 'The next person’s words' } })
    return view
  }

  it('keeps the next person\'s words when the old recording\'s refusal comes after the handover', async () => {
    let refuse!: () => void
    const rec = recordings(() => new Promise<string>((_resolve, reject) => { refuse = () => reject(new LinkDownError()) }))
    renderChat()
    await startDictation()
    await waitFor(() => expect(rec.started).toHaveBeenCalled())
    await rec.hear()
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    await waitFor(() => expect(refuse).toBeTypeOf('function'))
    await linkBack('node-studio', true)
    fireEvent.change(box(), { target: { value: 'The next person’s words' } })
    await act(async () => refuse())
    expect(box()).toHaveValue('The next person’s words')
    expect(retryOffered()).not.toBeInTheDocument()
  })

  it('keeps the next person\'s words on a repeated handover event with the same count, and the same hands', async () => {
    await clearedThenTyped()
    act(() => { window.dispatchEvent(new Event(COMPOSER_HANDOVER_EVENT)) })
    await linkBack('node-studio', false)
    expect(box()).toHaveValue('The next person’s words')
  })

  it('keeps the next person\'s words when the channel is opened again', async () => {
    const { rerender } = await clearedThenTyped()
    rerender(other)
    expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveAttribute('placeholder', 'Message #Release')
    rerender(design(group))
    await waitFor(() => expect(box()).toHaveAttribute('placeholder', `Message #${design(group).name}`))
    expect(box()).toHaveValue('The next person’s words')
  })

  it('keeps the next person\'s words when posting is refused and allowed again', async () => {
    await clearedThenTyped()
    const { channelId } = design(group)
    act(() => loseChannel('atlas', channelId))
    expect(await screen.findByRole('textbox', { name: 'What you wrote' })).toHaveValue('The next person’s words')
    act(() => { channelAnswered('atlas', channelId, channelRead('atlas', channelId)) })
    expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('The next person’s words')
  })

  it('drops a dictated draft of a channel not open at the handover before it shows, and keeps what the next person types there', async () => {
    const rec = recordings(linkDown)
    const { rerender } = renderChat()
    await dictateHeard(rec)
    await waitFor(() => expect(box()).toHaveValue('the logging'))
    rerender(other)
    expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveAttribute('placeholder', 'Message #Release')
    await linkBack('node-studio', true)
    rerender(design(group))
    await waitFor(() => expect(box()).toHaveAttribute('placeholder', `Message #${design(group).name}`))
    expect(box()).toHaveValue('')
    fireEvent.change(box(), { target: { value: 'The next person’s words' } })
    rerender(other)
    await waitFor(() => expect(box()).toHaveAttribute('placeholder', 'Message #Release'))
    rerender(design(group))
    await waitFor(() => expect(box()).toHaveAttribute('placeholder', `Message #${design(group).name}`))
    expect(box()).toHaveValue('The next person’s words')
    await linkBack('node-studio', false)
    expect(box()).toHaveValue('The next person’s words')
  })

  /** "Lunch at noon" typed, with "noon" selected for dictation. */
  async function lunchWithNoonSelected() {
    const typed = await screen.findByRole('textbox', { name: 'Message' })
    fireEvent.change(typed, { target: { value: 'Lunch at noon' } })
    box().focus()
    box().setSelectionRange(9, 13)
  }

  it('empties a typed draft dictated into over a selection, failed with words heard, on the speech computer\'s handover', async () => {
    const rec = recordings(linkDown)
    renderChat()
    await lunchWithNoonSelected()
    await dictateHeard(rec)
    await waitFor(() => expect(retryOffered()).toBeInTheDocument())
    expect(box()).toHaveValue('Lunch at noon the logging')
    await linkBack('node-studio', true)
    expect(box()).toHaveValue('')
    expect(retryOffered()).not.toBeInTheDocument()
  })

  it('keeps the words, the selection\'s place and Retry over a selection when the link comes back in the same hands', async () => {
    const rec = recordings(linkDown, async () => FAKE_TRANSCRIPT)
    renderChat()
    await lunchWithNoonSelected()
    await dictateHeard(rec)
    await waitFor(() => expect(retryOffered()).toBeInTheDocument())
    await linkBack('node-studio', false)
    expect(box()).toHaveValue('Lunch at noon the logging')
    fireEvent.click(retryOffered()!)
    // Retry's text takes the place of "noon" and the words heard, once.
    await waitFor(() => expect(box()).toHaveValue(`Lunch at ${FAKE_TRANSCRIPT}`))
    expect(rec.started).toHaveBeenCalledTimes(1)
  })

  it('empties a typed draft whose selection was dictated over, on the speech computer\'s handover', async () => {
    const rec = recordings(async () => FAKE_TRANSCRIPT)
    renderChat()
    await lunchWithNoonSelected()
    await dictateHeard(rec)
    await waitFor(() => expect(box()).toHaveValue(`Lunch at ${FAKE_TRANSCRIPT}`))
    await linkBack('node-studio', true)
    expect(box()).toHaveValue('')
  })

  it('keeps a typed draft with the microphone beside it, and a selection in it, on the speech computer\'s handover', async () => {
    renderChat()
    await lunchWithNoonSelected()
    expect(await screen.findByRole('button', { name: 'Voice input' })).toBeInTheDocument()
    await linkBack('node-studio', true)
    expect(box()).toHaveValue('Lunch at noon')
  })

  it('puts a recording made after a voice computer switch where the caret is, never over the last one\'s selection', async () => {
    const rec = recordings(linkDown, async () => FAKE_TRANSCRIPT)
    renderChat(online(createFakeConnection({ latencyMs: 0, signedIn: true })))
    await lunchWithNoonSelected()
    await dictateHeard(rec)
    await waitFor(() => expect(retryOffered()).toBeInTheDocument())
    await pickVoice('node-laptop')
    // The switch closes Retry; the words in the box keep their mark.
    expect(retryOffered()).not.toBeInTheDocument()
    expect(box()).toHaveValue('Lunch at noon the logging')
    box().focus()
    box().setSelectionRange(box().value.length, box().value.length)
    await dictateHeard(rec)
    await waitFor(() => expect(box()).toHaveValue(`Lunch at noon the logging ${FAKE_TRANSCRIPT}`))
  })
})

it('dictates into a Group draft at the caret, and a bot named in it stays only words', async () => {
  renderChat()
  const box = await screen.findByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement
  fireEvent.change(box, { target: { value: 'Hi @Notes sum up [QA] now' } })
  box.focus()
  box.setSelectionRange(16, 16)
  // Words in the box: the microphone stays, and a Group channel has no voice chat.
  expect(screen.queryByRole('button', { name: 'Voice chat' })).toBeNull()
  await startDictation()
  fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
  await waitFor(() => expect(box).toHaveValue(`Hi @Notes sum up ${FAKE_TRANSCRIPT} [QA] now`))
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(vi.mocked(request).mock.calls.find(([method]) => method === 'groups.send')).toEqual(['groups.send', expect.objectContaining({ text: `Hi @Notes sum up ${FAKE_TRANSCRIPT} [QA] now`, mentions: [] })]))
})
