// Provider limits across the user's computers, by account. Each connected computer is read from itself
// (`usage.limits`, src/connection/usageLimits.ts), with or without bots; a computer from before that method is read
// through the bots it shares with this phone (`talk.usage`), as before. The same account read on several computers is
// one card: its newest reading counts, never a sum, and every computer that read it is named once. Accounts are told
// apart only by the key a computer derives from the provider's own account (its email and organization); a reading that
// names no account is never merged with another, whatever its numbers.
import { BotUsageRefusedError, type BotTalkUsage, type ComputerBots } from '../../connection/bots'
import { UsageLimitsRefusedError, type DeviceAccount, type DeviceLimit, type DeviceProviderState, type DeviceUsage, type UsageLimitsApi } from '../../connection/usageLimits'

/** At most this many bots are read on each computer: each read opens one of its bot chat streams. */
export const USAGE_BOTS_PER_COMPUTER = 6
/** A computer (or a bot) that says nothing within this long is skipped. */
export const USAGE_READ_MS = 12_000
/** A reading newer than this is not read again unless Refresh asks; well inside the desktop's ~10 min stream idle time. */
export const USAGE_FRESH_MS = 60_000
/** A reading older than this says so: the computer has not read the provider for a while. */
export const USAGE_STALE_MS = 60 * 60_000

/** A bot's reading of a computer, as its chat stream tells it. */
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

/** One provider account as one computer read it, from the computer itself or one of its bots. */
export interface LimitSource {
  nodeId: string
  computer: string
  /** The bot whose chat told it; absent when the computer told it itself. */
  via?: string
  /** The provider on that computer (its Usage page's id, or a bot's provider). */
  slot: string
  /** The provider's kind, for its logo and name. */
  provider: string
  /** What the computer calls it. */
  label?: string
  state: DeviceProviderState | 'no_model'
  account: DeviceAccount
  budgetLeft?: number
  /** When the computer read it, on this phone's clock where known. */
  readAt?: number
  /** When this phone got it. */
  fetchedAt: number
  offline?: boolean
}

/** A computer that read an account, as its card lists it. */
export interface UsageDevice {
  nodeId: string
  name: string
  /** The bot it was read through, for a computer read through its bots. */
  via?: string
  readAt?: number
  offline?: boolean
  /** It could not read the account the last time. */
  failed?: boolean
}

/** A card's limit: from the newest reading, or (`readAt`) from an older one that told a window the newest did not. */
export interface CardLimit extends DeviceLimit {
  /** When the older reading it comes from was made. */
  readAt?: number
}

/** One provider account across the computers that read it. */
export interface UsageCard {
  id: string
  provider: string
  /** The provider's name ("Claude", "ChatGPT"). */
  name: string
  email?: string
  organization?: string
  plan?: string
  /**
   * Every window any computer read of the account, each from the newest reading that has it (by its id, else its name):
   * one computer may read a pool or window another does not. Never added up across computers.
   */
  limits: CardLimit[]
  budgetLeft?: number
  /** The limit with the least left: the one to watch. */
  tightest?: DeviceLimit
  /** When the reading shown was made. */
  readAt?: number
  /** The reading shown is older than `USAGE_STALE_MS`, or its computer is offline. */
  stale?: boolean
  offline?: boolean
  /** Each computer once, newest reading first. */
  devices: UsageDevice[]
}

/** A provider that has no numbers to show on a computer. */
export interface UsageQuiet {
  name: string
  computers: string[]
}

export interface UsageView {
  /** Tightest first. */
  cards: UsageCard[]
  /** Providers that report no limits, or are signed out, where they are. */
  noLimits: UsageQuiet[]
  /** Providers whose last read failed, with no numbers before it. */
  failed: UsageQuiet[]
  /** Connected computers that told nothing (no providers, no bots shared and an older Mousse, or a refusal). */
  silent: string[]
  /** Connected computers still reading a provider: Refresh reads them again. */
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

export function providerName(id: string, label?: string): string {
  // Only the table's own entries: a provider id a computer sends is never looked up on the object's prototype.
  return (Object.hasOwn(NAMES, id) ? NAMES[id] : undefined) ?? label ?? (id ? id[0]!.toUpperCase() + id.slice(1) : id)
}

export const leastOf = (limits: readonly DeviceLimit[]) =>
  limits.reduce<DeviceLimit | undefined>((least, limit) => (!least || limit.left < least.left ? limit : least), undefined)
const hasNumbers = (source: LimitSource) => source.account.limits.length > 0 || source.budgetLeft !== undefined
const when = (source: LimitSource) => source.readAt ?? source.fetchedAt

/**
 * The account's windows across its readings, newest first: each window once, from the newest reading that has it, in
 * the order that reading lists them; a window only an older reading has follows, dated.
 */
function mergedLimits(sorted: readonly LimitSource[], newest: number): CardLimit[] {
  const seen = new Set<string>()
  const limits: CardLimit[] = []
  for (const source of sorted) {
    for (const limit of source.account.limits) {
      const window = limit.id ? `id:${limit.id}` : `label:${limit.label.toLowerCase()}`
      if (seen.has(window)) continue
      seen.add(window)
      limits.push(when(source) < newest ? { ...limit, readAt: when(source) } : limit)
    }
  }
  return limits
}

/** A bot's reading as a source: it names no account, so it stands alone. */
export function botSource(reading: UsageReading): LimitSource | undefined {
  const { usage } = reading
  if (!usage.provider) return undefined
  return {
    nodeId: reading.nodeId, computer: reading.computer, via: reading.bot, slot: usage.provider, provider: usage.provider,
    state: usage.state,
    account: { limits: usage.limits.map((limit) => ({ ...limit })), ...(usage.state === 'read_failed' ? { problem: 'read_failed' as const } : {}) },
    ...(usage.budgetLeft !== undefined ? { budgetLeft: usage.budgetLeft } : {}),
    ...(usage.readAt !== undefined ? { readAt: usage.readAt } : {}),
    fetchedAt: reading.fetchedAt, ...(reading.offline ? { offline: true } : {}),
  }
}

/** A computer's own reading as sources: one per account of each provider (or one per provider with none). */
export function deviceSources(nodeId: string, computer: string, usage: DeviceUsage, fetchedAt: number, offline?: boolean): LimitSource[] {
  // The entry's place is part of its slot: a reply that repeats an id never puts two entries' accounts together.
  return usage.providers.flatMap((provider, place) => {
    const accounts = provider.accounts.length ? provider.accounts : [{ limits: [] }]
    return accounts.map((account, index): LimitSource => ({
      nodeId, computer, slot: `${place}:${provider.id}#${index}`, provider: provider.provider, label: provider.label,
      state: account.problem === 'signed_out' ? 'signed_out' : provider.state,
      account,
      ...(provider.budgetLeft !== undefined && index === 0 ? { budgetLeft: provider.budgetLeft } : {}),
      ...(provider.readAt !== undefined ? { readAt: provider.readAt } : {}),
      fetchedAt, ...(offline ? { offline: true } : {}),
    }))
  })
}

/**
 * The cards: one per account. Sources with the same key (the same provider account, as each computer derived it) are
 * one card; any other is its own, per computer and provider. The newest reading with numbers is shown as it is, and
 * every computer is listed once, with its own newest reading.
 */
export function usageView(sources: readonly LimitSource[], asked: ReadonlyMap<string, string>, now: number): UsageView {
  const groups = new Map<string, LimitSource[]>()
  const told = new Set<string>()
  const pendingIds = new Set<string>()
  const noLimits = new Map<string, Set<string>>()
  const failed = new Map<string, Set<string>>()
  const note = (map: Map<string, Set<string>>, source: LimitSource) => {
    const name = providerName(source.provider, source.label)
    map.set(name, (map.get(name) ?? new Set()).add(source.computer))
  }
  for (const source of sources) {
    if (source.state === 'no_model') continue
    if (!hasNumbers(source)) {
      if (source.state === 'reading') { pendingIds.add(source.nodeId); continue }
      told.add(source.nodeId)
      if (source.state === 'no_info' || source.state === 'signed_out') { note(noLimits, source); continue }
      if (!source.account.key) { note(failed, source); continue }
    }
    told.add(source.nodeId)
    // A key is trusted only with the identity it came with: the same key naming another email or organization (a
    // conflict a computer should never send) stays its own account.
    const { key, email, organization } = source.account
    // Each field on its own (JSON keeps them apart), so a separator inside one can never make two identities equal.
    const id = key
      ? JSON.stringify(['key', source.provider, key, email?.toLowerCase() ?? '', organization?.toLowerCase() ?? ''])
      : JSON.stringify(['own', source.nodeId, source.via ? 'bot' : 'own', source.slot])
    groups.set(id, [...(groups.get(id) ?? []), source])
  }
  const cards = [...groups].flatMap(([id, list]): UsageCard[] => {
    // Newest first; on a tie, the one with numbers, then one still connected.
    const sorted = [...list].sort((a, b) => when(b) - when(a) || Number(hasNumbers(b)) - Number(hasNumbers(a)) || Number(!b.offline) - Number(!a.offline))
    const shown = sorted.find(hasNumbers)
    if (!shown) {
      for (const source of sorted) note(failed, source)
      return []
    }
    const devices = new Map<string, UsageDevice>()
    for (const source of sorted) {
      if (devices.has(source.nodeId)) continue
      devices.set(source.nodeId, {
        nodeId: source.nodeId, name: source.computer, ...(source.via ? { via: source.via } : {}),
        ...(source.readAt !== undefined || source.via ? { readAt: when(source) } : { readAt: source.fetchedAt }),
        ...(source.offline ? { offline: true } : {}), ...(!hasNumbers(source) ? { failed: true } : {}),
      })
    }
    // The account as the newest reading that names it says.
    const named = sorted.find((source) => source.account.email) ?? shown
    const plan = sorted.find((source) => source.account.plan)?.account.plan
    const limits = mergedLimits(sorted, when(shown))
    const tightest = leastOf(limits.filter((limit) => limit.resetsAt === undefined || limit.resetsAt > now))
    const readAt = when(shown)
    const stale = now - readAt > USAGE_STALE_MS || !!shown.offline
    return [{
      id, provider: shown.provider, name: providerName(shown.provider, shown.label),
      ...(named.account.email ? { email: named.account.email } : {}),
      ...(named.account.organization ? { organization: named.account.organization } : {}),
      ...(plan ? { plan } : {}),
      limits,
      ...(shown.budgetLeft !== undefined ? { budgetLeft: shown.budgetLeft } : {}),
      ...(tightest ? { tightest } : {}),
      readAt,
      ...(stale ? { stale: true } : {}),
      ...(shown.offline ? { offline: true } : {}),
      devices: [...devices.values()],
    }]
  })
  const left = (card: UsageCard) => card.tightest?.left ?? card.budgetLeft ?? Number.MAX_VALUE
  cards.sort((a, b) => left(a) - left(b) || a.name.localeCompare(b.name) || (a.email ?? '￿').localeCompare(b.email ?? '￿'))
  const quiet = (map: Map<string, Set<string>>): UsageQuiet[] =>
    [...map].map(([name, computers]) => ({ name, computers: [...computers].sort() })).sort((a, b) => a.name.localeCompare(b.name))
  const silent = [...asked].filter(([nodeId]) => !told.has(nodeId) && !pendingIds.has(nodeId)).map(([, name]) => name).sort()
  const pending = [...asked].filter(([nodeId]) => pendingIds.has(nodeId) && !told.has(nodeId)).map(([, name]) => name).sort()
  return { cards, noLimits: quiet(noLimits), failed: quiet(failed), silent, pending, readAt: now }
}

/** A computer of this phone as the Usage tab sees it. */
export interface UsageComputer {
  nodeId: string
  name: string
  /** Set while it is connected: this session's identity, its limits and its bots API. */
  session?: { key: string; limits?: UsageLimitsApi; api?: ComputerBots }
  /** The bots it shares with this phone now; read only while connected and without `usage.limits`. */
  bots: ReadonlyArray<{ id: string; name: string }>
  /**
   * Its link is down for real (the computer is offline, or reconnecting failed past the quiet window): its readings say
   * so. Without a session and without this, the link is reconnecting quietly: its readings show as they were.
   */
  away?: boolean
}

interface KeptBot extends UsageReading { botId: string; session: string }
interface KeptDevice { usage: DeviceUsage; fetchedAt: number; session: string }
interface KeptComputer {
  name: string
  /** Its own reading: while there is one, its bots are not read. */
  device?: KeptDevice
  bots: Map<string, KeptBot>
}

const REFUSED = Symbol('refused')
const LATE = Symbol('late')

const withDeadline = <T,>(promise: Promise<T>, ms: number): Promise<T | typeof LATE | typeof REFUSED> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(LATE), ms)
    promise.then(
      (value) => { clearTimeout(timer); resolve(value) },
      (error) => { clearTimeout(timer); resolve(error instanceof BotUsageRefusedError || error instanceof UsageLimitsRefusedError ? REFUSED : LATE) },
    )
  })

/**
 * The readings of every computer, kept in memory while the app runs (never saved). A connected computer is read from
 * itself; one that does not offer that, or refuses it, through a stable set of at most `USAGE_BOTS_PER_COMPUTER` bots.
 * A fresh reading is not read again unless Refresh asks. An offline computer keeps its readings, shown with their age;
 * a computer that is removed loses them, and one that refuses or stops sharing loses what it refused.
 */
export class UsageStore {
  private readonly candidates = new Map<string, string[]>()
  private readonly kept = new Map<string, KeptComputer>()
  /** The latest read of each computer: an older one that answers later never changes what a newer one kept. */
  private readonly reads = new Map<string, number>()
  private readonly listeners = new Set<() => void>()

  constructor(private readonly deadlineMs = USAGE_READ_MS) {}

  /** The bots a computer is read through: the ones read before while still shared, topped up in list order. */
  private pick(computer: UsageComputer): string[] {
    const shared = computer.bots.map((bot) => bot.id)
    const ids = (this.candidates.get(computer.nodeId) ?? []).filter((id) => shared.includes(id))
    for (const id of shared) if (ids.length < USAGE_BOTS_PER_COMPUTER && !ids.includes(id)) ids.push(id)
    this.candidates.set(computer.nodeId, ids)
    return ids
  }

  /** Called when something kept changes outside a read's own answer: a refusal, which shows at once. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener()
  }

  /**
   * A new request to a computer. Only a request takes a turn, never a read answered from what is kept, so an older
   * request that answers after a newer one changes nothing the newer one kept.
   */
  private begin(nodeId: string, kept: KeptComputer): () => boolean {
    const token = (this.reads.get(nodeId) ?? 0) + 1
    this.reads.set(nodeId, token)
    return () => this.reads.get(nodeId) === token && this.kept.get(nodeId) === kept
  }

  /**
   * A refusal that comes after the deadline still takes away the reading it refused, unless a newer answer replaced
   * it meanwhile (`drop` checks), then says so and runs `after`.
   */
  private onLateRefusal(promise: Promise<unknown>, drop: () => boolean, after?: () => Promise<unknown>): void {
    promise.catch((error) => {
      if (!(error instanceof BotUsageRefusedError || error instanceof UsageLimitsRefusedError) || !drop()) return
      this.emit()
      void after?.().then(() => this.emit())
    })
  }

  /** Reads the computer itself. True when it told its limits (or its earlier reading stands); false: read its bots. */
  private async readDevice(computer: UsageComputer, kept: KeptComputer, force: boolean, now: () => number, begin: () => () => boolean): Promise<boolean> {
    const session = computer.session!
    const before = kept.device
    const reading = before?.usage.providers.some((provider) => provider.state === 'reading')
    if (!force && before?.session === session.key && !reading && now() - before.fetchedAt < USAGE_FRESH_MS) return true
    const current = begin()
    const asked = session.limits!.read()
    const usage = await withDeadline(asked, this.deadlineMs)
    const { nodeId } = computer
    // The reading a refusal refused is still the one kept: it goes, whichever request is newest.
    const withdraw = () => (before !== undefined && this.kept.get(nodeId) === kept && kept.device === before ? (delete kept.device, true) : false)
    if (usage === REFUSED) {
      // Refused: off the screen now, not when every other computer has answered.
      if (current() ? (delete kept.device, before !== undefined) : withdraw()) this.emit()
      return !current()
    }
    if (usage === LATE) {
      // Its bots may still tell what the computer refused, unless a newer request now speaks for the computer.
      this.onLateRefusal(asked, withdraw, () => (current() ? Promise.all(this.readBots(computer, kept, false, now, current)) : Promise.resolve()))
      // What is kept now, not before: an overlapping refusal may have withdrawn it meanwhile.
      return current() ? !!kept.device : true
    }
    // A newer request to this computer started meanwhile: what it keeps stands.
    if (!current()) return true
    if (usage === undefined) {
      delete kept.device
      return false
    }
    kept.device = { usage, fetchedAt: now(), session: session.key }
    kept.bots.clear()
    return true
  }

  private readBots(computer: UsageComputer, kept: KeptComputer, force: boolean, now: () => number, started?: () => boolean): Array<Promise<void>> {
    const session = computer.session!
    const ids = this.pick(computer)
    for (const id of kept.bots.keys()) if (!ids.includes(id)) kept.bots.delete(id)
    const read = session.api?.talkUsage?.bind(session.api)
    if (!read) return []
    let current = started
    return ids.flatMap((id) => {
      const before = kept.bots.get(id)
      const fresh = before?.session === session.key && before.usage.state !== 'reading' && now() - before.fetchedAt < USAGE_FRESH_MS
      if (fresh && !force) return []
      const live = (current ??= this.begin(computer.nodeId, kept))
      const bot = computer.bots.find((row) => row.id === id)?.name ?? id
      const asked = read(id)
      // The reading a refusal refused is still the one kept: it goes, whichever request is newest.
      const withdraw = () => (before !== undefined && this.kept.get(computer.nodeId) === kept && kept.bots.get(id) === before ? kept.bots.delete(id) : false)
      return [withDeadline(asked, this.deadlineMs).then((usage) => {
        if (usage === LATE) this.onLateRefusal(asked, withdraw)
        else if (usage === REFUSED) {
          if (live() ? kept.bots.delete(id) : withdraw()) this.emit()
        } else if (usage && live()) kept.bots.set(id, { nodeId: computer.nodeId, computer: computer.name, bot, botId: id, usage, fetchedAt: now(), session: session.key })
        // Nothing within the deadline: an earlier reading stays, shown with its age.
      })]
    })
  }

  /** Forgets every computer no longer among `computers` (removed, or this phone unpaired from it). */
  private prune(computers: readonly UsageComputer[]): void {
    const known = new Set(computers.map((computer) => computer.nodeId))
    for (const nodeId of [...this.kept.keys()]) if (!known.has(nodeId)) this.kept.delete(nodeId)
    for (const nodeId of [...this.candidates.keys()]) if (!known.has(nodeId)) this.candidates.delete(nodeId)
    for (const nodeId of [...this.reads.keys()]) if (!known.has(nodeId)) this.reads.delete(nodeId)
    // A connected computer's bots that it no longer shares take their readings with them at once (an offline one's
    // list is not known, so its readings stay).
    for (const computer of computers) {
      const kept = computer.session ? this.kept.get(computer.nodeId) : undefined
      if (!kept) continue
      const shared = new Set(computer.bots.map((bot) => bot.id))
      for (const id of [...kept.bots.keys()]) if (!shared.has(id)) kept.bots.delete(id)
    }
  }

  /**
   * The view of what is kept now, without reading: what the tab shows at once while it reads again. A computer that is
   * gone is forgotten first, so nothing it told shows. Undefined before anything was read.
   */
  peek(computers: readonly UsageComputer[], now = Date.now()): UsageView | undefined {
    this.prune(computers)
    return this.kept.size ? this.view(computers, now) : undefined
  }

  async read(computers: readonly UsageComputer[], options: { force?: boolean; now?: () => number } = {}): Promise<UsageView> {
    const now = options.now ?? Date.now
    const force = options.force === true
    this.prune(computers)
    await Promise.all(computers.map(async (computer) => {
      if (!computer.session) return
      const kept: KeptComputer = this.kept.get(computer.nodeId) ?? { name: computer.name, bots: new Map() }
      kept.name = computer.name
      this.kept.set(computer.nodeId, kept)
      // Set once this read sends a request; still the newest request to the computer while it holds.
      let current: (() => boolean) | undefined
      const begin = () => (current = this.begin(computer.nodeId, kept))
      // A computer without `usage.limits` is read through its bots at once.
      if (computer.session.limits && await this.readDevice(computer, kept, force, now, begin)) return
      if (current && !current()) return
      if (!computer.session.limits) delete kept.device
      await Promise.all(this.readBots(computer, kept, force, now, current))
    }))
    return this.view(computers, now())
  }

  private view(computers: readonly UsageComputer[], now: number): UsageView {
    // Offline only when the link is down for real; a quiet reconnect shows the readings as they were.
    const online = new Set(computers.filter((computer) => computer.session || !computer.away).map((computer) => computer.nodeId))
    const names = new Map(computers.map((computer) => [computer.nodeId, computer.name]))
    const sources = [...this.kept].flatMap(([nodeId, kept]) => {
      const offline = !online.has(nodeId)
      const name = names.get(nodeId) ?? kept.name
      if (kept.device) return deviceSources(nodeId, name, kept.device.usage, kept.device.fetchedAt, offline)
      // One reading per provider of a computer's bots: the newest, and on a tie the one with numbers.
      const byProvider = new Map<string, LimitSource>()
      for (const bot of kept.bots.values()) {
        const source = botSource({ nodeId, computer: name, bot: bot.bot, usage: bot.usage, fetchedAt: bot.fetchedAt, ...(offline ? { offline: true } : {}) })
        if (!source) {
          if (bot.usage.state === 'reading') byProvider.set(`reading:${bot.botId}`, { nodeId, computer: name, slot: '', provider: '', state: 'reading', account: { limits: [] }, fetchedAt: bot.fetchedAt })
          continue
        }
        const known = byProvider.get(source.provider)
        if (!known || (known.readAt ?? 0) < (source.readAt ?? 0) || ((known.readAt ?? 0) === (source.readAt ?? 0) && !hasNumbers(known) && hasNumbers(source))) byProvider.set(source.provider, source)
      }
      return [...byProvider.values()]
    })
    const asked = new Map(computers.filter((computer) => computer.session).map((computer) => [computer.nodeId, computer.name]))
    return usageView(sources, asked, now)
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
export function limitSpeech(limit: { label: string; left: number; resetsAt?: number }, now = Date.now()): string {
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
export function stateWords(state: BotTalkUsage['state'] | DeviceProviderState): string {
  switch (state) {
    case 'reading': return 'Reading…'
    case 'no_info': return 'This provider reports no limits.'
    case 'read_failed': return 'Couldn’t read it last time.'
    case 'signed_out': return 'Signed out.'
    default: return 'Nothing to show.'
  }
}
