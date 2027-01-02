// The microphone for voice chat: open for the whole conversation, also while the computer writes the words down, thinks
// and speaks. Every sound goes through the speech detector (speechModel, turnDetector), and only speech goes to the
// computer, from a moment before its first sound on.
import { CHANGED_HANDS, SpeechError, handedOver, type ComputerSpeech, type SpeechRecording } from '../../connection/speech'
import { frameLevel, meter, type AudioLevels } from './audioLevels'
import { keepSounding } from './keepSounding'
import { SPEECH_FRAME_SAMPLES, SPEECH_SAMPLE_RATE, loadSpeechModel } from './speechModel'
import { TurnDetector } from './turnDetector'
import { playWaitingSound } from './waitingSound'

/** Something the person says, from its first sound to the pause after it. */
export interface Utterance {
  /** The words so far. */
  readonly words: string
  /** It began while a reply's voice played. */
  readonly overReply: boolean
  /** The whole text; to be asked once it ended. */
  text(): Promise<string>
  cancel(): void
}

export interface VoiceMicEvents {
  /** The quiet that ends what was said, as set now. */
  endOfTurnMs(): number
  /** Whether a reply's voice plays now: only longer speech counts then, as its echo or a cough must not stop it. */
  replyPlays(): boolean
  /** The person speaks. */
  onStart(said: Utterance): void
  /** They said it. It comes without `onStart` for a sound so short that only its text tells whether it was a word. */
  onEnd(said: Utterance): void
  /** The computer wrote more words. */
  onWords(): void
  /** The microphone stopped by itself, and could not be opened again. */
  onError(error: unknown): void
}

export interface VoiceMic {
  /** Band levels for the wave. */
  readonly levels: AudioLevels
  /** A sound that may be a word has just begun: it is not known yet whether the person speaks. */
  readonly maybeSpeech: boolean
  /** Ends what is being said now, without waiting for the pause. */
  cut(): void
  /** Hears nothing until unmuted; what is being said is thrown away. */
  setMuted(muted: boolean): void
  /** Makes the waiting sound until the returned stop is called. */
  waitingSound(): () => void
  /** Releases the microphone, and throws away what is being said. */
  close(): void
}

/** Sound as `speech.listen` takes it from a computer's own microphone: nothing to unpack, so its words come sooner. */
const PCM_TYPE = `audio/pcm;rate=${SPEECH_SAMPLE_RATE}`

const FRAME_MS = (1000 * SPEECH_FRAME_SAMPLES) / SPEECH_SAMPLE_RATE
/** Kept from before the first sound, so its first syllable is whole. */
const PRE_ROLL_FRAMES = Math.ceil(300 / FRAME_MS)
/** Sound goes to the computer this many frames at a time. */
const SEND_FRAMES = 4
/**
 * Speech that stops a reply's voice, as on the desktop (renderer/voice/voiceInput.ts): a quarter second of confident
 * frames, with at most two borderline ones between them.
 */
const INTERRUPT_FRAMES = Math.ceil(250 / FRAME_MS)
const CONFIDENT = 0.5
const BORDERLINE = 0.35
/** And as loud as this (`frameLevel`): what echo cancellation leaves of the phone's own voice is speech too, but quieter. */
const INTERRUPT_LEVEL = 0.35

/** How long the sound may take to start before voice chat gives up. */
const START_MS = 1500

/** Waits before each try to open a microphone that went away, as on the desktop (renderer/dictation/microphone.ts). */
const MIC_BACK_MS = [0, 500, 1_000, 2_000, 4_000]
/** A try without an answer for this long has failed. */
const MIC_OPEN_MS = 3_000

/**
 * Echo cancellation stays on, so the phone's own voice does not cut a reply short; noise suppression and gain control stay
 * off, since on Android they swallow the start of a short word.
 */
export const VOICE_AUDIO: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: false, autoGainControl: false, channelCount: 1 }

const CAPTURE = `
registerProcessor('voice-capture', class extends AudioWorkletProcessor {
  frame = new Float32Array(${SPEECH_FRAME_SAMPLES})
  filled = 0
  on = true
  constructor() {
    super()
    this.port.onmessage = () => { this.on = false }
  }
  process([[samples]]) {
    for (let at = 0; samples && at < samples.length; at++) {
      this.frame[this.filled++] = samples[at]
      if (this.filled < this.frame.length) continue
      this.port.postMessage(this.frame)
      this.filled = 0
    }
    return this.on
  }
})`

function pcm(frames: readonly Float32Array[]): Uint8Array {
  const view = new DataView(new ArrayBuffer(frames.length * SPEECH_FRAME_SAMPLES * 2))
  let at = 0
  for (const frame of frames) for (const sample of frame) view.setInt16((at++) * 2, Math.max(-1, Math.min(1, sample)) * 0x7fff, true)
  return new Uint8Array(view.buffer)
}

/** Sound held here until it is known to be speech, then sent while it goes on. */
class Said implements Utterance {
  words = ''
  /** The person was heard speaking (`onStart`). */
  started = false
  private frames: Float32Array[] = []
  private recording: SpeechRecording | null = null
  /** Whose the phone was as it began (`ComputerSpeech.handoverKey`). */
  private readonly key: string | undefined

  constructor(private readonly speech: ComputerSpeech, readonly overReply: boolean, private readonly onWords: () => void) {
    this.key = speech.handoverKey?.()
  }

  add(frame: Float32Array): void {
    this.frames.push(frame)
    if (this.recording && this.frames.length >= SEND_FRAMES) this.flush()
  }

  /** It is speech: what was held goes to the computer, and the rest as it comes. */
  send(): void {
    // The phone changed hands while this was held here: what the one person said never goes as the other's.
    if (this.recording || handedOver(this.key, this.speech.handoverKey?.())) return
    // Voice chat's own recording: a computer that takes it is told so (dictation's never is).
    this.recording = this.speech.startRecording(PCM_TYPE, ({ settled, open }) => {
      this.words = settled + open
      this.onWords()
    }, { voice: true })
    this.flush()
  }

  private flush(): void {
    this.recording?.add(pcm(this.frames.splice(0)))
  }

  async text(): Promise<string> {
    this.send()
    if (!this.recording) throw new SpeechError('failed', CHANGED_HANDS, true)
    this.flush()
    return this.recording.finish()
  }

  cancel(): void {
    this.recording?.cancel()
  }
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Opens the microphone (on Android this asks for permission the first time). Throws the browser's error. One that goes
 * away (a headset taken off, another app) is opened again, as muted as it was; `onError` tells when that cannot be done,
 * at once when it may no longer be used. Every microphone the phone gives is stopped unless it is the one listened to,
 * also one that comes late. `signal` closes it, at once also while it is still being opened.
 */
export async function openVoiceMic(speech: ComputerSpeech, events: VoiceMicEvents, signal?: AbortSignal): Promise<VoiceMic> {
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === 'undefined') throw new DOMException('Unavailable', 'NotSupportedError')
  /** The only one that is on. */
  let stream: MediaStream | null = null
  let context: AudioContext | undefined
  let muted = false
  let closed = false
  let letSound: (() => void) | undefined
  const drop = () => {
    stream?.getTracks().forEach((track) => track.stop())
    stream = null
  }
  const release = () => {
    closed = true
    letSound?.()
    drop()
    void context?.close().catch(() => undefined)
  }
  /** Asks the phone for one. False when its answer came too late to keep it. */
  const ask = async (): Promise<boolean> => {
    const next = await navigator.mediaDevices.getUserMedia({ audio: VOICE_AUDIO })
    for (const track of next.getTracks()) {
      if (closed || stream) track.stop()
      else track.enabled = !muted
    }
    if (closed || stream) return false
    stream = next
    return true
  }
  /** Called after each wait for the phone: voice chat may have ended meanwhile. */
  const stillWanted = () => {
    if (closed) throw new DOMException('Voice chat ended', 'AbortError')
  }
  try {
    if (signal?.aborted) closed = true
    signal?.addEventListener('abort', release, { once: true })
    stillWanted()
    await ask()
    stillWanted()
    const model = await loadSpeechModel()
    stillWanted()
    context = new AudioContext({ sampleRate: SPEECH_SAMPLE_RATE })
    const url = URL.createObjectURL(new Blob([CAPTURE], { type: 'text/javascript' }))
    await context.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url))
    // Without a running one voice chat would listen for ever.
    await Promise.race([context.resume(), delay(START_MS)])
    stillWanted()
    if (context.state !== 'running') throw new DOMException('The sound did not start', 'NotSupportedError')
    const playing = context
    const ears = listen(speech, events, (frame) => model.push(frame))
    let levels: AudioLevels = () => []
    /** Listens to the one that is on; when that fails it is stopped. */
    const take = () => {
      try {
        const [track] = stream!.getTracks()
        if (track.readyState === 'ended') throw new DOMException('The microphone did not open', 'NotReadableError')
        const source = playing.createMediaStreamSource(stream!)
        const capture = new AudioWorkletNode(playing, 'voice-capture', { outputChannelCount: [1] })
        // It writes nothing: the way out only keeps it running.
        source.connect(capture).connect(playing.destination)
        levels = meter(playing, source).levels
        capture.port.onmessage = ({ data }: MessageEvent<Float32Array>) => ears.hear(data)
        track.onended = () => {
          // Silence goes on coming from it, and some is on its way here: that is no pause of the person's, whose words go
          // on with the next one.
          capture.port.onmessage = null
          // Without a word it would work on for as long as voice chat is open.
          capture.port.postMessage('over')
          source.disconnect()
          drop()
          if (!closed) void reopen()
        }
      } catch (error) {
        drop()
        throw error
      }
    }
    const lost = (error: unknown) => {
      if (closed) return
      release()
      events.onError(error)
    }
    /** How often one was opened again. */
    let taken = 0
    const again = async () => {
      try {
        if (!(await ask())) return
        take()
        taken++
      } catch (error) {
        if (['NotAllowedError', 'SecurityError'].includes((error as Partial<Error> | null)?.name ?? '')) lost(error)
        throw error
      }
    }
    const reopen = async () => {
      const before = taken
      let failure: unknown
      for (const wait of MIC_BACK_MS) {
        if (wait) await delay(wait)
        // The answer to an earlier try may have come meanwhile.
        if (closed || taken !== before) return
        try {
          return await Promise.race([again(), delay(MIC_OPEN_MS).then(() => { throw new DOMException('The microphone did not open', 'NotReadableError') })])
        } catch (error) {
          failure = error
        }
      }
      if (taken === before) lost(failure)
    }
    take()
    letSound = keepSounding(playing, { onLost: lost })
    return {
      levels: () => levels(),
      get maybeSpeech() { return ears.maybeSpeech },
      cut: ears.cut,
      setMuted: (value) => {
        muted = value
        for (const track of stream?.getTracks() ?? []) track.enabled = !muted
        ears.setMuted(muted)
      },
      waitingSound: () => playWaitingSound(playing),
      close: () => {
        ears.setMuted(true)
        release()
      },
    }
  } catch (error) {
    release()
    throw error
  }
}

/** Finds what the person says in the sound: frame after frame of it, each with how likely it is speech (`judge`). */
export function listen(speech: ComputerSpeech, events: VoiceMicEvents, judge: (frame: Float32Array) => number) {
  const detector = new TurnDetector(events.endOfTurnMs)
  const preRoll: Float32Array[] = []
  let said: Said | null = null
  let muted = false
  /** `said` is speech and not just a sound. */
  let confirmed = false
  /** Its confident frames in a row, and the borderline ones since the last. */
  let confident = 0
  let borderline = 0

  const ended = () => {
    const whole = said
    said = null
    // Too short to be more than a cough over a reply, which plays on.
    if (whole && (whole.started || !whole.overReply)) events.onEnd(whole)
  }

  return {
    get maybeSpeech() { return said !== null && !said.overReply && detector.mayBeWord() },
    hear(frame: Float32Array): void {
      if (muted) return
      const likely = judge(frame)
      const event = detector.push(likely)?.type
      if (event === 'speech-started') {
        said = new Said(speech, events.replyPlays(), events.onWords)
        for (const before of preRoll.splice(0)) said.add(before)
        confirmed = false
        confident = 0
        borderline = 0
      }
      if (!said) {
        preRoll.push(frame)
        if (preRoll.length > PRE_ROLL_FRAMES) preRoll.shift()
        return
      }
      said.add(frame)
      if (likely >= CONFIDENT && (!said.overReply || frameLevel(frame) >= INTERRUPT_LEVEL)) {
        confident++
        borderline = 0
      } else if (likely < BORDERLINE || ++borderline > 2) confident = 0
      if (event === 'speech-confirmed') confirmed = true
      if (event === 'noise-ended') said = null
      else if (event === 'speech-ended') ended()
      else if (!said.started && confirmed && (!said.overReply || confident >= INTERRUPT_FRAMES)) {
        said.started = true
        said.send()
        events.onStart(said)
      }
    },
    cut(): void {
      detector.reset()
      ended()
    },
    setMuted(value: boolean): void {
      if (muted === value) return
      muted = value
      detector.reset()
      preRoll.length = 0
      said?.cancel()
      said = null
    },
  }
}
