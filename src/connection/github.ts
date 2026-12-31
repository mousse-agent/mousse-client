// A pull request or issue of a thread, read and changed by the thread's computer with its GitHub login: routed rows of the
// desktop (mousse/src/shared/bridge/routed.ts) that take the thread. The computer refuses one the thread does not link
// and its folder's repository does not have, so this phone reaches nothing else through that login.
import { NetError } from '../net/errors'
import type { SessionLink } from '../net/session'
import type { PullRequestChange, PullRequestChanged, PullRequestChoiceKind, PullRequestChoices } from '../github/changes'
import type { PullRequestCommits, PullRequestFileContent, PullRequestFiles } from '../github/files'
import type { IssueDetail } from '../github/issues'
import type { GitPullRequestLookup, PullRequestCheckLog, PullRequestDetail, PullRequestIdentity, PullRequestMergeMethod } from '../github/types'
import { routedRead } from './workspaceFiles'

type Link = Pick<SessionLink, 'rpc'>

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
  constructor(private readonly link: Link) {}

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

  async mergeMethod(threadId: string, target: GitHubTarget): Promise<PullRequestMergeMethod | null | undefined> {
    // A merge names only the number, so the one it would merge is read first.
    const own = await this.own(threadId, target.number).catch((error: unknown) => {
      if (error instanceof NetError && error.code === 'pull_request_not_found') return undefined
      throw error
    })
    if (!own || !same(own.identity, target)) return undefined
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
}
