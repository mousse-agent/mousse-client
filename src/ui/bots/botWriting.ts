// The words a bot's chat turn writes, shown in its chat until they are posted: the desktop's botLiveReplies.ts. Display
// only. A text is drawn as the message it will be, in the place that message will take, so nothing moves as it is posted.
import { useEffect, useRef, useState } from 'react'
import type { BotChatMessage, BotChatQuote } from '../../connection/bots'
import { showChatOnly } from '../../connection/chatOnly'
import type { BotLine } from '../../connection/followedBot'
import type { BotChatRow } from './botChatShape'

/** How long words stay after their turn ended without posting them: a Stop's come a moment later. */
export const SETTLE_MS = 3_000

const NO_LINES: readonly BotLine[] = []

/** What names a message on screen: the words it was written as, so the message posted takes their place. */
export const messageKey = (message: Pick<BotChatMessage, 'id' | 'streamedAs'>): string => message.streamedAs ?? message.id

/** The texts of `lines` that are not posted yet (`messages`), and those that went with their turn a moment ago. */
export function useWriting(lines: readonly BotLine[] | undefined, messages: readonly BotChatMessage[]): readonly BotLine[] {
  const held = useRef<readonly BotLine[]>(NO_LINES)
  const [, settled] = useState(0)
  const written = lines ?? NO_LINES
  // A chat that was cleared, or is this phone's no more, keeps nothing.
  const gone = messages.length ? held.current.filter(({ id }) => !written.some((line) => line.id === id)) : NO_LINES
  const posted = new Set(messages.map(({ streamedAs }) => streamedAs))
  const now = [...gone, ...written].filter(({ id }) => !posted.has(id))
  // The same list while nothing in it changed.
  const writing = now.length === held.current.length && now.every((line, index) => line === held.current[index]) ? held.current : now
  held.current = writing
  const leaving = gone.filter((line) => writing.includes(line)).map(({ id }) => id).join('\n')
  useEffect(() => {
    if (!leaving) return undefined
    const timer = setTimeout(() => {
      const ids = new Set(leaving.split('\n'))
      held.current = held.current.filter(({ id }) => !ids.has(id))
      settled((count) => count + 1)
    }, SETTLE_MS)
    return () => clearTimeout(timer)
  }, [leaving])
  return writing
}

/**
 * `rows` with the words being written, each where its message will stand (the computer's `placeAbove`): above the first
 * message its owner sent after its words began (a tapped answer is a line of its own), else at the end.
 */
export function withWriting(rows: BotChatRow[], writing: readonly BotLine[], quoteOf: (message: BotChatMessage) => BotChatQuote): BotChatRow[] {
  const shown = [...rows]
  for (const { id, text, answers, turn, at } of writing) {
    const words = showChatOnly(text, { live: true })
    if (!words.trim()) continue
    const next = at === undefined ? -1 : shown.findIndex((row) => (row.kind === 'system' ? row.of !== undefined && row.at > at : row.message.author === 'owner' && row.message.at > at))
    const index = next < 0 ? shown.length : next
    const before = shown.slice(0, index).flatMap((row) => (row.kind === 'message' ? [row.message] : []))
    const answered = answers === undefined ? undefined : before.find((message) => message.id === answers)
    shown.splice(index, 0, { kind: 'message', message: {
      seq: before.at(-1)?.seq ?? 0, id, streamedAs: id, at: at ?? before.at(-1)?.at ?? new Date().toISOString(), author: 'bot', kind: 'text', text: words, chips: [],
      ...(turn ? { activationId: turn } : {}), ...(answered ? { replyTo: quoteOf(answered) } : {}),
    } })
  }
  return shown
}
