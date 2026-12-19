import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpeechClip } from '../../src/connection/speech'
import { CUE_PHRASES, VoiceCues, type CueTiming } from '../../src/ui/speech/voiceCues'
import type { VoicePlayer } from '../../src/ui/speech/voiceMode'

const TIMING: CueTiming = { initialDelayMs: 100, followUpMs: [1000], longAfterMs: 60_000 }

class Player implements VoicePlayer {
  clips: SpeechClip[] = []
  ended = false
  stopped = false
  constructor(readonly events: { done(): void }) {}
  push(clip: SpeechClip) { this.clips.push(clip) }
  end() { this.ended = true }
  pause() {}
  resume() {}
  stop() { this.stopped = true }
}

/** Cues over a computer whose answers the test releases; the first phrase of each list is always picked. */
function setup() {
  const calls: Array<{ text: string; signal?: AbortSignal; onClip(clip: SpeechClip): void; finish(): void }> = []
  const players: Player[] = []
  const cues = new VoiceCues({
    speak: (text, options) => new Promise<void>((resolve) => calls.push({ text, signal: options.signal, onClip: options.onClip, finish: resolve })),
    createPlayer: (events) => { const player = new Player(events); players.push(player); return player },
    timing: TIMING,
    random: () => 0,
  })
  cues.setVoice('kokoro/af_heart')
  /** The computer voices the phrase asked last, at `rate`. */
  const answer = async (rate = 1) => {
    const call = calls.at(-1)!
    call.onClip({ index: 0, bytes: new Uint8Array([1]), mimeType: 'audio/wav', rate })
    call.finish()
    await Promise.resolve()
  }
  return { cues, calls, players, answer }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('cues while a reply is awaited', () => {
  it('says nothing when the reply comes before the first pause is over, and makes nothing ahead of time', () => {
    const { cues, calls } = setup()
    cues.wait()
    vi.advanceTimersByTime(99)
    cues.replyComing()
    vi.advanceTimersByTime(10_000)
    expect(calls).toHaveLength(0)
  })

  it('voices a phrase on first use, keeps it, and plays it from the phone next time', async () => {
    const { cues, calls, players, answer } = setup()
    cues.wait()
    vi.advanceTimersByTime(100)
    expect(calls.map((call) => call.text)).toEqual([CUE_PHRASES.thinking[0]])
    await answer()
    expect(players[0]).toMatchObject({ ended: true, stopped: false })
    expect(cues.cached).toBe(1)
    cues.stop()

    // Never the same phrase twice in a row: the next wait says the second one, then the first again from the phone.
    cues.wait()
    vi.advanceTimersByTime(100)
    await answer()
    cues.stop()
    cues.wait()
    vi.advanceTimersByTime(100)
    expect(calls.map((call) => call.text)).toEqual([CUE_PHRASES.thinking[0], CUE_PHRASES.thinking[1]])
    expect(players[2].clips).toHaveLength(1)
    expect(players[2].ended).toBe(true)
  })

  it('lets kept phrases go when the voice or the speed changes', async () => {
    const { cues, answer } = setup()
    cues.wait()
    vi.advanceTimersByTime(100)
    await answer(1)
    expect(cues.cached).toBe(1)
    cues.noteRate(1)
    expect(cues.cached).toBe(1)
    cues.noteRate(1.25)
    expect(cues.cached).toBe(0)

    cues.stop()
    cues.wait()
    vi.advanceTimersByTime(100)
    await answer(1.25)
    expect(cues.cached).toBe(1)
    cues.setVoice('kokoro/af_heart')
    expect(cues.cached).toBe(1)
    cues.setVoice('openai/alloy')
    expect(cues.cached).toBe(0)
  })

  it('asks for one cue at a time, the next only after the last has played', async () => {
    const { cues, calls, players, answer } = setup()
    cues.wait()
    vi.advanceTimersByTime(5000)
    expect(calls).toHaveLength(1)
    await answer()
    vi.advanceTimersByTime(5000)
    expect(calls).toHaveLength(1)
    players[0].events.done()
    vi.advanceTimersByTime(999)
    expect(calls).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(calls).toHaveLength(2)
  })

  it('drops a cue the computer is still voicing as soon as the reply is voiced, and keeps nothing of it', async () => {
    const { cues, calls, players } = setup()
    cues.wait()
    vi.advanceTimersByTime(100)
    cues.replyComing()
    expect(calls[0].signal?.aborted).toBe(true)
    expect(players[0].stopped).toBe(true)
    calls[0].finish()
    await Promise.resolve()
    expect(cues.cached).toBe(0)
    vi.advanceTimersByTime(10_000)
    expect(calls).toHaveLength(1)
  })

  it('lets a kept cue play on while the reply is voiced, and stops it when the reply plays', async () => {
    const { cues, players, answer } = setup()
    cues.wait()
    vi.advanceTimersByTime(100)
    await answer()
    cues.stop()
    // Second wait plays the second phrase; the third plays the first from the phone.
    cues.wait()
    vi.advanceTimersByTime(100)
    await answer()
    cues.stop()
    cues.wait()
    vi.advanceTimersByTime(100)
    const kept = players[2]
    cues.replyComing()
    expect(kept.stopped).toBe(false)
    cues.stop()
    expect(kept.stopped).toBe(true)
  })
})
