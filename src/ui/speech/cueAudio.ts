// Voice chat's fillers through Web Audio, for iOS, where an <audio> element plays at the volume of the phone's buttons
// whatever the page asks: a gain in front of each filler makes the hum soft and lets a filler fade out for the reply.
// Only the fillers go this way; replies keep their own <audio> element (ClipPlayer), as routing that element through
// Web Audio can take the sound from other audio on iOS. A filler this cannot play reliably is skipped, never played
// another way: the context is not running (not unlocked by a tap yet, interrupted by a call, the app in the background;
// WebKit may resume it by itself once an interruption is over, and fillers then play again),
// its sound cannot be read, or it would need another speed, which Web Audio can only give by changing the pitch.
import type { SpeechClip } from '../../connection/speech'
import { ClipPlayer } from './readAloud'
import type { VoiceModeDeps, VoicePlayer } from './voiceMode'

type PlayerEvents = { playing(): void; done(): void; failed(error: Error): void }

type ContextClass = typeof AudioContext

function contextClass(): ContextClass | undefined {
  const scope = globalThis as unknown as { AudioContext?: ContextClass; webkitAudioContext?: ContextClass }
  return scope.AudioContext ?? scope.webkitAudioContext
}

/** The audio context the fillers of one voice chat play in. */
export class CueAudio {
  private context: AudioContext | null = null

  /**
   * Called in the tap that starts voice chat: iOS lets a context make sound only once a person's gesture resumed it.
   * Safe to call again; a context that cannot be made leaves the fillers skipped.
   */
  unlock(): void {
    try {
      const Context = contextClass()
      if (!Context) return
      if (!this.context || this.context.state === 'closed') this.context = new Context()
      void this.context.resume().catch(() => undefined)
    } catch {
      this.context = null
    }
  }

  /** A player for one filler, at `volume` of full; it fails at once (and the filler is skipped) when it cannot play. */
  player(events: PlayerEvents, volume = 1): VoicePlayer {
    return new WebAudioCuePlayer(this.context, events, volume)
  }

  /** Voice chat is gone for good: the context goes too. */
  close(): void {
    const { context } = this
    this.context = null
    void context?.close().catch(() => undefined)
  }
}

/** The players voice chat uses: with `cues` (iOS) its fillers play through it, and every reply through an <audio> element. */
export function voicePlayers(cues: CueAudio | null): VoiceModeDeps['createPlayer'] {
  return (events, options) => (options?.cue && cues ? cues.player(events, options.volume) : new ClipPlayer(events, options?.volume))
}

/** Plays a filler's clips one after another through a gain, which can fade them out. */
export class WebAudioCuePlayer implements VoicePlayer {
  private readonly clips: SpeechClip[] = []
  private readonly sources: AudioBufferSourceNode[] = []
  private gain: GainNode | null = null
  private finished = false
  private stopped = false
  private started = false
  private settled = false
  private readonly onState = () => {
    if (this.context?.state !== 'running') this.fail(new Error('The phone stopped the sound'))
  }

  constructor(private readonly context: AudioContext | null, private readonly events: PlayerEvents, private readonly volume: number) {}

  push(clip: SpeechClip): void {
    if (!this.stopped) this.clips.push(clip)
  }

  end(): void {
    if (this.stopped || this.finished) return
    this.finished = true
    void this.start()
  }

  // A filler is never held: it plays or it is skipped.
  pause(): void {}
  resume(): void {}

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    this.settled = true
    this.release()
  }

  fadeOut(ms: number): boolean {
    const { context, gain } = this
    if (this.stopped || !context) return false
    // Nothing heard yet (its sound is still being read): it ends now, so the reply does not wait for a fade.
    if (!gain) {
      this.stopped = true
      this.done()
      return true
    }
    const now = context.currentTime
    gain.gain.cancelScheduledValues(now)
    gain.gain.setValueAtTime(gain.gain.value, now)
    // Down by most of the way in the first third, as the element fade does, so it sounds faded and not cut.
    gain.gain.setTargetAtTime(0, now, ms / 3000)
    return true
  }

  private async start(): Promise<void> {
    const { context } = this
    if (!context || context.state !== 'running') return this.fail(new Error('Sound is not ready on this phone'))
    if (this.clips.some((clip) => clip.rate !== 1)) return this.fail(new Error('The filler would play at another pitch'))
    // From now on: a call that comes and goes while the sound is being read still ends this filler.
    context.addEventListener('statechange', this.onState)
    let buffers: AudioBuffer[]
    try {
      // Each read gets its own copy: decoding takes the bytes away from the clip kept for next time.
      buffers = await Promise.all(this.clips.map((clip) => context.decodeAudioData(clip.bytes.slice().buffer as ArrayBuffer)))
    } catch (cause) {
      return this.fail(cause instanceof Error ? cause : new Error(String(cause)))
    }
    // Stopped, or the context stopped, while the sound was being read: nothing starts.
    if (this.stopped) return
    if (context.state !== 'running') return this.fail(new Error('The phone stopped the sound'))
    if (!buffers.length) return this.done()
    const gain = context.createGain()
    gain.gain.value = this.volume
    gain.connect(context.destination)
    this.gain = gain
    let at = context.currentTime
    buffers.forEach((buffer, index) => {
      const source = context.createBufferSource()
      source.buffer = buffer
      source.connect(gain)
      if (index === buffers.length - 1) source.onended = () => this.done()
      source.start(at)
      at += buffer.duration
      this.sources.push(source)
    })
    this.started = true
    this.events.playing()
  }

  private done(): void {
    if (this.settled) return
    this.settled = true
    this.release()
    this.events.done()
  }

  private fail(error: Error): void {
    if (this.settled) return
    this.settled = true
    this.stopped = true
    this.release()
    this.events.failed(error)
  }

  private release(): void {
    this.context?.removeEventListener('statechange', this.onState)
    for (const source of this.sources.splice(0)) {
      source.onended = null
      try {
        if (this.started) source.stop()
      } catch {
        // It had ended already.
      }
      source.disconnect()
    }
    this.gain?.disconnect()
    this.gain = null
  }
}
