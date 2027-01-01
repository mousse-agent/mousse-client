// Speech on the phone with the computer's models: dictation (speech-to-text) and read aloud
// (text-to-speech). The phone records and plays; the paired computer runs the model it is set up
// to use, through its `speech.*` RPCs. See mousse/src/shared/speechRelay.ts for the contract.
import { NetError } from '../net/errors'
import type { Access } from '../net/accessByPerson'
import type { RpcOptions } from '../net/session'
import { fencedBlocks } from './chatOnly'
import { RecordingSender, type SentWords } from './recordingSender'
import { isComputerAccessLoss, isLinkDown, isUnreachable } from './types'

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
  /**
   * For a model that comes as a download per language, which is listed once: its languages. `id`, `bytes` and `state` are
   * then those of the one in use, else of one that is there, else of the one for that computer.
   */
  languages?: SpeechLanguage[]
}

/** One language of a local model, chosen, downloaded and deleted by its own id. */
export interface SpeechLanguage {
  id: string
  language: string
  /** What downloading it takes; 0 when a language that is there came in the same file. */
  bytes: number
  state: LocalModelState
}

/** `local` with each language as a model of its own, as every choice names it. */
export const everyLocalModel = (local: readonly SpeechLocalModel[]): SpeechLocalModel[] =>
  local.flatMap(({ languages, ...model }) => (languages ? languages.map(({ language, ...own }) => ({ ...model, ...own, label: `${model.label} ${language}` })) : [model]))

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
   * Read aloud only: whether voice chat makes the quiet waiting sound on the computer (its Settings switch). Voice chat
   * here does the same until the person asks otherwise by voice. Older computers do not say.
   */
  processingCues?: boolean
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
  /** Read aloud only: the voices of the chosen model, with a name where the id says nothing. Absent when not said. */
  voices?: SpeechVoice[]
  /** Dictation only: the language the chosen model listens for (`auto` detects it); absent when it takes none. */
  language?: string
  /** Another computer runs this for it: it does not use `selection` itself until a model is chosen on it. */
  runsElsewhere?: boolean
  /** False when the computer keeps its models to itself: its person turned that off there. */
  shares?: boolean
  providers: SpeechProviderModel[]
  /**
   * Online models that get a recording only once a person picked one of them: never taken by the phone itself, so they
   * are kept apart from `providers`.
   */
  onlyWhenPicked?: SpeechProviderModel[]
  local: SpeechLocalModel[]
}

/** A voice of a read aloud model. `label` only where the provider's id says nothing to a person. */
export interface SpeechVoice {
  id: string
  label?: string
}

/** A change to the computer's own speech settings (`speech.configure`). */
export interface SpeechConfig {
  speed?: number
  voice?: { selection: SpeechChoice; voice: string }
  language?: string
}

/** An online provider a computer can listen or speak with, as it lists them. Never says anything of a key. */
export interface SpeechConnection {
  id: string
  label: string
  use: 'listen' | 'speak' | 'both'
  /** It has a key of its own for speech, which this phone can replace or take away. Without it, it is set up under Providers there. */
  own?: boolean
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
  /** `stopped`: a recording the computer will not take any more (whose device this is has changed); never sent again. */
  constructor(readonly code: SpeechErrorCode, message: string, readonly stopped = false) {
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
  /**
   * Whose the phone was when the person began to speak, for a recording sent to this computer only later (a fallback):
   * a change since then ends it before anything goes. Left out, it is what this computer says as the recording starts.
   */
  began?: Access
}

/**
 * One piece of a clip as it arrives from the computer. A clip's pieces join, in order, into the clip's file; `last` marks
 * the piece that completes it. The computer cuts a clip into pieces only to send it, at no sound boundary.
 */
export interface SpeechClipPart {
  /** The clip this piece belongs to (`SpeechClip.index`). */
  index: number
  bytes: Uint8Array
  last: boolean
  mimeType: string
  rate: number
}

export interface SpeakOptions {
  onClip: (clip: SpeechClip) => void
  /**
   * Each piece of a clip as it arrives, before `onClip` gives the whole clip, so playback can start sooner. Optional:
   * a speech that has no pieces gives only `onClip`.
   */
  onClipPart?: (part: SpeechClipPart) => void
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
  /** Stops a download on the computer, also one this phone did not start. */
  cancelDownload?(kind: SpeechKind, modelId: string): Promise<void>
  /** Takes a downloaded model off the computer. */
  remove?(kind: SpeechKind, modelId: string): Promise<LocalModelState>
  /** Changes the computer's own voice, speed or language. */
  configure?(change: SpeechConfig): Promise<void>
  /** The online providers it can use for speech. */
  connections?(): Promise<SpeechConnection[]>
  /**
   * Gives the computer a provider's API key for speech, or with `replace` another one; null disconnects the provider. The
   * key goes to that computer in this one call: the phone keeps none of it, and no answer has it.
   */
  setKey?(providerId: string, apiKey: string | null, replace: boolean): Promise<void>
  /** Starts sending a recording in `mimeType`; `onWords` gets all the words so far as they come. */
  startRecording(mimeType: string, onWords: (words: SentWords) => void, options?: RecordingOptions): SpeechRecording
  /**
   * The thread's computer's waiting sound switch (`processingCues`), asked of it apart, when `readAloud` (options this
   * speech gave) came from another computer. Absent, or undefined, when `readAloud`'s own switch is the thread's
   * computer's, or there is no thread's computer.
   */
  threadProcessingCues?(readAloud: SpeechOptions): Promise<boolean | undefined> | undefined
  /** What the computer lets whoever holds this phone do now (the last known while offline); absent when it is not known. */
  whose?(): Access | undefined
  /**
   * Whose the phone is, and every change seen to it, on each computer a recording may go to, as one value: a recording
   * held on the phone since another value goes nowhere. Absent or undefined when not known.
   */
  handoverKey?(): string | undefined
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
  /** How its calls reach the computer, for `ComputerStore.speech`; absent without a link (the fake one). */
  readonly rpc?: SpeechRpc
}

/** `beforeSend` runs right before the call goes, after any wait for a link; it may throw to stop it. */
export type SpeechRpcOptions = RpcOptions & { beforeSend?: () => void }
export type SpeechRpc = (method: string, params: unknown, options?: SpeechRpcOptions) => Promise<unknown>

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
    // A stopped recording says so in the phone's own words: a refusal passed on from another computer could name it.
    if (value.stopped === true) throw new SpeechError(code, CHANGED_HANDS, true)
    throw new SpeechError(code, typeof value.error === 'string' && value.error ? value.error : 'The computer could not do that.')
  }
  return value
}

/** Reasons of a `forbidden` from a computer that knows the method but does not let this phone use it now. */
const NO_ACCESS_REASONS: ReadonlySet<string> = new Set(['off', 'read_only'])
const NO_ACCESS_MESSAGE = 'This computer no longer lets this phone send this recording.'

/**
 * An older Mousse on the computer does not know these methods (a `forbidden` without a reason, or `not_offered` or
 * `unknown`). One that does not let this phone in now (`off`, `read_only`) is left as it is: that is no access, which an
 * update would not change.
 */
function unsupported(error: unknown): never {
  if (error instanceof NetError && error.code === 'forbidden' && !NO_ACCESS_REASONS.has(error.reason ?? ''))
    throw new SpeechError('unsupported', 'Update Mousse on this computer to use voice from your phone.')
  throw error
}

/**
 * The computer does not let this phone in, or not any more: a `forbidden` with `off` or `read_only`, `access_denied`, or a
 * pairing that is gone; also a `forbidden` that gives no reason (seen as "unsupported" here), which an older Mousse sends.
 * Of a computer that has sound of the recording, the shared sender makes it a final no; else it may go elsewhere.
 */
function recordingNoAccess(error: unknown): boolean {
  if (error instanceof SpeechError) return error.code === 'unsupported'
  if (!(error instanceof NetError)) return false
  return (error.code === 'forbidden' && NO_ACCESS_REASONS.has(error.reason ?? '')) || error.code === 'access_denied' || isComputerAccessLoss(error.code)
}

/** The computer's own words for a recording it stopped because the device changed hands (mousse SpeechRelay). */
export const CHANGED_HANDS = 'This recording was stopped, because whose device this is has changed. Say it again.'

/**
 * Whether a `handoverKey` moved since `began`: a part (one per computer, `|` between) known then and different now. A
 * part not known then, or not known now, says nothing.
 */
export function handedOver(began: string | undefined, now: string | undefined): boolean {
  if (began === undefined || now === undefined) return false
  const then = began.split('|')
  const later = now.split('|')
  return then.some((part, index) => part !== '' && (later[index] ?? '') !== '' && later[index] !== part)
}

/** Whose a phone is on a computer and every change it saw, as one value to compare; undefined when not known. */
export function holderKey(access: Access | undefined): string | undefined {
  return access && `${access.generation ?? 0}:${access.isMe ? 'me' : 'other'}:${access.level}`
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

function languages(rows: readonly unknown[]): SpeechLanguage[] {
  return rows.flatMap((row): SpeechLanguage[] =>
    isObject(row) && typeof row.id === 'string' ? [{ id: row.id, language: text(row.language) || row.id, bytes: Number(row.bytes) || 0, state: state(row.state) }] : [])
}

function providerModels(value: unknown): SpeechProviderModel[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((row): SpeechProviderModel[] =>
    isObject(row) && typeof row.providerId === 'string' && typeof row.modelId === 'string'
      ? [{ providerId: row.providerId, providerLabel: text(row.providerLabel) || row.providerId, modelId: row.modelId, label: text(row.label) || row.modelId }]
      : [])
}

function voices(ids: unknown, labels: unknown): SpeechVoice[] {
  if (!Array.isArray(ids)) return []
  return ids.flatMap((id, index): SpeechVoice[] => {
    if (typeof id !== 'string' || !id) return []
    const label = Array.isArray(labels) ? text(labels[index]) : ''
    return [{ id, ...(label ? { label } : {}) }]
  })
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
/**
 * Whether `error` ended a recording for good, so nothing sends it again, not even to another computer: whose device this
 * is has changed (`stopped` from the computer, or seen on this phone), or the computer had sound of it and then stopped
 * letting this phone in. Busy, no model, unavailable, unsupported, a plain failure and a broken link (`cancelled` too)
 * are sent again as before, and a no from a computer that never had any of it may go elsewhere.
 */
export function finalRecordingError(error: unknown): boolean {
  return error instanceof SpeechError && error.stopped
}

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
  /** `access` is what the computer lets whoever holds this phone do now (the last known while offline). */
  constructor(readonly rpc: SpeechRpc, private readonly link?: () => unknown, private readonly access?: () => Access | undefined) {}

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
    const named = kind === 'readAloud' ? voices(value.modelVoices, value.modelVoiceLabels) : []
    const onlyWhenPicked = providerModels(value.onlyWhenPicked)
    return {
      kind,
      selection: selection(value.selection),
      ...(typeof value.voice === 'string' ? { voice: value.voice } : {}),
      ...(typeof value.speed === 'number' ? { speed: value.speed } : {}),
      ...(kind === 'readAloud' && typeof value.processingCues === 'boolean' ? { processingCues: value.processingCues } : {}),
      ...(warmKeepsListening ? { warmKeepsListening } : {}),
      ...(takesVoice ? { takesVoice } : {}),
      ...(named.length > 0 ? { voices: named } : {}),
      ...(kind === 'dictation' && typeof value.language === 'string' ? { language: value.language } : {}),
      ...(value.runsElsewhere === true ? { runsElsewhere: true } : {}),
      ...(typeof value.serveRemoteSpeech === 'boolean' ? { shares: value.serveRemoteSpeech } : {}),
      providers: providerModels(value.providers),
      ...(onlyWhenPicked.length > 0 ? { onlyWhenPicked } : {}),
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
                  ...(Array.isArray(row.languages) ? { languages: languages(row.languages) } : {}),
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

  async cancelDownload(kind: SpeechKind, modelId: string): Promise<void> {
    answer(await this.rpc('speech.cancelDownload', { kind, modelId }, { idem: crypto.randomUUID() }).catch(unsupported), 'speech.cancelDownload')
  }

  async remove(kind: SpeechKind, modelId: string): Promise<LocalModelState> {
    return state(answer(await this.rpc('speech.delete', { kind, modelId }, { idem: crypto.randomUUID() }).catch(unsupported), 'speech.delete').state)
  }

  async configure(change: SpeechConfig): Promise<void> {
    answer(await this.rpc('speech.configure', change, { idem: crypto.randomUUID() }).catch(unsupported), 'speech.configure')
  }

  async connections(): Promise<SpeechConnection[]> {
    const value = answer(await this.rpc('providers.speechConnections', {}), 'providers.speechConnections')
    return (Array.isArray(value.connections) ? value.connections : []).flatMap((row): SpeechConnection[] =>
      isObject(row) && typeof row.id === 'string' && row.id
        ? [{ id: row.id, label: text(row.label) || row.id, use: row.use === 'listen' || row.use === 'speak' ? row.use : 'both', ...(row.own === true ? { own: true } : {}) }]
        : [])
  }

  async setKey(providerId: string, apiKey: string | null, replace: boolean): Promise<void> {
    answer(await this.rpc('providers.setSpeechKey', { providerId, apiKey, replace }, { idem: crypto.randomUUID() }), 'providers.setSpeechKey')
  }

  whose(): Access | undefined {
    return this.access?.()
  }

  handoverKey(): string | undefined {
    return holderKey(this.access?.())
  }

  startRecording(mimeType: string, onWords: (words: SentWords) => void, recording: RecordingOptions = {}): SpeechRecording {
    // Whose this phone is, and how far it may act, as the person began (the last known, when offline then).
    const began = recording.began ?? this.access?.()
    /** The phone is somebody else's by now, or may no longer act: nothing more of this recording may go. */
    const sameHands = () => {
      const now = began && this.access?.()
      if (now && (now.isMe !== began.isMe || now.level !== 'full' || (now.generation ?? 0) !== (began.generation ?? 0))) throw new SpeechError('failed', CHANGED_HANDS, true)
    }
    return new RecordingSender({
      call: async (method, params, options) => {
        sameHands()
        // Decided again on each call: one made again after a reconnect may reach another Mousse, which may refuse the key.
        const voice = method === 'speech.listen' && recording.voice === true && this.takesVoice()
        let raw: unknown
        try {
          // Asked again right before it goes, also after waiting for a link: whose the phone is may change meanwhile.
          raw = await this.rpc(method, voice ? { ...params, voice: true } : params, { ...options, deadlineMs: method === 'speech.listen' ? LISTEN_DEADLINE_MS : UPLOAD_DEADLINE_MS, beforeSend: sameHands })
        } catch (error) {
          unsupported(error)
        }
        try {
          return answer(raw, method)
        } catch (error) {
          // A Mousse from before `stopped` says the same in words only.
          if (error instanceof SpeechError && !error.stopped && error.message === CHANGED_HANDS) throw new SpeechError(error.code, error.message, true)
          throw error
        }
      },
      linkBroke,
      final: (error) => finalRecordingError(error) || recordingNoAccess(error),
      noAccess: recordingNoAccess,
      // The phone's own sentence, never the refusal's words, which could name somebody.
      ended: () => new SpeechError('failed', NO_ACCESS_MESSAGE, true),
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
        const bytes = base64ToBytes(data.data)
        list.push(bytes)
        parts.set(clip, list)
        const last = data.last === true
        const rate = typeof data.rate === 'number' && data.rate > 0 && data.rate <= 4 ? data.rate : 1
        const mimeType = text(data.mimeType) || 'audio/wav'
        options.onClipPart?.({ index: clip, bytes, last, mimeType, rate })
        if (!last) return
        parts.delete(clip)
        options.onClip({ index: clip, bytes: joinBytes(list), mimeType, rate })
      },
    }).catch(unsupported)
    answer(value, 'speech.speak')
  }
}
