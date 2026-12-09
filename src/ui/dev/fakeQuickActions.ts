// A computer's project quick actions for the fake connection: the dev preview and UI tests show the Actions panel
// without a desktop. The phone app's project has one action of each kind; the others have none.
import type { PanelOffer } from '../../connection/threadPanels'
import type { QuickAction, QuickActionsApi } from '../../connection/quickActions'

const ACTIONS: Record<string, QuickAction[]> = {
  'p-client': [
    { id: 'built-in-commit-push', label: 'Commit and push', kind: 'send-current', payload: 'Commit and push your changes feature wise' },
    { id: 'qa-review', label: 'Review the branch', kind: 'send-new-chat', payload: 'Review the changes on this branch for bugs and missing tests.' },
    { id: 'qa-status', label: 'Git status', kind: 'bash', payload: 'git status' },
  ],
}

export class FakeQuickActions implements QuickActionsApi {
  /** Every project read, for tests. */
  readonly reads: string[] = []

  constructor(private readonly latencyMs = 0) {}

  private wait(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, this.latencyMs))
  }

  async offer(_projectId?: string): Promise<PanelOffer> {
    await this.wait()
    return true
  }

  async list(projectId: string): Promise<QuickAction[]> {
    this.reads.push(projectId)
    await this.wait()
    return (ACTIONS[projectId] ?? []).map((action) => ({ ...action }))
  }
}
