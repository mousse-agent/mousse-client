// The microphone for Voice Mode: one stream held for the whole conversation, metered all the
// time (for the wave, end of speech and barge-in), recording one utterance at a time to the computer.
import { MAX_RECORDING_BYTES, type ComputerSpeech, type SpeechRecordingUpload } from '../../connection/speech'
import { meterStream, type AudioLevels } from './audioLevels'
import { AUDIO_BITS_PER_SECOND, blobBytes, pickMimeType } from './useDictation'

/** A recorded utterance, uploaded while it was recorded and ready to transcribe. */
export interface Utterance {
  upload: SpeechRecordingUpload
  mimeType: string
}

export interface VoiceMic {
  /** Loudness of the microphone right now, 0..1; 0 while muted. */
  loudness(): number
  /** Band levels for the wave. */
  readonly levels: AudioLevels | null
  /**
   * Starts recording an utterance. The audio stays on the phone until `commit`, so silence that
   * is thrown away never takes one of the computer's few upload slots.
   */
  record(): void
  /** Speech was heard: sends what was recorded so far, and the rest as it comes. */
  commit(): void
  /** True while an utterance is being recorded. */
  readonly recording: boolean
  /** Stops recording and hands over the utterance, once all of it is queued for upload. */
  finish(): Promise<Utterance | null>
  /** Stops recording and throws the utterance away. */
  discard(): void
  /** Mutes the microphone: nothing is heard or recorded until unmuted. */
  setMuted(muted: boolean): void
  /** Releases the microphone. */
  close(): void
}

interface Take {
  recorder: MediaRecorder
  /** Recorded audio kept on the phone until the take is committed. */
  held: Uint8Array[]
  upload: SpeechRecordingUpload | null
  chain: Promise<void>
  discard: boolean
  mimeType: string
  stopped: Promise<void>
}

/** How long the audio meter may take to start before voice chat gives up. */
const METER_START_MS = 1500

/**
 * Voice chat's microphone. Echo cancellation stays on, so the phone's own voice does not cut a reply short;
 * noise suppression and gain control stay off, since on Android they swallow the start of a short word.
 */
export const VOICE_AUDIO: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: false, autoGainControl: false, channelCount: 1 }

/** Recorded audio comes out this often: small pieces, so the end of a short turn goes out at once. */
export const VOICE_TIMESLICE_MS = 250

/**
 * Opens the microphone (on Android this asks for permission the first time). Throws the browser's
 * error. `onError` hears of a recorder that fails later.
 */
export async function openVoiceMic(speech: ComputerSpeech, options: { onError?(error: unknown): void } = {}): Promise<VoiceMic> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new DOMException('Unavailable', 'NotSupportedError')
  const stream = await navigator.mediaDevices.getUserMedia({ audio: VOICE_AUDIO })
  const release = () => { for (const track of stream.getTracks()) track.stop() }
  // Voice chat hears the end of a turn through the meter: without a running one it would listen for ever.
  const meter = meterStream(stream)
  if (!meter || !(await meter.ready(METER_START_MS))) {
    meter?.stop()
    release()
    throw new DOMException('The audio meter did not start', 'NotSupportedError')
  }
  const mimeType = pickMimeType()
  let take: Take | null = null
  /** Takes still stopping or draining: closing throws them away too. */
  const live = new Set<Take>()
  let muted = false
  let closed = false

  const stopTake = (current: Take) => {
    if (current.recorder.state !== 'inactive') current.recorder.stop()
  }

  const discard = () => {
    const current = take
    take = null
    if (!current) return
    current.discard = true
    stopTake(current)
  }

  const commit = (current: Take) => {
    if (current.upload || current.discard) return
    const upload = speech.startRecording()
    current.upload = upload
    for (const bytes of current.held) upload.add(bytes)
    current.held = []
  }

  return {
    loudness: () => (muted || closed ? 0 : meter.loudness()),
    levels: meter.levels,
    get recording() {
      return take !== null
    },
    record() {
      if (closed || take) return
      const recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: AUDIO_BITS_PER_SECOND })
      let stopped!: () => void
      const current: Take = {
        recorder,
        held: [],
        upload: null,
        chain: Promise.resolve(),
        discard: false,
        mimeType: mimeType ?? 'audio/webm',
        stopped: new Promise<void>((resolve) => { stopped = resolve }),
      }
      recorder.ondataavailable = (event) => {
        if (!event.data || event.data.size === 0 || current.discard) return
        const data = event.data
        current.chain = current.chain.then(async () => {
          if (current.discard) return
          const bytes = await blobBytes(data)
          if (current.discard) return
          if (current.upload) current.upload.add(bytes)
          else current.held.push(bytes)
          const total = current.upload ? current.upload.bytes : current.held.reduce((sum, part) => sum + part.length, 0)
          if (total >= MAX_RECORDING_BYTES * 0.95) stopTake(current)
        })
      }
      recorder.onerror = (event) => {
        current.discard = true
        stopped()
        if (take === current) take = null
        if (!closed) options.onError?.((event as { error?: unknown }).error ?? event)
      }
      recorder.onstop = () => {
        current.mimeType = recorder.mimeType || current.mimeType
        stopped()
      }
      recorder.start(VOICE_TIMESLICE_MS)
      take = current
      live.add(current)
      void current.stopped.then(() => current.chain).finally(() => live.delete(current))
    },
    commit() {
      if (take) commit(take)
    },
    async finish() {
      const current = take
      take = null
      if (!current) return null
      stopTake(current)
      await current.stopped
      await current.chain
      if (current.discard) return null
      commit(current)
      if (!current.upload || current.upload.bytes === 0) return null
      return { upload: current.upload, mimeType: current.mimeType }
    },
    discard,
    setMuted(value) {
      muted = value
      for (const track of stream.getTracks()) track.enabled = !value
    },
    close() {
      if (closed) return
      closed = true
      discard()
      for (const current of live) {
        current.discard = true
        stopTake(current)
      }
      meter.stop()
      release()
    },
  }
}
