// Provider limits across the user's computers, one card per login. Each connected computer is read from itself
// (`usage.limits`, src/connection/usageLimits.ts). A login read on several computers is one card with the freshest
// numbers, never a sum; `sameLogin` says when two readings are of one login. `limitGroups` draws the cards as lines.
import { UsageLimitsRefusedError, type DeviceAccount, type DeviceLimit, type DeviceUsage, type UsageLimitsApi } from '../../connection/usageLimits'
import { normalizeProviderId } from '../components/providerIcons'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** A computer that says nothing within this long is not waited for; an answer that still comes shows then. */
const USAGE_READ_MS = 12_000
/** A reading newer than this is not asked for again unless Refresh asks. */
export const USAGE_FRESH_MS = MINUTE
/** A login's numbers older than this say so, and name the computer. */
const USAGE_OLD_MS = 15 * MINUTE
/** A computer answers with what it has and reads the provider again when that is over 5 minutes old: ask again soon. */
const BEHIND_MS = 6 * MINUTE
/** The same window's reset, told by two computers, is within a second; the rest is the time an answer travels. */
const SAME_RESET_MS = MINUTE

/** What one computer told, as the page draws it. */
interface ComputerReading {
  nodeId: string
  computer: string
  /** Absent when it did not answer, or does not let this phone read its limits. */
  usage?: DeviceUsage
  /** When this phone got it. */
  fetchedAt: number
  /** It is not connected now: this is what it told last. */
  offline?: boolean
}

/** One sign-in's numbers as one computer read them. */
interface Reading {
  nodeId: string
  computer: string
  /** The provider's place in the computer's answer. */
  entry: number
  provider: string
  name: string
  account: DeviceAccount
  budgetLeft?: number
  readAt: number
  offline: boolean
}

/** One login, whichever computers read it. */
export interface UsageCard {
  provider: string
  /** The provider's name ("Claude", "ChatGPT"). */
  name: string
  email?: string
  /** What its lines call it: its email up to the @, the whole email beside another that starts the same, or `name`. */
  title: string
  /** What tells it from another card of its provider with the same title: its organization, or the computers it is on. */
  apart?: string
  limits: DeviceLimit[]
  budgetLeft?: number
  /** When the numbers were read, and by which computer. */
  readAt: number
  computer: string
  /** Every computer it is on is offline. */
  offline: boolean
  /** The numbers were over `USAGE_OLD_MS` old when the page last read. */
  old: boolean
}

export interface UsageView {
  cards: UsageCard[]
  /** What could not be read: "Claude on Studio Mac, Build server", or a whole computer. */
  missing: string[]
  /** What a computer is reading for the first time, said the same way. */
  pending: string[]
  /** Providers that report no limits anywhere. */
  noLimits: string[]
  /** A connected computer is reading a provider again now: asking once more gets newer numbers. */
  behind: boolean
}

const NAMES: Record<string, string> = {
  claude: 'Claude',
  'claude-subscription': 'Claude',
  codex: 'Codex',
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  'openai-codex': 'ChatGPT',
  antigravity: 'Antigravity',
  gemini: 'Gemini',
  google: 'Gemini',
}

export function providerName(id: string, label?: string): string {
  // Only the table's own entries: a provider id a computer sends is never looked up on the object's prototype.
  return (Object.hasOwn(NAMES, id) ? NAMES[id] : undefined) ?? label ?? (id ? id[0]!.toUpperCase() + id.slice(1) : id)
}

/** A window's name as every computer writes it: "5-hour limit" and "5-hour" are one. */
const windowName = (limit: DeviceLimit) => limit.label.toLowerCase().replace(/ limit$/, '')
const sameWindow = (a: DeviceLimit, b: DeviceLimit) => (!!a.id && a.id === b.id) || windowName(a) === windowName(b)
const isWeekly = (limit: DeviceLimit) => /^seven_day|weekly/.test(limit.id ?? '') || /week/.test(windowName(limit))
/** Started and not over: an untouched window has no reset of its own yet, and a past one says nothing about now. */
const running = (limit: DeviceLimit, now: number): limit is DeviceLimit & { resetsAt: number } =>
  limit.left < 100 && limit.resetsAt !== undefined && limit.resetsAt > now
const sameText = (a?: string, b?: string) => a?.toLowerCase() === b?.toLowerCase()
const conflict = (a?: string, b?: string) => !!a && !!b && !sameText(a, b)

/**
 * Whether two readings are of the same login; undefined when nothing tells.
 *
 * - Another provider, email or organization, or two sign-ins of one provider on one computer: no.
 * - The account key a computer derives from the provider's own answer: the same key is the same login.
 * - A window running in both must be one window: the same reset (to a minute), no more left later than earlier, and no
 *   faster weekly use than anyone manages. One that does not fit: no.
 * - Otherwise the same email is the same login; a reading with no email needs a weekly window that fits. A weekly reset
 *   is each login's own. A 5-hour one is not proof: Claude's fall on ten-minute marks, so different logins share them.
 * - A key with a spend budget has neither: the same share left is taken for the same key.
 */
function sameLogin(a: Reading, b: Reading, now: number): boolean | undefined {
  const [x, y] = [a.account, b.account]
  if (normalizeProviderId(a.provider) !== normalizeProviderId(b.provider) || (a.nodeId === b.nodeId && a.entry === b.entry)) return false
  if (conflict(x.email, y.email) || conflict(x.organization, y.organization)) return false
  if (x.key && x.key === y.key) return true
  let same = (!!x.email && !!y.email) || (a.budgetLeft !== undefined && b.budgetLeft !== undefined && Math.abs(a.budgetLeft - b.budgetLeft) <= 1)
  const [earlier, later] = a.readAt <= b.readAt ? [a, b] : [b, a]
  const fastest = 2 + 30 * ((later.readAt - earlier.readAt) / HOUR)
  for (const before of earlier.account.limits) {
    const after = later.account.limits.find((limit) => sameWindow(limit, before))
    if (!after || !running(before, now) || !running(after, now)) continue
    const used = before.left - after.left
    if (Math.abs(before.resetsAt - after.resetsAt) > SAME_RESET_MS || used < -2 || (isWeekly(before) && used > fastest)) return false
    if (isWeekly(before)) same = true
  }
  return same || undefined
}

/**
 * The readings of each login together, newest first. The best named ones go first, so one that names no account is held
 * against every account there is: it joins the only one it fits, and stays its own when it fits two or none.
 */
function byLogin(readings: readonly Reading[], now: number): Reading[][] {
  const named = ({ account }: Reading) => Number(!!account.email) + Number(!!account.organization)
  const logins: Reading[][] = []
  for (const reading of [...readings].sort((a, b) => named(b) - named(a) || b.readAt - a.readAt)) {
    const fits = logins.filter((login) => {
      const said = login.map((other) => sameLogin(reading, other, now))
      return said.includes(true) && !said.includes(false)
    })
    if (fits.length === 1) fits[0]!.push(reading)
    else logins.push([reading])
  }
  return logins.map((login) => login.sort((a, b) => b.readAt - a.readAt || Number(a.offline) - Number(b.offline)))
}

function cardOf(login: readonly Reading[], now: number): UsageCard {
  const newest = login[0]!
  const { email } = login.find((reading) => reading.account.email)?.account ?? {}
  // A window only another computer tells is shown too, while its reading is about as fresh.
  const limits: DeviceLimit[] = []
  for (const reading of login) {
    if (newest.readAt - reading.readAt > USAGE_OLD_MS) continue
    limits.push(...reading.account.limits.filter((limit) => !limits.some((shown) => sameWindow(shown, limit))))
  }
  const offline = login.every((reading) => reading.offline)
  return {
    provider: newest.provider, name: newest.name, ...(email ? { email } : {}), title: email?.split('@')[0] ?? newest.name, limits,
    ...(newest.budgetLeft !== undefined ? { budgetLeft: newest.budgetLeft } : {}),
    readAt: newest.readAt, computer: newest.computer, offline, old: offline || now - newest.readAt > USAGE_OLD_MS,
  }
}

/** An organization a person knows by name, not the id some providers give for one. */
const orgName = (login: readonly Reading[]) =>
  login.map((reading) => reading.account.organization).find((name) => name && !/^[0-9a-f-]{20,}$/i.test(name))

/** "Claude on Studio Mac, Build server": each provider once, with its computers. */
function where(list: ReadonlyArray<{ name: string; computer: string }>): string[] {
  const computers = new Map<string, Set<string>>()
  for (const { name, computer } of list) computers.set(name, (computers.get(name) ?? new Set()).add(computer))
  return [...computers].map(([name, on]) => `${name} on ${[...on].join(', ')}`)
}

export function usageView(computers: readonly ComputerReading[], now: number): UsageView {
  const readings: Reading[] = []
  const failed: Array<{ name: string; computer: string; provider: string; email?: string }> = []
  const silent: string[] = []
  const pending: Array<{ name: string; computer: string }> = []
  const noLimits = new Set<string>()
  for (const { nodeId, computer, usage, fetchedAt, offline = false } of computers) {
    if (!usage && !offline) silent.push(computer)
    usage?.providers.forEach((told, entry) => {
      const { provider, state, readAt = fetchedAt } = told
      const name = providerName(provider, told.label)
      const accounts = told.accounts.length ? told.accounts : [{ limits: [] } as DeviceAccount]
      accounts.forEach((account, index) => {
        const budget = index === 0 && told.budgetLeft !== undefined ? { budgetLeft: told.budgetLeft } : {}
        if (account.limits.length || 'budgetLeft' in budget) readings.push({ nodeId, computer, entry, provider, name, account, ...budget, readAt, offline })
        else if (offline) return
        else if (state === 'reading') pending.push({ name, computer })
        else if (state === 'no_info' || state === 'signed_out' || account.problem === 'signed_out') noLimits.add(name)
        else failed.push({ name, computer, provider, ...(account.email ? { email: account.email } : {}) })
      })
    })
  }
  const shown = byLogin(readings, now).map((login) => ({ login, card: cardOf(login, now) }))
  /** The cards a line of `card` could be taken for: the same logo and the same title. */
  const alike = (card: UsageCard) => shown.filter((other) => other.card !== card && normalizeProviderId(other.card.provider) === normalizeProviderId(card.provider) && sameText(other.card.title, card.title))
  for (const card of shown.map(({ card }) => card).filter((card) => alike(card).length)) card.title = card.email ?? card.title
  for (const { login, card } of shown) {
    const others = alike(card)
    if (!others.length) continue
    const org = orgName(login)
    card.apart = org && others.every((other) => orgName(other.login) !== org) ? org : [...new Set(login.map((reading) => reading.computer))].join(', ')
  }
  const cards = shown.map(({ card }) => card)
  // A login one computer could not read is not missing while another tells its numbers.
  const missing = failed.filter(({ provider, email }) => !email || !cards.some((card) => card.provider === provider && sameText(card.email, email)))
  return {
    cards,
    missing: [...where(missing), ...silent], pending: where(pending),
    noLimits: [...noLimits].filter((name) => !cards.some((card) => card.name === name)).sort(),
    behind: pending.length > 0 || readings.some((reading) => !reading.offline && now - reading.readAt > BEHIND_MS),
  }
}

/** A computer of this phone, as the page reads it. */
export interface UsageComputer {
  nodeId: string
  name: string
  /** Set while it is connected: this session's identity, and its limits. */
  session?: { key: string; limits?: UsageLimitsApi }
  /** Its link is down for real. Without a session and without this, it is connecting: its readings show as they were. */
  away?: boolean
}

/** What a computer last answered, and which request it answered; no `usage` when it refused or has none to tell. */
interface Kept { turn: number; session: string; fetchedAt: number; usage?: DeviceUsage }

/**
 * What every computer told, kept in memory while the app runs (never saved). A computer that is offline or does not
 * answer keeps its last reading, shown as old; one that refuses this phone, or is removed, loses it.
 */
export class UsageStore {
  private readonly kept = new Map<string, Kept>()
  private readonly listeners = new Set<() => void>()
  private turn = 0

  constructor(private readonly deadlineMs = USAGE_READ_MS) {}

  /** Called at each answer: a computer shows as soon as it told, without waiting for the others. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Asks every connected computer for its limits, unless they are fresh: the view once each has answered or is late. */
  async read(computers: readonly UsageComputer[], options: { force?: boolean; now?: () => number } = {}): Promise<UsageView> {
    const now = options.now ?? Date.now
    await Promise.all(computers.map(async ({ nodeId, session }) => {
      if (!session) return
      const before = this.kept.get(nodeId)
      const reading = before?.usage?.providers.some((provider) => provider.state === 'reading')
      if (!options.force && before?.session === session.key && !reading && now() - before.fetchedAt < USAGE_FRESH_MS) return
      const turn = ++this.turn
      // The newest request that got an answer stands, whichever order they come in.
      const keep = (usage?: DeviceUsage) => {
        if ((this.kept.get(nodeId)?.turn ?? 0) > turn) return
        this.kept.set(nodeId, { turn, session: session.key, fetchedAt: now(), ...(usage ? { usage } : {}) })
        for (const listener of [...this.listeners]) listener()
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        Promise.resolve(session.limits?.read()).then(keep, (error) => { if (error instanceof UsageLimitsRefusedError) keep() }),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, this.deadlineMs) }),
      ])
      clearTimeout(timer)
    }))
    return this.view(computers, now())
  }

  /** What is kept of `computers` now; anything a computer no longer among them told is forgotten. */
  view(computers: readonly UsageComputer[], now = Date.now()): UsageView {
    const known = new Set(computers.map((computer) => computer.nodeId))
    for (const nodeId of [...this.kept.keys()]) if (!known.has(nodeId)) this.kept.delete(nodeId)
    return usageView(computers.flatMap(({ nodeId, name, session, away }): ComputerReading[] => {
      const kept = this.kept.get(nodeId)
      return kept || session ? [{ nodeId, computer: name, fetchedAt: kept?.fetchedAt ?? now, ...(kept?.usage ? { usage: kept.usage } : {}), offline: !session && !!away }] : []
    }), now)
  }
}

/** "in 3 h 20 min", "in 12 min", or "Tue 09:00" past a day. */
export function resetText(at: number, now = Date.now()): string {
  const minutes = Math.round((at - now) / MINUTE)
  if (minutes <= 0) return 'now'
  if (minutes < 60) return `in ${minutes} min`
  if (minutes < 24 * 60) return `in ${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`
  const date = new Date(at)
  return `${date.toLocaleDateString([], { weekday: 'short' })} ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
}

/** What a screen reader says of a limit: "5-hour: 72 percent left, resets in 3 h". */
export function limitSpeech(limit: { label: string; left: number; resetsAt?: number }, now = Date.now()): string {
  const left = Math.round(limit.left)
  return `${limit.label}: ${left} percent left${limit.resetsAt !== undefined ? `, resets ${resetText(limit.resetsAt, now)}` : ''}`
}

/** Desktop's short age, as the native app words a reading's: "just now", "5m ago", "3h ago", "2d ago", or "on 3 Dec". */
export function agoWords(at: number, now = Date.now()): string {
  if (at <= 0) return 'earlier'
  const minutes = Math.floor((now - at) / MINUTE)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ago`
  if (minutes < 7 * 24 * 60) return `${Math.floor(minutes / (24 * 60))}d ago`
  return `on ${new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short' })}`
}

/** The time until a limit resets, to the nearest minute, hour or day: "21m", "17h", "5d". */
export function spanWords(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / MINUTE))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  return hours < 24 ? `${hours}h` : `${Math.round(minutes / (24 * 60))}d`
}

/** The ink of a share left: red when nearly out, amber when low. */
export function shareTone(left: number): 'low' | 'tight' | 'ok' {
  return left <= 10 ? 'low' : left <= 25 ? 'tight' : 'ok'
}

/** One limit in a line, under "5h" or "Week". */
export interface LimitCell {
  /** The limit as its provider names it, for a screen reader. */
  label: string
  /** The window's short name, when it is not the column's: "Day", "Month", "Budget". */
  window?: string
  /** The whole percent left; undefined once it reset after it was read. */
  left?: number
  resetsAt?: number
}

/** What one account can use of one model, or of everything where its provider does not tell models apart. */
export interface LimitLine {
  card: UsageCard
  model?: string
  short: LimitCell[]
  long: LimitCell[]
}

const UNIT_HOURS: Record<string, number> = { hour: 1, day: 24, dai: 24, week: 168, month: 720 }

/** What a limit's label says: its window ("5-hour limit"), and the model it is for ("Gemini Models · Weekly limit"). */
function readLabel(label: string): { hours?: number; window: string; model?: string } {
  const hoursOf = (text: string) => {
    const [, count, unit] = /\b(?:(\d+)[- ])?(hour|day|dai|week|month)/i.exec(text) ?? []
    // A "Daily limit" is one day; "hour" without a number is not a length.
    if (!unit || (unit.toLowerCase() === 'hour' && !count)) return undefined
    return Number(count ?? 1) * UNIT_HOURS[unit.toLowerCase()]!
  }
  const parts = label.split(' · ')
  const at = Math.max(0, parts.findIndex((part) => hoursOf(part) !== undefined))
  const hours = hoursOf(parts[at]!)
  const model = parts.filter((_, index) => index !== at).join(' · ').replace(/ models$/i, '').replace(/ and /g, '/')
  const window = hours === undefined ? parts[at]!.replace(/ limit$/i, '') : hours === 24 ? 'Day' : hours === 720 ? 'Month' : hours < 24 ? `${hours}h` : `${hours / 24}d`
  return { ...(hours !== undefined ? { hours } : {}), window, ...(model ? { model } : {}) }
}

/** Claude's paid use past the plan: it is no part of the plan's limits, so it never says the account is used up. */
const isExtra = (cell: LimitCell) => cell.window === 'Extra usage'

/** The least left of a line's limits; undefined when each has reset since it was read. */
function leastLeft({ short, long }: LimitLine): number | undefined {
  const known = [...short, ...long].flatMap((cell) => (cell.left === undefined || isExtra(cell) ? [] : cell.left))
  return known.length ? Math.min(...known) : undefined
}

/**
 * A card's lines: one for the limits on everything, one per model with limits of its own. A model with only a week of
 * its own (Claude's Fable) also draws on the account's 5 hours and week: it gets a line, beside those 5 hours, only when
 * its week is the lower one. Otherwise the account's line already says what is left for it.
 */
function linesOf(card: UsageCard, now: number): LimitLine[] {
  const lines = new Map<string | undefined, LimitLine>()
  const lineOf = (model?: string): LimitLine => {
    const line = lines.get(model) ?? { card, ...(model ? { model } : {}), short: [], long: [] }
    lines.set(model, line)
    return line
  }
  for (const { label, left, resetsAt } of card.limits) {
    const { hours, window, model } = readLabel(label)
    const over = resetsAt !== undefined && resetsAt <= now
    const cell = { label, ...(hours === 5 || hours === UNIT_HOURS.week ? {} : { window }), ...(over ? {} : { left: Math.round(left) }), ...(resetsAt !== undefined ? { resetsAt } : {}) }
    // A length the provider does not say goes under Week with its name, but for one that says it rolls.
    lineOf(model)[hours === undefined ? (/^rolling/i.test(window) ? 'short' : 'long') : hours <= 24 ? 'short' : 'long'].push(cell)
  }
  if (card.budgetLeft !== undefined) lineOf().long.push({ label: 'Budget', window: 'Budget', left: Math.round(card.budgetLeft) })
  const account = lines.get(undefined)
  const week = account?.long.find((cell) => !cell.window)
  return [...lines.values()].flatMap((line) => {
    if (!account || line === account || line.short.length) return [line]
    const [own] = line.long
    if (week && line.long.length === 1 && !own!.window && (own!.left ?? 100) >= (week.left ?? 100)) return []
    return [{ ...line, short: account.short }]
  })
}

const LIMIT_GROUPS = ['Ready', 'Low', 'Used up'] as const

/** The group of a share left, by the same steps as its ink. One that reset since it was read has started over. */
const groupOf = (left = 100): (typeof LIMIT_GROUPS)[number] => (shareTone(left) === 'ok' ? 'Ready' : left > 0 ? 'Low' : 'Used up')

/** Every line by what can be used now: the groups that have any, most left first in each, what is not known last. */
export function limitGroups(cards: readonly UsageCard[], now: number): Array<{ title: (typeof LIMIT_GROUPS)[number]; lines: LimitLine[] }> {
  const who = ({ card, model }: LimitLine) => [card.title, card.name, card.apart, model].join('\n')
  const lines = cards.flatMap((card) => linesOf(card, now)).map((line) => ({ line, left: leastLeft(line) }))
  lines.sort((a, b) => (b.left ?? -1) - (a.left ?? -1) || who(a.line).localeCompare(who(b.line)))
  return LIMIT_GROUPS.map((title) => ({ title, lines: lines.filter(({ left }) => groupOf(left) === title).map(({ line }) => line) }))
    .filter((group) => group.lines.length)
}
