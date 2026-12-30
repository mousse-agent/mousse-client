// What voice chat follows of a bot's chat.
import type { BotChatMessage } from '../../connection/bots'
import { withoutChatOnly } from '../../connection/chatOnly'
import type { BotLine } from '../../connection/followedBot'
import type { VoiceMessage } from '../speech/voiceMode'

const NO_LINES: readonly BotLine[] = []

/**
 * The owner's messages and the bot's text replies without their chat-only text, not its notices, reports or errors.
 * `lines` are said as the bot writes them, each where it began. The message one is posted as takes no place of its own,
 * so nothing is said twice.
 */
export function botVoiceMessages(messages: readonly BotChatMessage[], pending: readonly BotChatMessage[], lines = NO_LINES): VoiceMessage[] {
  const said: VoiceMessage[] = []
  let next = 0
  const sayUntil = (seq: number): void => {
    for (; next < lines.length && lines[next]!.after < seq; next++) {
      const { id, text, posted } = lines[next]!
      const words = withoutChatOnly(text)
      const message = posted === undefined ? undefined : messages.find((each) => each.id === posted)
      const whole = message && (message.voiceText ?? message.text)
      // Posting can rewrite words, such as a link's: what was written is then read to its end.
      said.push({ id, text: whole?.startsWith(words) ? whole : words, ...(message || next < lines.length - 1 ? { final: true } : {}) })
    }
  }
  const add = (message: BotChatMessage): void => {
    if (message.author === 'owner') said.push({ id: message.id, text: message.text, mine: true })
    else if (message.kind === 'text' && !message.systemLine && !lines.some((line) => line.posted === message.id)) said.push({ id: message.id, text: message.voiceText ?? message.text, final: true })
  }
  for (const message of messages) {
    sayUntil(message.seq)
    add(message)
  }
  sayUntil(Infinity)
  pending.forEach(add)
  return said
}
