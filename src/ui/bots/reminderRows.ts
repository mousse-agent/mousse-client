// A reminder row under a bot's reply (BotReminderRows.tsx), worked out from its card and the bot's automations and
// reminders as last read; ported from mousse/src/renderer/components/bots/reminderRows.ts, with its words. A phone has
// no pointer to rest on a row, so its time line says both what the desktop shows at rest and what it shows on hover.
import type { BotAutomationCard, BotReminderCard, BotReminderItem, BotRunItem, RemoteBotCard } from '../../connection/bots'
import { clockText, dayOffset, repeatText } from './scheduleLabel'

export type ReminderRowCard = BotAutomationCard | BotReminderCard

/** On; paused (an automation only); gone since (removed or cancelled); or said already (a one-off reminder). */
export type ReminderRowState = 'on' | 'paused' | 'gone' | 'done'

export interface ReminderRow {
  /** Its name as written, emoji and all; a name that is only its words cut short is those words in full. */
  title: string
  /** What it says or does, when that is more than its name. */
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

/** An automation's words: its name, then what it says or does when that is more than the name. Never the same twice. */
function automationWords(name: string, more: string | undefined): { title: string; detail?: string } {
  const title = oneLine(name)
  const words = oneLine(more ?? '')
  if (!words || words === title) return { title }
  // A name that is only its first words cut short, as an automation is named from its first line.
  const start = title.endsWith('…') ? title.slice(0, -1).trimEnd() : ''
  return start && words.startsWith(start) ? { title: words } : { title, detail: words }
}

/** An automation's row: as the bot's automations say (`runs`), or as its card says until they are read. */
export function automationRow(card: BotAutomationCard, runs: readonly BotRunItem[] | undefined, now: Date, locale?: string): ReminderRow {
  const run = runs?.find((entry) => entry.jobId === card.jobId)
  const nextAt = run?.nextAt ? Date.parse(run.nextAt) : NaN
  const next = Number.isFinite(nextAt) ? new Date(nextAt) : undefined
  const when = (run?.when && repeatText(run.when, next, locale))
    ?? (next ? reminderAtText(nextAt, now, locale) : run?.when ? 'Custom' : capital(card.time ?? ''))
  return {
    ...automationWords(run?.name ?? card.name, run?.say ?? card.say ?? run?.does),
    state: runs && !run ? 'gone' : run?.paused ? 'paused' : 'on',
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
  const state: ReminderRowState = waiting || !reminders ? 'on' : dueAt <= now.getTime() + CLOCK_SLACK_MS ? 'done' : 'gone'
  return {
    title: oneLine(waiting?.text ?? card.text),
    state,
    ...(state === 'on' ? { dueAt } : {}),
    when: reminderAtText(dueAt, now, locale),
    ...(waiting?.snoozed || waiting?.wake !== undefined ? { readOnly: true as const } : {}),
  }
}

/** A row's time line: `now`, what holds now ("in 1:35", "paused", "cancelled"), and `when`, the time it goes off. */
export function rowTime(row: ReminderRow, kind: ReminderRowCard['type'], now: number, locale?: string): { now?: string; when: string } {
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
let version = 0
const changed = () => { version += 1; for (const listener of [...listeners]) listener() }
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

export const cancelPending = (key: string) => pending.has(key)
export const cancelUndoing = (key: string) => undoing.has(key)
export const cancelGoing = (key: string) => going.has(key)
export const cancelsVersion = () => version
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
