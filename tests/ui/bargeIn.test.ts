import { describe, expect, it } from 'vitest'
import { bargeInOutcome } from '../../src/ui/speech/bargeIn'

describe('words heard over a paused reply', () => {
  it.each([
    // Nothing real: the phone's own voice, noise, or one stray word. The reply plays on.
    ['', 'resume'],
    ['   ', 'resume'],
    ['...', 'resume'],
    ['um', 'resume'],
    ['Yeah.', 'resume'],
    ['okay', 'resume'],
    // A stop phrase alone stops the voice and sends nothing.
    ['Stop.', 'stop'],
    ['stop please', 'stop'],
    ['Okay, wait.', 'stop'],
    ['hold on', 'stop'],
    ['never mind', 'stop'],
    ['Hey, shut up!', 'stop'],
    // Real speech stops the voice and is sent, also when it starts with a stop word.
    ['Tell me more', 'send'],
    ['what about the tests', 'send'],
    ['wait, what about the tests', 'send'],
    ['stop and check the logs', 'send'],
  ] as const)('%j: %s', (heard, outcome) => {
    expect(bargeInOutcome(heard)).toBe(outcome)
  })
})
