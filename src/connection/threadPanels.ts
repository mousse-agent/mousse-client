// The reads behind a thread's Changes, Pull request and Browser panels (ThreadPanels.tsx), as the desktop's panels make
// them: routed rows of the desktop (mousse/src/shared/bridge/routed.ts) that take the thread. Changes lists the files
// the thread changed (`review.files`) and compares one (`review.file`); Pull request finds the thread's branch's pull
// request (`pullRequests.get`) and reads it (`pullRequests.detail`), with the size of the change (`git.diffStats`);
// Browser reads the state of the thread agent's browser (`browser.view.get`). Replies too large for one RPC reply come
// paged (`routedRead`). Side chats need no call: they are threads of the lists.
import { NetError } from '../net/errors'
import type { SessionLink } from '../net/session'
import { needsComputerGrant } from './terminals'
import { routedRead } from './workspaceFiles'

type Link = Pick<SessionLink, 'rpc'>

export type ReviewScopeKind = 'thread' | 'worktree'
export type ReviewFileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'typechange' | 'untracked'

export interface ChangedFile {
  path: string
  oldPath?: string
  status: ReviewFileStatus
  additions: number
  deletions: number
  binary: boolean
}

export interface ChangedFiles {
  files: ChangedFile[]
  truncated: boolean
  /** Why there is nothing to list, as the computer says it. */
  unavailable?: string
}

/** One side of a changed file: its text, or why it has none; null where the file is absent. */
export type ChangedSide = { content: string } | { tooLarge: true } | { binary: true } | null

export interface ChangedFileSides {
  original: ChangedSide
  modified: ChangedSide
}

export type CheckState = 'passing' | 'failing' | 'pending' | 'none'

export interface PullRequestInfo {
  number: number
  title: string
  url: string
  state: 'open' | 'closed' | 'merged'
  isDraft: boolean
  headRefName?: string
  baseRefName?: string
  checks: CheckState
  checkCounts: { passed: number; failed: number; pending: number; waiting: number; total: number }
}

export type PullRequestLookup =
  | { state: 'found'; pullRequest: PullRequestInfo }
  | { state: 'none' }
  | { state: 'unavailable'; message: string }

export interface PullRequestReview { id: string; author: string; state: string; body: string; submittedAt: string | null; url: string }
export interface PullRequestComment { id: string; author: string; body: string; createdAt: string; url: string; path: string | null; line: number | null }
export interface PullRequestCheck { name: string; state: string; url: string | null; workflowName?: string }

export interface PullRequestDetail extends PullRequestInfo {
  body: string
  author: string
  reviewDecision: 'approved' | 'changes_requested' | 'review_required' | null
  reviews: PullRequestReview[]
  comments: PullRequestComment[]
  checkRuns: PullRequestCheck[]
  mergeState?: string
}

export interface DiffStats { additions: number; deletions: number; filesChanged: number }

export interface BrowserTab { id: string; url: string; title: string }

export interface BrowserState {
  open: boolean
  control: 'bot' | 'owner'
  tab?: { url: string; title: string }
  tabId?: string
  tabs: BrowserTab[]
  loading: boolean
  /** The agent asked for a person, and why. */
  asks?: string
  /** Why its pictures cannot reach a view now. */
  stalled?: string
  /** What its page ran into, in the computer's words. */
  problem?: string
  windowed: boolean
}

/** A panel the computer offers this phone: `true`, a short reason it can't be opened, or undefined when it has none. */
export type PanelOffer = true | string | undefined

export interface ThreadPanelsApi {
  /** Whether this computer offers the panel to this phone, asked once per thread. */
  offer(kind: 'changes' | 'pullRequest' | 'browser', threadId: string): Promise<PanelOffer>
  changedFiles(threadId: string, scope: ReviewScopeKind): Promise<ChangedFiles>
  changedFile(threadId: string, scope: ReviewScopeKind, file: Pick<ChangedFile, 'path' | 'oldPath'>): Promise<ChangedFileSides>
  pullRequest(threadId: string, force?: boolean): Promise<PullRequestLookup>
  pullRequestDetail(threadId: string, number: number, force?: boolean): Promise<PullRequestDetail>
  /** The size of the thread's change; undefined where the computer does not tell it or this phone may not read it. */
  diffStats(threadId: string): Promise<DiffStats | undefined>
  browser(threadId: string): Promise<BrowserState>
}

/** The rows each panel needs. */
export const PANEL_ROWS = {
  changes: ['review.files', 'review.file'],
  pullRequest: ['pullRequests.get', 'pullRequests.detail'],
  browser: ['browser.view.get'],
} as const

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0)
const bad = (what: string): never => {
  throw new NetError('bad_request', `The computer sent an unexpected answer to ${what}.`)
}

/** Why a panel's call was refused, for the list of panels; undefined when it was not a refusal of this phone. */
export function panelRefusal(error: unknown): string | undefined {
  if (needsComputerGrant(error)) return 'Needs the access this computer gives its other computers'
  if (error instanceof NetError && error.reason === 'work_off') return 'This computer lets this phone view threads only'
  return undefined
}

/** What to say when a panel's read failed; `fallback` when the computer gave no reason. */
export function panelMessage(error: unknown, fallback: string): string {
  const refused = panelRefusal(error)
  if (refused) return `${refused}.`
  if (error instanceof NetError) {
    if (error.code === 'upgrade_required' || error.code === 'unsupported_version') return 'Update Mousse on this computer to see this from the phone.'
    if (error.code === 'deadline_exceeded' || error.code === 'peer_offline' || error.code === 'route_unreachable') return 'The computer didn’t answer.'
    if (error.message && error.message !== error.code) return error.message
  }
  return fallback
}

function pullRequestInfo(value: unknown, what: string): PullRequestInfo {
  if (!isObject(value) || typeof value.number !== 'number' || typeof value.title !== 'string' || typeof value.url !== 'string') return bad(what)
  const state = value.state === 'merged' || value.state === 'closed' ? value.state : 'open'
  const checks = value.checks === 'passing' || value.checks === 'failing' || value.checks === 'pending' ? value.checks : 'none'
  const counts = isObject(value.checkCounts) ? value.checkCounts : {}
  return {
    number: value.number,
    title: value.title,
    url: value.url,
    state,
    isDraft: value.isDraft === true,
    ...(text(value.headRefName) ? { headRefName: value.headRefName as string } : {}),
    ...(text(value.baseRefName) ? { baseRefName: value.baseRefName as string } : {}),
    checks,
    checkCounts: { passed: count(counts.passed), failed: count(counts.failed), pending: count(counts.pending), waiting: count(counts.waiting), total: count(counts.total) },
  }
}

const list = <T>(value: unknown, read: (entry: Record<string, unknown>) => T | undefined): T[] =>
  Array.isArray(value) ? value.flatMap((entry) => {
    if (!isObject(entry)) return []
    const item = read(entry)
    return item === undefined ? [] : [item]
  }) : []

function side(value: unknown): ChangedSide {
  if (!isObject(value)) return null
  if (typeof value.content === 'string') return { content: value.content }
  if (value.binary === true) return { binary: true }
  return { tooLarge: true }
}

/** What the browser's page ran into, in a plain line (the desktop's BrowserProblem). */
function problemLine(problem: Record<string, unknown>): string {
  const site = text(problem.host) ?? 'The site'
  switch (problem.kind) {
    case 'unreachable': return `${site} can’t be reached.`
    case 'blocked': return `${site} blocked the browser.`
    case 'needs-you': return problem.reason === 'sign-in' ? `${site} needs someone to sign in.` : `${site} needs a person to go on.`
    case 'browser-refused': return 'The browser refused to open this address.'
    case 'cannot-start': return text(problem.cause) ?? 'The browser can’t start.'
    default: return 'The page ran into a problem.'
  }
}

export class SessionThreadPanels implements ThreadPanelsApi {
  private routes?: Promise<Record<string, unknown> | undefined>
  private readonly offers = new Map<string, Promise<PanelOffer>>()

  constructor(private readonly link: Link) {}

  /** The routed rows this computer accepts (`net.info`'s `routed`); undefined from a Mousse that does not say. */
  private routed(): Promise<Record<string, unknown> | undefined> {
    this.routes ??= this.link.rpc('net.info', {}).then(
      (info) => (isObject(info) && isObject(info.routed) ? info.routed : undefined),
      (error: unknown) => {
        this.routes = undefined
        throw error
      },
    )
    return this.routes
  }

  offer(kind: 'changes' | 'pullRequest' | 'browser', threadId: string): Promise<PanelOffer> {
    const key = `${kind}:${threadId}`
    let offered = this.offers.get(key)
    if (!offered) {
      offered = this.ask(kind, threadId)
      // A failure that is not a refusal (the computer didn't answer) is asked again next time.
      offered.catch(() => this.offers.delete(key))
      this.offers.set(key, offered)
    }
    return offered
  }

  private async ask(kind: 'changes' | 'pullRequest' | 'browser', threadId: string): Promise<PanelOffer> {
    const routed = await this.routed()
    if (!routed || !PANEL_ROWS[kind].every((row) => row in routed)) return undefined
    // A pull request read asks GitHub, so it is not made just to ask: its panel says why it was refused, if it is.
    if (kind === 'pullRequest') return true
    // `net.info` lists the rows whether or not this phone may call them: one call tells.
    try {
      if (kind === 'changes') await this.changedFiles(threadId, 'thread')
      else await this.browser(threadId)
      return true
    } catch (error) {
      const refused = panelRefusal(error)
      if (refused) return refused
      throw error
    }
  }

  async changedFiles(threadId: string, scope: ReviewScopeKind): Promise<ChangedFiles> {
    const result = await routedRead(this.link, 'review.files', { threadId, scope: { kind: scope } })
    if (!Array.isArray(result.files)) return bad('review.files')
    const files = list(result.files, (entry): ChangedFile | undefined => {
      if (typeof entry.path !== 'string') return undefined
      const status = (['added', 'modified', 'deleted', 'renamed', 'typechange', 'untracked'] as const).find((item) => item === entry.status) ?? 'modified'
      return {
        path: entry.path,
        ...(text(entry.oldPath) ? { oldPath: entry.oldPath as string } : {}),
        status,
        additions: count(entry.additions),
        deletions: count(entry.deletions),
        binary: entry.binary === true,
      }
    })
    return { files, truncated: result.truncated === true, ...(text(result.unavailable) ? { unavailable: result.unavailable as string } : {}) }
  }

  async changedFile(threadId: string, scope: ReviewScopeKind, file: Pick<ChangedFile, 'path' | 'oldPath'>): Promise<ChangedFileSides> {
    const result = await routedRead(this.link, 'review.file', { threadId, scope: { kind: scope }, path: file.path, ...(file.oldPath ? { oldPath: file.oldPath } : {}) })
    return { original: side(result.original), modified: side(result.modified) }
  }

  async pullRequest(threadId: string, force = false): Promise<PullRequestLookup> {
    const result = await routedRead(this.link, 'pullRequests.get', { threadId, ...(force ? { force: true } : {}) })
    const lookup = isObject(result.lookup) ? result.lookup : bad('pullRequests.get')
    if (lookup.state === 'found') return { state: 'found', pullRequest: pullRequestInfo(lookup.pullRequest, 'pullRequests.get') }
    if (lookup.state === 'unavailable') return { state: 'unavailable', message: text(lookup.message) || 'The computer can’t look up pull requests for this thread.' }
    return { state: 'none' }
  }

  async pullRequestDetail(threadId: string, number: number, force = false): Promise<PullRequestDetail> {
    const result = await routedRead(this.link, 'pullRequests.detail', { threadId, number, ...(force ? { force: true } : {}) })
    const detail = isObject(result.detail) ? result.detail : bad('pullRequests.detail')
    const decision = detail.reviewDecision
    return {
      ...pullRequestInfo(detail, 'pullRequests.detail'),
      body: text(detail.body) ?? '',
      author: text(detail.author) ?? '',
      reviewDecision: decision === 'approved' || decision === 'changes_requested' || decision === 'review_required' ? decision : null,
      reviews: list(detail.reviews, (entry) => (typeof entry.id === 'string' ? {
        id: entry.id,
        author: text(entry.author) ?? '',
        state: text(entry.state) ?? 'commented',
        body: text(entry.body) ?? '',
        submittedAt: text(entry.submittedAt) ?? null,
        url: text(entry.url) ?? '',
      } : undefined)),
      comments: list(detail.comments, (entry) => (typeof entry.id === 'string' ? {
        id: entry.id,
        author: text(entry.author) ?? '',
        body: text(entry.body) ?? '',
        createdAt: text(entry.createdAt) ?? '',
        url: text(entry.url) ?? '',
        path: text(entry.path) ?? null,
        line: typeof entry.line === 'number' ? entry.line : null,
      } : undefined)),
      checkRuns: list(detail.checkRuns, (entry) => (typeof entry.name === 'string' ? {
        name: entry.name,
        state: text(entry.state) ?? 'none',
        url: text(entry.url) ?? null,
        ...(text(entry.workflowName) ? { workflowName: entry.workflowName as string } : {}),
      } : undefined)),
      ...(text(detail.mergeState) ? { mergeState: detail.mergeState as string } : {}),
    }
  }

  async diffStats(threadId: string): Promise<DiffStats | undefined> {
    const routed = await this.routed().catch(() => undefined)
    if (!routed || !('git.diffStats' in routed)) return undefined
    try {
      const result = await routedRead(this.link, 'git.diffStats', { threadId })
      const stats = isObject(result.stats) ? result.stats : undefined
      return stats ? { additions: count(stats.additions), deletions: count(stats.deletions), filesChanged: count(stats.filesChanged) } : undefined
    } catch {
      // The size is a detail of the pull request: without it the rest still shows.
      return undefined
    }
  }

  async browser(threadId: string): Promise<BrowserState> {
    const result = await routedRead(this.link, 'browser.view.get', { threadId })
    const view = isObject(result.browser) ? result.browser : bad('browser.view.get')
    const tab = isObject(view.tab) && typeof view.tab.url === 'string' ? { url: view.tab.url, title: text(view.tab.title) ?? '' } : undefined
    const problem = isObject(view.problem) ? problemLine(view.problem) : undefined
    return {
      open: view.open === true,
      control: view.control === 'owner' ? 'owner' : 'bot',
      ...(tab ? { tab } : {}),
      ...(text(view.tabId) ? { tabId: view.tabId as string } : {}),
      tabs: list(view.tabs, (entry) => (typeof entry.id === 'string' && typeof entry.url === 'string' ? { id: entry.id, url: entry.url, title: text(entry.title) ?? '' } : undefined)),
      loading: view.loading === true,
      ...(text(view.asks) ? { asks: view.asks as string } : {}),
      ...(text(view.stalled) ? { stalled: view.stalled as string } : {}),
      ...(problem ? { problem } : {}),
      windowed: view.windowed === true,
    }
  }
}
