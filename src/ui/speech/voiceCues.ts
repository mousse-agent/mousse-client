// Short spoken updates while voice chat waits for a reply ("One moment."), so a long wait does not
// sound like a crash; phrases and timing as on the desktop (renderer/voice/processingCues). Each
// phrase is voiced by the computer the first time it plays and kept on the phone after that, for the
// voice and speed it was made with. Nothing is made ahead of time, and only one cue at a time.
import type { SpeechClip } from '../../connection/speech'
import type { VoicePlayer } from './voiceMode'

type CueContext = 'thinking' | 'working' | 'long'

export const CUE_PHRASES: Readonly<Record<CueContext, readonly string[]>> = {
  /** The first cue of a wait. */
  thinking: ['Let me think about that.', 'One moment.', 'Hmm, let me think.', 'Give me a second.', 'Let me check that for you.'],
  /** Later cues. */
  working: ['Still working on it.', "I'm still on it.", 'Still going, thanks for waiting.', 'Working on it.', 'Still at it.'],
  /** Later cues once the wait has run long. */
  long: [
    "This is taking a little longer, but I'm still on it.",
    'Still working. Thanks for your patience.',
    "Bear with me, I'm still going.",
    "Still at it. I'll tell you as soon as I have something.",
  ],
}

export interface CueTiming {
  /** Quiet before the first cue; replies that start sooner get none. */
  initialDelayMs: number
  /** Quiet after each cue before the next one; the last entry repeats. */
  followUpMs: readonly number[]
  /** From the start of the wait, after which later cues say it is taking a while. */
  longAfterMs: number
}

export const CUE_TIMING: CueTiming = { initialDelayMs: 2_500, followUpMs: [9_000, 14_000, 20_000, 25_000], longAfterMs: 35_000 }

export interface VoiceCuesDeps {
  speak(text: string, options: { onClip: (clip: SpeechClip) => void; signal?: AbortSignal }): Promise<void>
  createPlayer(events: { playing(): void; done(): void; failed(error: Error): void }): VoicePlayer
  timing?: CueTiming
  random?: () => number
  now?: () => number
}

interface Playing {
  player: VoicePlayer
  /** Set while the computer still voices the phrase; null when it plays from the phone. */
  making: AbortController | null
}

export class VoiceCues {
  private readonly timing: CueTiming
  private readonly random: () => number
  private readonly now: () => number
  private readonly cache = new Map<string, SpeechClip[]>()
  private voice: string | null = null
  private rate: number | null = null
  private waiting = false
  private waitStarted = 0
  private spoken = 0
  private last: string | undefined
  private timer: ReturnType<typeof setTimeout> | null = null
  private playing: Playing | null = null

  constructor(private readonly deps: VoiceCuesDeps) {
    this.timing = deps.timing ?? CUE_TIMING
    this.random = deps.random ?? Math.random
    this.now = deps.now ?? (() => Date.now())
  }

  /** Phrases kept so far, for tests. */
  get cached(): number {
    return this.cache.size
  }

  /** The voice the computer reads with, and the speed asked of it: phrases kept for another are let go. */
  setVoice(key: string): void {
    if (key !== this.voice) this.cache.clear()
    this.voice = key
  }

  /** A clip came at this speed: phrases kept at another speed are let go. */
  noteRate(rate: number): void {
    if (this.rate !== null && rate !== this.rate) this.cache.clear()
    this.rate = rate
  }

  /** A spoken message waits for its reply: the first cue comes after a pause. Repeating it does nothing. */
  wait(): void {
    if (this.waiting) return
    this.stop()
    this.waiting = true
    this.waitStarted = this.now()
    this.spoken = 0
    this.schedule(this.timing.initialDelayMs)
  }

  /**
   * The reply is being voiced: no new cue, and a cue the computer is still voicing stops, so it never
   * holds the computer's voice while the reply waits. A cue playing from the phone plays on until `stop`.
   */
  replyComing(): void {
    this.waiting = false
    this.clearTimer()
    if (this.playing?.making) this.stopPlaying()
  }

  /** Stops the wait and any cue at once (the reply plays, the person speaks, voice chat ends). */
  stop(): void {
    this.waiting = false
    this.clearTimer()
    this.stopPlaying()
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private stopPlaying(): void {
    const playing = this.playing
    this.playing = null
    if (!playing) return
    playing.making?.abort()
    playing.player.stop()
  }

  private schedule(delay: number): void {
    this.timer = setTimeout(() => {
      this.timer = null
      this.cue()
    }, delay)
  }

  private pick(): string {
    const context: CueContext = !this.spoken ? 'thinking' : this.now() - this.waitStarted >= this.timing.longAfterMs ? 'long' : 'working'
    const pool = CUE_PHRASES[context].filter((phrase) => phrase !== this.last)
    const phrase = pool[Math.min(pool.length - 1, Math.floor(this.random() * pool.length))]
    this.last = phrase
    return phrase
  }

  private cue(): void {
    if (!this.waiting) return
    const phrase = this.pick()
    const kept = this.cache.get(phrase)
    let playing: Playing
    const ended = () => {
      if (this.playing !== playing) return
      this.playing = null
      if (!this.waiting) return
      const { followUpMs } = this.timing
      this.schedule(followUpMs[Math.min(this.spoken - 1, followUpMs.length - 1)])
    }
    const player = this.deps.createPlayer({ playing: () => undefined, done: ended, failed: ended })
    playing = { player, making: kept ? null : new AbortController() }
    this.playing = playing
    this.spoken++
    if (kept) {
      for (const clip of kept) player.push(clip)
      player.end()
      return
    }
    const voice = this.voice
    const making = playing.making!
    const clips: SpeechClip[] = []
    this.deps.speak(phrase, {
      signal: making.signal,
      onClip: (clip) => {
        if (making.signal.aborted) return
        this.noteRate(clip.rate)
        clips.push(clip)
        player.push(clip)
      },
    }).then(
      () => {
        if (making.signal.aborted) return
        if (this.voice === voice && clips.length) this.cache.set(phrase, clips)
        if (this.playing === playing) playing.making = null
        player.end()
      },
      () => {
        // No voice could say it: stay quiet for the rest of this wait.
        if (this.playing !== playing) return
        this.waiting = false
        this.stopPlaying()
      },
    )
  }
}
