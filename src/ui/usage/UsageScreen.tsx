// The Usage limits page, opened from the gauge in the home bar: what can be used now. A line per account and model, its
// 5-hour limit beside its weekly one, in three groups by the lower of the two. A computer is named only where it matters:
// what it could not read, or that it is offline and its numbers are old.
import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { isLimited } from '../../net/accessByPerson'
import { EmptyState } from '../components/EmptyState'
import { ChevronLeft, RefreshCw } from '../components/icons'
import { IconButton, Spinner, TopBar } from '../components/primitives'
import { ProviderIcon } from '../components/providerIcons'
import { useComputers, useComputerViews } from '../hooks/connection'
import { isOffline, threadComputers } from '../lib/newThread'
import { useRouter } from '../state/router'
import { agoWords, limitGroups, limitSpeech, shareTone, spanWords, UsageStore, type LimitCell, type LimitLine, type UsageComputer, type UsageView } from './usage'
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
    if (view?.link === 'removed' || isLimited(view?.access)) return []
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
  const groups = limitGroups(view.cards, now)
  const offline = [...new Set(view.cards.filter((card) => card.offline).map((card) => card.computer))]
  return (
    <main className="m-screen">
      <TopBar
        leading={<IconButton label="Back" onClick={onBack}><ChevronLeft size={22} /></IconButton>}
        title="Usage limits"
        trailing={<IconButton label="Refresh" disabled={busy} onClick={() => { onRefresh?.(); refresh() }}><RefreshCw size={20} className={busy ? 'm-spinner' : undefined} /></IconButton>}
      />
      <div className="m-scroll" data-overscroll=""><div className="m-content usage-page" aria-busy={waiting}>
        {groups.length > 0 && (
          <div className="usage-list">
            {groups.map(({ title, lines }, index) => (
              <section key={title} className="usage-group" aria-label={title}>
                <h2>{title}</h2>
                {index === 0 && <><span className="usage-head" aria-hidden="true">5h</span><span className="usage-head" aria-hidden="true">Week</span></>}
                {lines.map((line, place) => <Line key={[line.card.provider, line.card.title, line.model, place].join()} line={line} now={now} busy={busy} />)}
              </section>
            ))}
          </div>
        )}
        {!groups.length && (waiting
          ? <div className="m-loading"><Spinner label="Reading your limits" /></div>
          : <Nothing computers={computers} error={error} missing={view.missing.length > 0} />)}
        {offline.length > 0 && <p className="usage-foot">{`${offline.join(', ')} ${offline.length > 1 ? 'are' : 'is'} offline.`}</p>}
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

/** One account, or one of its models, and what is left of each of its limits. */
function Line({ line: { card, model, short, long }, now, busy }: { line: LimitLine; now: number; busy: boolean }) {
  // Old numbers from a computer that is being read again are about to be replaced.
  const old = card.old && (card.offline || !busy) ? agoWords(card.readAt, now) : undefined
  const spoken = [card.name, card.email, card.apart, model, old && `read ${old} on ${card.computer}`]
  const tall = [...short, ...long].some((cell) => cell.window)
  return (
    <div className="usage-line" data-tall={tall || undefined} role="group" aria-label={spoken.filter(Boolean).join(', ')}>
      <ProviderIcon providerId={card.provider} size={16} />
      <div className="usage-who" aria-hidden="true">
        <span>{card.title}</span>
        {card.apart && <small>{card.apart}</small>}
        {(model || old) && <small>{model}{model && old && ' · '}{old && <span className="usage-old">{old}</span>}</small>}
      </div>
      {[short, long].map((cells, column) => (
        <div key={column} className="usage-cells">{cells.map((cell) => <Cell key={cell.label} cell={cell} now={now} />)}</div>
      ))}
    </div>
  )
}

function Cell({ cell, now }: { cell: LimitCell; now: number }) {
  const { label, window, left, resetsAt } = cell
  // Without a number it reset after it was read: what is left now is not known until it is read again.
  const known = left !== undefined
  return (
    <div className="usage-cell" data-tone={known ? shareTone(left) : undefined} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={left ?? 0} aria-valuetext={known ? limitSpeech({ label, left, resetsAt }, now) : `${label}: reset since it was read`}>
      <div className="usage-cell__left"><b>{known ? `${left}%` : '–'}</b><small>{!known ? 'reset' : left < 100 && resetsAt !== undefined && spanWords(resetsAt - now)}</small></div>
      <div className="usage-cell__bar"><div style={{ width: `${left ?? 0}%` }} /></div>
      {window && <small>{window}</small>}
    </div>
  )
}
