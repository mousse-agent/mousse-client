// Voice chat's player that starts a clip as its first piece arrives (draft). The computer sends each clip as a WAV file
// cut into pieces of about 30 KB to send them; ClipPlayer waits for the whole file and loads it into an audio element.
// This one reads the WAV's samples piece by piece and schedules them back to back in Web Audio, so the voice starts
// once the first piece is here and plays on without a seam. Audio that is not plain WAV is decoded once its clip is
// whole; a clip to play at another rate (a provider's audio at the read aloud speed, with the pitch kept) plays in an
// audio element, as ClipPlayer does, in its turn.
import type { SpeechClip, SpeechClipPart } from '../../connection/speech'
import type { ClipPlayed } from './heardReply'
import { keepSounding, watchElement } from './keepSounding'

export interface StreamingPlayerEvents {
  playing(): void
  /** Every clip pushed so far has played, and more may come (as ClipPlayer tells it). */
  idle?(): void
  done(): void
  /** A clip could not be played: ends the playback. */
  failed?(error: Error): void
}

/** What the player needs of Web Audio; a test passes a fake. */
export interface PlayerAudio {
  context(): AudioContext
  /** The context outlives the player (voice chat's output, open for all its turns): the player never closes it. */
  keep?: boolean
  /** An audio element for a clip played at another rate. */
  element(clip: SpeechClip): { audio: HTMLAudioElement; release(): void }
  /**
   * Takes the phone's audio focus while a reply plays (Web Audio holds none): `held` tells when a call or another app
   * takes it, and when it comes back. Without it the player never yields.
   */
  focus?(held: (held: boolean) => void, refused?: () => void): { release(): void }
  /** Web Audio could not be made, or never ran: the next player should not count on it. */
  broken?(): void
  /** How far the context's clock moves at a time, as watched (`watchClock`); 0 until known. */
  clockStep?(): number
}

/** Audio is scheduled this far ahead of now, so the first samples are not cut. */
const LEAD_S = 0.03
/** A clock that moves more than this at a time is coarse: a first piece then starts a whole step ahead. */
const COARSE_STEP_S = 0.03
/** Added to a coarse step for a first piece's lead. */
const STEP_MARGIN_S = 0.01
/** A first piece's lead while the clock's step is not known yet: more than the emulator's 91 ms step. */
const UNMEASURED_LEAD_S = 0.1


interface WavFormat {
  channels: number
  sampleRate: number
  /** Where the samples start in the file. */
  dataAt: number
}

/** The format of a 16-bit PCM WAV file from its first bytes; null when it is not one, undefined until enough came. */
export function wavFormat(head: Uint8Array): WavFormat | null | undefined {
  if (head.length < 12) return undefined
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength)
  const tag = (at: number) => String.fromCharCode(head[at]!, head[at + 1]!, head[at + 2]!, head[at + 3]!)
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null
  let at = 12
  let format: { channels: number; sampleRate: number } | null = null
  while (at + 8 <= head.length) {
    const id = tag(at)
    const size = view.getUint32(at + 4, true)
    if (id === 'data') return format ? { ...format, dataAt: at + 8 } : null
    if (id === 'fmt ') {
      if (at + 8 + 16 > head.length) return undefined
      const audioFormat = view.getUint16(at + 8, true)
      const channels = view.getUint16(at + 10, true)
      const sampleRate = view.getUint32(at + 12, true)
      const bits = view.getUint16(at + 22, true)
      if (audioFormat !== 1 || bits !== 16 || channels < 1 || sampleRate < 1) return null
      format = { channels, sampleRate }
    }
    at += 8 + size + (size % 2)
  }
  return undefined
}

/** One stretch of scheduled sound, in the context's time. */
interface Span {
  start: number
  end: number
}

/** Sound held back while paused: `wait` of silence before it, from `offset` into its buffer. */
interface Held {
  clip: Clip
  buffer: AudioBuffer
  offset: number
  wait: number
}

/** A scheduled stretch of a buffer, kept so a pause can stop it and play on from where it stopped. */
interface Live {
  clip: Clip
  buffer: AudioBuffer
  offset: number
  span: Span
  source: AudioBufferSourceNode
  /** The silence meant before it: a clip's pause, or nothing within a clip; never the lead. */
  gap: number
}

interface Clip {
  sound: ClipPlayed
  gapMs: number
  mimeType: string
  rate: number
  /** Bytes of the file received so far, until its format is known (WAV) or it is whole (other audio). */
  pending: Uint8Array[]
  pendingBytes: number
  /** Samples left over from the last piece, short of a whole frame. */
  carry: Uint8Array | null
  format: WavFormat | null | undefined
  /** It plays in an audio element (another rate) or is decoded whole (not plain WAV). */
  whole: boolean
  complete: boolean
  spans: Span[]
  /** Frames scheduled so far, and their length at normal speed. */
  seconds: number
  element?: { audio: HTMLAudioElement; release(): void }
  /** Its whole file is being decoded. */
  decoding?: boolean
}

/** play() interrupted by pause() rejects with AbortError: that is the pause, not a failure. */
const isAbort = (error: unknown): boolean => !!error && typeof error === 'object' && (error as { name?: unknown }).name === 'AbortError'

/** A context that is not running this long after sound was scheduled on it never will: the reply fails. */
const NOT_RUNNING_MS = 1500

/**
 * Plays voice chat's clips as they arrive. `pushPart` gives a clip's pieces in order; `push` gives a whole clip at once.
 * Clips play in the order they came; a clip waits `gapMs` after the one before ended. `pause` holds everything,
 * `resume` goes on, `stop` ends it for good. `played` tells how much of each clip came out of the speaker.
 */
export class StreamingClipPlayer {
  private readonly clips: Clip[] = []
  /** The clip whose pieces come now. */
  private open: Clip | null = null
  /** The first clip not yet played to its end: scheduling waits at an audio element's clip until it has ended. */
  private head = 0
  private ctx: AudioContext | null = null
  /** Where the next sound starts, in the context's time; also when the sound so far ends. */
  private cursor = 0
  private readonly live = new Set<Live>()
  /** What a pause took off the speaker, and what came meanwhile, in order: played on from there on resume. */
  private held: Held[] = []
  private playingSent = false
  private playingTimer: ReturnType<typeof setTimeout> | null = null
  private finished = false
  private stopped = false
  /** The sound is held: by `pause`, by the phone (a call), or both. */
  private paused = false
  private pausedByCaller = false
  private heldByPhone = false
  private focus: { release(): void } | null = null
  /** The clip playing in an audio element, if one does. */
  private elementClip: Clip | null = null
  /** The pause before a clip that plays in an audio element. */
  private elementTimer: ReturnType<typeof setTimeout> | null = null
  /** Web Audio could not be made: every clip plays whole in an audio element. */
  private noWebAudio = false
  private sounded = false
  private idleSent = false
  private watchdog: ReturnType<typeof setTimeout> | null = null
  /** The context has run for this player. */
  private ran = false
  /** Ends what watches over the context, and over the audio element playing. */
  private letContext: (() => void) | null = null
  private letElement: (() => void) | null = null
  /** `idle` and `done` wait for the speaker to play out what was scheduled. */
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private doneTimer: ReturnType<typeof setTimeout> | null = null
  /** Each play() of an audio element; an answer to an older one changes nothing. */
  private playAttempt = 0

  constructor(private readonly events: StreamingPlayerEvents, private readonly audio: PlayerAudio = webAudio()) {}

  push(clip: SpeechClip, gapMs = 0): void {
    this.pushPart({ index: clip.index, bytes: clip.bytes, last: true, mimeType: clip.mimeType, rate: clip.rate }, gapMs)
  }

  /** A piece of a clip; the first piece of a clip opens it, with its `gapMs`; the one marked `last` completes it. */
  pushPart(part: SpeechClipPart, gapMs = 0): void {
    if (this.stopped) return
    let clip = this.open
    if (!clip) {
      const sound: ClipPlayed = { share: 0 }
      clip = {
        sound, gapMs, mimeType: part.mimeType, rate: part.rate, pending: [], pendingBytes: 0, carry: null,
        format: undefined, whole: part.rate !== 1, complete: false, spans: [], seconds: 0,
      }
      this.clips.push(clip)
      this.open = clip
    }
    clip.pending.push(part.bytes)
    clip.pendingBytes += part.bytes.length
    if (part.last) {
      clip.complete = true
      this.open = null
    }
    this.advance()
  }

  /** No more clips will come; ends once the last one has played. */
  end(): void {
    this.finished = true
    this.checkDone()
  }

  /**
   * Holds the sound where it is. The output is never suspended (an output put to sleep can lose the start of what plays
   * when it wakes): what is scheduled is stopped, and kept to play on from the same sample.
   */
  pause(): void {
    if (this.stopped || this.pausedByCaller) return
    this.pausedByCaller = true
    this.hold()
  }

  resume(): void {
    if (this.stopped || !this.pausedByCaller) return
    this.pausedByCaller = false
    this.playOn()
  }

  /** A call or another app took the phone's sound, or gave it back. */
  private phoneHeld(held: boolean): void {
    if (this.stopped || held === this.heldByPhone) return
    this.heldByPhone = held
    if (held) this.hold()
    else this.playOn()
  }

  private hold(): void {
    if (this.paused) return
    this.paused = true
    if (this.playingTimer) clearTimeout(this.playingTimer)
    this.playingTimer = null
    // A clip waiting for its pause before an audio element starts it once the sound plays on again.
    if (this.elementTimer) clearTimeout(this.elementTimer)
    this.elementTimer = null
    this.clearEndTimers()
    // When sound starts again, `playing` is told again.
    this.playingSent = false
    this.playAttempt++
    this.elementClip?.element?.audio.pause()
    const ctx = this.ctx
    if (!ctx) return
    // Where it has really rendered: an estimate ahead of it would skip sound on resume.
    const now = ctx.currentTime
    let before = now
    for (const live of [...this.live].sort((a, b) => a.span.start - b.span.start)) {
      live.source.onended = null
      try { live.source.stop() } catch { /* not started yet */ }
      this.live.delete(live)
      const { span } = live
      const ends = span.end
      if (ends <= now) continue
      if (span.start < now) {
        // Begun: what played stays counted, the rest plays on from here.
        const played = now - span.start
        span.end = now
        this.held.push({ clip: live.clip, buffer: live.buffer, offset: live.offset + played, wait: 0 })
      } else {
        live.clip.spans.splice(live.clip.spans.indexOf(span), 1)
        // What is left of its pause, without the lead it was scheduled with: pauses one after another add none.
        this.held.push({ clip: live.clip, buffer: live.buffer, offset: live.offset, wait: Math.min(live.gap, Math.max(0, span.start - before)) })
      }
      // The silence before the next one counts from where this one would have ended.
      before = Math.max(before, ends)
    }
    this.cursor = now
  }

  private playOn(): void {
    if (!this.paused || this.pausedByCaller || this.heldByPhone) return
    this.paused = false
    if (this.elementClip?.element) this.playAudio(this.elementClip)
    const held = this.held
    this.held = []
    if (held.length) {
      const ctx = this.context()
      let cursor = this.startFrom(ctx)
      for (const { clip, buffer, offset, wait } of held) {
        this.play(clip, buffer, offset, cursor + wait, wait)
        // From where it really starts (`play` counts it so), not where it was asked to.
        cursor = this.cursor
      }
      this.cursor = cursor
    }
    this.advance()
    this.checkDone()
  }

  private clearEndTimers(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    if (this.doneTimer) clearTimeout(this.doneTimer)
    this.idleTimer = null
    this.doneTimer = null
  }

  stop(): void {
    if (this.stopped) return
    this.measure()
    this.stopped = true
    if (this.playingTimer) clearTimeout(this.playingTimer)
    if (this.elementTimer) clearTimeout(this.elementTimer)
    if (this.watchdog) clearTimeout(this.watchdog)
    this.clearEndTimers()
    for (const { source } of this.live) {
      source.onended = null
      try { source.stop() } catch { /* not started yet */ }
    }
    this.live.clear()
    this.held = []
    this.releaseElement()
    this.letGo()
  }

  /** Done with the context: closed, or, when it outlives the player, left running for the next one. */
  private letGo(): void {
    this.focus?.release()
    this.focus = null
    this.letContext?.()
    const ctx = this.ctx
    this.ctx = null
    if (ctx && !this.audio.keep) void ctx.close().catch(() => undefined)
  }

  /** How much of each clip has played, in the order they came; it stays readable after `stop`. */
  played(): readonly ClipPlayed[] {
    this.measure()
    return this.clips.map((clip) => clip.sound)
  }

  /** Brings each clip's share up to what has come out of the speaker by now: the output plays a little behind. */
  private measure(): void {
    if (this.stopped) return
    const now = this.ctx ? this.ctx.currentTime - outputLatency(this.ctx) : undefined
    for (const clip of this.clips) {
      if (clip.element) {
        const { currentTime, duration } = clip.element.audio
        if (Number.isFinite(duration) && duration > 0) {
          clip.sound.seconds = duration
          clip.sound.share = Math.max(clip.sound.share, Math.min(1, currentTime / duration))
        }
        continue
      }
      if (now === undefined || clip.spans.length === 0) continue
      const heard = clip.spans.reduce((sum, span) => sum + Math.max(0, Math.min(now, span.end) - span.start), 0)
      clip.sound.seconds = clip.seconds
      if (clip.seconds > 0) clip.sound.share = Math.max(clip.sound.share, Math.min(1, heard / clip.seconds))
    }
  }

  private context(): AudioContext {
    if (!this.ctx) {
      this.ctx = this.audio.context()
      this.cursor = renderTime(this.ctx)
      if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined)
      this.letContext = keepSounding(this.ctx, { idle: () => this.paused || this.live.size === 0, onLost: (error) => this.lost(error) })
    }
    return this.ctx
  }

  /** The context, or null when the phone cannot make one: the player then plays every clip in audio elements. */
  private webAudio(): AudioContext | null {
    if (this.noWebAudio) return null
    try {
      return this.context()
    } catch (error) {
      console.warn('[voice] No Web Audio; the reply plays in audio elements:', error)
      this.noWebAudio = true
      this.audio.broken?.()
      return null
    }
  }

  /** Schedules what can be scheduled, in order, up to a clip that must play whole and has not ended. */
  private advance(): void {
    if (this.stopped) return
    while (this.head < this.clips.length) {
      const clip = this.clips[this.head]!
      if (clip.element || clip.decoding) return
      if (clip.whole || clip.format === null || this.noWebAudio) {
        if (!clip.complete) return
        if (clip.rate !== 1 || this.noWebAudio) {
          // Its own rate, with the pitch kept (or no Web Audio): an audio element, once the sound before it has ended.
          this.startElementWhenClear(clip)
          return
        }
        this.decodeWhole(clip)
        return
      }
      this.scheduleWav(clip)
      // Found not to be plain WAV, or no Web Audio: it plays whole instead.
      if (clip.format === null || this.noWebAudio) continue
      if (!clip.complete || clip.pendingBytes > 0) return
      this.head++
    }
    this.checkDone()
  }

  /** Schedules the samples of a WAV clip received so far. */
  private scheduleWav(clip: Clip): void {
    if (clip.pendingBytes === 0) return
    // Without Web Audio nothing of it is read: it plays whole in an audio element, header and all.
    const ctx = this.webAudio()
    if (!ctx) return
    let bytes = joinParts(clip.carry ? [clip.carry, ...clip.pending] : clip.pending)
    clip.carry = null
    clip.pending = []
    clip.pendingBytes = 0
    if (clip.format === undefined) {
      clip.format = wavFormat(bytes)
      if (clip.format === undefined && !clip.complete) {
        clip.carry = bytes
        return
      }
      if (!clip.format) {
        // Not a 16-bit PCM WAV after all: it is decoded whole.
        clip.format = null
        clip.pending = [bytes]
        clip.pendingBytes = bytes.length
        return
      }
      bytes = bytes.subarray(clip.format.dataAt)
    }
    if (!clip.format) return
    const { channels, sampleRate } = clip.format
    const frameBytes = 2 * channels
    const usable = bytes.length - (bytes.length % frameBytes)
    if (usable < bytes.length) clip.carry = bytes.slice(usable)
    if (usable === 0) return
    const frames = usable / frameBytes
    const buffer = ctx.createBuffer(channels, frames, sampleRate)
    const view = new DataView(bytes.buffer, bytes.byteOffset, usable)
    for (let channel = 0; channel < channels; channel++) {
      const data = buffer.getChannelData(channel)
      for (let frame = 0; frame < frames; frame++) data[frame] = view.getInt16((frame * channels + channel) * 2, true) / 32768
    }
    this.schedule(clip, buffer)
  }

  /** Decodes a whole clip that is not plain WAV, then schedules it and goes on. */
  private decodeWhole(clip: Clip): void {
    if (clip.pendingBytes === 0) {
      this.head++
      return this.advance()
    }
    const bytes = joinParts(clip.pending)
    clip.pending = []
    clip.pendingBytes = 0
    // Until it is decoded, nothing after it is scheduled.
    const ctx = this.webAudio()
    if (!ctx) {
      clip.pending = [bytes]
      clip.pendingBytes = bytes.length
      return this.advance()
    }
    clip.decoding = true
    const copy = bytes.slice().buffer
    ctx.decodeAudioData(copy).then((buffer) => {
      clip.decoding = false
      if (this.stopped) return
      this.schedule(clip, buffer)
      this.head++
      this.advance()
    }, (error: unknown) => this.fail(error))
  }

  /**
   * The earliest new sound can start. While sound plays, what follows goes on from where it ends (the cursor), so only
   * the context's own clock bounds it: an estimate ahead of it would open a silence within speech. From silence, the
   * clock is brought up to now when it can be. Sound asked to start in the past starts at once: `play` counts it from
   * when it really starts.
   */
  private startFrom(ctx: AudioContext): number {
    if (this.live.size > 0) return ctx.currentTime + LEAD_S
    // On a clock that moves in coarse steps (91 ms on the emulator), the reading can be most of a step old: a first
    // piece is started a whole step ahead of it, so it never starts in the past and overlaps what follows (nor is held
    // at a place it never reached). Until the step is known, a lead longer than such a step. Elsewhere the short lead,
    // from the clock brought up to now.
    const step = this.audio.clockStep?.()
    if (step === undefined) return renderTime(ctx) + LEAD_S
    if (step === 0) return ctx.currentTime + UNMEASURED_LEAD_S
    if (step > COARSE_STEP_S) return ctx.currentTime + step + STEP_MARGIN_S
    return renderTime(ctx) + LEAD_S
  }

  /** Plays `buffer` as the next sound of `clip`, after the clip's pause when it is the clip's first sound. */
  private schedule(clip: Clip, buffer: AudioBuffer): void {
    const first = clip.seconds === 0
    clip.seconds += buffer.duration
    const gap = first ? clip.gapMs / 1000 : 0
    if (this.paused) {
      this.held.push({ clip, buffer, offset: 0, wait: gap })
      return
    }
    const ctx = this.context()
    // A pause before a clip counts from when the sound before it ended; a piece that came late starts as soon as it can.
    this.play(clip, buffer, 0, Math.max(this.cursor + gap, this.startFrom(ctx)), gap)
  }

  /** Starts `buffer` from `offset` at `start`, on the context's clock. */
  private play(clip: Clip, buffer: AudioBuffer, offset: number, start: number, gap = 0): void {
    if (!this.focus && this.audio.focus) this.focus = this.audio.focus((held) => this.phoneHeld(held), () => this.focusRefused())
    const ctx = this.context()
    // `playing` is timed from where the context has really rendered: an estimate ahead of it would tell it too soon.
    const now = ctx.currentTime
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(ctx.destination)
    const span = { start, end: start + buffer.duration - offset }
    const live: Live = { clip, buffer, offset, span, source, gap }
    source.onended = () => {
      this.live.delete(live)
      // A clip waiting for the sound before it to end may start now.
      this.advance()
      this.checkDone()
    }
    this.live.add(live)
    source.start(start, offset)
    clip.spans.push(span)
    this.cursor = span.end
    this.sounded = true
    this.idleSent = false
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    if (!this.playingSent) {
      this.playingSent = true
      // Told when the sound begins, as an audio element tells it; only once the context really runs.
      const tell = () => {
        this.playingTimer = null
        if (this.stopped || this.paused) return
        if (ctx.state !== 'running') {
          this.playingTimer = setTimeout(tell, 100)
          return
        }
        this.events.playing()
      }
      this.playingTimer = setTimeout(tell, Math.max(0, (start - now + outputLatency(ctx)) * 1000))
    }
    this.watchRunning(ctx)
  }

  /**
   * A context the phone never lets run would hold the reply silent for good: it fails instead, and is not used again. One
   * that ran and stopped is brought back by `keepSounding`.
   */
  private watchRunning(ctx: AudioContext): void {
    if (ctx.state === 'running') this.ran = true
    else if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined)
    if (this.ran || this.watchdog) return
    this.watchdog = setTimeout(() => {
      this.watchdog = null
      if (this.stopped || this.paused) return
      if (ctx.state === 'running') this.ran = true
      else this.lost(new Error('The phone did not let voice chat play its sound.'))
    }, NOT_RUNNING_MS)
  }

  /** The phone plays nothing of the context, and will not: the next turns play as ClipPlayer does. */
  private lost(error: Error): void {
    this.audio.broken?.()
    this.fail(error)
  }

  /**
   * A clip at another rate (or with no Web Audio) plays in an audio element once all scheduled sound has ended and
   * nothing is held, after its pause. The element is made only then, so a stop meanwhile leaves nothing behind.
   */
  private startElementWhenClear(clip: Clip): void {
    if (this.elementTimer || this.elementClip || this.paused || this.live.size > 0 || this.held.length > 0) return
    this.elementTimer = setTimeout(() => {
      this.elementTimer = null
      if (this.stopped || this.paused || this.live.size > 0 || this.held.length > 0) return
      this.playElement(clip)
    }, clip.gapMs)
  }

  private playElement(clip: Clip): void {
    const bytes = joinParts(clip.carry ? [clip.carry, ...clip.pending] : clip.pending)
    clip.carry = null
    clip.pending = []
    clip.pendingBytes = 0
    // The element holds the phone's audio focus itself: the quiet focus loop stops, so two elements never play at once.
    this.focus?.release()
    this.focus = null
    const element = this.audio.element({ index: 0, bytes, mimeType: clip.mimeType, rate: clip.rate })
    clip.element = element
    this.elementClip = clip
    element.audio.onended = () => {
      clip.sound.share = 1
      this.releaseElement()
      if (this.ctx) this.cursor = renderTime(this.ctx)
      this.head++
      this.advance()
      this.checkDone()
    }
    element.audio.onerror = () => this.fail(new Error('The audio from the computer could not be played.'))
    this.letElement = watchElement(element.audio, (error) => this.fail(error))
    this.sounded = true
    this.idleSent = false
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    this.playAudio(clip)
  }

  /** Plays `clip`'s element; `playing` is told once it plays. An answer to an earlier attempt (cut off by a pause) changes nothing. */
  private playAudio(clip: Clip): void {
    const audio = clip.element?.audio
    if (!audio || this.paused) return
    const attempt = ++this.playAttempt
    audio.play().then(() => {
      if (attempt !== this.playAttempt || this.stopped || this.paused || this.elementClip !== clip || this.playingSent) return
      this.playingSent = true
      this.events.playing()
    }, (error: unknown) => {
      if (attempt !== this.playAttempt || this.stopped) return
      if (this.paused && isAbort(error)) return
      this.fail(error)
    })
  }

  /**
   * The phone would not let the quiet focus sound play: this reply cannot yield to a call. It plays on, and the next turns
   * play as ClipPlayer does, whose own audio elements hold the focus.
   */
  private focusRefused(): void {
    if (this.stopped) return
    console.warn('[voice] The phone refused the audio focus; later replies play in audio elements.')
    this.audio.broken?.()
  }

  private releaseElement(): void {
    const clip = this.elementClip
    this.elementClip = null
    this.letElement?.()
    if (!clip?.element) return
    const { audio } = clip.element
    const { currentTime, duration } = audio
    if (Number.isFinite(duration) && duration > 0) {
      clip.sound.seconds = duration
      clip.sound.share = Math.max(clip.sound.share, Math.min(1, currentTime / duration))
    }
    audio.onended = null
    audio.onerror = null
    clip.element.release()
    delete clip.element
  }

  /** Tells `idle` once all pushed so far has played, and `done` once that is all, after the speaker has played it out. */
  private checkDone(): void {
    if (this.stopped || this.paused || this.open || this.elementTimer || this.elementClip) return
    if (this.head < this.clips.length || this.live.size > 0 || this.held.length > 0) return
    const tail = this.ctx ? outputLatency(this.ctx) * 1000 : 0
    if (!this.finished) {
      if (!this.sounded || this.idleSent || this.idleTimer) return
      // After `playing`, which is told once the sound reaches the speaker: `idle` waits as long, and never comes first.
      const tellIdle = () => {
        this.idleTimer = null
        if (this.stopped || this.paused || this.live.size > 0 || this.elementClip || this.elementTimer) return
        if (this.playingTimer) {
          this.idleTimer = setTimeout(tellIdle, 20)
          return
        }
        this.idleSent = true
        this.playingSent = false
        this.events.idle?.()
      }
      this.idleTimer = setTimeout(tellIdle, tail)
      return
    }
    if (this.doneTimer) return
    const finish = () => {
      this.doneTimer = null
      if (this.stopped) return
      for (const clip of this.clips) if (clip.spans.length) clip.sound.share = 1
      this.stopped = true
      if (this.watchdog) clearTimeout(this.watchdog)
      this.letGo()
      this.events.done()
    }
    if (tail > 0) this.doneTimer = setTimeout(finish, tail)
    else finish()
  }

  private fail(error: unknown): void {
    if (this.stopped) return
    this.stop()
    const cause = error instanceof Error ? error : new Error(String(error))
    if (this.events.failed) this.events.failed(cause)
    else console.warn('[voice] A clip could not be played:', cause.message)
  }
}

function joinParts(parts: readonly Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]!
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const joined = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    joined.set(part, at)
    at += part.length
  }
  return joined
}

/** An output timestamp older than this is not trusted. */
const STAMP_FRESH_S = 0.5
/** The estimate never moves a start further ahead than this. */
const AHEAD_MAX_S = 0.2

/**
 * Where new sound can start now, for scheduling only, and whether that is sure. `currentTime` moves in steps (91 ms on
 * the emulator), so it can be most of a step old: sound scheduled from it starts in the past, overlapping what follows.
 * The output's timestamp says which context time the speaker played at a moment of the page's clock, which brings the
 * reading forward. It is trusted only while the context runs and the timestamp is under STAMP_FRESH_S old, and never
 * by more than AHEAD_MAX_S: an old timestamp (a suspended or stalled output) would push sound far into the future.
 * Never for where sound has played: that is `currentTime`, as an estimate ahead of it would skip sound.
 */
export function renderClock(ctx: AudioContext): { time: number; sure: boolean } {
  const read = ctx.currentTime
  if (ctx.state !== 'running') return { time: read, sure: false }
  const stamp = (ctx as { getOutputTimestamp?: () => AudioTimestamp }).getOutputTimestamp?.()
  if (!stamp || typeof stamp.contextTime !== 'number' || !(typeof stamp.performanceTime === 'number' && stamp.performanceTime > 0)) return { time: read, sure: false }
  const elapsed = (performance.now() - stamp.performanceTime) / 1000
  if (elapsed < 0 || elapsed > STAMP_FRESH_S) return { time: read, sure: false }
  // The speaker plays what was rendered a latency before.
  const estimate = stamp.contextTime + elapsed + outputLatency(ctx)
  return { time: Math.min(Math.max(read, estimate), read + AHEAD_MAX_S), sure: true }
}

export function renderTime(ctx: AudioContext): number {
  return renderClock(ctx).time
}

/** How often `watchClock` looks at the context's clock, in ms. */
const WATCH_MS = 10

/** How many of the clock's latest moves `watchClock` keeps. */
const MOVES_KEPT = 16
/** Moves seen before the step counts as known: one alone may be a stray small one. */
const MOVES_NEEDED = 2

/**
 * Watches how far a context's clock moves at a time: the middle of its latest moves between two readings that differ,
 * while it runs. A look that misses a move sees two or more steps at once, and a stray small move can happen once; the
 * middle of many moves is the step either way. 0 until MOVES_NEEDED moves are seen; never more than AHEAD_MAX_S.
 */
export function watchClock(ctx: AudioContext): { step(): number; stop(): void } {
  let value = ctx.currentTime
  const moves: number[] = []
  const look = () => {
    const read = ctx.currentTime
    if (ctx.state === 'running' && read > value) {
      moves.push(Math.min(read - value, AHEAD_MAX_S))
      if (moves.length > MOVES_KEPT) moves.shift()
    }
    value = read
  }
  const timer = setInterval(look, WATCH_MS)
  return {
    step: () => {
      look()
      if (moves.length < MOVES_NEEDED) return 0
      // The upper middle: with one stray small move and one step, it is the step.
      const sorted = [...moves].sort((a, b) => a - b)
      return sorted[Math.floor(sorted.length / 2)]!
    },
    stop: () => clearInterval(timer),
  }
}

/** How far behind the context's clock the speaker plays. */
function outputLatency(ctx: AudioContext): number {
  const latency = (ctx as { outputLatency?: number }).outputLatency
  return typeof latency === 'number' && latency > 0 ? latency : ctx.baseLatency > 0 ? ctx.baseLatency : 0
}

/** The computer's voices speak at 24 kHz. A context at that rate also joins pieces without a click on an output at
 * 44.1 kHz, where one at the output's own rate clicks (measured in a browser on such an output; the emulator is 48 kHz). */
const VOICE_RATE = 24_000

function newContext(): AudioContext {
  const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  try {
    return new Context({ latencyHint: 'interactive', sampleRate: VOICE_RATE })
  } catch {
    return new Context({ latencyHint: 'interactive' })
  }
}

/** The phone's own Web Audio, and audio elements as ClipPlayer makes them. */
export function webAudio(): PlayerAudio {
  return { context: newContext, element: audioElement, focus: audioFocus }
}

/**
 * Voice chat's output: one context for all its turns, opened when voice chat starts (`warm`), so the first words of a
 * reply do not wait for the phone to open its sound output, nor lose their start to an output still waking up. `close`
 * lets it go when voice chat ends.
 */
export function voiceOutput(): PlayerAudio & { warm(): void; close(): void; usable(): boolean } {
  let ctx: AudioContext | null = null
  let awake: AudioBufferSourceNode | null = null
  let clock: ReturnType<typeof watchClock> | null = null
  let broken = false
  const open = () => {
    if (!ctx || ctx.state === 'closed') {
      clock?.stop()
      ctx = newContext()
      awake = keepAwake(ctx)
      clock = watchClock(ctx)
    }
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined)
    return ctx
  }
  const close = () => {
    const closing = ctx
    ctx = null
    try { awake?.stop() } catch { /* never started */ }
    awake = null
    clock?.stop()
    clock = null
    void closing?.close().catch(() => undefined)
  }
  return {
    keep: true,
    context: open,
    element: audioElement,
    focus: audioFocus,
    clockStep: () => clock?.step() ?? 0,
    warm: () => {
      if (broken) return
      try {
        open()
      } catch (error) {
        console.warn('[voice] No Web Audio; voice chat plays its replies in audio elements:', error)
        broken = true
      }
    },
    close,
    // Web Audio failed once: the next turns play as ClipPlayer does. The context stays open for a reply playing on it now
    // (its focus sound was refused, say), and closes with voice chat.
    broken: () => {
      broken = true
    },
    usable: () => !broken,
  }
}

/**
 * A sound too quiet to hear (one step of 16-bit audio, about -90 dB), looped on `ctx`: an output that goes to sleep on
 * silence stays awake, so the start of a reply is not lost while it wakes up.
 */
export function keepAwake(ctx: AudioContext): AudioBufferSourceNode | null {
  try {
    const frames = Math.max(1, Math.round(ctx.sampleRate / 10))
    const buffer = ctx.createBuffer(1, frames, ctx.sampleRate)
    const data = buffer.getChannelData(0)
    for (let i = 0; i < frames; i++) data[i] = (i % 2 ? 1 : -1) / 32768
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.loop = true
    source.connect(ctx.destination)
    source.start()
    return source
  } catch {
    return null
  }
}

/** Half a second of a sound too quiet to hear (one step of 16-bit audio), as a WAV file. */
function quietWav(): Uint8Array {
  const rate = 8000
  const frames = rate / 2
  const bytes = new Uint8Array(44 + frames * 2)
  const view = new DataView(bytes.buffer)
  const ascii = (at: number, text: string) => { for (let i = 0; i < text.length; i++) bytes[at + i] = text.charCodeAt(i) }
  ascii(0, 'RIFF'); view.setUint32(4, 36 + frames * 2, true); ascii(8, 'WAVE'); ascii(12, 'fmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  ascii(36, 'data'); view.setUint32(40, frames * 2, true)
  for (let i = 0; i < frames; i++) view.setInt16(44 + i * 2, i % 2 ? 1 : -1, true)
  return bytes
}

/**
 * Holds the phone's audio focus as an audio element does, with a quiet sound looped in one: a call or another app that
 * takes the sound pauses it, and the phone plays it on when it gives the sound back (as it does ClipPlayer's elements).
 */
export function audioFocus(held: (held: boolean) => void, refused?: () => void): { release(): void } {
  const url = URL.createObjectURL(new Blob([quietWav() as Uint8Array<ArrayBuffer>], { type: 'audio/wav' }))
  const audio = new Audio()
  audio.loop = true
  audio.src = url
  let released = false
  let lost = false
  audio.onpause = () => {
    if (released || lost) return
    lost = true
    held(true)
  }
  audio.onplay = () => {
    if (released || !lost) return
    lost = false
    held(false)
  }
  void audio.play().catch((error: unknown) => {
    if (released) return
    console.warn('[voice] The phone refused the audio focus sound:', error)
    refused?.()
  })
  return {
    release: () => {
      if (released) return
      released = true
      audio.onpause = null
      audio.onplay = null
      audio.pause()
      audio.removeAttribute('src')
      URL.revokeObjectURL(url)
    },
  }
}

function audioElement(clip: SpeechClip): { audio: HTMLAudioElement; release(): void } {
  const url = URL.createObjectURL(new Blob([clip.bytes as Uint8Array<ArrayBuffer>], { type: clip.mimeType }))
  const audio = new Audio()
  audio.preload = 'auto'
  audio.src = url
  audio.preservesPitch = true
  audio.playbackRate = clip.rate
  return {
    audio,
    release: () => {
      audio.pause()
      audio.removeAttribute('src')
      URL.revokeObjectURL(url)
    },
  }
}

/** Whether this phone has the Web Audio the player needs: scheduling, holding and decoding. */
export function canStream(): boolean {
  if (typeof window === 'undefined') return false
  const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  const proto = Context?.prototype as Partial<AudioContext> | undefined
  return !!proto && typeof proto.createBufferSource === 'function' && typeof proto.suspend === 'function' && typeof proto.decodeAudioData === 'function'
}
