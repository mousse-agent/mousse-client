import { useCallback, useEffect, useId, useState } from 'react'
import type { EngineConnectionInfo, EnginePerfSpan, EngineReach } from '../../net/engine/contract'
import type { EngineMousseConnection, JsPerfSpan } from '../../connection/engineConnection'
import { threadOpenReport } from '../../perf/threadOpen'
import { newThreadReport } from '../../perf/newThread'
import { errorMessage } from '../hooks/useAsync'
import { Button, IconButton, Notice, SectionHeading, TopBar } from '../components/primitives'
import { ChevronLeft, ChevronRight, Copy, Trash2, Zap } from '../components/icons'
import { Collapse } from '../components/Collapse'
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

export function ConnectionSpeedScreen({ connection, identity, name, onBack, copy = copyText, refreshMs = 1000, lastCrash = readLastCrash }: ConnectionSpeedScreenProps) {
  const [info, setInfo] = useState<EngineConnectionInfo>()
  const [reaches, setReaches] = useState<EngineReach[]>([])
  const [report, setReport] = useState('')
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

  const refresh = useCallback(async () => {
    try {
      const [nextInfo, nextReaches, spans] = await Promise.all([
        connection.connectionInfo(identity),
        connection.reaches(identity),
        connection.perfSpans(),
      ])
      setInfo(nextInfo)
      setReaches(nextReaches)
      setReport([perfReport(spans.engine, spans.js), ...threadOpenReport(), ...newThreadReport()].filter(Boolean).join('\n'))
    } catch (cause) {
      setError(errorMessage(cause))
    }
  }, [connection, identity])

  useEffect(() => {
    void refresh()
    if (!refreshMs) return
    const timer = setInterval(() => void refresh(), refreshMs)
    return () => clearInterval(timer)
  }, [refresh, refreshMs])

  async function onProbe() {
    setProbing(true)
    setError(undefined)
    try {
      await connection.probeDirectNow(identity)
      await refresh()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setProbing(false)
    }
  }

  // A relay's address never shows or leaves the phone: every line below goes through this.
  const plain = (text: string) => withoutRelayAddresses(text, reaches)
  const lines = connectionLines(info).map(plain)

  async function onCopy() {
    try {
      const crash = await lastCrash().catch(() => null)
      await copy(plain([connectionCopyLines(name ?? identity, info, reaches), report, crash ? `Last crash on this phone:\n${crash}` : ''].filter(Boolean).join('\n')))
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
          <p className="m-conn__line" data-testid="speed-status">{info ? STATUS_LABEL[info.kind] : 'Loading…'}</p>
          <p className="m-conn__path" data-testid="speed-path">{lines[0]}</p>
          {lines.slice(1).map((line) => <p key={line} className="m-conn__line">{line}</p>)}
        </section>

        <section aria-label="Saved reaches">
          <SectionHeading>Saved reaches</SectionHeading>
          {reaches.length ? (
            <ul className="m-conn__list">
              {reaches.map((r) => (
                <li key={`${r.kind}:${r.host}`}><strong>{r.kind}</strong><span>{reachText(r)}{r.last ? ' · last used' : ''}</span></li>
              ))}
            </ul>
          ) : <p className="m-conn__line">None saved yet.</p>}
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
                <SectionHeading action={<Button variant="ghost" icon={<Copy size={16} />} onClick={() => void onCopy()}>{copied ? 'Copied' : 'Copy diagnostics'}</Button>}>Speed log</SectionHeading>
                <pre className="m-conn__report" data-testid="speed-report">{report ? plain(report) : 'No timings yet.'}</pre>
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
