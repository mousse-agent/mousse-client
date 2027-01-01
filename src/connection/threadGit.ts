// Committing a thread's changes, pushing them and opening a pull request, done by the thread's computer: routed rows of
// the desktop (mousse/src/shared/bridge/routed.ts) that take the thread. The computer finds the folder, runs Git and
// GitHub there with its own sign-ins, and refuses what the phone did not see: another branch than the one named, files
// that were chosen differently since. `commitRuns.ts` puts the steps together and carries them over a dropped link.
import type { GitPullRequestInfo, GitPullRequestLookup } from '../github/types'
import { NetError } from '../net/errors'
import type { SessionLink } from '../net/session'
import { SessionGitHub } from './github'
import { routedCall } from './terminals'
import { routedRead } from './workspaceFiles'

type Link = Pick<SessionLink, 'rpc' | 'rpcResult'>

/** Where the thread's folder stands. */
export interface GitFolder {
  /** False for a folder without Git, or one that is gone. */
  isRepo: boolean
  /** Null while no branch is checked out. */
  branch: string | null
  /** The branch is on the remote, as of its last push or fetch. */
  published: boolean
  /** Commits that are not pushed yet. */
  unpushed: number
  /** Commits on the remote this branch does not have. */
  behind: number
  /** There is somewhere to push to. */
  hasRemote: boolean
  /** A merge, rebase, cherry-pick or revert is stopped part way. */
  inProgress?: string
  /** An agent works in the folder: the computer commits nothing meanwhile. */
  agentWorking: boolean
}

export interface UncommittedFile {
  path: string
  oldPath?: string
  change: 'modified' | 'added' | 'deleted' | 'renamed' | 'conflict'
  additions: number
  deletions: number
  binary: boolean
  /** Too large to compare, so its lines are not counted. */
  tooLarge: boolean
  /** Names the file as it was read: a choice made on another one is refused (`stale`). */
  version: string
  /** Whether the next commit takes it; `partial`: some of it, as picked on the computer. */
  included: 'yes' | 'no' | 'partial'
}

/** What the next commit takes, as the computer names it. */
export type CommitSelection = { mode: 'all' } | { mode: 'chosen'; token: string }

export interface Uncommitted {
  files: UncommittedFile[]
  /** More files changed than are listed. */
  truncated: boolean
  selection: CommitSelection
}

/**
 * Names exactly what a commit would take, as it was shown. The computer commits what is there when it is asked, which
 * can be later than the person looked: after a dropped link, or while something else writes in the folder.
 */
export const shownChanges = ({ files, selection }: Uncommitted): string =>
  JSON.stringify([selection, files.map(({ path, version, included }) => [path, version, included])])

export interface CommitInput {
  branch: string
  message: string
  selection: CommitSelection
  /** `shownChanges` of what the person saw: anything else is not committed (`stale`). */
  shown: string
}

export interface PullRequestWords {
  title: string
  body: string
  base: string
}

/** One step asked of the computer: `key` names it on every attempt, so it is done once however often it is asked. */
export interface StepCall {
  key: string
  /** It was asked before and the answer got lost: what came of it is asked first. */
  again?: boolean
  /** Too long ago to do it now when the computer never heard of it. */
  late?: boolean
}

export interface ThreadGitApi {
  /** Whether this computer lets a phone do all of it. */
  offered(): Promise<boolean>
  folder(threadId: string): Promise<GitFolder>
  uncommitted(threadId: string): Promise<Uncommitted>
  /** Puts one file (or all) in the next commit, or leaves it out. */
  include(threadId: string, file: Pick<UncommittedFile, 'path' | 'version'> | 'all', include: boolean): Promise<void>
  /** The pull request of the thread's branch. */
  pullRequest(threadId: string, force?: boolean): Promise<GitPullRequestLookup>
  /** A message for what the commit takes, written by the computer. */
  suggest(threadId: string, branch: string, selection: CommitSelection): Promise<string>
  commit(threadId: string, input: CommitInput, call: StepCall): Promise<void>
  push(threadId: string, branch: string, call: StepCall): Promise<void>
  /** A title and description from the thread and the branch's commits. */
  draft(threadId: string, branch: string, call: StepCall): Promise<PullRequestWords>
  /** `existing`: the branch had an open one already, and none was made. */
  create(threadId: string, branch: string, words: PullRequestWords, call: StepCall): Promise<{ pullRequest: GitPullRequestInfo; existing: boolean }>
}

/** The calls that only read, which wait for the link while it reconnects (`liveApi`). */
export const THREAD_GIT_READS: ReadonlySet<string> = new Set(['offered', 'folder', 'uncommitted', 'pullRequest', 'suggest'])

/** The rows it takes, each at the version that knows a selection of files. */
const ROWS: Readonly<Record<string, number>> = {
  'git.status': 1, 'git.log': 1, 'git.changes': 1, 'git.include': 1, 'git.commit': 2, 'git.push': 1, 'git.suggestCommitMessage': 2,
  'pullRequests.get': 1, 'pullRequests.draft': 1, 'pullRequests.create': 1,
}

/** As on the desktop: a commit's checks and a push can take minutes. */
export const STEP_DEADLINE_MS = 10 * 60_000
/** A message is written by a model. */
const SUGGEST_DEADLINE_MS = 60_000
/** Commits looked at for how many of a new branch are not pushed. */
const LOG_LIMIT = 50
export const MESSAGE_MAX = 4096

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined)
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0)
const bad = (method: string): never => { throw new NetError('bad_request', `The computer sent an unexpected answer to ${method}.`) }

function changedFile(entry: unknown): UncommittedFile[] {
  if (!isObject(entry) || !text(entry.path) || typeof entry.version !== 'string') return []
  let additions = 0
  let deletions = 0
  for (const hunk of Array.isArray(entry.hunks) ? entry.hunks : []) {
    for (const line of isObject(hunk) && Array.isArray(hunk.lines) ? hunk.lines : []) {
      if (isObject(line) && line.kind === '+') additions += 1
      else if (isObject(line) && line.kind === '-') deletions += 1
    }
  }
  return [{
    path: entry.path as string,
    ...(text(entry.oldPath) ? { oldPath: entry.oldPath as string } : {}),
    change: (['added', 'deleted', 'renamed', 'conflict'] as const).find((kind) => kind === entry.change) ?? 'modified',
    additions, deletions,
    binary: entry.binary === true,
    tooLarge: entry.tooLarge === true,
    version: entry.version,
    included: entry.included === 'no' || entry.included === 'partial' ? entry.included : 'yes',
  }]
}

export class SessionThreadGit implements ThreadGitApi {
  private readonly github: SessionGitHub

  constructor(private readonly link: Link) {
    this.github = new SessionGitHub(link)
  }

  async offered(): Promise<boolean> {
    const info = await this.link.rpc('net.info', {})
    const routed = isObject(info) && isObject(info.routed) ? info.routed : {}
    return Object.entries(ROWS).every(([row, version]) => count(routed[row]) >= version)
  }

  async folder(threadId: string): Promise<GitFolder> {
    const { status } = await routedRead(this.link, 'git.status', { threadId })
    if (!isObject(status)) return bad('git.status')
    const branch = text(status.branch) ?? null
    const tracked = status.tracking === 'tracked'
    const hasRemote = tracked || status.hasRemote !== false
    const isRepo = status.isRepo === true && status.missing !== true
    return {
      isRepo, branch, hasRemote, published: tracked,
      unpushed: tracked ? count(status.ahead) : isRepo && branch && hasRemote ? await this.ownCommits(threadId) : 0,
      behind: tracked ? count(status.behind) : 0,
      ...(text(status.inProgress) ? { inProgress: status.inProgress as string } : {}),
      agentWorking: status.agentWorking === true,
    }
  }

  /** The newest commits of a branch never pushed that no branch of the remote has: what a first push would send. */
  private async ownCommits(threadId: string): Promise<number> {
    const { commits } = await routedRead(this.link, 'git.log', { threadId, limit: LOG_LIMIT })
    if (!Array.isArray(commits)) return bad('git.log')
    const pushed = commits.findIndex((commit) => isObject(commit) && commit.onRemote === true)
    return pushed < 0 ? commits.length : pushed
  }

  async uncommitted(threadId: string): Promise<Uncommitted> {
    const { files, selection, truncated } = await routedRead(this.link, 'git.changes', { threadId })
    if (!Array.isArray(files) || !isObject(selection)) return bad('git.changes')
    return {
      files: files.flatMap(changedFile),
      truncated: truncated === true,
      selection: selection.state === 'chosen' && text(selection.token) ? { mode: 'chosen', token: selection.token as string } : { mode: 'all' },
    }
  }

  async include(threadId: string, file: Pick<UncommittedFile, 'path' | 'version'> | 'all', include: boolean): Promise<void> {
    const which = file === 'all' ? { all: true } : { path: file.path, version: file.version }
    await routedRead(this.link, 'git.include', { threadId, ...which, include }, { idem: crypto.randomUUID() })
  }

  pullRequest(threadId: string, force = false): Promise<GitPullRequestLookup> {
    return this.github.find(threadId, force)
  }

  async suggest(threadId: string, branch: string, selection: CommitSelection): Promise<string> {
    const { message } = await routedRead(this.link, 'git.suggestCommitMessage', { threadId, expectedBranch: branch, selection }, { idem: crypto.randomUUID(), deadlineMs: SUGGEST_DEADLINE_MS })
    return typeof message === 'string' ? message.trim().slice(0, MESSAGE_MAX) : bad('git.suggestCommitMessage')
  }

  async commit(threadId: string, { branch, message, selection, shown }: CommitInput, call: StepCall): Promise<void> {
    await this.step('git.commit', { threadId, message, expectedBranch: branch, selection }, call, async () => {
      if (shownChanges(await this.uncommitted(threadId)) !== shown) throw new NetError('stale', 'The files changed since they were shown.')
    })
  }

  async push(threadId: string, branch: string, call: StepCall): Promise<void> {
    await this.step('git.push', { threadId, expectedBranch: branch }, call)
  }

  async draft(threadId: string, branch: string, call: StepCall): Promise<PullRequestWords> {
    const { title, body, base } = await this.step('pullRequests.draft', { threadId, originThreadId: threadId, expectedBranch: branch }, call)
    return text(title) && text(base) ? { title: title as string, body: typeof body === 'string' ? body : '', base: base as string } : bad('pullRequests.draft')
  }

  async create(threadId: string, branch: string, { title, body, base }: PullRequestWords, call: StepCall): Promise<{ pullRequest: GitPullRequestInfo; existing: boolean }> {
    const result = await this.step('pullRequests.create', { threadId, originThreadId: threadId, expectedBranch: branch, title, body, base, draft: false }, call)
    const { pullRequest } = result
    if (!isObject(pullRequest) || typeof pullRequest.number !== 'number') return bad('pullRequests.create')
    return { pullRequest: pullRequest as unknown as GitPullRequestInfo, existing: result.existing === true }
  }

  /**
   * One step, done once: asked again, the computer first says what came of it (it waits for one that still runs), and
   * only one it never heard of is sent again, under the same key. `check` runs before each time it is sent.
   */
  private async step(method: string, params: Record<string, unknown>, { key, again, late }: StepCall, check?: () => Promise<void>): Promise<Record<string, unknown>> {
    const name = `routed.${method}`
    if (again && this.link.rpcResult) {
      try {
        const reply = await this.link.rpcResult(key, name, STEP_DEADLINE_MS)
        return await routedCall({ rpc: async () => reply }, method, params)
      } catch (error) {
        if (late || !(error instanceof NetError) || error.code !== 'outcome_uncertain') throw error
      }
    }
    try {
      await check?.()
    } catch (error) {
      // Asked before, and no longer as it was: it may be this very step that changed it.
      throw again && error instanceof NetError && error.code === 'stale' ? new NetError('outcome_uncertain') : error
    }
    return routedRead(this.link, method, params, { id: key, idem: key, deadlineMs: STEP_DEADLINE_MS })
  }
}
