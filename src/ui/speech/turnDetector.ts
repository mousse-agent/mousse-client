// When a spoken turn starts and ends, from how likely each frame of sound is speech. The same class as the desktop's
// (mousse/src/renderer/voice/turnDetector.ts): keep both alike, so a pause ends a turn the same way on both.
import { SPEECH_FRAME_SAMPLES, SPEECH_SAMPLE_RATE } from './speechModel'

const DEFAULT_END_OF_TURN_MS = 800
const START_PROBABILITY = 0.5
const END_PROBABILITY = 0.35
/**
 * Frames at or above the start threshold that confirm a turn as speech (160 ms). A creaking chair,
 * a click or a horn can fool the model for a frame or two; until a turn is confirmed it changes nothing
 * the user can see or hear.
 */
const ONSET_FRAMES = 5
/** Frames below the start threshold that restart the count towards confirming (96 ms). */
const ONSET_GAP_FRAMES = 3
/**
 * A turn too short to confirm is still worth transcribing when it may be one short word: the model scores
 * a quick "no" for as little as two frames in a row. Speech-to-text then decides whether it had words.
 * Lone confident frames (a click, a knock), even several of them, are dropped.
 */
const SHORT_WORD_FRAMES = 2
/** Consecutive speech frames that resume a turn in a pause, so a lone noisy frame does not hold it open. */
const RESUME_FRAMES = 2

export interface TurnDetectorEvent {
  /**
   * `speech-started`: the first frame that may be speech; capture starts here.
   * `speech-confirmed`: enough speech to treat the turn as the user talking.
   * `speech-ended`: the turn ended and is worth transcribing (confirmed, or one short word).
   * `noise-ended`: the turn ended without enough speech; its audio is dropped.
   */
  type: 'speech-started' | 'speech-confirmed' | 'speech-ended' | 'noise-ended'
  /** Position at the end of the frame that caused the event, in 16 kHz samples since start. */
  sample: number
}

/** Decides turns on the audio clock, independent of how PCM is batched or when the worker replies. */
export class TurnDetector {
  private sample = 0
  private speaking = false
  private confirmed = false
  private quietSamples = 0
  /** Confident frames counted towards confirming, and the quiet frames since the last one. */
  private onsetFrames = 0
  private onsetGap = 0
  /** Confident frames in a row, and the longest such run in the turn, for the short-word check. */
  private strongRun = 0
  private bestRun = 0
  /** Consecutive speech frames within a turn. */
  private run = 0

  /** `endOfTurnMs` is read on every quiet frame, so a changed pause applies to the turn being heard. */
  constructor(private readonly endOfTurnMs: () => number) {}

  private endOfTurnSamples(): number {
    const chosen = this.endOfTurnMs()
    const ms = Number.isFinite(chosen) ? Math.min(1500, Math.max(500, chosen)) : DEFAULT_END_OF_TURN_MS
    return (ms * SPEECH_SAMPLE_RATE) / 1000
  }

  reset(): void {
    this.speaking = false
    this.confirmed = false
    this.quietSamples = 0
    this.onsetFrames = 0
    this.onsetGap = 0
    this.strongRun = 0
    this.bestRun = 0
    this.run = 0
  }

  /** Whether the turn so far is speech, or may hold one short word. */
  mayBeWord(): boolean {
    return this.confirmed || this.bestRun >= SHORT_WORD_FRAMES
  }

  push(probability: number): TurnDetectorEvent | undefined {
    this.sample += SPEECH_FRAME_SAMPLES
    let started = false
    if (!this.speaking) {
      if (probability < START_PROBABILITY) return
      this.speaking = true
      started = true
    }

    if (!this.confirmed) {
      this.strongRun = probability >= START_PROBABILITY ? this.strongRun + 1 : 0
      this.bestRun = Math.max(this.bestRun, this.strongRun)
      if (probability >= START_PROBABILITY) {
        this.onsetFrames++
        this.onsetGap = 0
      } else if (this.onsetFrames && ++this.onsetGap >= ONSET_GAP_FRAMES) {
        this.onsetFrames = 0
        this.onsetGap = 0
      }
    }

    // A confirmed turn uses a lower threshold so borderline frames do not cut a word short; an
    // unconfirmed one needs confident frames to keep going. Only a run of speech frames resets the pause,
    // and a speech frame never completes it, so speech resuming on the deadline stays in the turn.
    const speech = probability >= (this.confirmed ? END_PROBABILITY : START_PROBABILITY)
    this.run = speech ? this.run + 1 : 0
    if (this.run >= RESUME_FRAMES) this.quietSamples = 0
    else if (!speech) this.quietSamples += SPEECH_FRAME_SAMPLES

    if (started) return { type: 'speech-started', sample: this.sample }
    if (!this.confirmed && this.onsetFrames >= ONSET_FRAMES) {
      this.confirmed = true
      this.quietSamples = 0
      return { type: 'speech-confirmed', sample: this.sample }
    }
    if (this.quietSamples < this.endOfTurnSamples()) return
    const worthTranscribing = this.mayBeWord()
    this.reset()
    return { type: worthTranscribing ? 'speech-ended' : 'noise-ended', sample: this.sample }
  }
}
