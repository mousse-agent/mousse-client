// The pull requests a thread came with or made (`pullRequests` of its row in the lists), ported from the desktop's
// src/shared/pullRequests.ts (`threadPullRequestsOf`, `checkStateOf`) and threadPullRequestLines.ts. Each stands as the
// computer last heard from GitHub; the lists bring what changed, so the phone never asks for it.
import { pullRequestBadge } from './panelLogic'
import type { GitPullRequestInfo } from './types'

export type CheckCounts = GitPullRequestInfo['checkCounts']

/** One pull request of a thread. Without a `state` nothing but its number is known yet; with one and no `checkCounts` it has no checks. */
export interface ThreadPullRequest {
  number: number
  url: string
  nameWithOwner: string
  title?: string
  state?: GitPullRequestInfo['state']
  isDraft?: true
  checkCounts?: CheckCounts
}

/** The most the computer keeps for a thread; past it the oldest leaves. */
const MAX_THREAD_PULL_REQUESTS = 20
const MAX_URL = 2048
const STATES: ReadonlySet<unknown> = new Set(['open', 'merged', 'closed'])

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const count = (value: unknown): number => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0)

/** Its web address, when it has one: the host it is on comes from it. */
function webUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string' || value.length > MAX_URL) return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : undefined
  } catch {
    return undefined
  }
}

function countsOf(value: unknown): CheckCounts | undefined {
  if (!isObject(value) || !count(value.total)) return undefined
  return { passed: count(value.passed), failed: count(value.failed), pending: count(value.pending), waiting: count(value.waiting), total: count(value.total) }
}

/** One entry as the computer lists it; undefined for one that is not whole. */
function entryOf(value: unknown): ThreadPullRequest | undefined {
  if (!isObject(value) || !webUrl(value.url) || !count(value.number) || typeof value.nameWithOwner !== 'string' || !/^[^\s/]+\/[^\s/]+$/.test(value.nameWithOwner)) return undefined
  const title = typeof value.title === 'string' ? value.title.trim() : ''
  const state = STATES.has(value.state) ? (value.state as ThreadPullRequest['state']) : undefined
  const counts = state && countsOf(value.checkCounts)
  return {
    number: count(value.number),
    url: value.url as string,
    nameWithOwner: value.nameWithOwner,
    ...(title ? { title } : {}),
    ...(state ? { state } : {}),
    ...(state && value.isDraft === true ? { isDraft: true as const } : {}),
    ...(counts ? { checkCounts: counts } : {}),
  }
}

/** Every pull request of a thread's row, oldest first. An older computer sends only the one it is linked to (`pullRequest`). */
export function threadPullRequestsOf(row: Record<string, unknown>): ThreadPullRequest[] {
  const entries = (Array.isArray(row.pullRequests) ? row.pullRequests.slice(-MAX_THREAD_PULL_REQUESTS) : []).flatMap((value) => entryOf(value) ?? [])
  const link = entryOf(row.pullRequest)
  return [...new Map((link ? [...entries, link] : entries).reverse().map((entry) => [entry.url.toLowerCase(), entry])).values()].reverse()
}

/** What a pull request on screen is known by: `linked` of its page. */
export function identityOf({ url, nameWithOwner, number }: ThreadPullRequest): { host: string; nameWithOwner: string; number: number; url: string } {
  return { host: webUrl(url)!.host, nameWithOwner, number, url }
}

export const isSamePullRequest = (entry: ThreadPullRequest, other: { host: string; nameWithOwner: string; number: number }): boolean =>
  entry.number === other.number && entry.nameWithOwner.toLowerCase() === other.nameWithOwner.toLowerCase() && webUrl(entry.url)?.host.toLowerCase() === other.host.toLowerCase()

/** Open, Draft, Merged or Closed; undefined until the computer heard. */
export const badgeOf = (entry: Pick<ThreadPullRequest, 'state' | 'isDraft'>) => (entry.state ? pullRequestBadge({ state: entry.state, isDraft: entry.isDraft === true }) : undefined)

export type ChecksTone = 'failing' | 'pending' | 'waiting' | 'passing'

/** What its checks say together: one that failed counts before those that still run, and these before those that wait for approval. */
export function checksOf(counts: CheckCounts | undefined): { tone: ChecksTone; words: string } | undefined {
  if (!counts?.total) return undefined
  const { failed, pending, waiting } = counts
  if (failed) return { tone: 'failing', words: `${failed} ${failed === 1 ? 'check' : 'checks'} failed` }
  if (pending > waiting) return { tone: 'pending', words: 'checks are running' }
  return waiting ? { tone: 'waiting', words: 'checks wait for approval' } : { tone: 'passing', words: 'checks passed' }
}

/** Only an open one's checks still matter. */
const openChecks = (entry: ThreadPullRequest) => (entry.state === 'open' ? checksOf(entry.checkCounts) : undefined)

const URGENCY: readonly ChecksTone[] = ['failing', 'pending', 'waiting']

/**
 * A thread's pull requests in one mark: the one that may still need something (the newest open one, else the newest), and
 * the checks of the open ones when they need a look or are still going. `words` say it for a screen reader.
 */
export function pullRequestsMark(entries: readonly ThreadPullRequest[]): { badge: ReturnType<typeof badgeOf>; checks?: ChecksTone; words: string } {
  const newest = [...entries].reverse()
  const shown = newest.find((entry) => entry.state === 'open') ?? newest[0]!
  const checks = entries.flatMap((entry) => openChecks(entry) ?? [])
  const worst = URGENCY.map((tone) => checks.find((check) => check.tone === tone)).find(Boolean)
  const total = `${entries.length} pull ${entries.length === 1 ? 'request' : 'requests'}`
  return { badge: badgeOf(shown), ...(worst ? { checks: worst.tone } : {}), words: [total, stateCounts(entries), worst?.words].filter(Boolean).join(', ') }
}

/** "2 open · 1 merged": the states that are known, those with none left out. */
export function stateCounts(entries: readonly ThreadPullRequest[], join = ', '): string {
  return (['Open', 'Draft', 'Merged', 'Closed'] as const)
    .map((label) => [label, entries.filter((entry) => badgeOf(entry)?.label === label).length] as const)
    .flatMap(([label, found]) => (found ? [`${found} ${label.toLowerCase()}`] : []))
    .join(join)
}

/** Newest first, apart by repository only when they are of several. */
export function byRepository(entries: readonly ThreadPullRequest[]): Array<{ repository?: string; entries: ThreadPullRequest[] }> {
  const groups = new Map<string, ThreadPullRequest[]>()
  for (const entry of [...entries].reverse()) {
    const key = entry.nameWithOwner.toLowerCase()
    groups.set(key, [...(groups.get(key) ?? []), entry])
  }
  return groups.size > 1 ? [...groups.values()].map((group) => ({ repository: group[0]!.nameWithOwner, entries: group })) : [{ entries: [...entries].reverse() }]
}

/** How one stands, in a line: "Open · 1 check failed". */
export function standing(entry: ThreadPullRequest): { label?: string; checks?: { tone: ChecksTone; words: string } } {
  const checks = openChecks(entry)
  return { ...(entry.state ? { label: badgeOf(entry)!.label } : {}), ...(checks ? { checks } : {}) }
}
