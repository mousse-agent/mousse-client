import { describe, expect, it } from 'vitest'
import { bargeInOutcome, withoutEcho } from '../../src/ui/speech/bargeIn'

describe('words heard over a paused reply', () => {
  it.each([
    // Nothing real: the phone's own voice, noise, or one stray word. The reply plays on.
    ['', 'resume'],
    ['   ', 'resume'],
    ['...', 'resume'],
    ['um', 'resume'],
    ['Yeah.', 'resume'],
    ['okay', 'resume'],
    // A sound written as a tag, or a listener's sound, of two words or more.
    ['[BLANK_AUDIO]', 'resume'],
    ['(background noise)', 'resume'],
    ['[Music playing] [applause]', 'resume'],
    ['Mm-hmm.', 'resume'],
    ['uh huh', 'resume'],
    ['okay okay', 'resume'],
    // Words beside a tag are the person's.
    ['[music] tell me more', 'send'],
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

describe('the reply\'s own voice at the start of what was heard', () => {
  const reply = 'The build failed on the login test. I will look at the logs, then stop the old server.'
  it.each([
    // The speaker leaking in before the person spoke is dropped; their own words stay.
    ['at the logs, then', ''],
    ['look at the logs tell me more', 'tell me more'],
    ['the login test. Yes', 'Yes'],
    ['Tell me more', 'Tell me more'],
    // One word it shares with the reply is the person's own.
    ['The answer comes later', 'The answer comes later'],
    ['login Yes', 'Yes'],
    ['', ''],
    // A stop phrase alone is kept, even though the reply says "stop" too.
    ['Stop.', 'Stop.'],
    ['the old server stop', 'stop'],
  ] as const)('%j over the reply leaves %j', (heard, left) => {
    expect(withoutEcho(heard, reply)).toBe(left)
  })
})
