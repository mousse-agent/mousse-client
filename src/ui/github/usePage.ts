// One pull request or issue on screen: read, read again while its checks run and when the app comes back, and changed. A
// change shows at once and goes back when it was refused. The code stays the one that was opened until the person asks for
// newer commits, so nothing is merged or reviewed that was not on screen.
import { useCallback, useEffect, useRef, useState } from 'react'
import { isIssue, type GitHubApi, type GitHubPage, type GitHubTarget } from '../../connection/github'
import { panelMessage } from '../../connection/threadPanels'
import { headMoved, withShownHead } from '../../github/activityLogic'
import type { PullRequestChange, PullRequestChanged } from '../../github/changes'
import { withPullRequestAnswer, withPullRequestChange } from '../../github/headerLogic'
import type { IssueLabel } from '../../github/issues'
import { retryAfterLine } from '../../github/panelLogic'
import type { PullRequestDetail } from '../../github/types'
import { BoundedCache } from '../lib/boundedCache'
import { showToast } from '../toast/toastStore'

/** While checks run the page is read again this often; else only when the app comes back after as long. */
export const PAGE_REFRESH_MS = 45_000

interface Held { page: GitHubPage; at: number }
/** The last pages, so one opened again shows at once and is then read again. */
const held = new BoundedCache<string, Held>(12, 4_000_000, (_key, { page }) => page.body.length + page.comments.reduce((sum, comment) => sum + comment.body.length, 2_000))

/** Those read from one computer, or all. */
export function forgetPages(nodeId?: string): void {
  for (const place of held.keys()) if (nodeId === undefined || place.startsWith(`${nodeId}/`)) held.delete(place)
}

export type PageRead =
  | { state: 'loading' }
  /** The thread's branch has no pull request. */
  | { state: 'none'; retry(): void }
  | { state: 'failed'; message: string; retry(): void }
  | {
      state: 'ready'
      page: GitHubPage
      /** The same with the newest commits, when some came since it was opened. */
      newer?: PullRequestDetail
      at: number
      /** Why the last read of it failed; what was read before stays. */
      stale?: string
    }

export interface PageActions {
  target: GitHubTarget
  /** The key drafts and marks of this page are kept under. */
  key: string
  refresh(): void
  showNewer(): void
  /** `labels`: the ones the change may add, for their colours. Rejects when it was refused, after saying why unless `quiet`. */
  change(change: PullRequestChange, options?: { labels?: readonly IssueLabel[]; quiet?: boolean }): Promise<PullRequestChanged>
}

export const targetOf = (page: GitHubPage): GitHubTarget => ({
  host: page.identity.host, nameWithOwner: page.identity.nameWithOwner, number: page.number, ...(isIssue(page) ? { kind: 'issue' as const } : {}),
})
const keyOf = ({ host, nameWithOwner, number }: GitHubTarget) => `${host}/${nameWithOwner}#${number}`.toLowerCase()

export function usePage(api: GitHubApi, nodeId: string, threadId: string, linked?: GitHubTarget): { read: PageRead; actions?: PageActions } {
  const { host, nameWithOwner, number, kind } = linked ?? {}
  const place = `${nodeId}/${threadId}/${host && nameWithOwner && number ? keyOf({ host, nameWithOwner, number }) : 'own'}`
  const [latest, setLatest] = useState<Held | undefined>(() => held.get(place))
  const [opened, setOpened] = useState<PullRequestDetail | undefined>(() => { const first = held.get(place)?.page; return first && !isIssue(first) ? first : undefined })
  const [none, setNone] = useState(false)
  const [error, setError] = useState<string>()
  const [pending, setPending] = useState<ReadonlyArray<{ id: number; change: PullRequestChange; labels?: readonly IssueLabel[] }>>([])
  const live = useRef(true)
  const nextChange = useRef(0)
  /** Reads begun before a change was answered say what was before it. */
  const epoch = useRef(0)

  const take = useCallback((page: GitHubPage) => {
    const next = { page, at: Date.now() }
    held.set(place, next)
    if (!live.current) return
    setLatest(next)
    setNone(false)
    setError(undefined)
    if (!isIssue(page)) setOpened((shown) => (headMoved(shown ?? null, page) ? shown : page))
  }, [place])

  const load = useCallback(async (force: boolean) => {
    const at = epoch.current
    try {
      let page: GitHubPage | undefined
      if (host && nameWithOwner && number) page = await api.read(threadId, { host, nameWithOwner, number, ...(kind ? { kind } : {}) }, force)
      else {
        const lookup = await api.find(threadId, force)
        if (lookup.state === 'unavailable') throw new Error(lookup.reason === 'rate-limited' ? `${lookup.message} ${retryAfterLine(lookup.resetAt)}` : lookup.message)
        if (lookup.state === 'found') page = await api.own(threadId, lookup.pullRequest.number, force)
      }
      if (at !== epoch.current) return
      if (page) take(page)
      else if (live.current) setNone(true)
    } catch (failure) {
      if (live.current && at === epoch.current) setError(failure instanceof Error && failure.name !== 'NetError' ? failure.message : panelMessage(failure, 'Couldn’t read this page.'))
    }
  }, [api, threadId, host, nameWithOwner, number, kind, take])

  useEffect(() => {
    live.current = true
    void load(false)
    return () => { live.current = false }
  }, [load])

  const page = latest?.page
  const running = page !== undefined && !isIssue(page) && page.state === 'open' && page.checkCounts.pending > page.checkCounts.waiting
  const readAt = useRef(0)
  readAt.current = latest?.at ?? 0
  useEffect(() => {
    const again = () => { if (document.visibilityState === 'visible' && Date.now() - readAt.current >= PAGE_REFRESH_MS) void load(true) }
    document.addEventListener('visibilitychange', again)
    const timer = running ? setInterval(again, PAGE_REFRESH_MS) : undefined
    return () => { document.removeEventListener('visibilitychange', again); clearInterval(timer) }
  }, [running, load])

  const change = useCallback(async (asked: PullRequestChange, { labels, quiet }: { labels?: readonly IssueLabel[]; quiet?: boolean } = {}) => {
    if (!page) throw new Error('The page is not read yet.')
    const id = ++nextChange.current
    setPending((all) => [...all, { id, change: asked, ...(labels ? { labels } : {}) }])
    try {
      const changed = await api.change(threadId, targetOf(page), asked)
      epoch.current += 1
      // The commits it adds are the person's own doing: they show at once.
      if (asked.type === 'update-branch') setOpened(undefined)
      setLatest((now) => {
        if (!now) return now
        const next = { ...now, page: withPullRequestAnswer(withPullRequestChange(now.page, asked, labels), asked, changed) }
        held.set(place, next)
        return next
      })
      // The list of what happened, and what GitHub works out from the change, come with the next read.
      void load(true)
      return changed
    } catch (failure) {
      if (!quiet) showToast({ message: panelMessage(failure, 'GitHub didn’t take the change.'), tone: 'error' })
      throw failure
    } finally {
      setPending((all) => all.filter((entry) => entry.id !== id))
    }
  }, [api, threadId, page, place, load])

  const retry = () => { setError(undefined); setNone(false); void load(true) }
  if (!page) return { read: error ? { state: 'failed', message: error, retry } : none ? { state: 'none', retry } : { state: 'loading' } }
  const moved = !isIssue(page) && opened !== undefined && headMoved(opened, page)
  const shown = moved ? withShownHead(opened, page) : page
  const target = targetOf(page)
  const showNewer = () => {
    setOpened(moved ? page : undefined)
    // Known from the files alone: the page itself is still to be read.
    if (!moved) void load(true)
  }
  return {
    read: {
      state: 'ready',
      page: pending.reduce((now, entry) => withPullRequestChange(now, entry.change, entry.labels), shown),
      at: latest!.at,
      ...(moved ? { newer: page } : {}),
      ...(error ? { stale: error } : {}),
    },
    actions: { target, key: `${nodeId}/${keyOf(target)}`, refresh: () => void load(true), showNewer, change },
  }
}
