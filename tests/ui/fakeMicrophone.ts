// A microphone the test speaks into. A frame of its sound says how likely it is speech, so the turns are found by the real
// code (listen in voiceMic.ts) without a speech model.
import { vi } from 'vitest'
import type { ComputerSpeech } from '../../src/connection/speech'
import { SPEECH_FRAME_SAMPLES, SPEECH_SAMPLE_RATE } from '../../src/ui/speech/speechModel'
import { listen, type VoiceMic, type VoiceMicEvents } from '../../src/ui/speech/voiceMic'

export const FRAME_MS = (1000 * SPEECH_FRAME_SAMPLES) / SPEECH_SAMPLE_RATE

/** Stands in for the speech model: how likely a frame made by `frames` is speech. */
export const judge = (frame: Float32Array): number => frame[0]

/** `ms` of sound, each frame of it `likely` speech. */
export const frames = (likely: number, ms: number) => Array.from({ length: Math.ceil(ms / FRAME_MS) }, () => new Float32Array(SPEECH_FRAME_SAMPLES).fill(likely))

/** Long enough to be speech, also over a reply. */
const WORD_MS = 320
/** Longer than the pause that ends a turn. */
const PAUSE_MS = 900

/** The microphone as voice chat's controller gets it. */
export class FakeVoiceMic implements VoiceMic {
  muted = false
  closed = false
  /** The waiting sounds started so far, and whether one is on now. */
  waits = 0
  waiting = false
  /** How often the output was kept awake, whether it is now, and whether keeping it awake fails. */
  awakes = 0
  awake = false
  awakeFails = false
  readonly levels = () => [0, 0, 0, 0]
  private ears!: ReturnType<typeof listen>
  private events!: VoiceMicEvents

  open(speech: ComputerSpeech, events: VoiceMicEvents): this {
    this.closed = false
    this.events = events
    this.ears = listen(speech, events, judge)
    return this
  }
  get maybeSpeech() { return this.ears.maybeSpeech }
  cut() { this.ears.cut() }
  setMuted(muted: boolean) { this.muted = muted; this.ears.setMuted(muted) }
  waitingSound() {
    this.waits++
    this.waiting = true
    return () => { this.waiting = false }
  }
  keepAwake() {
    if (this.awakeFails) throw new Error('The sound did not start')
    this.awakes++
    this.awake = true
    return () => { this.awake = false }
  }
  close() { this.closed = true; this.ears.setMuted(true) }

  /** It stops by itself. */
  fail() { this.events.onError(new Error('The microphone stopped')) }
  hear(likely: number, ms: number) { for (const frame of frames(likely, ms)) this.ears.hear(frame) }
  /** The person says a word, and may go on. */
  speak(ms = WORD_MS) { this.hear(0.9, ms) }
  /** They are quiet, long enough to have said it. */
  pause(ms = PAUSE_MS) { this.hear(0, ms) }
}

const node = () => ({ connect: (to: unknown) => to, disconnect: () => undefined })
const param = () => ({ value: 0, setValueAtTime: () => undefined, linearRampToValueAtTime: () => undefined, exponentialRampToValueAtTime: () => undefined, setTargetAtTime: () => undefined })

/** The browser's sound as `openVoiceMic` uses it, for tests of the whole app; the test speaks through what this returns. */
export function stubMicrophoneSound() {
  let port: { onmessage: ((event: { data: Float32Array }) => void) | null } = { onmessage: null }
  vi.stubGlobal('AudioContext', class {
    state = 'running'
    sampleRate = SPEECH_SAMPLE_RATE
    currentTime = 0
    destination = node()
    audioWorklet = { addModule: () => Promise.resolve() }
    createAnalyser() { return { ...node(), fftSize: 1024, frequencyBinCount: 512, getFloatFrequencyData: (out: Float32Array) => out.fill(-100), getFloatTimeDomainData: (out: Float32Array) => out.fill(0) } }
    createMediaStreamSource() { return node() }
    createGain() { return { ...node(), gain: param() } }
    createBiquadFilter() { return { ...node(), type: '', frequency: param() } }
    createBuffer() { return { copyToChannel: () => undefined } }
    createBufferSource() { return { ...node(), buffer: null, loop: false, start: () => undefined, stop: () => undefined, onended: null } }
    resume() { return Promise.resolve() }
    close() { return Promise.resolve() }
  })
  vi.stubGlobal('AudioWorkletNode', class {
    port = (port = { onmessage: null })
    connect(to: unknown) { return to }
  })
  const hear = (likely: number, ms: number) => { for (const data of frames(likely, ms)) port.onmessage?.({ data }) }
  return { speak: () => hear(0.9, WORD_MS), pause: () => hear(0, PAUSE_MS) }
}
