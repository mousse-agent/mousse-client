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
  /** When the computer asked GitHub for this. */
  askedAt?: number
}

/** The most the computer keeps for a thread (past it the oldest leaves), and the one it is linked to when that is not among them. */
const MAX_THREAD_PULL_REQUESTS = 21
const MAX_URL = 2048
const STATES: ReadonlySet<unknown> = new Set(['open', 'merged', 'closed'])

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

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

/** Counts that don't add up are left out whole: drawn, they could say that checks passed which didn't. */
function countsOf(value: unknown): CheckCounts | undefined {
  if (!isObject(value)) return undefined
  const { passed, failed, pending, waiting = 0, total } = value
  if (![passed, failed, pending, waiting, total].every(isCount)) return undefined
  const counts = { passed, failed, pending, waiting, total } as CheckCounts
  return counts.total && counts.passed + counts.failed + counts.pending === counts.total && counts.waiting <= counts.pending ? counts : undefined
}

/** One entry as the computer lists it; undefined for one that is not whole. */
function entryOf(value: unknown): ThreadPullRequest | undefined {
  if (!isObject(value) || !webUrl(value.url) || !isCount(value.number) || !value.number || typeof value.nameWithOwner !== 'string' || !/^[^\s/]+\/[^\s/]+$/.test(value.nameWithOwner)) return undefined
  const title = typeof value.title === 'string' ? value.title.trim() : ''
  const state = STATES.has(value.state) ? (value.state as ThreadPullRequest['state']) : undefined
  const counts = state && countsOf(value.checkCounts)
  return {
    number: value.number,
    url: value.url as string,
    nameWithOwner: value.nameWithOwner,
    ...(title ? { title } : {}),
    ...(state ? { state } : {}),
    ...(state && value.isDraft === true ? { isDraft: true as const } : {}),
    ...(counts ? { checkCounts: counts } : {}),
    ...(state && isCount(value.askedAt) ? { askedAt: value.askedAt } : {}),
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

/**
 * The list, with the one on screen standing as its page says: a page read again, or merged from here, is ahead of the
 * thread's row. A row heard of after the page was read keeps its own, but for a merge, which nothing undoes.
 */
export function asShown(entries: readonly ThreadPullRequest[], page: GitPullRequestInfo & { identity: { host: string; nameWithOwner: string } }): ThreadPullRequest[] {
  const counts = countsOf(page.checkCounts)
  const isAhead = (entry: ThreadPullRequest) => page.state !== 'merged' && page.askedAt !== undefined && (entry.askedAt ?? 0) > page.askedAt
  return entries.map((entry) => isSamePullRequest(entry, { ...page.identity, number: page.number }) && !isAhead(entry) ? {
    number: entry.number, url: entry.url, nameWithOwner: entry.nameWithOwner, title: page.title, state: page.state,
    ...(page.isDraft ? { isDraft: true as const } : {}), ...(counts ? { checkCounts: counts } : {}),
  } : entry)
}

/** Open, Draft, Merged or Closed; undefined until the computer heard. */
export const badgeOf = (entry: Pick<ThreadPullRequest, 'state' | 'isDraft'>) => (entry.state ? pullRequestBadge({ state: entry.state, isDraft: entry.isDraft === true }) : undefined)

export type ChecksTone = 'failing' | 'pending' | 'waiting' | 'passing'

const failedWords = (failed: number) => `${failed} ${failed === 1 ? 'check' : 'checks'} failed`

/** What its checks say together: one that failed counts before those that still run, and these before those that wait for approval. */
export function checksOf(counts: CheckCounts | undefined): { tone: ChecksTone; words: string } | undefined {
  if (!counts?.total) return undefined
  const { failed, pending, waiting } = counts
  if (failed) return { tone: 'failing', words: failedWords(failed) }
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
  const failed = entries.reduce((sum, entry) => sum + (entry.state === 'open' ? entry.checkCounts?.failed ?? 0 : 0), 0)
  const total = `${entries.length} pull ${entries.length === 1 ? 'request' : 'requests'}`
  return { badge: badgeOf(shown), ...(worst ? { checks: worst.tone } : {}), words: [total, stateCounts(entries), failed ? failedWords(failed) : worst?.words].filter(Boolean).join(', ') }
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

/** One of a project's open pull requests, as its computer lists them. */
export interface OpenPullRequest extends ThreadPullRequest {
  author: string
  headRefName: string
  updatedAt: string
}

/** The computer's list of a project's open pull requests, in its order: the one that changed last first. Broken entries are left out. */
export function openPullRequestsOf(value: readonly unknown[]): OpenPullRequest[] {
  return value.flatMap((item) => {
    if (!isObject(item)) return []
    // The repository is named by the address alone.
    const nameWithOwner = /^\/([^/]+\/[^/]+)\/pull\/\d+\/?$/.exec(webUrl(item.url)?.pathname ?? '')?.[1]
    const entry = entryOf({ ...item, nameWithOwner, state: 'open' })
    if (!entry) return []
    const text = (key: string) => (typeof item[key] === 'string' ? item[key] as string : '')
    return [{ ...entry, author: text('author'), headRefName: text('headRefName'), updatedAt: text('updatedAt') }]
  })
}

/** The list does not say how checks stand. The threads' rows do for theirs, which the computer keeps up to date. */
export function withKnownChecks(list: readonly OpenPullRequest[], known: readonly ThreadPullRequest[]): OpenPullRequest[] {
  const counts = new Map<string, ThreadPullRequest>()
  for (const entry of known) {
    const key = entry.url.toLowerCase()
    if (entry.checkCounts && (entry.askedAt ?? 0) >= (counts.get(key)?.askedAt ?? 0)) counts.set(key, entry)
  }
  return list.map((entry) => {
    const checkCounts = counts.get(entry.url.toLowerCase())?.checkCounts
    return checkCounts ? { ...entry, checkCounts } : entry
  })
}

/** Those whose number, title, author or branch has every word of `query`. */
export function findPullRequests(list: readonly OpenPullRequest[], query: string): readonly OpenPullRequest[] {
  const words = query.trim().toLowerCase().replace(/^#/, '').split(/\s+/).filter(Boolean)
  return words.length ? list.filter((entry) => {
    const text = `${entry.number} ${entry.title ?? ''} ${entry.author} ${entry.headRefName}`.toLowerCase()
    return words.every((word) => text.includes(word))
  }) : list
}
