// Dictation with the phone's own speech recognizer, as in the mobile app (OsDictationSource): the
// OS recognizer through the Capacitor plugin on Android and iOS, the Web Speech API in a browser.
// The words never go to the computer, so this works without a dictation model chosen there.
import { Capacitor } from '@capacitor/core'
import { SpeechRecognition as NativeRecognition } from '@capacitor-community/speech-recognition'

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
  /** Stops listening and throws the words away (`done` settles with ''). */
  cancel(): void
  /** The words heard, trimmed; '' when cancelled. Rejects with a DeviceDictationError. */
  readonly done: Promise<string>
}

export interface DeviceDictationOptions {
  lang?: string
  onPartial?(text: string): void
}

/** The OS recognizer (on the phone where the OS can), the browser's on the phone, or the browser's online one. */
export type DeviceRecognizerKind = 'native' | 'onDevice' | 'online'

export interface DeviceRecognizer {
  kind: DeviceRecognizerKind
  start(options: DeviceDictationOptions): Promise<DeviceDictation>
}

const language = (): string => (typeof navigator !== 'undefined' && navigator.language) || 'en-US'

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

/** Maps a Web Speech error code to the error the composer shows. */
export function webSpeechError(code: string): DeviceDictationError {
  if (code === 'not-allowed' || code === 'service-not-allowed')
    return new DeviceDictationError('denied', 'Speech recognition was denied. Allow the microphone for Mousse, then retry.')
  if (code === 'no-speech') return new DeviceDictationError('no_speech', 'No speech was recognized')
  if (code === 'language-not-supported' || code === 'audio-capture' || code === 'network')
    return new DeviceDictationError('unavailable', 'Speech recognition is unavailable on this phone right now.')
  return new DeviceDictationError('failed', 'Speech recognition stopped unexpectedly. Retry.')
}

function startWeb(Recognition: WebRecognitionConstructor, onDevice: boolean, options: DeviceDictationOptions): DeviceDictation {
  const recognition = new Recognition()
  recognition.lang = options.lang ?? language()
  recognition.continuous = true
  recognition.interimResults = true
  if (onDevice) recognition.processLocally = true
  let finalText = ''
  let interim = ''
  let cancelled = false
  let failure: DeviceDictationError | null = null
  const done = new Promise<string>((resolve, reject) => {
    recognition.onresult = (event) => {
      interim = ''
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index]!
        const text = result[0]?.transcript ?? ''
        if (result.isFinal) finalText += text
        else interim += text
      }
      options.onPartial?.((finalText + interim).trim())
    }
    recognition.onerror = (event) => {
      if (event.error === 'aborted') return
      failure = webSpeechError(event.error)
    }
    recognition.onend = () => {
      if (cancelled) return resolve('')
      const text = (finalText + interim).trim()
      // A pause with nothing heard ends with no-speech; any words heard still count.
      if (failure && !(failure.code === 'no_speech' && text)) return reject(failure)
      resolve(text)
    }
  })
  recognition.start()
  return {
    stop: () => recognition.stop(),
    cancel: () => { cancelled = true; recognition.abort() },
    done,
  }
}

// ---- Capacitor plugin (Android SpeechRecognizer, iOS SFSpeechRecognizer) ----

async function startNative(options: DeviceDictationOptions): Promise<DeviceDictation> {
  let permission = await NativeRecognition.checkPermissions()
  if (permission.speechRecognition !== 'granted') permission = await NativeRecognition.requestPermissions()
  if (permission.speechRecognition !== 'granted')
    throw new DeviceDictationError('denied', 'Speech recognition was denied. Allow the microphone and speech recognition for Mousse in your phone settings, then retry.')
  let heard = ''
  let cancelled = false
  let settle: { resolve(text: string): void; reject(error: unknown): void } | null = null
  const done = new Promise<string>((resolve, reject) => { settle = { resolve, reject } })
  const partial = await NativeRecognition.addListener('partialResults', (data) => {
    heard = data.matches?.[0] ?? heard
    options.onPartial?.(heard.trim())
  })
  const listening = await NativeRecognition.addListener('listeningState', (data) => {
    if (data.status === 'stopped') finish()
  })
  let finished = false
  function finish(error?: unknown) {
    if (finished) return
    finished = true
    void partial.remove()
    void listening.remove()
    if (cancelled) return settle!.resolve('')
    const text = heard.trim()
    if (error && !text) return settle!.reject(nativeError(error))
    settle!.resolve(text)
  }
  // With partial results on, start() returns at once and the words arrive as partial results.
  NativeRecognition.start({ language: options.lang ?? language(), maxResults: 1, partialResults: true, popup: false }).then(
    (result) => { if (result?.matches?.[0]) heard = result.matches[0] },
    (error: unknown) => finish(error),
  )
  const end = () => { void NativeRecognition.stop().catch(() => undefined).finally(() => finish()) }
  return {
    stop: end,
    cancel: () => { cancelled = true; end() },
    done,
  }
}

function nativeError(error: unknown): DeviceDictationError {
  const message = error instanceof Error ? error.message : String(error)
  if (/no match|no speech|didn't understand/i.test(message)) return new DeviceDictationError('no_speech', 'No speech was recognized')
  if (/permission|denied|not authorized/i.test(message)) return webSpeechError('not-allowed')
  if (/not available|unavailable|busy|network/i.test(message)) return webSpeechError('network')
  return webSpeechError('')
}

let found: Promise<DeviceRecognizer | null> | null = null

/**
 * The phone's recognizer, when it has one. On Android and iOS that is the OS recognizer (which
 * runs on the phone where the OS can, and may otherwise use the platform's online service). In a
 * browser it is the Web Speech API: `onDevice` when the browser can recognize this language
 * locally, else `online`.
 */
export function findDeviceRecognizer(): Promise<DeviceRecognizer | null> {
  found ??= (async (): Promise<DeviceRecognizer | null> => {
    if (Capacitor.isNativePlatform()) {
      try {
        const { available } = await NativeRecognition.available()
        return available ? { kind: 'native', start: startNative } : null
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
    return { kind: onDevice ? 'onDevice' : 'online', start: async (options) => startWeb(Recognition, onDevice, options) }
  })()
  return found
}

/** Forgets the recognizer found, for tests. */
export function resetDeviceRecognizer(): void {
  found = null
}
