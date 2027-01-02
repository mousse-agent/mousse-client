// A pull request or issue of a thread, read and changed by the thread's computer with its GitHub login: routed rows of the
// desktop (mousse/src/shared/bridge/routed.ts) that take the thread. The computer refuses one the thread does not link
// and its folder's repository does not have, so this phone reaches nothing else through that login. The open pull requests
// of a project are read by the project. All of it needs Full on the computer: one that lets this phone only read refuses it.
import { NetError } from '../net/errors'
import type { SessionLink } from '../net/session'
import type { PullRequestChange, PullRequestChanged, PullRequestChoiceKind, PullRequestChoices } from '../github/changes'
import type { PullRequestCommits, PullRequestFileContent, PullRequestFiles } from '../github/files'
import type { IssueDetail } from '../github/issues'
import { readProblem } from '../github/panelLogic'
import { openPullRequestsOf, type OpenPullRequest } from '../github/threadPullRequests'
import type { GitPullRequestLookup, PullRequestCheckLog, PullRequestDetail, PullRequestIdentity, PullRequestMergeMethod } from '../github/types'
import { threadLink, watchOf, type PullRequestWatch, type PullRequestWatchMode } from '../github/watch'
import type { ThreadNotes } from './backgroundWork'
import { VIEW_LIVE } from './liveViews'
import { panelMessage } from './threadPanels'
import { routedRead } from './workspaceFiles'

type Link = Pick<SessionLink, 'rpc' | 'routedVersion'>

/** What to say when a read of GitHub failed: why, with what to do about it on the computer where that is known. */
export function gitHubMessage(error: unknown, fallback: string): string {
  const known = error instanceof NetError ? readProblem({ reason: error.details?.reason, message: error.message, resetAt: error.details?.resetAt }) : undefined
  return known ?? panelMessage(error, fallback)
}

/** The most open pull requests asked for: one request to GitHub. */
export const OPEN_PULL_REQUESTS = 100

/** A page of GitHub: its numbers are of one row, for pull requests and issues together. */
export interface GitHubTarget extends PullRequestIdentity {
  kind?: 'issue'
}

export type GitHubPage = PullRequestDetail | IssueDetail

export const isIssue = (page: GitHubPage): page is IssueDetail => !('headRefName' in page)

export interface GitHubApi {
  /** The pull request of the thread's branch. */
  find(threadId: string, force?: boolean): Promise<GitPullRequestLookup>
  /** The one with `number` in the repository of the thread's folder. */
  own(threadId: string, number: number, force?: boolean): Promise<PullRequestDetail>
  /** One the thread links, or of its folder's repository. An issue's address can turn out to be a pull request's. */
  read(threadId: string, target: GitHubTarget, force?: boolean): Promise<GitHubPage>
  choices(threadId: string, target: GitHubTarget, what: PullRequestChoiceKind): Promise<PullRequestChoices>
  /** Made once: a call that got no answer is asked for again under the same key, never made a second time. */
  change(threadId: string, target: GitHubTarget, change: PullRequestChange): Promise<PullRequestChanged>
  /**
   * How a merge is made in the repository of the thread's folder, the only one the computer merges in; undefined for a
   * pull request of another repository.
   */
  mergeMethod(threadId: string, target: GitHubTarget): Promise<PullRequestMergeMethod | null | undefined>
  /** Merges the commit that was shown: the computer refuses it when the branch moved on. */
  merge(threadId: string, target: GitHubTarget, headSha: string, method?: PullRequestMergeMethod): Promise<void>
  checkLog(threadId: string, target: GitHubTarget, job: string): Promise<PullRequestCheckLog>
  files(threadId: string, target: GitHubTarget, options?: { commit?: string; force?: boolean }): Promise<PullRequestFiles>
  file(threadId: string, target: GitHubTarget, file: { headSha: string; path: string; commit?: string }): Promise<PullRequestFileContent>
  commits(threadId: string, target: GitHubTarget, before?: string): Promise<PullRequestCommits>
  /** Whether this computer lists a project's open pull requests for a phone. */
  listsOpen(): Promise<boolean>
  /** The project's open pull requests, the one that changed last first: the newest `OPEN_PULL_REQUESTS` of them. */
  openPullRequests(projectId: string, force?: boolean): Promise<OpenPullRequest[]>
  /** The thread's watch for this pull request; undefined where there is none to set: an older computer, or one of another repository. */
  watch(threadId: string, target: GitHubTarget): Promise<PullRequestWatch | undefined>
  /**
   * Sets it, linking the thread to this pull request first where it can be. When the thread is linked to another one by now
   * and that can't be changed from here, nothing is set; the answer is how things stand, as `watch` has it.
   */
  setWatch(threadId: string, target: GitHubTarget, mode: PullRequestWatchMode): Promise<PullRequestWatch | undefined>
  /** Hears when the thread's watch may stand otherwise, while the thread is open; `news`: it saw something change on GitHub. */
  onWatch(threadId: string, listener: (news: boolean) => void): () => void
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function part<T>(result: Record<string, unknown>, key: string, holds: (value: Record<string, unknown>) => boolean): T {
  const value = result[key]
  if (!isObject(value) || !holds(value)) throw new NetError('bad_request', 'The computer sent an unexpected answer about this page.')
  return value as T
}

/** A page as the screen reads it: the lists it walks are there. */
const pageIn = (value: Record<string, unknown>) => isObject(value.identity) && typeof value.number === 'number' && typeof value.title === 'string'
  && Array.isArray(value.comments) && Array.isArray(value.labels) && Array.isArray(value.assignees)
const pullIn = (value: Record<string, unknown>) => pageIn(value) && Array.isArray(value.reviews) && Array.isArray(value.checkRuns) && isObject(value.checkCounts)

const same = (a: PullRequestIdentity, b: PullRequestIdentity) =>
  a.number === b.number && a.host.toLowerCase() === b.host.toLowerCase() && a.nameWithOwner.toLowerCase() === b.nameWithOwner.toLowerCase()

const named = ({ host, nameWithOwner, number }: GitHubTarget) => ({ host, nameWithOwner, number })

export class SessionGitHub implements GitHubApi {
  constructor(private readonly link: Link, private readonly notes?: ThreadNotes) {}

  async find(threadId: string, force = false): Promise<GitPullRequestLookup> {
    const result = await routedRead(this.link, 'pullRequests.get', { threadId, ...(force ? { force } : {}) })
    return part(result, 'lookup', (value) => value.state !== 'found' || isObject(value.pullRequest))
  }

  async own(threadId: string, number: number, force = false): Promise<PullRequestDetail> {
    return part(await routedRead(this.link, 'pullRequests.detail', { threadId, number, ...(force ? { force } : {}) }), 'detail', pullIn)
  }

  async read(threadId: string, target: GitHubTarget, force = false): Promise<GitHubPage> {
    const params = { threadId, ...named(target), ...(force ? { force } : {}) }
    if (target.kind === 'issue') {
      const result = await routedRead(this.link, 'issues.view', params)
      return isObject(result.pullRequest) ? part<PullRequestDetail>(result, 'pullRequest', pullIn) : part<IssueDetail>(result, 'issue', pageIn)
    }
    try {
      return part(await routedRead(this.link, 'pullRequests.view', params), 'detail', pullIn)
    } catch (error) {
      if (!(error instanceof NetError) || error.code !== 'pull_request_not_linked') throw error
      // The thread does not link it, but it can be one of the thread's own repository, as a link in another's text.
      const own = await this.own(threadId, target.number, force).catch(() => undefined)
      if (own && same(own.identity, target)) return own
      throw error
    }
  }

  async choices(threadId: string, target: GitHubTarget, what: PullRequestChoiceKind): Promise<PullRequestChoices> {
    const result = await routedRead(this.link, 'pullRequests.choices', { threadId, ...named(target), what })
    return part(result, 'choices', (value) => Array.isArray(value.labels) && Array.isArray(value.people))
  }

  async change(threadId: string, target: GitHubTarget, change: PullRequestChange): Promise<PullRequestChanged> {
    const params = { threadId, ...named(target), ...(target.kind ? { kind: target.kind } : {}), change }
    return part(await routedRead(this.link, 'pullRequests.change', params, { idem: crypto.randomUUID() }), 'changed', () => true)
  }

  /** Whether it is of the repository of the thread's folder, where a call can name it by its number alone. */
  private async isOwn(threadId: string, target: GitHubTarget): Promise<boolean> {
    const own = await this.own(threadId, target.number).catch((error: unknown) => {
      if (error instanceof NetError && error.code === 'pull_request_not_found') return undefined
      throw error
    })
    return own !== undefined && same(own.identity, target)
  }

  async mergeMethod(threadId: string, target: GitHubTarget): Promise<PullRequestMergeMethod | null | undefined> {
    // A merge names only the number, so the one it would merge is read first.
    if (!await this.isOwn(threadId, target)) return undefined
    const { method } = await routedRead(this.link, 'pullRequests.mergeMethod', { threadId })
    return method === 'merge' || method === 'squash' || method === 'rebase' ? method : null
  }

  async merge(threadId: string, target: GitHubTarget, headSha: string, method?: PullRequestMergeMethod): Promise<void> {
    if (await this.mergeMethod(threadId, target) === undefined) throw new NetError('bad_request', 'This pull request is of another repository. Merge it on GitHub.')
    await routedRead(this.link, 'pullRequests.merge', { threadId, number: target.number, headSha, ...(method ? { method } : {}) }, { idem: crypto.randomUUID() })
  }

  async checkLog(threadId: string, target: GitHubTarget, job: string): Promise<PullRequestCheckLog> {
    return part(await routedRead(this.link, 'pullRequests.checkLog', { threadId, ...named(target), job }), 'log', (value) => Array.isArray(value.lines))
  }

  async files(threadId: string, target: GitHubTarget, { commit, force }: { commit?: string; force?: boolean } = {}): Promise<PullRequestFiles> {
    const params = { threadId, ...named(target), ...(commit ? { commit } : {}), ...(force ? { force } : {}) }
    return part(await routedRead(this.link, 'pullRequests.files', params), 'files', (value) => Array.isArray(value.files) && typeof value.headSha === 'string')
  }

  async file(threadId: string, target: GitHubTarget, { headSha, path, commit }: { headSha: string; path: string; commit?: string }): Promise<PullRequestFileContent> {
    const params = { threadId, ...named(target), headSha, file: path, ...(commit ? { commit } : {}) }
    return part(await routedRead(this.link, 'pullRequests.file', params), 'content', (value) => 'original' in value && 'modified' in value)
  }

  async commits(threadId: string, target: GitHubTarget, before?: string): Promise<PullRequestCommits> {
    return part(await routedRead(this.link, 'pullRequests.commits', { threadId, ...named(target), ...(before ? { before } : {}) }), 'commits', (value) => Array.isArray(value.commits))
  }

  private async offers(...rows: string[]): Promise<boolean> {
    const versions = await Promise.all(rows.map((row) => this.link.routedVersion?.(row) ?? 0))
    return versions.every((version) => version >= 1)
  }

  listsOpen(): Promise<boolean> {
    return this.offers('pullRequests.list')
  }

  async openPullRequests(projectId: string, force = false): Promise<OpenPullRequest[]> {
    const { pullRequests } = await routedRead(this.link, 'pullRequests.list', { projectId, limit: OPEN_PULL_REQUESTS, ...(force ? { force } : {}) })
    if (!Array.isArray(pullRequests)) throw new NetError('bad_request', 'The computer sent an unexpected answer about the pull requests.')
    return openPullRequestsOf(pullRequests)
  }

  async watch(threadId: string, target: GitHubTarget): Promise<PullRequestWatch | undefined> {
    if (!await this.offers('pullRequests.watch', 'pullRequests.watchStatus')) return undefined
    // The status does not name the pull request: it is the one the thread is linked to.
    const [status, { thread }] = await Promise.all([routedRead(this.link, 'pullRequests.watchStatus', { threadId }), routedRead(this.link, 'threads.get', { threadId })])
    const link = threadLink(thread)
    const linked = link !== undefined && same(link, target)
    // Another one is linked by its number alone, in the repository of the thread's folder. Linked to the same number
    // elsewhere, the computer would take that one for it.
    if (!linked && (link?.number === target.number || !await this.isOwn(threadId, target))) return undefined
    return watchOf(part(status, 'status', (value) => typeof value.mode === 'string'), link, linked)
  }

  async setWatch(threadId: string, target: GitHubTarget, mode: PullRequestWatchMode): Promise<PullRequestWatch | undefined> {
    // The call acts on the pull request the thread is linked to, which can be another one since the bell was read. Turned
    // on with a number, the computer links that one of the folder's repository first. Where that repository can't be read,
    // the link alone has to do.
    let unread: unknown
    const own = mode !== 'off' && await this.isOwn(threadId, target).catch((error: unknown) => { unread = error; return false })
    const link = threadLink((await routedRead(this.link, 'threads.get', { threadId })).thread)
    const linked = link !== undefined && same(link, target)
    // The computer compares numbers alone, so it would take the same number of another repository for this one.
    if (!linked && (!own || link?.number === target.number)) {
      if (unread) throw unread
      return this.watch(threadId, target)
    }
    // A small gap is left: the link can move between that read and this call. Off, and one of another repository, then act
    // on the pull request it moved to; an own one is linked back, unless it moved to the same number elsewhere. The answer
    // has the thread as it was then, so that is known and said (`instead`).
    const params = { threadId, watch: mode, ...(own ? { number: target.number } : {}) }
    const answer = await routedRead(this.link, 'pullRequests.watch', params, { idem: crypto.randomUUID() })
    const now = threadLink(answer.thread)
    const here = now !== undefined && same(now, target)
    return { ...watchOf(part(answer, 'status', (value) => typeof value.mode === 'string'), now, here), ...(now && !here ? { instead: now } : {}) }
  }

  onWatch(threadId: string, listener: (news: boolean) => void): () => void {
    return this.notes?.(threadId, ({ type, data }) => {
      if (type === VIEW_LIVE) listener(false)
      else if (type === 'pullRequests.updated') listener(isObject(data) && Array.isArray(data.changes) && data.changes.length > 0)
    }) ?? (() => undefined)
  }
}
