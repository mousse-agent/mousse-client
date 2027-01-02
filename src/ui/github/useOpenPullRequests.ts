// The open pull requests of a project, as its computer lists them: read when the list shows, when the app comes back to it
// after a while, and on asking. What was read before shows at once, and stays when a read fails.
import { useCallback, useEffect, useRef, useState } from 'react'
import { gitHubMessage, type GitHubApi } from '../../connection/github'
import type { OpenPullRequest } from '../../github/threadPullRequests'
import { BoundedCache } from '../lib/boundedCache'
import { PAGE_REFRESH_MS } from './usePage'

interface Held { list: readonly OpenPullRequest[]; at: number }
const held = new BoundedCache<string, Held>(8, 500, (_key, { list }) => list.length)

/** Those read from one computer, or all. */
export function forgetOpenPullRequests(nodeId?: string): void {
  for (const place of held.keys()) if (nodeId === undefined || place.startsWith(`${nodeId}/`)) held.delete(place)
}

export interface OpenPullRequests extends Partial<Held> {
  /** Why the last read failed. */
  problem?: string
  /** A read the person asked for runs. */
  busy: boolean
  refresh(): void
}

/** Whether the computer lists a project's open pull requests; an older one does not. */
export function useListsOpen(api: GitHubApi): boolean {
  const [offered, setOffered] = useState(false)
  useEffect(() => {
    let live = true
    api.listsOpen().then((answer) => { if (live) setOffered(answer) }, () => undefined)
    return () => { live = false }
  }, [api])
  return offered
}

export function useOpenPullRequests(api: GitHubApi, nodeId: string, projectId: string): OpenPullRequests {
  const place = `${nodeId}/${projectId}`
  const [latest, setLatest] = useState(() => held.get(place))
  const [problem, setProblem] = useState<string>()
  const [busy, setBusy] = useState(false)
  const reads = useRef(0)
  const load = useCallback(async (force: boolean) => {
    const read = ++reads.current
    try {
      const next = { list: await api.openPullRequests(projectId, force), at: Date.now() }
      held.set(place, next)
      if (read === reads.current) { setLatest(next); setProblem(undefined) }
    } catch (failure) {
      if (read === reads.current) setProblem(gitHubMessage(failure, 'Couldn’t read the pull requests.'))
    } finally {
      if (read === reads.current) setBusy(false)
    }
  }, [api, place, projectId])
  const readAt = useRef(0)
  readAt.current = latest?.at ?? 0
  useEffect(() => {
    void load(false)
    const again = () => { if (document.visibilityState === 'visible' && Date.now() - readAt.current >= PAGE_REFRESH_MS) void load(true) }
    document.addEventListener('visibilitychange', again)
    return () => { reads.current += 1; document.removeEventListener('visibilitychange', again) }
  }, [load])
  return { ...latest, ...(problem ? { problem } : {}), busy, refresh: () => { setBusy(true); void load(true) } }
}
