import type { ChatItem } from '../../connection/types'
import { parseUserContent } from '../../connection/timelineItems'
import { isNoticeText } from '../timeline/mousseContent'

/**
 * A message the person sent to a thread from this phone that the thread does not show yet. It is drawn as the person's
 * message from the moment Send is pressed, in the place its copy will take, so the reply's Thinking shows under it and
 * never under the reply before it while the computer takes the message.
 */
export interface SendOnTheWay {
  key: string
  /** The words as the thread shows the computer's copy (trimmed, without the markers a message may carry). */
  text: string
  /** When it was sent, ms. */
  at: number
  /** The thread's newest row when it was sent: its copy comes after it. Absent when the thread showed none. */
  after?: string
  /** The person's messages the thread showed then: none of them is its copy. */
  known: readonly string[]
  /** The computer took it: its row stays until the copy takes its place, without the clock. */
  sent?: boolean
}

/** A row drawn for a message on its way. `pending:` rows are not selectable (Timeline.tsx `selectableItem`). */
export const SEND_ROW_PREFIX = 'pending:send:'

/**
 * How long a message the computer took stays drawn when the thread does not show its copy: only a thread whose
 * computer never sends the copy back, or one lost on the way. The computer writes the copy once the turn is set up,
 * which can take half a minute (a new worktree), so this is well beyond that.
 */
export const SEND_SETTLE_MS = 120_000

/** A message of the person's the computer wrote: not one drawn here, a steer, another thread's agent's or a notice. */
export const isPersonCopy = (item: ChatItem): boolean =>
  item.role === 'user' && !item.id.startsWith('pending:') && !item.steered && !item.steering && !item.agent && !item.notice && !isNoticeText(item.text)

/** A message's words as the thread shows its copy: without the markers it may carry, trimmed. */
function shownWords(content: string): string {
  return (content.includes('[') ? parseUserContent(content).text : content).trim()
}

export function sendOnTheWay(key: string, content: string, items: readonly ChatItem[]): SendOnTheWay {
  const rows = items.filter((item) => !item.id.startsWith('pending:'))
  const last = rows.at(-1)
  return { key, text: shownWords(content), at: Date.now(), ...(last ? { after: last.id } : {}), known: rows.filter(isPersonCopy).map((item) => item.id) }
}

/**
 * The messages on their way whose copy the thread shows, by key: each takes the first new message of the person's after
 * the row that was newest when it was sent, one each in the order they were sent, preferring one with its words.
 */
export function landedSends(sends: readonly SendOnTheWay[], items: readonly ChatItem[]): Set<string> {
  const landed = new Set<string>()
  if (!sends.length) return landed
  const taken = new Set<string>()
  for (const send of sends) {
    const index = send.after === undefined ? -1 : items.findIndex((item) => item.id === send.after)
    // Where it goes is known unless the row it was sent after is gone from what the thread holds (a window that moved):
    // then only its words tell its copy.
    const placed = send.after === undefined || index >= 0
    const candidates = items.slice(index + 1).filter((item) => isPersonCopy(item) && !send.known.includes(item.id) && !taken.has(item.id))
    const copy = candidates.find((item) => item.text.trim() === send.text) ?? (placed ? candidates[0] : undefined)
    if (!copy) continue
    taken.add(copy.id)
    landed.add(send.key)
  }
  return landed
}

/** A row the thread draws in the place of a message on its way, after the row that was newest when it was sent. */
export interface RowOnTheWay {
  item: ChatItem
  after?: string
}

/**
 * The thread with rows on their way drawn where their copies will be: each right after the row that was newest when it
 * was sent (after any drawn there before it), or last when that row is not shown. Rows of the reply that arrive before
 * the copy come under it, with the reply's Thinking. The same array when there is nothing to draw.
 */
export function withRowsOnTheWay(items: ChatItem[], rows: readonly RowOnTheWay[]): ChatItem[] {
  if (!rows.length) return items
  const after = new Map<string, ChatItem[]>()
  const last: ChatItem[] = []
  for (const row of rows) {
    if (row.after !== undefined && items.some((item) => item.id === row.after)) after.set(row.after, [...(after.get(row.after) ?? []), row.item])
    else last.push(row.item)
  }
  const shown = after.size ? items.flatMap((item) => [item, ...(after.get(item.id) ?? [])]) : [...items]
  return [...shown, ...last]
}

/** The rows for the messages on their way that the thread does not show yet. */
export function sendRows(sends: readonly SendOnTheWay[], items: readonly ChatItem[]): RowOnTheWay[] {
  if (!sends.length) return []
  const landed = landedSends(sends, items)
  return sends.filter((send) => !landed.has(send.key)).map((send) => ({
    item: { id: `${SEND_ROW_PREFIX}${send.key}`, role: 'user', kind: 'message', text: send.text, createdAt: send.at, status: 'done', ...(send.sent ? {} : { sending: true }) },
    ...(send.after !== undefined ? { after: send.after } : {}),
  }))
}
