// The reminders of a bot's reply (BotReminderRows.tsx): the line that stands for them all ("3 reminders set"), and each
// one's row, worked out from its card and the bot's automations and reminders as last read: its name, what the bot did
// to it, whether it is on, paused or gone, and its time. Ported from mousse/src/renderer/components/bots/reminderRows.ts,
// with its words. A phone has no pointer to rest on a row, so its time line says both what the desktop shows at rest and
// what it shows on hover.
import type { BotAutomationCard, BotDetail, BotReminderCard, BotReminderItem, BotRunItem, RemoteBotCard } from '../../connection/bots'
import { clockText, dayOffset, repeatText } from './scheduleLabel'

export type ReminderRowCard = BotAutomationCard | BotReminderCard

/** On; paused (an automation only); gone since (removed or cancelled); or said already (a one-off reminder). */
export type ReminderRowState = 'on' | 'paused' | 'gone' | 'done'

export interface ReminderRow {
  /** Its name, emoji and all: its own, or the start of its words (`reminderName`). */
  title: string
  /** What it says or does beyond its name, in full. */
  detail?: string
  state: ReminderRowState
  /** When it next goes off (ms since epoch), while on. */
  dueAt?: number
  /** Its time: "Thu 9:00 PM", "Daily 9:00 AM", "Every 30 min". */
  when: string
  /** An automation's schedule, which Pause and Cancel name; absent until the bot's automations are read. */
  scheduleId?: string
  /** An automation the owner made, or a reminder the owner snoozed: its row has no Pause or Cancel. */
  readOnly?: true
}

/** Within this long of its time, a row counts down. */
export const COUNTDOWN_MS = 60 * 60_000

export const isRowCard = (card: RemoteBotCard): card is ReminderRowCard => card.type === 'automation' || card.type === 'reminder'
export const rowKeyOf = (card: ReminderRowCard): string => (card.type === 'automation' ? `automation:${card.jobId}` : `reminder:${card.reminderId}`)

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** A moment as a reminder list says it: "Today 12:49 AM", "Tomorrow 9:00 AM", "Thu 9:00 PM", "14 Nov 9:00 AM". */
export function reminderAtText(at: number, now: Date, locale?: string): string {
  const date = new Date(at)
  const clock = clockText(date.getHours(), date.getMinutes(), locale)
  const offset = dayOffset(date, now)
  if (offset === 0) return `Today ${clock}`
  if (offset === 1) return `Tomorrow ${clock}`
  if (offset === -1) return `Yesterday ${clock}`
  if (offset > 1 && offset < 7) return `${date.toLocaleDateString(locale, { weekday: 'short' })} ${clock}`
  const day = date.toLocaleDateString(locale, { day: 'numeric', month: 'short', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) })
  return `${day} ${clock}`
}

/** "in 35:12", "in 1:35", then "in 42s" in the last minute; "now" once it is due. */
export function countdownText(ms: number): string {
  if (ms <= 0) return 'now'
  const seconds = Math.ceil(ms / 1000)
  if (seconds < 60) return `in ${seconds}s`
  return `in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

const MAX_NAME_CHARS = 60
/** How much of a reminder's words is read for its name: a name is far shorter, and it stays quick on any text. */
const NAME_READ_CHARS = 400

/**
 * A short name from a reminder's words: their first sentence ("Plant check. Read garden.md, …" is "Plant check"), cut at
 * a word when that is long. A short word before a full stop ("Dr.", "e.g.") ends no sentence.
 */
export function reminderName(words: string): string {
  const text = oneLine(words.trimStart().slice(0, NAME_READ_CHARS))
  const sentence = /^.*?(?:[^\s.]{4,}\.|[!?])(?=\s)/u.exec(text)?.[0].replace(/\.$/, '') ?? text
  if (sentence.length <= MAX_NAME_CHARS) return sentence
  const cut = sentence.slice(0, MAX_NAME_CHARS - 1)
  return `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : undefined).replace(/[\s,;:\uD800-\uDBFF]+$/, '')}…`
}

/** A reminder's name, and the words it has beyond that: what follows a name they start with, all of them under a cut one. */
function named(title: string, words: string): { title: string; detail?: string } {
  const all = words.trim()
  const detail = all.startsWith(title) ? all.slice(title.length).replace(/^[\s.]+/, '') : oneLine(all) === title ? '' : all
  return detail ? { title, detail } : { title }
}

/** Whether `name` is only the first words of `words` cut short, as an automation is named from its first line. */
function cutOf(name: string, words: string): boolean {
  const start = name.endsWith('…') ? name.slice(0, -1).trimEnd() : ''
  return start.length > 0 && words.startsWith(start)
}

/** An automation's words: its own name, or one from what it says or does when it was named from that, then all of it. */
export function automationWords(name: string, more: string | undefined): { title: string; detail?: string } {
  const own = oneLine(name)
  const words = more ?? ''
  const line = oneLine(words)
  if (!line) return named(reminderName(own), own)
  return named(line === own || cutOf(own, line) ? reminderName(line) : own, words)
}

// ---- What the bot did

/** What the bot did to a reminder in its reply. `changed`: it removed one and set one of the same name, its only way to. */
export type ReminderChange = 'set' | 'changed' | 'removed'

export interface ReminderEntry {
  card: ReminderRowCard
  /** Absent: the bot only listed it. */
  change?: ReminderChange
  /** What it was before it changed. */
  was?: ReminderRowCard
}

const nameOf = (card: ReminderRowCard) => (card.type === 'automation' ? automationWords(card.name, card.say).title : reminderName(card.text)).toLowerCase()

/** The reminders a reply shows: those it set or changed, those it removed, then those it only listed. */
export function reminderEntries(cards: readonly RemoteBotCard[] | undefined): ReminderEntry[] {
  const all = (cards ?? []).filter(isRowCard)
  const removed = all.filter((card) => card.did === 'removed')
  const set = all.filter((card) => card.did === 'set').map((card): ReminderEntry => {
    const at = removed.findIndex((gone) => nameOf(gone) === nameOf(card))
    return at < 0 ? { card, change: 'set' } : { card, change: 'changed', was: removed.splice(at, 1)[0]! }
  })
  return [...set, ...removed.map((card): ReminderEntry => ({ card, change: 'removed' })), ...all.filter((card) => !card.did).map((card) => ({ card }))]
}

/** All of them in a few words: "3 reminders set", "1 reminder removed", "5 reminder changes", or "4 reminders" it only listed. */
export function reminderSummary(entries: readonly ReminderEntry[]): string {
  const changes = entries.flatMap((entry) => entry.change ?? [])
  const count = changes.length || entries.length
  if (new Set(changes).size > 1) return `${count} reminder changes`
  return [count, count === 1 ? 'reminder' : 'reminders', ...changes.slice(0, 1)].join(' ')
}

/** Whether rows say what was done to each: not when the line above them says it of all. */
export const saysEachChange = (entries: readonly ReminderEntry[]): boolean => new Set(entries.map((entry) => entry.change)).size > 1

/** What was done to a reminder, before its time: "Set ·", "Removed ·", or "Was Daily 8:00, now" when its time changed. */
export function changeText({ change, was }: ReminderEntry, row: ReminderRow, each: boolean, now: Date, locale?: string): string | undefined {
  // One that is gone since says only that.
  if (!change || (row.state === 'gone' && change !== 'removed')) return undefined
  const before = was && rowOf(was, undefined, now, locale).when
  if (before && before !== row.when) return `Was ${before}, now`
  return each ? `${capital(change)} ·` : undefined
}

/** A card's row, from the bot's automations and reminders (`detail`), or from the card alone until they are read. */
export function rowOf(card: ReminderRowCard, detail: Pick<BotDetail, 'runs' | 'reminders'> | undefined, now: Date, locale?: string): ReminderRow {
  return card.type === 'automation' ? automationRow(card, detail?.runs, now, locale) : reminderRow(card, detail?.reminders, now, locale)
}

/** An automation's row: as the bot's automations say (`runs`), or as its card says until they are read and once it is removed. */
export function automationRow(card: BotAutomationCard, runs: readonly BotRunItem[] | undefined, now: Date, locale?: string): ReminderRow {
  const run = runs?.find((entry) => entry.jobId === card.jobId)
  const nextAt = run?.nextAt ? Date.parse(run.nextAt) : NaN
  const next = Number.isFinite(nextAt) ? new Date(nextAt) : undefined
  const repeats = run ? run.when : card.when
  const when = (repeats && repeatText(repeats, next, locale))
    ?? (next ? reminderAtText(nextAt, now, locale) : run?.when ? 'Custom' : capital(card.time ?? ''))
  return {
    ...automationWords(run?.name ?? card.name, run?.say ?? card.say ?? run?.instructions ?? run?.does ?? card.does),
    state: card.did === 'removed' || (runs && !run) ? 'gone' : run?.paused ? 'paused' : 'on',
    ...(next && !run?.paused ? { dueAt: nextAt } : {}),
    when,
    ...(run ? { scheduleId: run.id } : {}),
    ...(run?.createdBy === 'owner' ? { readOnly: true as const } : {}),
  }
}

/** The phone's clock may be behind the computer's: a reminder said on time is not "cancelled" for being early here. */
const CLOCK_SLACK_MS = 30_000

/**
 * A one-off reminder's row: on while the bot's reminders list it (`reminders`) or until they are read, else said already
 * (its time has passed) or cancelled.
 */
export function reminderRow(card: BotReminderCard, reminders: readonly BotReminderItem[] | undefined, now: Date, locale?: string): ReminderRow {
  const waiting = reminders?.find((entry) => entry.id === card.reminderId)
  const dueAt = Date.parse(waiting?.dueAt ?? card.dueAt)
  const state: ReminderRowState = card.did === 'removed' ? 'gone' : waiting || !reminders ? 'on' : dueAt <= now.getTime() + CLOCK_SLACK_MS ? 'done' : 'gone'
  return {
    ...named(reminderName(waiting?.text ?? card.text), waiting?.text ?? card.text),
    state,
    ...(state === 'on' ? { dueAt } : {}),
    when: reminderAtText(dueAt, now, locale),
    ...(waiting?.snoozed || waiting?.wake !== undefined ? { readOnly: true as const } : {}),
  }
}

/**
 * A row's time line: `now`, what holds now ("in 1:35", "paused", "cancelled"), and `when`, the time it goes off. One the
 * bot removed itself (`removed`) says only the time it had.
 */
export function rowTime(row: ReminderRow, kind: ReminderRowCard['type'], now: number, removed = false, locale?: string): { now?: string; when: string } {
  if (removed) return { when: row.when }
  if (row.state === 'paused') return { now: 'paused', when: row.when }
  if (row.state === 'gone') return { now: kind === 'reminder' ? 'cancelled' : 'removed', when: row.when }
  if (row.state === 'on' && row.dueAt !== undefined && row.dueAt - now <= COUNTDOWN_MS) {
    return { now: countdownText(row.dueAt - now), when: reminderAtText(row.dueAt, new Date(now), locale) }
  }
  return { when: row.when }
}

// ---- Cancel, with Undo

/** How long "Cancelled … Undo" shows. */
export const UNDO_MS = 5_000

/**
 * What Cancel does on the computer: `now` at once (a reminder is cancelled, an automation paused, so neither goes off
 * while the row says "Cancelled"; when it rejects, nothing was cancelled), `undo` to put that back, and `finish` once
 * Undo is gone (an automation is removed).
 */
export interface CancelSteps {
  now(): Promise<unknown>
  undo(): Promise<unknown>
  finish(): Promise<unknown>
}

const pending = new Map<string, { timer: ReturnType<typeof setTimeout>; done: Promise<boolean>; steps: CancelSteps }>()
/** Undo pressed, and on its way to the computer. */
const undoing = new Set<string>()
/** Finishing: shown as gone until the bot's automations say so too. */
const going = new Set<string>()
const listeners = new Set<() => void>()
const changed = () => { for (const listener of [...listeners]) listener() }
const settled = (step: () => Promise<unknown>) => step().then(() => undefined, () => undefined)

/**
 * Cancels a reminder: its `now` step at once, then "Cancelled … Undo" for `UNDO_MS`, then its `finish` step. `key`
 * names it: every row showing it shows the Undo line. Kept outside the row, so it still finishes when the chat closes.
 */
export function cancelLater(key: string, steps: CancelSteps): void {
  if (pending.has(key) || going.has(key)) return
  const done = steps.now().then(() => true, () => {
    // Not cancelled after all: the row is as it was, and its `now` step says why.
    clearTimeout(pending.get(key)?.timer)
    pending.delete(key)
    changed()
    return false
  })
  const timer = setTimeout(() => {
    pending.delete(key)
    going.add(key)
    changed()
    void done.then((cancelled) => (cancelled ? settled(steps.finish) : undefined)).finally(() => { going.delete(key); changed() })
  }, UNDO_MS)
  pending.set(key, { done, steps, timer })
  changed()
}

/** Undo: puts back what Cancel did, once that reached the computer. The line stays until Undo has too. */
export function undoCancel(key: string): void {
  const entry = pending.get(key)
  if (!entry || undoing.has(key)) return
  clearTimeout(entry.timer)
  undoing.add(key)
  changed()
  void entry.done.then((cancelled) => (cancelled ? settled(entry.steps.undo) : undefined)).finally(() => { pending.delete(key); undoing.delete(key); changed() })
}

/** Where a reminder's Cancel stands: `undo` while "Cancelled … Undo" shows, `undoing` once Undo is pressed, `going` after. */
export const cancelStage = (key: string): 'undo' | 'undoing' | 'going' | undefined =>
  (undoing.has(key) ? 'undoing' : pending.has(key) ? 'undo' : going.has(key) ? 'going' : undefined)
export function subscribeCancels(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Drops every pending cancel without finishing it (tests). */
export function resetCancels(): void {
  for (const { timer } of pending.values()) clearTimeout(timer)
  pending.clear()
  undoing.clear()
  going.clear()
  changed()
}
