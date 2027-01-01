import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { CommitRun } from '../../connection/commitRuns'
import type { ThreadGitApi } from '../../connection/threadGit'
import type { GitPullRequestInfo } from '../../github/types'
import { showToast } from '../toast/toastStore'
import { checksRun } from './commitLogic'
import { WorkingFiles, type WorkingView } from './workingFiles'

/** How often a pull request whose checks run is looked at again, while the page shows. */
export const CHECKS_POLL_MS = 30_000
/** How often the folder is asked whether an agent still works there. */
export const AGENT_POLL_MS = 4_000
/** What the computer offers is asked again this soon when it didn't answer, this often in all. */
const OFFER_RETRY_MS = 1_500
const OFFER_TRIES = 4

const NONE: WorkingView = { ticking: false }

export interface Working extends WorkingView {
  /** Whether the computer takes commits from a phone; undefined until it said. */
  offered?: boolean
  /** It was read since the run last moved on, so what it says is from after that. */
  upToDate: boolean
  refresh(force?: boolean): void
  tick(path: string | 'all', include: boolean): void
  found: WorkingFiles['found']
}

/**
 * The thread's folder as the Changes page shows it, read anew whenever it can have changed: the link came back, the
 * agent started or stopped (`agent`, its state), a step of a commit ended, or the app came back in front.
 */
export function useWorkingFiles(git: ThreadGitApi | undefined, threadId: string, { linked, agent, run }: { linked: boolean; agent: string | undefined; run: CommitRun | undefined }): Working {
  const [answer, setAnswer] = useState<{ git: ThreadGitApi; offered: boolean }>()
  const offered = !git ? false : answer?.git === git ? answer.offered : undefined
  useEffect(() => {
    if (!git || offered !== undefined || !linked) return undefined
    let current = true
    void (async () => {
      for (let tries = 1; current; tries += 1) {
        const yes = await git.offered().catch(() => (tries < OFFER_TRIES ? undefined : false))
        if (yes !== undefined) {
          if (current) setAnswer({ git, offered: yes })
          return
        }
        await new Promise((resolve) => setTimeout(resolve, OFFER_RETRY_MS))
      }
    })()
    return () => { current = false }
  }, [git, offered, linked])

  const model = useMemo(
    () => (git && offered ? new WorkingFiles(git, threadId, (message) => showToast({ message, tone: 'error', key: 'changes-tick' })) : undefined),
    [git, offered, threadId],
  )
  const view = useSyncExternalStore(useCallback((notify) => model?.subscribe(notify) ?? (() => undefined), [model]), () => model?.view() ?? NONE)
  // A run that is looked at and forgotten changed nothing since its last step.
  const step = useRef('')
  if (run) step.current = `${run.at} ${run.state}`
  const moved = step.current
  const sent = useRef(false)
  sent.current = run?.state === 'done'
  const [readAt, setReadAt] = useState<string>()
  useEffect(() => { if (linked) void model?.refresh(sent.current).then(() => setReadAt(moved)) }, [model, linked, agent, moved])
  useEffect(() => {
    if (!model) return undefined
    const back = () => { if (document.visibilityState !== 'hidden') void model.refresh() }
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [model])
  const agentWorking = view.folder?.agentWorking === true
  useEffect(() => {
    if (!model || !agentWorking || !linked) return undefined
    const timer = window.setInterval(() => { if (document.visibilityState !== 'hidden') void model.watchAgent() }, AGENT_POLL_MS)
    return () => window.clearInterval(timer)
  }, [model, agentWorking, linked])
  const running = view.pullRequest?.state === 'found' && checksRun(view.pullRequest.pullRequest)
  useEffect(() => {
    if (!model || !running) return undefined
    const timer = window.setInterval(() => { if (document.visibilityState !== 'hidden') void model.lookUp(true) }, CHECKS_POLL_MS)
    return () => window.clearInterval(timer)
  }, [model, running])

  const asks = useMemo(() => ({
    refresh: (force?: boolean) => { void model?.refresh(force) },
    tick: (path: string | 'all', include: boolean) => model?.tick(path, include),
    found: (pullRequest: GitPullRequestInfo) => model?.found(pullRequest),
  }), [model])
  const upToDate = readAt === moved
  return useMemo(() => ({ ...view, upToDate, ...(offered === undefined ? {} : { offered }), ...asks }), [view, upToDate, offered, asks])
}
