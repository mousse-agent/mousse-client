import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react'
import { installMatchMedia, renderApp } from './helpers'
import { FakeBots } from '../../src/ui/dev/fakeBots'
import { FakeMousseConnection, FakeSession } from '../../src/ui/dev/fakeConnection'
import { FAKE_TRANSCRIPT, FakeComputerSpeech } from '../../src/ui/dev/fakeSpeech'
import { readAloud } from '../../src/ui/speech/readAloud'
import { SpeechError } from '../../src/connection/speech'
import { LinkDownError, type AccessListener } from '../../src/connection/types'
import { NetError } from '../../src/net/errors'
import { CANNOT_DICTATE_MESSAGE, NO_COMPUTER_MESSAGE, NO_SPEECH_MESSAGE, useDictation } from '../../src/ui/speech/useDictation'
import { handOverComposers, loadDraft, resetHandovers, setSendModeWhileReplying } from '../../src/ui/lib/composerPrefs'
import { resetBackgroundVoice, type BackgroundAction, type BackgroundSpeech } from '../../src/ui/speech/backgroundVoice'
import { resetVoicePrefs, setVoiceValues } from '../../src/ui/lib/voicePrefs'
import { CUE_PHRASES, HUM } from '../../src/ui/speech/voiceCues'
import { COMPOSER_QUOTE_EVENT } from '../../src/ui/lib/composerQuotes'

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

// The bot chat is a lazy module (HomeScreen.tsx): loaded cold, it alone can take longer than a `findBy…` waits, or a
// test's time, on a busy machine. It is loaded here first, and the tests wait on what shows.
beforeAll(() => import('../../src/ui/bots/BotChat'))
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
  resetHandovers()
  readAloud.stop()
  resetBackgroundVoice()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function see(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state })
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
}

/** A phone that keeps speech going off screen: what its notification says, and its buttons. */
function backgroundPhone() {
  let shown: BackgroundSpeech | null = null
  let press: (action: BackgroundAction) => void = () => undefined
  localStorage.setItem('mousse.voice.pill', 'on')
  localStorage.setItem('mousse.voice.notificationsAsked', '1')
  resetVoicePrefs()
  resetBackgroundVoice({
    prepare: async () => undefined,
    show: async (speech) => { shown = speech; return true },
    hide: () => { shown = null },
    pillAccess: async () => ({ supported: true, allowed: true, restricted: false }),
    allowPill: async () => ({ supported: true, allowed: true, restricted: false }),
    openAppInfo: async () => ({ supported: true, allowed: true, restricted: false }),
    onAction: (listener) => { press = listener },
  })
  return { label: () => shown?.label ?? null, press: (action: BackgroundAction) => act(() => press(action)) }
}

async function open(threadId = 't-voices', fake: { tickMs?: number } = {}) {
  const { connection } = renderApp({ signedIn: true, routes: thread(threadId), ...fake })
  await screen.findByLabelText('Message')
  await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading thread' })).not.toBeInTheDocument())
  await waitFor(() => expect((connection as FakeMousseConnection).lastSession).toBeTruthy())
  return (connection as FakeMousseConnection).lastSession as FakeSession
}

/**
 * Dictation into words already in the box, as on the desktop: the microphone stays beside them. With a selection the
 * box is focused there (a tap on the microphone keeps the focus); without one it is not, and the words go at the end.
 */
async function dictateInto(box: HTMLTextAreaElement, value: string, selection?: [number, number], typed?: () => Promise<void>) {
  fireEvent.change(box, { target: { value } })
  await typed?.()
  if (selection) {
    box.focus()
    box.setSelectionRange(...selection)
  } else {
    box.blur()
  }
  const microphone = await screen.findByRole('button', { name: 'Voice input' })
  expect(microphone).toBeEnabled()
  fireEvent.click(microphone)
}


/** Voice chat has the computer voice its cues ahead while it listens: what it read aloud besides them. */
const CUE_TEXTS = new Set([HUM, ...Object.values(CUE_PHRASES).flat()])
const readOut = (speech: FakeComputerSpeech) => speech.spoken.filter((text) => !CUE_TEXTS.has(text))
const readOutSpeeds = (speech: FakeComputerSpeech) => speech.speeds.filter((_, at) => !CUE_TEXTS.has(speech.spoken[at]))

/** For a check of the reply's own voice: the fake sound never ends, so a cue would hold the reply. */
function withoutCues() {
  setVoiceValues({ processingCues: false })
  onTestFinished(() => {
    localStorage.removeItem('mousse.voice.values')
    resetVoicePrefs()
  })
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

    // The model is known now: the next tap records at once. Cancel throws the recording away and keeps the text
    // (spaces alone, which keep the microphone).
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: '  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Voice input' }))
    expect(await screen.findByRole('group', { name: 'Recording' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel recording' }))
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Recording' })).not.toBeInTheDocument())
    expect(session.speech.recordings).toHaveLength(1)
    expect(screen.getByLabelText('Message')).toHaveValue('  ')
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

  it('keeps the microphone whatever the box holds, as on the desktop, and only voice chat gives way to Send', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    const footer = () => box.closest('form')!
    const microphone = () => footer().querySelector('.m-composer__dictate') as HTMLButtonElement
    const order = () => [...footer().querySelectorAll('button:not([aria-hidden])')].map((button) => button.getAttribute('aria-label')).slice(-2)
    // Empty, as on the desktop: the microphone, then voice chat in send's place until there are words. The keyboard up
    // for the box (a tap on it, or Reply) leaves it there.
    document.documentElement.dataset.keyboard = 'open'
    onTestFinished(() => { document.documentElement.dataset.keyboard = 'closed' })
    box.focus()
    expect(await screen.findByRole('button', { name: 'Voice input' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Voice chat' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument()
    expect(order()).toEqual(['Voice input', 'Voice chat'])

    // Spaces alone are no words, for the microphone as for Send.
    fireEvent.change(box, { target: { value: '   ' } })
    expect(screen.getByRole('button', { name: 'Voice input' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument()

    // The first letter: Send takes voice chat's place, and the microphone stays beside it, in reach. The box keeps
    // the focus, so the keyboard stays up.
    fireEvent.change(box, { target: { value: 'F' } })
    expect(screen.getByRole('button', { name: 'Voice input' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Voice chat' })).not.toBeInTheDocument()
    expect(order()).toEqual(['Voice input', 'Send'])
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
    expect(document.activeElement).toBe(box)
    // It is the same button all along, so nothing jumps as words come and go.
    const button = microphone()
    fireEvent.change(box, { target: { value: 'Fix the login bug' } })
    expect(microphone()).toBe(button)
    expect(order()).toEqual(['Voice input', 'Send'])

    // Cleared, voice chat is back in Send's place.
    fireEvent.change(box, { target: { value: '' } })
    expect(microphone()).toBe(button)
    expect(order()).toEqual(['Voice input', 'Voice chat'])

    // Sent, the box empties and the microphone is still there (the reply's Stop, then voice chat, in Send's place).
    fireEvent.change(box, { target: { value: 'Fix the login bug' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(session.sent.map((entry) => [entry.kind, entry.text])).toEqual([['send', 'Fix the login bug']]))
    expect(box).toHaveValue('')
    expect(await screen.findByRole('button', { name: 'Voice input' })).toBeEnabled()
    expect(document.activeElement).toBe(box)
  })

  it('dictates after the words typed when the caret is at their end, and keeps them through a cancel', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    document.documentElement.dataset.keyboard = 'open'
    onTestFinished(() => { document.documentElement.dataset.keyboard = 'closed' })
    await dictateInto(box, 'Fix the login bug', [17, 17])
    await screen.findByRole('group', { name: 'Recording' })
    // Voice chat stays away while dictating into words: Done is in send's place.
    expect(screen.queryByRole('button', { name: 'Voice chat' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel recording' }))
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Recording' })).not.toBeInTheDocument())
    expect(box).toHaveValue('Fix the login bug')
    expect(box).not.toHaveAttribute('readonly')

    // Again, to the end: the words follow what was typed, and the box has its caret after them with the keyboard
    // still allowed, as it was up when dictation started.
    box.setSelectionRange(17, 17)
    fireEvent.click(screen.getByRole('button', { name: 'Voice input' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Done, insert the text' }))
    await waitFor(() => expect(box).toHaveValue(`Fix the login bug ${FAKE_TRANSCRIPT}`))
    await waitFor(() => expect(document.activeElement).toBe(box))
    expect([box.selectionStart, box.selectionEnd]).toEqual([box.value.length, box.value.length])
    expect(box).not.toHaveAttribute('inputmode')
    expect(screen.getByRole('button', { name: 'Voice input' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Voice chat' })).not.toBeInTheDocument()
  })

  it('keeps the words typed when the microphone is refused, says why, and Retry dictates at the caret', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error('denied'), { name: 'NotAllowedError' }))
    await dictateInto(box, 'Fix the bug', [8, 8])
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Microphone access was denied. Allow it for Mousse in your phone settings')
    expect(box).toHaveValue('Fix the bug')
    expect(box).not.toHaveAttribute('readonly')
    expect(screen.getByRole('button', { name: 'Voice input' })).toBeEnabled()

    // Allowed in the phone's settings: Retry records, and the words go where the caret is.
    await waitFor(() => expect(document.activeElement).toBe(box))
    box.setSelectionRange(8, 8)
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry microphone' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Done, insert the text' }))
    await waitFor(() => expect(box).toHaveValue(`Fix the ${FAKE_TRANSCRIPT} bug`))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('has no rule that hides the microphone, for words in the box or for the keyboard', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/ui/theme/app.css'), 'utf8')
    const rules = [...css.matchAll(/([^{}]*\.m-composer__dictate[^{}]*)\{([^}]*)\}/g)]
    expect(rules.length).toBeGreaterThan(0)
    for (const [, selector, body] of rules) {
      expect(selector).not.toMatch(/data-keyboard|focus-within|data-away/)
      expect(body).not.toMatch(/width: 0|opacity: 0;|visibility: hidden|display: none|pointer-events: none/)
    }
  })

  it('dictates a reply with the keyboard up: the quote stays, the recorder stays as words come, and it goes as a reply', async () => {
    const session = await open()
    let words!: (settled: string, open?: string) => void
    let finish!: (text: string) => void
    vi.spyOn(session.speech, 'startRecording').mockImplementation((_type, onWords) => {
      words = (settled, open = '') => onWords({ settled, open })
      return { add: () => undefined, bytes: 0, finish: () => new Promise<string>((resolve) => { finish = resolve }), cancel: () => undefined }
    })
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    // Reply on a message: the quote goes above the box, which takes the focus, and the keyboard comes up.
    act(() => { window.dispatchEvent(new CustomEvent(COMPOSER_QUOTE_EVENT, { detail: { target: box, quote: { text: 'The relay retries now.', sourceId: 'a1' } } })) })
    document.documentElement.dataset.keyboard = 'open'
    onTestFinished(() => { document.documentElement.dataset.keyboard = 'closed' })
    const quotes = await screen.findByRole('list', { name: 'Replying to' })
    expect(document.activeElement).toBe(box)
    // A quote alone is no words: the microphone stays, and Send can send the quote.
    expect(screen.getByRole('button', { name: 'Voice input' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()

    fireEvent.click(screen.getByRole('button', { name: 'Voice input' }))
    const recorder = await screen.findByRole('group', { name: 'Recording' })
    expect(quotes).toHaveTextContent('The relay retries now.')
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    await waitFor(() => expect(finish).toBeDefined())
    // Words on their way: the recorder's row and Done stay, and the microphone stays aside until dictation ends.
    act(() => words('Thanks, that'))
    expect(within(screen.getByTestId('dictation-text')).getByText('Thanks, that')).toBeInTheDocument()
    expect(recorder).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Done, insert the text' })).toBeInTheDocument()
    expect(box.closest('form')!.querySelector('.m-composer__dictate')).toBeNull()

    act(() => finish('Thanks, that fixed it'))
    await waitFor(() => expect(box).toHaveValue('Thanks, that fixed it'))
    // The keyboard was up, so the box has the focus back with the keyboard still allowed.
    await waitFor(() => expect(document.activeElement).toBe(box))
    expect(box).not.toHaveAttribute('inputmode')
    // Dictation over, the words are in: the microphone stays beside Send for more, and the quote is still there.
    expect(screen.queryByRole('group', { name: 'Recording' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Voice input' })).toBeEnabled()
    expect(screen.getByRole('list', { name: 'Replying to' })).toHaveTextContent('The relay retries now.')

    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(session.sent.map((entry) => [entry.kind, entry.text])).toEqual([['send', '> The relay retries now.\n\nThanks, that fixed it']]))
    // Dictated words go as typed text: only voice chat's messages carry the voice tag.
    expect(session.sent[0]).not.toHaveProperty('options.spoken')
    // And the recording never asks to be marked as voice chat's.
    const started = vi.mocked(session.speech.startRecording).mock.calls
    expect(started.length).toBeGreaterThan(0)
    expect(started.every((call) => !call[2]?.voice)).toBe(true)
    expect(screen.queryByRole('list', { name: 'Replying to' })).not.toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Voice input' })).toBeEnabled()
  })

  it('keeps the microphone for a reply in a bot chat too, and the dictated words go as that reply', async () => {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-release' }] })
    const box = await screen.findByPlaceholderText('Message Juno') as HTMLTextAreaElement
    const session = await waitFor(() => {
      const value = (connection as FakeMousseConnection).lastSession as FakeSession | undefined
      expect(value).toBeTruthy()
      return value!
    })
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    // Reply on the bot's message: the chip goes above the box, which takes the focus, and the keyboard comes up.
    const reply = (await screen.findAllByRole('button', { name: 'Reply' })).at(-1)!
    const target = reply.closest('article')!.getAttribute('data-message-id')
    fireEvent.click(reply)
    document.documentElement.dataset.keyboard = 'open'
    onTestFinished(() => { document.documentElement.dataset.keyboard = 'closed' })
    const chip = await screen.findByRole('status', { name: /^Replying to / })
    await waitFor(() => expect(document.activeElement).toBe(box))
    expect(screen.getByRole('button', { name: 'Voice input' })).toBeEnabled()
    // The same rule as a thread's: the microphone stays with words in the box, and the dictated ones follow them.
    fireEvent.change(box, { target: { value: 'Note:' } })
    box.setSelectionRange(5, 5)
    fireEvent.click(screen.getByRole('button', { name: 'Voice input' }))
    await screen.findByRole('group', { name: 'Recording' })
    expect(chip).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    await waitFor(() => expect(box).toHaveValue(`Note: ${FAKE_TRANSCRIPT}`))
    await waitFor(() => expect(document.activeElement).toBe(box))
    expect(box).not.toHaveAttribute('inputmode')
    expect(screen.getByRole('button', { name: 'Voice input' })).toBeEnabled()
    expect(screen.getByRole('status', { name: /^Replying to / })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(session.bots.sent.at(-1)).toMatchObject({ text: `Note: ${FAKE_TRANSCRIPT}`, replyTo: target }))
    expect(session.bots.sent.at(-1)).not.toHaveProperty('spoken')
    expect(screen.queryByRole('status', { name: /^Replying to / })).not.toBeInTheDocument()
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
    // Neither the queued nor the steered dictation carries the voice tag.
    expect(session.sent.filter((entry) => entry.text === FAKE_TRANSCRIPT && entry.options && 'spoken' in entry.options)).toEqual([])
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
    vi.spyOn(session.speech, 'startRecording').mockImplementation(() => ({ add: () => undefined, bytes: 0, finish: async () => '  ', cancel: () => undefined }))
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
    let words!: (settled: string, open?: string) => void
    let finish!: (text: string) => void
    vi.spyOn(session.speech, 'startRecording').mockImplementation((_type, onWords) => {
      words = (settled, open = '') => onWords({ settled, open })
      return { add: () => undefined, bytes: 0, finish: () => new Promise<string>((resolve) => { finish = resolve }), cancel: () => undefined }
    })
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    await dictateInto(box, 'Fix the login bug', [8, 13])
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

    // The words show where they go while the person speaks, the ones that may still change dimmed.
    act(() => words('the', ' sigh'))
    expect(screen.getByTestId('dictation-text')).toHaveTextContent(/^Fix the the sigh bug$/)
    expect(within(screen.getByTestId('dictation-text')).getByText('sigh')).toHaveClass('m-dictation-text__open')
    // Screen readers hear the words that stay; the copy over the box is hidden from them.
    expect(within(field).getAllByRole('status').map((status) => status.textContent)).toContain('the')
    act(() => words(''))

    // Done: Transcribing in the recorder's place at once, a shimmer where the words go, and Done can't be tapped again.
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    expect(await within(field).findByText('Transcribing…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Done, insert the text' })).toBeDisabled()
    expect(screen.getByTestId('dictation-text').querySelector('.m-dictation-text__pending')).not.toBeNull()
    await waitFor(() => expect(finish).toBeDefined())
    act(() => words('the sign'))
    expect(within(screen.getByTestId('dictation-text')).getByText('the sign')).toHaveClass('m-dictation-text__heard')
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
    box.focus()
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
    await dictateInto(box, '/', undefined, async () => { expect(await screen.findByRole('listbox', { name: 'Commands' })).toBeInTheDocument() })
    await screen.findByRole('group', { name: 'Recording' })
    // The command list goes, so no pick can change the text or send.
    expect(screen.queryByRole('listbox', { name: 'Commands' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel recording' }))
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Recording' })).not.toBeInTheDocument())
    expect(await screen.findByRole('listbox', { name: 'Commands' })).toBeInTheDocument()

    // An emoji panel already open closes when dictation starts.
    fireEvent.change(box, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Emoji' }))
    expect(await screen.findByRole('region', { name: 'Emoji' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Voice input' }))
    await screen.findByRole('group', { name: 'Recording' })
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Emoji' })).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'Emoji' })).toBeDisabled()
    expect(box).toHaveValue('')
  })

  it('keeps a newer dictation waiting when one stopped earlier settles late', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    // Each transcription ignores the cancel, as one still queued on the computer does, and settles when the test says.
    const settles: ((text: string) => void)[] = []
    const partials: ((text: string) => void)[] = []
    vi.spyOn(session.speech, 'startRecording').mockImplementation((_type, onWords) => {
      partials.push((text) => onWords({ settled: text, open: '' }))
      return { add: () => undefined, bytes: 0, finish: () => new Promise<string>((resolve) => { settles.push(resolve) }), cancel: () => undefined }
    })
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
    const cancel = vi.fn()
    vi.spyOn(session.speech, 'startRecording').mockImplementation(() => ({ add: () => undefined, bytes: 0, finish: () => new Promise<string>((_resolve, reject) => { cancel.mockImplementation(() => reject(new DOMException('Aborted', 'AbortError'))) }), cancel }))
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    await dictateInto(box, 'Draft')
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
    await dictateInto(box, 'Fix the bug', [8, 8])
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

    // Cancel gives it back too, with the caret where it was (spaces alone keep the microphone).
    fireEvent.change(box, { target: { value: '    ' } })
    box.setSelectionRange(3, 3)
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    await screen.findByRole('group', { name: 'Recording' })
    box.blur()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel recording' }))
    await waitFor(() => expect(document.activeElement).toBe(box))
    expect([box.selectionStart, box.selectionEnd]).toEqual([3, 3])
    expect(box).toHaveValue('    ')
  })

  it('leaves the focus in a sheet or dialog that opened while the words were on their way', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    let finish!: (text: string) => void
    const transcribe = vi.fn(() => new Promise<string>((resolve) => { finish = resolve }))
    vi.spyOn(session.speech, 'startRecording').mockImplementation(() => ({ add: () => undefined, bytes: 0, finish: transcribe, cancel: () => undefined }))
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
    vi.spyOn(session.speech, 'startRecording').mockImplementation(() => ({ add: () => undefined, bytes: 0, finish: transcribe, cancel: () => undefined }))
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

describe('dictation only ever uses a computer', () => {
  beforeEach(() => {
    // The phone's own recognizer must never be used: a test fails if anything reaches for it.
    const refuse = vi.fn(() => { throw new Error('the phone recognizer was used') })
    vi.stubGlobal('webkitSpeechRecognition', refuse)
    vi.stubGlobal('SpeechRecognition', refuse)
  })

  it('keeps a newer start waiting for the microphone when an older one, cut off by hiding the app, is answered', async () => {
    const speech = new FakeComputerSpeech()
    speech.selections.dictation = { source: 'local', modelId: 'parakeet-tdt-110m', label: 'Parakeet TDT 110M' }
    const answers: Array<() => void> = []
    getUserMedia.mockImplementation(() => new Promise((resolve) => answers.push(() => resolve({ getTracks: () => [{ stop: trackStop }] }))))
    const { result } = renderHook(() => useDictation({ speech, disabled: false, onTranscript: vi.fn() }))
    act(() => result.current.start())
    await waitFor(() => expect(answers).toHaveLength(1))
    see('hidden')
    see('visible')
    expect(result.current.recordingPending).toBe(false)
    act(() => result.current.start())
    await waitFor(() => expect(answers).toHaveLength(2))
    await act(async () => answers[0]!())
    // The older answer is no one's now: the newer start still waits, and a second tap starts nothing.
    expect(result.current.recordingPending).toBe(true)
    expect(result.current.isRecording).toBe(false)
    await act(async () => answers[1]!())
    expect(result.current.isRecording).toBe(true)
    expect(result.current.recordingPending).toBe(false)
  })

  it('is ready again at once when a start waiting for the microphone is discarded, and records nothing once it answers', async () => {
    const speech = new FakeComputerSpeech()
    speech.selections.dictation = { source: 'local', modelId: 'parakeet-tdt-110m', label: 'Parakeet TDT 110M' }
    let answer!: () => void
    getUserMedia.mockImplementation(() => new Promise((resolve) => { answer = () => resolve({ getTracks: () => [{ stop: trackStop }] }) }))
    const { result } = renderHook(() => useDictation({ speech, disabled: false, onTranscript: vi.fn() }))
    act(() => result.current.start())
    await waitFor(() => expect(answer).toBeTypeOf('function'))
    expect(result.current.recordingPending).toBe(true)
    act(() => result.current.discard())
    expect(result.current.recordingPending).toBe(false)
    await act(async () => answer())
    expect(result.current.isRecording).toBe(false)
  })

  it('says no computer is available, and records nothing, when there is no computer speech', () => {
    const { result } = renderHook(() => useDictation({ disabled: false, onTranscript: vi.fn() }))
    act(() => result.current.start())
    expect(result.current.error).toBe(NO_COMPUTER_MESSAGE)
    expect(result.current.canResend).toBe(false)
    expect(getUserMedia).not.toHaveBeenCalled()
  })

  it('says the computer cannot dictate when it refuses while picking the first model, without recording', async () => {
    vi.spyOn(FakeComputerSpeech.prototype, 'choose').mockRejectedValue(new SpeechError('no_host', 'No computer runs speech right now.'))
    await open()
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(CANNOT_DICTATE_MESSAGE)
    expect(screen.queryByRole('dialog', { name: 'Choose a dictation model' })).not.toBeInTheDocument()
    expect(getUserMedia).not.toHaveBeenCalled()
  })

  it('clears the download line when the computer stops speech mid-download, and says so', async () => {
    const session = await open()
    session.speech.providers.dictation.length = 0
    let refuse!: (error: unknown) => void
    vi.spyOn(session.speech, 'download').mockImplementationOnce(() => new Promise((_resolve, reject) => { refuse = reject }))
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    expect(await screen.findByText(/Downloading Parakeet TDT 110M on the computer$/)).toBeInTheDocument()
    act(() => refuse(new SpeechError('no_host', 'No computer runs speech right now.')))
    expect(await screen.findByRole('alert')).toHaveTextContent(CANNOT_DICTATE_MESSAGE)
    expect(screen.queryByText(/Downloading Parakeet/)).not.toBeInTheDocument()
    expect(getUserMedia).not.toHaveBeenCalled()
  })

  it('keeps nothing of a dictation the computer stopped because whose device this is changed: no Retry, no words', async () => {
    const stopped = 'This recording was stopped, because whose device this is has changed. Say it again.'
    const session = await open()
    session.speech.selections.dictation = { source: 'local', modelId: 'parakeet-tdt-110m', label: 'Parakeet TDT 110M' }
    vi.spyOn(session.speech, 'startRecording').mockImplementationOnce((_type, onWords) => {
      let bytes = 0
      return {
        add: (chunk: Uint8Array) => {
          bytes += chunk.length
          onWords({ settled: 'Words from before', open: '' })
        },
        get bytes() { return bytes },
        finish: async () => { throw new SpeechError('failed', stopped, true) },
        cancel: () => undefined,
      }
    })
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    expect(await screen.findByRole('group', { name: 'Recording' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(stopped)
    expect(alert).not.toHaveTextContent('The recording is kept.')
    expect(within(alert).queryByRole('button', { name: 'Send the recording again' })).not.toBeInTheDocument()
    expect(box).toHaveValue('')
  })

  it('keeps the recording when the model chooser is closed and the computer then refuses a new start', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'local', modelId: 'parakeet-tdt-110m', label: 'Parakeet TDT 110M' }
    const original = session.speech.startRecording.bind(session.speech)
    vi.spyOn(session.speech, 'startRecording').mockImplementationOnce(() => {
      const upload = original('audio/webm', () => undefined)
      return { add: upload.add.bind(upload), get bytes() { return upload.bytes }, finish: async () => { throw new SpeechError('no_model', 'No dictation model is chosen on this computer yet.') }, cancel: () => undefined }
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    expect(await screen.findByRole('group', { name: 'Recording' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    const chooser = await screen.findByRole('dialog', { name: 'Choose a dictation model' })
    fireEvent.click(within(chooser).getAllByRole('button', { name: /close|cancel/i })[0]!)
    expect(await screen.findByRole('alert')).toHaveTextContent('The recording is kept.')
    vi.spyOn(session.speech, 'options').mockRejectedValueOnce(new SpeechError('no_host', 'No computer runs speech right now.'))
    fireEvent.click(screen.getByRole('button', { name: 'Voice input' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(`${CANNOT_DICTATE_MESSAGE} The recording is kept.`))
    expect(within(screen.getByRole('alert')).getByRole('button', { name: 'Send the recording again' })).toBeInTheDocument()
  })

  it('a model choice saved after its chooser closed does not transcribe the kept recording', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'local', modelId: 'parakeet-tdt-110m', label: 'Parakeet TDT 110M' }
    const original = session.speech.startRecording.bind(session.speech)
    vi.spyOn(session.speech, 'startRecording').mockImplementationOnce(() => {
      const upload = original('audio/webm', () => undefined)
      return { add: upload.add.bind(upload), get bytes() { return upload.bytes }, finish: async () => { asks += 1; throw new SpeechError('no_model', 'No dictation model is chosen on this computer yet.') }, cancel: () => undefined }
    })
    let asks = 0
    let save!: () => void
    const choose = session.speech.choose.bind(session.speech)
    vi.spyOn(session.speech, 'choose').mockImplementationOnce((kind, choice) => new Promise((resolve) => { save = () => resolve(choose(kind, choice)) }))
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    expect(await screen.findByRole('group', { name: 'Recording' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    const sheet = await screen.findByRole('dialog', { name: 'Choose a dictation model' })
    fireEvent.click((await within(sheet).findAllByRole('radio'))[0]!)
    fireEvent.click(within(sheet).getByRole('button', { name: /^Use model/ }))
    await waitFor(() => expect(session.speech.choose).toHaveBeenCalled())
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The recording is kept.')
    await act(async () => { save() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
    // The old upload was not sent for text again.
    expect(asks).toBe(1)
    expect(session.speech.recordings).toEqual([])
    expect(screen.getByLabelText('Message')).toHaveValue('')
    expect(within(screen.getByRole('alert')).getByRole('button', { name: 'Send the recording again' })).toBeInTheDocument()
  })

  it('keeps Retry when a new start opens the chooser and it is closed, and Cancel during a resend lets the recording go', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'local', modelId: 'parakeet-tdt-110m', label: 'Parakeet TDT 110M' }
    const original = session.speech.startRecording.bind(session.speech)
    let finish = async (): Promise<string> => { throw new SpeechError('no_model', 'No dictation model is chosen on this computer yet.') }
    vi.spyOn(session.speech, 'startRecording').mockImplementationOnce(() => {
      const upload = original('audio/webm', () => undefined)
      return { add: upload.add.bind(upload), get bytes() { return upload.bytes }, finish: () => finish(), cancel }
    })
    const cancel = vi.fn()
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    expect(await screen.findByRole('group', { name: 'Recording' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Choose a dictation model' })).getByRole('button', { name: 'Close' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The recording is kept.')
    // A new start finds no model to pick and asks; closing that question shows the kept recording again.
    const options = session.speech.options.bind(session.speech)
    vi.spyOn(session.speech, 'options').mockImplementationOnce(async (kind) => ({ ...(await options(kind)), selection: null, providers: [], local: [] }))
    fireEvent.click(screen.getByRole('button', { name: 'Voice input' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Choose a dictation model' })).getByRole('button', { name: 'Close' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The recording is kept.')
    // Sending it again, then Cancel: the recording goes, and nothing is offered to send.
    finish = () => new Promise<string>((_resolve, reject) => { cancel.mockImplementation(() => reject(new DOMException('Aborted', 'AbortError'))) })
    fireEvent.click(within(alert).getByRole('button', { name: 'Send the recording again' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Stop transcribing' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop transcribing' })).not.toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Send the recording again' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Message')).toHaveValue('')
  })

  it('shows Retry again when the app is hidden while a resend asks for a model', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'local', modelId: 'parakeet-tdt-110m', label: 'Parakeet TDT 110M' }
    const original = session.speech.startRecording.bind(session.speech)
    const noModel = () => {
      const upload = original('audio/webm', () => undefined)
      return { add: upload.add.bind(upload), get bytes() { return upload.bytes }, finish: async () => { throw new SpeechError('no_model', 'No dictation model is chosen on this computer yet.') }, cancel: () => undefined }
    }
    vi.spyOn(session.speech, 'startRecording').mockImplementationOnce(noModel)
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    expect(await screen.findByRole('group', { name: 'Recording' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Choose a dictation model' })).getByRole('button', { name: 'Close' }))
    fireEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: 'Send the recording again' }))
    expect(await screen.findByRole('dialog', { name: 'Choose a dictation model' })).toBeInTheDocument()
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The recording is kept.')
    expect(within(alert).getByRole('button', { name: 'Send the recording again' })).toBeInTheDocument()
  })

  it('keeps the screen on while it records', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'local', modelId: 'parakeet-tdt-110m', label: 'Parakeet TDT 110M' }
    const release = vi.fn(async () => undefined)
    const request = vi.fn(async () => ({ release }))
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } })
    onTestFinished(() => { Reflect.deleteProperty(navigator, 'wakeLock') })
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    const done = await screen.findByRole('button', { name: 'Done, insert the text' })
    expect(request).toHaveBeenCalledWith('screen')
    expect(release).not.toHaveBeenCalled()
    fireEvent.click(done)
    await waitFor(() => expect(release).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(FAKE_TRANSCRIPT))
  })

  it('keeps a recording the computer failed to turn into text, and Retry sends it again', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'local', modelId: 'parakeet-tdt-110m', label: 'Parakeet TDT 110M' }
    const original = session.speech.startRecording.bind(session.speech)
    let tries = 0
    vi.spyOn(session.speech, 'startRecording').mockImplementationOnce((_type, onWords) => {
      const upload = original('audio/webm', onWords)
      const finish = async () => {
        if (tries++) return upload.finish()
        throw new SpeechError('unavailable', 'Speech is unavailable on this computer.')
      }
      return { add: upload.add, get bytes() { return upload.bytes }, finish, cancel: upload.cancel }
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
    expect(await screen.findByRole('group', { name: 'Recording' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Done, insert the text' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(`${CANNOT_DICTATE_MESSAGE} The recording is kept.`)
    expect(screen.getByLabelText('Message')).toHaveValue('')
    // A new recording whose microphone fails to open leaves the kept one in place.
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error('missing'), { name: 'NotFoundError' }))
    fireEvent.click(screen.getByRole('button', { name: 'Voice input' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('No microphone was found.')
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Send the recording again' }))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(FAKE_TRANSCRIPT))
    // The same audio went again; Retry did not open the microphone.
    expect(session.speech.recordings).toEqual([2500])
    expect(getUserMedia).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each([
    ['puts its text in the place of the words heard before', '', `Fix ${FAKE_TRANSCRIPT} now`],
    ['adds its text when the message was changed meanwhile', ' please', `Fix the logging now please ${FAKE_TRANSCRIPT}`],
  ])('keeps the words heard of a recording that failed, and Retry %s', async (_name, typed, result) => {
    const session = await open()
    session.speech.selections.dictation = { source: 'local', modelId: 'parakeet-tdt-110m', label: 'Parakeet TDT 110M' }
    const original = session.speech.startRecording.bind(session.speech)
    let tries = 0
    let hear!: () => void
    vi.spyOn(session.speech, 'startRecording').mockImplementationOnce((_type, onWords) => {
      const upload = original('audio/webm', onWords)
      hear = () => onWords({ settled: 'the', open: ' logging' })
      return { add: upload.add, get bytes() { return upload.bytes }, cancel: upload.cancel, finish: () => (tries++ ? upload.finish() : Promise.reject(new NetError('peer_offline'))) }
    })
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    await dictateInto(box, 'Fix now', [4, 4])
    const done = await screen.findByRole('button', { name: 'Done, insert the text' })
    act(() => hear())
    fireEvent.click(done)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The recording is kept.')
    expect(box).toHaveValue('Fix the logging now')
    if (typed) fireEvent.change(box, { target: { value: `${box.value}${typed}` } })
    fireEvent.click(within(alert).getByRole('button', { name: 'Send the recording again' }))
    await waitFor(() => expect(box).toHaveValue(result))
  })

  describe('when the phone changes hands', () => {
    /** A recording whose link fails once the words were heard; `finish` says how its text comes, first try. */
    async function heardThenFailed(session: FakeSession, finish: () => Promise<string> = () => Promise.reject(new NetError('peer_offline'))) {
      session.speech.selections.dictation = { source: 'local', modelId: 'parakeet-tdt-110m', label: 'Parakeet TDT 110M' }
      const original = session.speech.startRecording.bind(session.speech)
      let hear!: () => void
      vi.spyOn(session.speech, 'startRecording').mockImplementationOnce((_type, onWords) => {
        const upload = original('audio/webm', onWords)
        hear = () => onWords({ settled: 'the', open: ' logging' })
        return { add: upload.add, get bytes() { return upload.bytes }, cancel: upload.cancel, finish }
      })
      fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
      const done = await screen.findByRole('button', { name: 'Done, insert the text' })
      act(() => hear())
      fireEvent.click(done)
    }
    const box = () => screen.getByLabelText<HTMLTextAreaElement>('Message')

    it('takes the words heard of a failed recording, and its Retry, out of the box', async () => {
      const session = await open()
      await heardThenFailed(session)
      const alert = await screen.findByRole('alert')
      expect(within(alert).getByRole('button', { name: 'Send the recording again' })).toBeInTheDocument()
      expect(box()).toHaveValue('the logging')
      act(() => handOverComposers('node-studio', []))
      expect(box()).toHaveValue('')
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Send the recording again' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Retry microphone' })).not.toBeInTheDocument()
    })

    it('keeps the words heard, and their Retry, when another computer\'s phone changed hands', async () => {
      const session = await open()
      await heardThenFailed(session)
      await screen.findByRole('alert')
      act(() => handOverComposers('node-attic', []))
      expect(box()).toHaveValue('the logging')
      expect(within(screen.getByRole('alert')).getByRole('button', { name: 'Send the recording again' })).toBeInTheDocument()
    })

    it('brings no Retry back through a model chooser that was open for the recording', async () => {
      const session = await open()
      session.speech.selections.dictation = { source: 'local', modelId: 'parakeet-tdt-110m', label: 'Parakeet TDT 110M' }
      const original = session.speech.startRecording.bind(session.speech)
      vi.spyOn(session.speech, 'startRecording').mockImplementationOnce(() => {
        const upload = original('audio/webm', () => undefined)
        return { add: upload.add.bind(upload), get bytes() { return upload.bytes }, finish: async () => { throw new SpeechError('no_model', 'No dictation model is chosen on this computer yet.') }, cancel: () => undefined }
      })
      fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Done, insert the text' }))
      await screen.findByRole('dialog', { name: 'Choose a dictation model' })
      act(() => handOverComposers('node-studio', []))
      const left = screen.queryByRole('dialog', { name: 'Choose a dictation model' })
      if (left) fireEvent.click(within(left).getAllByRole('button', { name: /close|cancel/i })[0]!)
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Send the recording again' })).not.toBeInTheDocument()
    })

    it('stops a first-use model download, so nothing records for the next person', async () => {
      const session = await open()
      session.speech.providers.dictation.length = 0
      fireEvent.click(await screen.findByRole('button', { name: 'Voice input' }))
      await screen.findByText(/Downloading Parakeet TDT 110M on the computer$/)
      act(() => handOverComposers('node-studio', []))
      await waitFor(() => expect(screen.queryByText(/Downloading Parakeet/)).not.toBeInTheDocument())
      await act(() => new Promise((resolve) => setTimeout(resolve, 300)))
      expect(screen.queryByRole('group', { name: 'Recording' })).not.toBeInTheDocument()
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(getUserMedia).not.toHaveBeenCalled()
    })

    it('takes them out once the owner edited them too', async () => {
      const session = await open()
      await heardThenFailed(session)
      await screen.findByRole('alert')
      fireEvent.change(box(), { target: { value: 'the logging, and the tests' } })
      act(() => handOverComposers('node-studio', []))
      expect(box()).toHaveValue('')
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it('puts in nothing of a recording whose text comes after, and keeps what the next person typed', async () => {
      const session = await open()
      let land!: () => void
      await heardThenFailed(session, () => new Promise((resolve) => { land = () => resolve(FAKE_TRANSCRIPT) }))
      await waitFor(() => expect(land).toBeTypeOf('function'))
      act(() => handOverComposers('node-studio', []))
      fireEvent.change(box(), { target: { value: 'The guest’s own words' } })
      await act(async () => land())
      expect(box()).toHaveValue('The guest’s own words')
    })
  })

  /** A failure after words were heard, dictating over `login` in "Fix the login bug". */
  async function failOverSelection() {
    const session = await open()
    session.speech.selections.dictation = { source: 'local', modelId: 'parakeet-tdt-110m', label: 'Parakeet TDT 110M' }
    const original = session.speech.startRecording.bind(session.speech)
    let tries = 0
    let hear!: () => void
    vi.spyOn(session.speech, 'startRecording').mockImplementationOnce((_type, onWords) => {
      const upload = original('audio/webm', onWords)
      hear = () => onWords({ settled: 'the', open: ' logging' })
      return { add: upload.add, get bytes() { return upload.bytes }, cancel: upload.cancel, finish: () => (tries++ ? upload.finish() : Promise.reject(new NetError('peer_offline'))) }
    })
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    await dictateInto(box, 'Fix the login bug', [8, 13])
    const done = await screen.findByRole('button', { name: 'Done, insert the text' })
    act(() => hear())
    fireEvent.click(done)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The recording is kept.')
    return { box, alert, session, original }
  }

  it('never puts the words heard of a failed recording over the selection: they go after it, and it stays selected', async () => {
    const { box, alert } = await failOverSelection()
    expect(box).toHaveValue('Fix the login the logging bug')
    await waitFor(() => expect(document.activeElement).toBe(box))
    expect([box.selectionStart, box.selectionEnd]).toEqual([8, 13])
    // Dismissed, the words typed are all still there.
    fireEvent.click(within(alert).getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(box).toHaveValue('Fix the login the logging bug')
  })

  it('sends a failed recording over a selection again: its text takes the selection’s place, once', async () => {
    const { box, alert } = await failOverSelection()
    fireEvent.click(within(alert).getByRole('button', { name: 'Send the recording again' }))
    await waitFor(() => expect(box).toHaveValue(`Fix the ${FAKE_TRANSCRIPT} bug`))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  /**
   * "Lunch at noon" with `selection` picked, and a recording that hears "the logging": the first two tries fail, the
   * third gives the text. `heardAgain` false: the second try hears nothing new and fails a moment later.
   */
  async function failTwice(selection: [number, number], heardAgain = true) {
    const session = await open()
    session.speech.selections.dictation = { source: 'local', modelId: 'parakeet-tdt-110m', label: 'Parakeet TDT 110M' }
    const original = session.speech.startRecording.bind(session.speech)
    let tries = 0
    vi.spyOn(session.speech, 'startRecording').mockImplementationOnce((_type, onWords) => {
      const upload = original('audio/webm', onWords)
      return {
        add: upload.add, get bytes() { return upload.bytes }, cancel: upload.cancel,
        finish: () => {
          const attempt = tries++
          if (attempt >= 2) return upload.finish()
          if (attempt === 1 && !heardAgain) return new Promise<string>((_resolve, reject) => setTimeout(() => reject(new NetError('peer_offline')), 20))
          onWords({ settled: 'the', open: ' logging' })
          return Promise.reject(new NetError('peer_offline'))
        },
      }
    })
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    await dictateInto(box, 'Lunch at noon', selection)
    fireEvent.click(await screen.findByRole('button', { name: 'Done, insert the text' }))
    const first = await screen.findByRole('alert')
    fireEvent.click(within(first).getByRole('button', { name: 'Send the recording again' }))
    await waitFor(() => expect(tries).toBe(2))
    const second = await screen.findByRole('alert')
    expect(second).toHaveTextContent('The recording is kept.')
    return { box, alert: second }
  }

  it.each([
    ['over a selection', [9, 13] as [number, number], true, [9, 13], `Lunch at ${FAKE_TRANSCRIPT}`],
    ['at the caret', [13, 13] as [number, number], true, [25, 25], `Lunch at noon ${FAKE_TRANSCRIPT}`],
    ['over a selection, hearing nothing new', [9, 13] as [number, number], false, [9, 13], `Lunch at ${FAKE_TRANSCRIPT}`],
    ['at the caret, hearing nothing new', [13, 13] as [number, number], false, [25, 25], `Lunch at noon ${FAKE_TRANSCRIPT}`],
  ])('shows the words heard once when Retry fails again %s, and the text then takes their place once', async (_name, selection, heardAgain, after, result) => {
    const { box, alert } = await failTwice(selection, heardAgain)
    // The words heard show once; "noon" and its selection stay (or the caret after the words), so typing never takes
    // the words heard along with it.
    expect(box).toHaveValue('Lunch at noon the logging')
    await waitFor(() => expect(document.activeElement).toBe(box))
    await waitFor(() => expect([box.selectionStart, box.selectionEnd]).toEqual(after))
    fireEvent.click(within(alert).getByRole('button', { name: 'Send the recording again' }))
    await waitFor(() => expect(box).toHaveValue(result))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps the words typed, and the words heard once, when a failed Retry is dismissed', async () => {
    const { box, alert } = await failTwice([9, 13])
    fireEvent.click(within(alert).getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(box).toHaveValue('Lunch at noon the logging')
  })

  it('lets a dismissed failure’s words go: a later recording that fails and is sent again lands at the caret', async () => {
    const { box, alert, session, original } = await failOverSelection()
    fireEvent.click(within(alert).getByRole('button', { name: 'Dismiss' }))
    expect(box).toHaveValue('Fix the login the logging bug')
    // Another recording, from the end, that fails with no words heard; it is kept for Retry.
    let tries = 0
    vi.spyOn(session.speech, 'startRecording').mockImplementationOnce((_type, onWords) => {
      const upload = original('audio/webm', onWords)
      return { add: upload.add, get bytes() { return upload.bytes }, cancel: upload.cancel, finish: () => (tries++ ? upload.finish() : Promise.reject(new NetError('peer_offline'))) }
    })
    box.focus()
    box.setSelectionRange(box.value.length, box.value.length)
    fireEvent.click(screen.getByRole('button', { name: 'Voice input' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Done, insert the text' }))
    const again = await screen.findByRole('alert')
    expect(again).toHaveTextContent('The recording is kept.')
    expect(box).toHaveValue('Fix the login the logging bug')
    fireEvent.click(within(again).getByRole('button', { name: 'Send the recording again' }))
    await waitFor(() => expect(box).toHaveValue(`Fix the login the logging bug ${FAKE_TRANSCRIPT}`))
  })

  it('lets a failure over a selection go with the box when the phone changes hands: the next person’s dictation never touches it', async () => {
    const { box, session, original } = await failOverSelection()
    expect(box).toHaveValue('Fix the login the logging bug')
    act(() => handOverComposers('node-studio', []))
    // The last person's words, the words heard after their selection, and their Retry are gone.
    expect(box).toHaveValue('')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    // The next person writes the same words and dictates at their end; the recording fails with nothing heard and is
    // sent again: its text goes at the end, never over the last person's range.
    fireEvent.change(box, { target: { value: 'Fix the login the logging bug' } })
    let tries = 0
    vi.spyOn(session.speech, 'startRecording').mockImplementationOnce((_type, onWords) => {
      const upload = original('audio/webm', onWords)
      return { add: upload.add, get bytes() { return upload.bytes }, cancel: upload.cancel, finish: () => (tries++ ? upload.finish() : Promise.reject(new NetError('peer_offline'))) }
    })
    box.focus()
    box.setSelectionRange(box.value.length, box.value.length)
    fireEvent.click(screen.getByRole('button', { name: 'Voice input' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Done, insert the text' }))
    const alert = await screen.findByRole('alert')
    expect(box).toHaveValue('Fix the login the logging bug')
    fireEvent.click(within(alert).getByRole('button', { name: 'Send the recording again' }))
    await waitFor(() => expect(box).toHaveValue(`Fix the login the logging bug ${FAKE_TRANSCRIPT}`))
  })

  it('puts a new recording after a dismissed failure at the caret', async () => {
    const { box, alert } = await failOverSelection()
    fireEvent.click(within(alert).getByRole('button', { name: 'Dismiss' }))
    box.focus()
    box.setSelectionRange(box.value.length, box.value.length)
    fireEvent.click(screen.getByRole('button', { name: 'Voice input' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Done, insert the text' }))
    await waitFor(() => expect(box).toHaveValue(`Fix the login the logging bug ${FAKE_TRANSCRIPT}`))
  })

  it('leaves a selection and its words as they were when dictation over it is cancelled', async () => {
    const session = await open()
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    await dictateInto(box, 'Fix the login bug', [8, 13])
    await screen.findByRole('group', { name: 'Recording' })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel recording' }))
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Recording' })).not.toBeInTheDocument())
    expect(box).toHaveValue('Fix the login bug')
    await waitFor(() => expect(document.activeElement).toBe(box))
    expect([box.selectionStart, box.selectionEnd]).toEqual([8, 13])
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

  it('goes on reading when the app is hidden on a phone that keeps it going, controlled from the notification', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    const phone = backgroundPhone()
    const session = await open()
    session.speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'GPT-4o mini TTS' }
    const replies = (await screen.findAllByTestId('chat-item')).filter((item) => item.dataset.role === 'assistant')
    fireEvent.click(within(replies[0]).getByRole('button', { name: 'Read aloud' }))
    await waitFor(() => expect(phone.label()).toBe('Playing'))

    see('hidden')
    expect(readAloud.get().status).toBe('playing')
    phone.press('pause')
    expect(phone.label()).toBe('Paused')
    phone.press('resume')
    await waitFor(() => expect(phone.label()).toBe('Playing'))
    phone.press('stop')
    expect(readAloud.get().status).toBe('idle')
    expect(phone.label()).toBeNull()
    see('visible')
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
    await waitFor(() => expect(readOut(session.speech)).toEqual([expect.stringContaining(`Here is the plan for "${FAKE_TRANSCRIPT}"`)]), { timeout: 8000 })
    expect(play).toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'End voice chat' }))
    expect(await screen.findByLabelText('Message')).toBeInTheDocument()
    expect(trackStop).toHaveBeenCalled()
  }, 20_000)

  it.each([
    ['a thread', thread('t-voice-chat')],
    ['a bot chat', [{ name: 'home' as const }, { name: 'bot' as const, nodeId: 'node-studio', botId: 'bot-inbox' }]],
  ])('leaves chat-only text of a reply out of voice chat in %s, and Read aloud still reads it', async (where, routes) => {
    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
      queueMicrotask(() => this.dispatchEvent(new Event('ended')))
    })
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    window.history.replaceState(null, '', '/?chatOnly')
    onTestFinished(() => window.history.replaceState(null, '', '/'))
    micLevel = 0
    const { connection } = renderApp({ signedIn: true, routes })
    await screen.findByLabelText('Message')
    await waitFor(() => expect((connection as FakeMousseConnection).lastSession).toBeTruthy())
    const session = (connection as FakeMousseConnection).lastSession as FakeSession
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    session.speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'OpenAI · GPT-4o mini TTS' }
    fireEvent.click(await screen.findByRole('button', { name: 'Voice chat' }))
    expect(await screen.findByText('Voice chat: Listening')).toBeInTheDocument()
    micLevel = 0.5
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send now' })).toBeEnabled())
    micLevel = 0

    // The whole draft shows as normal text, with no fence line, while only the words before it are said.
    const closing = await screen.findByText('Thanks, and see you then.', undefined, { timeout: 8000 })
    expect(closing.closest('pre')).toBeNull()
    expect(document.body.textContent).not.toMatch(/chat-only|```/)
    await screen.findByText('Voice chat: Listening', undefined, { timeout: 8000 })
    expect(readOut(session.speech).join(' ')).toBe('I’ve put the email in chat. Want me to send it?')
    // What voice chat sends carries the voice tag, in a bot chat as in a thread.
    if (where === 'a bot chat') expect(session.bots.sent.at(-1)).toMatchObject({ spoken: true })
    else expect(session.sent.at(-1)).toMatchObject({ options: { spoken: true } })
    // Its recordings ask to be marked as voice chat's; the computer's own options decide whether they are.
    expect(session.speech.recordingOptions.length).toBeGreaterThan(0)
    expect(session.speech.recordingOptions.every((options) => options.voice === true)).toBe(true)

    // Read aloud is asked for that message, so it reads all of it.
    fireEvent.click(screen.getByRole('button', { name: 'End voice chat' }))
    await screen.findByLabelText('Message')
    session.speech.spoken.length = 0
    const row = closing.closest<HTMLElement>('[data-testid="chat-item"], [data-message-id]')!
    fireEvent.click(within(row).getByRole('button', { name: 'Read aloud' }))
    await waitFor(() => expect(session.speech.spoken.join(' ')).toMatch(/^I’ve put the email in chat\.[^`]*Hi Sam,[^`]*see you then\.$/))
  }, 20_000)

  it.each([
    ['a thread', thread('t-voice-chat'), (session: FakeSession) => session.prepared, 't-voice-chat'],
    ['a bot chat', [{ name: 'home' as const }, { name: 'bot' as const, nodeId: 'node-studio', botId: 'bot-inbox' }], (session: FakeSession) => session.bots.prepared, 'bot-inbox'],
  ])('gets the agent of %s ready when voice chat opens, and not again until a reply is over', async (_, routes, preparedOf, id) => {
    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
      queueMicrotask(() => this.dispatchEvent(new Event('ended')))
    })
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    micLevel = 0
    const { connection } = renderApp({ signedIn: true, routes })
    await screen.findByLabelText('Message', undefined, { timeout: 8000 })
    await waitFor(() => expect((connection as FakeMousseConnection).lastSession).toBeTruthy())
    const session = (connection as FakeMousseConnection).lastSession as FakeSession
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    session.speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'OpenAI · GPT-4o mini TTS' }
    expect(preparedOf(session)).toEqual([])
    fireEvent.click(await screen.findByRole('button', { name: 'Voice chat' }))
    expect(await screen.findByText('Voice chat: Listening')).toBeInTheDocument()
    expect(preparedOf(session)).toEqual([id])
    micLevel = 0.5
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send now' })).toBeEnabled())
    micLevel = 0
    // Sent, and the reply on its way: nothing more yet.
    await waitFor(() => expect(session.speech.spoken.length).toBeGreaterThan(0), { timeout: 8000 })
    expect(preparedOf(session)).toEqual([id])
    // Read to its end: voice chat listens again, with the agent got ready for the next words.
    await waitFor(() => expect(preparedOf(session)).toEqual([id, id]), { timeout: 8000 })
    expect(screen.getByText('Voice chat: Listening')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'End voice chat' }))
    await screen.findByLabelText('Message')
    expect(preparedOf(session)).toEqual([id, id])
  }, 20_000)

  it.each([
    ['a thread', thread('t-voice-chat'), (session: FakeSession) => session.heardNotes],
    ['a bot chat', [{ name: 'home' as const }, { name: 'bot' as const, nodeId: 'node-studio', botId: 'bot-inbox' }], (session: FakeSession) => session.bots.heardNotes],
  ])('tells the computer what was not heard of a reply stopped in %s, and shows nothing of it', async (_, routes, notesOf) => {
    vi.stubGlobal('AudioContext', FakeAudioContext)
    // The voice starts, and nothing of it comes out before the tap.
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    micLevel = 0
    const { connection } = renderApp({ signedIn: true, routes })
    await screen.findByLabelText('Message')
    await waitFor(() => expect((connection as FakeMousseConnection).lastSession).toBeTruthy())
    const session = (connection as FakeMousseConnection).lastSession as FakeSession
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    session.speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'OpenAI · GPT-4o mini TTS' }
    fireEvent.click(await screen.findByRole('button', { name: 'Voice chat' }))
    expect(await screen.findByText('Voice chat: Listening')).toBeInTheDocument()
    micLevel = 0.5
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send now' })).toBeEnabled())
    micLevel = 0

    fireEvent.click(await screen.findByRole('button', { name: 'Speaking. Tap to stop the voice' }, { timeout: 8000 }))
    await waitFor(() => expect(notesOf(session)).toHaveLength(1))
    const [note] = notesOf(session)
    expect(note).toMatchObject('threadId' in note! ? { threadId: 't-voice-chat' } : { botId: 'bot-inbox' })
    expect(note!.parts).toEqual([expect.objectContaining({ missed: expect.stringMatching(/\w/) })])
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'End voice chat' }))
    await screen.findByLabelText('Message')
    expect(notesOf(session)).toHaveLength(1)
  }, 20_000)

  it('loses no words when the connection drops while they wait for the note, also where they would steer the reply', async () => {
    withoutCues()
    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    micLevel = 0
    setSendModeWhileReplying('steer')
    const { connection } = renderApp({ signedIn: true, tickMs: 400, routes: thread('t-voice-chat') })
    const fake = connection as FakeMousseConnection
    await screen.findByLabelText('Message')
    await waitFor(() => expect(fake.lastSession).toBeTruthy())
    const session = fake.lastSession as FakeSession
    // The computer never answers the note.
    session.noteHeard = vi.fn(() => new Promise<void>(() => undefined))
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    session.speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'OpenAI · GPT-4o mini TTS' }
    fireEvent.click(await screen.findByRole('button', { name: 'Voice chat' }))
    await screen.findByText('Voice chat: Listening')
    const speak = async () => {
      micLevel = 0.5
      await waitFor(() => expect(screen.getByRole('button', { name: 'Send now' })).toBeEnabled())
      micLevel = 0
    }
    await speak()
    await screen.findByRole('button', { name: 'Speaking. Tap to stop the voice' }, { timeout: 8000 })
    // Over the reply, which is still being written, and not words of it: those would be its echo.
    const words = 'And who brings the boxes?'
    const { startRecording } = FakeComputerSpeech.prototype
    vi.spyOn(session.speech, 'startRecording').mockImplementation(() => {
      const upload = startRecording.call(session.speech, 'audio/webm', () => undefined)
      return Object.assign(upload, { finish: async () => words })
    })
    await speak()
    await waitFor(() => expect(session.noteHeard).toHaveBeenCalledOnce(), { timeout: 4000 })
    const before = session.sent.length
    act(() => fake.goOffline('node-studio'))
    await new Promise((resolve) => setTimeout(resolve, 1800))
    expect(session.sent).toHaveLength(before)
    fake.comeBack('node-studio')
    await waitFor(() => expect(fake.lastSession!.sent.map((entry) => entry.text)).toEqual([words]), { timeout: 15_000 })
  }, 40_000)

  it('changes the speed the agent of the open thread asks for, for read aloud too, and tells it so', async () => {
    onTestFinished(() => {
      localStorage.removeItem('mousse.voice.values')
      resetVoicePrefs()
    })
    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    micLevel = 0
    const session = await open('t-voice-chat')
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    session.speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'OpenAI · GPT-4o mini TTS' }
    fireEvent.click(await screen.findByRole('button', { name: 'Voice chat' }))
    await screen.findByText('Voice chat: Listening')
    act(() => session.askVoice('another-thread', { askId: 'a1', set: { speed: 3 } }))
    act(() => session.askVoice('t-voice-chat', { askId: 'a2', set: { speed: 1.5 } }))
    await waitFor(() => expect(session.voiceAnswers).toEqual([{ threadId: 't-voice-chat', askId: 'a2', values: { speed: 1.5, processingCues: true, endOfTurnMs: 800 } }]))
    act(() => session.askVoice('t-voice-chat', { askId: 'a3', end: true }))
    await waitFor(() => expect(screen.queryByText('Voice chat: Listening')).not.toBeInTheDocument())
    act(() => readAloud.toggle(session.speech, 'm1', 'Read this.'))
    await waitFor(() => expect(readOutSpeeds(session.speech)).toEqual([1.5]))
  }, 20_000)

  it('puts words back in the message box when their steer does not get through, after what is written there', async () => {
    withoutCues()
    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    micLevel = 0
    setSendModeWhileReplying('steer')
    const session = await open('t-voice-chat', { tickMs: 400 })
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    session.speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'OpenAI · GPT-4o mini TTS' }
    const box = () => screen.getByLabelText<HTMLTextAreaElement>('Message')
    fireEvent.click(await screen.findByRole('button', { name: 'Voice chat' }))
    await screen.findByText('Voice chat: Listening')
    const speak = async (words: string) => {
      const { startRecording } = FakeComputerSpeech.prototype
      vi.spyOn(session.speech, 'startRecording').mockImplementation(() => Object.assign(startRecording.call(session.speech, 'audio/webm', () => undefined), { finish: async () => words }))
      micLevel = 0.5
      await waitFor(() => expect(screen.getByRole('button', { name: 'Send now' })).toBeEnabled())
      micLevel = 0
    }
    await speak('What is in the boxes?')
    await screen.findByRole('button', { name: 'Speaking. Tap to stop the voice' }, { timeout: 8000 })
    // The computer takes its time, and then refuses the steer.
    const lost: Array<() => void> = []
    const steer = vi.spyOn(session, 'steer').mockImplementation(() => new Promise((_, reject) => { lost.push(() => reject(new Error('The computer refused it.'))) }))
    await speak('And who brings them?')
    await waitFor(() => expect(steer).toHaveBeenCalledTimes(1), { timeout: 4000 })
    act(() => lost[0]!())
    expect(await screen.findByText('The message could not be sent.')).toBeInTheDocument()
    expect(loadDraft('node-studio.t-voice-chat')).toBe('And who brings them?')

    await speak('Please lock them again.')
    await waitFor(() => expect(steer).toHaveBeenCalledTimes(2), { timeout: 4000 })
    // This one fails with the message box back on screen and something typed in it.
    fireEvent.click(screen.getByRole('button', { name: 'End voice chat' }))
    expect(await screen.findByLabelText('Message')).toHaveValue('And who brings them?')
    fireEvent.change(box(), { target: { value: 'And who brings them? Today?' } })
    act(() => lost[1]!())
    await waitFor(() => expect(box()).toHaveValue('And who brings them? Today?\n\nPlease lock them again.'))
    // Never again by themselves.
    expect(steer).toHaveBeenCalledTimes(2)
    expect(session.sent.map((entry) => entry.text)).toEqual(['What is in the boxes?'])
  }, 40_000)

  it('puts no words back whose steer fails after the phone changed hands: they were the last person’s', async () => {
    withoutCues()
    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    micLevel = 0
    setSendModeWhileReplying('steer')
    const session = await open('t-voice-chat', { tickMs: 400 })
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    session.speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'OpenAI · GPT-4o mini TTS' }
    fireEvent.click(await screen.findByRole('button', { name: 'Voice chat' }))
    await screen.findByText('Voice chat: Listening')
    const speak = async (words: string) => {
      const { startRecording } = FakeComputerSpeech.prototype
      vi.spyOn(session.speech, 'startRecording').mockImplementation(() => Object.assign(startRecording.call(session.speech, 'audio/webm', () => undefined), { finish: async () => words }))
      micLevel = 0.5
      await waitFor(() => expect(screen.getByRole('button', { name: 'Send now' })).toBeEnabled())
      micLevel = 0
    }
    await speak('What is in the boxes?')
    await screen.findByRole('button', { name: 'Speaking. Tap to stop the voice' }, { timeout: 8000 })
    let lose!: () => void
    const steer = vi.spyOn(session, 'steer').mockImplementation(() => new Promise((_, reject) => { lose = () => reject(new Error('The computer refused it.')) }))
    await speak('And who brings them?')
    await waitFor(() => expect(steer).toHaveBeenCalledTimes(1), { timeout: 4000 })
    act(() => handOverComposers('node-studio', []))
    act(() => lose())
    expect(await screen.findByText('The message could not be sent.')).toBeInTheDocument()
    expect(loadDraft('node-studio.t-voice-chat')).toBe('')
    fireEvent.click(screen.getByRole('button', { name: 'End voice chat' }))
    expect(await screen.findByLabelText('Message')).toHaveValue('')
  }, 40_000)

  it.each([['none once the phone changed hands', true], ['they go for the same person', false]] as const)('words that wait for the note of what was heard: %s', async (_name, handedOver) => {
    withoutCues()
    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    micLevel = 0
    setSendModeWhileReplying('steer')
    // The owner's hand on whose the phone is: the access change the app hears when it is given to somebody else.
    const phone = FakeMousseConnection.prototype as { onComputerAccessChange?: unknown }
    let tell!: AccessListener
    phone.onComputerAccessChange = (listener: AccessListener) => { tell = listener; return () => undefined }
    onTestFinished(() => { delete phone.onComputerAccessChange })
    const session = await open('t-voice-chat', { tickMs: 400 })
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    session.speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'OpenAI · GPT-4o mini TTS' }
    fireEvent.click(await screen.findByRole('button', { name: 'Voice chat' }))
    await screen.findByText('Voice chat: Listening')
    const speak = async (words: string) => {
      const { startRecording } = FakeComputerSpeech.prototype
      vi.spyOn(session.speech, 'startRecording').mockImplementation(() => Object.assign(startRecording.call(session.speech, 'audio/webm', () => undefined), { finish: async () => words }))
      micLevel = 0.5
      await waitFor(() => expect(screen.getByRole('button', { name: 'Send now' })).toBeEnabled())
      micLevel = 0
    }
    await speak('What is in the boxes?')
    await screen.findByRole('button', { name: 'Speaking. Tap to stop the voice' }, { timeout: 15_000 })
    // The note of what was heard of the reply waits for the computer; the next words wait for it.
    let noted!: () => void
    session.noteHeard = vi.fn(() => new Promise<void>((resolve) => { noted = resolve }))
    // Any session's steer, the next person's too.
    const steer = vi.spyOn(FakeSession.prototype, 'steer').mockRejectedValue(new Error('The computer refused it.'))
    await speak('And who brings them?')
    await waitFor(() => expect(session.noteHeard).toHaveBeenCalledOnce(), { timeout: 4000 })
    expect(steer).not.toHaveBeenCalled()
    if (handedOver) await act(async () => {
      tell('node-studio', 'ended', { handedOver: true })
      tell('node-studio', 'available')
    })
    act(() => noted())
    if (!handedOver) {
      await waitFor(() => expect(steer).toHaveBeenCalledTimes(1), { timeout: 4000 })
      await waitFor(() => expect(loadDraft('node-studio.t-voice-chat')).toBe('And who brings them?'))
      return
    }
    // Voice chat ended with the access, and the words waiting in it were let go: they went nowhere.
    expect(await screen.findByRole('button', { name: 'Voice chat' }, { timeout: 4000 })).toBeInTheDocument()
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
    expect(steer).not.toHaveBeenCalled()
    expect(session.sent.map((entry) => entry.text)).toEqual(['What is in the boxes?'])
    expect(loadDraft('node-studio.t-voice-chat')).toBe('')
  }, 40_000)

  it('sends nothing of words still being turned into text when the phone changed hands', async () => {
    withoutCues()
    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    micLevel = 0
    setSendModeWhileReplying('steer')
    const phone = FakeMousseConnection.prototype as { onComputerAccessChange?: unknown }
    let tell!: AccessListener
    phone.onComputerAccessChange = (listener: AccessListener) => { tell = listener; return () => undefined }
    onTestFinished(() => { delete phone.onComputerAccessChange })
    const session = await open('t-voice-chat', { tickMs: 400 })
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    session.speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'OpenAI · GPT-4o mini TTS' }
    fireEvent.click(await screen.findByRole('button', { name: 'Voice chat' }))
    await screen.findByText('Voice chat: Listening')
    // The words come back as text only once the test says so.
    let words!: () => void
    const { startRecording } = FakeComputerSpeech.prototype
    const recording = vi.spyOn(session.speech, 'startRecording').mockImplementation(() => Object.assign(startRecording.call(session.speech, 'audio/webm', () => undefined), {
      finish: () => new Promise<string>((resolve) => { words = () => resolve('Read me the owner’s notes') }),
    }))
    const steer = vi.spyOn(FakeSession.prototype, 'steer')
    const send = vi.spyOn(FakeSession.prototype, 'send')
    micLevel = 0.5
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send now' })).toBeEnabled())
    micLevel = 0
    await waitFor(() => expect(words).toBeTypeOf('function'), { timeout: 4000 })
    expect(recording).toHaveBeenCalledOnce()
    await act(async () => {
      tell('node-studio', 'ended', { handedOver: true })
      tell('node-studio', 'available')
    })
    await act(async () => words())
    expect(await screen.findByRole('button', { name: 'Voice chat' }, { timeout: 4000 })).toBeInTheDocument()
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
    expect(steer).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    expect(loadDraft('node-studio.t-voice-chat')).toBe('')
  }, 40_000)

  it('says it when a bot’s computer refuses the words', async () => {
    vi.stubGlobal('AudioContext', FakeAudioContext)
    micLevel = 0
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-inbox' }] })
    await screen.findByLabelText('Message')
    await waitFor(() => expect((connection as FakeMousseConnection).lastSession).toBeTruthy())
    const session = (connection as FakeMousseConnection).lastSession as FakeSession
    vi.spyOn(session.bots, 'send').mockRejectedValue(new Error('The bot is paused.'))
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    session.speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'OpenAI · GPT-4o mini TTS' }
    fireEvent.click(await screen.findByRole('button', { name: 'Voice chat' }))
    await screen.findByText('Voice chat: Listening')
    micLevel = 0.5
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send now' })).toBeEnabled())
    micLevel = 0
    expect(await screen.findByText('The message could not be sent.', undefined, { timeout: 8000 })).toBeInTheDocument()
  }, 20_000)

  describe('words said as the computer goes out of reach', () => {
    const WORDS = 'What is in the boxes?'
    const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
    /** Voice chat in a thread or a bot chat, whose link goes just as the person stopped speaking. */
    async function said(routes: ReturnType<typeof thread>) {
      vi.stubGlobal('AudioContext', FakeAudioContext)
      withoutCues()
      vi.useFakeTimers({ shouldAdvanceTime: true })
      onTestFinished(() => { vi.useRealTimers() })
      micLevel = 0
      const { connection } = renderApp({ signedIn: true, routes })
      const fake = connection as FakeMousseConnection
      await screen.findByLabelText('Message')
      await waitFor(() => expect(fake.lastSession).toBeTruthy())
      const session = fake.lastSession as FakeSession
      session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
      session.speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'OpenAI · GPT-4o mini TTS' }
      const { startRecording } = FakeComputerSpeech.prototype
      vi.spyOn(session.speech, 'startRecording').mockImplementation(() => Object.assign(startRecording.call(session.speech, 'audio/webm', () => undefined), {
        finish: async () => { fake.goOffline('node-studio'); return WORDS },
      }))
      const taken: string[] = []
      const { send } = FakeSession.prototype
      vi.spyOn(FakeSession.prototype, 'send').mockImplementation(function (this: FakeSession, ...args) { taken.push(args[1]); return send.apply(this, args) })
      const { send: toBot } = FakeBots.prototype
      vi.spyOn(FakeBots.prototype, 'send').mockImplementation(function (this: FakeBots, ...args) { taken.push(args[1]); return toBot.apply(this, args) })
      fireEvent.click(await screen.findByRole('button', { name: 'Voice chat' }))
      await screen.findByText('Voice chat: Listening')
      micLevel = 0.5
      await waitFor(() => expect(screen.getByRole('button', { name: 'Send now' })).toBeEnabled())
      micLevel = 0
      await screen.findByText('Voice chat: Thinking…', undefined, { timeout: 4000 })
      return { fake, taken }
    }
    const WHERE = [
      ['a thread', thread('t-voice-chat')],
      ['a bot chat', [{ name: 'home' as const }, { name: 'bot' as const, nodeId: 'node-studio', botId: 'bot-inbox' }]],
    ] as const

    const phase = () => document.querySelector('.m-voice__live')?.textContent
    const shows = (words: string) => [...document.querySelectorAll('.m-toast__message')].some((entry) => entry.textContent?.includes(words))

    it.each(WHERE)('listens again within the time it took before in %s, says they wait, and sends them once when the link is back', async (_where, routes) => {
      const { fake, taken } = await said(routes as never)
      for (let at = 0; at < 65 && phase() !== 'Voice chat: Listening'; at++) await wait(1000)
      expect(phase()).toBe('Voice chat: Listening')
      expect(shows('Waiting to send')).toBe(true)
      for (const wrong of ['could not be sent', 'nothing to read aloud', 'No reply']) expect(shows(wrong)).toBe(false)
      // They stay in the chat, once, for as long as it takes.
      await wait(3 * 60_000)
      expect(phase()).toBe('Voice chat: Listening')
      expect(screen.getAllByText(WORDS)).toHaveLength(1)
      expect(taken).toEqual([])
      fake.comeBack('node-studio')
      await wait(120_000)
      expect(taken).toEqual([WORDS])
      expect(screen.queryByText(/could not be sent/)).toBeNull()
    }, 60_000)

    it.each(WHERE)('sends them once after voice chat ended while they waited in %s', async (_where, routes) => {
      const { fake, taken } = await said(routes as never)
      await wait(1000)
      fireEvent.click(screen.getByRole('button', { name: 'End voice chat' }))
      expect(await screen.findByLabelText('Message')).toHaveValue('')
      await wait(3 * 60_000)
      expect(screen.getAllByText(WORDS)).toHaveLength(1)
      expect(taken).toEqual([])
      fake.comeBack('node-studio')
      await wait(120_000)
      expect(taken).toEqual([WORDS])
      expect(screen.getByLabelText('Message')).toHaveValue('')
    }, 60_000)
  })

  it('goes on when the app is hidden on a phone that keeps it going, with Mute and End from outside, and ends otherwise', async () => {
    vi.stubGlobal('AudioContext', FakeAudioContext)
    micLevel = 0
    const phone = backgroundPhone()
    const session = await open('t-voice-chat')
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    session.speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'OpenAI · GPT-4o mini TTS' }
    fireEvent.click(await screen.findByRole('button', { name: 'Voice chat' }))
    await waitFor(() => expect(phone.label()).toBe('Listening'))

    see('hidden')
    expect(screen.getByText('Voice chat: Listening')).toBeInTheDocument()
    phone.press('mute')
    expect(phone.label()).toBe('Muted')
    phone.press('unmute')
    expect(phone.label()).toBe('Listening')
    phone.press('end')
    expect(phone.label()).toBeNull()
    expect(await screen.findByLabelText('Message')).toBeInTheDocument()
    expect(trackStop).toHaveBeenCalled()
    see('visible')

    resetBackgroundVoice()
    fireEvent.click(await screen.findByRole('button', { name: 'Voice chat' }))
    await screen.findByText('Voice chat: Listening')
    see('hidden')
    expect(await screen.findByLabelText('Message')).toBeInTheDocument()
    see('visible')
  })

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

  it('says that it ended after a long quiet, and starts again or gives the composer back', async () => {
    vi.stubGlobal('AudioContext', FakeAudioContext)
    const session = await open('t-voice-chat-quiet')
    session.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
    session.speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'OpenAI · GPT-4o mini TTS' }
    const quietFor = (ms: number) => {
      const real = Date.now.bind(Date)
      return vi.spyOn(Date, 'now').mockImplementation(() => real() + ms)
    }
    fireEvent.click(await screen.findByRole('button', { name: 'Voice chat' }))
    expect(await screen.findByText('Voice chat: Listening')).toBeInTheDocument()

    let clock = quietFor(10 * 60_000)
    fireEvent.click(await screen.findByRole('button', { name: 'Start again' }))
    clock.mockRestore()
    // It is a note, not a fault.
    expect(screen.queryByRole('alert')).toBeNull()
    expect(await screen.findByText('Voice chat: Listening')).toBeInTheDocument()

    clock = quietFor(20 * 60_000)
    expect((await screen.findAllByText('Voice chat ended after 10 minutes of quiet.')).length).toBeGreaterThan(0)
    clock.mockRestore()
    expect(screen.queryByRole('button', { name: 'End voice chat' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(await screen.findByRole('button', { name: 'Voice chat' })).toBeInTheDocument()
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
