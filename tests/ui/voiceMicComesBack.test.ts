import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { frames, judge, stubMicrophoneSound } from './fakeMicrophone'
import { QUESTION, silence, speechModel } from './speechSound'
import type { ComputerSpeech } from '../../src/connection/speech'
import { SPEECH_FRAME_SAMPLES, loadSpeechModel, type SpeechModel } from '../../src/ui/speech/speechModel'
import { openVoiceMic, type VoiceMic } from '../../src/ui/speech/voiceMic'

// The microphone goes away under voice chat: a headset taken off, another app, its permission taken back. The phone says
// so only with the track's `ended`; the sound it was read into stays as it is.

vi.mock('../../src/ui/speech/speechModel', async (original) => ({
  ...(await original<typeof import('../../src/ui/speech/speechModel')>()),
  loadSpeechModel: vi.fn(async () => ({ push: judge })),
}))

class Track {
  enabled = true
  readyState: 'live' | 'ended' = 'live'
  onended: (() => void) | null = null
  stop() { this.readyState = 'ended' }
  /** It goes away by itself. */
  lose() { this.readyState = 'ended'; this.onended?.() }
}
interface Stream { track: Track; getTracks(): Track[] }

/** The browser's sound, which can fail. */
interface Sound extends AudioContext { state: AudioContextState; clock: number | null; onerror: (() => void) | null }
interface Port { onmessage: ((event: { data: Float32Array }) => void) | null; postMessage: ReturnType<typeof vi.fn> }

const refused = (name: string) => Object.assign(new Error(name), { name })

let sound: ReturnType<typeof stubMicrophoneSound>
let context: Sound
/** What each microphone's sound comes through, in order. */
let ports: Port[]
let tracks: Track[]
/** What the next tries answer: nothing (a microphone), an error, one that is dead already, or one that waits for `answer`. */
let answers: Array<Error | 'dead' | 'wait' | undefined>
let answer: (error?: Error) => void
let getUserMedia: ReturnType<typeof vi.fn>
let mic: VoiceMic
const events = { endOfTurnMs: () => 700, replyPlays: () => false, onStart: vi.fn(), onEnd: vi.fn(), onWords: vi.fn(), onError: vi.fn() }
const speech = { startRecording: () => ({ add: () => undefined, finish: async () => '', cancel: () => undefined }) } as unknown as ComputerSpeech

const live = () => tracks.filter((track) => track.readyState === 'live')
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  sound = stubMicrophoneSound()
  ports = []
  vi.stubGlobal('AudioContext', class extends (AudioContext as unknown as new () => object) {
    clock: number | null = null
    onerror = null
    constructor() { super(); context = this as unknown as Sound }
    get currentTime() { return this.clock ?? performance.now() / 1000 }
    async suspend() {}
  })
  vi.stubGlobal('AudioWorkletNode', class extends (AudioWorkletNode as unknown as new () => { port: Port }) {
    constructor() { super(); ports.push(this.port) }
  })
  tracks = []
  answers = []
  answer = () => undefined
  for (const event of [events.onStart, events.onEnd, events.onWords, events.onError]) event.mockReset()
  getUserMedia = vi.fn(async (): Promise<Stream> => {
    const next = answers.shift()
    if (next instanceof Error) throw next
    if (next === 'wait') await new Promise<void>((resolve, reject) => { answer = (error) => (error ? reject(error) : resolve()) })
    const track = new Track()
    if (next === 'dead') track.stop()
    tracks.push(track)
    return { track, getTracks: () => [track] }
  })
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
  mic = await openVoiceMic(speech, events)
})

afterEach(() => {
  mic.close()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('a microphone that goes away', () => {
  it('is opened again each time, and the person is heard without a tap', async () => {
    for (let time = 1; time <= 3; time++) {
      tracks.at(-1)!.lose()
      await wait(0)
      expect(tracks).toHaveLength(time + 1)
      expect(live()).toEqual([tracks.at(-1)])
      // What listened to the lost one is told to stop working, and only that.
      expect(ports.map(({ postMessage }) => postMessage.mock.calls.length)).toEqual([...Array(time).fill(1), 0])
      sound.speak()
      expect(events.onStart).toHaveBeenCalledTimes(time)
      sound.pause()
      expect(events.onEnd).toHaveBeenCalledTimes(time)
    }
    expect(events.onError).not.toHaveBeenCalled()
  })

  describe('while the person speaks', () => {
    /** The sound goes on without it, silent, for 1.5 s. */
    const gone = async () => {
      answers = [refused('NotReadableError'), refused('NotReadableError')]
      tracks[0].lose()
      for (const data of frames(0, 1500)) {
        ports[0].onmessage?.({ data })
        await wait(32)
      }
      expect(live()).toHaveLength(1)
      expect(ports).toHaveLength(2)
      // Some of it comes late.
      for (const data of frames(0, 1500)) ports[0].onmessage?.({ data })
    }

    it('does not end what they say: it goes on with the next one, and is one message', async () => {
      sound.speak()
      await gone()
      expect(events.onEnd).not.toHaveBeenCalled()
      sound.speak()
      sound.pause()
      expect(events.onStart).toHaveBeenCalledOnce()
      expect(events.onEnd).toHaveBeenCalledOnce()
    })

    it('lets the usual pause end it when they say nothing more', async () => {
      sound.speak()
      await gone()
      for (const data of frames(0, 640)) ports[1].onmessage!({ data })
      expect(events.onEnd).not.toHaveBeenCalled()
      for (const data of frames(0, 96)) ports[1].onmessage!({ data })
      expect(events.onEnd).toHaveBeenCalledOnce()
    })

    it('does so with the real speech detector', async () => {
      mic.close()
      tracks = []
      ports = []
      vi.mocked(loadSpeechModel).mockResolvedValueOnce(speechModel() as SpeechModel)
      mic = await openVoiceMic(speech, events)
      const hear = (samples: Float32Array) => {
        for (let at = 0; at + SPEECH_FRAME_SAMPLES <= samples.length; at += SPEECH_FRAME_SAMPLES) ports.at(-1)!.onmessage!({ data: samples.slice(at, at + SPEECH_FRAME_SAMPLES) })
      }
      hear(QUESTION)
      expect(events.onStart).toHaveBeenCalledOnce()
      await gone()
      hear(QUESTION)
      expect(events.onEnd).not.toHaveBeenCalled()
      hear(silence(1500))
      expect(events.onStart).toHaveBeenCalledOnce()
      expect(events.onEnd).toHaveBeenCalledOnce()
    })
  })

  it('is waited for when it takes a moment to come back', async () => {
    answers = [refused('NotFoundError'), 'dead', refused('NotReadableError')]
    tracks[0].lose()
    await wait(5_000)
    expect(live()).toEqual([tracks.at(-1)])
    expect(events.onError).not.toHaveBeenCalled()
  })

  it('stays muted when it was muted, before or while it is opened again', async () => {
    mic.setMuted(true)
    tracks[0].lose()
    await wait(0)
    expect(tracks[1].enabled).toBe(false)
    mic.setMuted(false)
    expect(tracks[1].enabled).toBe(true)
    answers = ['wait']
    tracks[1].lose()
    await wait(0)
    mic.setMuted(true)
    answer()
    await wait(0)
    expect(tracks[2].enabled).toBe(false)
  })

  it.each([
    ['refuses every try', () => refused('NotReadableError')],
    ['never answers', () => 'wait' as const],
  ])('is told once when the phone %s, and then left alone', async (_what, next) => {
    answers = Array.from({ length: 20 }, () => next())
    tracks[0].lose()
    await wait(90_000)
    expect(events.onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'NotReadableError' }))
    // The first microphone and five tries.
    expect(getUserMedia).toHaveBeenCalledTimes(6)
  })

  it.each([
    ['at once', 0, 2],
    ['late, before the next try', 3_100, 2],
    ['late, once the next one gave a microphone', 4_000, 3],
  ])('ends voice chat with the reason, and leaves none on, when it may no longer be used: %s', async (_when, ms, asked) => {
    answers = ['wait']
    tracks[0].lose()
    await wait(ms)
    answer(refused('NotAllowedError'))
    await wait(60_000)
    expect(events.onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'NotAllowedError' }))
    expect(getUserMedia).toHaveBeenCalledTimes(asked)
    expect(live()).toEqual([])
  })

  it.each([
    ['before the next try, and is listened to', 3_100, 2],
    ['after the next one, and is let go', 5_000, 3],
  ])('leaves only one on when an answer comes late, %s', async (_when, ms, asked) => {
    answers = ['wait']
    tracks[0].lose()
    await wait(ms)
    answer()
    await wait(60_000)
    expect(live()).toEqual([tracks[1]])
    expect(getUserMedia).toHaveBeenCalledTimes(asked)
    expect(events.onError).not.toHaveBeenCalled()
  })

  it('leaves none on that the sound could not be read from', async () => {
    vi.spyOn(context, 'createMediaStreamSource').mockImplementationOnce(() => { throw new DOMException('Not now', 'InvalidStateError') })
    tracks[0].lose()
    await wait(5_000)
    expect(live()).toEqual([tracks[2]])
  })

  it.each(['is not asked for again', 'is let go at once when it comes'])('%s after voice chat was closed', async (what) => {
    answers = [what.startsWith('is not') ? refused('NotReadableError') : 'wait']
    tracks[0].lose()
    await wait(0)
    mic.close()
    answer()
    await wait(60_000)
    expect(live()).toEqual([])
    expect(getUserMedia).toHaveBeenCalledTimes(2)
    expect(events.onError).not.toHaveBeenCalled()
  })
})

describe('a voice chat left while its microphone is still being opened', () => {
  it.each([
    ['the person has not answered yet whether it may be used', () => { answers = ['wait'] }, () => answer()],
    ['the speech detector is still being read', () => { vi.mocked(loadSpeechModel).mockReturnValueOnce(new Promise(() => undefined)) }, () => undefined],
  ])('lets it go at once when %s', async (_what, hold, goOn) => {
    mic.close()
    hold()
    const leaving = new AbortController()
    void openVoiceMic(speech, events, leaving.signal).catch(() => undefined)
    await wait(0)
    leaving.abort()
    goOn()
    await wait(0)
    expect(live()).toEqual([])
    await wait(60_000)
    expect(events.onError).not.toHaveBeenCalled()
  })
})

describe('the sound the microphone is read with', () => {
  it.each([
    ['stops', () => { context.state = 'suspended'; context.onerror?.() }],
    ['stands still without a word', () => { context.clock = 1 }],
  ])('is started again when it %s, or voice chat would be deaf', async (_what, fail) => {
    const resume = vi.spyOn(context, 'resume').mockImplementation(async () => {
      context.state = 'running'
      context.clock = null
    })
    fail()
    await wait(60_000)
    expect(resume).toHaveBeenCalledOnce()
    expect(events.onError).not.toHaveBeenCalled()
  })

  it('ends voice chat with a reason when it never comes back', async () => {
    vi.spyOn(context, 'resume').mockResolvedValue()
    context.state = 'suspended'
    context.clock = 1
    await wait(60_000)
    expect(events.onError).toHaveBeenCalledOnce()
  })

  it('is not looked at any more once voice chat was closed', async () => {
    await wait(5_000)
    mic.close()
    expect(vi.getTimerCount()).toBe(0)
  })
})
