// Commits on their way, one per thread: commit, push and open a pull request, as far as the person chose. A run belongs
// to the computer, not to the screen it was started on, so it goes on while the person reads on, leaves the thread or
// the link drops. Each step keeps one key until it is answered (docs/connection.md), so a step whose answer got lost is
// asked about, never done twice.
import { newId } from '../net/canonical'
import type { GitPullRequestInfo } from '../github/types'
import type { CommitInput, PullRequestWords, StepCall, ThreadGitApi } from './threadGit'
import { isUnreachable } from './types'

export type CommitStep = 'commit' | 'push' | 'pullRequest'

export interface CommitPlan extends CommitInput {
  /** In the order they are done, without one left out between two. */
  steps: readonly CommitStep[]
}

/** A message that is being written for a thread's next commit. */
export interface CommitDraft {
  text: string
  /** The person's own words: nothing replaces them unasked. */
  theirs: boolean
  /** What the computer wrote it for. */
  writtenFor?: string
}

export interface CommitRun {
  readonly steps: readonly CommitStep[]
  /** The step that is being done or failed; as many as there are once all are. */
  readonly at: number
  readonly state: 'running' | 'failed' | 'done'
  readonly branch: string
  readonly error?: unknown
  readonly pullRequest?: GitPullRequestInfo
  /** The branch had that pull request already. */
  readonly existing?: boolean
}

export interface CommitRunsGate {
  /** The computer, once its link is open; rejects when it will not come back by itself, or when `signal` ends. */
  git(signal: AbortSignal): Promise<ThreadGitApi>
  /** Keeps the app going in the background until the returned call. */
  hold?(): () => void
}

/** How long a step that can't reach the computer is tried. */
export const STEP_TRY_MS = 10 * 60_000
const RETRY_MS = [500, 1_000, 2_000, 4_000]

/** The answer got lost, not refused: the link dropped, or this phone closed it to open it anew. */
const lost = (error: unknown): boolean => isUnreachable(error) || (error as { code?: unknown } | null)?.code === 'cancelled'

interface Work { run: CommitRun; plan: CommitPlan; words?: PullRequestWords; stop: AbortController }

export class CommitRuns {
  private readonly works = new Map<string, Work>()
  private readonly listeners = new Set<() => void>()
  /** The messages not committed yet, by thread: they wait while the person looks elsewhere, and go once committed. */
  readonly drafts = new Map<string, CommitDraft>()

  constructor(private readonly gate: CommitRunsGate) {}

  /** A run is under way. */
  busy(): boolean {
    return [...this.works.values()].some(({ run }) => run.state === 'running')
  }

  /** The thread's run: under way, failed, or done and not looked at yet. The same object until it moves on. */
  of(threadId: string): CommitRun | undefined {
    return this.works.get(threadId)?.run
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Starts a run, and resolves with how it ended; undefined when it was dropped. A thread has one at a time. */
  start(threadId: string, plan: CommitPlan): Promise<CommitRun | undefined> {
    if (this.of(threadId)?.state === 'running') return Promise.resolve(undefined)
    return this.go(threadId, { run: { steps: plan.steps, at: 0, state: 'running', branch: plan.branch }, plan, stop: new AbortController() })
  }

  /** Does the step that failed again, and the ones after it. */
  retry(threadId: string): Promise<CommitRun | undefined> {
    const work = this.works.get(threadId)
    if (work?.run.state !== 'failed') return Promise.resolve(undefined)
    const { error: _error, ...run } = work.run
    return this.go(threadId, { ...work, run: { ...run, state: 'running' }, stop: new AbortController() })
  }

  /** Forgets a run that ended. */
  clear(threadId: string): void {
    if (this.of(threadId) && this.of(threadId)?.state !== 'running') {
      this.works.delete(threadId)
      this.tell()
    }
  }

  /** Access ended, or the store goes: nothing more is asked of the computer. */
  dropAll(): void {
    for (const { stop } of this.works.values()) stop.abort()
    this.works.clear()
    this.drafts.clear()
    this.tell()
  }

  private tell(): void {
    for (const listener of [...this.listeners]) listener()
  }

  private async go(threadId: string, work: Work): Promise<CommitRun | undefined> {
    const { signal } = work.stop
    const show = (change: Partial<CommitRun>) => {
      if (signal.aborted) return
      work.run = { ...work.run, ...change }
      this.tell()
    }
    this.works.set(threadId, work)
    this.tell()
    const release = this.gate.hold?.()
    try {
      while (work.run.at < work.plan.steps.length) {
        const made = await this.step(threadId, work, work.plan.steps[work.run.at]!)
        if (signal.aborted) return undefined
        if (work.plan.steps[work.run.at] === 'commit') this.drafts.delete(threadId)
        show({ at: work.run.at + 1, ...made })
      }
      show({ state: 'done' })
    } catch (error) {
      show({ state: 'failed', error })
    } finally {
      release?.()
    }
    return signal.aborted ? undefined : work.run
  }

  private async step(threadId: string, work: Work, step: CommitStep): Promise<Partial<CommitRun>> {
    const { plan, stop: { signal } } = work
    const { branch } = plan
    if (step === 'commit') await this.ask(signal, (git, call) => git.commit(threadId, plan, call))
    else if (step === 'push') await this.ask(signal, (git, call) => git.push(threadId, branch, call))
    else {
      // Kept for a second try: the words are the slow part.
      const words = (work.words ??= await this.ask(signal, (git, call) => git.draft(threadId, branch, call)))
      return this.ask(signal, (git, call) => git.create(threadId, branch, words, call))
    }
    return {}
  }

  /** Asks the computer once, however many tries it takes to hear the answer. */
  private async ask<T>(signal: AbortSignal, call: (git: ThreadGitApi, step: StepCall) => Promise<T>): Promise<T> {
    const key = newId('rpc')
    const until = Date.now() + STEP_TRY_MS
    for (let tries = 0; ; tries += 1) {
      const git = await this.reach(signal, until)
      try {
        return await call(git, { key, ...(tries ? { again: true } : {}), ...(Date.now() > until ? { late: true } : {}) })
      } catch (error) {
        if (signal.aborted || !lost(error) || Date.now() > until) throw error
      }
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS[Math.min(tries, RETRY_MS.length - 1)]))
      if (signal.aborted) throw new Error('The run was dropped.')
    }
  }

  /** The computer once it is there, waited for until the step's time is up. */
  private async reach(signal: AbortSignal, until: number): Promise<ThreadGitApi> {
    const wait = new AbortController()
    const end = () => wait.abort()
    const timer = setTimeout(end, Math.max(0, until - Date.now()))
    signal.addEventListener('abort', end, { once: true })
    try {
      return await this.gate.git(wait.signal)
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', end)
    }
  }
}
