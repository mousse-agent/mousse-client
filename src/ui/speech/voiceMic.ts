// The microphone for Voice Mode: one stream held for the whole conversation, metered all the
// time (for the wave, end of speech and barge-in), recording one utterance at a time to the computer.
import { CHANGED_HANDS, SpeechError, handedOver, type ComputerSpeech, type SentWords, type SpeechRecording } from '../../connection/speech'
import { meterStream, type AudioLevels } from './audioLevels'
import { AUDIO_BITS_PER_SECOND, blobBytes, pickMimeType } from './useDictation'

export interface VoiceMic {
  /** Loudness of the microphone right now, 0..1; 0 while muted. */
  loudness(): number
  /** Band levels for the wave. */
  readonly levels: AudioLevels | null
  /**
   * Starts recording an utterance. The audio stays on the phone until `commit`, so silence that
   * is thrown away never takes one of the computer's few places for a recording.
   */
  record(): void
  /** Speech was heard: sends what was recorded so far, and the rest as it comes. */
  commit(): void
  /** True while an utterance is being recorded. */
  readonly recording: boolean
  /** Stops recording and hands over the utterance, once all of its sound is in: its `finish` gives the text. */
  finish(): Promise<SpeechRecording | null>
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
  sent: SpeechRecording | null
  chain: Promise<void>
  discard: boolean
  stopped: Promise<void>
  /** Whose the phone was as the take began (`ComputerSpeech.handoverKey`); undefined when not known. */
  key?: string
  /** It became `changedHands`: voice chat says so even if nothing was recorded yet. */
  changedHands?: boolean
}

/** What a take held on the phone becomes once the phone changed hands: nothing of it goes, and it says why. */
function changedHands(bytes: number): SpeechRecording {
  return {
    add: () => undefined,
    get bytes() { return bytes },
    finish: () => Promise.reject(new SpeechError('failed', CHANGED_HANDS, true)),
    cancel: () => undefined,
  }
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
 * error. `onError` hears of a recorder that fails later, and `onWords` gets all the words so far of the utterance
 * being sent.
 */
export async function openVoiceMic(speech: ComputerSpeech, options: { onError?(error: unknown): void; onWords?(words: SentWords): void } = {}): Promise<VoiceMic> {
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

  const drop = (current: Take) => {
    current.discard = true
    current.sent?.cancel()
    stopTake(current)
  }

  const discard = () => {
    const current = take
    take = null
    if (!current) return
    drop(current)
  }

  const commit = (current: Take) => {
    if (current.sent || current.discard) return
    // The phone changed hands while this take was held here: what the one person said never goes as the other's.
    if (handedOver(current.key, speech.handoverKey?.())) {
      current.sent = changedHands(current.held.reduce((sum, bytes) => sum + bytes.length, 0))
      current.changedHands = true
      current.held = []
      return
    }
    // Voice chat's own recording: a computer that takes it is told so (dictation's never is).
    const sent = speech.startRecording(current.recorder.mimeType || mimeType || 'audio/webm', (words) => {
      if (!current.discard) options.onWords?.(words)
    }, { voice: true })
    current.sent = sent
    for (const bytes of current.held) sent.add(bytes)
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
        sent: null,
        chain: Promise.resolve(),
        discard: false,
        stopped: new Promise<void>((resolve) => { stopped = resolve }),
        key: speech.handoverKey?.(),
      }
      recorder.ondataavailable = (event) => {
        if (!event.data || event.data.size === 0 || current.discard) return
        const data = event.data
        current.chain = current.chain.then(async () => {
          if (current.discard) return
          const bytes = await blobBytes(data)
          if (current.discard) return
          if (current.sent) current.sent.add(bytes)
          else current.held.push(bytes)
        })
      }
      recorder.onerror = (event) => {
        current.discard = true
        current.sent?.cancel()
        stopped()
        if (take === current) take = null
        if (!closed) options.onError?.((event as { error?: unknown }).error ?? event)
      }
      recorder.onstop = () => stopped()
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
      if (current.changedHands) return current.sent
      if (!current.sent?.bytes) {
        current.sent?.cancel()
        return null
      }
      return current.sent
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
        drop(current)
      }
      meter.stop()
      release()
    },
  }
}
