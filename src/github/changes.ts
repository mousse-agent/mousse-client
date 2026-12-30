import type { IssueDetail, IssueLabel } from './issues'
import type { RemarkChange } from './remarks'
import type { PullRequestComment, PullRequestDetail } from './types'

/**
 * What a person changes on a pull request or issue from its page. The host numbers both together and keeps their
 * labels, people, text, comments and state the same way, so one call serves both.
 */

/** A text as it was when the person started to edit it, and what they made of it. */
export interface TextEdit {
  from: string
  to: string
}

export type PullRequestChange =
  /** `add` goes first, so nothing is ever left with neither. Reviewers are logins, or teams as `owner/team`. */
  | { type: 'labels' | 'assignees' | 'reviewers'; add: string[]; remove: string[] }
  /** Refused when the text on the host is no longer `from`. */
  | { type: 'text'; title?: TextEdit; body?: TextEdit }
  | { type: 'state'; open: boolean; reason?: 'completed' | 'not_planned' }
  | { type: 'draft'; draft: boolean }
  /** Brings the base branch into the pull request's, with a merge commit or by rebasing its commits. */
  | { type: 'update-branch'; method: 'merge' | 'rebase' }
  /** Runs one job again, or every failed job of the runs. `ids` are the host's (`PullRequestCheck.job` and `run`). */
  | { type: 'rerun'; what: 'job' | 'failed-jobs'; ids: string[] }
  /** Lets the runs start that wait because the change comes from someone new to the repository. */
  | { type: 'approve-runs'; ids: string[] }
  /** Comments and reviews. */
  | RemarkChange

/** What a change made different, as the host answered; `added` is a comment it now has. */
export type PullRequestChanged = Partial<
  Pick<PullRequestDetail, 'title' | 'body' | 'isDraft' | 'reviewRequests'> & Pick<IssueDetail, 'state' | 'stateReason' | 'labels' | 'assignees'>
  & { added: PullRequestComment }
>

export type PullRequestChoiceKind = 'labels' | 'people'

/** What a picker offers: the repository's labels, or the people who can be assigned and asked to review. */
export interface PullRequestChoices {
  labels: IssueLabel[]
  /** Logins. */
  people: string[]
  /** By login, where the host serves their photo. */
  photos: Record<string, string>
  /** There are more than were read. */
  truncated: boolean
  /** Whether the account may change them; null when the host did not say. */
  canChange: boolean | null
}
