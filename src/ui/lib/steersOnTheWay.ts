import type { ChatItem, QueuedMessage, TurnPhase } from '../../connection/types'
import { parseUserContent } from '../../connection/timelineItems'

/**
 * A steer sent from this phone that the thread does not show yet (the desktop's `steersOnTheWay.ts`). It is drawn at
 * the end of the running reply from the moment it is sent, so the message never leaves the screen between the composer
 * (or the queue) and the copy the computer writes into the turn, and never shows in the queue on the way.
 */
export interface SteerOnTheWay {
  key: string
  /** The words as the thread shows the computer's copy (trimmed, without the markers a message may carry). */
  text: string
  /** The queued message it is, when known: the computer's copy names it (`steerItemId`). */
  itemId?: string
  /** When it was sent, ms. */
  at: number
  /** How many of the person's messages had these words when it was sent: one more means it landed. */
  before: number
}

/** A row drawn for a steer on its way. `pending:` rows are not selectable (Timeline.tsx `selectableItem`). */
export const STEER_ROW_PREFIX = 'pending:steer:'

/**
 * How long a steer the computer took stays drawn when its copy does not arrive (the desktop's `SENT_NOW_HIDE_MS`). The
 * computer writes the copy as it takes the steer, so this only covers a reply run by another process, or a copy lost.
 */
export const STEER_SETTLE_MS = 15_000

/** Phases in which the running turn takes a steer now: not while it is still set up, nor once its provider finished. */
const TAKES_STEER: ReadonlySet<TurnPhase> = new Set(['thinking', 'streaming', 'tool_running', 'awaiting_input'])

/**
 * Whether a steer sent now joins the turn the thread shows last, so it can be drawn there (the desktop's
 * `turnTakesSteer`). An older computer that reports no phase is taken at its word that a turn runs.
 */
export function replyTakesSteer(active: boolean, phase: TurnPhase | undefined): boolean {
  return active && (phase === undefined || TAKES_STEER.has(phase))
}

/** The person's messages with these words, steered or not. */
export function countUserMessages(items: readonly ChatItem[], text: string): number {
  let count = 0
  for (const item of items) if (item.role === 'user' && !item.steering && item.text.trim() === text) count++
  return count
}

/** A message's words as the thread shows its copy: without the markers it may carry, trimmed. */
function shownWords(content: string): string {
  return (content.includes('[') ? parseUserContent(content).text : content).trim()
}

export function steerOnTheWay(key: string, content: string, items: readonly ChatItem[], itemId?: string): SteerOnTheWay {
  const text = shownWords(content)
  return { key, text, ...(itemId ? { itemId } : {}), at: Date.now(), before: countUserMessages(items, text) }
}

/** The computer's copy is in the thread: by the queue item it names, or one more message with these words. */
export function steerLanded(steer: SteerOnTheWay, items: readonly ChatItem[]): boolean {
  if (steer.itemId && items.some((item) => item.role === 'user' && item.steerItemId === steer.itemId)) return true
  return countUserMessages(items, steer.text) > steer.before
}

/**
 * The thread with the steers on their way drawn last, as the steered messages they will be: they join the running
 * reply, after everything in it, as the computer writes them. The same array when there is nothing to draw.
 */
export function withSteersOnTheWay(items: ChatItem[], steers: readonly SteerOnTheWay[]): ChatItem[] {
  const shown = steers.filter((steer) => steer.text && !steerLanded(steer, items))
  if (!shown.length) return items
  let last = items.reduce((latest, item) => Math.max(latest, item.createdAt), 0)
  return [
    ...items,
    ...shown.map((steer): ChatItem => {
      last = Math.max(last + 1, steer.at)
      return { id: `${STEER_ROW_PREFIX}${steer.key}`, role: 'user', kind: 'message', text: steer.text, createdAt: last, status: 'done', steered: true, steering: true }
    }),
  ]
}

/**
 * The queued messages a steer on its way stands for, which the queue does not show: one sent now (by its item), and
 * for each steer typed in the composer the newest waiting message with its words (the computer may list it a moment
 * before it moves it into the reply).
 */
export function queueItemsOnTheWay(steers: readonly SteerOnTheWay[], items: readonly QueuedMessage[]): Set<string> {
  const ids = new Set<string>()
  for (const steer of steers) if (steer.itemId) ids.add(steer.itemId)
  for (const steer of steers) {
    if (steer.itemId) continue
    const waiting = items.filter((item) => item.state === 'pending' && !ids.has(item.id) && shownWords(item.content) === steer.text)
    if (waiting.length) ids.add(waiting[waiting.length - 1].id)
  }
  return ids
}
