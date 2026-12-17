import { useEffect, useId, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { EngineConnectionInfo, EnginePerfSpan, EngineReach } from '../../net/engine/contract'
import type { EngineMousseConnection, JsPerfSpan } from '../../connection/engineConnection'
import { threadOpenReport } from '../../perf/threadOpen'
import { newThreadReport } from '../../perf/newThread'
import { errorMessage } from '../hooks/useAsync'
import { Button, IconButton, Notice, SectionHeading, TopBar } from '../components/primitives'
import { ChevronLeft, ChevronRight, Copy, Trash2, Zap } from '../components/icons'
import { Collapse } from '../components/Collapse'
import { ConnectionNotice } from '../components/ConnectionNotice'
import '../theme/pairing.css'
import { readLastCrash } from '../lib/crashLog'
import { reachText, withoutRelayAddresses } from '../../net/relayNames'

export type SpeedEngine = Pick<EngineMousseConnection, 'connectionInfo' | 'reaches' | 'probeDirectNow' | 'perfSpans' | 'forgetComputer'>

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
  let path = 'Not connected'
  if (info?.path === 'direct') path = info.directKind ? `Direct (${DIRECT_KIND[info.directKind]})` : 'Direct'
  else if (info?.path === 'relay') path = 'Relay'
  if (info?.connectMs !== undefined) path += ` · connected in ${info.connectMs} ms`
  const lines = [path]
  if (info?.changedAtMs !== undefined && info.change) {
    lines.push(`Since ${new Date(info.changedAtMs).toLocaleTimeString()}, ${CHANGE[info.change]}`)
  }
  if (info?.path === 'relay') {
    lines.push(`Direct: ${info.directProblem ?? (info.directFailed ? 'the direct path failed.' : 'looking for it on this network…')}`)
  }
  return lines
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

export function ConnectionSpeedScreen({ connection, identity, name, onBack, copy = copyText, refreshMs = 1000, lastCrash = readLastCrash }: ConnectionSpeedScreenProps) {
  const [{ data: info, failed: statusFailed }, setStatus] = useState<ReadState<EngineConnectionInfo>>({})
  const [{ data: reaches, failed: reachesFailed }, setReaches] = useState<ReadState<EngineReach[]>>({})
  const [{ data: report, failed: timingsFailed }, setReport] = useState<ReadState<string>>({})
  const [{ data: directProblem }, setDirectProblem] = useState<ReadState<{ raw: string; redacted: string }>>({})
  const refreshNow = useRef<() => Promise<void>>()
  const [probing, setProbing] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string>()
  const [forgetting, setForgetting] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const advancedId = useId()

  async function onForget() {
    setForgetting(true)
    setError(undefined)
    try {
      await connection.forgetComputer(identity)
      onBack?.()
    } catch (cause) {
      setError(errorMessage(cause))
      setForgetting(false)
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
          if (!live || request < settled) return
          settled = request
          setState((state) => ({ data: data ?? state.data }))
        } catch {
          if (!live || request < settled) return
          settled = request
          setState((state) => ({ ...state, failed: true }))
        }
      }
    }

    const readStatus = reader(setStatus)
    const readReaches = reader(setReaches)
    const readTimings = reader(setReport)
    const readDirectProblem = reader(setDirectProblem)
    const refresh = async () => {
      const nextStatus = Promise.resolve().then(() => connection.connectionInfo(identity))
      const nextReaches = Promise.resolve().then(() => connection.reaches(identity))
      await Promise.all([
        readStatus(() => nextStatus),
        readReaches(() => nextReaches),
        readDirectProblem(async () => {
          const [status, inventory] = await Promise.all([nextStatus, nextReaches])
          const raw = status.directProblem
          return raw ? { raw, redacted: withoutRelayAddresses(raw, inventory) } : undefined
        }),
        readTimings(async () => {
          const spans = await connection.perfSpans()
          const inventory = await nextReaches.catch(() => undefined)
          if (inventory) {
            const text = [perfReport(spans.engine, spans.js), ...threadOpenReport(), ...newThreadReport()].filter(Boolean).join('\n')
            return withoutRelayAddresses(text, inventory)
          }
        }),
      ])
    }
    refreshNow.current = refresh
    void refresh()
    const timer = refreshMs ? setInterval(() => void refresh(), refreshMs) : undefined
    return () => {
      live = false
      clearInterval(timer)
      refreshNow.current = undefined
    }
  }, [connection, identity, refreshMs])

  async function onProbe() {
    setProbing(true)
    setError(undefined)
    try {
      await connection.probeDirectNow(identity)
      await refreshNow.current?.()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setProbing(false)
    }
  }

  // Free-form diagnostics need the saved reaches to redact relay addresses.
  const plain = (text: string) => withoutRelayAddresses(text, reaches ?? [])
  const lines = connectionLines(info && {
    ...info,
    directProblem: directProblem?.raw === info.directProblem ? directProblem?.redacted : undefined,
  }).map(plain)

  async function onCopy() {
    if (!reaches) return
    const reachLines = reaches.map((r) => `reach ${r.kind} ${reachText(r)}${r.last ? ' (last)' : ''}`)
    const status = `status ${info ? info.kind : 'unknown'}`
    try {
      const crash = await lastCrash().catch(() => null)
      await copy(plain([`${name ?? identity}`, status, ...lines, ...reachLines, report, crash ? `Last crash on this phone:\n${crash}` : ''].filter(Boolean).join('\n')))
      setCopied(true)
    } catch (cause) {
      setError(errorMessage(cause))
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
            onRetry={() => void refreshNow.current?.()}
          />}
        </section>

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

        {/* The phone looks for a direct path by itself; asking at once and the raw timings are for diagnosing. */}
        <div className="m-set-fold m-conn__fold">
          <button type="button" className="m-set-fold__toggle" aria-expanded={advanced} aria-controls={advancedId} onClick={() => setAdvanced((value) => !value)}>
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

        {info?.kind === 'removed' && <Notice>Removed by this computer — forget it here, then pair again.</Notice>}

        <Button block variant="danger" icon={<Trash2 size={18} />} busy={forgetting} onClick={() => void onForget()}>Forget this computer</Button>

        {error && <Notice>{error}</Notice>}
      </div>
    </main>
  )
}
