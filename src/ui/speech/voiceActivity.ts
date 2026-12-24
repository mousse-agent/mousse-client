// Voice activity for Voice Mode: decides from the microphone's loudness when the person starts
// speaking and when they have finished, so a turn is sent without a tap.

export interface EndpointerOptions {
  /** The least loudness (0..1) that counts as speech, however quiet the room. */
  speechLevel: number
  /** Speech must be this much louder (0..1 loudness, 0.1 = 5 dB) than the room's noise floor. */
  speechMargin: number
  /** How fast the noise floor may rise, in loudness per second: steady noise stops counting as speech. */
  floorRisePerSecond: number
  /** Speech must last this long before it counts, so a cough or a click does not start a turn. */
  speechStartMs: number
  /** Quiet after speech for this long ends the utterance. */
  silenceEndMs: number
  /** Nobody spoke for this long after listening began: give up on this utterance. */
  noSpeechMs: number
  /** An utterance never runs longer than this. */
  maxUtteranceMs: number
}

/** How often voice chat reads the microphone's loudness: often enough that a 120 ms word counts. */
export const VOICE_TICK_MS = 25

export const DEFAULT_ENDPOINTER: EndpointerOptions = {
  speechLevel: 0.1,
  speechMargin: 0.15,
  floorRisePerSecond: 0.08,
  // Short enough for a quick "yes" or "stop", long enough that a click or a tap is not speech.
  speechStartMs: 120,
  silenceEndMs: 1200,
  noSpeechMs: 30_000,
  maxUtteranceMs: 120_000,
}

export type EndpointerEvent = 'speech-start' | 'speech-end' | 'no-speech' | null

/** A gap between samples longer than this (the meter was not read) moves the noise floor no further. */
const MAX_FLOOR_STEP_MS = 1000

/** The first sample sets the noise floor at most this high: someone already talking is not taken for the room. */
const FIRST_FLOOR_MAX = 0.3

/**
 * Feeds loudness samples in time order and reports `speech-start` once speech has lasted
 * `speechStartMs`, then `speech-end` after `silenceEndMs` of quiet (or at `maxUtteranceMs`).
 * Without speech, `no-speech` comes after `noSpeechMs`. Each event is reported once.
 *
 * What counts as speech follows the room: the noise floor is the quietest recent loudness (it drops
 * at once and rises slowly), and speech must be `speechMargin` above it and at least `speechLevel`.
 * The floor is kept across utterances, since the room stays the same.
 */
export class Endpointer {
  private readonly options: EndpointerOptions
  private startedAt: number | null = null
  private loudSince: number | null = null
  private speechAt: number | null = null
  private quietSince: number | null = null
  private done = false
  private floor: number | null = null
  private floorAt = 0

  constructor(options: Partial<EndpointerOptions> = {}) {
    this.options = { ...DEFAULT_ENDPOINTER, ...options }
  }

  /** The quiet that ends an utterance, from now on. */
  set silenceEndMs(ms: number) {
    this.options.silenceEndMs = ms
  }

  /** True while loudness that may become speech is being heard, before it counts. */
  get pending(): boolean {
    return this.loudSince !== null
  }

  /** The loudness that counts as speech now. */
  get threshold(): number {
    return Math.max(this.options.speechLevel, (this.floor ?? 0) + this.options.speechMargin)
  }

  /** True once speech has started in this utterance. */
  get speaking(): boolean {
    return this.speechAt !== null
  }

  reset(): void {
    this.startedAt = null
    this.loudSince = null
    this.speechAt = null
    this.quietSince = null
    this.done = false
  }

  /** Speech already started at `at` (heard while a reply was speaking): only its end is left to find. */
  startSpeech(at: number): void {
    this.reset()
    this.startedAt = at
    this.speechAt = at
  }

  push(level: number, now: number): EndpointerEvent {
    if (this.done) return null
    const { speechStartMs, silenceEndMs, noSpeechMs, maxUtteranceMs } = this.options
    if (this.startedAt === null) this.startedAt = now
    const loud = level >= this.threshold
    this.trackFloor(level, now)
    if (this.speechAt === null) {
      if (loud) {
        if (this.loudSince === null) this.loudSince = now
        if (now - this.loudSince >= speechStartMs) {
          this.speechAt = this.loudSince
          this.quietSince = null
          return 'speech-start'
        }
      } else {
        this.loudSince = null
      }
      if (now - this.startedAt >= noSpeechMs) {
        this.done = true
        return 'no-speech'
      }
      return null
    }
    if (now - this.speechAt >= maxUtteranceMs) {
      this.done = true
      return 'speech-end'
    }
    if (loud) {
      this.quietSince = null
      return null
    }
    if (this.quietSince === null) this.quietSince = now
    if (now - this.quietSince >= silenceEndMs) {
      this.done = true
      return 'speech-end'
    }
    return null
  }

  private trackFloor(level: number, now: number): void {
    if (this.floor === null) {
      this.floor = Math.min(level, FIRST_FLOOR_MAX)
    } else {
      const step = Math.min(Math.max(0, now - this.floorAt), MAX_FLOOR_STEP_MS)
      this.floor = Math.min(level, this.floor + (this.options.floorRisePerSecond * step) / 1000)
    }
    this.floorAt = now
  }
}

/** Loudness of a time-domain frame (samples in -1..1), mapped from -60..-10 dBFS onto 0..1. */
export function frameLevel(samples: ArrayLike<number>): number {
  if (!samples.length) return 0
  let sum = 0
  for (let index = 0; index < samples.length; index++) sum += samples[index] * samples[index]
  const rms = Math.sqrt(sum / samples.length)
  if (rms <= 0) return 0
  const db = 20 * Math.log10(rms)
  return Math.min(1, Math.max(0, (db + 60) / 50))
}
