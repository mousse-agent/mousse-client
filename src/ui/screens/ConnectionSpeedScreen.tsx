import { useCallback, useEffect, useState } from 'react'
import type { EngineConnectionInfo, EnginePerfSpan, EngineReach } from '../../net/engine/contract'
import type { EngineMousseConnection, JsPerfSpan } from '../../connection/engineConnection'
import { threadOpenReport } from '../../perf/threadOpen'
import { errorMessage } from '../hooks/useAsync'
import { Button, IconButton, Notice, SectionHeading, TopBar } from '../components/primitives'
import { ChevronLeft, Copy, Trash2, Zap } from '../components/icons'
import '../theme/pairing.css'
import { readLastCrash } from '../lib/crashLog'

export type SpeedEngine = Pick<EngineMousseConnection, 'connectionInfo' | 'reaches' | 'probeDirectNow' | 'perfSpans' | 'forgetComputer'>
  & Partial<Pick<EngineMousseConnection, 'directQuic' | 'setDirectQuic'>>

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

export function ConnectionSpeedScreen({ connection, identity, name, onBack, copy = copyText, refreshMs = 1000, lastCrash = readLastCrash }: ConnectionSpeedScreenProps) {
  const [info, setInfo] = useState<EngineConnectionInfo>()
  const [reaches, setReaches] = useState<EngineReach[]>([])
  const [report, setReport] = useState('')
  const [probing, setProbing] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string>()
  const [forgetting, setForgetting] = useState(false)
  const [quic, setQuic] = useState<boolean>()
  const [switching, setSwitching] = useState(false)

  useEffect(() => {
    if (!connection.directQuic) return
    let live = true
    connection.directQuic().then((on) => { if (live) setQuic(on) }, () => undefined)
    return () => { live = false }
  }, [connection])

  async function onQuic() {
    if (!connection.setDirectQuic || quic === undefined) return
    setSwitching(true)
    setError(undefined)
    try {
      setQuic(await connection.setDirectQuic(!quic))
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setSwitching(false)
    }
  }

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
      setReport([perfReport(spans.engine, spans.js), ...threadOpenReport()].filter(Boolean).join('\n'))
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

  const lines = connectionLines(info)

  async function onCopy() {
    const reachLines = reaches.map((r) => `reach ${r.kind} ${r.host}${r.last ? ' (last)' : ''}`)
    const status = `status ${info ? info.kind : 'unknown'}`
    try {
      const crash = await lastCrash().catch(() => null)
      await copy([`${name ?? identity}`, status, ...lines, ...reachLines, report, crash ? `Last crash on this phone:\n${crash}` : ''].filter(Boolean).join('\n'))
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

        {info?.path !== 'direct' && (
          <Button variant="primary" block icon={<Zap size={18} />} busy={probing} onClick={() => void onProbe()}>Try direct now</Button>
        )}

        <section aria-label="Saved reaches">
          <SectionHeading>Saved reaches</SectionHeading>
          {reaches.length ? (
            <ul className="m-conn__list">
              {reaches.map((r) => (
                <li key={`${r.kind}:${r.host}`}><strong>{r.kind}</strong><span>{r.host}{r.last ? ' · last used' : ''}</span></li>
              ))}
            </ul>
          ) : <p className="m-conn__line">None saved yet.</p>}
        </section>

        {quic !== undefined && (
          <section aria-label="Direct QUIC">
            <SectionHeading action={<Button variant="ghost" busy={switching} onClick={() => void onQuic()}>{quic ? 'Turn off' : 'Turn on'}</Button>}>Direct QUIC</SectionHeading>
            <p className="m-conn__line" data-testid="speed-quic">
              {quic
                ? 'On. Through the relay, this phone also tries a direct UDP path to your own computers. Applies from the next relay connection.'
                : 'Off. Experimental: when on, this phone tries a direct UDP path to your own computers it reaches through the relay.'}
            </p>
          </section>
        )}

        <section aria-label="Speed log">
          <SectionHeading action={<Button variant="ghost" icon={<Copy size={16} />} onClick={() => void onCopy()}>{copied ? 'Copied' : 'Copy diagnostics'}</Button>}>Speed log</SectionHeading>
          <pre className="m-conn__report" data-testid="speed-report">{report || 'No timings yet.'}</pre>
        </section>

        {info?.kind === 'removed' && <Notice>Removed by this computer — forget it here, then pair again.</Notice>}

        <Button block variant="danger" icon={<Trash2 size={18} />} busy={forgetting} onClick={() => void onForget()}>Forget this computer</Button>

        {error && <Notice>{error}</Notice>}
      </div>
    </main>
  )
}
