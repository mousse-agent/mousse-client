import { useEffect, useRef, useState } from 'react'
import { MAX_RECORDING_BYTES, SpeechError, type ComputerSpeech, type SpeechRecordingUpload, type SpeechSelection } from '../../connection/speech'
import { errorMessage } from '../hooks/useAsync'
import { meterStream, type AudioLevels } from './audioLevels'
import { computerCannotDictate, downloadingText, firstDictationModel } from './firstModel'
import { readAloud } from './readAloud'
import { DeviceDictationError, SILENCE_LIMIT_MS, findDeviceRecognizer, giveOnlineConsent, onlineConsentGiven, type DeviceDictation, type DeviceRecognizer } from './deviceDictation'
import { dismissToastByKey, showToast } from '../toast/toastStore'

export const NO_SPEECH_MESSAGE = 'No speech was recognized'
/** Recordings stop on their own after this long, well inside the computer's size limit. */
export const MAX_RECORDING_SECONDS = 5 * 60
/**
 * The phone's recognizer listens through pauses until Done or Cancel; after this long with no new words it stops on
 * its own, as Done would, so a forgotten microphone does not listen on.
 */
export const MAX_SILENCE_SECONDS = SILENCE_LIMIT_MS / 1000
/** Opus at this rate keeps the words clear for the model and five minutes near 1.8 MB, under the computer's limit. */
export const AUDIO_BITS_PER_SECOND = 48_000
/**
 * The microphone as the desktop's dictation opens it: raw. Android's echo cancellation, noise suppression and gain
 * control are tuned for calls and smear the sounds a speech model needs, so they stay off.
 */
export const DICTATION_AUDIO: MediaTrackConstraints = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }
/** MediaRecorder hands over audio this often, so the upload runs while recording. */
export const TIMESLICE_MS = 1000
/** Formats the computer decodes, in order of preference (Android WebView records WebM/Opus). */
const MIME_TYPES = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm', 'audio/mp4']

/** Models confirmed per computer this session, so later recordings start at once. */
const modelKnown = new WeakMap<ComputerSpeech, boolean>()

/** A recorded chunk's bytes; FileReader covers web views whose Blob lacks arrayBuffer. */
export function blobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer().then((buffer) => new Uint8Array(buffer))
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
    reader.onerror = () => reject(reader.error ?? new Error('The recording could not be read.'))
    reader.readAsArrayBuffer(blob)
  })
}

export function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return undefined
  return MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type))
}

/** The desktop's microphone messages (voiceErrors), with where to allow it on a phone. */
export function microphoneError(error: unknown): string {
  const name = error && typeof error === 'object' && 'name' in error ? (error as { name: unknown }).name : undefined
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'Microphone access was denied. Allow it for Mousse in your phone settings (Apps, Mousse, Permissions), then retry.'
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return 'No microphone was found.'
  if (name === 'NotSupportedError') return 'Microphone recording is unavailable on this phone.'
  return 'Microphone recording failed. Check that no other app is using the microphone, then retry.'
}

type Pending = { type: 'record' } | { type: 'transcribe'; upload: SpeechRecordingUpload; mimeType: string }

interface Capture {
  recorder: MediaRecorder
  stream: MediaStream
  meter?: { stop(): void }
  upload: SpeechRecordingUpload
  /** Chunks are read in order before they go to the upload. */
  chain: Promise<void>
  discard: boolean
}

export type DictationPath = 'onDevice' | 'computer' | 'online' | 'none'

/**
 * Where dictation turns speech into text: the computer's dictation model when there is one, as on the
 * desktop, with the same model and the user's vocabulary (names like Mousse); else the phone's own
 * recognizer on the phone; and last the phone's online recognition service (which needs consent
 * first). When the computer then answers that it cannot dictate (computerCannotDictate), the phone's
 * recognizer takes over the same way.
 */
export function dictationPath(recognizer: DeviceRecognizer | null, speech: ComputerSpeech | undefined): DictationPath {
  if (speech) return 'computer'
  return phonePath(recognizer)
}

/** The phone's own recognizer: on the phone when it can, else its online service. */
function phonePath(recognizer: DeviceRecognizer | null): DictationPath {
  if (recognizer?.onDevice) return 'onDevice'
  if (recognizer?.online) return 'online'
  return 'none'
}

/**
 * The composer's microphone. As on the desktop (useDictation), it records and the computer's
 * dictation model turns the recording into text; the audio goes to the computer while recording.
 * With no model chosen on the computer yet, the first use picks one by the desktop's rule
 * (firstDictationModel) and asks only when there is none to pick. With no computer speech, or a
 * computer that cannot dictate, the phone's own recognizer turns speech into text instead. Hiding
 * the app or changing `scope` (the thread) throws away whatever is in progress.
 */
export function useDictation({ speech, disabled, scope, onTranscript }: { speech?: ComputerSpeech; disabled: boolean; scope?: string; onTranscript(text: string): void }) {
  const [recognizer, setRecognizer] = useState<DeviceRecognizer | null>(null)
  /** The recognizer once found, also by a tap that came before the lookup rendered, for the phone fallback. */
  const recognizerRef = useRef<DeviceRecognizer | null>(null)
  const listening = useRef<DeviceDictation | null>(null)
  /** Bumped whenever work in progress is thrown away; late results from an older attempt are dropped. */
  const attempt = useRef(0)
  const [consentOpen, setConsentOpen] = useState(false)
  const [isRecording, setIsRecording] = useState(false)
  const [recordingPending, setRecordingPending] = useState(false)
  const [transcribing, setTranscribing] = useState(false)
  const [partial, setPartial] = useState('')
  const [recordingDuration, setRecordingDuration] = useState(0)
  const [levels, setLevels] = useState<AudioLevels | null>(null)
  const [error, setError] = useState<string>()
  const [chooser, setChooser] = useState<Pending | null>(null)
  /** The first use's model download on the computer, in words, while it runs. */
  const [preparing, setPreparing] = useState<string | null>(null)
  const preparation = useRef<AbortController | null>(null)
  const capture = useRef<Capture | null>(null)
  const timer = useRef<ReturnType<typeof setInterval> | null>(null)
  const transcription = useRef<AbortController | null>(null)
  const mounted = useRef(true)
  const onTranscriptRef = useRef(onTranscript)
  onTranscriptRef.current = onTranscript

  useEffect(() => {
    let live = true
    void findDeviceRecognizer().then((found) => {
      recognizerRef.current = found
      if (live) setRecognizer(found)
    }, () => undefined)
    return () => { live = false }
  }, [])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      listening.current?.cancel()
      listening.current = null
      preparation.current?.abort()
      if (timer.current) clearInterval(timer.current)
      transcription.current?.abort()
      const current = capture.current
      if (current) {
        current.discard = true
        if (current.recorder.state !== 'inactive') current.recorder.stop()
        release(current)
      }
    }
  }, [])

  // A passing note ("No speech was heard") is a toast, over the composer.
  const showNotice = (message: string) => { showToast({ key: 'dictation', message }) }

  const transcribe = async (upload: SpeechRecordingUpload, mimeType: string) => {
    if (!speech) return
    const mine = attempt.current
    const controller = new AbortController()
    transcription.current = controller
    setTranscribing(true)
    setPartial('')
    try {
      const onPartial = (value: string) => { if (mounted.current && transcription.current === controller) setPartial(value) }
      const text = (await upload.transcribe(mimeType, { onPartial, signal: controller.signal })).trim()
      if (!mounted.current || controller.signal.aborted || attempt.current !== mine) return
      modelKnown.set(speech, true)
      if (text) onTranscriptRef.current(text)
      else showNotice(NO_SPEECH_MESSAGE)
    } catch (cause) {
      if (!mounted.current || controller.signal.aborted || attempt.current !== mine) return
      if (computerCannotDictate(cause) && usePhone()) return
      if (cause instanceof SpeechError && cause.code === 'no_model') {
        modelKnown.delete(speech)
        setChooser({ type: 'transcribe', upload, mimeType })
        return
      }
      setError(`Dictation failed: ${errorMessage(cause)}`)
    } finally {
      // Only the transcription still in hand clears the shared state: one cancelled earlier can settle while a newer
      // one runs (its audio may still be queued on the computer), and must leave that one's state alone.
      if (transcription.current === controller) {
        transcription.current = null
        if (mounted.current) {
          setTranscribing(false)
          setPartial('')
        }
      }
    }
  }

  const begin = async () => {
    if (!speech || capture.current) return
    const mine = attempt.current
    setRecordingPending(true)
    setError(undefined)
    dismissToastByKey('dictation')
    let stream: MediaStream | undefined
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new DOMException('Unavailable', 'NotSupportedError')
      // On Android this asks for the microphone permission the first time.
      stream = await navigator.mediaDevices.getUserMedia({ audio: DICTATION_AUDIO })
      if (!mounted.current || attempt.current !== mine) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }
      const mimeType = pickMimeType()
      const recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: AUDIO_BITS_PER_SECOND })
      const meter = meterStream(stream)
      const current: Capture = { recorder, stream, ...(meter ? { meter } : {}), upload: speech.startRecording(), chain: Promise.resolve(), discard: false }
      capture.current = current
      recorder.ondataavailable = (event) => {
        if (!event.data || event.data.size === 0 || current.discard) return
        const data = event.data
        current.chain = current.chain.then(async () => {
          if (current.discard) return
          current.upload.add(await blobBytes(data))
          if (current.upload.bytes >= MAX_RECORDING_BYTES * 0.95 && recorder.state === 'recording') recorder.stop()
        })
      }
      recorder.onerror = () => {
        current.discard = true
        finishCapture(current)
        if (mounted.current) setError(microphoneError(undefined))
      }
      recorder.onstop = () => {
        finishCapture(current)
        if (current.discard || !mounted.current) return
        const type = recorder.mimeType || mimeType || 'audio/webm'
        // Transcribing from here on, so the composer keeps the words' place while the last audio goes to the computer.
        setTranscribing(true)
        // Thrown away (hidden app, another thread, Stop transcribing) while the last audio was still queued: no text.
        void current.chain.then(
          () => { if (mounted.current && attempt.current === mine) void transcribe(current.upload, type) },
          () => {
            if (!mounted.current || attempt.current !== mine) return
            setTranscribing(false)
            setError(microphoneError(undefined))
          },
        )
      }
      const startedAt = Date.now()
      setRecordingDuration(0)
      setLevels(() => meter?.levels ?? null)
      recorder.start(TIMESLICE_MS)
      setIsRecording(true)
      timer.current = setInterval(() => {
        const seconds = Math.floor((Date.now() - startedAt) / 1000)
        setRecordingDuration(seconds)
        if (seconds >= MAX_RECORDING_SECONDS && recorder.state === 'recording') recorder.stop()
      }, 200)
    } catch (cause) {
      stream?.getTracks().forEach((track) => track.stop())
      capture.current = null
      if (mounted.current && attempt.current === mine) setError(microphoneError(cause))
    } finally {
      if (mounted.current) setRecordingPending(false)
    }
  }

  function release(current: Capture) {
    current.meter?.stop()
    current.stream.getTracks().forEach((track) => track.stop())
  }

  function finishCapture(current: Capture) {
    if (timer.current) clearInterval(timer.current)
    timer.current = null
    release(current)
    if (capture.current === current) capture.current = null
    if (mounted.current) {
      setIsRecording(false)
      setLevels(null)
    }
  }

  /** Listens with the phone's recognizer; on the phone only unless `online` was agreed to. */
  const listen = async (device: DeviceRecognizer, online: boolean) => {
    const mine = attempt.current
    const current = () => mounted.current && attempt.current === mine
    setRecordingPending(true)
    setError(undefined)
    dismissToastByKey('dictation')
    setPartial('')
    let session: DeviceDictation
    /** When words were last added, for the silence limit, and the most words heard so far. */
    let wordsAt = Date.now()
    let most = 0
    const onPartial = (text: string) => {
      if (!current()) return
      // Only added words count: a recognizer repeats or takes back the words it has while it listens to silence.
      const count = text.split(/\s+/).filter(Boolean).length
      if (count > most) wordsAt = Date.now()
      most = Math.max(most, count)
      setPartial(text)
    }
    try {
      session = await device.start({ onDevice: !online, onPartial })
    } catch (cause) {
      if (!current()) return
      setRecordingPending(false)
      return deviceFailed(cause, device, online)
    }
    if (!current()) return session.cancel()
    listening.current = session
    let ended = false
    // The timer and the recording state wait for the microphone to open: Android's permission prompt can be up
    // first, and a denied or failed start shows no timer at all.
    const startTimer = () => {
      if (ended || !current()) return
      const startedAt = Date.now()
      wordsAt = startedAt
      setRecordingDuration(0)
      setRecordingPending(false)
      setIsRecording(true)
      setLevels(() => session.levels ?? null)
      timer.current = setInterval(() => {
        const seconds = Math.floor((Date.now() - startedAt) / 1000)
        setRecordingDuration(seconds)
        // Pauses never end dictation, and it has no length limit (nothing is uploaded); minutes with no new words stop
        // it as Done would.
        if (Date.now() - wordsAt >= MAX_SILENCE_SECONDS * 1000) stopRef.current()
      }, 200)
    }
    if (session.listening) void session.listening.then(startTimer)
    else startTimer()
    const finish = () => {
      ended = true
      if (timer.current) clearInterval(timer.current)
      timer.current = null
      if (listening.current === session) listening.current = null
      if (mounted.current) {
        setRecordingPending(false)
        setIsRecording(false)
        setTranscribing(false)
        setPartial('')
        setLevels(null)
      }
    }
    try {
      const text = await session.done
      if (!current()) return
      finish()
      if (text) onTranscriptRef.current(text)
    } catch (cause) {
      if (!current()) return
      finish()
      deviceFailed(cause, device, online)
    }
  }

  const deviceFailed = (cause: unknown, device: DeviceRecognizer, online: boolean) => {
    const code = cause instanceof DeviceDictationError ? cause.code : 'failed'
    if (code === 'no_speech') return showNotice(NO_SPEECH_MESSAGE)
    // On-phone recognition ran because the computer cannot dictate (or there is none), and failed too: the phone's
    // online service is the last choice, once agreed to.
    if (code !== 'denied' && !online && offerOnline(device)) return
    setError(cause instanceof Error ? cause.message : microphoneError(cause))
  }

  const start = async () => {
    if (disabled || isRecording || transcribing || recordingPending || capture.current || listening.current) return
    // The microphone should not hear a message being read aloud.
    readAloud.pause()
    const mine = attempt.current
    // Tapped before the phone's recognizer was looked up: wait for it rather than pick the computer.
    const device = recognizer ?? (await findDeviceRecognizer().catch(() => null))
    recognizerRef.current ??= device
    if (!mounted.current || attempt.current !== mine) return
    if (dictationPath(device, speech) === 'computer') return startComputer()
    usePhone(device)
  }

  /** Dictates with the phone's recognizer: on the phone when it can, else online once agreed to. False when it has none. */
  const usePhone = (device: DeviceRecognizer | null = recognizerRef.current): boolean => {
    const path = phonePath(device)
    if (path === 'onDevice') void listen(device!, false)
    else if (path === 'online') offerOnline(device)
    return path !== 'none'
  }

  /** Uses the phone's online recognizer, asking once first. False when the phone has none. */
  const offerOnline = (device: DeviceRecognizer | null = recognizerRef.current): boolean => {
    if (!device?.online) return false
    if (onlineConsentGiven()) void listen(device, true)
    else setConsentOpen(true)
    return true
  }

  /** Throws away whatever is in progress: listening, recording, or waiting for text. */
  const abandon = () => {
    attempt.current += 1
    setConsentOpen(false)
    setChooser(null)
    cancelPreparing()
    const session = listening.current
    listening.current = null
    if (session) {
      session.cancel()
      if (timer.current) clearInterval(timer.current)
      timer.current = null
      setIsRecording(false)
      setTranscribing(false)
      setPartial('')
      setLevels(null)
    }
    setRecordingPending(false)
    cancel()
  }
  const abandonRef = useRef(abandon)
  abandonRef.current = abandon

  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') abandonRef.current() }
    document.addEventListener('visibilitychange', onHide)
    return () => document.removeEventListener('visibilitychange', onHide)
  }, [])
  const firstScope = useRef(true)
  useEffect(() => {
    if (firstScope.current) { firstScope.current = false; return }
    abandonRef.current()
  }, [scope])

  /**
   * Starts recording. With no dictation model chosen on the computer yet, picks one first as the
   * desktop does, and asks only when there is none to pick.
   */
  const startComputer = async () => {
    if (!speech || capture.current || preparation.current) return
    setError(undefined)
    if (!modelKnown.get(speech)) {
      const mine = attempt.current
      const controller = new AbortController()
      // Held from the first look on, so a second tap meanwhile starts nothing.
      preparation.current = controller
      const current = () => mounted.current && attempt.current === mine && !controller.signal.aborted
      const release = () => { if (preparation.current === controller) preparation.current = null }
      setRecordingPending(true)
      let picked: SpeechSelection | null
      try {
        const options = await speech.options('dictation')
        if (!current()) return release()
        picked = options.selection ?? await firstDictationModel(speech, options, {
          signal: controller.signal,
          onDownloading: (label, state) => { if (current()) setPreparing(downloadingText(label, state)) },
        })
      } catch (cause) {
        release()
        if (!current()) return
        // A refusal can come mid-download: its progress line goes before the phone takes over or the error shows.
        setPreparing(null)
        setRecordingPending(false)
        if (computerCannotDictate(cause) && usePhone()) return
        setError(errorMessage(cause))
        return
      }
      release()
      if (!current()) return
      setPreparing(null)
      setRecordingPending(false)
      if (!picked) {
        setChooser({ type: 'record' })
        return
      }
      modelKnown.set(speech, true)
    }
    await begin()
  }

  /** Stops the first use's model download on the computer: nothing records and no chooser opens. */
  function cancelPreparing() {
    const controller = preparation.current
    if (!controller) return
    preparation.current = null
    controller.abort()
    setPreparing(null)
    setRecordingPending(false)
  }

  const stop = () => {
    const session = listening.current
    if (session) {
      session.stop()
      // The recognizer still has the last words to give: Transcribing until they come, with the words heard kept.
      if (timer.current) clearInterval(timer.current)
      timer.current = null
      setIsRecording(false)
      setTranscribing(true)
      setLevels(null)
    }
    const current = capture.current
    if (current?.recorder.state === 'recording') current.recorder.stop()
  }
  const stopRef = useRef(stop)
  stopRef.current = stop

  /** Throws the recording away, or stops waiting for its text. */
  const cancel = () => {
    if (listening.current) {
      listening.current.cancel()
      return
    }
    // Audio still on its way to the computer is dropped with the recording.
    attempt.current += 1
    const current = capture.current
    if (current) {
      current.discard = true
      if (current.recorder.state !== 'inactive') current.recorder.stop()
      else finishCapture(current)
    }
    transcription.current?.abort()
    transcription.current = null
    setTranscribing(false)
    setPartial('')
  }

  return {
    available: !!speech || !!recognizer,
    isRecording,
    recordingPending,
    transcribing,
    /** Text recognized so far: while the phone listens, or while the computer's model transcribes. */
    partial,
    recordingDuration,
    levels,
    error,
    dismissError: () => setError(undefined),
    /** While the computer downloads its first dictation model: what it downloads, and how far. */
    preparing,
    cancelPreparing,
    start: () => void start(),
    stop,
    cancel,
    /** The one-time question before audio goes to the phone's online recognition service. */
    onlineConsent: {
      open: consentOpen,
      accept: () => {
        setConsentOpen(false)
        giveOnlineConsent()
        void findDeviceRecognizer().then((device) => { if (device?.online && mounted.current) void listen(device, true) }, () => undefined)
      },
      decline: () => setConsentOpen(false),
    },
    chooser: {
      open: chooser !== null,
      continues: chooser !== null,
      close: () => setChooser(null),
      chosen: () => {
        const pending = chooser
        setChooser(null)
        if (speech) modelKnown.set(speech, true)
        if (pending?.type === 'record') void begin()
        else if (pending?.type === 'transcribe') void transcribe(pending.upload, pending.mimeType)
      },
    },
  }
}

export function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  const rest = Math.floor(seconds % 60)
  return `${minutes}:${rest.toString().padStart(2, '0')}`
}
