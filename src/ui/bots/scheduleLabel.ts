// A repeating time in words, for a reminder row: the parts of mousse/src/shared/scheduleLabel.ts it needs.
import type { BotScheduleWhen } from '../../connection/bots'

/** A time of day in the person's own clock format: "9:00" or "9:00 AM". */
export function clockText(hour: number, minute: number, locale?: string): string {
  return new Date(2000, 0, 3, hour, minute).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
}

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
/** Whole calendar days from `now` to `date`: 0 today, 1 tomorrow, -1 yesterday. */
export const dayOffset = (date: Date, now: Date) => Math.round((startOfDay(date) - startOfDay(now)) / 86_400_000)

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]

/** A cron expression a person can read: a fixed time on some days of the week, every N hours, or every N minutes. */
type SimpleCron =
  | { kind: 'days'; minute: number; hour: number; days: number[] }
  | { kind: 'hours'; minute: number; every: number }
  | { kind: 'minutes'; every: number }

/** Reads the simple cron forms; anything else (day of month, month, ranges of hours) is null. */
function parseSimpleCron(expr: string): SimpleCron | null {
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5) return null
  const [m, h, dom, mon, dow] = fields as [string, string, string, string, string]
  if (dom !== '*' || mon !== '*') return null
  const step = (field: string) => (field === '*' ? 1 : /^\*\/\d{1,2}$/.test(field) ? Number(field.slice(2)) : null)
  if (/^\*\/\d{1,2}$/.test(m) && h === '*' && dow === '*') {
    const every = Number(m.slice(2))
    return every >= 1 && every < 60 ? { kind: 'minutes', every } : null
  }
  if (!/^\d{1,2}$/.test(m) || Number(m) > 59) return null
  const minute = Number(m)
  const hourStep = step(h)
  if (hourStep !== null) return dow === '*' && hourStep >= 1 && hourStep < 24 ? { kind: 'hours', minute, every: hourStep } : null
  if (!/^\d{1,2}$/.test(h) || Number(h) > 23) return null
  const hour = Number(h)
  if (dow === '*') return { kind: 'days', minute, hour, days: [0, 1, 2, 3, 4, 5, 6] }
  const days = new Set<number>()
  for (const part of dow.split(',')) {
    const range = /^(\d)-(\d)$/.exec(part)
    if (range) {
      const [from, to] = [Number(range[1]), Number(range[2])]
      if (from > to || to > 7) return null
      for (let day = from; day <= to; day += 1) days.add(day % 7)
    } else if (/^\d$/.test(part) && Number(part) <= 7) days.add(Number(part) % 7)
    else return null
  }
  return { kind: 'days', minute, hour, days: [...days].sort((a, b) => a - b) }
}

function everyText(minutes: number, next: Date | undefined, locale?: string): string {
  if (minutes === 1440) return next ? `Daily ${clockText(next.getHours(), next.getMinutes(), locale)}` : 'Daily'
  if (minutes > 1440 && minutes % 1440 === 0) return `Every ${minutes / 1440} days`
  if (minutes === 60) return 'Hourly'
  if (minutes > 60 && minutes % 60 === 0) return `Every ${minutes / 60} hours`
  return minutes === 1 ? 'Every minute' : `Every ${minutes} min`
}

/**
 * A repeating time in a few words: "Daily 9:00 AM", "Weekdays 8:30 AM", "Thu 9:00 PM", "Every 2 hours at :35". None
 * for one that repeats in no simple way. `next`: when it next goes off.
 */
export function repeatText(when: BotScheduleWhen, next: Date | undefined, locale?: string): string | undefined {
  if (when.kind === 'interval') return everyText(when.minutes, next, locale)
  const cron = parseSimpleCron(when.expr)
  if (!cron) return undefined
  if (cron.kind === 'minutes') return `Every ${cron.every} min`
  if (cron.kind === 'hours') {
    const base = cron.every === 1 ? 'Hourly' : `Every ${cron.every} hours`
    return cron.minute === 0 ? base : `${base} at :${String(cron.minute).padStart(2, '0')}`
  }
  const clock = clockText(cron.hour, cron.minute, locale)
  const days = cron.days.join()
  if (days === '0,1,2,3,4,5,6') return `Daily ${clock}`
  if (days === '1,2,3,4,5') return `Weekdays ${clock}`
  if (days === '0,6') return `Weekends ${clock}`
  return `${WEEK_ORDER.filter((day) => cron.days.includes(day)).map((day) => WEEKDAYS[day]).join(', ')} ${clock}`
}
