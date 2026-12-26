// Speech on the phone with the computer's models: dictation (speech-to-text) and read aloud
// (text-to-speech). The phone records and plays; the paired computer runs the model it is set up
// to use, through its `speech.*` RPCs. See mousse/src/shared/speechRelay.ts for the contract.
import { NetError } from '../net/errors'
import type { RpcOptions } from '../net/session'
import { fencedBlocks } from './chatOnly'
import { RecordingSender, type SentWords } from './recordingSender'
import { isLinkDown, isUnreachable } from './types'
import { readVoiceLearning, setVoiceLearning, type VoiceLearning, type VoiceLearningChange } from './voiceLearning'

export type { SentWords }

export type SpeechKind = 'dictation' | 'readAloud'

/** A local model's download state on the computer. */
export type LocalModelState =
  | { status: 'not-downloaded' }
  | { status: 'downloading'; receivedBytes: number; totalBytes: number }
  | { status: 'downloaded' }
  | { status: 'error'; message: string }

export interface SpeechProviderModel {
  providerId: string
  providerLabel: string
  modelId: string
  label: string
}

export interface SpeechLocalModel {
  id: string
  label: string
  description: string
  parameters: string
  license: string
  homepage: string
  bytes: number
  state: LocalModelState
  /**
   * Dictation only: the model the computer uses for a first recording when no provider offers one
   * (its first-use rule). Older computers do not say.
   */
  recommended?: boolean
}

export interface SpeechSelection {
  source: 'provider' | 'local'
  providerId?: string
  modelId: string
  label: string
}

export type SpeechChoice =
  | { source: 'provider'; providerId: string; modelId: string }
  | { source: 'local'; modelId: string }

/** What the computer's chooser offers, and the model it uses now (null before the first choice). */
export interface SpeechOptions {
  kind: SpeechKind
  selection: SpeechSelection | null
  voice?: string
  /** Read aloud only: the speed the computer reads at unless a request names one. */
  speed?: number
  /**
   * Dictation only: the computer can warm its model without stopping a recording that runs on another model now.
   * Older computers do not say, and their dictation is never warmed: there a warm could cut off someone's recording.
   */
  warmKeepsListening?: boolean
  /**
   * Dictation only: the computer takes `voice: true` on `speech.listen`, which marks a recording as voice chat's (it then
   * writes the words Voice Learning learned; dictation never gets them). Older computers do not say, and refuse the key.
   */
  takesVoice?: boolean
  providers: SpeechProviderModel[]
  local: SpeechLocalModel[]
}

/** One clip of speech, ready to play: clips play in order. */
export interface SpeechClip {
  index: number
  bytes: Uint8Array
  mimeType: string
  /** Playback rate to apply with pitch kept. */
  rate: number
}

export type SpeechErrorCode = 'no_host' | 'no_model' | 'unavailable' | 'invalid' | 'busy' | 'failed' | 'unsupported'

/** A refusal from the computer, with a message meant for the user. */
export class SpeechError extends Error {
  constructor(readonly code: SpeechErrorCode, message: string) {
    super(message)
    this.name = 'SpeechError'
  }
}

/** A recording that is sent to the computer while it is made and turned into text there meanwhile. */
export interface SpeechRecording {
  /** The next recorded bytes. */
  add(bytes: Uint8Array): void
  /** Bytes recorded so far. */
  readonly bytes: number
  /** Nothing more is recorded: gives the text. After a failure or a refusal, calling it again sends the recording anew. */
  finish(): Promise<string>
  /** Throws the recording away, or stops waiting for its text. */
  cancel(): void
}

/** How a recording goes. */
export interface RecordingOptions {
  /**
   * A voice chat recording: marked `voice: true` for a computer whose latest dictation options, on the link it goes
   * over, said `takesVoice`. Never for dictation, and never on a link those options were not read on.
   */
  voice?: boolean
}

export interface SpeakOptions {
  onClip: (clip: SpeechClip) => void
  signal?: AbortSignal
  /** One of `SPEECH_SPEEDS`. */
  speed?: number
}

/** How a warm-up goes: `dictation` false leaves dictation out; `current` false by the time it is sent sends nothing. */
export interface WarmOptions {
  dictation?: boolean
  current?: () => boolean
}

export interface ComputerSpeech {
  options(kind: SpeechKind): Promise<SpeechOptions>
  choose(kind: SpeechKind, choice: SpeechChoice): Promise<SpeechSelection>
  /** Downloads a local model on the computer; `onState` follows its progress. Abort cancels it. */
  download(kind: SpeechKind, modelId: string, options?: { onState?: (state: LocalModelState) => void; signal?: AbortSignal }): Promise<LocalModelState>
  /** Starts sending a recording in `mimeType`; `onWords` gets all the words so far as they come. */
  startRecording(mimeType: string, onWords: (words: SentWords) => void, options?: RecordingOptions): SpeechRecording
  /** Reads `markdown` aloud with the computer's voice, at `speed` or the computer's own; clips arrive as they are made. */
  speak(markdown: string, options: SpeakOptions): Promise<void>
  /**
   * Asks the computer to load its dictation and read aloud models now, so the first turn of voice chat does not wait
   * for them. Dictation only when its latest `options` said `warmKeepsListening`, and not at all with `dictation`
   * false; a read aloud warm never stops a reading. Nothing when `current` says the one who asked is gone by the time
   * it would be sent. Best effort, never awaited: any failure, or a computer too old to know it, is ignored.
   */
  warm?(options?: WarmOptions): void
  /**
   * Reads the dictation options again on the computer that serves speech now, only so that a warm knows whether it may
   * warm dictation there (after a reconnect). Changes no choice: the chooser and a waiting recording keep their computer.
   */
  recheck?(): Promise<void>
  /** Voice Learning, kept on the computer (`voiceLearning.ts`). Absent where it cannot be asked. */
  learning?(): Promise<VoiceLearning>
  /** Changes Voice Learning as it was at `revision`; see `setVoiceLearning`. */
  setLearning?(revision: number, change: VoiceLearningChange, idem?: string): Promise<VoiceLearning>
  /** How its calls reach the computer, for `ComputerStore.speech`; absent without a link (the fake one). */
  readonly rpc?: SpeechRpc
}

export type SpeechRpc = (method: string, params: unknown, options?: RpcOptions) => Promise<unknown>

/** Longest text read aloud in one request, in UTF-8 bytes. */
export const MAX_SPEAK_BYTES = 40 * 1024

const DOWNLOAD_DEADLINE_MS = 60 * 60 * 1000
/** Longer than anyone speaks: a recording has no limit, and one asked for again goes on where it was. */
const LISTEN_DEADLINE_MS = 12 * 60 * 60 * 1000
/** A piece of a recording is small and is sent again: a link that went quiet shows soon. */
const UPLOAD_DEADLINE_MS = 15 * 1000
const SPEAK_DEADLINE_MS = 30 * 60 * 1000

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const CODES = new Set<SpeechErrorCode>(['no_host', 'no_model', 'unavailable', 'invalid', 'busy', 'failed'])

/** Turns `{ ok: false }` answers into SpeechErrors and returns the rest. */
function answer(value: unknown, method: string): Record<string, unknown> {
  if (!isObject(value)) throw new SpeechError('failed', `The computer sent an unexpected answer to ${method}.`)
  if (value.ok === false) {
    const code = CODES.has(value.code as SpeechErrorCode) ? (value.code as SpeechErrorCode) : 'failed'
    throw new SpeechError(code, typeof value.error === 'string' && value.error ? value.error : 'The computer could not do that.')
  }
  return value
}

/** An older Mousse on the computer does not know these methods. */
function unsupported(error: unknown): never {
  if (error instanceof NetError && error.code === 'forbidden')
    throw new SpeechError('unsupported', 'Update Mousse on this computer to use voice from your phone.')
  throw error
}

function state(value: unknown): LocalModelState {
  if (!isObject(value)) return { status: 'not-downloaded' }
  if (value.status === 'downloaded') return { status: 'downloaded' }
  if (value.status === 'downloading')
    return { status: 'downloading', receivedBytes: Number(value.receivedBytes) || 0, totalBytes: Number(value.totalBytes) || 0 }
  if (value.status === 'error') return { status: 'error', message: typeof value.message === 'string' ? value.message : 'The download failed.' }
  return { status: 'not-downloaded' }
}

function selection(value: unknown): SpeechSelection | null {
  if (!isObject(value) || typeof value.modelId !== 'string' || (value.source !== 'provider' && value.source !== 'local')) return null
  return {
    source: value.source,
    ...(typeof value.providerId === 'string' ? { providerId: value.providerId } : {}),
    modelId: value.modelId,
    label: typeof value.label === 'string' && value.label ? value.label : value.modelId,
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
  return btoa(binary)
}

function joinBytes(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/** Cuts text to at most `maxBytes` of UTF-8, at the last paragraph or sentence break when it must cut. */
export function fitSpeakText(markdown: string, maxBytes = MAX_SPEAK_BYTES): string {
  const encoder = new TextEncoder()
  if (encoder.encode(markdown).length <= maxBytes) return markdown
  let cut = markdown.slice(0, maxBytes)
  while (encoder.encode(cut).length > maxBytes) cut = cut.slice(0, -64)
  // Never between the two halves of one character (an emoji, say).
  const last = cut.charCodeAt(cut.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1)
  const breakAt = Math.max(cut.lastIndexOf('\n\n'), cut.lastIndexOf('. '))
  return breakAt > cut.length / 2 ? cut.slice(0, breakAt + 1) : cut
}

/** About how much text read aloud asks the computer to voice at a time, in UTF-8 bytes. */
export const SPEAK_PART_BYTES = 1536

/**
 * Cuts a reply into parts of about `maxBytes` to read aloud one after another: whole paragraphs
 * where they fit, a long paragraph at its sentence breaks, and a fenced code block always whole.
 */
export function splitSpeakParts(markdown: string, maxBytes = SPEAK_PART_BYTES): string[] {
  const size = (value: string) => new TextEncoder().encode(value).length
  const blocks: { text: string; code: boolean }[] = []
  const addText = (text: string) => {
    for (const paragraph of text.split(/\n\s*\n/)) blocks.push({ text: paragraph, code: false })
  }
  // Fenced code blocks stay whole; the text around them splits at blank lines.
  let at = 0
  for (const block of fencedBlocks(markdown)) {
    addText(markdown.slice(at, block.start))
    blocks.push({ text: markdown.slice(block.start, block.end), code: true })
    at = block.end
  }
  addText(markdown.slice(at))
  const pieces: string[] = []
  for (const { text: raw, code } of blocks) {
    const block = raw.trim()
    if (!block) continue
    if (code || size(block) <= maxBytes) {
      pieces.push(block)
      continue
    }
    // A paragraph too long for one part: at sentence breaks, or between words where a sentence is longer still.
    let sentence = ''
    for (const words of block.split(/(?<=[.!?])\s+/)) {
      const next = sentence ? `${sentence} ${words}` : words
      if (size(next) <= maxBytes) {
        sentence = next
        continue
      }
      if (sentence) pieces.push(sentence)
      sentence = words
      while (size(sentence) > maxBytes) {
        const fit = fitSpeakText(sentence, maxBytes)
        const space = fit.lastIndexOf(' ')
        const cut = space > fit.length / 2 ? fit.slice(0, space) : fit
        pieces.push(cut)
        sentence = sentence.slice(cut.length).trimStart()
      }
    }
    if (sentence) pieces.push(sentence)
  }
  const parts: string[] = []
  for (const piece of pieces) {
    const last = parts[parts.length - 1]
    if (last !== undefined && size(`${last}\n\n${piece}`) <= maxBytes) parts[parts.length - 1] = `${last}\n\n${piece}`
    else parts.push(piece)
  }
  return parts
}

/**
 * Whether a call of a recording did not get through, or its answer was lost: the recording makes it again. `cancelled`
 * is a session the app itself closed, to open a new one.
 */
const linkBroke = (error: unknown): boolean =>
  isLinkDown(error) || (error instanceof NetError && (isUnreachable(error) || error.code === 'cancelled'))

export class LeafComputerSpeech implements ComputerSpeech {
  /**
   * Whether the latest dictation options said a warm leaves a recording on another model alone, and on which link to
   * the computer. False while they are asked for again and after they fail; an answer to an older request changes
   * nothing. Only for that link: after a reconnect the computer may run another version of Mousse.
   */
  private dictationWarmable = false
  /** Whether those options said `takesVoice`, on the same terms: that link only, and the latest answer only. */
  private dictationVoice = false
  private dictationLink: unknown
  private dictationAsked = 0

  /** `link` names the link to the computer open now (undefined when none), for an object kept across reconnects. */
  constructor(readonly rpc: SpeechRpc, private readonly link?: () => unknown) {}

  async options(kind: SpeechKind): Promise<SpeechOptions> {
    const asked = kind === 'dictation' ? ++this.dictationAsked : 0
    if (kind === 'dictation') {
      this.dictationWarmable = false
      this.dictationVoice = false
    }
    const linkBefore = this.link?.()
    const value = answer(await this.rpc('speech.options', { kind }).catch(unsupported), 'speech.options')
    const warmKeepsListening = kind === 'dictation' && value.warmKeepsListening === true
    const takesVoice = kind === 'dictation' && value.takesVoice === true
    if (asked && asked === this.dictationAsked) {
      // An answer that came over a link that opened while it was asked is not known to be this link's: not trusted.
      const linkAfter = this.link?.()
      // With links to tell apart, one must be open: an answer handled with none open belongs to no link.
      this.dictationWarmable = warmKeepsListening && linkAfter === linkBefore && (!this.link || linkAfter !== undefined)
      this.dictationVoice = takesVoice && linkAfter === linkBefore && (!this.link || linkAfter !== undefined)
      this.dictationLink = linkAfter
    }
    return {
      kind,
      selection: selection(value.selection),
      ...(typeof value.voice === 'string' ? { voice: value.voice } : {}),
      ...(typeof value.speed === 'number' ? { speed: value.speed } : {}),
      ...(warmKeepsListening ? { warmKeepsListening } : {}),
      ...(takesVoice ? { takesVoice } : {}),
      providers: Array.isArray(value.providers)
        ? value.providers.flatMap((row): SpeechProviderModel[] =>
            isObject(row) && typeof row.providerId === 'string' && typeof row.modelId === 'string'
              ? [{ providerId: row.providerId, providerLabel: text(row.providerLabel) || row.providerId, modelId: row.modelId, label: text(row.label) || row.modelId }]
              : [])
        : [],
      local: Array.isArray(value.local)
        ? value.local.flatMap((row): SpeechLocalModel[] =>
            isObject(row) && typeof row.id === 'string'
              ? [{
                  id: row.id,
                  label: text(row.label) || row.id,
                  description: text(row.description),
                  parameters: text(row.parameters),
                  license: text(row.license),
                  homepage: text(row.homepage),
                  bytes: Number(row.bytes) || 0,
                  state: state(row.state),
                  ...(row.recommended === true ? { recommended: true } : {}),
                }]
              : [])
        : [],
    }
  }

  async choose(kind: SpeechKind, choice: SpeechChoice): Promise<SpeechSelection> {
    const value = answer(await this.rpc('speech.choose', { kind, selection: choice }, { idem: crypto.randomUUID() }).catch(unsupported), 'speech.choose')
    const chosen = selection(value.selection)
    if (!chosen) throw new SpeechError('failed', 'The computer did not confirm the model.')
    return chosen
  }

  async download(kind: SpeechKind, modelId: string, options: { onState?: (state: LocalModelState) => void; signal?: AbortSignal } = {}): Promise<LocalModelState> {
    const value = answer(
      await this.rpc('speech.download', { kind, modelId }, {
        idem: crypto.randomUUID(),
        deadlineMs: DOWNLOAD_DEADLINE_MS,
        ...(options.signal ? { signal: options.signal } : {}),
        onProgress: (data) => {
          if (isObject(data) && data.type === 'status') options.onState?.(state(data.state))
        },
      }).catch(unsupported),
      'speech.download',
    )
    return state(value.state)
  }

  startRecording(mimeType: string, onWords: (words: SentWords) => void, recording: RecordingOptions = {}): SpeechRecording {
    return new RecordingSender({
      call: async (method, params, options) => {
        // Decided again on each call: one made again after a reconnect may reach another Mousse, which may refuse the key.
        const voice = method === 'speech.listen' && recording.voice === true && this.takesVoice()
        return answer(await this.rpc(method, voice ? { ...params, voice: true } : params, { ...options, deadlineMs: method === 'speech.listen' ? LISTEN_DEADLINE_MS : UPLOAD_DEADLINE_MS }).catch(unsupported), method)
      },
      linkBroke,
      encode: bytesToBase64,
    }, { mimeType }, onWords)
  }

  /** Whether a `speech.listen` sent now, on the link open now, may say `voice: true`. */
  private takesVoice(): boolean {
    if (!this.dictationVoice) return false
    if (!this.link) return true
    const now = this.link()
    return now !== undefined && now === this.dictationLink
  }

  warm({ dictation = true, current }: WarmOptions = {}): void {
    if (current && !current()) return
    // The computer counts a warm as a change, which it refuses without a key; a fresh one each time so it loads again
    // instead of replaying the first answer. `{ ok: false }` and an older computer's `forbidden` mean the same here:
    // nothing to warm.
    // The link is checked right before the calls, which go out on the link open now.
    const now = this.link?.()
    const sameLink = !this.link || (now !== undefined && now === this.dictationLink)
    const kinds: SpeechKind[] = dictation && this.dictationWarmable && sameLink ? ['dictation', 'readAloud'] : ['readAloud']
    for (const kind of kinds)
      void this.rpc('speech.warm', { kind }, { idem: crypto.randomUUID() }).catch(() => undefined)
  }
  async recheck(): Promise<void> {
    await this.options('dictation')
  }


  learning(): Promise<VoiceLearning> {
    return readVoiceLearning(this.rpc)
  }

  setLearning(revision: number, change: VoiceLearningChange, idem?: string): Promise<VoiceLearning> {
    return setVoiceLearning(this.rpc, revision, change, idem)
  }

  async speak(markdown: string, options: SpeakOptions): Promise<void> {
    const parts = new Map<number, Uint8Array[]>()
    const value = await this.rpc('speech.speak', { text: fitSpeakText(markdown), ...(options.speed ? { speed: options.speed } : {}) }, {
      idem: crypto.randomUUID(),
      deadlineMs: SPEAK_DEADLINE_MS,
      ...(options.signal ? { signal: options.signal } : {}),
      onProgress: (data) => {
        if (!isObject(data) || data.type !== 'audio' || typeof data.data !== 'string' || !Number.isSafeInteger(data.clip)) return
        const clip = data.clip as number
        const list = parts.get(clip) ?? []
        list.push(base64ToBytes(data.data))
        parts.set(clip, list)
        if (data.last !== true) return
        parts.delete(clip)
        const rate = typeof data.rate === 'number' && data.rate > 0 && data.rate <= 4 ? data.rate : 1
        options.onClip({ index: clip, bytes: joinBytes(list), mimeType: text(data.mimeType) || 'audio/wav', rate })
      },
    }).catch(unsupported)
    answer(value, 'speech.speak')
  }
}
