// Provider usage across the user's computers, read from the bots each one shares with this phone: the only usage a
// computer tells a phone (its bots' `talk.usage`). Ported from mousse-mobile core/src/home.rs (`usage`, `usage_view`,
// `keep_offline`). A computer's bots on one provider read the same numbers, so each computer gives one reading per
// provider, and the providers sort tightest first.
import { BotUsageRefusedError, type BotTalkUsage, type BotUsageLimit, type ComputerBots } from '../../connection/bots'

/** At most this many bots are read on each computer: each read opens one of its bot chat streams. */
export const USAGE_BOTS_PER_COMPUTER = 6
/** A bot whose computer says nothing within this long is skipped. */
export const USAGE_READ_MS = 12_000

export interface UsageReading {
  nodeId: string
  computer: string
  /** The bot whose chat told it. */
  bot: string
  usage: BotTalkUsage
  /** When this phone got it (its own clock). */
  fetchedAt: number
  /** Its computer is not connected now: the reading is from its last connection. */
  offline?: boolean
}

export interface UsageProvider {
  provider: string
  /** Desktop's name for it ("Claude", "Codex"). */
  name: string
  /** The limit with the least left across computers: the one to watch. */
  tightest?: BotUsageLimit
  /** One per computer, newest reading first. */
  readings: UsageReading[]
}

export interface UsageView {
  /** Tightest first. */
  providers: UsageProvider[]
  /** Connected computers that told nothing (no bots shared, or an older Mousse). */
  silent: string[]
  /** Connected computers whose bots' computer is still reading the provider: Refresh reads them again. */
  pending: string[]
  readAt: number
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

export function providerName(id: string): string {
  return NAMES[id] ?? (id ? id[0]!.toUpperCase() + id.slice(1) : id)
}

export function usageView(readings: readonly UsageReading[], asked: ReadonlyMap<string, string>, now: number): UsageView {
  const told = new Set<string>()
  const pendingIds = new Set<string>()
  const byProvider = new Map<string, UsageReading[]>()
  for (const reading of readings) {
    const { usage } = reading
    if (usage.state === 'reading' && !usage.provider) pendingIds.add(reading.nodeId)
    if (usage.state === 'no_model' || !usage.provider) continue
    told.add(reading.nodeId)
    const list = byProvider.get(usage.provider) ?? []
    byProvider.set(usage.provider, list)
    const at = list.findIndex((known) => known.nodeId === reading.nodeId)
    if (at < 0) list.push(reading)
    else {
      const known = list[at]!.usage
      const before = known.readAt ?? 0
      const after = usage.readAt ?? 0
      // The newer reading wins; on a tie, the one with limits.
      if (before < after || (before === after && !known.limits.length && usage.limits.length)) list[at] = reading
    }
  }
  const left = (provider: UsageProvider) => provider.tightest?.left ?? Number.MAX_VALUE
  const providers = [...byProvider].map(([provider, list]): UsageProvider => {
    const sorted = [...list].sort((a, b) => (b.usage.readAt ?? 0) - (a.usage.readAt ?? 0))
    const tightest = sorted.flatMap((reading) => reading.usage.limits).reduce<BotUsageLimit | undefined>(
      (least, limit) => (!least || limit.left < least.left ? limit : least), undefined)
    return { provider, name: providerName(provider), ...(tightest ? { tightest } : {}), readings: sorted }
  }).sort((a, b) => left(a) - left(b) || a.name.localeCompare(b.name))
  const silent = [...asked].filter(([nodeId]) => !told.has(nodeId) && !pendingIds.has(nodeId)).map(([, name]) => name).sort()
  const pending = [...asked].filter(([nodeId]) => !told.has(nodeId) && pendingIds.has(nodeId)).map(([, name]) => name).sort()
  return { providers, silent, pending, readAt: now }
}

/** A computer of this phone as the Usage tab sees it. */
export interface UsageComputer {
  nodeId: string
  name: string
  /** Set while it is connected: this session's identity and its bots API. */
  session?: { key: string; api: ComputerBots }
  /** The bots it shares with this phone now; read only while connected. */
  bots: ReadonlyArray<{ id: string; name: string }>
}

/** A reading newer than this is not read again unless Refresh asks; well inside the desktop's ~10 min stream idle time. */
export const USAGE_FRESH_MS = 60_000

interface Kept extends UsageReading { botId: string; session: string }

const REFUSED = Symbol('refused')

const withDeadline = <T,>(promise: Promise<T>, ms: number): Promise<T | undefined | typeof REFUSED> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms)
    promise.then(
      (value) => { clearTimeout(timer); resolve(value) },
      (error) => { clearTimeout(timer); resolve(error instanceof BotUsageRefusedError ? REFUSED : undefined) },
    )
  })

/**
 * The readings of every computer, kept while the app runs. Each computer is read through a stable set of at most
 * `USAGE_BOTS_PER_COMPUTER` bots: the desktop lets a device hold 8 bot streams and the same bot reuses its stream, so a
 * Refresh never churns through other bots. A fresh reading is not read again. An offline computer keeps its readings,
 * shown with their age; a computer that is removed, stops sharing bots with this phone, or refuses a bot loses them.
 */
export class UsageStore {
  private readonly candidates = new Map<string, string[]>()
  private readonly kept = new Map<string, Map<string, Kept>>()

  constructor(private readonly deadlineMs = USAGE_READ_MS) {}

  /** The bots a computer is read through: the ones read before while still shared, topped up in list order. */
  private pick(computer: UsageComputer): string[] {
    const shared = computer.bots.map((bot) => bot.id)
    const ids = (this.candidates.get(computer.nodeId) ?? []).filter((id) => shared.includes(id))
    for (const id of shared) if (ids.length < USAGE_BOTS_PER_COMPUTER && !ids.includes(id)) ids.push(id)
    this.candidates.set(computer.nodeId, ids)
    return ids
  }

  async read(computers: readonly UsageComputer[], options: { force?: boolean; now?: () => number } = {}): Promise<UsageView> {
    const now = options.now ?? Date.now
    const known = new Set(computers.map((computer) => computer.nodeId))
    for (const nodeId of [...this.candidates.keys()]) if (!known.has(nodeId)) { this.kept.delete(nodeId); this.candidates.delete(nodeId) }
    const stopped: string[] = []
    const reads: Array<Promise<void>> = []
    for (const computer of computers) {
      const session = computer.session
      if (!session) continue
      const kept = this.kept.get(computer.nodeId) ?? new Map<string, Kept>()
      this.kept.set(computer.nodeId, kept)
      const ids = this.pick(computer)
      for (const id of kept.keys()) if (!ids.includes(id)) kept.delete(id)
      if (!ids.length) { stopped.push(computer.name); continue }
      const read = session.api.talkUsage?.bind(session.api)
      if (!read) continue
      for (const id of ids) {
        const before = kept.get(id)
        const fresh = before?.session === session.key && before.usage.state !== 'reading' && now() - before.fetchedAt < USAGE_FRESH_MS
        if (fresh && !options.force) continue
        const bot = computer.bots.find((row) => row.id === id)?.name ?? id
        reads.push(withDeadline(read(id), this.deadlineMs).then((usage) => {
          if (usage === REFUSED) kept.delete(id)
          else if (usage) kept.set(id, { nodeId: computer.nodeId, computer: computer.name, bot, botId: id, usage, fetchedAt: now(), session: session.key })
          // Nothing within the deadline: an earlier reading stays, shown with its age.
        }))
      }
    }
    await Promise.all(reads)
    const online = new Set(computers.filter((computer) => computer.session).map((computer) => computer.nodeId))
    const readings = [...this.kept.values()].flatMap((map) => [...map.values()]).map((reading): UsageReading => ({
      nodeId: reading.nodeId, computer: reading.computer, bot: reading.bot, usage: reading.usage, fetchedAt: reading.fetchedAt,
      ...(online.has(reading.nodeId) ? {} : { offline: true }),
    }))
    const asked = new Map(computers.filter((computer) => computer.session).map((computer) => [computer.nodeId, computer.name]))
    const view = usageView(readings, asked, now())
    return { ...view, silent: [...new Set([...view.silent, ...stopped])].sort() }
  }
}

/** "just now", "4 min ago", "2 h ago", "3 d ago". */
export function ageText(at: number, now = Date.now()): string {
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`
  return `${Math.floor(minutes / (24 * 60))} d ago`
}

/** "in 3 h 20 min", "in 12 min", or "Tue 09:00" past a day. */
export function resetText(at: number, now = Date.now()): string {
  const minutes = Math.round((at - now) / 60_000)
  if (minutes <= 0) return 'now'
  if (minutes < 60) return `in ${minutes} min`
  if (minutes < 24 * 60) return `in ${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`
  const date = new Date(at)
  return `${date.toLocaleDateString([], { weekday: 'short' })} ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
}

/** What a screen reader says of a limit: "5-hour: 72 percent left, resets in 3 h". */
export function limitSpeech(limit: BotUsageLimit, now = Date.now()): string {
  const left = Math.round(limit.left)
  return `${limit.label}: ${left} percent left${limit.resetsAt !== undefined ? `, resets ${resetText(limit.resetsAt, now)}` : ''}`
}

/** Desktop's short age, as the native app words a reading's: "just now", "5m ago", "3h ago", "2d ago", or "on 3 Dec". */
export function agoWords(at: number, now = Date.now()): string {
  if (at <= 0) return 'earlier'
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ago`
  if (minutes < 7 * 24 * 60) return `${Math.floor(minutes / (24 * 60))}d ago`
  return `on ${new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short' })}`
}

/** When a limit resets, as the native app words it: "in 40m", "in 3h 20m" (minutes only under 6 h), or "Mon 09:00". */
export function untilWords(at: number, now = Date.now()): string {
  const minutes = Math.floor((at - now) / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `in ${minutes}m`
  if (minutes < 24 * 60) {
    const rest = minutes % 60
    return `in ${Math.floor(minutes / 60)}h${rest >= 5 && minutes < 6 * 60 ? ` ${rest}m` : ''}`
  }
  const date = new Date(at)
  return `${date.toLocaleDateString([], { weekday: 'short' })} ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}`
}

/** The ink of a share left: red when nearly out, amber when low. */
export function shareTone(left: number): 'low' | 'tight' | 'ok' {
  return left <= 10 ? 'low' : left <= 25 ? 'tight' : 'ok'
}

/** What a reading says when it has no numbers to show. */
export function stateWords(state: BotTalkUsage['state']): string {
  switch (state) {
    case 'reading': return 'Reading…'
    case 'no_info': return 'This provider reports no limits.'
    case 'read_failed': return 'Couldn’t read it last time.'
    default: return 'Nothing to show.'
  }
}
