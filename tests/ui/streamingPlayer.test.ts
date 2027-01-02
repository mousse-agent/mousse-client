import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StreamingClipPlayer, keepAwake, renderClock, renderTime, voiceOutput, watchClock, wavFormat, type PlayerAudio } from '../../src/ui/speech/streamingPlayer'
import type { SpeechClipPart } from '../../src/connection/speech'

const RATE = 24_000

/** A 16-bit mono WAV of `frames` samples, each sample its own index, so what is scheduled can be checked sample by sample. */
function wav(frames: number, rate = RATE, channels = 1): Uint8Array {
  const data = frames * 2 * channels
  const bytes = new Uint8Array(44 + data)
  const view = new DataView(bytes.buffer)
  const ascii = (at: number, text: string) => { for (let i = 0; i < text.length; i++) bytes[at + i] = text.charCodeAt(i) }
  ascii(0, 'RIFF'); view.setUint32(4, 36 + data, true); ascii(8, 'WAVE'); ascii(12, 'fmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true)
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2 * channels, true); view.setUint16(32, 2 * channels, true); view.setUint16(34, 16, true)
  ascii(36, 'data'); view.setUint32(40, data, true)
  for (let i = 0; i < frames * channels; i++) view.setInt16(44 + i * 2, i % 30_000, true)
  return bytes
}

/** `bytes` cut into pieces of `size`, as the computer sends a clip. */
function parts(index: number, bytes: Uint8Array, size: number, mimeType = 'audio/wav', rate = 1): SpeechClipPart[] {
  const out: SpeechClipPart[] = []
  for (let at = 0; at < bytes.length; at += size) out.push({ index, bytes: bytes.slice(at, at + size), last: at + size >= bytes.length, mimeType, rate })
  return out
}

interface Scheduled { start: number; offset: number; duration: number; samples: Float32Array; stopped: boolean; end(): void }

function fakeAudio() {
  const scheduled: Scheduled[] = []
  const elements: Array<{ audio: { play: ReturnType<typeof vi.fn>; pause: ReturnType<typeof vi.fn>; onended: (() => void) | null; onerror: (() => void) | null; currentTime: number; duration: number }; released: boolean; rate: number }> = []
  let decode: (bytes: ArrayBuffer) => Promise<AudioBuffer> = async (bytes) => buffer(1, bytes.byteLength / 2, RATE)
  /** How each element's play() answers; resolves by default. */
  let play: () => Promise<void> = () => Promise.resolve()
  let makeContext: (() => unknown) | null = null
  const broken = vi.fn()
  const ctx = {
    currentTime: 0,
    baseLatency: 0,
    outputLatency: 0,
    state: 'running' as AudioContextState,
    destination: {},
    suspend: vi.fn(async () => { ctx.state = 'suspended' }),
    resume: vi.fn(async () => { ctx.state = 'running' }),
    close: vi.fn(async () => { ctx.state = 'closed' }),
    createBuffer: (channels: number, frames: number, rate: number) => buffer(channels, frames, rate),
    createBufferSource() {
      const source = {
        buffer: null as AudioBuffer | null,
        onended: null as (() => void) | null,
        connect: () => undefined,
        loop: false,
        start(at = 0, offset = 0) {
          const entry: Scheduled = { start: at, offset, duration: source.buffer!.duration - offset, samples: source.buffer!.getChannelData(0), stopped: false, end: () => source.onended?.() }
          scheduled.push(entry)
          ;(source as unknown as { entry: Scheduled }).entry = entry
        },
        stop() { (source as unknown as { entry?: Scheduled }).entry && ((source as unknown as { entry: Scheduled }).entry.stopped = true) },
      }
      return source
    },
    decodeAudioData: (bytes: ArrayBuffer) => decode(bytes),
  }
  function buffer(channels: number, frames: number, rate: number): AudioBuffer {
    const data = Array.from({ length: channels }, () => new Float32Array(frames))
    return { duration: frames / rate, length: frames, numberOfChannels: channels, sampleRate: rate, getChannelData: (c: number) => data[c]! } as unknown as AudioBuffer
  }
  const focus = { held: null as ((held: boolean) => void) | null, refused: null as (() => void) | null, taken: 0, released: 0 }
  const audio: PlayerAudio = {
    focus: (held, refused) => {
      focus.held = held
      focus.refused = refused ?? null
      focus.taken++
      return { release: () => { focus.released++ } }
    },
    context: () => (makeContext ? makeContext() : ctx) as unknown as AudioContext,
    broken,
    element: (clip) => {
      const element = { audio: Object.assign(new EventTarget(), { play: vi.fn(() => play()), pause: vi.fn(), onended: null as (() => void) | null, onerror: null as (() => void) | null, currentTime: 0, duration: 2 }), released: false, rate: clip.rate }
      elements.push(element)
      return { audio: element.audio as unknown as HTMLAudioElement, release: () => { element.released = true } }
    },
  }
  /** Moves the clock on and ends what has played by then, in order. */
  const advance = (to: number) => {
    ctx.currentTime = to
    for (const entry of scheduled) if (!entry.stopped && entry.start + entry.duration <= to + 1e-9 && !(entry as { ended?: boolean }).ended) {
      (entry as { ended?: boolean }).ended = true
      entry.end()
    }
  }
  return {
    ctx, audio, scheduled, elements, advance, focus, broken,
    setDecode: (fn: typeof decode) => { decode = fn },
    setPlay: (fn: typeof play) => { play = fn },
    setContext: (fn: typeof makeContext) => { makeContext = fn },
  }
}

function player(fake = fakeAudio(), keep = false) {
  const events = { playing: vi.fn(), done: vi.fn(), failed: vi.fn() }
  return { ...fake, events, player: new StreamingClipPlayer(events, { ...fake.audio, keep }) }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('the WAV format', () => {
  it('reads a 16-bit PCM WAV, waits for more of a short head, and refuses anything else', () => {
    const file = wav(10)
    expect(wavFormat(file)).toEqual({ channels: 1, sampleRate: RATE, dataAt: 44 })
    expect(wavFormat(file.slice(0, 20))).toBeUndefined()
    expect(wavFormat(new TextEncoder().encode('ID3 an mp3 file here'))).toBeNull()
    const float = wav(10)
    new DataView(float.buffer).setUint16(20, 3, true)
    expect(wavFormat(float)).toBeNull()
  })
})

describe('the streaming player', () => {
  it('starts a clip from its first piece, before the rest has come', async () => {
    const ctx = player()
    const [first, ...rest] = parts(0, wav(RATE), 30 * 1024)
    ctx.player.pushPart(first!)
    expect(ctx.scheduled).toHaveLength(1)
    await vi.waitFor(() => expect(ctx.events.playing).toHaveBeenCalledTimes(1))
    for (const part of rest) ctx.player.pushPart(part)
    expect(ctx.scheduled.length).toBe(1 + rest.length)
  })

  it('plays every sample once, in order and back to back, also when a piece ends in the middle of a sample', () => {
    const ctx = player()
    const frames = 5_001
    // Odd sizes: pieces end in the middle of a sample and of the header.
    for (const part of parts(0, wav(frames), 777)) ctx.player.pushPart(part)
    const samples = ctx.scheduled.flatMap((entry) => [...entry.samples])
    expect(samples).toHaveLength(frames)
    samples.forEach((value, index) => expect(Math.round(value * 32768)).toBe(index % 30_000))
    for (let i = 1; i < ctx.scheduled.length; i++) {
      const before = ctx.scheduled[i - 1]!
      expect(ctx.scheduled[i]!.start).toBeCloseTo(before.start + before.duration, 9)
    }
  })

  it('waits the pause after the clip before, from when it ended, and starts a late piece as soon as it can', () => {
    const ctx = player()
    ctx.player.pushPart(parts(0, wav(RATE / 2), 1e9)[0]!)
    const firstEnd = ctx.scheduled[0]!.start + 0.5
    ctx.player.pushPart(parts(1, wav(RATE / 2), 1e9)[0]!, 450)
    expect(ctx.scheduled[1]!.start).toBeCloseTo(firstEnd + 0.45, 9)
    // The next piece of a clip comes after the sound before it ran out: no time is made up, nothing is cut.
    ctx.advance(5)
    const late = parts(2, wav(RATE), 30 * 1024)
    ctx.player.pushPart(late[0]!)
    expect(ctx.scheduled[2]!.start).toBeGreaterThanOrEqual(5)
  })

  it('holds where it is on pause without putting the output to sleep, plays on from the same sample, and nothing after stop', async () => {
    const ctx = player()
    const clip = parts(0, wav(RATE * 2), 30 * 1024)
    ctx.player.pushPart(clip[0]!)
    ctx.player.pushPart(clip[1]!)
    const [first, second] = ctx.scheduled
    // 0.2 s into the first piece.
    ctx.ctx.currentTime = first!.start + 0.2
    ctx.player.pause()
    expect(ctx.ctx.suspend).not.toHaveBeenCalled()
    expect(first!.stopped && second!.stopped).toBe(true)
    // Pieces that come while paused wait.
    for (const part of clip.slice(2)) ctx.player.pushPart(part)
    expect(ctx.scheduled).toHaveLength(2)
    ctx.ctx.currentTime = 30
    ctx.player.resume()
    const resumed = ctx.scheduled.slice(2)
    // The first piece from where it stopped, the second whole, then each that came meanwhile, once, back to back.
    expect(resumed.map((entry) => entry.offset)).toEqual([expect.closeTo(0.2, 9), ...Array(clip.length - 1).fill(0)])
    expect(resumed[0]!.start).toBeGreaterThanOrEqual(30)
    for (let i = 1; i < resumed.length; i++) expect(resumed[i]!.start).toBeCloseTo(resumed[i - 1]!.start + resumed[i - 1]!.duration, 9)
    // What played before the pause stays counted.
    ctx.ctx.currentTime = resumed[0]!.start
    const seconds = ctx.player.played()[0]!.seconds!
    expect(ctx.player.played()[0]!.share).toBeCloseTo(0.2 / seconds, 5)
    ctx.player.stop()
    expect(ctx.scheduled.every((entry) => entry.stopped)).toBe(true)
    const count = ctx.scheduled.length
    ctx.player.pushPart(parts(1, wav(100), 1e9)[0]!)
    ctx.player.push({ index: 2, bytes: wav(100), mimeType: 'audio/wav', rate: 1 })
    expect(ctx.scheduled.length).toBe(count)
    await flush()
    expect(ctx.events.done).not.toHaveBeenCalled()
  })

  it('keeps a pause before the first sound: the first piece plays from its start, after its pause, on resume', () => {
    const ctx = player()
    ctx.player.pause()
    ctx.player.pushPart(parts(0, wav(RATE / 2), 1e9)[0]!, 450)
    expect(ctx.scheduled).toHaveLength(0)
    ctx.ctx.currentTime = 4
    ctx.player.resume()
    expect(ctx.scheduled).toHaveLength(1)
    expect(ctx.scheduled[0]!.offset).toBe(0)
    expect(ctx.scheduled[0]!.start).toBeCloseTo(4 + 0.03 + 0.45, 9)
  })

  it('tells how much of each clip came out of the speaker, also after stop', () => {
    const ctx = player()
    ctx.player.pushPart(parts(0, wav(RATE), 1e9)[0]!)
    ctx.player.pushPart(parts(1, wav(RATE), 1e9)[0]!)
    const start = ctx.scheduled[0]!.start
    ctx.advance(start + 1.5)
    ctx.player.stop()
    const played = ctx.player.played()
    expect(played[0]).toEqual({ share: 1, seconds: 1 })
    expect(played[1]!.share).toBeCloseTo(0.5, 5)
  })

  it('ends once everything has played after end()', () => {
    const ctx = player()
    ctx.player.push({ index: 0, bytes: wav(RATE), mimeType: 'audio/wav', rate: 1 })
    ctx.player.end()
    expect(ctx.events.done).not.toHaveBeenCalled()
    ctx.advance(2)
    expect(ctx.events.done).toHaveBeenCalledTimes(1)
    expect(ctx.ctx.close).toHaveBeenCalled()
  })

  it('waits for a clip still coming before it ends', () => {
    const ctx = player()
    const clip = parts(0, wav(RATE), 30 * 1024)
    ctx.player.pushPart(clip[0]!)
    ctx.player.end()
    ctx.advance(2)
    expect(ctx.events.done).not.toHaveBeenCalled()
    for (const part of clip.slice(1)) ctx.player.pushPart(part)
    ctx.advance(10)
    expect(ctx.events.done).toHaveBeenCalledTimes(1)
  })

  it('decodes audio that is not plain WAV once it is whole, and plays what follows after it', async () => {
    const ctx = player()
    const mp3 = new TextEncoder().encode('ID3 not a wav file at all, two seconds of it'.repeat(10))
    for (const part of parts(0, mp3, 100, 'audio/mpeg')) ctx.player.pushPart(part)
    ctx.player.pushPart(parts(1, wav(RATE), 1e9)[0]!)
    await vi.waitFor(() => expect(ctx.scheduled).toHaveLength(2))
    expect(ctx.scheduled[1]!.start).toBeCloseTo(ctx.scheduled[0]!.start + ctx.scheduled[0]!.duration, 9)
  })

  it('plays a clip at another rate in an audio element in its turn, then goes on after it', async () => {
    const ctx = player()
    ctx.player.pushPart(parts(0, wav(RATE / 10), 1e9)[0]!)
    ctx.player.pushPart(parts(1, new Uint8Array([1, 2, 3]), 1e9, 'audio/mpeg', 1.5)[0]!)
    ctx.player.pushPart(parts(2, wav(RATE / 10), 1e9)[0]!)
    // The element waits for the scheduled sound before it to end.
    expect(ctx.scheduled).toHaveLength(1)
    await flush()
    expect(ctx.elements).toHaveLength(0)
    ctx.advance(ctx.scheduled[0]!.start + ctx.scheduled[0]!.duration)
    await vi.waitFor(() => expect(ctx.elements[0]?.audio.play).toHaveBeenCalled())
    expect(ctx.elements[0]!.rate).toBe(1.5)
    expect(ctx.scheduled).toHaveLength(1)
    ctx.elements[0]!.audio.onended!()
    expect(ctx.elements[0]!.released).toBe(true)
    expect(ctx.scheduled).toHaveLength(2)
  })

  it('fails the playback when a clip cannot be decoded, and plays nothing after it', async () => {
    const ctx = player()
    ctx.setDecode(async () => { throw new Error('Unable to decode audio data') })
    ctx.player.push({ index: 0, bytes: new Uint8Array([9, 9, 9]), mimeType: 'audio/ogg', rate: 1 })
    ctx.player.push({ index: 1, bytes: wav(100), mimeType: 'audio/wav', rate: 1 })
    await vi.waitFor(() => expect(ctx.events.failed).toHaveBeenCalledTimes(1))
    expect(ctx.scheduled).toHaveLength(0)
  })

  it('tells playing again on resume once the sound had begun', async () => {
    const ctx = player()
    ctx.player.push({ index: 0, bytes: wav(RATE), mimeType: 'audio/wav', rate: 1 })
    await vi.waitFor(() => expect(ctx.events.playing).toHaveBeenCalledTimes(1))
    ctx.player.pause()
    ctx.player.resume()
    // Told again once the sound put back starts.
    await vi.waitFor(() => expect(ctx.events.playing).toHaveBeenCalledTimes(2))
  })

  it('keeps the output awake with a sound too quiet to hear, looped', () => {
    const fake = fakeAudio()
    const ctx = Object.assign(fake.ctx, { sampleRate: 48_000 }) as unknown as AudioContext
    const source = keepAwake(ctx) as unknown as { loop: boolean }
    expect(source.loop).toBe(true)
    const samples = fake.scheduled[0]!.samples
    expect(samples.length).toBe(4800)
    expect(samples.every((value) => value !== 0 && Math.abs(value) <= 1 / 32768)).toBe(true)
  })

  it('leaves voice chat\'s output open for the next turn, and wakes it if a turn left it held', async () => {
    const fake = fakeAudio()
    const first = player(fake, true)
    first.player.push({ index: 0, bytes: wav(RATE), mimeType: 'audio/wav', rate: 1 })
    first.player.pause()
    first.player.stop()
    expect(fake.ctx.close).not.toHaveBeenCalled()
    expect(fake.ctx.suspend).not.toHaveBeenCalled()
    // The phone suspended it meanwhile: the next turn wakes it.
    fake.ctx.state = 'suspended'
    const next = player(fake, true)
    next.player.push({ index: 0, bytes: wav(RATE), mimeType: 'audio/wav', rate: 1 })
    expect(fake.ctx.resume).toHaveBeenCalledTimes(1)
    next.player.end()
    fake.advance(10)
    expect(next.events.done).toHaveBeenCalled()
    expect(fake.ctx.close).not.toHaveBeenCalled()
  })

  it('counts sound as heard, and tells it plays, only once it has come out of the speaker', async () => {
    const ctx = player()
    ctx.ctx.outputLatency = 0.2
    vi.useFakeTimers()
    try {
      ctx.player.push({ index: 0, bytes: wav(RATE), mimeType: 'audio/wav', rate: 1 })
      const start = ctx.scheduled[0]!.start
      vi.advanceTimersByTime(Math.round(start * 1000) + 150)
      expect(ctx.events.playing).not.toHaveBeenCalled()
      vi.advanceTimersByTime(100)
      expect(ctx.events.playing).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
    // Half a second on the context's clock is 0.3 s out of the speaker.
    ctx.ctx.currentTime = ctx.scheduled[0]!.start + 0.5
    expect(ctx.player.played()[0]!.share).toBeCloseTo(0.3, 5)
  })

  it('takes the phone\'s audio focus once it sounds, holds for a call and plays on from the same sample after it', () => {
    const ctx = player()
    expect(ctx.focus.taken).toBe(0)
    ctx.player.push({ index: 0, bytes: wav(RATE * 2), mimeType: 'audio/wav', rate: 1 })
    expect(ctx.focus.taken).toBe(1)
    const first = ctx.scheduled[0]!
    ctx.ctx.currentTime = first.start + 0.5
    ctx.focus.held!(true)
    expect(first.stopped).toBe(true)
    ctx.ctx.currentTime = 20
    ctx.focus.held!(false)
    expect(ctx.scheduled).toHaveLength(2)
    expect(ctx.scheduled[1]!.offset).toBeCloseTo(0.5, 9)
    expect(ctx.ctx.suspend).not.toHaveBeenCalled()
  })

  it('stays held while either voice chat or the phone holds it', () => {
    const ctx = player()
    ctx.player.push({ index: 0, bytes: wav(RATE * 2), mimeType: 'audio/wav', rate: 1 })
    ctx.player.pause()
    ctx.focus.held!(true)
    // The call ends while voice chat still holds it: it waits for voice chat.
    ctx.focus.held!(false)
    expect(ctx.scheduled).toHaveLength(1)
    ctx.focus.held!(true)
    // Voice chat lets it go during the call: it waits for the call.
    ctx.player.resume()
    expect(ctx.scheduled).toHaveLength(1)
    ctx.focus.held!(false)
    expect(ctx.scheduled).toHaveLength(2)
  })

  it('gives the audio focus back when it stops and when it has played to its end', () => {
    const stopped = player()
    stopped.player.push({ index: 0, bytes: wav(RATE), mimeType: 'audio/wav', rate: 1 })
    stopped.player.stop()
    expect(stopped.focus.released).toBe(1)
    const ended = player()
    ended.player.push({ index: 0, bytes: wav(RATE), mimeType: 'audio/wav', rate: 1 })
    ended.player.end()
    ended.advance(5)
    expect(ended.events.done).toHaveBeenCalled()
    expect(ended.focus.released).toBe(1)
    // A call after the end changes nothing.
    ended.focus.held!(true)
    expect(ended.scheduled).toHaveLength(1)
  })

  describe('from the review of the draft', () => {
    const element = (index: number) => ({ index, bytes: new Uint8Array([1, 2, 3]), mimeType: 'audio/mpeg', rate: 1.5 })

    it('never starts a clip at another rate over sound a pause put back: it waits for that sound to end', async () => {
      const ctx = player()
      ctx.player.push({ index: 0, bytes: wav(RATE), mimeType: 'audio/wav', rate: 1 })
      ctx.player.push(element(1))
      ctx.ctx.currentTime = ctx.scheduled[0]!.start + 0.2
      ctx.player.pause()
      ctx.ctx.currentTime = 30
      ctx.player.resume()
      const resumed = ctx.scheduled[1]!
      await flush()
      expect(ctx.elements).toHaveLength(0)
      ctx.advance(resumed.start + resumed.duration)
      await vi.waitFor(() => expect(ctx.elements).toHaveLength(1))
    })

    it('tells idle once all it was given has played, and playing again when more sounds', async () => {
      const events = { playing: vi.fn(), idle: vi.fn(), done: vi.fn(), failed: vi.fn() }
      const fake = fakeAudio()
      const streaming = new StreamingClipPlayer(events, fake.audio)
      streaming.push({ index: 0, bytes: wav(RATE / 2), mimeType: 'audio/wav', rate: 1 })
      await vi.waitFor(() => expect(events.playing).toHaveBeenCalledTimes(1))
      fake.advance(1)
      await vi.waitFor(() => expect(events.idle).toHaveBeenCalledTimes(1))
      expect(events.done).not.toHaveBeenCalled()
      streaming.push({ index: 1, bytes: wav(RATE / 2), mimeType: 'audio/wav', rate: 1 }, 450)
      await vi.waitFor(() => expect(events.playing).toHaveBeenCalledTimes(2))
      streaming.end()
      fake.advance(5)
      expect(events.idle).toHaveBeenCalledTimes(1)
      expect(events.done).toHaveBeenCalledTimes(1)
    })

    it('plays every clip in audio elements when the phone cannot make Web Audio, and says so for the next turn', async () => {
      const ctx = player()
      ctx.setContext(() => { throw new Error('No AudioContext') })
      for (const part of parts(0, wav(RATE), 30 * 1024)) ctx.player.pushPart(part)
      await vi.waitFor(() => expect(ctx.elements).toHaveLength(1))
      expect(ctx.broken).toHaveBeenCalled()
      expect(ctx.scheduled).toHaveLength(0)
      // The whole file, header and all.
      expect(ctx.elements[0]!.rate).toBe(1)
      await vi.waitFor(() => expect(ctx.events.playing).toHaveBeenCalledTimes(1))
    })

    it('fails the reply, and says so for the next turn, when its context never runs', async () => {
      const ctx = player()
      ctx.ctx.state = 'suspended'
      ctx.ctx.resume.mockImplementation(() => new Promise(() => undefined))
      vi.useFakeTimers()
      try {
        ctx.player.push({ index: 0, bytes: wav(RATE), mimeType: 'audio/wav', rate: 1 })
        vi.advanceTimersByTime(1000)
        expect(ctx.events.playing).not.toHaveBeenCalled()
        expect(ctx.events.failed).not.toHaveBeenCalled()
        vi.advanceTimersByTime(1000)
        expect(ctx.events.failed).toHaveBeenCalledTimes(1)
        expect(ctx.broken).toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    it('tells playing for a first clip at another rate that came while held, once it plays', async () => {
      const ctx = player()
      ctx.player.pause()
      ctx.player.push(element(0))
      await flush()
      expect(ctx.elements).toHaveLength(0)
      ctx.player.resume()
      await vi.waitFor(() => expect(ctx.events.playing).toHaveBeenCalledTimes(1))
      expect(ctx.elements).toHaveLength(1)
    })

    it('does not fail when a pause cuts off an audio element starting to play', async () => {
      const ctx = player()
      let reject!: (error: Error) => void
      ctx.setPlay(() => new Promise((_, no) => { reject = no }))
      ctx.player.push(element(0))
      await vi.waitFor(() => expect(ctx.elements).toHaveLength(1))
      ctx.player.pause()
      reject(Object.assign(new Error('The play() request was interrupted by a call to pause().'), { name: 'AbortError' }))
      await flush()
      expect(ctx.events.failed).not.toHaveBeenCalled()
    })

    it('makes no audio element for a clip still waiting for its pause when it stops', async () => {
      const ctx = player()
      ctx.player.push(element(0), 450)
      ctx.player.stop()
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(ctx.elements).toHaveLength(0)
    })

    it('tells done only once the speaker has played the end out', async () => {
      const ctx = player()
      ctx.ctx.outputLatency = 0.2
      vi.useFakeTimers()
      try {
        ctx.player.push({ index: 0, bytes: wav(RATE), mimeType: 'audio/wav', rate: 1 })
        ctx.player.end()
        ctx.advance(2)
        expect(ctx.events.done).not.toHaveBeenCalled()
        vi.advanceTimersByTime(250)
        expect(ctx.events.done).toHaveBeenCalledTimes(1)
      } finally {
        vi.useRealTimers()
      }
    })

    it('lets the quiet focus sound go while an audio element plays, so two never play at once', async () => {
      const ctx = player()
      ctx.player.push({ index: 0, bytes: wav(RATE / 10), mimeType: 'audio/wav', rate: 1 })
      expect(ctx.focus.taken).toBe(1)
      ctx.player.push(element(1))
      ctx.advance(1)
      await vi.waitFor(() => expect(ctx.elements).toHaveLength(1))
      expect(ctx.focus.released).toBe(1)
    })
  })

  it('leaves voice chat\'s output unusable, without throwing, when the phone cannot make Web Audio or it failed once', () => {
    vi.stubGlobal('window', { AudioContext: class { constructor() { throw new Error('No AudioContext') } } })
    try {
      const output = voiceOutput()
      expect(() => output.warm()).not.toThrow()
      expect(output.usable()).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
    const output = voiceOutput()
    expect(output.usable()).toBe(true)
    output.broken!()
    expect(output.usable()).toBe(false)
  })

  describe('from the second review of the draft', () => {
    const element = (index: number) => ({ index, bytes: new Uint8Array([1, 2, 3]), mimeType: 'audio/mpeg', rate: 1.5 })
    const aborted = () => Object.assign(new Error('The play() request was interrupted by a call to pause().'), { name: 'AbortError' })

    it('plays on, and tells playing, when a pause cut off an element starting and it resumed before the refusal came', async () => {
      const ctx = player()
      const answers: Array<{ ok(): void; no(error: Error): void }> = []
      ctx.setPlay(() => new Promise((ok, no) => answers.push({ ok: () => ok(), no })))
      ctx.player.push(element(0))
      await vi.waitFor(() => expect(answers).toHaveLength(1))
      ctx.player.pause()
      ctx.player.resume()
      expect(answers).toHaveLength(2)
      answers[0]!.no(aborted())
      answers[1]!.ok()
      await vi.waitFor(() => expect(ctx.events.playing).toHaveBeenCalledTimes(1))
      expect(ctx.events.failed).not.toHaveBeenCalled()
    })

    it('tells playing on resume when the refusal of the cut-off start came first', async () => {
      const ctx = player()
      const answers: Array<{ ok(): void; no(error: Error): void }> = []
      ctx.setPlay(() => new Promise((ok, no) => answers.push({ ok: () => ok(), no })))
      ctx.player.push(element(0))
      await vi.waitFor(() => expect(answers).toHaveLength(1))
      ctx.player.pause()
      answers[0]!.no(aborted())
      await flush()
      ctx.player.resume()
      answers[1]!.ok()
      await vi.waitFor(() => expect(ctx.events.playing).toHaveBeenCalledTimes(1))
      expect(ctx.events.failed).not.toHaveBeenCalled()
    })

    it('tells idle only after playing, however short the clip and long the way to the speaker', async () => {
      const order: string[] = []
      const fake = fakeAudio()
      fake.ctx.outputLatency = 0.2
      const streaming = new StreamingClipPlayer({ playing: () => order.push('playing'), idle: () => order.push('idle'), done: () => order.push('done') }, fake.audio)
      vi.useFakeTimers()
      try {
        streaming.push({ index: 0, bytes: wav(RATE / 10), mimeType: 'audio/wav', rate: 1 })
        fake.advance(fake.scheduled[0]!.start + 0.1)
        vi.advanceTimersByTime(1000)
        expect(order).toEqual(['playing', 'idle'])
      } finally {
        vi.useRealTimers()
      }
    })

    it('counts what reached the speaker, gives the focus back and tells nothing more when stopped while the end plays out', async () => {
      const ctx = player()
      ctx.ctx.outputLatency = 0.2
      ctx.player.push({ index: 0, bytes: wav(RATE), mimeType: 'audio/wav', rate: 1 })
      ctx.player.end()
      const end = ctx.scheduled[0]!.start + 1
      ctx.advance(end)
      ctx.player.stop()
      expect(ctx.player.played()[0]!.share).toBeCloseTo(0.8, 5)
      expect(ctx.focus.released).toBe(1)
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(ctx.events.done).not.toHaveBeenCalled()
    })

    it('plays on when the phone refuses the focus sound, and says later replies should not count on it', () => {
      const ctx = player()
      ctx.player.push({ index: 0, bytes: wav(RATE), mimeType: 'audio/wav', rate: 1 })
      ctx.focus.refused!()
      expect(ctx.broken).toHaveBeenCalled()
      expect(ctx.events.failed).not.toHaveBeenCalled()
      expect(ctx.scheduled[0]!.stopped).toBe(false)
    })
  })

  it('plays the reply on to its end on voice chat\'s own output when the phone refuses the focus sound, and closes it only with voice chat', async () => {
    const fake = fakeAudio()
    Object.assign(fake.ctx, { sampleRate: 24_000 })
    vi.stubGlobal('window', { AudioContext: class { constructor() { return fake.ctx } } })
    try {
      const output = voiceOutput()
      output.warm()
      let refuse!: () => void
      const events = { playing: vi.fn(), idle: vi.fn(), done: vi.fn(), failed: vi.fn() }
      const streaming = new StreamingClipPlayer(events, { ...output, focus: (_held, refused) => { refuse = refused!; return { release: () => undefined } } })
      streaming.push({ index: 0, bytes: wav(RATE), mimeType: 'audio/wav', rate: 1 })
      refuse()
      expect(output.usable()).toBe(false)
      expect(fake.ctx.close).not.toHaveBeenCalled()
      await vi.waitFor(() => expect(events.playing).toHaveBeenCalledTimes(1))
      streaming.end()
      const reply = fake.scheduled.find((entry) => entry.duration === 1)!
      fake.advance(reply.start + 1)
      await vi.waitFor(() => expect(events.done).toHaveBeenCalledTimes(1))
      expect(events.failed).not.toHaveBeenCalled()
      output.close()
      expect(fake.ctx.close).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  describe('from the emulator review of the draft', () => {
    // The page's clock is pinned, so a timestamp's age does not depend on how long the test process has run.
    beforeEach(() => { vi.spyOn(performance, 'now').mockReturnValue(100_000) })
    afterEach(() => { vi.restoreAllMocks() })
    /** The context's clock last stepped `staleMs` ago, as the speaker's timestamp shows. */
    const staleClock = (ctx: ReturnType<typeof fakeAudio>['ctx'], staleMs: number) => {
      Object.assign(ctx, { getOutputTimestamp: () => ({ contextTime: ctx.currentTime, performanceTime: performance.now() - staleMs }) })
    }

    it('reads where the context renders now when its clock is a step old', () => {
      const fake = fakeAudio()
      fake.ctx.currentTime = 5
      staleClock(fake.ctx, 61)
      expect(renderTime(fake.ctx as unknown as AudioContext)).toBeGreaterThanOrEqual(5.061)
      // Without a timestamp, the clock is all there is.
      const plain = fakeAudio()
      plain.ctx.currentTime = 5
      expect(renderTime(plain.ctx as unknown as AudioContext)).toBe(5)
    })

    it('never starts a reply\'s first piece in the past from a clock a step old, so it does not overlap the next', () => {
      const ctx = player()
      ctx.ctx.currentTime = 5
      staleClock(ctx.ctx, 61)
      const clip = parts(0, wav(RATE), 30 * 1024)
      ctx.player.pushPart(clip[0]!)
      ctx.player.pushPart(clip[1]!)
      const [first, second] = ctx.scheduled
      expect(first!.start).toBeGreaterThanOrEqual(5 + 0.061 + 0.03 - 1e-9)
      expect(second!.start).toBeCloseTo(first!.start + first!.duration, 9)
    })
  })

  describe('from the review of the clock fix', () => {
    // The page's clock is pinned, so a timestamp's age does not depend on how long the test process has run.
    beforeEach(() => { vi.spyOn(performance, 'now').mockReturnValue(100_000) })
    afterEach(() => { vi.restoreAllMocks() })
    const staleClock = (ctx: ReturnType<typeof fakeAudio>['ctx'], staleMs: number) => {
      Object.assign(ctx, { getOutputTimestamp: () => ({ contextTime: ctx.currentTime, performanceTime: performance.now() - staleMs }) })
    }

    it('skips nothing when held before the clock steps: the clip not begun plays from its start', () => {
      const ctx = player()
      ctx.ctx.currentTime = 5
      ctx.player.push({ index: 0, bytes: wav(RATE), mimeType: 'audio/wav', rate: 1 })
      // The output's timestamp says the speaker moved on, and it is held before the next render block: the context's
      // clock has not moved, and the clip has not begun.
      staleClock(ctx.ctx, 61)
      ctx.player.pause()
      ctx.ctx.currentTime = 9
      ctx.player.resume()
      expect(ctx.scheduled.at(-1)!.offset).toBe(0)
      expect(ctx.player.played()[0]!.share).toBe(0)
    })

    it('trusts no old timestamp: a suspended output neither counts sound as heard nor pushes new sound far ahead', () => {
      const fake = fakeAudio()
      fake.ctx.currentTime = 5
      staleClock(fake.ctx, 3000)
      expect(renderTime(fake.ctx as unknown as AudioContext)).toBe(5)
      fake.ctx.state = 'suspended'
      staleClock(fake.ctx, 10)
      expect(renderTime(fake.ctx as unknown as AudioContext)).toBe(5)
      const ctx = player(fake)
      ctx.player.push({ index: 0, bytes: wav(RATE), mimeType: 'audio/wav', rate: 1 })
      // Woken to run, a fresh timestamp may bring it forward a little, never far.
      expect(ctx.scheduled[0]!.start).toBeGreaterThanOrEqual(5.03)
      expect(ctx.scheduled[0]!.start).toBeLessThan(5.03 + 0.2 + 1e-9)
      expect(ctx.player.played()[0]!.share).toBe(0)
    })
  })

  describe('from the emulator confirmation of the clock fix', () => {
    // The page's clock is pinned, so a timestamp's age does not depend on how long the test process has run.
    beforeEach(() => { vi.spyOn(performance, 'now').mockReturnValue(100_000) })
    afterEach(() => { vi.restoreAllMocks() })
    const stampedClock = (ctx: ReturnType<typeof fakeAudio>['ctx'], staleMs: number) => {
      Object.assign(ctx, { getOutputTimestamp: () => ({ contextTime: ctx.currentTime, performanceTime: performance.now() - staleMs }) })
    }

    it('keeps the short lead with a clock brought up to now, and trusts a timestamp up to half a second old, never more than 200 ms ahead', () => {
      const ctx = player()
      ctx.ctx.currentTime = 5
      stampedClock(ctx.ctx, 40)
      ctx.player.push({ index: 0, bytes: wav(RATE / 2), mimeType: 'audio/wav', rate: 1 })
      expect(ctx.scheduled[0]!.start).toBeCloseTo(5.04 + 0.03, 2)
      const fake = fakeAudio()
      fake.ctx.currentTime = 5
      stampedClock(fake.ctx, 400)
      const clock = renderClock(fake.ctx as unknown as AudioContext)
      expect(clock.sure).toBe(true)
      expect(clock.time).toBeCloseTo(5.2, 9)
      stampedClock(fake.ctx, 600)
      expect(renderClock(fake.ctx as unknown as AudioContext)).toEqual({ time: 5, sure: false })
    })
  })

  describe('from the review of the longer lead', () => {
    it('opens no silence within speech: with sound playing, what follows goes on from where it ends, whatever the timestamp says', () => {
      const ctx = player()
      ctx.ctx.currentTime = 5
      const clip = parts(0, wav(RATE), 12_000)
      ctx.player.pushPart(clip[0]!)
      const first = ctx.scheduled[0]!
      // 50 ms left of it, and a timestamp nearly half a second old that trails the clock.
      ctx.ctx.currentTime = first.start + first.duration - 0.05
      // The page's clock is pinned, so the timestamp's age does not depend on how long the test process has run.
      const now = vi.spyOn(performance, 'now').mockReturnValue(10_000)
      try {
        Object.assign(ctx.ctx, { getOutputTimestamp: () => ({ contextTime: ctx.ctx.currentTime - 0.1, performanceTime: 10_000 - 450 }) })
        ctx.player.pushPart(clip[1]!)
      } finally {
        now.mockRestore()
      }
      expect(ctx.scheduled[1]!.start).toBeCloseTo(first.start + first.duration, 9)
    })

    it('adds no lead to a pause each time it is held again right after it plays on', () => {
      const ctx = player()
      ctx.player.pause()
      ctx.player.push({ index: 0, bytes: wav(RATE / 2), mimeType: 'audio/wav', rate: 1 }, 450)
      const waits: number[] = []
      for (const at of [10, 20, 30]) {
        ctx.ctx.currentTime = at
        ctx.player.resume()
        waits.push(ctx.scheduled.at(-1)!.start - at)
        ctx.ctx.currentTime = at + 0.01
        ctx.player.pause()
      }
      for (const wait of waits) expect(wait).toBeCloseTo(0.03 + 0.45, 9)
    })
  })

  describe('on an output whose clock moves in coarse steps (as the emulator\'s, 91 ms)', () => {
    const STEP = 0.091
    /**
     * A context whose `currentTime` and output timestamp move only in steps, while true time goes on; a source asked to
     * start in the past starts at true time. `actual` is when each source really starts.
     */
    function coarse(fake: ReturnType<typeof fakeAudio>) {
      const clock = { trueNow: 10 }
      Object.defineProperty(fake.ctx, 'currentTime', { get: () => Math.floor(clock.trueNow / STEP) * STEP, set: () => undefined, configurable: true })
      Object.assign(fake.ctx, { getOutputTimestamp: () => ({ contextTime: fake.ctx.currentTime, performanceTime: performance.now() }) })
      const create = fake.ctx.createBufferSource.bind(fake.ctx)
      const actual: number[] = []
      fake.ctx.createBufferSource = () => {
        const source = create()
        const begin = source.start.bind(source)
        source.start = (at = 0, offset = 0) => { actual.push(Math.max(at, clock.trueNow)); begin(at, offset) }
        return source
      }
      return { clock, actual }
    }

    it('starts a first piece a whole step ahead, so it neither overlaps nor leaves a silence before the next', () => {
      const fake = fakeAudio()
      const { clock, actual } = coarse(fake)
      fake.audio.clockStep = () => STEP
      const ctx = player(fake)
      // 61 ms into a step: the clock reads 61 ms behind true time.
      clock.trueNow = Math.floor(10 / STEP) * STEP + 0.061
      const clip = parts(0, wav(RATE), 12_000)
      ctx.player.pushPart(clip[0]!)
      ctx.player.pushPart(clip[1]!)
      const [first] = ctx.scheduled
      expect(actual[0]!).toBeCloseTo(first!.start, 9)
      expect(actual[1]!).toBeCloseTo(actual[0]! + first!.duration, 9)
    })

    it('does the same for held pieces that play on', () => {
      const fake = fakeAudio()
      const { clock, actual } = coarse(fake)
      fake.audio.clockStep = () => STEP
      const ctx = player(fake)
      ctx.player.pause()
      const clip = parts(0, wav(RATE), 12_000)
      ctx.player.pushPart(clip[0]!)
      ctx.player.pushPart(clip[1]!)
      clock.trueNow = Math.floor(12 / STEP) * STEP + 0.061
      ctx.player.resume()
      const [first] = ctx.scheduled
      expect(actual[0]!).toBeCloseTo(first!.start, 9)
      expect(actual[1]!).toBeCloseTo(actual[0]! + first!.duration, 9)
    })

    it('keeps the short lead on a fine clock, and a longer one than a coarse step while it is not measured yet', () => {
      for (const [step, lead] of [[0.003, 0.03], [0, 0.1]] as const) {
        const fake = fakeAudio()
        fake.ctx.currentTime = 5
        fake.audio.clockStep = () => step
        const ctx = player(fake)
        ctx.player.push({ index: 0, bytes: wav(RATE / 2), mimeType: 'audio/wav', rate: 1 })
        expect(ctx.scheduled[0]!.start).toBeCloseTo(5 + lead, 9)
      }
    })

    it('lets a first piece overlap nothing, and a hold skip nothing, before the step is measured', () => {
      const fake = fakeAudio()
      const { clock, actual } = coarse(fake)
      fake.audio.clockStep = () => 0
      const ctx = player(fake)
      clock.trueNow = Math.floor(10 / STEP) * STEP + 0.061
      const clip = parts(0, wav(RATE), 12_000)
      ctx.player.pushPart(clip[0]!)
      ctx.player.pushPart(clip[1]!)
      const [first] = ctx.scheduled
      expect(actual[0]!).toBeCloseTo(first!.start, 9)
      expect(actual[1]!).toBeCloseTo(actual[0]! + first!.duration, 9)
      // Held 30 ms after it really began: it plays on from no later than that.
      clock.trueNow = actual[0]! + 0.03
      ctx.player.pause()
      ctx.player.resume()
      expect(ctx.scheduled.at(-2)!.offset).toBeLessThanOrEqual(0.03 + 1e-9)
    })

    it('leads by no more than about one step on a coarse clock, and tells playing no sooner than the sound', () => {
      const fake = fakeAudio()
      fake.ctx.currentTime = 5
      fake.audio.clockStep = () => 0.2
      Object.assign(fake.ctx, { getOutputTimestamp: () => ({ contextTime: 5, performanceTime: 100_000 - 300 }) })
      const ctx = player(fake)
      vi.useFakeTimers()
      const pinned = vi.spyOn(performance, 'now').mockReturnValue(100_000)
      try {
        ctx.player.push({ index: 0, bytes: wav(RATE / 2), mimeType: 'audio/wav', rate: 1 })
        expect(ctx.scheduled[0]!.start).toBeLessThanOrEqual(5 + 0.21 + 1e-9)
        vi.advanceTimersByTime(200)
        expect(ctx.events.playing).not.toHaveBeenCalled()
        vi.advanceTimersByTime(20)
        expect(ctx.events.playing).toHaveBeenCalledTimes(1)
      } finally {
        pinned.mockRestore()
        vi.useRealTimers()
      }
    })

    describe('watching the clock\'s step', () => {
      beforeEach(() => { vi.useFakeTimers() })
      afterEach(() => { vi.useRealTimers() })

      it('finds the step from regular looks', () => {
        const fake = fakeAudio()
        const { clock } = coarse(fake)
        clock.trueNow = 20
        const watch = watchClock(fake.ctx as unknown as AudioContext)
        for (let i = 0; i < 60; i++) { clock.trueNow += 0.005; vi.advanceTimersByTime(5) }
        expect(watch.step()).toBeCloseTo(STEP, 9)
        watch.stop()
      })

      it('never finds less than the step when looks are late and miss moves, nor after one stray small move', () => {
        const fake = fakeAudio()
        const { clock } = coarse(fake)
        clock.trueNow = 30
        const watch = watchClock(fake.ctx as unknown as AudioContext)
        // A busy page: looks only every 150 ms, so many see two steps at once.
        for (let i = 0; i < 20; i++) { clock.trueNow += 0.15; watch.step() }
        expect(watch.step()).toBeGreaterThanOrEqual(STEP - 1e-9)
        expect(watch.step()).toBeLessThanOrEqual(2 * STEP + 1e-9)
        watch.stop()
        // A stray 5 ms move, then steady steps.
        const other = fakeAudio()
        let reading = 50
        Object.defineProperty(other.ctx, 'currentTime', { get: () => reading, set: () => undefined, configurable: true })
        const steady = watchClock(other.ctx as unknown as AudioContext)
        reading += 0.005
        steady.step()
        for (let i = 0; i < 20; i++) { reading += STEP; steady.step() }
        expect(steady.step()).toBeCloseTo(STEP, 9)
        steady.stop()
      })

      it('does not take one move alone for the step: a stray small one keeps the step unknown until a second', () => {
        const fake = fakeAudio()
        let reading = 70
        Object.defineProperty(fake.ctx, 'currentTime', { get: () => reading, set: () => undefined, configurable: true })
        const watch = watchClock(fake.ctx as unknown as AudioContext)
        reading += 0.005
        expect(watch.step()).toBe(0)
        reading += STEP
        expect(watch.step()).toBeCloseTo(STEP, 9)
        watch.stop()
      })

      it('counts no move across a time the context did not run', () => {
        const fake = fakeAudio()
        const { clock } = coarse(fake)
        clock.trueNow = 40
        const watch = watchClock(fake.ctx as unknown as AudioContext)
        fake.ctx.state = 'suspended'
        clock.trueNow += 3
        vi.advanceTimersByTime(20)
        fake.ctx.state = 'running'
        // The three seconds it did not run are not a move: the next single steps are.
        clock.trueNow += STEP
        vi.advanceTimersByTime(10)
        clock.trueNow += STEP
        vi.advanceTimersByTime(10)
        expect(watch.step()).toBeCloseTo(STEP, 9)
        watch.stop()
      })
    })
  })
})

describe('when the phone\'s sound fails under a reply', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  /** A reply of ten seconds on an output that plays by the (fake) clock, until `fail` breaks it. */
  function reply(seconds = 10) {
    const ctx = player()
    /** Whether the phone opens its output again when asked. */
    let opens = true
    let stands = false
    const timer = setInterval(() => { if (ctx.ctx.state === 'running' && !stands) ctx.advance(ctx.ctx.currentTime + 0.1) }, 100)
    const told = () => (ctx.ctx as unknown as { onerror: (() => void) | null }).onerror?.()
    ctx.ctx.resume.mockImplementation(async () => {
      if (!opens) return told()
      stands = false
      ctx.ctx.state = 'running'
    })
    ctx.player.push({ index: 0, bytes: wav(RATE * seconds), mimeType: 'audio/wav', rate: 1 })
    ctx.player.end()
    return {
      ...ctx,
      tries: ctx.ctx.resume,
      /** The browser stops the context, and says so. */
      fail: () => { ctx.ctx.state = 'suspended'; told() },
      /** An older web view says nothing: it runs, and its clock stands still. */
      stand: () => { stands = true },
      gone: () => { opens = false },
      back: () => { opens = true },
      leave: () => clearInterval(timer),
    }
  }

  it.each([['stops', 'fail'], ['stands still without a word', 'stand']] as const)('the reply goes on where it was, to its end, when its output %s', async (_what, how) => {
    const ctx = reply()
    await vi.advanceTimersByTimeAsync(3_000)
    ctx[how]()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(ctx.tries).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(8_000)
    expect(ctx.events.done).toHaveBeenCalledOnce()
    expect(ctx.events.failed).not.toHaveBeenCalled()
    // Nothing of it was started a second time.
    expect(ctx.scheduled).toHaveLength(1)
    ctx.leave()
  })

  it('is brought back each time it fails again, when it sounded in between', async () => {
    const ctx = reply(30)
    for (let time = 1; time <= 6; time++) {
      await vi.advanceTimersByTimeAsync(3_000)
      ctx.fail()
      await vi.advanceTimersByTimeAsync(0)
      expect(ctx.ctx.state).toBe('running')
    }
    expect(ctx.events.failed).not.toHaveBeenCalled()
    ctx.leave()
  })

  it('is waited for when the output takes a moment to come back, also as more of the reply arrives', async () => {
    const ctx = player()
    const [first, second, ...rest] = parts(0, wav(RATE * 4), 30 * 1024)
    ctx.player.pushPart(first!)
    const { state } = ctx.ctx
    expect(state).toBe('running')
    ctx.ctx.resume.mockImplementation(async () => undefined)
    ctx.ctx.state = 'suspended'
    ;(ctx.ctx as unknown as { onerror: () => void }).onerror()
    ctx.player.pushPart(second!)
    await vi.advanceTimersByTimeAsync(2_200)
    ctx.ctx.resume.mockImplementation(async () => { ctx.ctx.state = 'running' })
    await vi.advanceTimersByTimeAsync(500)
    expect(ctx.ctx.state).toBe('running')
    for (const part of rest) ctx.player.pushPart(part)
    expect(ctx.events.failed).not.toHaveBeenCalled()
    ctx.player.stop()
  })

  it.each([['stops', 'fail'], ['stands still without a word', 'stand']] as const)('the reply ends, once, and the next ones play another way, when the output %s for good', async (_what, how) => {
    const ctx = reply()
    await vi.advanceTimersByTimeAsync(3_000)
    ctx.gone()
    ctx.ctx.suspend.mockResolvedValue(undefined)
    ctx[how]()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(ctx.events.failed).toHaveBeenCalledOnce()
    expect(ctx.broken).toHaveBeenCalled()
    const tries = ctx.tries.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(ctx.tries).toHaveBeenCalledTimes(tries)
    ctx.leave()
  })

  it('does not take a pause for a failure', async () => {
    const ctx = reply()
    await vi.advanceTimersByTimeAsync(3_000)
    ctx.player.pause()
    // Nothing sounds: a clock that stands still then is no failure.
    ctx.stand()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(ctx.tries).not.toHaveBeenCalled()
    expect(ctx.events.failed).not.toHaveBeenCalled()
    ctx.player.stop()
    ctx.leave()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ends the reply when a clip in an audio element stands still', async () => {
    const ctx = player()
    ctx.player.push({ index: 0, bytes: new Uint8Array([1, 2, 3]), mimeType: 'audio/mpeg', rate: 1.5 })
    await vi.advanceTimersByTimeAsync(0)
    const { audio } = ctx.elements[0]!
    ;(audio as unknown as EventTarget).dispatchEvent(new Event('play'))
    for (let time = 1; time <= 10; time++) {
      audio.currentTime = time
      await vi.advanceTimersByTimeAsync(2_000)
    }
    expect(ctx.events.failed).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(ctx.events.failed).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })
})
