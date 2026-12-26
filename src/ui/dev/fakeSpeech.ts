// A computer's speech models for the fake connection: the dev preview and UI tests use it to show
// the first-use chooser, model downloads, dictation and read aloud without a desktop.
import {
  SpeechError,
  type ComputerSpeech,
  type LocalModelState,
  type SpeechChoice,
  type SpeakOptions,
  type SpeechKind,
  type SpeechLocalModel,
  type SpeechOptions,
  type SpeechProviderModel,
  type SentWords,
  type SpeechRecording,
  type RecordingOptions,
  type SpeechSelection,
} from '../../connection/speech'
import { VoiceLearningError, type VoiceLearning, type VoiceLearningChange, type VoiceLearningOffer } from '../../connection/voiceLearning'

const PROVIDERS: Record<SpeechKind, SpeechProviderModel[]> = {
  dictation: [{ providerId: 'openai', providerLabel: 'OpenAI', modelId: 'gpt-4o-transcribe', label: 'GPT-4o Transcribe' }],
  readAloud: [{ providerId: 'openai', providerLabel: 'OpenAI', modelId: 'gpt-4o-mini-tts', label: 'GPT-4o mini TTS' }],
}

const LOCAL: Record<SpeechKind, Omit<SpeechLocalModel, 'state'>[]> = {
  dictation: [
    { id: 'moonshine-base', label: 'Moonshine Base', description: 'English, runs on this computer', parameters: '61M', license: 'MIT', homepage: 'https://huggingface.co/UsefulSensors/moonshine-base', bytes: 63_000_000 },
    { id: 'parakeet-tdt-110m', label: 'Parakeet TDT 110M', description: 'English with punctuation, runs on this computer', parameters: '110M', license: 'CC-BY-4.0', homepage: 'https://huggingface.co/nvidia/parakeet-tdt_ctc-110m', bytes: 136_000_000 },
  ],
  readAloud: [
    { id: 'kokoro-82m', label: 'Kokoro 82M', description: 'English voices, runs on this computer', parameters: '82M', license: 'Apache-2.0', homepage: 'https://huggingface.co/hexgrad/Kokoro-82M', bytes: 93_000_000 },
  ],
}

export const FAKE_TRANSCRIPT = 'Dictated on the phone'

/** A WAV so the player has something real to play: a moment of silence, or a soft hum in words for `ms`. */
function demoWav(ms = 0, rate = 24_000): Uint8Array {
  const samples = ms ? Math.round((ms * rate) / 1000) : 2400
  const bytes = new Uint8Array(44 + samples * 2)
  const view = new DataView(bytes.buffer)
  const ascii = (offset: number, text: string) => { for (let index = 0; index < text.length; index++) view.setUint8(offset + index, text.charCodeAt(index)) }
  ascii(0, 'RIFF'); view.setUint32(4, 36 + samples * 2, true); ascii(8, 'WAVE'); ascii(12, 'fmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); ascii(36, 'data'); view.setUint32(40, samples * 2, true)
  for (let at = 0; ms && at < samples; at++) {
    const word = Math.max(0, Math.sin((at / rate) * Math.PI * 3.2))
    view.setInt16(44 + at * 2, Math.sin((at / rate) * 2 * Math.PI * 170) * word * 9000, true)
  }
  return bytes
}

/** The models the computer's Voice Learning picker offers. */
const LEARNING_MODELS: VoiceLearningOffer[] = [
  { providerId: 'openai', providerLabel: 'OpenAI', modelId: 'gpt-5-mini', label: 'GPT-5 mini' },
  { providerId: 'anthropic', providerLabel: 'Anthropic', modelId: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
]

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'))
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')) }, { once: true })
  })

export class FakeComputerSpeech implements ComputerSpeech {
  readonly selections: Record<SpeechKind, SpeechSelection | null> = { dictation: null, readAloud: null }
  /** The provider models the computer offers; tests empty them to leave only local models. */
  readonly providers: Record<SpeechKind, SpeechProviderModel[]> = { dictation: [...PROVIDERS.dictation], readAloud: [...PROVIDERS.readAloud] }
  /** The local dictation model the computer recommends for first use; null for a computer that names none. */
  recommendedDictation: string | null = 'parakeet-tdt-110m'
  readonly states: Record<string, LocalModelState> = {}
  /** Texts read aloud, for tests. */
  readonly spoken: string[] = []
  /** The speed each of `spoken` was asked at; none for the computer's own. */
  readonly speeds: Array<number | undefined> = []
  /** How each recording was started, for tests: voice chat's say `voice`. */
  readonly recordingOptions: RecordingOptions[] = []
  /** Bytes of each recording transcribed, for tests. */
  readonly recordings: number[] = []
  /** How many times voice chat asked to warm the models, for tests. */
  warmed = 0
  /** Voice Learning as the computer keeps it; null for an older computer. Tests change it as the computer would. */
  voiceLearning: VoiceLearning | null = { enabled: false, model: null, models: [...LEARNING_MODELS], revision: 1 }
  /** Whether this phone may change Voice Learning ("Work on threads" on the computer). */
  learningWritable = true
  /** Voice Learning changes asked for, for tests. */
  readonly learningChanges: Array<{ revision: number; change: VoiceLearningChange }> = []

  /** `msPerChar`: how long the voice takes for each character read, so a demo sounds as long as a real one (0: a moment). */
  constructor(private readonly delayMs = 5, private readonly msPerChar = 0) {}

  async options(kind: SpeechKind): Promise<SpeechOptions> {
    await wait(this.delayMs)
    return {
      kind,
      selection: this.selections[kind],
      ...(kind === 'readAloud' && this.selections.readAloud ? { voice: 'af_heart' } : {}),
      ...(kind === 'readAloud' ? { speed: 1 } : {}),
      providers: this.providers[kind],
      local: LOCAL[kind].map((model) => ({
        ...model,
        state: this.states[model.id] ?? { status: 'not-downloaded' },
        ...(kind === 'dictation' && model.id === this.recommendedDictation ? { recommended: true } : {}),
      })),
    }
  }

  async choose(kind: SpeechKind, choice: SpeechChoice): Promise<SpeechSelection> {
    await wait(this.delayMs)
    if (choice.source === 'provider') {
      const model = this.providers[kind].find((entry) => entry.providerId === choice.providerId && entry.modelId === choice.modelId)
      if (!model) throw new SpeechError('invalid', 'That model is no longer offered by the providers on this computer.')
      return (this.selections[kind] = { source: 'provider', providerId: model.providerId, modelId: model.modelId, label: `${model.providerLabel} · ${model.label}` })
    }
    const model = LOCAL[kind].find((entry) => entry.id === choice.modelId)
    if (!model) throw new SpeechError('invalid', 'This computer does not offer that model.')
    if (this.states[model.id]?.status !== 'downloaded') throw new SpeechError('unavailable', `${model.label} is not downloaded on this computer yet.`)
    return (this.selections[kind] = { source: 'local', modelId: model.id, label: model.label })
  }

  async download(kind: SpeechKind, modelId: string, options: { onState?: (state: LocalModelState) => void; signal?: AbortSignal } = {}): Promise<LocalModelState> {
    const model = LOCAL[kind].find((entry) => entry.id === modelId)
    if (!model) throw new SpeechError('invalid', 'This computer does not offer that model.')
    for (let step = 1; step <= 4; step++) {
      try {
        await wait(this.delayMs, options.signal)
      } catch {
        this.states[modelId] = { status: 'not-downloaded' }
        throw new SpeechError('failed', 'The download was cancelled.')
      }
      const state: LocalModelState = { status: 'downloading', receivedBytes: (model.bytes * step) / 4, totalBytes: model.bytes }
      this.states[modelId] = state
      options.onState?.(state)
    }
    return (this.states[modelId] = { status: 'downloaded' })
  }

  startRecording(_mimeType: string, onWords: (words: SentWords) => void, options: RecordingOptions = {}): SpeechRecording {
    this.recordingOptions.push(options)
    let bytes = 0
    let stop = new AbortController()
    return {
      add: (chunk) => { bytes += chunk.length },
      get bytes() { return bytes },
      finish: async () => {
        const { signal } = (stop = new AbortController())
        await wait(this.delayMs, signal)
        if (!this.selections.dictation) throw new SpeechError('no_model', 'No dictation model is chosen on this computer yet.')
        onWords({ settled: 'Dictated', open: '' })
        await wait(this.delayMs, signal)
        this.recordings.push(bytes)
        return FAKE_TRANSCRIPT
      },
      cancel: () => stop.abort(),
    }
  }

  async recheck(): Promise<void> {
    await this.options('dictation')
  }

  warm(): void {
    this.warmed++
  }

  async learning(): Promise<VoiceLearning> {
    await wait(this.delayMs)
    if (!this.voiceLearning) throw new VoiceLearningError('unsupported', 'Update Mousse on this computer to use Voice Learning.')
    return structuredClone(this.voiceLearning)
  }

  async setLearning(revision: number, change: VoiceLearningChange): Promise<VoiceLearning> {
    await wait(this.delayMs)
    this.learningChanges.push({ revision, change })
    const now = this.voiceLearning
    if (!now) throw new VoiceLearningError('unsupported', 'Update Mousse on this computer to use Voice Learning.')
    if (!this.learningWritable) throw new VoiceLearningError('forbidden', 'This phone can’t change Voice Learning.')
    if (revision !== now.revision) throw new VoiceLearningError('stale', 'Voice Learning was changed on another device.', structuredClone(now))
    let model = now.model
    if (change.model) {
      const { providerId, modelId } = change.model
      const offer = now.models.find((row) => row.providerId === providerId && row.modelId === modelId)
      if (!offer) throw new VoiceLearningError('invalid', 'The computer no longer offers that model.')
      model = { providerId, modelId, label: offer.label }
    }
    this.voiceLearning = { ...now, ...(change.enabled === undefined ? {} : { enabled: change.enabled }), model, revision: now.revision + 1 }
    return structuredClone(this.voiceLearning)
  }

  async speak(markdown: string, options: SpeakOptions): Promise<void> {
    await wait(this.delayMs, options.signal)
    if (!this.selections.readAloud) throw new SpeechError('no_model', 'No read aloud voice is chosen on this computer yet.')
    this.spoken.push(markdown)
    this.speeds.push(options.speed)
    // With a real length, a clip for each sentence, as a computer sends them.
    const pieces = this.msPerChar ? markdown.split(/(?<=[.!?])\s+/) : [markdown]
    pieces.forEach((piece, index) => options.onClip({ index, bytes: demoWav(piece.length * this.msPerChar), mimeType: 'audio/wav', rate: 1 }))
  }
}
