import { describe, expect, it, vi } from 'vitest'
import { frames, judge } from './fakeMicrophone'
import { QUESTION, hears, join, louder, mix, room, silence, speechModel, typing } from './speechSound'
import { CHANGED_HANDS, type ComputerSpeech } from '../../src/connection/speech'
import { SPEECH_FRAME_SAMPLES } from '../../src/ui/speech/speechModel'
import { listen, type Utterance } from '../../src/ui/speech/voiceMic'

it('judges sound as the published model does', () => {
  // From ONNX Runtime 1.32, over the same sound.
  const published = [0.0017, 0.1518, 0.7841, 0.9923, 0.9989, 0.9995, 0.9999, 0.9999, 0.9998, 0.9973, 0.9998, 0.9999, 1, 1, 1, 0.9999, 0.9998, 0.9999, 0.9997, 0.9991, 0.9992, 0.9993, 0.9996]
  const model = speechModel()
  published.forEach((likely, at) => expect(model.push(QUESTION.subarray(at * SPEECH_FRAME_SAMPLES, (at + 1) * SPEECH_FRAME_SAMPLES))).toBeCloseTo(likely, 3))
})

describe('what voice chat hears', () => {
  const before = silence(1000)
  const after = silence(1700)
  const once = join(before, QUESTION, after)
  const twice = (pauseMs: number) => join(before, QUESTION, silence(pauseMs), QUESTION, after)

  it.each([
    { what: 'a question', sound: once, turns: 1 },
    { what: 'a sentence with a pause for thought in it', sound: twice(600), turns: 1 },
    { what: 'two sentences with a real pause between them', sound: twice(1100), turns: 2 },
    { what: 'a quiet voice', sound: louder(once, -30), turns: 1 },
    { what: 'a quiet voice with a pause for thought', sound: louder(twice(600), -30), turns: 1 },
    { what: 'a voice in a noisy room', sound: mix(once, room(once.length, -32)), turns: 1 },
    { what: 'a voice with a pause for thought in a noisy room', sound: mix(twice(600), room(twice(600).length, -32)), turns: 1 },
    { what: 'a noisy room', sound: room(5 * 16_000, -26), turns: 0 },
    { what: 'typing', sound: typing(5000), turns: 0 },
    { what: 'silence', sound: silence(5000), turns: 0 },
  ])('$what: $turns turns', async ({ sound, turns }) => {
    const heard = await hears(sound)
    expect(heard).toMatchObject({ turns, started: turns })
    // Nothing else goes to the computer.
    expect(heard.sent).toHaveLength(turns)
  })

  it('waits as long as the person asked before it takes a pause for the end', async () => {
    expect(await hears(twice(1100), { endOfTurnMs: 1500 })).toMatchObject({ turns: 1 })
    expect(await hears(twice(700), { endOfTurnMs: 500 })).toMatchObject({ turns: 2 })
  })

  it('sends every sample from a moment before the first syllable to the pause after the last', async () => {
    const { sent: [said] } = await hears(once)
    const whole = Array.from(Int16Array.from(once, (sample) => sample * 0x7fff))
    const quiet = said.findIndex(Boolean)
    const from = before.length + QUESTION.findIndex((sample) => Math.trunc(sample * 0x7fff) !== 0) - quiet
    // At least 200 ms before the voice, and past its end.
    expect(quiet).toBeGreaterThan(200 * 16)
    expect(from + said.length).toBeGreaterThan(before.length + QUESTION.length)
    expect(said).toEqual(whole.slice(from, from + said.length))
  })

  it('takes a quarter second of speech for the person over a reply, and less for its echo or a cough', async () => {
    const word = (ms: number) => join(before, QUESTION.slice(0, ms * 16), after)
    expect(await hears(once, { overReply: true })).toMatchObject({ turns: 1, started: 1 })
    expect(await hears(word(250), { overReply: true })).toMatchObject({ turns: 0, started: 0, sent: [] })
    // With no reply playing the same word counts.
    expect(await hears(word(250))).toMatchObject({ turns: 1 })
  })

  it('does not take what echo cancellation leaves of the phone’s own voice for the person', async () => {
    const left = louder(once, -35)
    expect(await hears(left, { overReply: true })).toEqual({ turns: 0, started: 0, sent: [] })
    // It is speech all the same.
    expect(await hears(left)).toMatchObject({ turns: 1 })
  })
})

describe('voice chat’s microphone when the phone changes hands', () => {
  /** Somebody speaks for so short that it is sent only once they said it; `whose` the phone is before and after. */
  async function said(from: string | undefined, to: string | undefined) {
    let key = from
    const startRecording = vi.fn(() => ({ add: () => undefined, bytes: 0, finish: async () => 'Heard.', cancel: () => undefined }))
    const ended: Utterance[] = []
    const ears = listen({ handoverKey: () => key, startRecording } as unknown as ComputerSpeech, {
      endOfTurnMs: () => 800, replyPlays: () => false, onStart: () => undefined, onEnd: (utterance) => ended.push(utterance), onWords: () => undefined, onError: () => undefined,
    }, judge)
    for (const frame of frames(0.9, 96)) ears.hear(frame)
    key = to
    for (const frame of frames(0, 900)) ears.hear(frame)
    return { text: ended[0].text(), startRecording }
  }

  it('sends nothing held on the phone from before a handover, and says why', async () => {
    const { text, startRecording } = await said('0:me:full', '1:other:full')
    await expect(text).rejects.toMatchObject({ message: CHANGED_HANDS, stopped: true })
    expect(startRecording).not.toHaveBeenCalled()
  })

  it.each([
    ['a computer not known as it began becomes known', '|0:me:full', '0:me:full|0:me:full'],
    ['nothing changed', '0:me:full', '0:me:full'],
    ['it is not known whose the phone is', undefined, undefined],
  ])('sends it when %s', async (_, from, to) => {
    const { text, startRecording } = await said(from, to)
    await expect(text).resolves.toBe('Heard.')
    expect(startRecording).toHaveBeenCalledOnce()
  })
})
