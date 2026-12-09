// Dictation with the phone's own speech recognizer, as in the mobile app (OsDictationSource): the
// OS recognizer through the app's MousseSpeech plugin on Android and iOS, the Web Speech API in a
// browser. On-device recognition keeps the audio on the phone; the online recognizers (Google's,
// Apple's or the browser's service) send it to that service and are used only with consent.
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'

export type DeviceDictationErrorCode = 'denied' | 'no_speech' | 'unavailable' | 'failed'

export class DeviceDictationError extends Error {
  constructor(readonly code: DeviceDictationErrorCode, message: string) {
    super(message)
    this.name = 'DeviceDictationError'
  }
}

export interface DeviceDictation {
  /** Stops listening; `done` then settles with what was heard. */
  stop(): void
  /** Stops listening and throws the words away: `done` settles with '' at once. */
  cancel(): void
  /** The words heard, trimmed; '' when cancelled. Rejects with a DeviceDictationError. */
  readonly done: Promise<string>
  /**
   * Settles once the recognizer really listens (the microphone is open), after any permission prompt. Never settles
   * when it fails or is denied first. Absent: it listens as soon as start() returns.
   */
  readonly listening?: Promise<void>
  /** The microphone's loudness now, 0 (silent) to 1, for the recording wave. Absent: the recognizer gives none. */
  readonly levels?: () => readonly number[]
}

/** A promise that settles once, when `open` is first called. */
function opened(): { promise: Promise<void>; open(): void } {
  let open = () => undefined as void
  const promise = new Promise<void>((resolve) => { open = resolve })
  return { promise, open: () => open() }
}

export interface DeviceDictationOptions {
  /** Requires recognition on the phone; it fails rather than use an online service. */
  onDevice: boolean
  lang?: string
  onPartial?(text: string): void
}

export interface DeviceRecognizer {
  /** Recognition can run on the phone, with no audio leaving it. */
  onDevice: boolean
  /** An online recognition service is available (it receives the audio). */
  online: boolean
  start(options: DeviceDictationOptions): Promise<DeviceDictation>
}

/** After stop(), how long the recognizer has to deliver its final text before the words heard so far count. */
export const STOP_GRACE_MS = 4000

const language = (): string => (typeof navigator !== 'undefined' && navigator.language) || 'en-US'

const MESSAGES: Record<DeviceDictationErrorCode, string> = {
  denied: 'Speech recognition was denied. Allow the microphone and speech recognition for Mousse in your phone settings, then retry.',
  no_speech: 'No speech was recognized',
  unavailable: 'Speech recognition is unavailable on this phone right now.',
  failed: 'Speech recognition stopped unexpectedly. Retry.',
}

export const dictationError = (code: DeviceDictationErrorCode): DeviceDictationError => new DeviceDictationError(code, MESSAGES[code])

/** Maps a Web Speech error code to the error the composer shows. */
export function webSpeechError(code: string): DeviceDictationError {
  if (code === 'not-allowed' || code === 'service-not-allowed') return dictationError('denied')
  if (code === 'no-speech') return dictationError('no_speech')
  if (code === 'language-not-supported' || code === 'audio-capture' || code === 'network') return dictationError('unavailable')
  return dictationError('failed')
}

/**
 * One recognition's ending: settles once, whichever of the final text, an error, a cancel or the
 * stop timeout comes first; anything later is ignored.
 */
function ending(onSettle: () => void) {
  let settled = false
  let cancelled = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let resolve!: (text: string) => void
  let reject!: (error: unknown) => void
  const done = new Promise<string>((res, rej) => { resolve = res; reject = rej })
  const settle = (action: () => void) => {
    if (settled) return
    settled = true
    if (timer) clearTimeout(timer)
    onSettle()
    action()
  }
  return {
    done,
    get cancelled() { return cancelled },
    text: (text: string) => settle(() => resolve(cancelled ? '' : text.trim())),
    fail: (error: DeviceDictationError) => settle(() => reject(error)),
    cancel: () => { cancelled = true; settle(() => resolve('')) },
    /** Settles with `heard()` if the recognizer has not ended a while after stop. */
    armStopTimeout: (heard: () => string) => {
      if (settled || timer) return
      timer = setTimeout(() => settle(() => resolve(heard().trim())), STOP_GRACE_MS)
    },
  }
}

// ---- Web Speech API ----

interface WebRecognitionResult { readonly isFinal: boolean; readonly length: number; readonly [index: number]: { transcript: string } }
interface WebRecognitionEvent { readonly resultIndex: number; readonly results: { readonly length: number; readonly [index: number]: WebRecognitionResult } }
interface WebRecognition {
  lang: string
  continuous: boolean
  interimResults: boolean
  processLocally?: boolean
  onresult: ((event: WebRecognitionEvent) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  onaudiostart?: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}
interface WebRecognitionConstructor {
  new (): WebRecognition
  available?(options: { langs: string[]; processLocally: boolean }): Promise<string>
}

function webRecognition(): WebRecognitionConstructor | undefined {
  if (typeof window === 'undefined') return undefined
  const scope = window as unknown as { SpeechRecognition?: WebRecognitionConstructor; webkitSpeechRecognition?: WebRecognitionConstructor }
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition
}

function startWeb(Recognition: WebRecognitionConstructor, options: DeviceDictationOptions): DeviceDictation {
  const recognition = new Recognition()
  recognition.lang = options.lang ?? language()
  recognition.continuous = true
  recognition.interimResults = true
  if (options.onDevice) recognition.processLocally = true
  let finalText = ''
  let interim = ''
  let failure: DeviceDictationError | null = null
  const heard = () => finalText + interim
  const live = opened()
  recognition.onaudiostart = live.open
  const end = ending(() => {
    recognition.onaudiostart = null
    recognition.onresult = null
    recognition.onerror = null
    recognition.onend = null
  })
  recognition.onresult = (event) => {
    live.open()
    interim = ''
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const result = event.results[index]!
      const text = result[0]?.transcript ?? ''
      if (result.isFinal) finalText += text
      else interim += text
    }
    options.onPartial?.(heard().trim())
  }
  recognition.onerror = (event) => {
    if (event.error !== 'aborted') failure = webSpeechError(event.error)
  }
  recognition.onend = () => {
    const text = heard().trim()
    // A pause with nothing heard ends with no-speech; any words heard still count.
    if (failure && !(failure.code === 'no_speech' && text)) end.fail(failure)
    else end.text(text)
  }
  recognition.start()
  return {
    stop: () => { recognition.stop(); end.armStopTimeout(heard) },
    cancel: () => { end.cancel(); recognition.abort() },
    done: end.done,
    listening: live.promise,
  }
}

// ---- The app's MousseSpeech plugin (Android SpeechRecognizer, iOS SFSpeechRecognizer) ----

interface MousseSpeechPlugin {
  available(options: { language: string }): Promise<{ onDevice: boolean; online: boolean }>
  /** Settles once: with the final text, `cancelled`, or a rejection whose code is the error. */
  start(options: { language: string; onDevice: boolean }): Promise<{ text: string; cancelled?: boolean }>
  stop(): Promise<void>
  cancel(): Promise<void>
  /**
   * `partial`: words heard so far. `listening`: the recognizer opened the microphone (onReadyForSpeech), after any
   * permission prompt. `level`: the microphone's loudness, 0 to 1, a few times a second (Android's onRmsChanged).
   */
  addListener(event: 'partial' | 'listening' | 'level', listener: (data: { text?: string; level?: number }) => void): Promise<PluginListenerHandle>
}

/** A loudness older than this has gone quiet: the recognizer stopped sending levels. */
const LEVEL_STALE_MS = 400

let plugin: MousseSpeechPlugin | null = null
const nativeSpeech = (): MousseSpeechPlugin => (plugin ??= registerPlugin<MousseSpeechPlugin>('MousseSpeech'))

/** Maps the plugin's rejection to the error the composer shows. */
export function nativeError(error: unknown): DeviceDictationError {
  const code = error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : ''
  if (code === 'denied' || code === 'no_speech' || code === 'unavailable') return dictationError(code)
  if (code === 'busy') return dictationError('unavailable')
  return dictationError('failed')
}

/** Exposed for tests: drives a plugin with the MousseSpeech contract. */
export async function startNative(speech: MousseSpeechPlugin, options: DeviceDictationOptions): Promise<DeviceDictation> {
  let heard = ''
  let loudness = 0
  let loudAt = 0
  let partial: PluginListenerHandle | null = null
  let ready: PluginListenerHandle | null = null
  let level: PluginListenerHandle | null = null
  const live = opened()
  const end = ending(() => { void partial?.remove(); void ready?.remove(); void level?.remove() })
  try {
    ready = await speech.addListener('listening', () => live.open())
    partial = await speech.addListener('partial', (data) => {
      live.open()
      heard = data.text ?? ''
      options.onPartial?.(heard.trim())
    })
  } catch (error) {
    void ready?.remove()
    throw error
  }
  // The wave's level is optional: dictation runs without it.
  level = await speech.addListener('level', (data) => {
    loudness = Math.min(1, Math.max(0, Number(data.level) || 0))
    loudAt = Date.now()
  }).catch(() => null)
  speech.start({ language: options.lang ?? language(), onDevice: options.onDevice }).then(
    (result) => (result.cancelled ? end.cancel() : end.text(result.text || heard)),
    (error: unknown) => end.fail(nativeError(error)),
  )
  return {
    stop: () => {
      speech.stop().catch(() => undefined)
      end.armStopTimeout(() => heard)
    },
    cancel: () => {
      end.cancel()
      speech.cancel().catch(() => undefined)
    },
    done: end.done,
    listening: live.promise,
    levels: () => [Date.now() - loudAt < LEVEL_STALE_MS ? loudness : 0],
  }
}

let found: Promise<DeviceRecognizer | null> | null = null

/** The phone's recognizer and where it can run, when it has one. */
export function findDeviceRecognizer(): Promise<DeviceRecognizer | null> {
  found ??= (async (): Promise<DeviceRecognizer | null> => {
    if (Capacitor.isNativePlatform()) {
      try {
        const speech = nativeSpeech()
        const { onDevice, online } = await speech.available({ language: language() })
        return onDevice || online ? { onDevice, online, start: (options) => startNative(speech, options) } : null
      } catch {
        return null
      }
    }
    const Recognition = webRecognition()
    if (!Recognition) return null
    let onDevice = false
    try {
      onDevice = typeof Recognition.available === 'function' && (await Recognition.available({ langs: [language()], processLocally: true })) === 'available'
    } catch {
      onDevice = false
    }
    return { onDevice, online: true, start: async (options) => startWeb(Recognition, options) }
  })()
  return found
}

/** Forgets the recognizer found, for tests. */
export function resetDeviceRecognizer(): void {
  found = null
}

const CONSENT_KEY = 'mousse.dictation.onlineRecognizer'

/** True once the person agreed to send dictation audio to the phone's online recognition service. */
export function onlineConsentGiven(): boolean {
  try { return localStorage.getItem(CONSENT_KEY) === '1' } catch { return false }
}

export function giveOnlineConsent(): void {
  try { localStorage.setItem(CONSENT_KEY, '1') } catch { /* asked again next time */ }
}
