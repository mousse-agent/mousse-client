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
  /**
   * The whole context, still on its way: this one went on without the computers' addresses and connection lines because
   * they took longer than the limit. The sheet takes it when it lands, and File waits for it.
   */
  later?: Promise<ReportContext>
}

/**
 * How long the sheet waits for the computers' addresses, connection lines and last crash before it shows the draft
 * without them (`contextMs`), and how long File waits for addresses still on their way before it says so instead of
 * sending (`fileWaitMs`). Tests shorten them.
 */
export const REPORT_TIMING = { contextMs: 3_000, fileWaitMs: 5_000 }

/** The diagnostics that need nothing read: the app and system versions. */
function baseDiagnostics(userAgent: string): ReportDiagnostics {
  const runtime = runtimeText(userAgent)
  return { app: `Mousse for phones ${__APP_VERSION__}`, os: systemText(userAgent), ...(runtime ? { runtime } : {}), connections: [] }
}

/** `promise`, or `fallback` once `ms` have passed. */
export function within<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<T>((resolve) => { timer = setTimeout(() => resolve(fallback), ms) })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

/**
 * The names and addresses to take out of a report, and its diagnostics, cleaned. Never rejects, and answers within
 * `timeoutMs`, so the draft is never stuck on "Preparing". When the computers' addresses take longer, it answers with
 * the names it has and `later`, the whole context, which still comes: a draft never goes without the addresses.
 */
export async function readReportContext(input: ReportContextInput, timeoutMs = REPORT_TIMING.contextMs): Promise<ReportContext> {
  const userAgent = input.userAgent ?? globalThis.navigator?.userAgent ?? ''
  const names = namesToClean(input)
  const full = readAll(input, names, userAgent, timeoutMs)
  const early = await within<ReportContext | undefined>(full, timeoutMs, undefined)
  return early ?? { clean: { names, addresses: [] }, diagnostics: baseDiagnostics(userAgent), later: full }
}

/**
 * The computer, project, thread, chat and bot names the phone knows, and the computers' ids. A computer whose store
 * can't be read still gives its own name and id; the others are read as usual.
 */
function namesToClean(input: ReportContextInput): CleanName[] {
  const names: CleanName[] = []
  for (const computer of input.computers) {
    names.push({ text: computer.name, as: '[computer]' }, { text: computer.nodeId, as: '[computer]' })
    try {
      const lists = input.store?.(computer.nodeId).view().lists
      if (!lists) continue
      for (const project of lists.projects) {
        names.push({ text: project.name, as: '[project]' })
        if (project.path) names.push({ text: project.path, as: '[folder]' })
      }
      for (const thread of lists.threads) names.push({ text: thread.title, as: '[thread]' }, { text: thread.id, as: '[thread]' })
      for (const chat of lists.chats) names.push({ text: chat.name, as: '[thread]' })
      for (const bot of lists.bots) names.push({ text: bot.name, as: '[bot]' })
    } catch {
      // Its lists can't be read now; the sheet reads them again when the computer list changes.
    }
  }
  return names
}

/**
 * Everything: each computer's saved ways in (their addresses are taken out of the report, so this waits for them
 * however long they take), its connection lines and the last crash (those two only as long as `partMs` allows).
 */
async function readAll(input: ReportContextInput, names: CleanName[], userAgent: string, timeoutMs: number): Promise<ReportContext> {
  const engine = speedEngine(input.connection)
  const desktops = input.computers.filter((computer) => computer.kind === 'computer')
  const partMs = Math.max(1, Math.round(timeoutMs * 0.6))
  const reached = await Promise.all(desktops.map(async (computer) => {
    if (!engine) return { computer, info: undefined, reaches: [] as EngineReach[] }
    // Called inside a promise, so a call that throws at once is caught like one that fails later.
    const [info, reaches] = await Promise.all([
      within(Promise.resolve().then(() => engine.connectionInfo(computer.nodeId)).catch(() => undefined), partMs, undefined),
      Promise.resolve().then(() => engine.reaches(computer.nodeId)).catch(() => [] as EngineReach[]),
    ])
    return { computer, info, reaches }
  }))
  const clean: CleanContext = { names, addresses: reached.flatMap((entry) => entry.reaches.map((reach) => reach.host)) }
  try {
    const crash = await within((input.lastCrash ?? readLastCrash)().catch(() => null), partMs, null)
    const diagnostics: ReportDiagnostics = {
      ...baseDiagnostics(userAgent),
      connections: engine ? reached.map((entry) => cleanReportText(connectionCopyLines(entry.computer.name, entry.info, entry.reaches), clean)) : [],
      ...(crash ? { crash: cleanStack(crash, clean) } : {}),
    }
    return { clean, diagnostics }
  } catch {
    return { clean, diagnostics: baseDiagnostics(userAgent) }
  }
}
