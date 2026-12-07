// The home screen's Usage tab: how much each provider has left, across the user's computers, from the bots each one
// shares with this phone. Read when the tab opens, when a computer connects or its bots change, and on Refresh; a
// computer that is offline keeps its last readings, shown with their age, until it can be read again.
import { useEffect, useRef, useState } from 'react'
import { Spinner } from '../components/primitives'
import { UsageLimits } from './UsageBars'
import { ageText, limitSpeech, UsageStore, type UsageComputer, type UsageView } from './usage'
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

  const now = Date.now()
  return (
    <section className="usage-tab" aria-labelledby="usage-tab-title" aria-busy={reading} tabIndex={0}>
      <h2 id="usage-tab-title" className="usage-tab__title">Usage left</h2>
      <p className="usage-tab__intro">How much each provider has left, as the bots your computers share with this phone see it.</p>
      {reading && !view && <Spinner size={16} label="Reading usage" />}
      {view?.providers.map((provider) => (
        <article key={provider.provider} className="usage-card" aria-label={provider.name}>
          <div className="usage-card__head">
            <h3>{provider.name}</h3>
            {provider.tightest && (
              <span className="usage-card__tightest" aria-label={`Least left: ${limitSpeech(provider.tightest, now)}`}>
                {Math.round(provider.tightest.left)}% left
              </span>
            )}
          </div>
          {provider.readings.map((reading) => (
            <div key={reading.nodeId} className="usage-reading">
              <span className="usage-reading__who">
                {reading.computer} · via {reading.bot}
                <span className="usage-reading__age" data-offline={reading.offline ? 'true' : undefined}>
                  {reading.offline ? ` · offline, read ${ageText(reading.fetchedAt, now)}` : ` · read ${ageText(reading.fetchedAt, now)}`}
                </span>
              </span>
              <UsageLimits usage={reading.usage} now={now} />
            </div>
          ))}
        </article>
      ))}
      {view && !reading && !view.providers.length && !view.pending.length && (
        <p className="usage-note">No usage yet. Share a bot with this phone on your computer to see its provider’s limits here.</p>
      )}
      {view && view.pending.length > 0 && (
        <p className="usage-note" role="status">
          {`Still reading on ${view.pending.join(', ')}. `}
          {onRefresh && <button type="button" className="usage-link" onClick={onRefresh}>Check again</button>}
        </p>
      )}
      {view && view.silent.length > 0 && (
        <p className="usage-note">{`Nothing from ${view.silent.join(', ')}: no bots shared with this phone, or an older Mousse.`}</p>
      )}
    </section>
  )
}
