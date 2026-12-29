import { describe, expect, it } from 'vitest'
import { QUESTION, hears, join, mix, room, silence } from './speechSound'
import { playWaitingSound } from '../../src/ui/speech/waitingSound'

/** An audio context that keeps what it was asked to play; `sound` is what comes out of it. */
function speaker() {
  let played = new Float32Array()
  let from = Infinity
  let to = Infinity
  const fades: number[] = []
  const node = <T extends object>(extra: T) => ({ connect: (next: unknown) => next, disconnect: () => undefined, ...extra })
  const source = node({ loop: false, start: (at: number) => { from = at }, stop: (at: number) => { to = at } })
  const context = {
    currentTime: 0,
    sampleRate: 16_000,
    createBuffer: () => ({ copyToChannel: (samples: Float32Array<ArrayBuffer>) => { played = samples } }),
    createBufferSource: () => source,
    createGain: () => node({ gain: { setTargetAtTime: (_: number, at: number) => { fades.push(at) } } })
  }
  return {
    context: context as unknown as BaseAudioContext & { currentTime: number },
    fades,
    /** `seconds` of it at 16 kHz, `gain` times as loud. */
    sound(seconds: number, gain = 1): Float32Array {
      return Float32Array.from({ length: seconds * 16_000 }, (_, index) => {
        const at = index - Math.round(from * 16_000)
        return at < 0 || index >= to * 16_000 || (!source.loop && at >= played.length) ? 0 : played[at % played.length] * gain
      })
    }
  }
}

/** When each note in `sound` starts, in seconds: sound after at least 40 ms of near silence. */
function notes(sound: Float32Array): number[] {
  const starts: number[] = []
  let quiet = Infinity
  sound.forEach((sample, index) => {
    if (Math.abs(sample) < 0.003) quiet++
    else {
      if (quiet > 0.04 * 16_000) starts.push(index / 16_000)
      quiet = 0
    }
  })
  return starts
}

describe('the waiting sound', () => {
  it('starts half a second into the wait, then sounds three notes every 3 seconds for as long as it takes', () => {
    const { context, sound } = speaker()
    playWaitingSound(context)
    const starts = notes(sound(60))
    expect(starts).toHaveLength(60)
    starts.forEach((start, index) => expect(start).toBeCloseTo(0.5 + Math.floor(index / 3) * 3 + (index % 3) * 0.28, 1))
  })

  it('fades out at once when stopped', () => {
    const { context, fades, sound } = speaker()
    const stop = playWaitingSound(context)
    context.currentTime = 0.55
    stop()
    expect(fades).toEqual([0.55])
    expect(notes(sound(20))).toHaveLength(1)
  })

  it('makes no sound when the wait is over before it starts', () => {
    const { context, sound } = speaker()
    const stop = playWaitingSound(context)
    context.currentTime = 0.3
    stop()
    expect(notes(sound(20))).toEqual([])
  })

  it.each([
    ['as loud as it is made', 1, silence(20_000)],
    ['right at the microphone', 4, silence(20_000)],
    ['in a noisy room', 1, room(20 * 16_000, -32)],
  ])('is never taken for a word, %s', async (_, gain, around) => {
    const { context, sound } = speaker()
    playWaitingSound(context)
    const heard = sound(20, gain)
    expect(heard.some((sample) => sample > 0.1)).toBe(true)
    expect(await hears(mix(around, heard))).toEqual({ turns: 0, started: 0, sent: [] })
  })

  it.each([450, 700, 1400])('hides no word said over it, %s ms in', async (from) => {
    const { context, sound } = speaker()
    playWaitingSound(context)
    expect(await hears(mix(join(silence(from), QUESTION, silence(1500)), sound(4)))).toMatchObject({ turns: 1, started: 1 })
  })
})
