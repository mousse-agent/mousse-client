// The home screen's Usage tab, as the native app draws it (mousse-mobile UsageTab.kt / UsageView.swift): one card per
// provider, tightest first, with its limits as thin meters and a quiet line per computer, from the bots each computer
// shares with this phone. Read when the tab opens, when a computer connects or its bots change, and on Refresh; a
// computer that is offline keeps its last readings, shown with their age, until it can be read again.
import { useEffect, useRef, useState } from 'react'
import type { BotUsageLimit } from '../../connection/bots'
import { EmptyState } from '../components/EmptyState'
import { Monitor, WifiOff } from '../components/icons'
import { ProviderIcon } from '../components/providerIcons'
import { agoWords, limitSpeech, shareTone, stateWords, untilWords, UsageStore, type UsageComputer, type UsageProvider, type UsageReading, type UsageView } from './usage'
import './usage.css'

/** The readings, kept while the app runs, so the tab shows them at once while it reads again. */
let store = new UsageStore()
let saved: UsageView | undefined
/** The account the kept readings belong to: another account starts empty, and reads begun before cannot reach it. */
let owner: string | undefined

/** For tests: forget the kept readings. */
export function forgetUsage(next = new UsageStore()): void {
  store = next
  saved = undefined
  owner = undefined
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
    saved = undefined
    owner = account
  }
  const [view, setView] = useState<UsageView | undefined>(saved)
  const [reading, setReading] = useState(true)
  const lastRefresh = useRef(refresh)
  // The session identity is part of the key: a computer that reconnects is read again.
  const key = computers.map((computer) => `${computer.nodeId}@${computer.session?.key ?? 'off'}:${computer.bots.map((bot) => bot.id).join('+')}`).join(',')

  useEffect(() => {
    let live = true
    const force = lastRefresh.current !== refresh
    lastRefresh.current = refresh
    setReading(true)
    const reader = store
    void reader.read(computers, { force }).then((fresh) => {
      if (!live || reader !== store) return
      saved = fresh
      setView(fresh)
      setReading(false)
    })
    return () => { live = false }
    // Read again when the computers, their sessions or their bots change, or on Refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, refresh, account])

  const now = useNow()
  const several = computers.length > 1
  return (
    <section className="usage-tab" aria-labelledby="usage-tab-title" aria-busy={reading} tabIndex={0}>
      <h2 id="usage-tab-title" className="m-sr-only">Usage left</h2>
      {!view && <UsageSkeleton />}
      {view && !view.providers.length && !view.pending.length && (
        <EmptyState title="No usage to show yet" body="Limits show here from the bots your computers share with this phone." />
      )}
      {view?.providers.map((provider) => <ProviderCard key={provider.provider} provider={provider} now={now} several={several} />)}
      {view && view.providers.length > 0 && <p className="usage-foot">From the bots each computer shares with this phone.</p>}
      {view && view.pending.length > 0 && (
        <p className="usage-foot" role="status">
          {`Still reading on ${view.pending.join(', ')}. `}
          {onRefresh && <button type="button" className="usage-link" onClick={onRefresh}>Check again</button>}
        </p>
      )}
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

/** One provider: its mark, name and least left, the newest reading's limits, and a quiet line per computer. */
function ProviderCard({ provider, now, several }: { provider: UsageProvider; now: number; several: boolean }) {
  const newest = provider.readings[0]
  const usage = newest?.usage
  return (
    <article className="usage-card" aria-label={provider.name}>
      <div className="usage-card__head">
        <ProviderIcon providerId={provider.provider} size={20} />
        <h3 className="usage-card__name">{provider.name}</h3>
        {provider.tightest && (
          <span className="usage-card__tightest" data-tone={shareTone(provider.tightest.left)} aria-label={`Least left: ${limitSpeech(provider.tightest, now)}`}>
            {Math.round(provider.tightest.left)}% left
          </span>
        )}
      </div>
      {usage?.limits.map((limit) => <LimitRow key={limit.label} limit={limit} now={now} />)}
      {usage?.budgetLeft !== undefined && <LimitRow limit={{ label: 'Budget', left: usage.budgetLeft }} now={now} />}
      {usage && !usage.limits.length && usage.budgetLeft === undefined && <p className="usage-card__state">{stateWords(usage.state)}</p>}
      <div className="usage-card__readings">
        {provider.readings.map((reading, index) => (
          <ReadingLine key={reading.nodeId} reading={reading} now={now} several={several} other={index > 0} />
        ))}
      </div>
    </article>
  )
}

function LimitRow({ limit, now }: { limit: BotUsageLimit; now: number }) {
  const left = Math.round(limit.left)
  return (
    <div className="usage-limit" data-tone={shareTone(limit.left)}>
      <div className="usage-limit__top">
        <span className="usage-limit__label">{limit.label}</span>
        <span className="usage-limit__left">{left}% left</span>
        {limit.resetsAt !== undefined && <span className="usage-limit__reset">{` · resets ${untilWords(limit.resetsAt, now)}`}</span>}
      </div>
      <div
        className="usage-limit__track"
        role="meter"
        aria-label={limit.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={left}
        aria-valuetext={limitSpeech(limit, now)}
      >
        <div className="usage-limit__fill" style={{ width: `${Math.min(100, Math.max(0, limit.left))}%` }} />
      </div>
    </div>
  )
}

/** Where a reading came from and when; another computer's own least left when it is not the newest. */
function ReadingLine({ reading, now, several, other }: { reading: UsageReading; now: number; several: boolean; other: boolean }) {
  const words: string[] = []
  if (several) words.push(reading.computer)
  words.push(`via ${reading.bot}`)
  words.push(`read ${agoWords(reading.usage.readAt ?? reading.fetchedAt, now)}`)
  if (other) {
    const least = reading.usage.limits.reduce<BotUsageLimit | undefined>((min, limit) => (!min || limit.left < min.left ? limit : min), undefined)
    if (least) words.push(`${least.label} ${Math.round(least.left)}% left`)
  }
  return (
    <p className="usage-reading" data-offline={reading.offline ? 'true' : undefined}>
      <Monitor size={13} />
      <span className="usage-reading__words">{words.join(' · ')}</span>
      {reading.offline && <WifiOff size={14} className="usage-reading__offline" aria-label="Offline" />}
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
