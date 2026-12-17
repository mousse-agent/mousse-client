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
  /** The account's computers; undefined while the list hasn't loaded. */
  computers: readonly Computer[] | undefined
  /** False while the account is refreshing its saved list or after a refresh failed. */
  listCurrent?: boolean
  /** A computer's store, read without connecting. */
  store?(nodeId: string): ComputerStore
  /** What an earlier read knew. It is kept, so a quick re-read never has fewer names or addresses than the last one. */
  known?: CleanContext
  /** Names and addresses are reported as they arrive, even if a different read never finishes. */
  onClean?(found: CleanContext): void
  userAgent?: string
  lastCrash?(): Promise<string | null>
}

export interface ReportContext {
  clean: CleanContext
  diagnostics: ReportDiagnostics
  /**
   * Everything was read: the computer list, each computer's lists and its saved ways in. File holds a draft until it
   * is, or until the person chooses to send it with their computers' details left out.
   */
  complete: boolean
  /** The whole context, still on its way because the read took longer than the limit. It always resolves. */
  later?: Promise<ReportContext>
}

/**
 * How long the sheet waits for the whole context before it shows the draft with what it has (`contextMs`), and how
 * long File waits for the rest before it holds the draft (`fileWaitMs`). Tests shorten them.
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

/** Both lists of names and addresses in one, each once. */
export function mergeReportCleaning(a: CleanContext | undefined, b: CleanContext): CleanContext {
  const names = new Map([...(a?.names ?? []), ...(b.names ?? [])].map((name) => [`${name.as}\u0000${name.text}`, name]))
  return { names: [...names.values()], addresses: [...new Set([...(a?.addresses ?? []), ...(b.addresses ?? [])])] }
}

/**
 * The names and addresses to take out of a report, and its diagnostics, cleaned. Never rejects, and answers within
 * `timeoutMs`, so the draft is never stuck on "Preparing". When the rest takes longer, it answers with what it has
 * (`complete` false) and `later`, which resolves when those reads finish.
 */
export async function readReportContext(input: ReportContextInput, timeoutMs = REPORT_TIMING.contextMs): Promise<ReportContext> {
  const userAgent = input.userAgent ?? globalThis.navigator?.userAgent ?? ''
  const base = baseDiagnostics(userAgent)
  let clean = input.known ?? {}
  const remember = (found: CleanContext) => {
    clean = mergeReportCleaning(clean, found)
    input.onClean?.(found)
  }
  const fallback = (): ReportContext => ({ clean, diagnostics: base, complete: false })
  try {
    let listed = namesToClean(input.computers ?? [], input.store)
    remember({ names: listed.names })
    if (input.listCurrent === false) return fallback()
    const full = (async () => {
      let computers = input.computers
      if (isEngineConnection(input.connection)) {
        computers = await input.connection.listComputers({ fresh: true })
        listed = namesToClean(computers, input.store)
        remember({ names: listed.names })
      }
      return readAll(input, computers, listed.ok, remember, () => clean, userAgent, timeoutMs)
    })().catch(fallback)
    const early = await within<ReportContext | undefined>(full, timeoutMs, undefined)
    return early ?? { ...fallback(), later: full }
  } catch {
    return fallback()
  }
}

/**
 * The computer, project, thread, chat and bot names the phone knows, and the computers' ids. A computer whose store
 * can't be read still gives its own name and id, and the read is not `ok`.
 */
function namesToClean(computers: readonly Computer[], store: ReportContextInput['store']): { names: CleanName[]; ok: boolean } {
  const names: CleanName[] = []
  let ok = true
  for (const computer of computers) {
    names.push({ text: computer.name, as: '[computer]' }, { text: computer.nodeId, as: '[computer]' })
    try {
      const lists = store?.(computer.nodeId).view().lists
      if (!lists) continue
      for (const project of lists.projects) {
        names.push({ text: project.name, as: '[project]' })
        if (project.path) names.push({ text: project.path, as: '[folder]' })
      }
      for (const thread of lists.threads) names.push({ text: thread.title, as: '[thread]' }, { text: thread.id, as: '[thread]' })
      for (const chat of lists.chats) names.push({ text: chat.name, as: '[thread]' })
      for (const bot of lists.bots) names.push({ text: bot.name, as: '[bot]' })
    } catch {
      ok = false
    }
  }
  return { names: names.filter((name) => typeof name.text === 'string' && name.text.length > 0), ok }
}

/** One computer's saved ways in. A read that fails or answers something that isn't a list is not `ok`. */
async function readReaches(engine: Pick<SpeedEngine, 'reaches'>, nodeId: string): Promise<{ reaches: EngineReach[]; ok: boolean }> {
  try {
    const reaches: unknown = await engine.reaches(nodeId)
    if (!Array.isArray(reaches)) return { reaches: [], ok: false }
    const readable = reaches.filter((reach): reach is EngineReach => typeof reach?.host === 'string' && reach.host.trim().length > 0)
    return { reaches: readable, ok: readable.length === reaches.length }
  } catch {
    return { reaches: [], ok: false }
  }
}

/**
 * Everything: each computer's saved ways in (their addresses are taken out of the report, so this waits for them
 * however long they take), its connection lines and the last crash (those two only as long as `partMs` allows).
 */
async function readAll(
  input: ReportContextInput,
  computers: readonly Computer[] | undefined,
  namesRead: boolean,
  remember: (found: CleanContext) => void,
  known: () => CleanContext,
  userAgent: string,
  timeoutMs: number,
): Promise<ReportContext> {
  const engine = speedEngine(input.connection)
  const desktops = (computers ?? []).filter((computer) => computer.kind === 'computer')
  const partMs = Math.max(1, Math.round(timeoutMs * 0.6))
  const reached = await Promise.all(desktops.map(async (computer) => {
    if (!engine) return { computer, info: undefined, reaches: [] as EngineReach[], ok: true }
    const [info, read] = await Promise.all([
      // Called inside a promise, so a call that throws at once is caught like one that fails later.
      within(Promise.resolve().then(() => engine.connectionInfo(computer.nodeId)).catch(() => undefined), partMs, undefined),
      readReaches(engine, computer.nodeId).then((result) => {
        remember({ addresses: result.reaches.map((reach) => reach.host) })
        return result
      }),
    ])
    return { computer, info, ...read }
  }))
  const clean = known()
  const complete = computers !== undefined && namesRead && reached.every((entry) => entry.ok)
  try {
    const crash = await within((input.lastCrash ?? readLastCrash)().catch(() => null), partMs, null)
    const diagnostics: ReportDiagnostics = {
      ...baseDiagnostics(userAgent),
      connections: engine ? reached.map((entry) => cleanReportText(connectionCopyLines(entry.computer.name, entry.info, entry.reaches), clean)) : [],
      ...(crash ? { crash: cleanStack(crash, clean) } : {}),
    }
    return { clean, diagnostics, complete }
  } catch {
    return { clean, diagnostics: baseDiagnostics(userAgent), complete }
  }
}
