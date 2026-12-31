// Speaking over a spoken reply, as on the desktop (renderer/voice/VoiceSession): the reply pauses at
// once, and the words heard decide what happens next. The phone's own voice leaking into the
// microphone then never cuts a reply short.

/** Words that stop the reply on their own; said alone, they are not sent as a message. */
const STOP_PHRASE = /\b(?:stop|wait|hold on|pause|quiet|cancel|shut up|never ?mind)\b/
/** Sounds of someone listening: said while a reply is awaited, they let it come. */
const LISTENING_SOUND = /^(?:(?:ok(?:ay)?|okey|m+|m+h+m+|h+m+|uh ?huh|uh|um|ah|oh|aha|huh) ?)+$/
const BARE_STOP = /^(?:(?:ok(?:ay)?|please|no|hey) )?(?:stop|wait|hold on|pause|quiet|cancel|shut up|never ?mind)(?: (?:please|now|it|that))?$/

function normalizedWords(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').replace(/\s+/g, ' ').trim()
}

/**
 * Speech heard over a reply is a real interruption when it asks to stop or has at least two words. A sound the computer
 * wrote as a tag ("[BLANK_AUDIO]", "(background noise)") or a listener's "mm-hmm" never is, however many words it has.
 */
export function interruptsReply(text: string): boolean {
  if (isListeningSound(text)) return false
  const words = normalizedWords(text)
  return Boolean(words) && (STOP_PHRASE.test(words) || words.split(' ').length >= 2)
}

/** Nothing to act on: no words, a sound the computer wrote as one ("[music]"), or only an "okay" or "mhm". */
export function isListeningSound(text: string): boolean {
  const words = normalizedWords(text.replace(/\[[^\]]*\]|\([^)]*\)/g, ' '))
  return !words || LISTENING_SOUND.test(words)
}

/** Speech that only asks the reply to stop, with nothing for the agent. */
export function isBareStop(text: string): boolean {
  return BARE_STOP.test(normalizedWords(text))
}

const plain = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '')

/**
 * The words heard over a reply without the reply's own voice at their start: the recording begins a
 * moment before the speech, so the phone's speaker can be heard in it. Drops the longest run of
 * leading words that the reply says in that order. One word alone tells nothing before a whole sentence: the "and" or
 * "the" there is the person's. A stop phrase on its own is always kept, even when the reply said it too.
 */
export function withoutEcho(heard: string, reply: string): string {
  if (isBareStop(heard)) return heard.trim()
  const words = heard.trim().split(/\s+/).filter((word) => plain(word))
  const spoken = ` ${reply.split(/\s+/).map(plain).filter(Boolean).join(' ')} `
  for (let count = words.length; count > (words.length > 2 ? 1 : 0); count--) {
    if (spoken.includes(` ${words.slice(0, count).map(plain).join(' ')} `)) return words.slice(count).join(' ')
  }
  return words.join(' ')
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
