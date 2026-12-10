import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { installMatchMedia, renderApp } from './helpers'
import type { FakeMousseConnection, FakeSession } from '../../src/ui/dev/fakeConnection'
import { FAKE_TRANSCRIPT, FakeComputerSpeech } from '../../src/ui/dev/fakeSpeech'
import { readAloud } from '../../src/ui/speech/readAloud'
import { resetDeviceRecognizer } from '../../src/ui/speech/deviceDictation'
import { SpeechError } from '../../src/connection/speech'
import { MAX_SILENCE_SECONDS, NO_SPEECH_MESSAGE } from '../../src/ui/speech/useDictation'
import { setSendModeWhileReplying } from '../../src/ui/lib/composerPrefs'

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
  audioBitsPerSecond?: number
  constructor(readonly stream: MediaStream, options: { mimeType?: string; audioBitsPerSecond?: number } = {}) {
    this.mimeType = options.mimeType ?? 'audio/webm'
    this.audioBitsPerSecond = options.audioBitsPerSecond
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
  setSendModeWhileReplying('queue')
  readAloud.stop()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function open(threadId = 't-voices', fake: { tickMs?: number } = {}) {
  const { connection } = renderApp({ signedIn: true, routes: thread(threadId), ...fake })
  await screen.findByLabelText('Message')
  await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading thread' })).not.toBeInTheDocument())
  await waitFor(() => expect((connection as FakeMousseConnection).lastSession).toBeTruthy())
  return (connection as FakeMousseConnection).lastSession as FakeSession
}

describe('dictation on the phone', () => {
  it('uses the first provider model on first use without asking, as the desktop does, and records', async () => {
    const session = await open()
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))

    // No model is chosen on the computer yet, and a provider there offers one: it is chosen, then recording starts.
    const recorder = await screen.findByRole('group', { name: 'Recording' })
    expect(within(recorder).getByRole('timer')).toHaveTextContent(/^\d:\d\d$/)
    expect(screen.queryByRole('dialog', { name: 'Choose a dictation model' })).not.toBeInTheDocument()
    expect(session.speech.selections.dictation).toMatchObject({ source: 'provider', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' })
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(FAKE_TRANSCRIPT))
  })

  it('downloads the recommended model on the computer on first use, showing how far, then records', async () => {
    const session = await open()
    session.speech.providers.dictation.length = 0
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))

    expect(await screen.findByText(/Downloading Parakeet TDT 110M on the computer$/)).toBeInTheDocument()
    expect(await screen.findByRole('group', { name: 'Recording' })).toBeInTheDocument()
    expect(screen.queryByText(/Downloading Parakeet/)).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(session.speech.states['parakeet-tdt-110m']).toEqual({ status: 'downloaded' })
    expect(session.speech.selections.dictation).toMatchObject({ source: 'local', modelId: 'parakeet-tdt-110m' })
  })

  it('cancels the first-use download: nothing records and no chooser opens, even after a double tap', async () => {
    const session = await open()
    session.speech.providers.dictation.length = 0
    const download = vi.spyOn(session.speech, 'download')
    const microphone = await screen.findByRole('button', { name: 'Voice input' })
    // A second tap before the first one's look at the computer ends starts nothing more.
    fireEvent.click(microphone)
    fireEvent.click(microphone)
    await screen.findByText(/Downloading Parakeet TDT 110M on the computer$/)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    await waitFor(() => expect(screen.queryByText(/Downloading Parakeet/)).not.toBeInTheDocument())
    await waitFor(() => expect(session.speech.states['parakeet-tdt-110m']).toEqual({ status: 'not-downloaded' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Recording' })).not.toBeInTheDocument()
    expect(session.speech.selections.dictation).toBeNull()
    expect(download).toHaveBeenCalledTimes(1)
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Voice input' })).toBeEnabled()
  })

  it('asks for a model only when the computer has none to pick, records, and types the transcript into the composer', async () => {
    const session = await open()
    // On the first look, no provider offers a model and the computer names no recommended one (an older Mousse).
    const options = session.speech.options.bind(session.speech)
    vi.spyOn(session.speech, 'options').mockImplementationOnce(async (kind) => ({ ...(await options(kind)), providers: [], local: [] }))
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))

    // Nothing to pick on the computer: the desktop's chooser opens as a sheet.
    const sheet = await screen.findByRole('dialog', { name: 'Choose a dictation model' })
    const confirm = within(sheet).getByRole('button', { name: 'Use model and record' })
    expect(confirm).toBeDisabled()
    fireEvent.click(await within(sheet).findByRole('radio', { name: /GPT-4o Transcribe/ }))
    fireEvent.click(confirm)

    // The choice is saved on the computer, then recording starts: the row under the text is the recorder.
    const recorder = await screen.findByRole('group', { name: 'Recording' })
    expect(within(recorder).getByRole('timer')).toHaveTextContent(/^\d:\d\d$/)
    expect(session.speech.selections.dictation).toMatchObject({ source: 'provider', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' })
    expect(screen.queryByRole('dialog', { name: 'Choose a dictation model' })).not.toBeInTheDocument()
    // The microphone is raw, as on the desktop: Android's call processing smears the words for the model.
    expect(getUserMedia).toHaveBeenCalledWith({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } })
    expect(FakeRecorder.instances[0].mimeType).toBe('audio/webm;codecs=opus')
    expect(FakeRecorder.instances[0].audioBitsPerSecond).toBe(48_000)

    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(FAKE_TRANSCRIPT))
    expect(session.speech.recordings).toEqual([2500])
    expect(trackStop).toHaveBeenCalled()

    // The model is known now: the next tap records at once. Cancel throws the recording away and keeps the text.
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Note:' } })
    fireEvent.click(screen.getByRole('button', { name: 'Voice input' }))
    expect(await screen.findByRole('group', { name: 'Recording' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel recording' }))
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Recording' })).not.toBeInTheDocument())
    expect(session.speech.recordings).toHaveLength(1)
    expect(screen.getByLabelText('Message')).toHaveValue('Note:')
  })

  it('downloads a local model on the computer from the chooser and shows its progress', async () => {
    const session = await open()
    session.speech.providers.dictation.length = 0
    session.speech.recommendedDictation = null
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
    expect(await screen.findByRole('group', { name: 'Recording' })).toBeInTheDocument()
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
    await screen.findByRole('group', { name: 'Recording' })
    // Listening, as on the desktop: the recorder's Cancel, then Done in send's place; attach and the microphone step aside.
    expect(order()).toEqual(['Cancel recording', 'Done, insert the text'])
    expect(screen.queryByRole('button', { name: 'Attach' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    await waitFor(() => expect(box).toHaveValue(`Fix the ${FAKE_TRANSCRIPT} bug`))

    // At the caret after typed words, the dictated words get their own space.
    fireEvent.change(box, { target: { value: 'Then' } })
    box.focus()
    box.setSelectionRange(4, 4)
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Done, insert the text' }))
    await waitFor(() => expect(box).toHaveValue(`Then ${FAKE_TRANSCRIPT}`))

    expect(order()).toEqual(['Voice input', 'Send'])
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(session.sent.map((entry) => [entry.kind, entry.text])).toEqual([['send', `Then ${FAKE_TRANSCRIPT}`]]))
    expect(box).toHaveValue('')
  })

  it('dictates while a reply runs, in place of Stop until Done, and the words go as the send setting says', async () => {
    const session = await open('t-voices', { tickMs: 200 })
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'Long job' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })

    // Queue, the default: the microphone is there beside Stop, and the words heard are queued like typed text.
    fireEvent.click(screen.getByRole('button', { name: 'Voice input' }))
    await screen.findByRole('group', { name: 'Recording' })
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    await waitFor(() => expect(box).toHaveValue(FAKE_TRANSCRIPT))
    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
    await waitFor(() => expect(session.sent.map((entry) => [entry.kind, entry.text])).toContainEqual(['queue', FAKE_TRANSCRIPT]))

    // Steer: the same dictation goes into the running reply.
    act(() => setSendModeWhileReplying('steer'))
    await waitFor(() => expect(box).toHaveValue(''))
    fireEvent.click(screen.getByRole('button', { name: 'Voice input' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Done, insert the text' }))
    await waitFor(() => expect(box).toHaveValue(FAKE_TRANSCRIPT))
    fireEvent.click(screen.getByRole('button', { name: 'Steer message' }))
    await waitFor(() => expect(session.sent.map((entry) => [entry.kind, entry.text])).toContainEqual(['steer', FAKE_TRANSCRIPT]))
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument()
  })

  it('never transcribes a recording thrown away while its last audio was still queued', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    await screen.findByRole('group', { name: 'Recording' })
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
      // The app is hidden before the queued chunks reach the upload.
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(session.speech.recordings).toEqual([])
    expect(screen.getByLabelText('Message')).toHaveValue('')
  })

  it('says in a toast, not in the composer, when no speech was heard', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    vi.spyOn(session.speech, 'startRecording').mockImplementation(() => ({ add: () => undefined, bytes: 0, transcribe: async () => '  ' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    await screen.findByRole('group', { name: 'Recording' })
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    const toasts = await screen.findByRole('region', { name: 'Notifications' })
    expect(within(toasts).getByRole('status')).toHaveTextContent(NO_SPEECH_MESSAGE)
    expect(document.querySelector('.m-composer')).not.toHaveTextContent(NO_SPEECH_MESSAGE)
    expect(screen.getByLabelText('Message')).toHaveValue('')
  })

  it('keeps the text in view while dictating and shows the words on their way where they will land', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    let partial!: (text: string) => void
    let finish!: (text: string) => void
    vi.spyOn(session.speech, 'startRecording').mockImplementation(() => ({
      add: () => undefined,
      bytes: 0,
      transcribe: (_type, options = {}) => new Promise<string>((resolve) => {
        partial = (text) => options.onPartial?.(text)
        finish = resolve
      }),
    }))
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'Fix the login bug' } })
    box.focus()
    box.setSelectionRange(8, 13)
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    const recorder = await screen.findByRole('group', { name: 'Recording' })

    // The text stays, without the selection the words replace; the box takes no typing until the words are in.
    expect(screen.getByTestId('dictation-text')).toHaveTextContent(/^Fix the bug$/)
    expect(box).toHaveAttribute('readonly')
    expect(screen.getByRole('button', { name: 'Emoji' })).toBeDisabled()
    // The recorder sits under the text, inside the field, with Cancel; Done is in send's place.
    const field = box.closest('.m-composer__field') as HTMLElement
    expect(field).toContainElement(recorder)
    expect(within(field).getByRole('button', { name: 'Cancel recording' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument()

    // Done: Transcribing in the recorder's place at once, a shimmer where the words go, and Done can't be tapped again.
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    expect(await within(field).findByText('Transcribing…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Done, insert the text' })).toBeDisabled()
    expect(screen.getByTestId('dictation-text').querySelector('.m-dictation-text__pending')).not.toBeNull()
    await waitFor(() => expect(partial).toBeDefined())
    act(() => partial('the sign'))
    expect(within(screen.getByTestId('dictation-text')).getByText('the sign')).toHaveClass('m-dictation-text__heard')
    // Screen readers hear the words as they come; the copy over the box is hidden from them.
    expect(within(field).getAllByRole('status').map((status) => status.textContent)).toContain('the sign')

    act(() => finish('the sign-in'))
    await waitFor(() => expect(box).toHaveValue('Fix the the sign-in bug'))
    expect(box).not.toHaveAttribute('readonly')
    expect(screen.queryByTestId('dictation-text')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
  })

  it('puts the words at the end, as shown, when the text changed before the microphone opened', async () => {
    const session = await open()
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'Fix the login bug' } })
    box.focus()
    box.setSelectionRange(8, 13)
    // The computer has nothing it could pick on its own, so the chooser opens.
    const options = session.speech.options.bind(session.speech)
    vi.spyOn(session.speech, 'options').mockImplementationOnce(async (kind) => ({ ...(await options(kind)), providers: [], local: [] }))
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    // The chooser is up first; the draft changes meanwhile, with the caret mid-text.
    const sheet = await screen.findByRole('dialog', { name: 'Choose a dictation model' })
    fireEvent.change(box, { target: { value: 'Fix the login bug now' } })
    box.setSelectionRange(4, 4)
    fireEvent.click(await within(sheet).findByRole('radio', { name: /GPT-4o Transcribe/ }))
    fireEvent.click(within(sheet).getByRole('button', { name: 'Use model and record' }))
    await screen.findByRole('group', { name: 'Recording' })
    expect(session.speech.selections.dictation).not.toBeNull()
    expect(screen.getByTestId('dictation-text').firstChild?.textContent).toBe('Fix the login bug now')
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    await waitFor(() => expect(box).toHaveValue(`Fix the login bug now ${FAKE_TRANSCRIPT}`))
  })

  it('takes no edits from commands or emoji while dictating', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '/' } })
    expect(await screen.findByRole('listbox', { name: 'Commands' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Voice input' }))
    await screen.findByRole('group', { name: 'Recording' })
    // The command list goes, so no pick can change the text or send.
    expect(screen.queryByRole('listbox', { name: 'Commands' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel recording' }))
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Recording' })).not.toBeInTheDocument())
    expect(await screen.findByRole('listbox', { name: 'Commands' })).toBeInTheDocument()

    // An emoji panel already open closes when dictation starts.
    fireEvent.change(box, { target: { value: 'Ship it' } })
    fireEvent.click(screen.getByRole('button', { name: 'Emoji' }))
    expect(await screen.findByRole('region', { name: 'Emoji' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Voice input' }))
    await screen.findByRole('group', { name: 'Recording' })
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Emoji' })).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'Emoji' })).toBeDisabled()
    expect(box).toHaveValue('Ship it')
  })

  it('keeps a newer dictation waiting when one stopped earlier settles late', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    // Each transcription ignores the abort, as one still queued on the computer does, and settles when the test says.
    const settles: ((text: string) => void)[] = []
    const partials: ((text: string) => void)[] = []
    vi.spyOn(session.speech, 'startRecording').mockImplementation(() => ({
      add: () => undefined,
      bytes: 0,
      transcribe: (_type, options = {}) => new Promise<string>((resolve) => {
        settles.push(resolve)
        partials.push((text) => options.onPartial?.(text))
      }),
    }))
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Done, insert the text' }))
    await waitFor(() => expect(settles).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'Stop transcribing' }))
    await waitFor(() => expect(screen.queryByText('Transcribing…')).not.toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Voice input' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Done, insert the text' }))
    await waitFor(() => expect(settles).toHaveLength(2))
    // The first one's late words and its end change nothing: the newer one is still transcribing.
    act(() => partials[0]!('old words'))
    act(() => settles[0]!('old words'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.getByText('Transcribing…')).toBeInTheDocument()
    expect(screen.queryByText('old words')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument()
    expect(box).toHaveAttribute('readonly')

    act(() => settles[1]!('new words'))
    await waitFor(() => expect(box).toHaveValue('new words'))
    expect(screen.queryByText('Transcribing…')).not.toBeInTheDocument()
  })

  it('stops waiting for the text from the recorder, with the draft unchanged', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    const transcribe = vi.fn((_type: string, options: { signal?: AbortSignal } = {}) => new Promise<string>((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    }))
    vi.spyOn(session.speech, 'startRecording').mockImplementation(() => ({ add: () => undefined, bytes: 0, transcribe }))
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'Draft' } })
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    await screen.findByRole('group', { name: 'Recording' })
    // The words go at the end when the box was not focused.
    expect(screen.getByTestId('dictation-text').firstChild?.textContent).toBe('Draft')
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Stop transcribing' }))
    await waitFor(() => expect(screen.queryByText('Transcribing…')).not.toBeInTheDocument())
    expect(box).toHaveValue('Draft')
    expect(box).not.toHaveAttribute('readonly')
  })

  it('gives the box its focus back after dictation, with the caret after the words and the keyboard down until a tap', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'Fix the bug' } })
    box.focus()
    box.setSelectionRange(8, 8)
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    await screen.findByRole('group', { name: 'Recording' })
    // A tap on the phone can take the focus while recording.
    box.blur()
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    await waitFor(() => expect(box).toHaveValue(`Fix the ${FAKE_TRANSCRIPT} bug`))
    await waitFor(() => expect(document.activeElement).toBe(box))
    const caret = `Fix the ${FAKE_TRANSCRIPT}`.length
    expect([box.selectionStart, box.selectionEnd]).toEqual([caret, caret])
    // The keyboard was down when dictation started, so it stays down until the box is tapped.
    expect(box).toHaveAttribute('inputmode', 'none')
    fireEvent.pointerDown(box)
    expect(box).not.toHaveAttribute('inputmode')

    // Cancel gives it back too, with the caret where it was.
    box.setSelectionRange(3, 3)
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    await screen.findByRole('group', { name: 'Recording' })
    box.blur()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel recording' }))
    await waitFor(() => expect(document.activeElement).toBe(box))
    expect([box.selectionStart, box.selectionEnd]).toEqual([3, 3])
    expect(box).toHaveValue(`Fix the ${FAKE_TRANSCRIPT} bug`)
  })

  it('leaves the focus in a sheet or dialog that opened while the words were on their way', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    let finish!: (text: string) => void
    const transcribe = vi.fn(() => new Promise<string>((resolve) => { finish = resolve }))
    vi.spyOn(session.speech, 'startRecording').mockImplementation(() => ({ add: () => undefined, bytes: 0, transcribe }))
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    await screen.findByRole('group', { name: 'Recording' })
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    await screen.findByText('Transcribing…')
    await waitFor(() => expect(transcribe).toHaveBeenCalled())
    // A sheet opens meanwhile and takes the focus, as the model or attach sheet does.
    const sheet = document.createElement('div')
    sheet.setAttribute('role', 'dialog')
    sheet.setAttribute('aria-modal', 'true')
    const option = document.createElement('button')
    option.textContent = 'An option'
    sheet.append(option)
    document.body.append(sheet)
    try {
      option.focus()
      await act(async () => finish('the words'))
      await waitFor(() => expect(box).toHaveValue('the words'))
      expect(document.activeElement).toBe(option)
    } finally {
      sheet.remove()
    }
  })

  it('gives the focus back past a sheet that is still on its way out', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    let finish!: (text: string) => void
    const transcribe = vi.fn(() => new Promise<string>((resolve) => { finish = resolve }))
    vi.spyOn(session.speech, 'startRecording').mockImplementation(() => ({ add: () => undefined, bytes: 0, transcribe }))
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    await screen.findByRole('group', { name: 'Recording' })
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    await screen.findByText('Transcribing…')
    await waitFor(() => expect(transcribe).toHaveBeenCalled())
    // A closing sheet stays a moment for its animation, inert, as Sheet leaves it.
    const closing = document.createElement('div')
    closing.setAttribute('inert', '')
    const panel = document.createElement('div')
    panel.setAttribute('role', 'dialog')
    closing.append(panel)
    document.body.append(closing)
    try {
      await act(async () => finish('the words'))
      await waitFor(() => expect(box).toHaveValue('the words'))
      await waitFor(() => expect(document.activeElement).toBe(box))
    } finally {
      closing.remove()
    }
  })

  it('explains a denied microphone and offers a retry', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error('denied'), { name: 'NotAllowedError' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/Microphone access was denied/)
    // Under the text, inside the field, as the recorder will be.
    const field = screen.getByLabelText('Message').closest('.m-composer__field') as HTMLElement
    expect(field.lastElementChild).toBe(alert)
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry microphone' }))
    expect(await screen.findByRole('group', { name: 'Recording' })).toBeInTheDocument()
  })

  it('dismisses a microphone error', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error('missing'), { name: 'NotFoundError' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('No microphone was found.')
    fireEvent.click(within(alert).getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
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
    // The phone's recognizer is for when the computer cannot dictate (here an older Mousse).
    vi.spyOn(FakeComputerSpeech.prototype, 'options').mockRejectedValue(new SpeechError('unsupported', 'Update Mousse on this computer to use voice from your phone.'))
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
    // The words heard so far, in place in the text, in the accent.
    expect(await within(await screen.findByTestId('dictation-text')).findByText('hello from')).toHaveClass('m-dictation-text__heard')
    act(() => recognition.hear('hello from the phone', true))
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('hello from the phone'))
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(session.speech.selections.dictation).toBeNull()
  })

  it('says Transcribing after Done until the recognizer gives its last words', async () => {
    await open()
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    await waitFor(() => expect(FakeRecognition.instances).toHaveLength(1))
    const recognition = FakeRecognition.instances[0]!
    // A recognizer that answers stop() a moment later.
    recognition.stop = () => undefined
    act(() => recognition.audioStart())
    act(() => recognition.hear('almost', false))
    fireEvent.click(await screen.findByRole('button', { name: 'Done, insert the text' }))
    expect(await screen.findByText('Transcribing…')).toBeInTheDocument()
    expect(within(screen.getByTestId('dictation-text')).getByText('almost')).toHaveClass('m-dictation-text__heard')
    expect(screen.getByRole('button', { name: 'Done, insert the text' })).toBeDisabled()
    act(() => { recognition.hear('almost there', true); recognition.onend?.() })
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('almost there'))
    expect(screen.queryByText('Transcribing…')).not.toBeInTheDocument()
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
      expect(screen.queryByRole('group', { name: 'Recording' })).not.toBeInTheDocument()
      act(() => recognition.audioStart())
      const recorder = await screen.findByRole('group', { name: 'Recording' })
      expect(within(recorder).getByRole('timer')).toHaveTextContent('0:00')
    } finally {
      vi.useRealTimers()
    }
  })

  it('listens on when the browser ends its recognition at a pause, until Done', async () => {
    await open()
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    await waitFor(() => expect(FakeRecognition.instances).toHaveLength(1))
    const recognition = FakeRecognition.instances[0]!
    const start = vi.spyOn(recognition, 'start')
    act(() => recognition.audioStart())
    await screen.findByRole('group', { name: 'Recording' })
    act(() => recognition.hear('write a note', true))
    // The browser ends even a continuous recognition after a pause: the same recognizer starts again.
    act(() => recognition.onend?.())
    expect(start).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('group', { name: 'Recording' })).toBeInTheDocument()
    act(() => recognition.hear('about the garden', true))
    expect(within(screen.getByTestId('dictation-text')).getByText('write a note about the garden')).toHaveClass('m-dictation-text__heard')
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('write a note about the garden'))
  })

  it('keeps listening through long pauses, and stops as Done would only after minutes with no new words', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      await open()
      fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
      await waitFor(() => expect(FakeRecognition.instances).toHaveLength(1))
      const recognition = FakeRecognition.instances[0]!
      act(() => recognition.audioStart())
      await screen.findByRole('group', { name: 'Recording' })
      // Words now and then, longer than the computer's recording limit in all: still listening.
      for (let minute = 1; minute <= 6; minute += 1) {
        act(() => { vi.advanceTimersByTime(60_000) })
        act(() => recognition.hear(`part ${minute} `, true))
      }
      expect(screen.getByRole('group', { name: 'Recording' })).toBeInTheDocument()
      act(() => { vi.advanceTimersByTime((MAX_SILENCE_SECONDS - 1) * 1000) })
      expect(screen.getByRole('group', { name: 'Recording' })).toBeInTheDocument()
      act(() => { vi.advanceTimersByTime(1500) })
      await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('part 1 part 2 part 3 part 4 part 5 part 6'))
      expect(screen.queryByRole('group', { name: 'Recording' })).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('counts only new words against the silence limit, not results that repeat them', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      await open()
      fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
      await waitFor(() => expect(FakeRecognition.instances).toHaveLength(1))
      const recognition = FakeRecognition.instances[0]!
      act(() => recognition.audioStart())
      await screen.findByRole('group', { name: 'Recording' })
      act(() => recognition.hear('a short note', true))
      // The recognizer goes on answering while the person says nothing: an empty result adds no words.
      for (let step = 1; step <= MAX_SILENCE_SECONDS / 20; step += 1) {
        act(() => { vi.advanceTimersByTime(20_000) })
        act(() => recognition.hear('', false))
      }
      act(() => { vi.advanceTimersByTime(1500) })
      await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('a short note'))
      expect(screen.queryByRole('group', { name: 'Recording' })).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not count words the recognizer takes back against the silence limit', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      await open()
      fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
      await waitFor(() => expect(FakeRecognition.instances).toHaveLength(1))
      const recognition = FakeRecognition.instances[0]!
      act(() => recognition.audioStart())
      await screen.findByRole('group', { name: 'Recording' })
      act(() => recognition.hear('a short note', true))
      // A guess at one more word, then the recognizer takes it back 10 seconds later.
      act(() => { vi.advanceTimersByTime(10_000) })
      act(() => recognition.hear(' and', false))
      act(() => { vi.advanceTimersByTime(10_000) })
      act(() => recognition.hear('', false))
      // The limit runs from the last added word, not from the take-back.
      act(() => { vi.advanceTimersByTime((MAX_SILENCE_SECONDS - 11) * 1000) })
      expect(screen.getByRole('group', { name: 'Recording' })).toBeInTheDocument()
      act(() => { vi.advanceTimersByTime(2000) })
      await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('a short note'))
      expect(screen.queryByRole('group', { name: 'Recording' })).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('ends with the words heard when the browser aborts the recognition, without starting it again', async () => {
    await open()
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    await waitFor(() => expect(FakeRecognition.instances).toHaveLength(1))
    const recognition = FakeRecognition.instances[0]!
    const start = vi.spyOn(recognition, 'start')
    act(() => recognition.audioStart())
    await screen.findByRole('group', { name: 'Recording' })
    act(() => recognition.hear('write a note', true))
    // Something outside the app aborts it: an aborted error, then the end.
    act(() => recognition.abort())
    expect(start).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('write a note'))
  })

  it('ends on a recognizer error other than a pause, keeping the final words and starting nothing more', async () => {
    await open()
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    await waitFor(() => expect(FakeRecognition.instances).toHaveLength(1))
    const recognition = FakeRecognition.instances[0]!
    const start = vi.spyOn(recognition, 'start')
    act(() => recognition.audioStart())
    await screen.findByRole('group', { name: 'Recording' })
    act(() => recognition.hear('Book a table', true))
    act(() => recognition.hear('for two', false))
    act(() => { recognition.onerror?.({ error: 'network' }); recognition.onend?.() })
    expect(start).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('Book a table'))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows no timer when the microphone is denied at the prompt', async () => {
    await open()
    FakeRecognition.failWith = 'not-allowed'
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Speech recognition was denied/)
    expect(screen.queryByRole('group', { name: 'Recording' })).not.toBeInTheDocument()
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
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Recording' })).not.toBeInTheDocument())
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

  it('offers online recognition when the computer cannot dictate and the recognizer fails on the phone', async () => {
    try { localStorage.clear() } catch { /* none */ }
    await open()
    FakeRecognition.failWith = 'language-not-supported'
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    expect(await screen.findByRole('alertdialog', { name: 'Online speech recognition' })).toBeInTheDocument()
    expect(FakeRecognition.instances[0]!.processLocally).toBe(true)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('uses the phone recognizer when the computer cannot dictate while it picks the first model', async () => {
    vi.mocked(FakeComputerSpeech.prototype.options).mockRestore()
    vi.spyOn(FakeComputerSpeech.prototype, 'choose').mockRejectedValue(new SpeechError('no_host', 'No computer runs speech right now.'))
    await open()
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    await waitFor(() => expect(FakeRecognition.instances).toHaveLength(1))
    expect(screen.queryByRole('dialog', { name: 'Choose a dictation model' })).not.toBeInTheDocument()
    expect(getUserMedia).not.toHaveBeenCalled()
  })

  it('clears the download line when the computer stops speech mid-download, and the phone recognizer takes over', async () => {
    vi.mocked(FakeComputerSpeech.prototype.options).mockRestore()
    const session = await open()
    session.speech.providers.dictation.length = 0
    let refuse!: (error: unknown) => void
    vi.spyOn(session.speech, 'download').mockImplementationOnce(() => new Promise((_resolve, reject) => { refuse = reject }))
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    expect(await screen.findByText(/Downloading Parakeet TDT 110M on the computer$/)).toBeInTheDocument()
    act(() => refuse(new SpeechError('no_host', 'No computer runs speech right now.')))
    await waitFor(() => expect(FakeRecognition.instances).toHaveLength(1))
    expect(screen.queryByText(/Downloading Parakeet/)).not.toBeInTheDocument()
  })

  it('explains a denied recognizer without falling back to the computer', async () => {
    await open()
    FakeRecognition.failWith = 'not-allowed'
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Speech recognition was denied/)
    expect(getUserMedia).not.toHaveBeenCalled()
  })

  it('dictates with the computer model, not the phone recognizer, when the computer can dictate', async () => {
    vi.mocked(FakeComputerSpeech.prototype.options).mockRestore()
    const session = await open()
    session.speech.selections.dictation = { source: 'local', modelId: 'parakeet-tdt-110m', label: 'Parakeet TDT 110M' }
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    // The same model and vocabulary as on the desktop: the phone's recognizer never starts.
    expect(await screen.findByRole('group', { name: 'Recording' })).toBeInTheDocument()
    expect(getUserMedia).toHaveBeenCalled()
    expect(FakeRecognition.instances).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(FAKE_TRANSCRIPT))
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
    // Marked spoken, so the computer asks for a reply that reads well aloud.
    expect(session.sent[0]).toMatchObject({ kind: 'send', options: { spoken: true } })

    // The reply is read aloud with the computer's voice once written, then voice chat listens again.
    await waitFor(() => expect(session.speech.spoken).toEqual([expect.stringContaining(`Here is the plan for "${FAKE_TRANSCRIPT}"`)]), { timeout: 8000 })
    expect(play).toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'End voice chat' }))
    expect(await screen.findByLabelText('Message')).toBeInTheDocument()
    expect(trackStop).toHaveBeenCalled()
  }, 20_000)

  it('steers what was said into a running reply when Settings says Steer, and queues it otherwise', async () => {
    vi.stubGlobal('AudioContext', FakeAudioContext)
    micLevel = 0
    setSendModeWhileReplying('steer')
    const session = await open('t-voice-chat-steer', { tickMs: 200 })
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    session.speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'OpenAI · GPT-4o mini TTS' }
    fireEvent.click(await screen.findByRole('button', { name: 'Voice chat' }))
    expect(await screen.findByText('Voice chat: Listening')).toBeInTheDocument()
    // A reply starts from elsewhere (the computer, another phone) while voice chat listens.
    await act(() => session.send('t-voice-chat-steer', 'Long job'))
    const said = async (kind: 'steer' | 'queue') => {
      micLevel = 0.5
      await waitFor(() => expect(screen.getByRole('button', { name: 'Send now' })).toBeEnabled())
      micLevel = 0
      await waitFor(() => expect(session.sent.filter((entry) => entry.text === FAKE_TRANSCRIPT).map((entry) => entry.kind)).toContain(kind), { timeout: 4000 })
    }
    await said('steer')
    expect(session.sent.find((entry) => entry.kind === 'steer')).toMatchObject({ text: FAKE_TRANSCRIPT, options: { spoken: true } })
    fireEvent.click(screen.getByRole('button', { name: 'End voice chat' }))

    // Queue: once the reply has ended, a turn said while the next one runs waits in the queue.
    act(() => setSendModeWhileReplying('queue'))
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Voice chat' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Voice chat' }))
    expect(await screen.findByText('Voice chat: Listening')).toBeInTheDocument()
    await act(() => session.send('t-voice-chat-steer', 'Another long job'))
    await said('queue')
    expect(session.sent.find((entry) => entry.kind === 'queue')).toMatchObject({ text: FAKE_TRANSCRIPT, options: { spoken: true } })
    fireEvent.click(screen.getByRole('button', { name: 'End voice chat' }))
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
