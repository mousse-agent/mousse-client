// What a thread runs in the background, for the fake connection: the dev preview and UI tests show the row above the
// message box without a desktop. It holds the desktop's own shapes (`subagents.list`, `threads.backgroundWork`) and reads
// them as the real session does.
import { NetError } from '../../net/errors'
import { SHOWCASE_SUBAGENTS, SHOWCASE_THREAD_ID } from './timelineShowcase'
import { backgroundJobs, subagentReader, type BackgroundJob, type SubagentIdentity, type ThreadBackgroundApi } from '../../connection/backgroundWork'

interface Picture { subagents: unknown[]; removed?: unknown[]; work: { items: unknown[]; providerWork: boolean; providerTasks?: unknown[]; jobs?: unknown[] } }

/** What an archive would stop, as the desktop names it (`archiveBlockers`). */
export interface FakeBlocker { kind: string; label: string; at?: string }

const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const ahead = (ms: number) => new Date(Date.now() + ms).toISOString()

/** The redesign thread's background work: a subagent (on another provider than the thread's), a command, a monitor and a wake-up. */
function seed(): Picture {
  return {
    subagents: [{ childThreadId: 't-relay', title: 'Review the tablet layout', state: 'working', provider: 'pi:openai', model: 'gpt-5.5', createdAt: ago(134_000), tasks: [] }],
    work: {
      providerWork: false,
      items: [
        { id: 'bg-tests', kind: 'background', description: 'npm test', command: 'npm test -- --watch=false', startedAt: ago(74_000), until: ahead(3_600_000), latest: 'Test Files  64 passed (64)' },
        { id: 'mon-deploy', kind: 'url', description: 'Deploy log', url: 'wss://deploy.example/log', startedAt: ago(600_000), until: ahead(1_800_000) },
        { id: 'wake-ci', kind: 'wake', description: 'Check CI', waitsFor: 'when acme/mobile-app#128 merges', startedAt: ago(120_000), until: ahead(7_200_000) },
      ],
    },
  }
}

/** The showcase thread's subagents, all finished (so the bar shows none): one on Codex here, one on another computer. */
function showcaseSeed(): Picture {
  return {
    subagents: [
      { childThreadId: SHOWCASE_SUBAGENTS.reviewer, title: 'Resume test reviewer', state: 'completed', provider: 'codex', model: 'gpt-5.5', createdAt: ago(3_600_000), tasks: [] },
      {
        childThreadId: SHOWCASE_SUBAGENTS.porter, title: 'Close handler porter', state: 'failed', provider: 'claude', createdAt: ago(3_500_000), tasks: [],
        computer: { node: 'nod_abcdefghjkmnpqrstvwxyz0123', name: 'Studio PC', online: true, ref: 'nod_abcdefghjkmnpqrstvwxyz0123:t-porter' },
      },
    ],
    work: { providerWork: false, items: [] },
  }
}

export class FakeBackground implements ThreadBackgroundApi {
  /** Every Stop and Cancel, for tests. */
  readonly stops: Array<{ threadId: string; key: string }> = []
  private readonly pictures = new Map<string, Picture>()
  private readonly listeners = new Map<string, Set<() => void>>()
  /** What `offered` answers. */
  offers = true
  /** The next Stop fails with this. */
  failNext?: Error

  constructor(private readonly latencyMs = 0) {
    this.pictures.set('t-redesign', seed())
    this.pictures.set(SHOWCASE_THREAD_ID, showcaseSeed())
  }

  /** The long demo list's two threads with work left (`manyThreads`). */
  addLongListWork(): void {
    this.set('t-long-0', { work: { providerWork: false, items: [{ id: 'wake-report', kind: 'wake', description: 'Write the report', startedAt: ago(600_000), until: ahead(3_600_000) }] } })
    this.set('t-long-1', { work: { providerWork: false, items: [{ id: 'bg-dev', kind: 'background', description: 'npm run dev', command: 'npm run dev', startedAt: ago(600_000), until: ahead(3_600_000) }] } })
  }

  /** The redesign thread's work changes every `ms` (`workMs`): more starts, some ends, a subagent asks, all is done, and one more starts. */
  changeWork(ms: number): void {
    const { subagents, work } = seed()
    const [tests, deploy] = work.items
    const command = (id: string, description: string) => ({ id, kind: 'background', description, command: description, startedAt: new Date().toISOString(), until: ahead(3_600_000) })
    const asking = (subagents as object[]).map((each) => ({ ...each, state: 'needs_input' }))
    const steps: (() => [unknown[], unknown[]])[] = [
      () => [subagents, [...work.items, command('bg-lint', 'npm run lint')]],
      () => [[], [tests, deploy]],
      () => [[], [deploy]],
      () => [asking, [deploy]],
      () => [[], []],
      () => [[], [command('bg-build', 'npm run build')]],
    ]
    steps.forEach((step, index) => setTimeout(() => {
      const [agents, items] = step()
      this.set('t-redesign', { subagents: agents, work: { providerWork: false, items } })
    }, ms * (index + 1)))
  }

  /** What an archive of the thread would stop. */
  blockers(threadId: string): FakeBlocker[] {
    return (this.picture(threadId).work.items as { kind: string; description: string; until: string }[])
      .map((item) => item.kind === 'wake' ? { kind: 'wake', label: 'Wake-up', at: item.until } : { kind: 'command', label: item.description })
  }

  private wait(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, this.latencyMs))
  }

  private picture(threadId: string): Picture {
    return this.pictures.get(threadId) ?? { subagents: [], work: { items: [], providerWork: false } }
  }

  private changed(threadId: string): void {
    for (const listener of this.listeners.get(threadId) ?? []) listener()
  }

  /** Replaces a thread's picture, as the computer would push it (tests). */
  set(threadId: string, picture: Partial<Picture>): void {
    this.pictures.set(threadId, { ...this.picture(threadId), ...picture })
    this.changed(threadId)
  }

  async offered(): Promise<boolean> {
    await this.wait()
    return this.offers
  }

  watch(threadId: string, onJobs: (jobs: BackgroundJob[], subagents: SubagentIdentity[]) => void): () => void {
    let live = true
    const readSubagents = subagentReader()
    const show = () => {
      const picture = this.picture(threadId)
      void this.wait().then(() => { if (live) onJobs(backgroundJobs({ subagents: picture.subagents }, picture.work), readSubagents(picture)) })
    }
    let set = this.listeners.get(threadId)
    if (!set) this.listeners.set(threadId, (set = new Set()))
    set.add(show)
    show()
    return () => {
      live = false
      set!.delete(show)
    }
  }

  async stop(threadId: string, job: BackgroundJob): Promise<void> {
    await this.wait()
    if (this.failNext) {
      const error = this.failNext
      this.failNext = undefined
      throw error
    }
    this.stops.push({ threadId, key: job.key })
    const picture = this.picture(threadId)
    if (job.childThreadId) {
      picture.subagents = picture.subagents.filter((entry) => (entry as { childThreadId?: string }).childThreadId !== job.childThreadId)
    } else if (job.stopId) {
      picture.work = { ...picture.work, items: picture.work.items.filter((item) => (item as { id?: string }).id !== job.stopId) }
    } else throw new NetError('not_found', 'It already ended.')
    this.pictures.set(threadId, picture)
    this.changed(threadId)
  }
}
