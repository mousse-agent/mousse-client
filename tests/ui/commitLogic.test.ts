// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { NetError } from '../../src/net/errors'
import type { CommitRun } from '../../src/connection/commitRuns'
import type { GitFolder, Uncommitted, UncommittedFile } from '../../src/connection/threadGit'
import type { GitPullRequestInfo, GitPullRequestLookup } from '../../src/github/types'
import { askAgent, checksRun, foundWords, goWords, nextStep, overtaken, reaches, runProblem, runWords, stepsTo, usualReach } from '../../src/ui/changes/commitLogic'

const folder = (change: Partial<GitFolder> = {}): GitFolder => ({ isRepo: true, branch: 'relay-backoff', published: true, unpushed: 0, behind: 0, hasRemote: true, agentWorking: false, ...change })
const file = (path: string, change: Partial<UncommittedFile> = {}): UncommittedFile => ({ path, change: 'modified', additions: 1, deletions: 0, binary: false, tooLarge: false, version: 'v1', included: 'yes', ...change })
const files = (...list: UncommittedFile[]): Uncommitted => ({ files: list, truncated: false, selection: { mode: 'all' } })
const pull = (change: Partial<GitPullRequestInfo> = {}): GitPullRequestInfo => ({ number: 7, title: 'Back off', url: 'https://github.com/o/r/pull/7', state: 'open', isDraft: false, checks: 'pending', checkCounts: { passed: 0, failed: 0, pending: 0, waiting: 0, total: 0 }, ...change })
const found = (change: Partial<GitPullRequestInfo> = {}): GitPullRequestLookup => ({ state: 'found', pullRequest: pull(change) })
const none: GitPullRequestLookup = { state: 'none', isDefaultBranch: false }
const main: GitPullRequestLookup = { state: 'none', isDefaultBranch: true }
const noGitHub: GitPullRequestLookup = { state: 'unavailable', reason: 'unauthenticated', message: 'Sign in to GitHub on the computer.' }

describe('what comes next with a thread’s changes', () => {
  it('commits what is not committed first, then pushes, then opens a pull request, then shows it', () => {
    expect(nextStep(folder({ unpushed: 2 }), files(file('a'), file('b', { included: 'no' })), none)).toEqual({ kind: 'commit', files: 2, chosen: 1 })
    expect(nextStep(folder({ unpushed: 2 }), files(), none)).toEqual({ kind: 'push', commits: 2 })
    expect(nextStep(folder(), files(), none)).toEqual({ kind: 'pullRequest' })
    expect(nextStep(folder(), files(), found())).toMatchObject({ kind: 'found' })
  })

  it('offers no pull request where there can be none yet, or none at all', () => {
    // A new branch with nothing on it was never pushed.
    expect(nextStep(folder({ published: false }), files(), none)).toBeUndefined()
    expect(nextStep(folder(), files(), main)).toBeUndefined()
    expect(nextStep(folder(), files(), noGitHub)).toBeUndefined()
    expect(nextStep(folder(), files(), undefined)).toBeUndefined()
    expect(nextStep(folder({ isRepo: false }), files(file('a')), none)).toBeUndefined()
    // Commits that have nowhere to go are nothing to do.
    expect(nextStep(folder({ published: false, hasRemote: false, unpushed: 2 }), files(), none)).toBeUndefined()
  })

  it('says why it can’t go on', () => {
    expect(nextStep(folder(), files(file('a', { change: 'conflict' }), file('b')), none)).toEqual({ kind: 'conflicts', files: 1 })
    expect(nextStep(folder({ agentWorking: true }), files(file('a')), none)).toMatchObject({ blocked: 'The agent is still working here' })
    expect(nextStep(folder({ branch: null }), files(file('a')), none)).toMatchObject({ blocked: 'No branch is checked out' })
    expect(nextStep(folder({ unpushed: 1, behind: 1 }), files(), none)).toMatchObject({ blocked: 'The remote has 1 newer commit. Pull first' })
    expect(nextStep(folder({ unpushed: 1, inProgress: 'rebase' }), files(), none)).toMatchObject({ blocked: 'A rebase is stopped part way' })
  })
})

describe('how far one tap goes', () => {
  it('goes to the pull request where there can be one', () => {
    const list = reaches('commit', folder(), none, 'Studio Mac')
    expect(list.map(({ title, detail }) => [title, detail])).toEqual([
      ['Commit', 'Stays on Studio Mac'],
      ['Commit and push', 'Goes to GitHub, on the branch relay-backoff'],
      ['Commit, push and open a pull request', 'Title and description come from the thread'],
    ])
    expect(usualReach(list, none)).toBe('pullRequest')
    expect(reaches('push', folder(), none, 'Mac').map(({ title }) => title)).toEqual(['Push', 'Push and open a pull request'])
    expect(reaches('pullRequest', folder(), none, 'Mac').map(({ title }) => title)).toEqual(['Open a pull request'])
  })

  it('goes into the pull request the branch has, which needs no other', () => {
    const list = reaches('commit', folder(), found(), 'Mac')
    expect(list.map(({ detail }) => detail)).toEqual(['Stays on Mac', 'Updates pull request #7'])
    expect(usualReach(list, found())).toBe('push')
    // A merged one takes no more: the next is a new one.
    expect(usualReach(reaches('commit', folder(), found({ state: 'merged' }), 'Mac'), found({ state: 'merged' }))).toBe('pullRequest')
  })

  it('only commits on the main branch, or where it can’t go further, unless the person picks more', () => {
    const list = reaches('commit', folder({ branch: 'main' }), main, 'Mac')
    expect(list.map(({ detail, blocked }) => [detail, !!blocked])).toEqual([['Stays on Mac', false], ['Goes straight to main', false], ['main is the main branch, so it can’t have one', true]])
    expect(usualReach(list, main)).toBe('commit')
    const away = reaches('commit', folder(), noGitHub, 'Mac')
    expect(away.map(({ detail }) => detail).slice(1)).toEqual(['Goes online, on the branch relay-backoff', 'Sign in to GitHub on the computer.'])
    expect(usualReach(away, noGitHub)).toBe('commit')
    expect(reaches('commit', folder({ hasRemote: false }), none, 'Mac').map(({ blocked }) => !!blocked)).toEqual([false, true, true])
    expect(usualReach(reaches('commit', folder(), undefined, 'Mac'), undefined)).toBe('commit')
  })

  it('names the steps it does and the button for them', () => {
    expect(stepsTo('commit', 'pullRequest')).toEqual(['commit', 'push', 'pullRequest'])
    expect(stepsTo('push', 'push')).toEqual(['push'])
    expect([['commit', 'pullRequest'], ['commit', 'push'], ['commit', 'commit'], ['push', 'pullRequest'], ['push', 'push'], ['pullRequest', 'pullRequest']].map(([a, b]) => goWords(stepsTo(a as 'commit', b as 'push'))))
      .toEqual(['Do all three', 'Commit and push', 'Commit', 'Push and open it', 'Push', 'Open the pull request'])
  })
})

describe('what it says of a run', () => {
  const run = (change: Partial<CommitRun>): CommitRun => ({ steps: ['commit', 'push', 'pullRequest'], at: 1, state: 'running', branch: 'relay-backoff', ...change })

  it('says where it is, how it ended, and why it stopped', () => {
    expect(runWords(run({}), 'Mac')).toEqual({ title: 'Pushing…', detail: 'Step 2 of 3' })
    expect(runWords(run({ steps: ['commit'], at: 0 }), 'Mac')).toEqual({ title: 'Committing…' })
    expect(runWords(run({ at: 3, state: 'done', pullRequest: pull() }), 'Mac')).toEqual({ title: 'Pull request #7 is open', detail: 'Its checks start now.' })
    expect(runWords(run({ steps: ['commit'], at: 1, state: 'done' }), 'Mac').title).toBe('Committed')
    expect(runWords(run({ steps: ['commit', 'push'], at: 2, state: 'done' }), 'Mac').title).toBe('Pushed')
    expect(runWords(run({ state: 'failed', error: new NetError('git_failed', 'No rights to push.') }), 'Mac')).toEqual({ title: 'The push didn’t go through', detail: 'No rights to push.' })
  })

  it('says what to do about a failure, and hands it to the agent in words of its own', () => {
    expect(runProblem(new NetError('stale'))).toContain('The files changed meanwhile')
    expect(runProblem(new NetError('outcome_uncertain'))).toContain('can’t say if this went through')
    expect(runProblem(new NetError('peer_offline'))).toBe('The computer didn’t answer.')
    expect(runProblem(undefined)).toBe('It didn’t work.')
    expect(askAgent(run({ state: 'failed', error: new NetError('git_failed', 'Rejected.\nFetch first.') }))).toBe('Pushing the branch `relay-backoff` failed:\n\n> Rejected.\n> Fetch first.\n\nPlease sort it out and finish it.')
    expect(askAgent(run({ at: 0, state: 'failed', error: new NetError('git_failed', 'Lint failed.') }))).toContain('Committing on the branch `relay-backoff` failed')
  })

  it('does not say that nothing happened when the computer never said', () => {
    const title = (at: number, error: unknown) => runWords(run({ at, state: 'failed', error }), 'Mac').title
    expect([title(0, new NetError('outcome_uncertain')), title(1, new NetError('peer_offline')), title(2, new NetError('outcome_uncertain'))])
      .toEqual(['The commit may not have gone through', 'The push may not have gone through', 'The pull request may not have opened'])
    expect(title(0, new NetError('git_failed', 'Lint failed.'))).toBe('Nothing was committed')
  })

  it('knows a failure that was put right since', () => {
    const over = (at: number, where: GitFolder, left: Uncommitted, lookup: GitPullRequestLookup) => overtaken(run({ at, state: 'failed' }), where, left, lookup)
    expect([over(0, folder(), files(file('a')), none), over(0, folder({ unpushed: 1 }), files(), none)]).toEqual([false, true])
    expect([over(1, folder({ unpushed: 1 }), files(), none), over(1, folder(), files(file('a')), none)]).toEqual([false, true])
    expect([over(2, folder(), files(), none), over(2, folder(), files(), found())]).toEqual([false, true])
    expect(overtaken(run({ at: 0 }), folder(), files(), none)).toBe(false)
  })

  it('says how a pull request stands', () => {
    const counts = (change: Partial<GitPullRequestInfo['checkCounts']>) => ({ checkCounts: { passed: 1, failed: 0, pending: 0, waiting: 0, total: 3, ...change } })
    expect(foundWords(pull())).toBe('Open')
    expect(foundWords(pull(counts({ pending: 2 })))).toBe('Open · checks are running')
    expect(foundWords(pull(counts({ failed: 1, pending: 1 })))).toBe('Open · 1 check failed')
    expect(foundWords(pull(counts({ pending: 1, waiting: 1 })))).toBe('Open · checks wait for approval')
    expect(foundWords(pull({ isDraft: true, ...counts({}) }))).toBe('Draft · checks passed')
    expect(foundWords(pull({ state: 'merged', ...counts({ failed: 1 }) }))).toBe('Merged')
    expect([checksRun(pull(counts({ pending: 1 }))), checksRun(pull(counts({ pending: 1, waiting: 1 }))), checksRun(pull({ state: 'merged', ...counts({ pending: 1 }) }))]).toEqual([true, false, false])
  })
})
