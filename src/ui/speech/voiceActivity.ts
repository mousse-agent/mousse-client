// Voice activity for Voice Mode: decides from the microphone's loudness when the person starts
// speaking and when they have finished, so a turn is sent without a tap.

export interface EndpointerOptions {
  /** Loudness (0..1) that counts as speech. */
  speechLevel: number
  /** Speech must last this long before it counts, so a cough or a click does not start a turn. */
  speechStartMs: number
  /** Quiet after speech for this long ends the utterance. */
  silenceEndMs: number
  /** Nobody spoke for this long after listening began: give up on this utterance. */
  noSpeechMs: number
  /** An utterance never runs longer than this. */
  maxUtteranceMs: number
}

export const DEFAULT_ENDPOINTER: EndpointerOptions = {
  speechLevel: 0.12,
  speechStartMs: 180,
  silenceEndMs: 1200,
  noSpeechMs: 30_000,
  maxUtteranceMs: 120_000,
}

export type EndpointerEvent = 'speech-start' | 'speech-end' | 'no-speech' | null

/**
 * Feeds loudness samples in time order and reports `speech-start` once speech has lasted
 * `speechStartMs`, then `speech-end` after `silenceEndMs` of quiet (or at `maxUtteranceMs`).
 * Without speech, `no-speech` comes after `noSpeechMs`. Each event is reported once.
 */
export class Endpointer {
  private readonly options: EndpointerOptions
  private startedAt: number | null = null
  private loudSince: number | null = null
  private speechAt: number | null = null
  private quietSince: number | null = null
  private done = false

  constructor(options: Partial<EndpointerOptions> = {}) {
    this.options = { ...DEFAULT_ENDPOINTER, ...options }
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
    const { speechLevel, speechStartMs, silenceEndMs, noSpeechMs, maxUtteranceMs } = this.options
    if (this.startedAt === null) this.startedAt = now
    const loud = level >= speechLevel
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
