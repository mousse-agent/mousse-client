import type { PullRequestBadge } from '../../github/panelLogic'
import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, type IconComponent } from './icons'

/** A pull request's icon by how it stands, the same everywhere one shows. */
export const PULL_REQUEST_ICONS: Record<PullRequestBadge['label'], IconComponent> = { Open: GitPullRequest, Draft: GitPullRequestDraft, Merged: GitMerge, Closed: GitPullRequestClosed }
