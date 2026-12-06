// The microphone for Voice Mode: one stream held for the whole conversation, metered all the
// time (for the wave, end of speech and barge-in), recording one utterance at a time to the computer.
import { MAX_RECORDING_BYTES, type ComputerSpeech, type SpeechRecordingUpload } from '../../connection/speech'
import { meterStream, type AudioLevels } from './audioLevels'
import { AUDIO_BITS_PER_SECOND, TIMESLICE_MS, blobBytes, pickMimeType } from './useDictation'

/** A recorded utterance, uploaded while it was recorded and ready to transcribe. */
export interface Utterance {
  upload: SpeechRecordingUpload
  mimeType: string
}

export interface VoiceMic {
  /** Loudness of the microphone right now, 0..1; 0 while muted. */
  loudness(): number
  /** Band levels for the wave, when the phone can meter audio. */
  readonly levels: AudioLevels | null
  /** Starts recording an utterance; audio goes to the computer as it comes. */
  record(): void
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
  upload: SpeechRecordingUpload
  chain: Promise<void>
  discard: boolean
  mimeType: string
  stopped: Promise<void>
}

/** Opens the microphone (on Android this asks for permission the first time). Throws the browser's error. */
export async function openVoiceMic(speech: ComputerSpeech): Promise<VoiceMic> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new DOMException('Unavailable', 'NotSupportedError')
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } })
  const meter = meterStream(stream)
  const mimeType = pickMimeType()
  let take: Take | null = null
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

  return {
    loudness: () => (muted || closed || !meter ? 0 : meter.loudness()),
    levels: meter?.levels ?? null,
    get recording() {
      return take !== null
    },
    record() {
      if (closed || take) return
      const recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: AUDIO_BITS_PER_SECOND })
      let stopped!: () => void
      const current: Take = {
        recorder,
        upload: speech.startRecording(),
        chain: Promise.resolve(),
        discard: false,
        mimeType: mimeType ?? 'audio/webm',
        stopped: new Promise<void>((resolve) => { stopped = resolve }),
      }
      take = current
      recorder.ondataavailable = (event) => {
        if (!event.data || event.data.size === 0 || current.discard) return
        const data = event.data
        current.chain = current.chain.then(async () => {
          if (current.discard) return
          current.upload.add(await blobBytes(data))
          if (current.upload.bytes >= MAX_RECORDING_BYTES * 0.95) stopTake(current)
        })
      }
      recorder.onerror = () => {
        current.discard = true
        stopped()
      }
      recorder.onstop = () => {
        current.mimeType = recorder.mimeType || current.mimeType
        stopped()
      }
      recorder.start(TIMESLICE_MS)
    },
    async finish() {
      const current = take
      take = null
      if (!current) return null
      stopTake(current)
      await current.stopped
      await current.chain
      if (current.discard || current.upload.bytes === 0) return null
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
      meter?.stop()
      for (const track of stream.getTracks()) track.stop()
    },
  }
}
