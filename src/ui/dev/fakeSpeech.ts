// A computer's speech models for the fake connection: the dev preview and UI tests use it to show
// the first-use chooser, model downloads, dictation and read aloud without a desktop.
import {
  everyLocalModel,
  SpeechError,
  type ComputerSpeech,
  type LocalModelState,
  type SpeechChoice,
  type SpeechConfig,
  type SpeechConnection,
  type SpeakOptions,
  type SpeechKind,
  type SpeechLanguage,
  type SpeechLocalModel,
  type SpeechOptions,
  type SpeechProviderModel,
  type SentWords,
  type SpeechRecording,
  type RecordingOptions,
  type SpeechSelection,
} from '../../connection/speech'
import { SPEECH_PROVIDERS } from '../settings/speechProviders'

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

/** More of what a computer lists, for the demo (`speechSet`): one of every sort of row the models page has. */
const more = (id: string, label: string, description: string, megabytes: number): Omit<SpeechLocalModel, 'state'> =>
  ({ id, label, description, parameters: '', license: '', homepage: '', bytes: megabytes * 1_000_000 })
/** The languages of a model that comes as a download for each. */
const perLanguage = (model: string, megabytes: number, languages: Record<string, string>): SpeechLanguage[] =>
  Object.entries(languages).map(([code, language]) => ({ id: `${model}-${code}`, language, bytes: megabytes * 1_000_000, state: { status: 'not-downloaded' } }))
const TINYASR = perLanguage('tinyasr', 35, {
  en: 'English', hi: 'Hindi', ta: 'Tamil', te: 'Telugu', kn: 'Kannada', ml: 'Malayalam', bn: 'Bengali', mr: 'Marathi', gu: 'Gujarati', pa: 'Punjabi', ur: 'Urdu',
  es: 'Spanish', it: 'Italian', pt: 'Portuguese', fr: 'French', de: 'German', ru: 'Russian', uk: 'Ukrainian', ar: 'Arabic', 'ar-eg': 'Arabic (Egypt)', ja: 'Japanese', ko: 'Korean',
  'zh-hans': 'Chinese (Simplified)', 'zh-hant': 'Chinese (Traditional)', vi: 'Vietnamese', th: 'Thai', tr: 'Turkish', pl: 'Polish',
})
const MORE_LOCAL: Record<SpeechKind, Omit<SpeechLocalModel, 'state'>[]> = {
  dictation: [
    more('parakeet-unified-en-0.6b', 'Parakeet Unified English', 'English with punctuation', 663), more('parakeet-tdt-0.6b-v3', 'Parakeet TDT 0.6B v3', '25 European languages', 670),
    more('whisper-small', 'Whisper Small', '99 languages', 252), more('whisper-base', 'Whisper Base', '99 languages', 80),
    more('cohere-transcribe-2-nano', 'Cohere Transcribe 2 Nano', '14 languages', 285), { ...more('tinyasr-en', 'TinyASR', '73 languages', 35), languages: TINYASR }, more('moonshine-tiny', 'Moonshine Tiny', 'English, fastest', 32),
  ],
  readAloud: [more('supertonic-3', 'Supertonic 3', '31 languages', 399), more('phonon-31m', 'Phonon 31M', 'English voices', 162), { ...more('pocket-tts-en', 'Pocket TTS', '7 languages', 180), languages: perLanguage('pocket-tts', 180, { en: 'English', fr: 'French', de: 'German', es: 'Spanish', it: 'Italian', pt: 'Portuguese', nl: 'Dutch' }) }],
}
const MORE_PROVIDERS: Record<SpeechKind, SpeechProviderModel[]> = {
  dictation: ['Whisper Large v3 Turbo', 'Whisper Large v3'].map((label) => ({ providerId: 'speech-groq', providerLabel: 'Groq', modelId: label.toLowerCase().replace(/ /g, '-'), label })),
  readAloud: [{ providerId: 'speech-groq', providerLabel: 'Groq', modelId: 'orpheus-english', label: 'Orpheus English' }],
}
const VOICES: Record<string, string[]> = {
  'kokoro-82m': ['af_heart', 'af_bella', 'af_nicole', 'af_kore', 'am_michael', 'am_puck', 'bf_emma', 'bm_george'],
  'supertonic-3': ['F1', 'F2', 'M1', 'M2'],
  'gpt-4o-mini-tts': ['alloy', 'ash', 'coral', 'sage'],
}
/** What a key brings, for the demo and tests: the models of a few providers. */
const KEY_MODELS: Record<string, Partial<Record<SpeechKind, string[]>>> = {
  'speech-openai': { dictation: ['GPT-4o Transcribe', 'Whisper 1'] },
  'speech-elevenlabs': { dictation: ['Scribe v2'], readAloud: ['Eleven v3', 'Eleven Flash v2.5'] },
  'speech-deepgram': { dictation: ['Nova 3'], readAloud: ['Aura 2'] },
}
/** Models told which language to listen for. */
const TAKES_LANGUAGE = /^(whisper|cohere)/

export const FAKE_TRANSCRIPT = 'Dictated on the phone'

/** How many of the next reads fail (voiceDemo.ts). */
export const demoReads = { fail: 0 }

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
  /** The computer's waiting sound switch for voice chat; unsaid, as from an older computer, when undefined. */
  processingCues: boolean | undefined

  /** The models on the computer, as it lists them. */
  readonly local: Record<SpeechKind, Omit<SpeechLocalModel, 'state'>[]> = { dictation: [...LOCAL.dictation], readAloud: [...LOCAL.readAloud] }
  /** What the computer is set to, changed by `configure`; a voice by the model it is of. */
  readonly voices: Record<string, string> = {}
  speed = 1
  language = 'auto'
  /** The online providers it has; an older computer has no `connections` (tests set it undefined). */
  online: SpeechConnection[] = []
  /** Each key given to it, for tests: the provider, and whether it replaced one. */
  readonly keys: Array<{ providerId: string; key: string | null; replace: boolean }> = []
  /** Downloads running, by model id, and what stops each. */
  private readonly downloads = new Map<string, AbortController>()

  /**
   * `msPerChar`: how long the voice takes for each character read, so a demo sounds as long as a real one (0: a moment).
   * `set`: it has listened and spoken before, with models on it and online ones (a demo of Settings, Voice).
   */
  constructor(private readonly delayMs = 5, private readonly msPerChar = 0, private readonly set = false) {
    if (!set) return
    for (const kind of ['dictation', 'readAloud'] as const) {
      this.local[kind].push(...MORE_LOCAL[kind])
      this.providers[kind] = [...MORE_PROVIDERS[kind]]
    }
    for (const id of ['moonshine-base', 'parakeet-unified-en-0.6b', 'kokoro-82m']) this.states[id] = { status: 'downloaded' }
    this.selections.dictation = { source: 'local', modelId: 'parakeet-unified-en-0.6b', label: 'Parakeet Unified English' }
    this.selections.readAloud = { source: 'local', modelId: 'kokoro-82m', label: 'Kokoro 82M' }
    this.online = [{ id: 'speech-groq', label: 'Groq', use: 'both', own: true }]
  }

  async options(kind: SpeechKind): Promise<SpeechOptions> {
    await wait(this.delayMs)
    const used = this.selections[kind]?.modelId
    const voices = (kind === 'readAloud' && used && VOICES[used]) || []
    return {
      kind,
      selection: this.selections[kind],
      ...(kind === 'readAloud' && used ? { voice: this.voices[used] ?? voices[0] ?? 'af_heart' } : {}),
      ...(voices.length ? { voices: voices.map((id) => ({ id })) } : {}),
      ...(kind === 'readAloud' ? { speed: this.speed } : {}),
      ...(kind === 'dictation' && used && TAKES_LANGUAGE.test(used) ? { language: this.language } : {}),
      ...(kind === 'readAloud' && this.processingCues !== undefined ? { processingCues: this.processingCues } : {}),
      providers: this.providers[kind],
      local: this.local[kind].map((listed) => this.shown(listed, used)).map((model) => ({
        ...model,
        state: this.stateOf(model.id),
        ...(kind === 'dictation' && model.id === this.recommendedDictation ? { recommended: true } : {}),
      })),
    }
  }

  private stateOf(id: string): LocalModelState {
    return this.states[id] ?? { status: 'not-downloaded' }
  }

  /** A model that comes per language, by the language in use, else one that is there. */
  private shown(model: Omit<SpeechLocalModel, 'state'>, used: string | undefined): Omit<SpeechLocalModel, 'state'> {
    const languages = model.languages?.map((entry) => ({ ...entry, state: this.stateOf(entry.id) }))
    const own = languages?.find(({ id }) => id === used) ?? languages?.find(({ state }) => state.status === 'downloaded')
    return { ...model, ...(own ? { id: own.id } : {}), ...(languages ? { languages } : {}) }
  }

  /** A model or a language by its id. */
  private find(kind: SpeechKind, id: string): SpeechLocalModel | undefined {
    return everyLocalModel(this.local[kind].map((model) => ({ ...model, state: this.stateOf(model.id) }))).find((entry) => entry.id === id)
  }

  async choose(kind: SpeechKind, choice: SpeechChoice): Promise<SpeechSelection> {
    await wait(this.delayMs)
    if (choice.source === 'provider') {
      const model = this.providers[kind].find((entry) => entry.providerId === choice.providerId && entry.modelId === choice.modelId)
      if (!model) throw new SpeechError('invalid', 'That model is no longer offered by the providers on this computer.')
      return (this.selections[kind] = { source: 'provider', providerId: model.providerId, modelId: model.modelId, label: `${model.providerLabel} · ${model.label}` })
    }
    const model = this.find(kind, choice.modelId)
    if (!model) throw new SpeechError('invalid', 'This computer does not offer that model.')
    if (this.states[model.id]?.status !== 'downloaded') throw new SpeechError('unavailable', `${model.label} is not downloaded on this computer yet.`)
    return (this.selections[kind] = { source: 'local', modelId: model.id, label: model.label })
  }

  async download(kind: SpeechKind, modelId: string, options: { onState?: (state: LocalModelState) => void; signal?: AbortSignal } = {}): Promise<LocalModelState> {
    const model = this.find(kind, modelId)
    if (!model) throw new SpeechError('invalid', 'This computer does not offer that model.')
    const stop = new AbortController()
    options.signal?.addEventListener('abort', () => stop.abort(), { once: true })
    if (options.signal?.aborted) stop.abort()
    this.downloads.set(modelId, stop)
    // The demo's takes some seconds, so its bar can be seen to fill.
    const steps = this.set ? 60 : 4
    try {
      for (let step = 1; step <= steps; step++) {
        await wait(this.set ? 90 : this.delayMs, stop.signal)
        const state: LocalModelState = { status: 'downloading', receivedBytes: (model.bytes * step) / steps, totalBytes: model.bytes }
        this.states[modelId] = state
        options.onState?.(state)
      }
    } catch {
      this.states[modelId] = { status: 'not-downloaded' }
      throw new SpeechError('failed', 'The download was cancelled.')
    } finally {
      this.downloads.delete(modelId)
    }
    return (this.states[modelId] = { status: 'downloaded' })
  }

  async cancelDownload(_kind: SpeechKind, modelId: string): Promise<void> {
    await wait(this.delayMs)
    this.downloads.get(modelId)?.abort()
  }

  async remove(kind: SpeechKind, modelId: string): Promise<LocalModelState> {
    await wait(this.delayMs)
    if (this.selections[kind]?.source === 'local' && this.selections[kind]?.modelId === modelId) this.selections[kind] = null
    return (this.states[modelId] = { status: 'not-downloaded' })
  }

  async configure({ speed, voice, language }: SpeechConfig): Promise<void> {
    await wait(this.delayMs)
    if (speed !== undefined) this.speed = speed
    if (voice) this.voices[voice.selection.modelId] = voice.voice
    if (language !== undefined) this.language = language
  }

  async connections(): Promise<SpeechConnection[]> {
    await wait(this.delayMs)
    return [...this.online]
  }

  async setKey(providerId: string, apiKey: string | null, replace: boolean): Promise<void> {
    await wait(this.set ? 700 : this.delayMs)
    this.keys.push({ providerId, key: apiKey, replace })
    const provider = SPEECH_PROVIDERS.find(({ id }) => id === providerId)
    if (!provider) throw new SpeechError('invalid', 'Unknown speech provider')
    const has = this.online.some(({ id }) => id === providerId)
    if (apiKey === null) {
      this.online = this.online.filter(({ id }) => id !== providerId)
      for (const kind of ['dictation', 'readAloud'] as const) {
        this.providers[kind] = this.providers[kind].filter((model) => model.providerId !== providerId)
        if (this.selections[kind]?.providerId === providerId) this.selections[kind] = null
      }
      return
    }
    if (has !== replace) throw new SpeechError('invalid', has ? 'Already connected. Replace its key in Settings, Speech.' : 'This provider was disconnected. Connect it again.')
    if (has) return
    this.online = [...this.online, { ...provider, own: true }]
    for (const kind of ['dictation', 'readAloud'] as const) {
      const models = (KEY_MODELS[providerId]?.[kind] ?? []).map((label) => ({ providerId, providerLabel: provider.label, modelId: label.toLowerCase().replace(/ /g, '-'), label }))
      this.providers[kind] = [...this.providers[kind], ...models]
    }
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

  async speak(markdown: string, options: SpeakOptions): Promise<void> {
    await wait(this.delayMs, options.signal)
    if (!this.selections.readAloud) throw new SpeechError('no_model', 'No read aloud voice is chosen on this computer yet.')
    if (demoReads.fail > 0) {
      demoReads.fail--
      throw new SpeechError('failed', 'The voice stopped on this computer.')
    }
    this.spoken.push(markdown)
    this.speeds.push(options.speed)
    // With a real length, a clip for each sentence, as a computer sends them.
    const pieces = this.msPerChar ? markdown.split(/(?<=[.!?])\s+/) : [markdown]
    pieces.forEach((piece, index) => options.onClip({ index, bytes: demoWav(piece.length * this.msPerChar), mimeType: 'audio/wav', rate: 1 }))
  }
}
