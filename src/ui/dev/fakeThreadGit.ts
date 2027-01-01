// Git of the threads' folders for the fake connection: files to commit, a push and a pull request, without a desktop.
// The relay thread has work of its own on a branch, the redesign thread one file for the pull request it has, and the
// voices thread works on main. Everything else is committed.
import { shownChanges, type CommitInput, type GitFolder, type PullRequestWords, type StepCall, type ThreadGitApi, type Uncommitted, type UncommittedFile } from '../../connection/threadGit'
import type { ChangedFileSides } from '../../connection/threadPanels'
import type { GitPullRequestInfo, GitPullRequestLookup } from '../../github/types'
import { NetError } from '../../net/errors'
import { diffLines } from '../lib/lineDiff'

interface FakeFile { path: string; before: string | null; after: string; included: UncommittedFile['included'] }
interface FakeFolder { branch: string; main?: boolean; published: boolean; unpushed: number; files: FakeFile[]; chosen: boolean }

const file = (path: string, before: string | null, after: string): FakeFile => ({ path, before, after, included: 'yes' })

const folders = (): Record<string, FakeFolder> => ({
  't-relay': {
    branch: 'relay-backoff', published: false, unpushed: 0, chosen: false,
    files: [
      file('src/relay/backoff.ts', null, `/** How long to wait before the next try: longer each time, and never all at once. */
export function backoff(tries: number, random = Math.random): number {
  const most = Math.min(30_000, 500 * 2 ** tries)
  return most / 2 + random() * (most / 2)
}
`),
      file('src/relay/link.ts', `import { connect } from './socket'

export async function keepOpen(url: string) {
  for (;;) {
    await connect(url).closed
    await sleep(1000)
  }
}
`, `import { backoff } from './backoff'
import { connect } from './socket'

export async function keepOpen(url: string) {
  let tries = 0
  for (;;) {
    const link = connect(url)
    if (await link.opened) tries = 0
    await link.closed
    await sleep(backoff(tries++))
  }
}
`),
      file('tests/relay/backoff.test.ts', null, `import { backoff } from '../../src/relay/backoff'

it('waits longer each time', () => {
  expect(backoff(0, () => 1)).toBe(500)
  expect(backoff(3, () => 1)).toBe(4000)
  expect(backoff(20, () => 1)).toBe(30_000)
})
`),
      file('notes.txt', null, 'Ask Priya how long the relay keeps a link.\nTry it on a train.\n'),
    ],
  },
  't-redesign': {
    branch: 'thread-panels', published: true, unpushed: 0, chosen: false,
    files: [file('src/ui/theme/app.css', '.m-page-layer {\n  position: absolute;\n  inset: 0;\n  z-index: 10;\n}\n', '.m-page-layer {\n  position: absolute;\n  inset: 0;\n  z-index: 20;\n}\n')],
  },
  't-voices': {
    branch: 'main', main: true, published: true, unpushed: 0, chosen: false,
    files: [file('src/speech/voices.ts', "export const VOICES = ['af_nicole']\n", "export const VOICES = ['af_nicole', 'bf_emma', 'am_adam']\n")],
  },
})

const MESSAGES: Record<string, string[]> = {
  't-relay': ['Wait longer between tries to reach the relay', 'Back off when the relay is away, and start over once it answers'],
  't-redesign': ['Show a thread’s page over its list'],
  't-voices': ['Add Emma and Adam to the voices'],
}

const PULL_REQUEST: PullRequestWords = {
  title: 'Wait longer between tries to reach the relay',
  body: 'The phone tried the relay every second, also while it was away for an hour. Each wait is now twice the last, up to 30 seconds, and starts over once the relay answers.',
  base: 'main',
}

export class FakeThreadGit implements ThreadGitApi {
  /** Every call, for tests. */
  readonly calls: Array<{ method: string; threadId: string; key?: string; input?: unknown }> = []
  /** What the next call of a step answers instead, for tests. */
  readonly failures = new Map<string, unknown>()
  /** An older computer does not take commits from a phone. */
  takesCommits = true
  /** How long a commit, a push and a pull request take. */
  stepMs: number
  private readonly folders = folders()
  private readonly answers = new Map<string, unknown>()
  private round = 1
  private written = new Map<string, number>()

  constructor(
    private readonly latencyMs: number,
    private readonly working: (threadId: string) => boolean,
    private readonly pulls: { find(threadId: string): Promise<GitPullRequestLookup>; open(threadId: string, branch: string, words: PullRequestWords): GitPullRequestInfo },
  ) {
    this.stepMs = latencyMs * 5
  }

  private async answer<T>(method: string, threadId: string, value: () => T, { ms = this.latencyMs, key, input }: { ms?: number; key?: string; input?: unknown } = {}): Promise<T> {
    this.calls.push({ method, threadId, ...(key ? { key } : {}), ...(input === undefined ? {} : { input }) })
    await new Promise((resolve) => setTimeout(resolve, ms))
    const failure = this.failures.get(method)
    if (failure !== undefined) {
      this.failures.delete(method)
      throw failure
    }
    return value()
  }

  /** Once for each key, as the computer does it. */
  private step<T>(method: string, threadId: string, { key }: StepCall, input: unknown, act: () => T): Promise<T> {
    return this.answer(method, threadId, () => {
      if (!this.answers.has(key)) this.answers.set(key, act())
      return this.answers.get(key) as T
    }, { ms: this.stepMs, key, input })
  }

  private at(threadId: string): FakeFolder {
    return (this.folders[threadId] ??= { branch: `mousse/${threadId}`, published: false, unpushed: 0, files: [], chosen: false })
  }

  /** Both sides of a file that is not committed, for its diff. */
  sides(threadId: string, path: string): ChangedFileSides | undefined {
    const found = this.at(threadId).files.find((entry) => entry.path === path)
    return found && { original: found.before === null ? null : { content: found.before }, modified: { content: found.after } }
  }

  offered(): Promise<boolean> {
    return this.answer('offered', '', () => this.takesCommits)
  }

  folder(threadId: string): Promise<GitFolder> {
    return this.answer('folder', threadId, () => {
      const { branch, published, unpushed } = this.at(threadId)
      return { isRepo: true, branch, published, unpushed, behind: 0, hasRemote: true, agentWorking: this.working(threadId) }
    })
  }

  private version(path: string): string {
    return `${path}@${this.round}`
  }

  uncommitted(threadId: string): Promise<Uncommitted> {
    return this.answer('uncommitted', threadId, () => this.list(threadId))
  }

  /** Something on the computer writes a file meanwhile, for tests. */
  write(threadId: string, path: string, after: string): void {
    const { files } = this.at(threadId)
    const found = files.find((entry) => entry.path === path)
    if (found) found.after = after
    else files.push(file(path, null, after))
    this.round += 1
  }

  private list(threadId: string): Uncommitted {
    const folder = this.at(threadId)
    return {
      files: folder.files.map(({ path, before, after, included }) => {
        const lines = (diffLines(before ?? '', after) ?? []).flatMap((hunk) => hunk.lines)
        return {
          path, change: before === null ? 'added' : 'modified', included, version: this.version(path), binary: false, tooLarge: false,
          additions: lines.filter((line) => line.kind === '+').length, deletions: lines.filter((line) => line.kind === '-').length,
        }
      }),
      truncated: false,
      selection: folder.chosen ? { mode: 'chosen', token: `choice-${this.round}` } : { mode: 'all' },
    }
  }

  include(threadId: string, which: Pick<UncommittedFile, 'path' | 'version'> | 'all', include: boolean): Promise<void> {
    return this.answer('include', threadId, () => {
      const folder = this.at(threadId)
      if (which !== 'all' && which.version !== this.version(which.path)) throw new NetError('stale', 'This file changed since it was shown.')
      for (const entry of folder.files) if (which === 'all' || entry.path === which.path) entry.included = include ? 'yes' : 'no'
      folder.chosen = true
      this.round += 1
    }, { input: { file: which === 'all' ? 'all' : which.path, include } })
  }

  pullRequest(threadId: string): Promise<GitPullRequestLookup> {
    this.calls.push({ method: 'pullRequest', threadId })
    return this.at(threadId).main ? this.answer('find', threadId, () => ({ state: 'none', isDefaultBranch: true })) : this.pulls.find(threadId)
  }

  suggest(threadId: string): Promise<string> {
    return this.answer('suggest', threadId, () => {
      const words = MESSAGES[threadId] ?? ['Update the files']
      const turn = this.written.get(threadId) ?? 0
      this.written.set(threadId, turn + 1)
      return words[turn % words.length]!
    }, { ms: this.stepMs })
  }

  commit(threadId: string, input: CommitInput, call: StepCall): Promise<void> {
    return this.step('commit', threadId, call, { branch: input.branch, message: input.message, selection: input.selection }, () => {
      const folder = this.at(threadId)
      if (input.shown !== shownChanges(this.list(threadId))) throw new NetError('stale', 'The files changed since they were shown.')
      folder.files = folder.files.filter((entry) => entry.included === 'no').map((entry) => ({ ...entry, included: 'yes' }))
      folder.chosen = false
      folder.unpushed += 1
      this.round += 1
    })
  }

  push(threadId: string, branch: string, call: StepCall): Promise<void> {
    return this.step('push', threadId, call, { branch }, () => {
      const folder = this.at(threadId)
      folder.unpushed = 0
      folder.published = true
    })
  }

  draft(threadId: string, branch: string, call: StepCall): Promise<PullRequestWords> {
    return this.step('draft', threadId, call, { branch }, () => PULL_REQUEST)
  }

  create(threadId: string, branch: string, words: PullRequestWords, call: StepCall): Promise<{ pullRequest: GitPullRequestInfo; existing: boolean }> {
    return this.step('create', threadId, call, { branch, ...words }, () => ({ pullRequest: this.pulls.open(threadId, branch, words), existing: false }))
  }
}
