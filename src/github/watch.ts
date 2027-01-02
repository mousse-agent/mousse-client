// What a thread's watch of its pull request is, as the desktop's src/shared/pullRequests.ts names it. The thread's computer
// asks GitHub every few minutes, and tells the thread: with a line in it (`notify`), or by waking its agent (`wake`).
import type { PullRequestIdentity } from './types'

export type PullRequestWatchMode = 'off' | 'notify' | 'wake'

/** Why a watch ended by itself. */
export type PullRequestWatchEnd = 'merged' | 'closed' | 'id_cap' | 'read_failures' | 'not_found' | 'signed_out' | 'stopped' | 'unlinked' | 'project_missing' | 'archived' | 'trashed'

/** The thread's watch, as the bell of one pull request shows it. A thread watches one at a time: the one it is linked to. */
export interface PullRequestWatch {
  /** An automation's own watch tells no one, so to a person it is off. */
  mode: PullRequestWatchMode
  state: 'watching' | 'paused' | 'ended' | 'off'
  /** What a paused one waits out. */
  paused?: 'rate-limited' | 'signed-out'
  /** When GitHub is asked next. */
  nextCheckAt?: string
  ended?: PullRequestWatchEnd
  /** The pull request the thread watches in place of this one. */
  other?: number
  /** On the answer to a choice: the thread had moved to this pull request, so the choice was made for it instead. */
  instead?: PullRequestIdentity
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The pull request a thread is linked to (`Thread.pullRequest`). */
export function threadLink(thread: unknown): PullRequestIdentity | undefined {
  const link = isObject(thread) ? thread.pullRequest : undefined
  return isObject(link) && typeof link.host === 'string' && typeof link.nameWithOwner === 'string' && typeof link.number === 'number'
    ? { host: link.host, nameWithOwner: link.nameWithOwner, number: link.number }
    : undefined
}

/** The computer's status of a thread's watch, for the pull request on screen: `linked` says that it is the watched one. */
export function watchOf(status: Record<string, unknown>, link: PullRequestIdentity | undefined, linked: boolean): PullRequestWatch {
  const mode = status.mode === 'notify' || status.mode === 'wake' ? status.mode : 'off'
  if (!linked) return { mode: 'off', state: 'off', ...(mode !== 'off' && link ? { other: link.number } : {}) }
  const ended = status.state === 'ended' && isObject(status.ended) ? (status.ended.reason as PullRequestWatchEnd) : undefined
  return {
    mode,
    state: ended ? 'ended' : mode === 'off' ? 'off' : status.state === 'paused' ? 'paused' : 'watching',
    ...(status.paused === 'rate-limited' || status.paused === 'signed-out' ? { paused: status.paused } : {}),
    ...(typeof status.nextCheckAt === 'string' ? { nextCheckAt: status.nextCheckAt } : {}),
    ...(ended ? { ended } : {}),
  }
}
