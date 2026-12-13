// The home screen's Usage tab: one card per provider account, tightest first, with its limits as thin meters, the
// account's email when the provider names it, and one short line of the computers that read it. Each connected computer
// is read from itself, with or without bots (an older Mousse through its bots). Read when the tab opens, when a
// computer connects or its bots change, and on Refresh; a computer that is offline keeps its last readings, shown with
// their age, until it can be read again.
import { Fragment, useEffect, useRef, useState } from 'react'
import { EmptyState } from '../components/EmptyState'
import { Monitor, WifiOff } from '../components/icons'
import { ProviderIcon } from '../components/providerIcons'
import { agoWords, leastOf, limitSpeech, shareTone, untilWords, USAGE_STALE_MS, UsageStore, type CardLimit, type UsageCard, type UsageComputer, type UsageDevice, type UsageQuiet, type UsageView } from './usage'
import './usage.css'

/** The readings, kept while the app runs, so the tab shows them at once while it reads again. */
let store = new UsageStore()
/** The account the kept readings belong to: another account starts empty, and reads begun before cannot reach it. */
let owner: string | undefined

/** For tests: forget the kept readings, and start from `next` for `account` when given. */
export function forgetUsage(next = new UsageStore(), account?: string): void {
  store = next
  owner = account
}

export function UsageTab({ account, computers, refresh, onRefresh }: {
  /** The signed-in account's id. */
  account: string
  /** Every computer of this phone, connected (with its session) or not. */
  computers: readonly UsageComputer[]
  /** Changes when Refresh asks to read again. */
  refresh: number
  onRefresh?(): void
}) {
  if (owner !== account) {
    store = new UsageStore()
    owner = account
  }
  // What was read before shows at once, less any computer that is gone since.
  const [view, setView] = useState<UsageView | undefined>(() => store.peek(computers))
  const [reading, setReading] = useState(true)
  const lastRefresh = useRef(refresh)
  const shown = useRef(computers)
  shown.current = computers
  // A refusal that comes after a read stopped waiting takes that computer's readings off the screen at once.
  useEffect(() => store.subscribe(() => setView(store.peek(shown.current))), [account])
  // The session identity is part of the key: a computer that reconnects is read again. So is going offline, which
  // comes after a quiet reconnect has already dropped the session: its readings then show as offline.
  const key = computers.map((computer) => `${computer.nodeId}@${computer.session?.key ?? (computer.away ? 'away' : 'off')}:${computer.bots.map((bot) => bot.id).join('+')}`).join(',')

  useEffect(() => {
    let live = true
    const force = lastRefresh.current !== refresh
    lastRefresh.current = refresh
    setReading(true)
    const reader = store
    // A computer removed meanwhile leaves the screen at once, not when the read ends.
    setView(reader.peek(computers))
    void reader.read(computers, { force }).then((fresh) => {
      if (!live || reader !== store) return
      setView(fresh)
      setReading(false)
    })
    return () => { live = false }
    // Read again when the computers, their sessions or their bots change, or on Refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, refresh, account])

  const now = useNow()
  const empty = view && !view.cards.length && !view.pending.length
  return (
    <section className="usage-tab" aria-labelledby="usage-tab-title" aria-busy={reading} tabIndex={0}>
      <h2 id="usage-tab-title" className="m-sr-only">Usage left</h2>
      {!view && <UsageSkeleton />}
      {empty && <EmptyState title="No usage to show yet" body="Limits show here from your computers’ providers." />}
      {view?.cards.map((card) => <AccountCard key={card.id} card={card} now={now} />)}
      {view && view.pending.length > 0 && (
        <p className="usage-foot" role="status">
          {`Still reading on ${view.pending.join(', ')}. `}
          {onRefresh && <button type="button" className="usage-link" onClick={onRefresh}>Check again</button>}
        </p>
      )}
      {view && <QuietLine label="Couldn’t read" rows={view.failed} />}
      {view && <QuietLine label="No limits reported" rows={view.noLimits} />}
      {view && view.silent.length > 0 && <p className="usage-foot">{`Nothing from ${view.silent.join(', ')}`}</p>}
    </section>
  )
}

/** Now, ticking every half minute so ages and resets stay right while the tab is open. */
function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs)
    return () => clearInterval(timer)
  }, [everyMs])
  return now
}

/** "Couldn’t read: Claude (Studio Mac), Codex (Build server)". */
function QuietLine({ label, rows }: { label: string; rows: readonly UsageQuiet[] }) {
  if (!rows.length) return null
  return <p className="usage-foot">{`${label}: ${rows.map((row) => `${row.name} (${row.computers.join(', ')})`).join(', ')}`}</p>
}

/** One account: its provider, plan and email, the newest reading's limits, and the computers that read it. */
function AccountCard({ card, now }: { card: UsageCard; now: number }) {
  const label = card.email ? `${card.name}, ${card.email}` : card.name
  // Worked out at each tick, not only when read: a window that resets while the tab is open no longer counts.
  const tightest = leastOf(card.limits.filter((limit) => limit.resetsAt === undefined || limit.resetsAt > now))
  return (
    <article className="usage-card" aria-label={label}>
      <div className="usage-card__head">
        <ProviderIcon providerId={card.provider} size={20} />
        <h3 className="usage-card__name">{card.name}</h3>
        {card.plan && <span className="usage-card__plan">{card.plan}</span>}
        {tightest && (
          <span className="usage-card__tightest" data-tone={shareTone(tightest.left)} aria-label={`Least left: ${limitSpeech(tightest, now)}`}>
            {Math.round(tightest.left)}% left
          </span>
        )}
      </div>
      <p className="usage-card__account" data-named={card.email ? 'true' : undefined}>
        {card.email ?? 'Account not named by the provider'}
        {card.organization && <span className="usage-card__org">{card.organization}</span>}
      </p>
      {card.limits.map((limit, index) => <LimitRow key={`${limit.id ?? limit.label}:${index}`} limit={limit} now={now} />)}
      {card.budgetLeft !== undefined && <LimitRow limit={{ label: 'Budget', left: card.budgetLeft }} now={now} />}
      <DevicesLine card={card} now={now} />
    </article>
  )
}

function LimitRow({ limit, now }: { limit: CardLimit; now: number }) {
  const left = Math.round(limit.left)
  // A window that reset after the reading was made: its share now is not known until the next reading.
  const reset = limit.resetsAt !== undefined && limit.resetsAt <= now
  const older = limit.readAt !== undefined ? `, read ${agoWords(limit.readAt, now)}` : ''
  const speech = `${reset ? `${limit.label}: reset since this reading` : limitSpeech(limit, now)}${older}`
  return (
    <div className="usage-limit" data-tone={reset ? 'reset' : shareTone(limit.left)}>
      <div className="usage-limit__top">
        <span className="usage-limit__label">{limit.label}</span>
        <span className="usage-limit__meta">
          <span className="usage-limit__left">{reset ? 'Reset since read' : `${left}% left`}</span>
          {/* The spaces between the parts are where a long line may wrap. */}
          {!reset && limit.resetsAt !== undefined && <>{' '}<span className="usage-limit__reset">{`· resets ${untilWords(limit.resetsAt, now)}`}</span></>}
          {limit.readAt !== undefined && <>{' '}<span className="usage-limit__reset" data-older="true">{`· read ${agoWords(limit.readAt, now)}`}</span></>}
        </span>
      </div>
      <div
        className="usage-limit__track"
        role="meter"
        aria-label={limit.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={left}
        aria-valuetext={speech}
      >
        {!reset && <div className="usage-limit__fill" style={{ width: `${Math.min(100, Math.max(0, limit.left))}%` }} />}
      </div>
    </div>
  )
}

/**
 * A computer's own notes; its age too when it differs from the reading shown ("Old laptop (offline, read 3h ago)"),
 * marked when that age is old.
 */
function DeviceWords({ device, now, shownAge }: { device: UsageDevice; now: number; shownAge: string | undefined }) {
  const age = device.readAt !== undefined ? agoWords(device.readAt, now) : undefined
  const ownAge = age !== undefined && age !== shownAge
  const notes = [...(device.offline ? ['offline'] : []), ...(device.failed ? ['couldn’t read'] : [])]
  const stale = device.readAt !== undefined && now - device.readAt > USAGE_STALE_MS
  return (
    <>
      {`${device.name}${device.via ? ` via ${device.via}` : ''}`}
      {(notes.length > 0 || ownAge) && (
        <>
          {` (${notes.join(', ')}${notes.length && ownAge ? ', ' : ''}`}
          {ownAge && <span className="usage-devices__age" data-stale={stale ? 'true' : undefined}>{`read ${age}`}</span>}
          {')'}
        </>
      )}
    </>
  )
}

/** "Studio Mac, Build server · read 1m ago": each computer once, then the age of the reading shown. */
function DevicesLine({ card, now }: { card: UsageCard; now: number }) {
  const shownAge = card.readAt !== undefined ? agoWords(card.readAt, now) : undefined
  const age = shownAge !== undefined ? `read ${shownAge}` : undefined
  // The reading shown is old (as time passes too, not only when read): its age is marked.
  const stale = card.stale || (card.readAt !== undefined && now - card.readAt > USAGE_STALE_MS)
  return (
    <p className="usage-devices" data-stale={stale ? 'true' : undefined}>
      {card.offline ? <WifiOff size={13} className="usage-devices__icon" aria-label="Offline" /> : <Monitor size={13} className="usage-devices__icon" />}
      <span className="usage-devices__words">
        {card.devices.map((device, index) => (
          <Fragment key={`${device.nodeId}:${device.via ?? ''}`}>
            {index > 0 && ', '}
            <DeviceWords device={device} now={now} shownAge={shownAge} />
          </Fragment>
        ))}
        {age && <span className="usage-devices__age">{` · ${age}`}</span>}
      </span>
    </p>
  )
}

/** Placeholder rows while the first reading comes in; still when motion is reduced. */
function UsageSkeleton() {
  return (
    <div className="usage-skeleton" role="status" aria-label="Reading usage">
      {[0, 1, 2].map((index) => (
        <div key={index} className="usage-skeleton__row">
          <span className="usage-skeleton__bar" style={{ width: index % 2 === 0 ? '38%' : '30%' }} />
          <span className="usage-skeleton__bar usage-skeleton__bar--wide" style={{ width: index % 3 === 0 ? '82%' : '66%' }} />
        </div>
      ))}
    </div>
  )
}
