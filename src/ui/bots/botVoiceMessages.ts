// What voice chat follows of a bot's chat.
import type { BotChatMessage } from '../../connection/bots'
import { withoutChatOnly } from '../../connection/chatOnly'
import type { BotLine } from '../../connection/followedBot'
import type { VoiceMessage } from '../speech/voiceMode'

const NO_LINES: readonly BotLine[] = []

/**
 * The owner's messages and the bot's text replies without their chat-only text, not its notices, reports or errors.
 * What its turn writes now (`lines`) is said as it comes, after them; posted, it goes on under the same id, so nothing is
 * said twice.
 */
export function botVoiceMessages(messages: readonly BotChatMessage[], pending: readonly BotChatMessage[], lines = NO_LINES): VoiceMessage[] {
  const written = new Map(lines.map((line) => [line.id, withoutChatOnly(line.text)]))
  const posted = new Set(messages.map(({ streamedAs }) => streamedAs))
  const writing = lines.filter(({ id }) => !posted.has(id))
  const reply = (id: string, text: string, answers: string | undefined, final: boolean): VoiceMessage => ({ id, text, ...(answers ? { answers } : {}), ...(final ? { final } : {}) })
  const said = (message: BotChatMessage): VoiceMessage[] => {
    if (message.author === 'owner') return [{ id: message.id, text: message.text, mine: true, ...(message.waitsForAnswer ? { unread: true } : {}) }]
    if (message.kind !== 'text' || message.systemLine) return []
    const id = message.streamedAs ?? message.id
    const words = written.get(id) ?? ''
    const whole = message.voiceText ?? message.text
    // Retry took its words away.
    if (!whole) return []
    // Posting can rewrite words, such as a link's: what was written is then read to its end.
    return [reply(id, whole.startsWith(words) ? whole : words, message.replyTo?.id, !message.cut)]
  }
  return [
    ...messages.flatMap(said),
    ...writing.map(({ id, answers }, index) => reply(id, written.get(id)!, answers, index < writing.length - 1)),
    ...pending.flatMap(said),
  ]
}
