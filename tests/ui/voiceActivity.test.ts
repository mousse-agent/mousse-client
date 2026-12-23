import { describe, expect, it } from 'vitest'
import { Endpointer, VOICE_TICK_MS } from '../../src/ui/speech/voiceActivity'

/** Feeds loudness as voice chat reads it (every VOICE_TICK_MS) through its own settings; true once a turn would start. */
function startsTurn(segments: ReadonlyArray<readonly number[]>, endpointer = new Endpointer({ noSpeechMs: Number.POSITIVE_INFINITY })): boolean {
  let at = 0
  for (const [level, ms] of segments) {
    for (const end = at + ms; at < end; at += VOICE_TICK_MS) if (endpointer.push(level, at) === 'speech-start') return true
  }
  return false
}

const QUIET_ROOM = [0.05, 1000] as const
const NOISY_ROOM = [0.3, 1000] as const

describe('when a spoken turn starts', () => {
  it.each([
    // How long: a quick "yes" counts, a click or a tap does not.
    { what: 'a quick word of 130 ms in a quiet room', heard: [QUIET_ROOM, [0.5, 130], QUIET_ROOM], turn: true },
    { what: 'a click of 110 ms in a quiet room', heard: [QUIET_ROOM, [0.6, 110], QUIET_ROOM], turn: false },
    // How loud, in a quiet room: a soft word just above the room counts.
    { what: 'a soft word just above a quiet room', heard: [QUIET_ROOM, [0.22, 300], QUIET_ROOM], turn: true },
    { what: 'a sound just under that in a quiet room', heard: [QUIET_ROOM, [0.18, 300], QUIET_ROOM], turn: false },
    // In a noisy room the noise itself never counts; speech above it does.
    { what: 'steady noise in a noisy room', heard: [NOISY_ROOM, NOISY_ROOM, NOISY_ROOM], turn: false },
    { what: 'a word just above a noisy room', heard: [NOISY_ROOM, [0.47, 300], NOISY_ROOM], turn: true },
    { what: 'a sound just under that in a noisy room', heard: [NOISY_ROOM, [0.43, 300], NOISY_ROOM], turn: false },
    // Someone already talking when listening starts is not taken for the room.
    { what: 'speech from the first moment', heard: [[0.9, 300]], turn: true },
  ])('$what: turn $turn', ({ heard, turn }) => {
    expect(startsTurn(heard)).toBe(turn)
  })

  it('stops counting noise that began mid-turn once the room settles, and keeps the room between turns', () => {
    const endpointer = new Endpointer({ noSpeechMs: Number.POSITIVE_INFINITY })
    const events: string[] = []
    let at = 0
    const feed = (level: number, ms: number) => {
      for (const end = at + ms; at < end; at += VOICE_TICK_MS) {
        const event = endpointer.push(level, at)
        if (event) events.push(event)
      }
    }
    // A fan starts: at first it sounds like speech, then the turn ends as the fan becomes the room.
    feed(0.05, 1000)
    feed(0.3, 5000)
    expect(events).toEqual(['speech-start', 'speech-end'])
    // The next turn keeps that room: the fan alone starts nothing, speech above it does.
    endpointer.reset()
    feed(0.3, 2000)
    expect(events).toHaveLength(2)
    feed(0.5, 200)
    expect(events).toEqual(['speech-start', 'speech-end', 'speech-start'])
  })
})
