// What a report on this phone knows about the person, so it can take it out: the names of their computers, projects,
// threads, chats and bots, and the addresses the phone reaches their computers at. Also the diagnostics the person may
// add: the app and system versions, each computer's connection lines (Settings › Connection and speed › Copy
// diagnostics, without its speed log) and the phone's last crash, all cleaned before they are shown.
import { isEngineConnection } from '../../connection/createEngineConnection'
import type { ComputerStore } from '../../connection/computerStore'
import type { Computer, MousseConnection } from '../../connection/types'
import type { EngineReach } from '../../net/engine/contract'
import { cleanReportText, cleanStack, type CleanContext, type CleanName, type ReportDiagnostics } from '../../reports/draft'
import { connectionCopyLines, type SpeedEngine } from '../screens/ConnectionSpeedScreen'
import { readLastCrash } from '../lib/crashLog'

/** The engine's connection calls, or the demo build's made-up ones. */
function speedEngine(connection: MousseConnection): Pick<SpeedEngine, 'connectionInfo' | 'reaches'> | undefined {
  if (isEngineConnection(connection)) return connection
  return (connection as { speedDemo?: SpeedEngine }).speedDemo
}

/** `Android 15`, `iOS 18.1`, or the browser's system. */
export function systemText(userAgent: string): string {
  const android = /Android\s+([\d.]+)/.exec(userAgent)
  if (android) return `Android ${android[1]}`
  const ios = /(?:iPhone|iPad|iPod).*?OS\s+([\d_]+)/.exec(userAgent)
  if (ios) return `iOS ${ios[1].replace(/_/g, '.')}`
  if (/Windows/.test(userAgent)) return 'Windows'
  if (/Mac OS X/.test(userAgent)) return 'macOS'
  if (/Linux/.test(userAgent)) return 'Linux'
  return 'Unknown'
}

/** `WebView 131`: the major version of the page's engine only. */
export function runtimeText(userAgent: string): string | undefined {
  const chrome = /Chrome\/(\d+)/.exec(userAgent)
  if (chrome) return `${/; wv\)/.test(userAgent) ? 'WebView' : 'Chrome'} ${chrome[1]}`
  const safari = /Version\/(\d+)[.\d]* .*Safari/.exec(userAgent)
  return safari ? `Safari ${safari[1]}` : undefined
}

export interface ReportContextInput {
  connection: MousseConnection
  computers: readonly Computer[]
  /** A computer's store, read without connecting. */
  store?(nodeId: string): ComputerStore
  userAgent?: string
  lastCrash?(): Promise<string | null>
}

export interface ReportContext {
  clean: CleanContext
  diagnostics: ReportDiagnostics
}

/** The names and addresses to take out of a report, and its diagnostics, cleaned. Never rejects. */
export async function readReportContext(input: ReportContextInput): Promise<ReportContext> {
  const engine = speedEngine(input.connection)
  const desktops = input.computers.filter((computer) => computer.kind === 'computer')
  const names: CleanName[] = []
  for (const computer of input.computers) {
    names.push({ text: computer.name, as: '[computer]' }, { text: computer.nodeId, as: '[computer]' })
    const lists = input.store?.(computer.nodeId).view().lists
    if (!lists) continue
    for (const project of lists.projects) {
      names.push({ text: project.name, as: '[project]' })
      if (project.path) names.push({ text: project.path, as: '[folder]' })
    }
    for (const thread of lists.threads) names.push({ text: thread.title, as: '[thread]' }, { text: thread.id, as: '[thread]' })
    for (const chat of lists.chats) names.push({ text: chat.name, as: '[thread]' })
    for (const bot of lists.bots) names.push({ text: bot.name, as: '[bot]' })
  }
  // Each computer's saved ways in, for its connection lines and to take their addresses out of everything.
  const reached = await Promise.all(desktops.map(async (computer) => {
    if (!engine) return { computer, reaches: [] as EngineReach[] }
    const [info, reaches] = await Promise.all([
      engine.connectionInfo(computer.nodeId).catch(() => undefined),
      engine.reaches(computer.nodeId).catch(() => [] as EngineReach[]),
    ])
    return { computer, info, reaches }
  }))
  const clean: CleanContext = { names, addresses: reached.flatMap((entry) => entry.reaches.map((reach) => reach.host)) }
  const userAgent = input.userAgent ?? globalThis.navigator?.userAgent ?? ''
  const crash = await (input.lastCrash ?? readLastCrash)().catch(() => null)
  const runtime = runtimeText(userAgent)
  const diagnostics: ReportDiagnostics = {
    app: `Mousse for phones ${__APP_VERSION__}`,
    os: systemText(userAgent),
    ...(runtime ? { runtime } : {}),
    connections: engine
      ? reached.map((entry) => cleanReportText(connectionCopyLines(entry.computer.name, 'info' in entry ? entry.info : undefined, entry.reaches), clean))
      : [],
    ...(crash ? { crash: cleanStack(crash, clean) } : {}),
  }
  return { clean, diagnostics }
}
