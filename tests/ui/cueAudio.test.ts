import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SpeechClip } from '../../src/connection/speech'
import { CueAudio, voicePlayers, WebAudioCuePlayer } from '../../src/ui/speech/cueAudio'
import { ClipPlayer } from '../../src/ui/speech/readAloud'

/** A gain whose value and ramps the test reads. */
class FakeGain {
  ramps: Array<[string, number, number, number?]> = []
  connected = true
  readonly gain = {
    value: 1,
    cancelScheduledValues: (at: number) => { this.ramps.push(['cancel', 0, at]) },
    setValueAtTime: (value: number, at: number) => { this.ramps.push(['set', value, at]) },
    setTargetAtTime: (value: number, at: number, constant: number) => { this.ramps.push(['target', value, at, constant]) },
  }
  connect() {}
  disconnect() { this.connected = false }
}

class FakeSource {
  buffer: { duration: number } | null = null
  onended: (() => void) | null = null
  startedAt: number | null = null
  stopped = false
  connect() {}
  disconnect() {}
  start(at: number) { this.startedAt = at }
  stop() { this.stopped = true }
}

/** An audio context the test drives: its state, how reading a sound goes, and the end of each sound. */
class FakeContext extends EventTarget {
  state: AudioContextState | 'interrupted' = 'suspended'
  currentTime = 10
  readonly destination = {}
  readonly sources: FakeSource[] = []
  readonly gains: FakeGain[] = []
  decodes: Array<{ bytes: number; resolve(): void; reject(error: Error): void }> = []
  /** Reads each sound at once, unless a test holds them. */
  hold = false
  resumes = 0
  closed = false
  resume() { this.resumes++; return Promise.resolve() }
  close() { this.closed = true; this.state = 'closed'; return Promise.resolve() }
  createGain() { const gain = new FakeGain(); this.gains.push(gain); return gain }
  createBufferSource() { const source = new FakeSource(); this.sources.push(source); return source }
  decodeAudioData(data: ArrayBuffer) {
    return new Promise((resolve, reject) => {
      const entry = { bytes: data.byteLength, resolve: () => resolve({ duration: data.byteLength / 10 }), reject }
      if (this.hold) this.decodes.push(entry)
      else entry.resolve()
    })
  }
  /** The phone changes the context's state (a call, the app in the background, a resume). */
  become(state: FakeContext['state']) {
    this.state = state
    this.dispatchEvent(new Event('statechange'))
  }
}

const clip = (bytes = 5, rate = 1): SpeechClip => ({ index: 0, bytes: new Uint8Array(bytes), mimeType: 'audio/wav', rate })

function events() {
  return { playing: vi.fn(), done: vi.fn(), failed: vi.fn() }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

/** A player in a running context, given `clips`, told they are all. */
async function playing(clips: SpeechClip[] = [clip(5), clip(3)], volume = 0.6) {
  const context = new FakeContext()
  context.state = 'running'
  const on = events()
  const player = new WebAudioCuePlayer(context as unknown as AudioContext, on, volume)
  for (const each of clips) player.push(each)
  player.end()
  await flush()
  return { context, on, player }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('a filler through Web Audio', () => {
  it('plays its clips back to back at the volume asked, and says when it is done', async () => {
    const { context, on } = await playing()
    expect(on.playing).toHaveBeenCalledTimes(1)
    expect(context.gains[0].gain.value).toBe(0.6)
    expect(context.sources.map((source) => source.startedAt)).toEqual([10, 10.5])
    context.sources[1].onended?.()
    expect(on.done).toHaveBeenCalledTimes(1)
    expect(context.gains[0].connected).toBe(false)
    expect(on.failed).not.toHaveBeenCalled()
  })

  it('fades out through its gain, quieter fast at first, and leaves the stop to the caller', async () => {
    const { context, player, on } = await playing()
    expect(player.fadeOut(120)).toBe(true)
    expect(context.gains[0].ramps).toEqual([['cancel', 0, 10], ['set', 0.6, 10], ['target', 0, 10, 0.04]])
    expect(on.done).not.toHaveBeenCalled()
    player.stop()
    expect(context.sources.every((source) => source.stopped)).toBe(true)
    // A stopped filler says nothing more, even when its sound ends late.
    context.sources[1].onended?.()
    expect(on.done).not.toHaveBeenCalled()
    expect(on.failed).not.toHaveBeenCalled()
  })

  it('is skipped when sound is not ready on the phone (no tap unlocked it, or it is suspended or interrupted)', async () => {
    for (const state of ['suspended', 'interrupted', 'closed'] as const) {
      const context = new FakeContext()
      context.state = state
      const on = events()
      const player = new WebAudioCuePlayer(context as unknown as AudioContext, on, 1)
      player.push(clip())
      player.end()
      await flush()
      expect(on.failed).toHaveBeenCalledTimes(1)
      expect(on.playing).not.toHaveBeenCalled()
      expect(context.sources).toHaveLength(0)
    }
    // No context at all (none could be made).
    const on = events()
    const player = new WebAudioCuePlayer(null, on, 1)
    player.push(clip())
    player.end()
    await flush()
    expect(on.failed).toHaveBeenCalledTimes(1)
    expect(player.fadeOut(120)).toBe(false)
  })

  it('is skipped when it would need another speed, which would change its pitch', async () => {
    const { on, context } = await playing([clip(5, 1.25)])
    expect(on.failed).toHaveBeenCalledTimes(1)
    expect(context.sources).toHaveLength(0)
  })

  it('is skipped when its sound cannot be read', async () => {
    const context = new FakeContext()
    context.state = 'running'
    context.hold = true
    const on = events()
    const player = new WebAudioCuePlayer(context as unknown as AudioContext, on, 1)
    player.push(clip())
    player.end()
    context.decodes[0].reject(new Error('Not audio'))
    await flush()
    expect(on.failed).toHaveBeenCalledWith(new Error('Not audio'))
    expect(context.sources).toHaveLength(0)
  })

  it('never starts a filler stopped, or faded, while its sound was being read', async () => {
    for (const end of ['stop', 'fade'] as const) {
      // A fade with nothing heard yet ends it at once, so the reply does not wait for the fade's length.
      const context = new FakeContext()
      context.state = 'running'
      context.hold = true
      const on = events()
      const player = new WebAudioCuePlayer(context as unknown as AudioContext, on, 1)
      player.push(clip())
      player.end()
      if (end === 'stop') player.stop()
      else expect(player.fadeOut(120)).toBe(true)
      context.decodes[0].resolve()
      await flush()
      expect(context.sources).toHaveLength(0)
      expect(on.playing).not.toHaveBeenCalled()
      expect(on.done).toHaveBeenCalledTimes(end === 'fade' ? 1 : 0)
      expect(on.failed).not.toHaveBeenCalled()
    }
  })

  it('ends a filler at once, and never starts it, when a call comes and goes while its sound is being read', async () => {
    const context = new FakeContext()
    context.state = 'running'
    context.hold = true
    const on = events()
    const player = new WebAudioCuePlayer(context as unknown as AudioContext, on, 1)
    player.push(clip())
    player.end()
    context.become('interrupted')
    expect(on.failed).toHaveBeenCalledTimes(1)
    context.become('running')
    context.decodes[0].resolve()
    await flush()
    expect(context.sources).toHaveLength(0)
    expect(on.playing).not.toHaveBeenCalled()
    expect(on.failed).toHaveBeenCalledTimes(1)
    expect(on.done).not.toHaveBeenCalled()
  })

  it('is skipped when the phone stops the sound while it was being read', async () => {
    const context = new FakeContext()
    context.state = 'running'
    context.hold = true
    const on = events()
    const player = new WebAudioCuePlayer(context as unknown as AudioContext, on, 1)
    player.push(clip())
    player.end()
    context.state = 'interrupted'
    context.decodes[0].resolve()
    await flush()
    expect(on.failed).toHaveBeenCalledTimes(1)
    expect(context.sources).toHaveLength(0)
  })

  it('fails at once, so the reply is not held, when a call or the background stops it mid-sound, and only once', async () => {
    const { context, on } = await playing()
    context.become('interrupted')
    expect(on.failed).toHaveBeenCalledTimes(1)
    expect(context.sources.every((source) => source.stopped)).toBe(true)
    // The phone gives the sound back: that filler stays over.
    context.become('running')
    context.sources[1].onended?.()
    expect(on.failed).toHaveBeenCalledTimes(1)
    expect(on.done).not.toHaveBeenCalled()
  })

  it('copies each clip before reading it, so the clip kept for next time keeps its sound', async () => {
    const kept = clip(5)
    const context = new FakeContext()
    context.state = 'running'
    const decode = vi.spyOn(context, 'decodeAudioData')
    const player = new WebAudioCuePlayer(context as unknown as AudioContext, events(), 1)
    player.push(kept)
    player.end()
    await flush()
    expect(decode.mock.calls[0][0]).not.toBe(kept.bytes.buffer)
    expect(kept.bytes.byteLength).toBe(5)
  })
})

describe('the fillers’ audio context', () => {
  it('is made and resumed in the tap, made again once closed, and goes when voice chat goes', () => {
    const made: FakeContext[] = []
    vi.stubGlobal('AudioContext', class extends FakeContext { constructor() { super(); made.push(this) } })
    const audio = new CueAudio()
    audio.unlock()
    audio.unlock()
    expect(made).toHaveLength(1)
    expect(made[0].resumes).toBe(2)
    made[0].state = 'closed'
    audio.unlock()
    expect(made).toHaveLength(2)
    audio.close()
    expect(made[1].closed).toBe(true)
    // A filler after that is skipped.
    const on = events()
    audio.player(on).end()
    expect(on.failed).toHaveBeenCalledTimes(1)
  })

  it('leaves the fillers skipped where no context can be made', () => {
    vi.stubGlobal('AudioContext', class { constructor() { throw new Error('Not allowed') } })
    const audio = new CueAudio()
    expect(() => audio.unlock()).not.toThrow()
    const on = events()
    audio.player(on).end()
    expect(on.failed).toHaveBeenCalledTimes(1)
  })
})

describe('which player plays what', () => {
  it('plays fillers through Web Audio where it is given, and replies always through an <audio> element', () => {
    const create = voicePlayers(new CueAudio())
    expect(create(events(), { cue: true, volume: 0.6 })).toBeInstanceOf(WebAudioCuePlayer)
    expect(create(events())).toBeInstanceOf(ClipPlayer)
    expect(create(events(), { volume: 0.6 })).toBeInstanceOf(ClipPlayer)
    // Without it (Android), fillers keep their <audio> element, which can fade there.
    expect(voicePlayers(null)(events(), { cue: true })).toBeInstanceOf(ClipPlayer)
  })
})
