// What a pull request is on the wire, as the desktop's src/shared/pullRequests.ts names it. The files beside this one are
// the desktop's too, so both apps say the same of the same page: pullRequestRemarks (remarks.ts), issues, pullRequestFiles
// (files.ts), pullRequestChanges (changes.ts), pullRequestText (text.ts) of src/shared, and of its renderer the panel,
// activity, header and waits logic.
import type { HostReference, IssueLabel } from './issues'
import type { PageActivity, RemarkCode } from './remarks'

export type PullRequestCheckState = 'passing' | 'failing' | 'pending' | 'none'

export interface GitPullRequestInfo {
  number: number
  title: string
  url: string
  state: 'open' | 'closed' | 'merged'
  isDraft: boolean
  /** The branch the pull request comes from and the one it targets; the host reports them with the lookup. */
  headRefName?: string
  baseRefName?: string
  checks: PullRequestCheckState
  /** `waiting` counts checks that need a maintainer's approval to run; they are also in `pending`. */
  checkCounts: { passed: number; failed: number; pending: number; waiting: number; total: number }
  /** When the computer asked the host for this; absent from older computers. */
  askedAt?: number
}

export type GitPullRequestLookup =
  /** `others` are the branch's earlier (or other) pull requests in this repository, newest first; absent from older daemons. */
  | { state: 'found'; pullRequest: GitPullRequestInfo; others?: GitPullRequestInfo[] }
  /** isDefaultBranch is null when the repository's default branch could not be read. */
  | { state: 'none'; isDefaultBranch: boolean | null }
  | {
      state: 'unavailable'
      reason: 'gh-missing' | 'unauthenticated' | 'not-github' | 'no-branch' | 'rate-limited' | 'error'
      message: string
      /** When the host answers again (ISO), with `rate-limited` and when the host says so. */
      resetAt?: string
    }

export interface PullRequestCheck {
  name: string
  state: PullRequestCheckState | 'skipped' | 'waiting'
  url: string | null
  workflowName?: string
  startedAt?: string
  /** When a check run finished, by the host's clock; absent for a status and for one still running. */
  completedAt?: string
  /** The host's ids of the job and the run it is part of: its log can be read and it can run again. Absent for a check of another service. */
  job?: string
  run?: string
}

/** The end of a check's log: what its failed step printed last. */
export interface PullRequestCheckLog {
  /** The step that failed; null when the host names none. */
  step: string | null
  /** Oldest first, without times and colours. */
  lines: string[]
  /** The step printed more before these. */
  truncated: boolean
  /** Why there are no lines, in words for a person. */
  none: string | null
}

export interface RepositoryIdentity {
  host: string
  nameWithOwner: string
}

export interface PullRequestIdentity extends RepositoryIdentity {
  number: number
}

/** What the host says about the approval of a pull request; null when no review is required and none was given. */
export type PullRequestReviewDecision = 'approved' | 'changes_requested' | 'review_required'

export type PullRequestReviewVerdict = 'approved' | 'changes_requested' | 'commented' | 'dismissed' | 'pending'

export interface PullRequestReview {
  id: string
  author: string
  /** The host's word for how the author relates to the repository, for example `OWNER`, `MEMBER` or `NONE`. */
  authorAssociation: string
  state: PullRequestReviewVerdict
  body: string
  bodyTruncated: boolean
  submittedAt: string | null
  /** The review was made on another commit than the newest one. */
  outdated: boolean
  /** The author changed the review after posting it. */
  edited: boolean
  /** When the review body was last edited, by the host's clock; absent when never edited or unknown. */
  editedAt?: string | null
  url: string
}

/** A comment on the conversation (`path` is null) or on a line of the diff. */
export interface PullRequestComment {
  id: string
  author: string
  authorAssociation: string
  body: string
  /** The body was cut; the full text is on the host. */
  bodyTruncated: boolean
  createdAt: string
  edited: boolean
  /** When the comment body was last edited, by the host's clock; absent when never edited or unknown. */
  editedAt?: string | null
  url: string
  path: string | null
  /** Null for a conversation comment, and for a line comment whose line is no longer in the diff. */
  line: number | null
  startLine: number | null
  side: 'LEFT' | 'RIGHT' | null
  inReplyTo: string | null
  /** The id a line comment is changed by on the host, where `id` is another; see `remarkNodeId`. */
  nodeId?: string
  /** The code the first comment of a thread is about. */
  code?: RemarkCode
  /** Where a line comment was made: the newest commit then, and its lines in that one. */
  made?: { commit: string; line: number; startLine: number | null }
}

/** A pull request with everything the side card and the pull request panel show. */
export interface PullRequestDetail extends GitPullRequestInfo {
  identity: PullRequestIdentity
  body: string
  /** The description was cut; the full text is on the host. */
  bodyTruncated?: boolean
  author: string
  /** How the author relates to the repository, as the host says it: `OWNER`, `MEMBER`, `COLLABORATOR`, `NONE`, ... */
  authorAssociation: string
  headRefName: string
  baseRefName: string
  headSha: string
  /** `owner/repo` of the head branch; null when that repository was deleted. */
  headRepository: string | null
  baseRepository: string
  isCrossRepository: boolean
  reviewDecision: PullRequestReviewDecision | null
  reviews: PullRequestReview[]
  /** Who is asked to review and has not since: logins, and teams as `owner/team`. Null when the host did not say. */
  reviewRequests: string[] | null
  /** Logins. */
  assignees: string[]
  labels: IssueLabel[]
  additions: number
  deletions: number
  changedFiles: number
  /** Null when the host did not say. */
  commitCount: number | null
  /** The issues a merge closes. */
  closingIssues: HostReference[]
  /** Conversation comments and line comments, oldest first. */
  comments: PullRequestComment[]
  /** More line comments exist than the newest ones held in `comments`. */
  commentsTruncated: boolean
  /** Why line comments are missing from `comments`, in the host's words: reading them failed, and the rest was read. */
  lineCommentsError?: string
  /** Every check with its own state and link. */
  checkRuns: PullRequestCheck[]
  createdAt: string
  updatedAt: string
  mergedAt: string | null
  closedAt: string | null
  /** Whether the host would merge it now; absent from older daemons, which reads as unknown. */
  mergeState?: PullRequestMergeState
  /** What is around the comments and reviews; absent when it could not be read. */
  activity?: PageActivity
  /**
   * Address in a remark -> where GitHub serves it: its proxy copy of an outside image (`camo.githubusercontent.com`), and
   * the signed address of an attached image or video (`attachmentAddress`), which ends after minutes and is never stored
   * or logged. Absent from older daemons.
   */
  imageProxies?: Record<string, string>
}

/**
 * Whether the host would merge a pull request now (GitHub's `mergeStateStatus`, with `mergeable` for conflicts).
 * `clean` merges; `unstable` merges with checks that are not passing; `unknown` is still being worked out by the host.
 */
export type PullRequestMergeState = 'clean' | 'unstable' | 'blocked' | 'behind' | 'conflicting' | 'draft' | 'unknown'

/** How a pull request is merged: a merge commit, one squashed commit, or its commits rebased onto the base. */
export type PullRequestMergeMethod = 'merge' | 'squash' | 'rebase'
