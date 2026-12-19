// Speaking over a spoken reply, as on the desktop (renderer/voice/VoiceSession): the reply pauses at
// once, and the words heard decide what happens next. The phone's own voice leaking into the
// microphone then never cuts a reply short.

/** Words that stop the reply on their own; said alone, they are not sent as a message. */
const STOP_PHRASE = /\b(?:stop|wait|hold on|pause|quiet|cancel|shut up|never ?mind)\b/
const BARE_STOP = /^(?:(?:ok(?:ay)?|please|no|hey) )?(?:stop|wait|hold on|pause|quiet|cancel|shut up|never ?mind)(?: (?:please|now|it|that))?$/

function normalizedWords(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').replace(/\s+/g, ' ').trim()
}

/** Speech heard over a reply is a real interruption when it asks to stop or has at least two words. */
export function interruptsReply(text: string): boolean {
  const words = normalizedWords(text)
  return Boolean(words) && (STOP_PHRASE.test(words) || words.split(' ').length >= 2)
}

/** Speech that only asks the reply to stop, with nothing for the agent. */
export function isBareStop(text: string): boolean {
  return BARE_STOP.test(normalizedWords(text))
}

/**
 * What the words heard over a paused reply do: `resume` plays the reply on from where it paused
 * (nothing, noise or one stray word), `stop` ends its voice and sends nothing (a stop phrase alone),
 * `send` ends its voice and sends the words.
 */
export type BargeInOutcome = 'resume' | 'stop' | 'send'

export function bargeInOutcome(text: string): BargeInOutcome {
  if (!interruptsReply(text)) return 'resume'
  return isBareStop(text) ? 'stop' : 'send'
}
