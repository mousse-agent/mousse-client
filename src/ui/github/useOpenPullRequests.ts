// The open pull requests of a project, as its computer lists them: read when the list shows, when the app comes back to it
// after a while, and on asking. What was read before shows at once, and stays when a read fails.
import { useCallback, useEffect, useRef, useState } from 'react'
import { gitHubMessage, type GitHubApi } from '../../connection/github'
import type { OpenPullRequest } from '../../github/threadPullRequests'
import { BoundedCache } from '../lib/boundedCache'
import { PAGE_REFRESH_MS } from './usePage'

interface Held { list: readonly OpenPullRequest[]; at: number }
/** `read`: which read it came from, in the order they began. */
const held = new BoundedCache<string, Held & { read: number }>(8, 500, (_key, { list }) => list.length)
let begun = 0
/** The reads under way whose answer is to be kept, with what they read: not those of a computer forgotten meanwhile. */
const keeping = new Map<number, string>()

/** Those read from one computer, or all. */
export function forgetOpenPullRequests(nodeId?: string): void {
  const gone = (place: string) => nodeId === undefined || place.startsWith(`${nodeId}/`)
  for (const place of held.keys()) if (gone(place)) held.delete(place)
  for (const [read, place] of keeping) if (gone(place)) keeping.delete(read)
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
  const [latest, setLatest] = useState<Held | undefined>(() => held.get(place))
  const [problem, setProblem] = useState<string>()
  const [busy, setBusy] = useState(false)
  /** This list's last read. */
  const newest = useRef(0)
  const load = useCallback(async (force: boolean) => {
    const read = ++begun
    newest.current = read
    keeping.set(read, place)
    try {
      const next = { list: await api.openPullRequests(projectId, force), at: Date.now(), read }
      // Another place in the app, or one left since, may have read it meanwhile.
      if (keeping.has(read) && read > (held.get(place)?.read ?? 0)) held.set(place, next)
      if (read === newest.current) { setLatest(next); setProblem(undefined) }
    } catch (failure) {
      if (read === newest.current) setProblem(gitHubMessage(failure, 'Couldn’t read the pull requests.'))
    } finally {
      keeping.delete(read)
      if (read === newest.current) setBusy(false)
    }
  }, [api, place, projectId])
  const readAt = useRef(0)
  readAt.current = latest?.at ?? 0
  useEffect(() => {
    void load(false)
    const again = () => { if (document.visibilityState === 'visible' && Date.now() - readAt.current >= PAGE_REFRESH_MS) void load(true) }
    document.addEventListener('visibilitychange', again)
    return () => { newest.current = 0; document.removeEventListener('visibilitychange', again) }
  }, [load])
  return { list: latest?.list, at: latest?.at, ...(problem ? { problem } : {}), busy, refresh: () => { setBusy(true); void load(true) } }
}
