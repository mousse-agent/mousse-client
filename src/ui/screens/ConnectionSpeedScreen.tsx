import { useEffect, useId, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { EngineConnectionInfo, EnginePerfSpan, EngineReach } from '../../net/engine/contract'
import type { EngineMousseConnection, JsPerfSpan } from '../../connection/engineConnection'
import { threadOpenReport } from '../../perf/threadOpen'
import { newThreadReport } from '../../perf/newThread'
import { errorMessage } from '../hooks/useAsync'
import { Button, IconButton, Notice, SectionHeading, TopBar } from '../components/primitives'
import { ChevronLeft, ChevronRight, Copy, Trash2, Zap } from '../components/icons'
import { ConnectionRoutes } from './ConnectionRoutes'
import { Collapse } from '../components/Collapse'
import { Sheet } from '../components/Sheet'
import { computerProblem } from '../../connection/accountComputers'
import { ConnectionNotice } from '../components/ConnectionNotice'
import '../theme/pairing.css'
import { readLastCrash } from '../lib/crashLog'
import { reachText, redactConnectionDiagnostics, withoutRelayAddresses } from '../../net/relayNames'

export type SpeedEngine = Pick<EngineMousseConnection, 'connectionInfo' | 'reaches' | 'probeDirectNow' | 'perfSpans' | 'forgetComputer'> & Partial<Pick<EngineMousseConnection, 'peerSnapshot' | 'onPeerStatesChange' | 'editRoute' | 'addRoute'>>

const STATUS_LABEL: Record<EngineConnectionInfo['kind'], string> = {
  connected: 'Connected',
  connecting: 'Connecting',
  offline: 'Offline',
  removed: 'Removed',
}

const DIRECT_KIND: Record<NonNullable<EngineConnectionInfo['directKind']>, string> = {
  lan: 'LAN',
  tailnet: 'Tailnet',
  public: 'Public',
  tunnel: 'Tunnel',
  quic: 'QUIC',
}

const CHANGE: Record<NonNullable<EngineConnectionInfo['change']>, string> = {
  connected: 'connected',
  network_changed: 'connected after the network changed',
  found_direct: 'moved off the relay: found the computer directly',
  direct_lost: 'back on the relay: the direct path ended',
}

/** The path line, when and why it last changed, and on the relay why it is not direct. */
export function connectionLines(info: EngineConnectionInfo | undefined): string[] {
  if (info?.kind !== 'connected' || (info.path !== 'direct' && info.path !== 'relay')) return ['Not connected']
  let path = 'Relay'
  if (info.path === 'direct') path = info.directKind ? `Direct (${DIRECT_KIND[info.directKind]})` : 'Direct'
  else if (info.relayKind === 'mousse') path = 'Connected through Mousse relay (your Mousse ID)'
  if (info.connectMs !== undefined) path += ` · connected in ${info.connectMs} ms`
  const lines = [path]
  if (info.changedAtMs !== undefined && info.change) {
    lines.push(`Since ${new Date(info.changedAtMs).toLocaleTimeString()}, ${CHANGE[info.change]}`)
  }
  if (info.path === 'relay') {
    lines.push(`Direct: ${info.directProblem ?? (info.directFailed ? 'the direct path failed.' : 'looking for it on this network…')}`)
  }
  return lines
}

/**
 * The engine's spans for one computer. The engine keys a computer's rows by the first 8 characters of its identity
 * (`perf::short`); rows of other computers are left out, so their addresses never show under this computer's name.
 */
export function spansFor(spans: EnginePerfSpan[], identity: string): EnginePerfSpan[] {
  const key = identity.slice(0, 8)
  return spans.filter((span) => span.subject === key)
}

export function perfReport(engine: EnginePerfSpan[], js: JsPerfSpan[]): string {
  const rows: string[] = []
  for (const span of engine) {
    const total = span.marks.length ? span.marks[span.marks.length - 1].elapsedMs : 0
    const marks = span.marks.map((m) => `${m.label}=${m.elapsedMs}ms`).join(' ')
    const notes = span.notes.length ? ` [${span.notes.join('; ')}]` : ''
    rows.push(`${span.name}${span.subject ? ` ${span.subject}` : ''} ${total}ms calls=${span.calls} in=${span.bytesIn} out=${span.bytesOut} ${marks}${notes}`.trim())
  }
  for (const span of js) {
    rows.push(`js ${span.name}${span.subject ? ` ${span.subject}` : ''} ${span.durationMs ?? '…'}ms${span.error ? ` error=${span.error}` : ''}`)
  }
  return rows.join('\n')
}

/**
 * The connection part of Copy diagnostics: the computer, its status, the path lines and the saved reaches, with every
 * relay address that may not show replaced by the relay's name. A problem report adds it (cleaned again) when the
 * person includes diagnostics.
 */
export function connectionCopyLines(name: string, info: EngineConnectionInfo | undefined, reaches: readonly EngineReach[]): string {
  const reachLines = reaches.map((r) => `reach ${r.kind} ${reachText(r)}${r.last ? ' (last)' : ''}`)
  const status = `status ${info ? info.kind : 'unknown'}`
  return withoutRelayAddresses([name, status, ...connectionLines(info), ...reachLines].join('\n'), reaches)
}

async function copyText(text: string): Promise<void> {
  await navigator.clipboard.writeText(text)
}

export interface ConnectionSpeedScreenProps {
  connection: SpeedEngine
  identity: string
  name?: string
  onBack?(): void
  copy?: (text: string) => Promise<void>
  refreshMs?: number
  /** The phone's last crash, added to the diagnostics when there is one. */
  lastCrash?: () => Promise<string | null>
}

interface ReadState<T> {
  data?: T
  failed?: boolean
}

export function ConnectionSpeedScreen(props: ConnectionSpeedScreenProps) {
  const [advanced, setAdvanced] = useState(false)
  return <ComputerConnectionDetails key={props.identity} {...props} advanced={advanced} toggleAdvanced={() => setAdvanced((value) => !value)} />
}

function ComputerConnectionDetails({ connection, identity, name, onBack, copy = copyText, refreshMs = 1000, lastCrash = readLastCrash, advanced, toggleAdvanced }: ConnectionSpeedScreenProps & { advanced: boolean; toggleAdvanced(): void }) {
  const [{ data: info, failed: statusFailed }, setStatus] = useState<ReadState<EngineConnectionInfo>>({})
  const [{ data: reaches, failed: reachesFailed }, setReaches] = useState<ReadState<EngineReach[]>>({})
  const [{ failed: timingsFailed }, setTimingsRead] = useState<ReadState<undefined>>({})
  const [{ data: report }, setReport] = useState<ReadState<string>>({})
  const [{ data: directProblem }, setDirectProblem] = useState<ReadState<{ raw: string; redacted: string }>>({})
  const refreshNow = useRef<() => Promise<void>>()
  const retryStatus = useRef<() => Promise<void>>()
  const active = useRef(false)
  const copyReport = useRef<{ text: string; reaches: EngineReach[] }>()
  const [probing, setProbing] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string>()
  const [removing, setRemoving] = useState(false)
  const [asking, setAsking] = useState(false)
  const advancedId = useId()

  useLayoutEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  async function onRemove() {
    setRemoving(true)
    setError(undefined)
    try {
      await connection.forgetComputer(identity)
      if (active.current) onBack?.()
    } catch (cause) {
      if (!active.current) return
      setAsking(false)
      setError(errorMessage(cause))
      setRemoving(false)
    }
  }

  useEffect(() => {
    let live = true

    function reader<T>(setState: Dispatch<SetStateAction<ReadState<T>>>) {
      let started = 0
      let settled = 0
      return async (load: () => Promise<T | undefined>) => {
        const request = ++started
        try {
          const data = await load()
          if (!active.current || !live || request < settled) return
          settled = request
          setState((state) => ({ data: data ?? state.data }))
        } catch {
          if (!active.current || !live || request < settled) return
          settled = request
          setState((state) => ({ ...state, failed: true }))
        }
      }
    }

    const readStatus = reader(setStatus)
    const readReaches = reader(setReaches)
    const readTimings = reader(setTimingsRead)
    const readReport = reader(setReport)
    const readDirectProblem = reader(setDirectProblem)
    const loadStatus = () => Promise.resolve().then(() => connection.connectionInfo(identity))
    // The reaches last read successfully, to redact a direct-path reason read again on its own (Retry). A failed
    // reaches read keeps the previous ones.
    let lastReaches: EngineReach[] | undefined
    const directProblemOf = async (nextStatus: Promise<EngineConnectionInfo>, nextReaches: Promise<EngineReach[]>) => {
      const [status, inventory] = await Promise.all([nextStatus, nextReaches])
      const raw = status.directProblem
      return raw ? { raw, redacted: redactConnectionDiagnostics(raw, inventory) } : undefined
    }
    const refresh = async () => {
      const nextStatus = loadStatus()
      const nextReaches = Promise.resolve().then(() => connection.reaches(identity))
      nextReaches.then((inventory) => { if (live) lastReaches = inventory }, () => {})
      const nextTimings = Promise.resolve().then(() => connection.perfSpans())
      await Promise.all([
        readStatus(() => nextStatus),
        readReaches(() => nextReaches),
        readTimings(() => nextTimings.then(() => undefined)),
        readDirectProblem(() => directProblemOf(nextStatus, nextReaches)),
        readReport(async () => {
          const [spans, inventory] = await Promise.all([nextTimings, nextReaches])
          const text = [perfReport(spansFor(spans.engine, identity), spans.js), ...threadOpenReport(), ...newThreadReport()].filter(Boolean).join('\n')
          return redactConnectionDiagnostics(text, inventory)
        }),
      ])
    }
    refreshNow.current = refresh
    retryStatus.current = async () => {
      const nextStatus = loadStatus()
      const inventory = lastReaches
      await Promise.all([
        readStatus(() => nextStatus),
        ...(inventory ? [readDirectProblem(() => directProblemOf(nextStatus, Promise.resolve(inventory)))] : []),
      ])
    }
    void refresh()
    const timer = refreshMs ? setInterval(() => void refresh(), refreshMs) : undefined
    return () => {
      live = false
      clearInterval(timer)
      refreshNow.current = undefined
      retryStatus.current = undefined
    }
  }, [connection, identity, refreshMs])

  async function onProbe() {
    setProbing(true)
    setError(undefined)
    try {
      await connection.probeDirectNow(identity)
      if (active.current) await refreshNow.current?.()
    } catch (cause) {
      if (active.current) setError(errorMessage(cause))
    } finally {
      if (active.current) setProbing(false)
    }
  }

  const peer = connection.peerSnapshot?.()?.get(identity)
  const onAccount = !!peer?.account
  const diagnosticReaches = reachesFailed ? undefined : reaches
  const plain = (text: string) => redactConnectionDiagnostics(text, diagnosticReaches ?? [])
  const copyInfo = info && {
    ...info,
    relayKind: statusFailed ? undefined : info.relayKind,
    directProblem: directProblem?.raw === info.directProblem ? directProblem?.redacted : undefined,
  }
  const lines = connectionLines(copyInfo).map(plain)

  useLayoutEffect(() => {
    const reachLines = reaches?.map((r) => `reach ${r.kind} ${reachText(r)}${r.last ? ' (last)' : ''}`) ?? []
    const status = `status ${info?.kind ?? 'unknown'}${info && statusFailed ? ' (last known)' : ''}`
    const text = [plain(name ?? identity), status, ...lines,
      withoutRelayAddresses(reachLines.join('\n'), reaches ?? []), report && plain(report)]
      .filter(Boolean).join('\n')
    copyReport.current = reaches && { text, reaches: diagnosticReaches ?? [] }
  })

  async function onCopy() {
    if (!copyReport.current) return
    try {
      const crash = await lastCrash().catch(() => null)
      if (!active.current) return
      const current = copyReport.current
      if (!current) return
      const crashReport = crash ? `\nLast crash on this phone:\n${redactConnectionDiagnostics(crash, current.reaches)}` : ''
      await copy(current.text + crashReport)
      if (active.current) setCopied(true)
    } catch (cause) {
      if (active.current) setError(errorMessage(cause))
    }
  }

  return (
    <main className="m-screen">
      <TopBar
        title="Connection and speed"
        subtitle={name}
        leading={onBack && <IconButton label="Back" onClick={onBack}><ChevronLeft size={20} /></IconButton>}
      />
      <div className="m-conn">
        <section aria-label="Connection">
          <p className="m-conn__line" data-testid="speed-status">{info ? STATUS_LABEL[info.kind] : statusFailed ? 'Status unavailable' : 'Loading…'}</p>
          {info && <>
            <p className="m-conn__path" data-testid="speed-path">{lines[0]}</p>
            {lines.slice(1).map((line) => <p key={line} className="m-conn__line">{line}</p>)}
          </>}
          {statusFailed && <ConnectionNotice
            name={name ?? identity}
            view={{ link: 'error', error: 'Couldn’t read the connection status.' }}
            note={info ? 'Showing the last known status.' : undefined}
            onRetry={() => void retryStatus.current?.()}
          />}
        </section>

        {connection.addRoute && connection.editRoute && connection.peerSnapshot && connection.onPeerStatesChange ? (
          <ConnectionRoutes
            identity={identity}
            snapshot={connection.peerSnapshot}
            subscribe={connection.onPeerStatesChange}
            addRoute={(kind, address) => connection.addRoute!(identity, kind, address)}
            editRoute={(id, edit) => connection.editRoute!(identity, id, edit)}
          />
        ) : (
        <section aria-label="Saved reaches">
          <SectionHeading>Saved reaches</SectionHeading>
          {reaches?.length ? (
            <ul className="m-conn__list">
              {reaches.map((r) => (
                <li key={`${r.kind}:${r.host}`}><strong>{r.kind}</strong><span>{reachText(r)}{r.last ? ' · last used' : ''}</span></li>
              ))}
            </ul>
          ) : reaches && <p className="m-conn__line">None saved yet.</p>}
          {reachesFailed && <p className="m-conn__line">Couldn’t read saved reaches.</p>}
          {!reaches && !reachesFailed && <p className="m-conn__line">Loading…</p>}
        </section>

        )}

        {/* The phone looks for a direct path by itself; asking at once and the raw timings are for diagnosing. */}
        <div className="m-set-fold m-conn__fold">
          <button type="button" className="m-set-fold__toggle" aria-expanded={advanced} aria-controls={advancedId} onClick={toggleAdvanced}>
            <span>Advanced diagnostics</span>
            <ChevronRight size={16} className="m-set-fold__chevron" aria-hidden="true" />
          </button>
          <Collapse open={advanced}>
            <div id={advancedId} className="m-conn__advanced">
              {info?.path !== 'direct' && (
                <Button variant="secondary" block icon={<Zap size={18} />} busy={probing} onClick={() => void onProbe()}>Try direct now</Button>
              )}
              <section aria-label="Speed log">
                <SectionHeading action={<Button variant="ghost" icon={<Copy size={16} />} disabled={!reaches} onClick={() => void onCopy()}>{copied ? 'Copied' : 'Copy diagnostics'}</Button>}>Speed log</SectionHeading>
                {reaches && report !== undefined && <pre className="m-conn__report" data-testid="speed-report">{report ? plain(report) : 'No timings yet.'}</pre>}
                {timingsFailed && <p className="m-conn__line">Couldn’t read timings.</p>}
                {!timingsFailed && (report === undefined || !reaches) && <p className="m-conn__line">{reachesFailed ? 'Timings unavailable.' : 'Loading…'}</p>}
              </section>
            </div>
          </Collapse>
        </div>

        {info?.kind === 'offline' && peer?.reason && peer.reason !== 'access_denied' && computerProblem(peer.reason) && (
          <Notice>{computerProblem(peer.reason)}</Notice>
        )}
        {(info?.kind === 'removed' || (info?.kind === 'offline' && peer?.reason === 'access_denied')) && (
          <Notice>{`${name ?? 'This computer'} doesn’t let this phone in. Pair it again, or remove it here.`}</Notice>
        )}

        <Button block variant="danger" icon={<Trash2 size={18} />} onClick={() => setAsking(true)}>Remove this computer</Button>
        <Sheet open={asking} title={`Remove ${name ?? 'this computer'}?`} onClose={() => setAsking(false)} dismissible={!removing}>
          <div className="m-route-form">
            <p>{onAccount
              ? 'This phone and the computer let go of each other. It stays on your Mousse ID for your other devices. To use it from this phone again, pair them with a code.'
              : 'This phone and the computer let go of each other. To use it again, pair them once more.'}</p>
            <div className="m-route-form__actions">
              <Button disabled={removing} onClick={() => setAsking(false)}>Cancel</Button>
              <Button variant="danger" busy={removing} onClick={() => void onRemove()}>Remove</Button>
            </div>
          </div>
        </Sheet>

        {error && <Notice>{plain(error)}</Notice>}
      </div>
    </main>
  )
}
