// Now → Reminders: the one line each reminder shows. A reminder's text is what the bot wrote for itself when it set it:
// for a wake-up, its whole brief, with links, thread ids, run numbers and request ids. The row shows a short title made
// from its first sentence without those; the whole text, and the ids, open in a sheet on a tap (ReminderSheet).
import type { BotReminderItem } from '../../connection/bots'
import { firstSentence } from './permissionText'

/** The longest title a row shows, in characters; the row also cuts it to one line. */
export const REMINDER_TITLE_MAX = 90

/** How much of a first line is read for a title: a title is far shorter, and the cleaning stays quick on any text. */
const READ_MAX = 400
/**
 * A link of any scheme: https://…, mousse://thread/…. The scheme's length is bounded (as URI schemes are short in
 * practice), so a long run of letters and dashes is scanned once, not again from each of its characters.
 */
const LINK = /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s)>\]]+/gi
/**
 * A Markdown link, `[words](destination)`, with a destination of any length. Its words are bounded, and a destination
 * holds no bracket, so each try stops at the next one and the whole line is scanned in linear time.
 */
const MARKDOWN_LINK = /\[([^\[\]\n]{1,300})\]\([^()\s]*\)/g
/**
 * Identifiers a person does not read: UUIDs, ULIDs, long hex (a commit or request id), runs of 8 or more digits, and
 * a word with an underscore and digits (`dlg_7Hq2kLm9Pz`, `job_01HZ…`).
 */
const ID = /\b(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9A-HJKMNP-TV-Z]{26}|[0-9a-f]{12,}|\d{8,}|[a-z][a-z0-9]*_(?=[a-z0-9]*\d)[a-z0-9_-]{4,})\b/gi
/** Words that only introduce an identifier: "thread", "run", "id", "clientRequestId" … right before one. */
const ID_LEAD = /\b(?:(?:client\s*)?request(?:\s*id)?|clientRequestId|thread|run|job|item|delegation|commit|sha|id|ref)\s*[:#=]?\s*$/i

/** `text` without Markdown marks a title would show as typed: emphasis, code ticks, a heading's or a list item's start. */
function plainLine(text: string): string {
  return text
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d{1,9}[.)]\s+)/, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?=[^\w*]|$)/g, '$1$2')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
}

/** `marked` (identifiers marked \u0000) without them and the words that named them: "thread mousse://…", "request id 0b9e…". */
function dropMarked(marked: string): string {
  let out = ''
  for (const part of marked.split('\u0000')) out = `${out.replace(ID_LEAD, '')}${part}`
  return out
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/[,;:]+([.!?])/g, '$1')
    .replace(/([,;:])(?:\s*[,;:])+/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,;:.-]+|[\s,;:-]+$/g, '')
}

/**
 * `line` without its links and identifiers. A bracket keeps what a person reads in it ("(only after the restore
 * works; run 9876543210)" keeps "(only after the restore works)"), and goes whole when only an identifier was in it.
 */
function withoutIds(line: string): string {
  const marked = line.replace(LINK, '\u0000').replace(ID, '\u0000')
  const bracketed = marked.replace(/\s*\(([^()]*\u0000[^()]*)\)/g, (_whole, inside: string) => {
    const kept = dropMarked(inside)
    return kept ? ` (${kept})` : ''
  })
  return dropMarked(bracketed)
}

/** `title` cut to REMINDER_TITLE_MAX characters, ending in "…" when cut. */
function capped(title: string): string {
  return title.length > REMINDER_TITLE_MAX ? `${title.slice(0, REMINDER_TITLE_MAX - 1).trimEnd()}…` : title
}

/** What a reminder with no words says instead: what it does, and what it waits for. */
export function reminderFallback(reminder: Pick<BotReminderItem, 'wake' | 'work'>): string {
  if (reminder.wake !== undefined) return reminder.wake.trim() ? `Follow up ${reminder.wake.trim()}` : 'Follow up in the chat'
  return reminder.work ? 'Start work' : 'Reminder'
}

/**
 * The one line a reminder shows: the first sentence of its first line, without Markdown, links or identifiers, and
 * without a closing full stop. Its first line as written when that leaves nothing (a reminder that is only a link), and
 * what it does when it has no words.
 */
export function reminderTitle(reminder: Pick<BotReminderItem, 'text' | 'wake' | 'work'>): string {
  const firstLine = /\S[^\n]*/.exec(reminder.text)?.[0].trim() ?? ''
  // The sheet keeps the whole wait in its Waits for line.
  if (!firstLine) return capped(reminderFallback(reminder))
  // Whole links go before the line is cut to what a title reads, so a long one never takes its words or leaves half a
  // Markdown link: a Markdown link keeps its words, a bare one is marked as an identifier.
  const unlinked = firstLine.replace(MARKDOWN_LINK, '$1').replace(LINK, '\u0000').slice(0, READ_MAX)
  const sentence = firstSentence(withoutIds(plainLine(unlinked))).trim().replace(/(?<![.])\.$/u, '')
  // A reminder that is only a link shows it as written.
  return capped(sentence || plainLine(firstLine.slice(0, READ_MAX)).trim())
}

/** Whether a reminder has more to read than its title: its sheet shows the rest. */
export function reminderHasMore(reminder: Pick<BotReminderItem, 'text' | 'wake' | 'work'>): boolean {
  const text = reminder.text.trim()
  return text.length > 0 && text !== reminderTitle(reminder)
}
