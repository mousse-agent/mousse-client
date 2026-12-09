// A computer's project quick actions for the fake connection: the dev preview and UI tests show the Actions panel
// without a desktop. The phone app's project has one action of each kind; the others have none.
import type { PanelOffer } from '../../connection/threadPanels'
import type { QuickAction, QuickActionsApi, ThreadQuickActions } from '../../connection/quickActions'

const PROJECTS: Record<string, QuickAction[]> = {
  'p-client': [
    { id: 'qa-commit-push', label: 'Commit and push', kind: 'send-current', payload: 'Commit and push your changes feature wise', projectId: 'p-client' },
    { id: 'qa-review', label: 'Review the branch', kind: 'send-new-chat', payload: 'Review the changes on this branch for bugs and missing tests.', projectId: 'p-client' },
    { id: 'qa-status', label: 'Git status', kind: 'bash', payload: 'git status', projectId: 'p-client' },
  ],
}

export class FakeQuickActions implements QuickActionsApi {
  /** Every read, by thread, for tests. */
  readonly reads: string[] = []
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
    const project = thread.projectId ? PROJECTS[thread.projectId] ?? [] : []
    return {
      actions: project.flatMap((action) => {
        const change = this.changed.get(action.id)
        if (change === null) return []
        return [{ ...action, ...(change !== undefined ? { payload: change } : {}) }]
      }),
    }
  }
}
