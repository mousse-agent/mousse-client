// Short spoken updates while voice chat waits for a reply, so a long wait does not sound like a crash.
// A wait still going 3 s after the person stopped speaking gets a soft "Hmm.", then a short phrase
// ("Let me think about that.") unless the reply is ready by then; a long wait gets later phrases.
// Cues play only from the phone. The computer voices each phrase ahead of time, while voice chat listens and
// nobody speaks, so a cue never holds the computer's voice while a reply waits for it. A phrase not kept yet is
// skipped. Once the reply's sound is ready, a cue that has begun fades out over 120 ms and the reply starts after it
// (`yieldToReply`, `whenQuiet`), so the reply is neither held for the cue nor spoken over it, and the cue is not cut
// mid-word. A cue whose player cannot fade plays to its end instead; on iOS cues play through Web Audio, which can
// (cueAudio.ts). Only the person (or leaving voice chat) cuts one short.
import type { SpeechClip } from '../../connection/speech'
import type { VoicePlayer } from './voiceMode'

type CueContext = 'thinking' | 'working' | 'long'

/** The soft first sound of a wait. */
export const HUM = 'Hmm.'

/** How loud the hum plays, of the reply's volume (phones that let the page set it). */
export const HUM_VOLUME = 0.6

export const CUE_PHRASES: Readonly<Record<CueContext, readonly string[]>> = {
  /** After the hum, when the reply is not ready yet. */
  thinking: ['Let me think about that.', 'One moment.', 'Let me see.', 'Give me a second.', 'Let me check that for you.'],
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

const CONTEXTS: readonly CueContext[] = ['thinking', 'working', 'long']

export interface CueTiming {
  /** From the end of what the person said to the hum; replies that start sooner get none. */
  initialDelayMs: number
  /** Quiet between the hum and the phrase after it. */
  humGapMs: number
  /** Quiet after each phrase before the next one; the last entry repeats. */
  followUpMs: readonly number[]
  /** From the end of what the person said, after which later cues say it is taking a while. */
  longAfterMs: number
}

export const CUE_TIMING: CueTiming = { initialDelayMs: 3_000, humGapMs: 400, followUpMs: [9_000, 14_000, 20_000, 25_000], longAfterMs: 35_000 }

/** A reply waits at most this long for a cue to end; then the cue stops and the reply plays. */
export const CUE_HOLD_MS = 8_000

/** How long a cue takes to fade out once the reply's sound is ready: short enough not to hold the reply, long enough not to sound cut. */
export const CUE_FADE_MS = 120

export interface VoiceCuesDeps {
  speak(text: string, options: { onClip: (clip: SpeechClip) => void; signal?: AbortSignal }): Promise<void>
  createPlayer(events: { playing(): void; done(): void; failed(error: Error): void }, options?: { volume?: number; cue?: boolean }): VoicePlayer
  /** False while the wait is not for the agent (it waits for the person): no cue then. */
  genuine?: () => boolean
  timing?: CueTiming
  random?: () => number
  now?: () => number
}

interface Playing {
  player: VoicePlayer
  /** Run once the cue is quiet: the reply that waits for it. */
  quiet: (() => void)[]
  hold: ReturnType<typeof setTimeout> | null
  /** It fades out for the reply; it stops when this ends. */
  fading: ReturnType<typeof setTimeout> | null
}

export class VoiceCues {
  private readonly timing: CueTiming
  private readonly random: () => number
  private readonly now: () => number
  private readonly cache = new Map<string, SpeechClip[]>()
  /** The phrase each context says next, chosen ahead so it can be voiced ahead. */
  private readonly upcoming = new Map<CueContext, string>()
  private voice: string | null = null
  private rate: number | null = null
  private waiting = false
  private waitStarted = 0
  /** The hum of this wait is still to come. */
  private humNext = false
  private spoken = 0
  private last: string | undefined
  private timer: ReturnType<typeof setTimeout> | null = null
  private playing: Playing | null = null
  private preparing: AbortController | null = null
  /** Bumped each time kept phrases are let go: a phrase voiced before that is not kept. */
  private generation = 0

  constructor(private readonly deps: VoiceCuesDeps) {
    this.timing = deps.timing ?? CUE_TIMING
    this.random = deps.random ?? Math.random
    this.now = deps.now ?? (() => Date.now())
  }

  /** Phrases kept so far, for tests. */
  get cached(): number {
    return this.cache.size
  }

  /** A cue is playing: a reply that starts now waits for it (`whenQuiet`). */
  get audible(): boolean {
    return this.playing !== null
  }

  /** The voice the computer reads with, and the speed asked of it: phrases kept for another are let go. */
  setVoice(key: string): void {
    if (key !== this.voice) this.forget()
    this.voice = key
  }

  /** Lets every kept phrase go, and any being voiced: the voice changed in a way the phone cannot see in the key. */
  forget(): void {
    this.cache.clear()
    this.generation++
  }

  /** A clip came at this speed: phrases kept at another speed are let go. */
  noteRate(rate: number): void {
    if (this.rate !== null && rate !== this.rate) this.forget()
    this.rate = rate
  }

  /**
   * Voices the phrases the next wait may need, one at a time, while the computer has nothing else to say. Calling it
   * again while it runs does nothing; `stopPreparing` ends it.
   */
  prepare(): void {
    if (this.preparing || this.voice === null) return
    const controller = new AbortController()
    this.preparing = controller
    void this.fill(controller.signal).finally(() => { if (this.preparing === controller) this.preparing = null })
  }

  /** Someone speaks, or voice chat ends: no more phrases are asked of the computer for now. */
  stopPreparing(): void {
    this.preparing?.abort()
    this.preparing = null
  }

  /**
   * A spoken message waits for its reply: the hum comes once the person has been quiet for the first pause, counted
   * from `endedAt`, when they stopped speaking. Repeating it does nothing.
   */
  wait(endedAt = this.now()): void {
    if (this.waiting) return
    this.stop()
    this.stopPreparing()
    this.waiting = true
    this.waitStarted = endedAt
    this.humNext = true
    this.spoken = 0
    this.schedule(Math.max(0, endedAt + this.timing.initialDelayMs - this.now()))
  }

  /** The reply is ready: no new cue. One playing ends by itself, and the reply waits for it (`whenQuiet`). */
  replyComing(): void {
    this.waiting = false
    this.clearTimer()
  }

  /**
   * Runs `go` once no cue plays: now, when its sound ends, or after `CUE_HOLD_MS` at most, when the cue is cut short
   * so the reply never waits on a cue that does not end.
   */
  whenQuiet(go: () => void): void {
    const { playing } = this
    if (!playing) return go()
    playing.quiet.push(go)
    playing.hold ??= setTimeout(() => {
      playing.hold = null
      if (this.playing === playing) this.stopPlaying()
    }, CUE_HOLD_MS)
  }

  /**
   * The reply's sound is ready: no new cue, and one playing fades out over `CUE_FADE_MS`, then stops, so the reply
   * starts right after without the cue under its first words. A cue whose player cannot fade plays to its end
   * instead of being cut, and one with nothing heard yet ends at once.
   */
  yieldToReply(): void {
    this.replyComing()
    const { playing } = this
    if (!playing || playing.fading || !playing.player.fadeOut?.(CUE_FADE_MS)) return
    // Nothing of it was heard yet: it ended at once, and the reply goes now.
    if (this.playing !== playing) return
    // The fade ends it: the cap for a cue that never ends must not cut the fade short.
    if (playing.hold) clearTimeout(playing.hold)
    playing.hold = null
    playing.fading = setTimeout(() => {
      playing.fading = null
      if (this.playing === playing) this.stopPlaying()
    }, CUE_FADE_MS)
  }

  /** Stops the wait and any cue at once (the person speaks or taps, voice chat ends, cues are turned off). */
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
    playing.player.stop()
    this.release(playing)
  }

  /**
   * What waited for the cue goes on. A cue stopped along with everything else (voice chat listens again or ends)
   * releases it only after that is done, so a reply already let go never starts.
   */
  private release(playing: Playing): void {
    if (playing.hold) clearTimeout(playing.hold)
    playing.hold = null
    if (playing.fading) clearTimeout(playing.fading)
    playing.fading = null
    const quiet = playing.quiet.splice(0)
    if (quiet.length) queueMicrotask(() => { for (const go of quiet) go() })
  }

  private schedule(delay: number): void {
    this.timer = setTimeout(() => {
      this.timer = null
      this.cue()
    }, delay)
  }

  private followUp(): void {
    const { followUpMs } = this.timing
    this.schedule(followUpMs[Math.min(Math.max(this.spoken - 1, 0), followUpMs.length - 1)])
  }

  private context(): CueContext {
    return !this.spoken ? 'thinking' : this.now() - this.waitStarted >= this.timing.longAfterMs ? 'long' : 'working'
  }

  /** The phrase `context` says next. */
  private next(context: CueContext): string {
    let phrase = this.upcoming.get(context)
    if (phrase === undefined) {
      const pool = CUE_PHRASES[context].filter((candidate) => candidate !== this.last)
      phrase = pool[Math.min(pool.length - 1, Math.floor(this.random() * pool.length))]
      this.upcoming.set(context, phrase)
    }
    return phrase
  }

  private cue(): void {
    if (!this.waiting) return
    // The agent waits for the person (an approval, a question): the wait is not for the reply yet.
    if (this.deps.genuine && !this.deps.genuine()) return this.schedule(this.timing.initialDelayMs)
    if (this.humNext) {
      this.humNext = false
      const hum = this.cache.get(HUM)
      if (!hum) return this.cue()
      return this.play(hum, HUM_VOLUME, () => this.schedule(this.timing.humGapMs))
    }
    const context = this.context()
    const phrase = this.next(context)
    const clips = this.cache.get(phrase)
    this.spoken++
    // Not voiced yet: this cue is skipped, and the next wait's quiet is spent preparing it.
    if (!clips) return this.followUp()
    // The next one differs, and is voiced while voice chat next listens.
    this.last = phrase
    this.upcoming.delete(context)
    this.next(context)
    this.play(clips, 1, () => this.followUp())
  }

  private play(clips: readonly SpeechClip[], volume: number, then: () => void): void {
    let playing: Playing
    const ended = () => {
      if (this.playing !== playing) return
      this.playing = null
      this.release(playing)
      if (this.waiting) then()
    }
    const player = this.deps.createPlayer({ playing: () => undefined, done: ended, failed: ended }, volume === 1 ? { cue: true } : { volume, cue: true })
    playing = { player, quiet: [], hold: null, fading: null }
    this.playing = playing
    for (const clip of clips) player.push(clip)
    player.end()
  }

  /** The hum first, then the phrase each context says next; each is asked of the computer once. */
  private async fill(signal: AbortSignal): Promise<void> {
    for (;;) {
      const phrase = [HUM, ...CONTEXTS.map((context) => this.next(context))].find((wanted) => !this.cache.has(wanted))
      if (phrase === undefined || signal.aborted) return
      let generation = this.generation
      const clips: SpeechClip[] = []
      try {
        await this.deps.speak(phrase, {
          signal,
          onClip: (clip) => {
            if (signal.aborted) return
            const before = this.generation
            this.noteRate(clip.rate)
            // Its own first clip told of a new speed: the phrases let go were the old ones, and this one is new.
            if (!clips.length && before === generation) generation = this.generation
            clips.push(clip)
          },
        })
      } catch {
        // No voice could say it: try again the next time voice chat listens.
        return
      }
      if (signal.aborted) return
      if (!clips.length) return
      if (this.generation === generation) this.cache.set(phrase, clips)
    }
  }
}
