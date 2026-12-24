// The parts of a bot's page (BotPage.tsx) ported from mousse/src/renderer/components/bots/BotAboutPanel.tsx: its
// face, name and doing line with quick Rename / Change look, Context & cache, Usage left, Can use with per-permission
// switches (#1140, #1637), Automations, Reminders with wake labels and the Memory row; and the reads they show.
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  isBotsUnsupported,
  type BotContextSummary,
  type BotDetail,
  type BotMemoryItem,
  type BotModelsRead,
  type BotTalkUsage,
  type BotPermissionItem,
  type BotReminderItem,
  type BotRunItem,
  type BotTurnUsageSummary,
  type ComputerBots,
  type ListBot,
} from '../../connection/bots'
import {
  Activity,
  ArrowTurnForward,
  Automations,
  Bell,
  Brain,
  BrowserTab,
  ChevronRight,
  CircleCheck,
  CircleGauge,
  CircleMinus,
  CircleX,
  Clock,
  Coins,
  Cpu,
  FileText,
  Folder,
  FolderSearch,
  GitPullRequest,
  Globe,
  Image as ImageIcon,
  Lock,
  MessagesSquare,
  Monitor,
  Palette,
  Pause,
  Pencil,
  Play,
  Plug,
  Search,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  X,
  Zap,
  type IconComponent,
} from '../components/icons'
import { Button, Spinner } from '../components/primitives'
import { BotFace } from './face/BotFace'
import { BotSandboxRow } from './BotSandboxSettings'
import { permissionHasDetail, permissionSummary } from './permissionText'
import { putBotDetail } from './botDetailStore'
import { reminderTitle } from './reminderText'
import { Sheet } from '../components/Sheet'
import { useBotPose } from './BotHeader'
import { memorySplitText } from './BotMemorySheet'
import { threadAge } from '../sidebar/model'
import { UsageLimits } from '../usage/UsageBars'
import { providerName } from '../usage/usage'
import type { BotHeaderStatusKind } from './botChatShape'
import { pausedText } from './botChatShape'

/** "Mon 09:00" for a run's next time; today's runs show the time alone. */
export function nextRunText(at: string, now = new Date()): string {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return ''
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return date.toDateString() === now.toDateString() ? time : `${date.toLocaleDateString([], { weekday: 'short' })} ${time}`
}

/** When a reminder fires: like a run's next time within the week, else "14 Nov 09:00". */
export function reminderWhenText(at: string, now = new Date()): string {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return ''
  if (date.getTime() - now.getTime() < 6 * 24 * 60 * 60_000) return nextRunText(at, now)
  return `${date.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
}

/** A reminder's line in About → Reminders, including wake descriptions. */
export function reminderWhenLine(reminder: BotReminderItem, now = new Date()): string {
  if (reminder.wake) return `Follows up ${reminder.wake}`
  return `${reminder.work ? 'Starts' : reminder.wake === '' ? 'Follows up' : 'Reminds'}: ${reminderWhenText(reminder.dueAt, now)}`
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const errorText = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong.')

function tokensText(tokens: number): string {
  if (tokens < 1000) return String(Math.round(tokens))
  if (tokens < 1_000_000) return `${tokens < 10_000 ? (tokens / 1000).toFixed(1).replace(/\.0$/, '') : Math.round(tokens / 1000)}k`
  return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
}

function shortDuration(ms: number): string {
  const sec = Math.max(1, Math.round(ms / 1000))
  if (sec < 60) return `${sec}s`
  const min = Math.round(sec / 60)
  if (min < 60) return `${min}m`
  const hrs = Math.round(min / 60)
  if (hrs < 48) return `${hrs}h`
  return `${Math.round(hrs / 24)}d`
}

function scheduleText(label: string): string {
  return capital(label.replace(' · ', ' at '))
}

function agoText(at: string, now: number): string {
  const ms = now - Date.parse(at)
  if (!Number.isFinite(ms)) return ''
  if (ms < 60_000) return 'just now'
  if (ms >= 24 * 3_600_000 && ms < 48 * 3_600_000) return 'yesterday'
  return `${shortDuration(ms)} ago`
}

/** A permission's own icon, matching desktop BotAboutPanel.permissionIcon. */
export function permissionIcon(item: Pick<BotPermissionItem, 'title'>): IconComponent {
  const title = item.title.toLowerCase()
  if (/github|pull request/.test(title)) return GitPullRequest
  if (/^use your .+ tools|^use .+'s new tools|mcp servers/.test(title)) return Plug
  if (/search the web/.test(title)) return Search
  if (/web pages/.test(title)) return Globe
  if (/browser/.test(title)) return BrowserTab
  if (/the computer/.test(title)) return Monitor
  if (/run commands/.test(title)) return Terminal
  if (/threads/.test(title)) return MessagesSquare
  if (/search in files|look through folders/.test(title)) return FolderSearch
  if (/edit files|create files/.test(title)) return Pencil
  if (/files|folder/.test(title)) return title.includes('folder') ? Folder : FileText
  if (/memory/.test(title)) return Brain
  if (/spend/.test(title)) return Coins
  if (/steps|per run|keep working|each run/.test(title)) return Activity
  if (/schedule|automation/.test(title)) return Clock
  if (/secret/.test(title)) return Lock
  if (/quick action/.test(title)) return Zap
  if (/looks/.test(title)) return Palette
  if (/profiler/.test(title)) return CircleGauge
  if (/skill/.test(title)) return Sparkles
  if (/model|thinks/.test(title)) return Cpu
  return ShieldCheck
}

function doingText(bot: ListBot, now: number): string {
  if (bot.state === 'paused') return pausedText(bot)
  const work = bot.work?.find((item) => item.status === 'running') ?? bot.work?.[0]
  if (work) return capital(work.title)
  if (bot.chat) return bot.chat.offline ? 'Waiting for the internet' : 'Writing a reply'
  if (bot.error) return bot.stateText || 'Stuck'
  if (bot.needsOwner) return bot.stateText || 'Waiting for you'
  return bot.last ? `Free · last message ${threadAge(Date.parse(bot.last.at), now)}` : 'Free'
}

function permissionsSummary(detail: BotDetail | undefined): string | undefined {
  if (!detail) return undefined
  const off = detail.permissions.filter((item) => item.enabled === false || (item.mark && !item.asksFirst) || item.gone).length
  const on = detail.permissions.length - off
  if (!detail.permissions.length) return 'Asks when it needs something'
  return off ? `${on} on · ${off} off` : `${on} on`
}

interface CacheWords { text: string; tone: 'ok' | 'warn' | 'quiet'; line: string }

function cacheWords(context: BotContextSummary | undefined, now: number): CacheWords | null {
  if (!context) return null
  const age = Math.max(0, now - context.lastRequestAt)
  const size = context.used ? `${tokensText(context.used)} ` : ''
  if (context.cacheTtlMs && context.cacheTtlMs > 0) {
    const left = context.cacheTtlMs - age
    if (left > 0) return { text: `Warm, ${shortDuration(left)} left`, tone: 'ok', line: `Next message reads ${size}from cache.` }
    return { text: `Expired ${shortDuration(-left)} ago`, tone: 'warn', line: `Next message sends ${size ? `all ${size}` : 'everything '}again.` }
  }
  return { text: `Idle ${shortDuration(age)}`, tone: 'quiet', line: 'The provider gives no cache lifetime.' }
}

export function PermissionSwitch({ label, checked, disabled, onChange }: {
  label: string
  checked: boolean
  disabled?: boolean
  onChange(enabled: boolean): void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`bot-switch${checked ? ' is-on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="bot-switch__thumb" aria-hidden />
    </button>
  )
}

function ContextPanel({ context, usage, cache }: { context?: BotContextSummary; usage?: BotTurnUsageSummary; cache: CacheWords | null }) {
  const hasBar = Boolean(context?.used && context.window)
  const percent = hasBar ? Math.min(100, Math.round((context!.used! / context!.window!) * 100)) : 0
  const input = context ? context.turn.cacheRead + context.turn.cacheWrite + context.turn.fresh : 0
  const parts = context && hasBar
    ? [
      { label: 'Read from cache', color: 'var(--success)', tokens: context.turn.cacheRead },
      { label: 'Written to cache', color: 'var(--status-waiting)', tokens: context.turn.cacheWrite },
      { label: 'Sent fresh', color: 'var(--accent)', tokens: context.turn.fresh },
    ].filter((part) => part.tokens > 0).map((part) => ({ ...part, share: input > 0 ? part.tokens / input : 0 }))
    : []

  return (
    <div className="bot-about-surface">
      {hasBar ? (
        <div className="bot-about-context" data-testid="bot-about-context">
          <div className="bot-about-context__top">
            <strong>{percent}%</strong>
            <span>{tokensText(context!.used!)} of {tokensText(context!.window!)} tokens</span>
          </div>
          <div className="bot-context-bar" role="img" aria-label={`Context ${percent}% full`}>
            {parts.map((part) => (
              <div key={part.label} style={{ width: `${(part.share * (context!.used! / context!.window!) * 100).toFixed(1)}%`, backgroundColor: part.color }} />
            ))}
          </div>
          {parts.length > 0 && (
            <ul className="bot-context-breakdown" aria-label="Last turn's input">
              {parts.map((part) => (
                <li key={part.label}>
                  <span className="bot-context-swatch" style={{ backgroundColor: part.color }} />
                  <span>{part.label}</span>
                  <span>{Math.round(part.share * 100)}%</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <p className="bot-about__empty">Measured after its next message.</p>
      )}
      {cache && (
        <div className="bot-about-stat-row">
          <span><strong>Prompt cache</strong><small>{cache.line}</small></span>
          <span className={`bot-about-stat is-${cache.tone}`}>{cache.text}</span>
        </div>
      )}
      {usage && (
        <div className="bot-about-stat-row" data-testid="bot-about-usage">
          <span><strong>Last 7 days</strong><small>{usage.turns} turns · {tokensText(usage.inputPerTurn)} in, {tokensText(usage.outputPerTurn)} out</small></span>
          <span className="bot-about-stat">{Math.round(usage.cachedShare * 100)}% cached</span>
        </div>
      )}
    </div>
  )
}


/** One group of a bot's page: a quiet heading (icon, name and a short summary), then its rows. */
export function PageSection({ icon: Icon, title, summary, children }: {
  icon: IconComponent
  title: string
  summary?: string
  children: ReactNode
}) {
  return (
    <section className="bot-page-section" aria-label={title}>
      <h3 className="bot-page-section__title">
        <Icon size={16} aria-hidden />
        <span>{title}</span>
        {summary && <span className="bot-page-section__summary">{summary}</span>}
      </h3>
      {children}
    </section>
  )
}

/** Everything a bot's page reads from its computer, for one bot and one session; a read for another never shows. */
export function useBotAbout(bot: ListBot, bots: ComputerBots, onError: (message: string) => void) {
  const [detail, setDetail] = useState<BotDetail>()
  const [memory, setMemory] = useState<BotMemoryItem[]>()
  const [memoryError, setMemoryError] = useState<string>()
  const scope = useMemo(() => ({ botId: bot.id, bots }), [bot.id, bots])
  const [modelsRead, setModels] = useState<{ scope: typeof scope; value: BotModelsRead }>()
  const [limitsRead, setLimits] = useState<{ scope: typeof scope; value: BotTalkUsage }>()
  const [detailRead, setDetailRead] = useState<typeof scope>()
  const models = modelsRead?.scope === scope ? modelsRead.value : undefined
  const limits = limitsRead?.scope === scope ? limitsRead.value : undefined
  const [now, setNow] = useState(() => Date.now())
  const errorRef = useRef(onError)
  errorRef.current = onError
  const [reads, setReads] = useState(0)

  const changeKey = `${bot.last?.at ?? ''}|${bot.state}`
  useEffect(() => {
    setNow(Date.now())
    let live = true
    bots.get(bot.id).then(
      (value) => { if (live) { setDetail(value); setDetailRead(scope) } },
      (error) => { if (live) errorRef.current(errorText(error)) },
    )
    // A read surface only: a computer that can't say hides the section.
    bots.models?.(bot.id).then(
      (value) => { if (live) setModels({ scope, value }) },
      () => { if (live) setModels(undefined) },
    )
    // Its provider's limits: hidden where the computer tells none, or the bot talks on no model there.
    bots.talkUsage?.(bot.id).then(
      (value) => { if (live) setLimits(value && value.state !== 'no_model' ? { scope, value } : undefined) },
      () => { if (live) setLimits(undefined) },
    )
    bots.memory(bot.id).then(
      (value) => { if (live) { setMemory(value); setMemoryError(undefined) } },
      (error) => { if (live) setMemoryError(isBotsUnsupported(error) ? 'Update Mousse on the computer' : errorText(error)) },
    )
    return () => { live = false }
  }, [bot.id, bots, changeKey, scope, reads])

  /** Runs a change that answers with the bot's detail, and shows what it answers. */
  const change = useCallback(async (run: () => Promise<BotDetail>, what: string) => {
    try {
      const value = await run()
      setDetail(value)
      putBotDetail(bots, bot.id, value)
      setDetailRead(scope)
    } catch (error) {
      errorRef.current(isBotsUnsupported(error) ? `${what} on the computer: update Mousse there to do it from your phone.` : errorText(error))
    }
  }, [scope, bots, bot.id])

  return {
    detail: detailRead === scope ? detail : undefined,
    setDetail: (value: BotDetail) => { setDetail(value); setDetailRead(scope) },
    models,
    limits,
    memory,
    memoryError,
    now,
    change,
    /** Reads everything again (after a change the page can't apply itself, such as new models). */
    reload: () => setReads((value) => value + 1),
  }
}

export type BotAbout = ReturnType<typeof useBotAbout>

/** The bot's face, name and what it does now, with quick Rename and Change look. */
export function BotHero({ bot, status, now, canEdit, onRename, onLook, children }: {
  bot: ListBot
  /** The chat header's status: anything but Free says the same here. */
  status?: { kind: BotHeaderStatusKind; label: string }
  now: number
  canEdit: boolean
  onRename?(): void
  onLook?(): void
  /** Under its prompt: the System instructions line. */
  children?: ReactNode
}) {
  const pose = useBotPose(bot)
  return (
    <div className="bot-about__head">
      {/* A still picture here: the bar above it has the moving face. Happy for a moment after a good run. */}
      <BotFace look={bot.look} state={pose} size={84} view="full" label={bot.name} />
      <h2>{bot.name}</h2>
      <p className="bot-about__doing">{status && status.kind !== 'free' ? status.label : doingText(bot, now)}</p>
      {bot.description && <p className="bot-about__desc">{bot.description}</p>}
      {children}
      {canEdit && (onRename || onLook) && (
        <div className="bot-about__quick">
          {onRename && <button type="button" onClick={onRename}><Pencil size={13} aria-hidden />Rename</button>}
          {onLook && <button type="button" onClick={onLook}><ImageIcon size={13} aria-hidden />Change look</button>}
        </div>
      )}
    </div>
  )
}

export function BotContextSection({ detail, now }: { detail?: BotDetail; now: number }) {
  if (!detail?.context && !detail?.usage) return null
  return (
    <PageSection
      icon={CircleGauge}
      title="Context and cache"
      summary={detail.context?.used && detail.context.window ? `${Math.min(100, Math.round((detail.context.used / detail.context.window) * 100))}%` : undefined}
    >
      <ContextPanel context={detail.context} usage={detail.usage} cache={cacheWords(detail.context, now)} />
    </PageSection>
  )
}

export function BotLimitsSection({ limits, now }: { limits?: BotTalkUsage; now: number }) {
  if (!limits) return null
  return (
    <PageSection
      icon={Activity}
      title={limits.provider ? `Usage left · ${providerName(limits.provider)}` : 'Usage left'}
      summary={limits.limits.length ? `${Math.round(Math.min(...limits.limits.map((limit) => limit.left)))}%` : undefined}
    >
      <div className="bot-about-surface" data-testid="bot-about-limits">
        <UsageLimits usage={limits} now={now} />
      </div>
    </PageSection>
  )
}

export function BotPermissionsSection({ bot, bots, about, onError }: { bot: ListBot; bots: ComputerBots; about: BotAbout; onError(message: string): void }) {
  const [switching, setSwitching] = useState<string>()
  const [reading, setReading] = useState<BotPermissionItem>()
  const idBase = useId()
  const { detail } = about
  const toggle = async (item: BotPermissionItem, enabled: boolean) => {
    if (!bots.setPermission) {
      onError('Switch permissions on the computer: update Mousse there to do it from your phone.')
      return
    }
    setSwitching(item.id)
    try {
      about.setDetail(await bots.setPermission(bot.id, item.id, enabled))
    } catch (error) {
      onError(isBotsUnsupported(error) ? 'Switch permissions on the computer: update Mousse there to do it from your phone.' : errorText(error))
    } finally {
      setSwitching(undefined)
    }
  }
  // The Sandbox row, under Run commands (at the end without one), as on the desktop.
  const sandbox = <BotSandboxRow bot={bot} bots={bots} refresh={detail} />
  const commandsAt = detail ? detail.permissions.reduce((at, item, index) => (COMMANDS_ROW.test(item.title) ? index : at), -1) : -1
  return (
    <PageSection icon={ShieldCheck} title="Can use" summary={permissionsSummary(detail)}>
      {!detail ? (
        <Spinner size={16} label="Loading" />
      ) : detail.permissions.length === 0 ? (
        <>
          <p className="bot-about__empty">Nothing yet. It asks in the chat the first time it needs something.</p>
          <div className="bot-about-surface">{sandbox}</div>
        </>
      ) : (
        <div className="bot-about-surface">
          {detail.permissions.map((item, index) => {
            const Icon = permissionIcon(item)
            const off = item.mark ?? (item.gone ? 'Gone from Mousse' : undefined)
            const summary = permissionSummary(item)
            const summaryId = `${idBase}-${index}`
            return (
              <Fragment key={item.id}>
                <div
                  className={`bot-about__row bot-permission${item.enabled === false ? ' is-off' : ''}${item.under ? ' is-indent' : ''}`}
                  data-testid="bot-about-permission"
                >
                  <Icon size={15} aria-hidden />
                  <div className="bot-permission__top">
                    <span className="bot-permission__head">
                      {permissionHasDetail(item) ? (
                        <button
                          type="button"
                          className="bot-permission__open"
                          aria-haspopup="dialog"
                          {...(summary ? { 'aria-describedby': summaryId } : {})}
                          onClick={() => setReading(item)}
                        >
                          {capital(item.title)}
                        </button>
                      ) : (
                        <span className="bot-permission__title">{capital(item.title)}</span>
                      )}
                      {off && <span className="bot-about__badge">{off}</span>}
                    </span>
                    <div className="bot-about__controls">
                      {item.enabled !== undefined && (
                        <PermissionSwitch label={item.title} checked={item.enabled} disabled={switching === item.id} onChange={(enabled) => void toggle(item, enabled)} />
                      )}
                      {!item.builtIn && (
                        <button type="button" aria-label={`Remove ${item.title}`} onClick={() => void about.change(() => bots.revokePermission(bot.id, item.id), 'Remove this permission')}>
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                  {summary && <small id={summaryId} className="bot-permission__summary" data-testid="bot-permission-summary">{summary}</small>}
                </div>
                {index === commandsAt && sandbox}
              </Fragment>
            )
          })}
          {commandsAt < 0 && sandbox}
        </div>
      )}
      <PermissionDetailSheet item={reading && detail?.permissions.find((item) => item.id === reading.id)} shown={reading} onClose={() => setReading(undefined)} />
    </PageSection>
  )
}

/**
 * A permission's whole note, opened from its row: the row shows only a short line. Reading it changes nothing; the
 * row's switch and Remove stay the only ways to change it.
 */
function PermissionDetailSheet({ item, shown, onClose }: { item: BotPermissionItem | undefined; shown: BotPermissionItem | undefined; onClose(): void }) {
  // Kept while the sheet slides away, and while a refresh briefly lacks the row.
  const last = useRef<BotPermissionItem>()
  if (item ?? shown) last.current = item ?? shown
  const showing = last.current
  const mark = showing ? showing.mark ?? (showing.gone ? 'Gone from Mousse' : undefined) : undefined
  return (
    <Sheet open={Boolean(shown)} title={showing ? capital(showing.title) : ''} onClose={onClose}>
      {showing && (
        <div className="bot-permission-detail" data-testid="bot-permission-detail">
          {(mark || showing.enabled === false) && (
            <p className="bot-permission-detail__state">
              {mark && <span className="bot-about__badge">{mark}</span>}
              {showing.enabled === false && !mark && <span>Switched off</span>}
            </p>
          )}
          <p className="bot-permission-detail__note">{showing.note}</p>
          {showing.needsFullAccess && <p className="bot-permission-detail__aside">Only a device with Full control can switch this on.</p>}
        </div>
      )}
    </Sheet>
  )
}

/** The permission row the Sandbox row goes under: Run commands. */
const COMMANDS_ROW = /^run commands$/i

/** What a card on the Now tab is: an automation on a schedule, or a reminder that says, follows up or starts work. */
export type OwnedKind = 'automation' | 'reminder' | 'follow-up' | 'start'

const OWNED_ICON: Record<OwnedKind, IconComponent> = {
  automation: Automations,
  reminder: Bell,
  'follow-up': ArrowTurnForward,
  start: Zap,
}

const OWNED_KIND_LABEL: Record<OwnedKind, string> = {
  automation: 'Automation',
  reminder: 'Reminder',
  'follow-up': 'Follow-up',
  start: 'Starts work',
}

export function reminderKind(reminder: Pick<BotReminderItem, 'wake' | 'work'>): OwnedKind {
  if (reminder.wake !== undefined) return 'follow-up'
  return reminder.work ? 'start' : 'reminder'
}

/** When something next runs, in the accent: "in 25 min" or "in 3h" within half a day, else "next Tue 09:00". */
export function nextRunWords(at: string, now = Date.now()): string {
  const ms = Date.parse(at) - now
  if (!Number.isFinite(ms)) return ''
  if (ms <= 60_000) return 'now'
  if (ms < 60 * 60_000) return `in ${Math.round(ms / 60_000)} min`
  if (ms < 12 * 3_600_000) return `in ${Math.round(ms / 3_600_000)}h`
  return `next ${nextRunText(at, new Date(now))}`
}

const OUTCOME: Record<NonNullable<BotRunItem['lastOutcome']>, { icon: IconComponent; label: string }> = {
  ok: { icon: CircleCheck, label: 'went well' },
  failed: { icon: CircleX, label: 'failed' },
  stopped: { icon: CircleMinus, label: 'was stopped' },
}

/**
 * One thing the bot owns, as a card: a tinted tile with its kind's icon, its title, its schedule as a filled chip and
 * when it next runs in the accent, and its actions as icon buttons. A paused one is dimmed and says so with its icon.
 */
function OwnedCard({ kind, title, chip, next, paused, lines, actions }: {
  kind: OwnedKind
  title: string
  chip?: string
  next?: string
  paused?: boolean
  lines?: ReactNode
  actions: ReactNode
}) {
  const Icon = OWNED_ICON[kind]
  return (
    <li className={`bot-own-card${paused ? ' is-paused' : ''}`} data-kind={kind} data-testid="bot-own-card">
      <span className="bot-own-card__tile" role="img" aria-label={OWNED_KIND_LABEL[kind]}><Icon size={20} aria-hidden /></span>
      <span className="bot-own-card__body">
        <span className="bot-own-card__title">{title}</span>
        {(chip || next || paused) && (
          <span className="bot-own-card__meta">
            {chip && <span className="bot-own-chip">{chip}</span>}
            {paused
              ? <span className="bot-own-card__paused" role="img" aria-label="Paused"><Pause size={14} aria-hidden /></span>
              : next && <span className="bot-own-card__next">{next}</span>}
          </span>
        )}
        {lines}
      </span>
      <span className="bot-own-card__actions">{actions}</span>
    </li>
  )
}

/** A card's action: an icon button with a 48 px target, named for screen readers and its tooltip. */
function OwnedAction({ icon: Icon, label, onClick }: { icon: IconComponent; label: string; onClick(): void }) {
  return (
    <button type="button" className="bot-own-card__action" aria-label={label} title={label} onClick={onClick}>
      <Icon size={20} aria-hidden />
    </button>
  )
}

/** A heading of plain words with how many there are. */
function OwnedHeading({ title, count }: { title: string; count: number }) {
  return <h3 className="bot-own__heading">{title}<span className="bot-own__count">{count}</span></h3>
}

/**
 * Its automations, as cards, with Remove. Pause is on an automation's row in the chat (BotReminderRows); running one now
 * is done in Automations on its computer, which another device can't reach for a bot's automations.
 */
export function BotAutomationsSection({ bot, bots, about }: { bot: ListBot; bots: ComputerBots; about: BotAbout }) {
  const { detail, now } = about
  const runs = detail?.runs ?? []
  return (
    <section className="bot-own" aria-label="Automations">
      <OwnedHeading title="Automations" count={runs.length} />
      {runs.length > 0 ? (
        <ul className="bot-own__list">
          {runs.map((run) => {
            const outcome = run.lastOutcome ? OUTCOME[run.lastOutcome] : undefined
            const OutcomeIcon = outcome?.icon
            return (
              <OwnedCard
                key={run.id}
                kind="automation"
                title={run.name ?? scheduleText(run.label)}
                chip={capital(run.label)}
                {...(run.nextAt ? { next: nextRunWords(run.nextAt, now) } : {})}
                paused={run.paused === true}
                lines={<>
                  {run.does && <small className="bot-about__clamp">{run.does}</small>}
                  {run.lastAt && (
                    <small className="bot-own-card__last">
                      {OutcomeIcon && <OutcomeIcon size={14} role="img" aria-label={`Last run ${outcome!.label}`} data-outcome={run.lastOutcome} />}
                      Last ran {agoText(run.lastAt, now)}
                    </small>
                  )}
                </>}
                actions={<OwnedAction icon={Trash2} label={`Remove ${run.label}`} onClick={() => void about.change(() => bots.removeSchedule(bot.id, run.id), 'Remove this schedule')} />}
              />
            )
          })}
        </ul>
      ) : (
        <p className="bot-about__empty">{detail ? 'Only when you message it. Ask it to run on a schedule.' : 'Loading…'}</p>
      )}
    </section>
  )
}

/** A reminder's full time, for its sheet: "Tue 15 Dec, 09:00". */
function reminderFullTime(at: string): string {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

/** What a follow-up waits for besides a time ("when CI finishes"); none for a reminder or a wake-up at a time. */
const waitsFor = (reminder: BotReminderItem) => reminder.wake?.trim() || undefined

/**
 * Its reminders and follow-ups, as compact rows: one line of title (reminderTitle), and under it what it waits for
 * and when, quietly. A tap opens the whole text and its details in a sheet; Cancel stays its own button beside the row,
 * and closing the sheet (its X, a tap outside, Back) never cancels anything.
 */
export function BotRemindersSection({ bot, bots, about }: { bot: ListBot; bots: ComputerBots; about: BotAbout }) {
  const reminders = about.detail?.reminders ?? []
  const [reading, setReading] = useState<BotReminderItem>()
  const idBase = useId()
  const cancel = (reminder: BotReminderItem) => void about.change(() => bots.cancelReminder(bot.id, reminder.id), 'Cancel this reminder')
  if (!reminders.length && !reading) return null
  return (
    <section className="bot-own" aria-label="Reminders">
      <OwnedHeading title="Reminders" count={reminders.length} />
      <ul className="bot-own__list bot-own-rows">
        {reminders.map((reminder, index) => {
          const kind = reminderKind(reminder)
          const Icon = OWNED_ICON[kind]
          const title = reminderTitle(reminder)
          const trigger = waitsFor(reminder)
          // The fallback title already says what it waits for.
          // When first, so a long trigger never cuts it off.
          const meta = [nextRunWords(reminder.dueAt, about.now), trigger && !title.endsWith(trigger) ? trigger : ''].filter(Boolean)
          const id = `${idBase}-${index}`
          return (
            <li key={reminder.id} className="bot-own-row" data-kind={kind} data-testid="bot-reminder-row">
              <button
                type="button"
                className="bot-own-row__open"
                aria-haspopup="dialog"
                aria-labelledby={`${id}-title`}
                aria-describedby={`${id}-kind ${id}-meta`}
                onClick={() => setReading(reminder)}
              >
                <span className="bot-own-row__tile" aria-hidden="true"><Icon size={16} /></span>
                <span className="bot-own-row__body">
                  <span className="bot-own-row__title" id={`${id}-title`}>{title}</span>
                  <span className="m-sr-only" id={`${id}-kind`}>{OWNED_KIND_LABEL[kind]}</span>
                  <span className="bot-own-row__meta" id={`${id}-meta`}>
                    {meta.map((part, at) => (
                      <Fragment key={at}>
                        {at > 0 && <span aria-hidden="true"> · </span>}
                        <span className={at === 0 ? 'bot-own-row__when' : undefined}>{part}</span>
                      </Fragment>
                    ))}
                  </span>
                </span>
              </button>
              <button type="button" className="bot-own-row__cancel" aria-label={`Cancel reminder: ${title}`} title="Cancel reminder" onClick={() => cancel(reminder)}>
                <X size={18} aria-hidden />
              </button>
            </li>
          )
        })}
      </ul>
      <ReminderSheet
        shown={reading}
        current={reading && reminders.find((reminder) => reminder.id === reading.id)}
        botName={bot.name}
        now={about.now}
        onCancel={(reminder) => { setReading(undefined); cancel(reminder) }}
        onClose={() => setReading(undefined)}
      />
    </section>
  )
}

/**
 * A reminder opened from its row: its whole text (for a wake-up, the brief the bot wrote itself), when it goes off and
 * what it waits for, and its id. Cancel here is a button of its own; the sheet's close only closes it.
 */
function ReminderSheet({ shown, current, botName, now, onCancel, onClose }: {
  shown: BotReminderItem | undefined
  current: BotReminderItem | undefined
  botName: string
  now: number
  onCancel(reminder: BotReminderItem): void
  onClose(): void
}) {
  // Kept while the sheet slides away, and once the reminder has gone off or been cancelled meanwhile.
  const last = useRef<BotReminderItem>()
  if (current ?? shown) last.current = current ?? shown
  const showing = last.current
  if (!showing) return null
  const kind = reminderKind(showing)
  const Icon = OWNED_ICON[kind]
  const trigger = waitsFor(showing)
  const text = showing.text.trim()
  const gone = Boolean(shown) && !current
  const when = [reminderFullTime(showing.dueAt), nextRunWords(showing.dueAt, now)].filter(Boolean).join(' · ')
  const noun = kind === 'follow-up' ? 'follow-up' : 'reminder'
  return (
    <Sheet
      open={Boolean(shown)}
      title={reminderTitle(showing)}
      onClose={onClose}
      swipeToClose
      footer={gone ? undefined : (
        <Button variant="danger" block icon={<X size={16} aria-hidden />} onClick={() => onCancel(showing)}>
          Cancel {noun}
        </Button>
      )}
    >
      <div className="bot-reminder-detail" data-testid="bot-reminder-detail" data-kind={kind}>
        <dl className="bot-reminder-detail__facts">
          <div>
            <dt>Kind</dt>
            <dd><span className="bot-reminder-detail__kind"><Icon size={14} aria-hidden />{OWNED_KIND_LABEL[kind]}</span></dd>
          </div>
          {trigger && (
            <div>
              <dt>Waits for</dt>
              <dd>{capital(trigger)}</dd>
            </div>
          )}
          <div>
            {/* A follow-up that waits for something wakes by this time anyway. */}
            <dt>{trigger ? 'At the latest' : kind === 'start' ? 'Starts' : kind === 'follow-up' ? 'Follows up' : 'Reminds you'}</dt>
            <dd>{when}</dd>
          </div>
          {typeof showing.ownerSet === 'boolean' && (
            <div>
              <dt>Set by</dt>
              <dd>{showing.ownerSet ? 'You' : botName}</dd>
            </div>
          )}
        </dl>
        {gone && <p className="bot-reminder-detail__gone" role="status">It has gone off or was cancelled.</p>}
        {text ? (
          <section className="bot-reminder-detail__text" aria-label="Full text">
            <h3>Full text</h3>
            {/* As written: its links and ids stay as they are, to read or copy. */}
            <p className="bot-reminder-detail__note">{text}</p>
          </section>
        ) : (
          <p className="bot-reminder-detail__empty">{kind === 'follow-up' ? `${botName} carries on in the chat then, with no note of its own.` : 'It has no text.'}</p>
        )}
        <p className="bot-reminder-detail__id">
          <span>ID</span>
          <code>{showing.id}</code>
        </p>
      </div>
    </Sheet>
  )
}

/** The Memory row: how much it remembers, opening the memory sheet. */
export function BotMemoryRow({ about, onOpen }: { about: BotAbout; onOpen(): void }) {
  return (
    <button type="button" className="bot-about-memory-row" data-testid="bot-about-memory-open" onClick={onOpen}>
      <Brain size={16} aria-hidden />
      <span className="bot-about-fold__title">Memory</span>
      <span className="bot-about-fold__summary">{about.memory ? memorySplitText(about.memory) : about.memoryError ?? 'Loading…'}</span>
      <ChevronRight size={16} aria-hidden />
    </button>
  )
}

/** Pause or Resume: its schedules, wake-ups and background commands stop; chat still works. */
export function BotPauseButton({ bot, bots, onError }: { bot: ListBot; bots: ComputerBots; onError(message: string): void }) {
  const [busy, setBusy] = useState(false)
  const paused = bot.state === 'paused'
  const toggle = async () => {
    setBusy(true)
    try {
      await (paused ? bots.resume(bot.id) : bots.pause(bot.id))
    } catch (error) {
      onError(errorText(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="bot-page-pause">
      <Button variant="ghost" disabled={busy} onClick={() => void toggle()}>
        {paused ? <><Play size={15} /> Resume {bot.name}</> : <><Pause size={15} /> Pause {bot.name}</>}
      </Button>
      <p className="bot-about__empty">
        {paused ? 'Its schedules, wake-ups and background commands are stopped. Chat still works.' : 'Stops its schedules, wake-ups and background commands. Chat still works.'}
      </p>
    </div>
  )
}
