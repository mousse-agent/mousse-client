import { useEffect, useRef, useState } from 'react'
import { MAX_RECORDING_BYTES, SpeechError, type ComputerSpeech, type SpeechRecordingUpload, type SpeechSelection } from '../../connection/speech'
import { errorMessage } from '../hooks/useAsync'
import { meterStream, type AudioLevels } from './audioLevels'
import { computerCannotDictate, downloadingText, firstDictationModel } from './firstModel'
import { readAloud } from './readAloud'
import { dismissToastByKey, showToast } from '../toast/toastStore'

import { DEFAULT_ENDPOINTER } from './voiceActivity'

export const NO_SPEECH_MESSAGE = 'No speech was recognized'
/** Dictation runs only on a computer's speech model; the phone records and plays audio, nothing more. */
export const NO_COMPUTER_MESSAGE = 'No computer is available for dictation.'
export const CANNOT_DICTATE_MESSAGE = 'The computer can’t do dictation right now.'
const CHOOSE_MODEL_MESSAGE = 'Choose a dictation model to turn the recording into text.'
/** Recordings stop on their own after this long, well inside the computer's size limit. */
export const MAX_RECORDING_SECONDS = 5 * 60
/** Opus at this rate keeps the words clear for the model and five minutes near 1.8 MB, under the computer's limit. */
export const AUDIO_BITS_PER_SECOND = 48_000
/**
 * The microphone as the desktop's dictation opens it: raw. Android's echo cancellation, noise suppression and gain
 * control are tuned for calls and smear the sounds a speech model needs, so they stay off.
 */
export const DICTATION_AUDIO: MediaTrackConstraints = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }
/** MediaRecorder hands over audio this often, so the upload runs while recording. */
export const TIMESLICE_MS = 250
/** After Stop, recording keeps running this long so a final syllable tapped on Stop is not clipped. */
export const RECORDING_TAIL_MS = 200
/** Maximum post-stop tail when speech is still audible on the microphone meter. */
export const MAX_RECORDING_TAIL_MS = 500
/** How often the post-stop tail re-checks whether speech is still sounding. */
const TAIL_STEP_MS = 50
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

/** A recording the computer could not turn into text: kept on the phone so Retry can send it again. */
interface Kept {
  chunks: Uint8Array[]
  mimeType: string
}

type Pending = { type: 'record' } | { type: 'transcribe'; upload: SpeechRecordingUpload; mimeType: string; kept: Kept }

interface Capture {
  recorder: MediaRecorder
  stream: MediaStream
  meter?: { loudness(): number; stop(): void }
  upload: SpeechRecordingUpload
  /** Every chunk recorded, kept until the text lands, so a failed transcription can be sent again. */
  chunks: Uint8Array[]
  /** Chunks are read in order before they go to the upload. */
  chain: Promise<void>
  discard: boolean
  stopping: boolean
  tailTimer: ReturnType<typeof setTimeout> | null
}

/** Why the computer could not dictate, in words. */
function failureMessage(cause: unknown): string {
  return computerCannotDictate(cause) ? CANNOT_DICTATE_MESSAGE : `Dictation failed: ${errorMessage(cause)}`
}

/**
 * The composer's microphone. As on the desktop (useDictation), it records and the computer's
 * dictation model turns the recording into text; the audio goes to the computer while recording.
 * With no model chosen on the computer yet, the first use picks one by the desktop's rule
 * (firstDictationModel) and asks only when there is none to pick. The phone never turns speech into
 * text itself: with no computer speech, or a computer that fails, it says so, and a recording that
 * could not be turned into text is kept for Retry. Hiding the app or changing `scope` (the thread)
 * throws away whatever is in progress.
 */
export function useDictation({ speech, disabled, scope, onTranscript }: { speech?: ComputerSpeech; disabled: boolean; scope?: string; onTranscript(text: string): void }) {
  /** Bumped whenever work in progress is thrown away; late results from an older attempt are dropped. */
  const attempt = useRef(0)
  const [isRecording, setIsRecording] = useState(false)
  const [recordingPending, setRecordingPending] = useState(false)
  const [transcribing, setTranscribing] = useState(false)
  const [partial, setPartial] = useState('')
  const [recordingDuration, setRecordingDuration] = useState(0)
  const [levels, setLevels] = useState<AudioLevels | null>(null)
  const [error, setError] = useState<string>()
  const [kept, setKept] = useState<Kept | null>(null)
  const [chooser, setChooserState] = useState<Pending | null>(null)
  /** The chooser's question now, so a choice that lands after it was closed or asked again continues nothing. */
  const chooserRef = useRef<Pending | null>(null)
  const setChooser = (pending: Pending | null) => {
    chooserRef.current = pending
    setChooserState(pending)
  }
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
    mounted.current = true
    return () => {
      mounted.current = false
      preparation.current?.abort()
      if (timer.current) clearInterval(timer.current)
      transcription.current?.abort()
      const current = capture.current
      if (current) {
        current.discard = true
        clearTail(current)
        if (current.recorder.state !== 'inactive') current.recorder.stop()
        release(current)
      }
    }
  }, [])

  // A passing note ("No speech was heard") is a toast, over the composer.
  const showNotice = (message: string) => { showToast({ key: 'dictation', message }) }

  /**
   * Says why dictation failed. `recording` replaces the one kept for Retry (null drops it); left out, a recording
   * already kept stays, so a failed start never loses it.
   */
  const fail = (message: string, recording: Kept | null = kept) => {
    setKept(recording)
    setError(recording ? `${message} The recording is kept.` : message)
  }

  const transcribe = async (upload: SpeechRecordingUpload, mimeType: string, recording: Kept) => {
    if (!speech) return fail(NO_COMPUTER_MESSAGE, recording)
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
      setKept(null)
      if (text) onTranscriptRef.current(text)
      else showNotice(NO_SPEECH_MESSAGE)
    } catch (cause) {
      if (!mounted.current || controller.signal.aborted || attempt.current !== mine) return
      if (cause instanceof SpeechError && cause.code === 'no_model') {
        modelKnown.delete(speech)
        setChooser({ type: 'transcribe', upload, mimeType, kept: recording })
        return
      }
      // Nothing reached the computer: there is nothing to send again.
      const keep = recording.chunks.length > 0 && !(cause instanceof SpeechError && cause.code === 'invalid')
      fail(failureMessage(cause), keep ? recording : null)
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

  /** Sends a kept recording to the computer again, in a new upload. */
  const resend = () => {
    const recording = kept
    if (!recording || disabled || capture.current || transcription.current) return
    setError(undefined)
    dismissToastByKey('dictation')
    if (!speech) return fail(NO_COMPUTER_MESSAGE, recording)
    const upload = speech.startRecording()
    for (const chunk of recording.chunks) upload.add(chunk)
    void transcribe(upload, recording.mimeType, recording)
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
      const current: Capture = {
        recorder,
        stream,
        ...(meter ? { meter } : {}),
        upload: speech.startRecording(),
        chunks: [],
        chain: Promise.resolve(),
        discard: false,
        stopping: false,
        tailTimer: null,
      }
      capture.current = current
      recorder.ondataavailable = (event) => {
        if (!event.data || event.data.size === 0 || current.discard) return
        const data = event.data
        current.chain = current.chain.then(async () => {
          if (current.discard) return
          const bytes = await blobBytes(data)
          current.chunks.push(bytes)
          current.upload.add(bytes)
          if (current.upload.bytes >= MAX_RECORDING_BYTES * 0.95 && recorder.state === 'recording') recorder.stop()
        })
      }
      recorder.onerror = () => {
        current.discard = true
        finishCapture(current)
        if (mounted.current) {
          setTranscribing(false)
          setError(microphoneError(undefined))
        }
      }
      recorder.onstop = () => {
        finishCapture(current)
        if (current.discard || !mounted.current) return
        const type = recorder.mimeType || mimeType || 'audio/webm'
        // Transcribing from here on, so the composer keeps the words' place while the last audio goes to the computer.
        setTranscribing(true)
        // Thrown away (hidden app, another thread, Stop transcribing) while the last audio was still queued: no text.
        void current.chain.then(
          () => { if (mounted.current && attempt.current === mine) void transcribe(current.upload, type, { chunks: current.chunks, mimeType: type }) },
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
      // A new recording replaces a kept one only once it runs: a microphone that fails to open keeps it for Retry.
      setKept(null)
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

  function clearTail(current: Capture) {
    if (current.tailTimer !== null) {
      clearTimeout(current.tailTimer)
      current.tailTimer = null
    }
  }

  function release(current: Capture) {
    current.meter?.stop()
    current.stream.getTracks().forEach((track) => track.stop())
  }

  function finishCapture(current: Capture) {
    clearTail(current)
    if (timer.current) clearInterval(timer.current)
    timer.current = null
    release(current)
    if (capture.current === current) capture.current = null
    if (mounted.current) {
      setIsRecording(false)
      setLevels(null)
    }
  }

  const start = () => {
    if (disabled || isRecording || transcribing || recordingPending || capture.current) return
    dismissToastByKey('dictation')
    if (!speech) return fail(NO_COMPUTER_MESSAGE)
    // The microphone should not hear a message being read aloud.
    readAloud.pause()
    void startComputer()
  }

  /** Throws away whatever is in progress: recording, or waiting for text. */
  const abandon = () => {
    attempt.current += 1
    setChooser(null)
    cancelPreparing()
    setRecordingPending(false)
    cancel()
  }
  const abandonRef = useRef(abandon)

  // A kept recording is never left out of sight: whenever nothing runs or asks (a start cancelled or refused, a
  // resend or its chooser cut short by hiding the app), Retry and Dismiss show again.
  const idle = !isRecording && !recordingPending && !transcribing && chooser === null && preparing === null
  useEffect(() => {
    if (kept && idle && !error) setError(`Dictation stopped. The recording is kept.`)
  }, [kept, idle, error])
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
    // A recording kept for another thread is not sent from this one.
    setKept(null)
    setError(undefined)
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
        // A refusal can come mid-download: its progress line goes before the error shows.
        setPreparing(null)
        setRecordingPending(false)
        fail(computerCannotDictate(cause) ? CANNOT_DICTATE_MESSAGE : errorMessage(cause))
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
    const current = capture.current
    if (!current || current.stopping || current.discard || current.recorder.state !== 'recording') return
    current.stopping = true
    if (timer.current) clearInterval(timer.current)
    timer.current = null
    if (mounted.current) {
      setIsRecording(false)
      setLevels(null)
      setTranscribing(true)
    }
    const started = Date.now()
    const wait = (delay: number) => {
      current.tailTimer = setTimeout(() => {
        current.tailTimer = null
        if (current.discard || current.recorder.state !== 'recording') return
        const elapsed = Date.now() - started
        const speaking = (current.meter?.loudness() ?? 0) >= DEFAULT_ENDPOINTER.speechLevel
        if (speaking && elapsed < MAX_RECORDING_TAIL_MS) {
          wait(Math.min(TAIL_STEP_MS, MAX_RECORDING_TAIL_MS - elapsed))
          return
        }
        current.recorder.stop()
      }, delay)
    }
    wait(RECORDING_TAIL_MS)
  }

  /** Throws the recording away, or stops waiting for its text. */
  const cancel = () => {
    // Audio still on its way to the computer is dropped with the recording.
    attempt.current += 1
    const current = capture.current
    if (current) {
      current.discard = true
      clearTail(current)
      if (current.recorder.state !== 'inactive') current.recorder.stop()
      else finishCapture(current)
    }
    transcription.current?.abort()
    transcription.current = null
    setTranscribing(false)
    setPartial('')
  }

  return {
    isRecording,
    recordingPending,
    transcribing,
    /** Text recognized so far, while the computer's model transcribes. */
    partial,
    recordingDuration,
    levels,
    error,
    dismissError: () => {
      setError(undefined)
      setKept(null)
    },
    /** A recording the computer could not turn into text is kept: Retry sends it again instead of recording anew. */
    canResend: kept !== null,
    resend,
    /** While the computer downloads its first dictation model: what it downloads, and how far. */
    preparing,
    cancelPreparing,
    start,
    stop,
    /** Throws the recording away, or stops waiting for its text; a kept recording being sent again goes too. */
    cancel: () => {
      cancel()
      setKept(null)
    },
    chooser: {
      open: chooser !== null,
      continues: chooser !== null,
      /** The question the chooser is open for: pass it back to `chosen`. */
      pending: chooser,
      close: () => {
        const pending = chooserRef.current
        setChooser(null)
        // Closed without a model: the recording (this one, or one kept from before) waits for Retry.
        if (pending?.type === 'transcribe') fail(CHOOSE_MODEL_MESSAGE, pending.kept)
        else if (pending && kept) fail(CHOOSE_MODEL_MESSAGE)
      },
      /** A model was chosen for `asked`: continues only while the chooser is still open for that same question. */
      chosen: (asked: Pending | null = chooserRef.current) => {
        const pending = chooserRef.current
        if (!pending || pending !== asked) return
        setChooser(null)
        if (speech) modelKnown.set(speech, true)
        if (pending.type === 'record') void begin()
        else void transcribe(pending.upload, pending.mimeType, pending.kept)
      },
    },
  }
}

export function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  const rest = Math.floor(seconds % 60)
  return `${minutes}:${rest.toString().padStart(2, '0')}`
}
