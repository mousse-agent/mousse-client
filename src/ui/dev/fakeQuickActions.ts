// A computer's quick actions for the fake connection: the dev preview and UI tests show the Actions panel without a
// desktop. The window's own list holds the built-in "Commit and push", for every thread; the phone app's project adds
// one action of each other kind. `older` plays a computer from before `quickActions.list`, with project actions only,
// and `windowCopy` false one whose window has not shared its own list yet.
import type { PanelOffer } from '../../connection/threadPanels'
import type { QuickAction, QuickActionsApi, ThreadQuickActions } from '../../connection/quickActions'

const WINDOW: QuickAction[] = [
  { id: 'built-in-commit-push', label: 'Commit and push', kind: 'send-current', payload: 'Commit and push your changes feature wise', isBuiltIn: true },
]

const PROJECTS: Record<string, QuickAction[]> = {
  'p-client': [
    { id: 'qa-review', label: 'Review the branch', kind: 'send-new-chat', payload: 'Review the changes on this branch for bugs and missing tests.', projectId: 'p-client' },
    { id: 'qa-status', label: 'Git status', kind: 'bash', payload: 'git status', projectId: 'p-client' },
  ],
}

export class FakeQuickActions implements QuickActionsApi {
  /** What each new fake computer plays (tests set it before the app connects). */
  static readonly defaults = { older: false, windowCopy: true }
  /** Every read, by thread, for tests. */
  readonly reads: string[] = []
  /** A computer from before `quickActions.list`. */
  older = FakeQuickActions.defaults.older
  /** Whether a window there has shared its own list. */
  windowCopy = FakeQuickActions.defaults.windowCopy
  /** Changes made on the computer since the list was read, for tests: by action id, a new payload, or null once removed. */
  readonly changed = new Map<string, string | null>()

  constructor(private readonly latencyMs = 0) {}

  private wait(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, this.latencyMs))
  }

  async offer(_thread: { threadId: string; projectId?: string }): Promise<PanelOffer> {
    await this.wait()
    return true
  }

  async list(thread: { threadId: string; projectId?: string }): Promise<ThreadQuickActions> {
    this.reads.push(thread.threadId)
    await this.wait()
    const now = (actions: QuickAction[]) => actions.flatMap((action) => {
      const change = this.changed.get(action.id)
      if (change === null) return []
      return [{ ...action, ...(change !== undefined ? { payload: change } : {}) }]
    })
    const project = now(thread.projectId ? PROJECTS[thread.projectId] ?? [] : [])
    if (this.older) return { actions: project, missing: 'outdated' }
    if (!this.windowCopy) return { actions: project, missing: 'noWindow' }
    return { actions: [...now(WINDOW), ...project] }
  }
}
