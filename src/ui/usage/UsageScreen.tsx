// The Usage limits page, opened from the gauge in the home bar: one block per login, tightest first, with a line per
// limit. A computer is named only where it matters: what it could not read, or numbers that are old because of it.
import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { EmptyState } from '../components/EmptyState'
import { ChevronLeft, RefreshCw } from '../components/icons'
import { IconButton, Spinner, TopBar } from '../components/primitives'
import { ProviderIcon } from '../components/providerIcons'
import { useComputers, useComputerViews } from '../hooks/connection'
import { isOffline, threadComputers } from '../lib/newThread'
import { useRouter } from '../state/router'
import { agoWords, limitSpeech, shareTone, spanWords, UsageStore, type UsageCard, type UsageComputer, type UsageView } from './usage'
import './usage.css'

/** A computer that answered with old numbers is reading them again: how soon to ask it again, and how often in all. */
const AGAIN_MS = 4_000
const READS = 3

/** The readings, kept while the app runs, so the page shows them at once while it reads again. */
let store = new UsageStore()
/** For tests: forget the kept readings. */
export function forgetUsage(next = new UsageStore()): void { store = next }

/** A stable identity for each session object, so a computer that reconnects is read again. */
const sessionKeys = new WeakMap<object, string>()
let sessionCount = 0
function sessionKey(session: object): string {
  let key = sessionKeys.get(session)
  if (!key) sessionKeys.set(session, (key = `s${++sessionCount}`))
  return key
}

export function UsageScreen() {
  const router = useRouter()
  const { data, error, reload } = useComputers()
  const enrolled = useMemo(() => threadComputers(data ?? []), [data])
  const views = useComputerViews(useMemo(() => enrolled.map(({ nodeId, online }) => ({ nodeId, connect: online })), [enrolled]))
  // A computer that removed this phone leaves with everything it told, before the list of computers catches up.
  const computers = useMemo(() => enrolled.flatMap((computer): UsageComputer[] => {
    const { nodeId, name } = computer
    const view = views.get(nodeId)
    if (view?.link === 'removed') return []
    const session = view?.link === 'open' ? view.session : undefined
    return [{
      nodeId, name, away: isOffline(computer, view),
      ...(session ? { session: { key: sessionKey(session), ...(session.usageLimits ? { limits: session.usageLimits } : {}) } } : {}),
    }]
  }), [enrolled, views])
  return <UsagePage computers={data && computers} error={error} onBack={router.pop} onRefresh={reload} />
}

/** What the computers told, read now and whenever one connects. */
function useUsage(computers: readonly UsageComputer[]): { view: UsageView; busy: boolean; refresh(): void } {
  const [busy, setBusy] = useState(true)
  const [told, setTold] = useReducer((count: number) => count + 1, 0)
  const [asked, refresh] = useReducer((count: number) => count + 1, 0)
  const last = useRef({ computers, asked })
  last.current.computers = computers
  useEffect(() => store.subscribe(setTold), [])
  const sessions = computers.map((computer) => `${computer.nodeId}@${computer.session?.key ?? ''}`).join()
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let live = true
    const read = async (reads: number, force: boolean) => {
      const { behind } = await store.read(last.current.computers, { force })
      if (!live) return
      if (behind && reads > 1) timer = setTimeout(() => void read(reads - 1, true), AGAIN_MS)
      else setBusy(false)
    }
    setBusy(true)
    void read(READS, last.current.asked !== asked)
    last.current.asked = asked
    return () => { live = false; clearTimeout(timer) }
  }, [sessions, asked])
  // Worked out again when a computer answers and when the reading ends, not as time passes: ages tick on their own.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return { view: useMemo(() => store.view(computers), [computers, told, busy]), busy, refresh }
}

/** Now, drawn again every half minute so ages and resets stay right while the page is open. */
function useNow(): number {
  const [, tick] = useReducer((count: number) => count + 1, 0)
  useEffect(() => {
    const timer = setInterval(tick, 30_000)
    return () => clearInterval(timer)
  }, [])
  return Date.now()
}

const NONE: readonly UsageComputer[] = []

export function UsagePage({ computers, error, onBack, onRefresh }: {
  /** Every computer of this phone, connected (with its session) or not; undefined until they are known. */
  computers?: readonly UsageComputer[]
  error?: string
  onBack(): void
  onRefresh?(): void
}) {
  const { view, busy, refresh } = useUsage(computers ?? NONE)
  const now = useNow()
  // While the first answers are on their way, or a computer is still connecting, nothing is missing yet.
  const waiting = (!computers && !error) || busy || !!computers?.some((computer) => !computer.session && !computer.away)
  const { cards } = view
  // Every login's numbers are at least this fresh, but for those that say themselves how old they are.
  const updated = Math.min(...cards.filter((card) => !card.old).map((card) => card.readAt))
  return (
    <main className="m-screen">
      <TopBar
        leading={<IconButton label="Back" onClick={onBack}><ChevronLeft size={22} /></IconButton>}
        title="Usage limits"
        subtitle={Number.isFinite(updated) ? `Updated ${agoWords(updated, now)}` : undefined}
        trailing={<IconButton label="Refresh" disabled={busy} onClick={() => { onRefresh?.(); refresh() }}><RefreshCw size={20} className={busy ? 'm-spinner' : undefined} /></IconButton>}
      />
      <div className="m-scroll" data-overscroll=""><div className="m-content usage-page" aria-busy={waiting}>
        {cards.length > 0 && (
          <div className="usage-list">
            <div className="usage-heads" aria-hidden="true"><span>Left</span><span>Resets in</span></div>
            {cards.map((card, index) => <Login key={`${card.provider}:${card.email ?? ''}:${card.apart ?? index}`} card={card} now={now} busy={busy} />)}
          </div>
        )}
        {!cards.length && (waiting
          ? <div className="m-loading"><Spinner label="Reading your limits" /></div>
          : <Nothing computers={computers} error={error} missing={view.missing.length > 0} />)}
        {!waiting && view.missing.length > 0 && <p className="usage-foot">{`Couldn’t read ${view.missing.join('; ')}.`}</p>}
        {!waiting && view.pending.length > 0 && <p className="usage-foot">{`Still reading ${view.pending.join('; ')}.`}</p>}
        {view.noLimits.length > 0 && <p className="usage-foot">{`No limits reported by ${view.noLimits.join(', ')}.`}</p>}
      </div></div>
    </main>
  )
}

/** Why there is nothing to show, and what to do about it. */
function Nothing({ computers, error, missing }: { computers?: readonly UsageComputer[]; error?: string; missing: boolean }) {
  if (!computers) return <EmptyState title="Couldn’t load your computers" body={error} />
  if (!computers.length) return <EmptyState title="No computers yet" body="Pair a computer in Settings, and the limits of its providers show here." />
  if (!computers.some((computer) => computer.session)) return <EmptyState title="Your computers are offline" body="Open Mousse on one of them to see your limits." />
  return missing
    ? <EmptyState title="Couldn’t read your limits" body="Tap Refresh to try again." />
    : <EmptyState title="No limits to show" body="Sign in to a provider in Mousse on your computer, and its limits show here." />
}

/** One login: a line that names it, and a line for each limit. */
function Login({ card, now, busy }: { card: UsageCard; now: number; busy: boolean }) {
  // Old numbers from a computer that is being read again are about to be replaced.
  const old = card.old && (card.offline || !busy)
  const read = `ead ${agoWords(card.readAt, now)}`
  const on = `on ${card.computer}`
  return (
    <section className="usage-login" aria-label={[card.name, card.email, card.apart].filter(Boolean).join(', ')}>
      <div className="usage-login__head">
        <ProviderIcon providerId={card.provider} size={16} />
        <h2>{card.name}</h2>
        {card.plan && <span>{card.plan}</span>}
        {card.email && <span className="usage-login__email">{card.email}</span>}
        {card.apart && <span className="usage-login__email">{card.apart}</span>}
      </div>
      {old && <p className="usage-login__old">{card.offline ? `${card.computer} is offline · r${read}` : card.apart === on ? `R${read}` : `R${read} ${on}`}</p>}
      {card.limits.map((limit, index) => <Limit key={`${limit.id ?? limit.label}:${index}`} limit={limit} now={now} />)}
      {card.budgetLeft !== undefined && <Limit limit={{ label: 'Budget', left: card.budgetLeft }} now={now} />}
    </section>
  )
}

/** "5-hour limit" as "5-hour", which never breaks after its hyphen. */
const shortLabel = (label: string) => label.replace(/ limit$/i, '').replace(/-/g, '-\u2060')

function Limit({ limit, now }: { limit: UsageCard['limits'][number]; now: number }) {
  const left = Math.round(limit.left)
  // It reset after the numbers were read: what is left now is not known until they are read again.
  const reset = limit.resetsAt !== undefined && limit.resetsAt <= now
  return (
    <div className="usage-limit" data-tone={reset ? 'reset' : shareTone(limit.left)}>
      <span className="usage-limit__label" aria-hidden="true">{shortLabel(limit.label)}</span>
      <div className="usage-limit__track" role="meter" aria-label={limit.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={left} aria-valuetext={reset ? `${limit.label}: reset since it was read` : limitSpeech(limit, now)}>
        {!reset && <div style={{ width: `${limit.left}%` }} />}
      </div>
      <span className="usage-limit__left" aria-hidden="true">{reset ? '–' : `${left}%`}</span>
      <span className="usage-limit__reset" aria-hidden="true">{reset ? 'reset' : limit.resetsAt !== undefined && spanWords(limit.resetsAt - now)}</span>
    </div>
  )
}
