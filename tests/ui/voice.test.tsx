import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { installMatchMedia, renderApp } from './helpers'
import type { FakeMousseConnection, FakeSession } from '../../src/ui/dev/fakeConnection'
import { FAKE_TRANSCRIPT } from '../../src/ui/dev/fakeSpeech'
import { readAloud } from '../../src/ui/speech/readAloud'
import { resetDeviceRecognizer } from '../../src/ui/speech/deviceDictation'
import { SpeechError } from '../../src/connection/speech'

const thread = (threadId: string) => [
  { name: 'home' as const },
  { name: 'thread' as const, nodeId: 'node-studio', threadId }
]

/** MediaRecorder as Android's WebView gives it: WebM/Opus in timesliced chunks. */
class FakeRecorder {
  static instances: FakeRecorder[] = []
  static isTypeSupported = (type: string) => type.startsWith('audio/webm')
  state: 'inactive' | 'recording' = 'inactive'
  mimeType: string
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(readonly stream: MediaStream, options: { mimeType?: string } = {}) {
    this.mimeType = options.mimeType ?? 'audio/webm'
    FakeRecorder.instances.push(this)
  }
  start() {
    this.state = 'recording'
    this.ondataavailable?.({ data: new Blob([new Uint8Array(2000)], { type: this.mimeType }) })
  }
  stop() {
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob([new Uint8Array(500)], { type: this.mimeType }) })
    this.onstop?.()
  }
}

const trackStop = vi.fn()
let getUserMedia: ReturnType<typeof vi.fn>

beforeEach(() => {
  installMatchMedia()
  FakeRecorder.instances = []
  trackStop.mockClear()
  getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop: trackStop }] }))
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } })
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  URL.createObjectURL = vi.fn(() => 'blob:clip')
  URL.revokeObjectURL = vi.fn()
})

afterEach(() => {
  readAloud.stop()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function open(threadId = 't-voices') {
  const { connection } = renderApp({ signedIn: true, routes: thread(threadId) })
  await screen.findByLabelText('Message')
  await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading thread' })).not.toBeInTheDocument())
  await waitFor(() => expect((connection as FakeMousseConnection).lastSession).toBeTruthy())
  return (connection as FakeMousseConnection).lastSession as FakeSession
}

describe('dictation on the phone', () => {
  it('asks for a model on first use, records, and types the transcript into the composer', async () => {
    const session = await open()
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))

    // No model is chosen on the computer yet: the desktop's chooser opens as a sheet.
    const sheet = await screen.findByRole('dialog', { name: 'Choose a dictation model' })
    const confirm = within(sheet).getByRole('button', { name: 'Use model and record' })
    expect(confirm).toBeDisabled()
    fireEvent.click(await within(sheet).findByRole('radio', { name: /GPT-4o Transcribe/ }))
    fireEvent.click(confirm)

    // The choice is saved on the computer, then recording starts.
    expect(await screen.findByRole('status', { name: /^Recording \d:\d\d$/ })).toBeInTheDocument()
    expect(session.speech.selections.dictation).toMatchObject({ source: 'provider', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' })
    expect(screen.queryByRole('dialog', { name: 'Choose a dictation model' })).not.toBeInTheDocument()
    expect(getUserMedia).toHaveBeenCalledWith({ audio: expect.objectContaining({ echoCancellation: true, noiseSuppression: true }) })
    expect(FakeRecorder.instances[0].mimeType).toBe('audio/webm;codecs=opus')

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Note:' } })
    fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(`Note: ${FAKE_TRANSCRIPT}`))
    expect(session.speech.recordings).toEqual([2500])
    expect(trackStop).toHaveBeenCalled()

    // The model is known now: the next tap records at once.
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Voice input' }))
    expect(await screen.findByRole('status', { name: /^Recording/ })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Discard recording' }))
    await waitFor(() => expect(screen.queryByRole('status', { name: /^Recording/ })).not.toBeInTheDocument())
    expect(session.speech.recordings).toHaveLength(1)
  })

  it('downloads a local model on the computer from the chooser and shows its progress', async () => {
    const session = await open()
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    const sheet = await screen.findByRole('dialog', { name: 'Choose a dictation model' })
    fireEvent.click(await within(sheet).findByRole('tab', { name: 'Local' }))
    const moonshine = within(sheet).getByRole('radio', { name: /Moonshine Base/ })
    expect(moonshine).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Download Moonshine Base' }))
    expect(await within(sheet).findByRole('progressbar', { name: 'Downloading Moonshine Base' })).toBeInTheDocument()
    expect(await within(sheet).findByText('Downloaded')).toBeInTheDocument()
    expect(session.speech.states['moonshine-base']).toEqual({ status: 'downloaded' })
    await waitFor(() => expect(within(sheet).getByRole('radio', { name: /Moonshine Base/ })).toHaveAttribute('aria-checked', 'true'))
    fireEvent.click(within(sheet).getByRole('button', { name: 'Use model and record' }))
    expect(await screen.findByRole('status', { name: /^Recording/ })).toBeInTheDocument()
    expect(session.speech.selections.dictation).toMatchObject({ source: 'local', modelId: 'moonshine-base' })
  })

  it('keeps the microphone beside send once text is typed, dictates into that text, and send still sends', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    // The thread composer's one row: emoji, attach and the microphone in the field, then send.
    const footer = () => box.closest('form')!
    // Empty, as on the desktop: the microphone, then voice chat in send's place until there are words.
    await screen.findByRole('button', { name: 'Voice input' })
    expect(screen.getByRole('button', { name: 'Voice chat' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument()

    fireEvent.change(box, { target: { value: 'Fix the login bug' } })
    const order = () => [...footer().querySelectorAll('button')].map((button) => button.getAttribute('aria-label')).slice(-2)
    expect(order()).toEqual(['Voice input', 'Send'])
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()

    // The words selected before dictation are replaced, with a space on either side.
    box.focus()
    box.setSelectionRange(8, 13)
    fireEvent.click(screen.getByRole('button', { name: 'Voice input' }))
    await screen.findByRole('status', { name: /^Recording/ })
    // Listening, as on the desktop: Stop recording takes send's place and the microphone steps aside.
    expect(order()).toEqual(['Attach images', 'Stop recording'])
    fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
    await waitFor(() => expect(box).toHaveValue(`Fix the ${FAKE_TRANSCRIPT} bug`))

    // At the caret after typed words, the dictated words get their own space.
    fireEvent.change(box, { target: { value: 'Then' } })
    box.focus()
    box.setSelectionRange(4, 4)
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Stop recording' }))
    await waitFor(() => expect(box).toHaveValue(`Then ${FAKE_TRANSCRIPT}`))

    expect(order()).toEqual(['Voice input', 'Send'])
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(session.sent.map((entry) => [entry.kind, entry.text])).toEqual([['send', `Then ${FAKE_TRANSCRIPT}`]]))
    expect(box).toHaveValue('')
  })

  it('never transcribes a recording thrown away while its last audio was still queued', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    await screen.findByRole('status', { name: /^Recording/ })
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
      // The app is hidden before the queued chunks reach the upload.
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(session.speech.recordings).toEqual([])
    expect(screen.getByLabelText('Message')).toHaveValue('')
  })

  it('explains a denied microphone and offers a retry', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error('denied'), { name: 'NotAllowedError' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/Microphone access was denied/)
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry microphone' }))
    expect(await screen.findByRole('status', { name: /^Recording/ })).toBeInTheDocument()
  })
})

/** The browser's speech recognizer (Web Speech API), driven by the test. */
class FakeRecognition {
  static instances: FakeRecognition[] = []
  static failWith: string | null = null
  static available = vi.fn(async () => 'available')
  lang = ''
  continuous = false
  interimResults = false
  processLocally?: boolean
  onresult: ((event: unknown) => void) | null = null
  onerror: ((event: { error: string }) => void) | null = null
  onend: (() => void) | null = null
  onaudiostart: (() => void) | null = null
  constructor() { FakeRecognition.instances.push(this) }
  /** The microphone opened, after any permission prompt. */
  audioStart() { this.onaudiostart?.() }
  start() {
    const error = FakeRecognition.failWith
    if (error) queueMicrotask(() => { this.onerror?.({ error }); this.onend?.() })
  }
  hear(text: string, isFinal: boolean) {
    const result = Object.assign([{ transcript: text }], { isFinal })
    this.onresult?.({ resultIndex: 0, results: [result] })
  }
  stop() { this.onend?.() }
  abort() { this.onerror?.({ error: 'aborted' }); this.onend?.() }
}

describe('dictation with the phone recognizer', () => {
  beforeEach(() => {
    resetDeviceRecognizer()
    FakeRecognition.instances = []
    FakeRecognition.failWith = null
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition)
  })
  afterEach(() => resetDeviceRecognizer())

  it('recognizes on the phone, shows the words as they come and types them into the composer', async () => {
    const session = await open()
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    await waitFor(() => expect(FakeRecognition.instances).toHaveLength(1))
    const recognition = FakeRecognition.instances[0]!
    expect(recognition.processLocally).toBe(true)
    // No dictation model was asked for: the computer is not involved.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    act(() => recognition.hear('hello from', false))
    expect(await screen.findByText('hello from')).toBeInTheDocument()
    act(() => recognition.hear('hello from the phone', true))
    fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('hello from the phone'))
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(session.speech.selections.dictation).toBeNull()
  })

  it('starts the timer only once the microphone opens, not while the permission prompt is up', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      await open()
      fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
      await waitFor(() => expect(FakeRecognition.instances).toHaveLength(1))
      const recognition = FakeRecognition.instances[0]!
      // The prompt is up for a few seconds: no recording state and no time counted.
      act(() => { vi.advanceTimersByTime(4000) })
      expect(screen.queryByRole('status', { name: /^Recording/ })).not.toBeInTheDocument()
      act(() => recognition.audioStart())
      expect(await screen.findByRole('status', { name: 'Recording 0:00' })).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows no timer when the microphone is denied at the prompt', async () => {
    await open()
    FakeRecognition.failWith = 'not-allowed'
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Speech recognition was denied/)
    expect(screen.queryByRole('status', { name: /^Recording/ })).not.toBeInTheDocument()
  })

  it('throws the words away when the app is hidden mid-dictation', async () => {
    await open()
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    await waitFor(() => expect(FakeRecognition.instances).toHaveLength(1))
    const recognition = FakeRecognition.instances[0]!
    act(() => recognition.hear('private words', false))
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    await waitFor(() => expect(screen.queryByRole('status', { name: /^Recording/ })).not.toBeInTheDocument())
    // A late result from the recognizer changes nothing.
    act(() => recognition.hear('private words later', true))
    expect(screen.getByLabelText('Message')).toHaveValue('')
  })

  it('offers online recognition, once agreed to, when the computer cannot dictate', async () => {
    FakeRecognition.available = vi.fn(async () => 'unavailable')
    try { localStorage.clear() } catch { /* none */ }
    const session = await open()
    vi.spyOn(session.speech, 'options').mockRejectedValue(new SpeechError('unsupported', 'Update Mousse on this computer to use voice from your phone.'))
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    const consent = await screen.findByRole('alertdialog', { name: 'Online speech recognition' })
    expect(FakeRecognition.instances).toHaveLength(0)
    fireEvent.click(within(consent).getByRole('button', { name: 'Use online recognition' }))
    await waitFor(() => expect(FakeRecognition.instances).toHaveLength(1))
    expect(FakeRecognition.instances[0]!.processLocally).toBeUndefined()
    expect(getUserMedia).not.toHaveBeenCalled()
    FakeRecognition.available = vi.fn(async () => 'available')
  })

  it('explains a denied recognizer without falling back to the computer', async () => {
    await open()
    FakeRecognition.failWith = 'not-allowed'
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Speech recognition was denied/)
    expect(getUserMedia).not.toHaveBeenCalled()
  })

  it('falls back to recording for the computer when the recognizer fails', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    FakeRecognition.failWith = 'language-not-supported'
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    // The recognizer's own listening ends; then the computer's recording starts.
    await waitFor(() => expect(getUserMedia).toHaveBeenCalled())
    expect(await screen.findByRole('status', { name: /^Recording/ })).toBeInTheDocument()
  })
})

describe('read aloud on the phone', () => {
  it('asks for a voice on first use, then plays the computer audio and stops on tap', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    const session = await open()
    const replies = (await screen.findAllByTestId('chat-item')).filter((item) => item.dataset.role === 'assistant')
    fireEvent.click(within(replies[0]).getByRole('button', { name: 'Read aloud' }))

    const sheet = await screen.findByRole('dialog', { name: 'Choose a read aloud voice' })
    // The confirm button sits in the sheet's footer, always in view, not below the list.
    expect(within(sheet).getByRole('button', { name: 'Use model and read' }).closest('.m-sheet__footer')).not.toBeNull()
    // A tap on a voice chooses it and reads at once: no second step.
    fireEvent.click(await within(sheet).findByRole('radio', { name: /GPT-4o mini TTS/ }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Choose a read aloud voice' })).not.toBeInTheDocument())
    expect(session.speech.selections.readAloud).toMatchObject({ modelId: 'gpt-4o-mini-tts' })

    const stop = await within(replies[0]).findByRole('button', { name: 'Stop reading' })
    // The button turns to stop while the voice loads, before the computer has the text.
    await waitFor(() => expect(session.speech.spoken).toEqual(['The working tree is clean, so this starts from main. Tell me what to change next.']))
    await waitFor(() => expect(play).toHaveBeenCalled())
    fireEvent.click(stop)
    expect(await within(replies[0]).findByRole('button', { name: 'Read aloud' })).toBeInTheDocument()

    // The choice is saved: the next Read aloud reads without the chooser.
    fireEvent.click(within(replies[0]).getByRole('button', { name: 'Read aloud' }))
    expect(await within(replies[0]).findByRole('button', { name: 'Stop reading' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Choose a read aloud voice' })).not.toBeInTheDocument()
  })

  it('shows a bar for the message being read with pause, resume and stop, and pauses when the app is hidden', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    const session = await open()
    session.speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'GPT-4o mini TTS' }
    const replies = (await screen.findAllByTestId('chat-item')).filter((item) => item.dataset.role === 'assistant')
    fireEvent.click(within(replies[0]).getByRole('button', { name: 'Read aloud' }))

    const bar = await screen.findByRole('region', { name: 'Read aloud' })
    expect(bar).toHaveTextContent(/The working tree is clean/)
    await waitFor(() => expect(within(bar).getByRole('status')).toHaveTextContent('Reading aloud'))
    fireEvent.click(within(bar).getByRole('button', { name: 'Pause reading' }))
    expect(within(bar).getByRole('status')).toHaveTextContent('Paused')
    expect(pause).toHaveBeenCalled()
    play.mockClear()
    fireEvent.click(within(bar).getByRole('button', { name: 'Resume reading' }))
    expect(play).toHaveBeenCalled()

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(within(bar).getByRole('status')).toHaveTextContent('Paused')
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })

    fireEvent.click(within(bar).getByRole('button', { name: 'Stop reading' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Read aloud' })).not.toBeInTheDocument())
  })
})

/** The microphone's loudness as the voice chat meter reads it, set by the test. */
let micLevel = 0
class FakeAudioContext {
  sampleRate = 48_000
  createAnalyser() {
    return {
      fftSize: 1024,
      frequencyBinCount: 512,
      smoothingTimeConstant: 0,
      minDecibels: -100,
      maxDecibels: 0,
      getFloatFrequencyData: (out: Float32Array) => out.fill(-100),
      getFloatTimeDomainData: (out: Float32Array) => out.fill(micLevel),
    }
  }
  createMediaStreamSource() { return { connect: () => undefined, disconnect: () => undefined } }
  resume() { return Promise.resolve() }
  close() { return Promise.resolve() }
}

describe('voice chat on the phone', () => {
  it('starts from the empty composer, sends what was said after a pause, reads the reply aloud and ends', async () => {
    vi.stubGlobal('AudioContext', FakeAudioContext)
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    micLevel = 0
    const session = await open('t-voice-chat')
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    session.speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'OpenAI · GPT-4o mini TTS' }

    fireEvent.click(await screen.findByRole('button', { name: 'Voice chat' }))
    expect(await screen.findByText('Voice chat: Listening')).toBeInTheDocument()
    expect(screen.queryByLabelText('Message')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send now' })).toBeDisabled()
    // The composer's one row: the bar's controls sit in the raised field, Send now is the circle beside it.
    const bar = screen.getByRole('button', { name: 'End voice chat' }).closest('.m-composer--inline')!
    const field = bar.querySelector('.m-composer__field') as HTMLElement
    for (const name of ['Mute', 'End voice chat']) expect(within(field).getByRole('button', { name })).toHaveClass('m-composer__icon')
    expect(screen.getByRole('button', { name: 'Send now' }).parentElement).toBe(bar)
    expect(screen.getByRole('button', { name: 'Send now' })).toHaveClass('m-composer__action')
    // Interrupt by voice is a setting (Settings › Voice), not a control on the bar.
    expect(screen.queryByText('Interrupt by voice')).not.toBeInTheDocument()

    // Speech, then the desktop's pause: the words go to the thread as a message.
    micLevel = 0.5
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send now' })).toBeEnabled())
    micLevel = 0
    await waitFor(() => expect(session.sent.map((entry) => entry.text)).toEqual([FAKE_TRANSCRIPT]), { timeout: 4000 })

    // The reply is read aloud with the computer's voice once written, then voice chat listens again.
    await waitFor(() => expect(session.speech.spoken).toEqual([expect.stringContaining(`Here is the plan for "${FAKE_TRANSCRIPT}"`)]), { timeout: 8000 })
    expect(play).toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'End voice chat' }))
    expect(await screen.findByLabelText('Message')).toBeInTheDocument()
    expect(trackStop).toHaveBeenCalled()
  }, 20_000)

  it('mutes the microphone and shows a denied microphone with a retry', async () => {
    vi.stubGlobal('AudioContext', FakeAudioContext)
    const session = await open('t-voice-chat-mute')
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    session.speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'OpenAI · GPT-4o mini TTS' }
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error('denied'), { name: 'NotAllowedError' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Voice chat' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/Microphone access was denied/)
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Voice chat: Listening')).toBeInTheDocument()
    const mute = screen.getByRole('button', { name: 'Mute' })
    fireEvent.click(mute)
    expect(mute).toHaveAttribute('aria-pressed', 'true')
    expect(await screen.findByText('Voice chat: Muted')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'End voice chat' }))
  })

  it('asks for a read aloud voice before it starts when the computer has none', async () => {
    vi.stubGlobal('AudioContext', FakeAudioContext)
    const session = await open('t-voice-chat-models')
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    fireEvent.click(await screen.findByRole('button', { name: 'Voice chat' }))
    const sheet = await screen.findByRole('dialog', { name: 'Choose a read aloud voice' })
    fireEvent.click(await within(sheet).findByRole('radio', { name: /GPT-4o mini TTS/ }))
    fireEvent.click(within(sheet).getByRole('button', { name: 'Use model and read' }))
    expect(await screen.findByText('Voice chat: Listening')).toBeInTheDocument()
    expect(session.speech.selections.readAloud).toMatchObject({ modelId: 'gpt-4o-mini-tts' })
    fireEvent.click(screen.getByRole('button', { name: 'End voice chat' }))
  })
})
