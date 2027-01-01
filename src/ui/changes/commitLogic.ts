// What can happen next with a thread's changes, and how far one tap may take them: commit, push, pull request. The
// desktop's footer asks the same questions in the same order (mousse/src/renderer/components/changes/changesModel.ts).
import type { CommitRun, CommitStep } from '../../connection/commitRuns'
import type { GitFolder, Uncommitted } from '../../connection/threadGit'
import { panelMessage } from '../../connection/threadPanels'
import { isUnreachable } from '../../connection/types'
import { pullRequestBadge } from '../../github/panelLogic'
import type { GitPullRequestInfo, GitPullRequestLookup } from '../../github/types'

export const STEPS: readonly CommitStep[] = ['commit', 'push', 'pullRequest']

export type NextStep =
  | { kind: 'conflicts'; files: number }
  /** `chosen`: how many of the files the commit takes. */
  | { kind: 'commit'; files: number; chosen: number; blocked?: string }
  | { kind: 'push'; commits: number; blocked?: string }
  /** Everything is pushed, and the branch could have a pull request. */
  | { kind: 'pullRequest' }
  | { kind: 'found'; pullRequest: GitPullRequestInfo }

export const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`

const openPullRequest = (lookup: GitPullRequestLookup | undefined): GitPullRequestInfo | undefined =>
  lookup?.state === 'found' && lookup.pullRequest.state === 'open' ? lookup.pullRequest : undefined

/** Why nothing can be pushed from here; undefined when it can. */
function pushBlock(folder: GitFolder): string | undefined {
  if (!folder.branch) return 'No branch is checked out'
  if (folder.inProgress) return `A ${folder.inProgress} is stopped part way`
  if (!folder.hasRemote) return 'This project has nowhere to push to yet'
  if (folder.behind > 0) return `The remote has ${plural(folder.behind, 'newer commit')}. Pull first`
  return undefined
}

/** Why the branch can't get a pull request; undefined when it can. */
function pullRequestBlock(folder: GitFolder, lookup: GitPullRequestLookup): string | undefined {
  if (lookup.state === 'unavailable') return lookup.message
  if (lookup.state === 'none' && lookup.isDefaultBranch) return `${folder.branch} is the main branch, so it can’t have one`
  if (lookup.state === 'none' && lookup.isDefaultBranch === null) return 'Couldn’t tell which branch is the main one'
  return undefined
}

/** The one thing to do next; undefined when there is nothing. The pull request is not known while it is looked up. */
export function nextStep(folder: GitFolder, { files }: Uncommitted, lookup: GitPullRequestLookup | undefined): NextStep | undefined {
  if (!folder.isRepo) return undefined
  const conflicts = files.filter((file) => file.change === 'conflict').length
  if (conflicts) return { kind: 'conflicts', files: conflicts }
  if (files.length) {
    return {
      kind: 'commit', files: files.length, chosen: files.filter((file) => file.included !== 'no').length,
      ...(folder.agentWorking ? { blocked: 'The agent is still working here' } : folder.branch ? {} : { blocked: 'No branch is checked out' }),
    }
  }
  if (folder.unpushed) {
    const blocked = pushBlock(folder)
    // Commits with nowhere to go are nothing to do.
    if (folder.hasRemote) return { kind: 'push', commits: folder.unpushed, ...(blocked ? { blocked } : {}) }
  }
  if (lookup?.state === 'found') return { kind: 'found', pullRequest: lookup.pullRequest }
  if (folder.published && lookup?.state === 'none' && lookup.isDefaultBranch === false && !pushBlock(folder)) return { kind: 'pullRequest' }
  return undefined
}

/** How a pull request stands, in a line: "Open · checks are running". */
export function foundWords({ checkCounts: { failed, pending, waiting, total }, ...pullRequest }: GitPullRequestInfo): string {
  const { label } = pullRequestBadge(pullRequest)
  if (pullRequest.state !== 'open' || !total) return label
  const checks = failed ? `${plural(failed, 'check')} failed` : pending > waiting ? 'checks are running' : waiting ? 'checks wait for approval' : 'checks passed'
  return `${label} · ${checks}`
}

/** Its checks still run, so how it stands moves on by itself. */
export const checksRun = ({ state, checkCounts }: GitPullRequestInfo): boolean => state === 'open' && checkCounts.pending > checkCounts.waiting

export interface Reach {
  step: CommitStep
  title: string
  detail: string
  /** It can't go this far, and `detail` says why. */
  blocked?: boolean
}

/** How far it can go from `first`, each with what that means, the nearest first. */
export function reaches(first: CommitStep, folder: GitFolder, lookup: GitPullRequestLookup | undefined, computer: string): Reach[] {
  const push = pushBlock(folder)
  const open = openPullRequest(lookup)
  const mainBranch = lookup?.state === 'none' && lookup.isDefaultBranch === true
  const all: Reach[] = [
    { step: 'commit', title: 'Commit', detail: `Stays on ${computer}` },
    {
      step: 'push', title: first === 'commit' ? 'Commit and push' : 'Push',
      detail: push ?? (open ? `Updates pull request #${open.number}` : mainBranch ? `Goes straight to ${folder.branch}` : `Goes ${lookup && lookup.state !== 'unavailable' ? 'to GitHub' : 'online'}, on the branch ${folder.branch}`),
      ...(push ? { blocked: true } : {}),
    },
  ]
  // With one open already, a push is all it takes.
  if (!open) {
    const why = push ?? (lookup ? pullRequestBlock(folder, lookup) : undefined)
    all.push({
      step: 'pullRequest',
      title: first === 'commit' ? 'Commit, push and open a pull request' : first === 'push' ? 'Push and open a pull request' : 'Open a pull request',
      detail: why ?? (lookup ? 'Title and description come from the thread' : 'Looking for a pull request…'),
      ...(why || !lookup ? { blocked: true } : {}),
    })
  }
  return all.slice(all.findIndex(({ step }) => step === first))
}

/**
 * How far it goes unless the person says otherwise: to the pull request where there can be one, or into the one that is
 * open. Else only the first step, so nothing goes onto a main branch that was not asked for.
 */
export function usualReach(list: readonly Reach[], lookup: GitPullRequestLookup | undefined): CommitStep {
  const can = (step: CommitStep) => list.some((entry) => entry.step === step && !entry.blocked)
  if (can('pullRequest')) return 'pullRequest'
  return openPullRequest(lookup) && can('push') ? 'push' : list[0]!.step
}

export const stepsTo = (first: CommitStep, last: CommitStep): CommitStep[] => STEPS.slice(STEPS.indexOf(first), STEPS.indexOf(last) + 1)

/** What the button that starts it says. */
export function goWords(steps: readonly CommitStep[]): string {
  if (steps.length === 3) return 'Do all three'
  if (steps.length === 2) return steps[0] === 'commit' ? 'Commit and push' : 'Push and open it'
  return steps[0] === 'commit' ? 'Commit' : steps[0] === 'push' ? 'Push' : 'Open the pull request'
}

export const STEP_NAMES: Record<CommitStep, string> = { commit: 'Commit', push: 'Push', pullRequest: 'Open the pull request' }
export const DOING: Record<CommitStep, string> = { commit: 'Committing…', push: 'Pushing…', pullRequest: 'Opening the pull request…' }
const DID_NOT: Record<CommitStep, string> = { commit: 'Nothing was committed', push: 'The push didn’t go through', pullRequest: 'The pull request didn’t open' }
/** The computer never said: it may be done. */
const MAY_NOT: Record<CommitStep, string> = { commit: 'The commit may not have gone through', push: 'The push may not have gone through', pullRequest: 'The pull request may not have opened' }

const codeOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code
const unsure = (error: unknown): boolean => codeOf(error) === 'outcome_uncertain' || isUnreachable(error)

/** The step that failed is done after all, or needs no doing any more: on the computer, or before the answer got lost. */
export function overtaken(run: CommitRun, folder: GitFolder, { files }: Uncommitted, lookup: GitPullRequestLookup | undefined): boolean {
  if (run.state !== 'failed') return false
  const step = run.steps[run.at]
  return step === 'commit' ? !files.length : step === 'push' ? !folder.unpushed : openPullRequest(lookup) !== undefined
}

/** What a run says of itself in a line, and a quieter one under it. */
export function runWords(run: CommitRun, computer: string): { title: string; detail?: string } {
  const step = run.steps[run.at]
  if (run.state === 'running' && step) return { title: DOING[step], ...(run.steps.length > 1 ? { detail: `Step ${run.at + 1} of ${run.steps.length}` } : {}) }
  if (run.state === 'failed' && step) return { title: (unsure(run.error) ? MAY_NOT : DID_NOT)[step], detail: runProblem(run.error) }
  if (run.pullRequest) return { title: `Pull request #${run.pullRequest.number} is open`, detail: run.existing ? 'It has your new commits.' : 'Its checks start now.' }
  return run.steps.includes('push')
    ? { title: 'Pushed', detail: `It’s online, on the branch ${run.branch}.` }
    : { title: 'Committed', detail: `It stays on ${computer} until you push.` }
}

/** The files are not what was shown: they are read again, and the person looks again. */
export const filesMoved = (error: unknown): boolean => codeOf(error) === 'stale' || codeOf(error) === 'nothing_selected'

/** Why a step failed, in words that say what to do. */
export function runProblem(error: unknown): string {
  if (filesMoved(error)) return 'The files changed meanwhile. Have another look, then commit.'
  if (codeOf(error) === 'outcome_uncertain') return 'The computer can’t say if this went through. Check what’s left here before you try again.'
  return panelMessage(error, error instanceof Error && error.message ? error.message : 'It didn’t work.')
}

/** What the agent is asked when a step failed. */
export function askAgent(run: CommitRun): string {
  const step = run.steps[run.at]
  const what = step === 'pullRequest' ? `Opening a pull request for the branch \`${run.branch}\`` : `${step === 'commit' ? 'Committing on' : 'Pushing'} the branch \`${run.branch}\``
  return `${what} failed:\n\n> ${runProblem(run.error).trim().replace(/\n/g, '\n> ')}\n\nPlease sort it out and finish it.`
}

export const ASK_CONFLICTS = 'Some files here have merge conflicts. Please resolve them and tell me how you did.'
