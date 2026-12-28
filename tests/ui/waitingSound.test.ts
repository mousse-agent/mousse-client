import { describe, expect, it } from 'vitest'
import { QUESTION, hears, join, mix, room, silence } from './speechSound'
import { playWaitingSound } from '../../src/ui/speech/waitingSound'

type Level = { value: number; at: number }

/** One beep as the sound context was asked for it: `loudness` from nothing, to its peak, and back. */
class Tone {
  frequency = { value: 0 }
  from = 0
  to = 0
  ended = false
  onended: (() => void) | null = null
  constructor(readonly loudness: Level[]) {}
  start(at: number) { this.from = at }
  stop(at: number) { this.to = at }
  connect(to: unknown) { return to }
}

/** A sound context that keeps what it was asked to play; `until` moves its clock on, and `sound` is what came out of it. */
function speaker() {
  const tones: Tone[] = []
  const fades: number[] = []
  let loudness: Level[] = []
  const node = (extra: object) => ({ connect: (to: unknown) => to, disconnect: () => undefined, ...extra })
  const context = {
    currentTime: 0,
    createBiquadFilter: () => node({ frequency: {} }),
    createOscillator: () => {
      const tone = new Tone(loudness = [])
      tones.push(tone)
      return tone
    },
    createGain: () => {
      const levels = loudness
      const to = (value: number, at: number) => { levels.push({ value, at }) }
      return node({ gain: { setValueAtTime: to, linearRampToValueAtTime: to, exponentialRampToValueAtTime: to, setTargetAtTime: (_: number, from: number) => { fades.push(from) } } })
    },
  }
  return {
    context: context as unknown as BaseAudioContext,
    tones,
    fades,
    until(seconds: number) {
      const over = () => tones.find((tone) => !tone.ended && tone.to <= seconds)
      for (let tone = over(); tone; tone = over()) {
        context.currentTime = tone.to
        tone.ended = true
        tone.onended?.()
      }
      context.currentTime = seconds
    },
    /** `seconds` of it at 16 kHz, `gain` times as loud. */
    sound(seconds: number, gain: number) {
      const out = new Float32Array(seconds * 16_000)
      for (const { frequency, from, to, loudness: [start, peak, end] } of tones) {
        for (let at = Math.ceil(from * 16_000); at < Math.min(to * 16_000, out.length); at++) {
          const now = at / 16_000
          const level = now < peak.at ? (peak.value * (now - start.at)) / (peak.at - start.at) : peak.value * (end.value / peak.value) ** ((now - peak.at) / (end.at - peak.at))
          out[at] += Math.sin(2 * Math.PI * frequency.value * (now - from)) * level * gain
        }
      }
      return out
    },
  }
}

describe('the waiting sound', () => {
  it('beeps after 1.5 seconds, then with a longer gap each time, up to five seconds', () => {
    const { context, tones, until } = speaker()
    playWaitingSound(context)
    until(40)
    const beeps = tones.filter(({ ended }) => ended)
    expect(beeps.map(({ frequency }) => frequency.value)).toEqual([740, ...beeps.slice(1).map(() => 660)])
    expect(beeps[0].from).toBeCloseTo(1.5)
    const gaps = beeps.slice(1).map(({ from }, at) => from - beeps[at].from)
    ;[2.2, 2.75, 3.4375, 4.296875, 5, 5, 5].forEach((gap, at) => expect(gaps[at]).toBeCloseTo(gap))
  })

  it('fades out at once when stopped, and beeps no more', () => {
    const { context, tones, fades, until } = speaker()
    const stop = playWaitingSound(context)
    until(1.55)
    stop()
    expect(fades).toEqual([1.55])
    expect(tones[0].to).toBeCloseTo(1.67)
    until(20)
    expect(tones).toHaveLength(1)
  })

  it.each([
    ['as loud as it is made', 1, silence(20_000)],
    ['right at the microphone', 4, silence(20_000)],
    ['in a noisy room', 1, room(20 * 16_000, -32)],
  ])('is never taken for a word, %s', async (_, gain, around) => {
    const { context, sound, until } = speaker()
    playWaitingSound(context)
    until(20)
    const beeps = sound(20, gain)
    expect(beeps.some((sample) => sample > 0.2)).toBe(true)
    expect(await hears(mix(around, beeps))).toEqual({ turns: 0, started: 0, sent: [] })
  })

  it('hides no word said over it', async () => {
    const { context, sound, until } = speaker()
    playWaitingSound(context)
    until(20)
    expect(await hears(mix(join(silence(1400), QUESTION, silence(1500)), sound(4, 1)))).toMatchObject({ turns: 1, started: 1 })
  })
})
