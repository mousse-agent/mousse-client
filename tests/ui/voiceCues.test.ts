import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpeechClip } from '../../src/connection/speech'
import { CUE_FADE_MS, CUE_HOLD_MS, CUE_PHRASES, CUE_TIMING, HUM, HUM_VOLUME, VoiceCues, type CueTiming } from '../../src/ui/speech/voiceCues'
import type { VoicePlayer } from '../../src/ui/speech/voiceMode'

const TIMING: CueTiming = { initialDelayMs: 100, humGapMs: 50, followUpMs: [1000], longAfterMs: 60_000 }

class Player implements VoicePlayer {
  clips: SpeechClip[] = []
  ended = false
  stopped = false
  constructor(readonly events: { done(): void; failed(error: Error): void }, readonly volume?: number) {}
  push(clip: SpeechClip) { this.clips.push(clip) }
  end() { this.ended = true }
  pause() {}
  resume() {}
  stop() { this.stopped = true }
  /** What fading out was asked for; null where it cannot fade, as on iOS. */
  fades: number[] | null = []
  fadeOut(ms: number) {
    if (!this.fades) return false
    this.fades.push(ms)
    return true
  }
  /** The sound came to its end. */
  finish() { this.events.done() }
}

/** Cues over a computer whose answers the test releases; the first phrase of each list is always picked. */
function setup(options: { timing?: CueTiming; genuine?: () => boolean } = {}) {
  const calls: Array<{ text: string; signal?: AbortSignal; onClip(clip: SpeechClip): void; finish(): void; fail(): void }> = []
  const players: Player[] = []
  const cues = new VoiceCues({
    speak: (text, { signal, onClip }) => new Promise<void>((resolve, reject) => calls.push({ text, signal, onClip, finish: resolve, fail: () => reject(new Error('no voice')) })),
    createPlayer: (events, playerOptions) => { const player = new Player(events, playerOptions?.volume); players.push(player); return player },
    genuine: options.genuine,
    timing: options.timing ?? TIMING,
    random: () => 0,
  })
  cues.setVoice('kokoro/af_heart')
  /** The computer voices the phrase asked last, at `rate`. */
  const answer = async (rate = 1) => {
    const call = calls.at(-1)!
    call.onClip({ index: 0, bytes: new Uint8Array([1]), mimeType: 'audio/wav', rate })
    call.finish()
    await vi.advanceTimersByTimeAsync(0)
  }
  /** Voice chat listened long enough for every phrase the next wait may need to be voiced. */
  const prepared = async () => {
    cues.prepare()
    for (let i = 0; i < 4; i++) await answer()
    expect(calls.map((call) => call.text)).toEqual([HUM, CUE_PHRASES.thinking[0], CUE_PHRASES.working[0], CUE_PHRASES.long[0]])
  }
  return { cues, calls, players, answer, prepared }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('cue timing', () => {
  it('waits 3 s from when the person stopped speaking, however long the words took to send', async () => {
    expect(CUE_TIMING.initialDelayMs).toBe(3_000)
    const { cues, players, prepared } = setup({ timing: CUE_TIMING })
    await prepared()
    // The words took 1.2 s to transcribe and send: the hum comes 1.8 s after the wait starts.
    cues.wait(Date.now() - 1_200)
    vi.advanceTimersByTime(1_799)
    expect(players).toHaveLength(0)
    vi.advanceTimersByTime(1)
    expect(players).toHaveLength(1)
    cues.stop()

    // The words took longer than the pause: the hum comes at once.
    cues.wait(Date.now() - 5_000)
    vi.advanceTimersByTime(0)
    expect(players).toHaveLength(2)
  })

  it('says nothing when the reply is ready before the first pause is over', async () => {
    const { cues, players, prepared } = setup()
    await prepared()
    cues.wait()
    vi.advanceTimersByTime(99)
    cues.replyComing()
    vi.advanceTimersByTime(10_000)
    expect(players).toHaveLength(0)
  })

  it('waits while the agent waits for the person, and fills the wait once it is for the reply again', async () => {
    let genuine = false
    const { cues, players, prepared } = setup({ genuine: () => genuine })
    await prepared()
    cues.wait()
    vi.advanceTimersByTime(5_000)
    expect(players).toHaveLength(0)
    genuine = true
    vi.advanceTimersByTime(100)
    expect(players).toHaveLength(1)
  })
})

describe('the hum and the phrase after it', () => {
  it('plays a soft hum, then a phrase after a short pause, both from the phone', async () => {
    const { cues, calls, players, prepared } = setup()
    await prepared()
    cues.wait()
    vi.advanceTimersByTime(100)
    expect(players[0]).toMatchObject({ ended: true, volume: HUM_VOLUME })
    players[0].finish()
    vi.advanceTimersByTime(49)
    expect(players).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(players[1]).toMatchObject({ ended: true, volume: undefined })
    expect(players[1].clips).toHaveLength(1)
    // Nothing was asked of the computer during the wait.
    expect(calls).toHaveLength(4)
  })

  it('skips the phrase when the reply is ready during the hum, and lets the hum end by itself', async () => {
    const { cues, players, prepared } = setup()
    await prepared()
    cues.wait()
    vi.advanceTimersByTime(100)
    const hum = players[0]
    cues.replyComing()
    expect(hum.stopped).toBe(false)
    hum.finish()
    vi.advanceTimersByTime(10_000)
    expect(players).toHaveLength(1)
  })

  it('skips the phrase when the reply is ready in the pause after the hum', async () => {
    const { cues, players, prepared } = setup()
    await prepared()
    cues.wait()
    vi.advanceTimersByTime(100)
    players[0].finish()
    vi.advanceTimersByTime(25)
    cues.replyComing()
    vi.advanceTimersByTime(10_000)
    expect(players).toHaveLength(1)
  })

  it('varies the phrase from one wait to the next, and goes on to later phrases while the wait lasts', async () => {
    const { cues, calls, players, prepared, answer } = setup()
    await prepared()
    cues.wait()
    vi.advanceTimersByTime(100)
    players[0].finish()
    vi.advanceTimersByTime(50)
    players[1].finish()
    vi.advanceTimersByTime(1000)
    // The later phrase says the wait goes on.
    expect(players).toHaveLength(3)
    players[2].finish()
    cues.stop()

    // The next listening voices the phrases now due, which differ from the ones just said.
    cues.prepare()
    expect(calls.at(-1)?.text).toBe(CUE_PHRASES.thinking[1])
    await answer()
    expect(calls.at(-1)?.text).toBe(CUE_PHRASES.working[1])
    await answer()
    cues.wait()
    vi.advanceTimersByTime(100)
    players[3].finish()
    vi.advanceTimersByTime(50)
    expect(players).toHaveLength(5)
  })
})

describe('a cue never holds up the reply', () => {
  it('stays quiet when nothing was voiced ahead, and asks nothing of the computer during the wait', () => {
    const { cues, calls, players } = setup()
    cues.wait()
    vi.advanceTimersByTime(10_000)
    expect(players).toHaveLength(0)
    expect(calls).toHaveLength(0)
  })

  it('lets a reply that comes during a cue start the moment the cue ends', async () => {
    const { cues, players, prepared } = setup()
    await prepared()
    const go = vi.fn()
    cues.whenQuiet(go)
    expect(go).toHaveBeenCalledTimes(1)
    cues.wait()
    vi.advanceTimersByTime(100)
    expect(cues.audible).toBe(true)
    cues.replyComing()
    cues.whenQuiet(go)
    await vi.advanceTimersByTimeAsync(0)
    expect(go).toHaveBeenCalledTimes(1)
    players[0].finish()
    expect(cues.audible).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(go).toHaveBeenCalledTimes(2)
  })

  it('lets the reply go after the cue failed to play, or never ended', async () => {
    const { cues, players, prepared } = setup()
    await prepared()
    const go = vi.fn()
    cues.wait()
    vi.advanceTimersByTime(100)
    cues.whenQuiet(go)
    players[0].events.failed(new Error('no sound'))
    await vi.advanceTimersByTimeAsync(0)
    expect(go).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(50)
    const stuck = players[1]
    cues.replyComing()
    cues.whenQuiet(go)
    await vi.advanceTimersByTimeAsync(CUE_HOLD_MS - 1)
    expect(go).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(stuck.stopped).toBe(true)
    expect(go).toHaveBeenCalledTimes(2)
  })

  it('stops a cue at once when the person interrupts, and lets the waiting reply decide afterwards', async () => {
    const { cues, players, prepared } = setup()
    await prepared()
    const go = vi.fn()
    cues.wait()
    vi.advanceTimersByTime(100)
    cues.whenQuiet(go)
    cues.stop()
    expect(players[0].stopped).toBe(true)
    expect(go).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(0)
    expect(go).toHaveBeenCalledTimes(1)
    // A stale end of the stopped cue changes nothing.
    players[0].finish()
    vi.advanceTimersByTime(10_000)
    expect(players).toHaveLength(1)
  })
})

describe('a cue gives way to a reply whose sound is ready', () => {
  it('fades the hum out and lets the reply start once it faded, with no phrase after it', async () => {
    const { cues, players, prepared } = setup()
    await prepared()
    const go = vi.fn()
    cues.wait()
    vi.advanceTimersByTime(100)
    const hum = players[0]
    cues.replyComing()
    cues.whenQuiet(go)
    cues.yieldToReply()
    expect(hum.fades).toEqual([CUE_FADE_MS])
    await vi.advanceTimersByTimeAsync(CUE_FADE_MS - 1)
    expect(go).not.toHaveBeenCalled()
    expect(hum.stopped).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(hum.stopped).toBe(true)
    expect(go).toHaveBeenCalledTimes(1)
    // A second reply clip, and the hum's own late end, change nothing.
    cues.yieldToReply()
    hum.finish()
    vi.advanceTimersByTime(10_000)
    expect(players).toHaveLength(1)
    expect(go).toHaveBeenCalledTimes(1)
  })

  it('fades a long phrase out just the same, so the reply never waits for its end', async () => {
    const { cues, players, prepared } = setup()
    await prepared()
    const go = vi.fn()
    cues.wait()
    vi.advanceTimersByTime(100)
    players[0].finish()
    vi.advanceTimersByTime(50)
    const phrase = players[1]
    cues.whenQuiet(go)
    cues.yieldToReply()
    await vi.advanceTimersByTimeAsync(CUE_FADE_MS)
    expect(phrase).toMatchObject({ stopped: true, fades: [CUE_FADE_MS] })
    expect(go).toHaveBeenCalledTimes(1)
  })

  it('lets a cue that cannot fade (iOS) play to its end instead of cutting it', async () => {
    const { cues, players, prepared } = setup()
    await prepared()
    const go = vi.fn()
    cues.wait()
    vi.advanceTimersByTime(100)
    const hum = players[0]
    hum.fades = null
    cues.whenQuiet(go)
    cues.yieldToReply()
    await vi.advanceTimersByTimeAsync(1000)
    expect(hum.stopped).toBe(false)
    expect(go).not.toHaveBeenCalled()
    hum.finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(go).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(10_000)
    expect(players).toHaveLength(1)
  })

  it('stops a fading cue at once when the person interrupts, and lets go only once', async () => {
    const { cues, players, prepared } = setup()
    await prepared()
    const go = vi.fn()
    cues.wait()
    vi.advanceTimersByTime(100)
    cues.whenQuiet(go)
    cues.yieldToReply()
    cues.stop()
    expect(players[0].stopped).toBe(true)
    await vi.advanceTimersByTimeAsync(CUE_FADE_MS * 2)
    expect(go).toHaveBeenCalledTimes(1)
  })

  it('lets a fade run its whole length even when the cap for a cue that never ends falls during it', async () => {
    const { cues, players, prepared } = setup()
    await prepared()
    const go = vi.fn()
    cues.wait()
    vi.advanceTimersByTime(100)
    cues.whenQuiet(go)
    // The cue stalled: the reply's sound comes just before the cap.
    await vi.advanceTimersByTimeAsync(CUE_HOLD_MS - 5)
    cues.yieldToReply()
    await vi.advanceTimersByTimeAsync(5)
    expect(players[0].stopped).toBe(false)
    expect(go).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(CUE_FADE_MS - 5)
    expect(players[0].stopped).toBe(true)
    expect(go).toHaveBeenCalledTimes(1)
  })

  it('lets the reply go at once when the cue had nothing heard yet and ended as it was asked to fade', async () => {
    const { cues, players, prepared } = setup()
    await prepared()
    const go = vi.fn()
    cues.wait()
    vi.advanceTimersByTime(100)
    const hum = players[0]
    // Its sound was still being read: asked to fade, it ends there and then.
    hum.fadeOut = (ms: number) => { hum.fades?.push(ms); hum.finish(); return true }
    cues.whenQuiet(go)
    cues.yieldToReply()
    await vi.advanceTimersByTimeAsync(0)
    expect(go).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(CUE_FADE_MS)
    expect(go).toHaveBeenCalledTimes(1)
    expect(players).toHaveLength(1)
  })

  it('does nothing when no cue plays', () => {
    const { cues, players } = setup()
    cues.yieldToReply()
    expect(players).toHaveLength(0)
  })
})

describe('voicing cues ahead', () => {
  it('asks for one phrase at a time, once, and nothing more once all are kept', async () => {
    const { cues, calls, prepared } = setup()
    cues.prepare()
    cues.prepare()
    expect(calls).toHaveLength(1)
    calls.length = 0
    cues.stopPreparing()
    await prepared()
    expect(cues.cached).toBe(4)
    cues.prepare()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toHaveLength(4)
  })

  it('keeps nothing of a phrase stopped when someone speaks, and asks for it again next time', async () => {
    const { cues, calls, answer } = setup()
    cues.prepare()
    cues.stopPreparing()
    expect(calls[0].signal?.aborted).toBe(true)
    await answer()
    expect(cues.cached).toBe(0)
    expect(calls).toHaveLength(1)
    cues.prepare()
    expect(calls.map((call) => call.text)).toEqual([HUM, HUM])
  })

  it('stops voicing ahead once a wait begins', () => {
    const { cues, calls } = setup()
    cues.prepare()
    cues.wait()
    expect(calls[0].signal?.aborted).toBe(true)
  })

  it('stays quiet after a phrase the computer could not voice, and tries again next time', async () => {
    const { cues, calls } = setup()
    cues.prepare()
    calls[0].fail()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toHaveLength(1)
    cues.prepare()
    expect(calls).toHaveLength(2)
  })

  it('asks nothing before the voice is known', () => {
    const calls: string[] = []
    const cues = new VoiceCues({ speak: async (text) => { calls.push(text) }, createPlayer: () => new Player({ done() {}, failed() {} }) })
    cues.prepare()
    expect(calls).toHaveLength(0)
  })

  it('lets kept phrases go when the voice or the speed changes', async () => {
    const first = setup()
    await first.prepared()
    first.cues.noteRate(1)
    first.cues.setVoice('kokoro/af_heart')
    expect(first.cues.cached).toBe(4)
    first.cues.setVoice('openai/alloy')
    expect(first.cues.cached).toBe(0)

    const second = setup()
    await second.prepared()
    second.cues.noteRate(1.25)
    expect(second.cues.cached).toBe(0)
  })

  it('throws away a phrase voiced before the voice was changed where the phone cannot see it', async () => {
    const { cues, calls, prepared, answer } = setup()
    await prepared()
    cues.forget()
    expect(cues.cached).toBe(0)
    cues.prepare()
    expect(calls.at(-1)?.text).toBe(HUM)
    cues.forget()
    await answer()
    // Asked again, in the voice used now.
    expect(cues.cached).toBe(0)
    expect(calls.at(-1)?.text).toBe(HUM)
  })

  it('keeps a phrase whose clip tells of a new speed, and asks for it only once', async () => {
    const { cues, calls, prepared, answer } = setup()
    await prepared()
    cues.noteRate(1.25)
    expect(cues.cached).toBe(0)
    cues.prepare()
    await answer(1.5)
    expect(cues.cached).toBe(1)
    expect(calls.map((call) => call.text).slice(4)).toEqual([HUM, CUE_PHRASES.thinking[0]])
  })

  it('throws away a phrase voiced for a voice no longer used', async () => {
    const { cues, calls, answer } = setup()
    cues.prepare()
    cues.setVoice('openai/alloy')
    await answer()
    expect(cues.cached).toBe(0)
    // It asks again, in the new voice.
    expect(calls.map((call) => call.text)).toEqual([HUM, HUM])
  })
})
