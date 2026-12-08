// A thread's Changes, Pull request and Browser panels for the fake connection: the dev preview and UI tests show them
// without a desktop.
import { NetError } from '../../net/errors'
import type { BrowserState, ChangedFile, ChangedFiles, ChangedFileSides, DiffStats, PanelOffer, PullRequestDetail, PullRequestLookup, ReviewScopeKind, ThreadPanelsApi } from '../../connection/threadPanels'

const FILES: Array<ChangedFile & { before: string | null; after: string | null }> = [
  {
    path: 'src/ui/screens/ThreadPanels.tsx', status: 'added', additions: 3, deletions: 0, binary: false,
    before: null,
    after: "export function ThreadPanelPage() {\n  return null\n}\n",
  },
  {
    path: 'src/ui/theme/app.css', status: 'modified', additions: 1, deletions: 1, binary: false,
    before: '.m-page-layer {\n  position: absolute;\n  inset: 0;\n  z-index: 10;\n}\n',
    after: '.m-page-layer {\n  position: absolute;\n  inset: 0;\n  z-index: 20;\n}\n',
  },
]

const PULL_REQUEST: PullRequestDetail = {
  number: 412,
  title: 'Thread panels on the phone',
  url: 'https://github.com/mousse-agent/mousse-client/pull/412',
  state: 'open',
  isDraft: false,
  headRefName: 'mousse/thread-panels',
  baseRefName: 'main',
  checks: 'pending',
  checkCounts: { passed: 2, failed: 0, pending: 1, waiting: 0, total: 3 },
  body: 'Swipe right in a thread to open its panels.',
  author: 'animatrix',
  reviewDecision: 'review_required',
  reviews: [{ id: 'r1', author: 'reviewer', state: 'commented', body: 'Looks good so far.', submittedAt: '2026-12-08T09:00:00Z', url: 'https://github.com/mousse-agent/mousse-client/pull/412#r1' }],
  comments: [{ id: 'c1', author: 'reviewer', body: 'Could this list be 48px rows?', createdAt: '2026-12-08T09:01:00Z', url: 'https://github.com/mousse-agent/mousse-client/pull/412#c1', path: 'src/ui/theme/app.css', line: 12 }],
  checkRuns: [
    { name: 'typecheck', state: 'passing', url: null },
    { name: 'test', state: 'passing', url: null },
    { name: 'android', state: 'pending', url: null },
  ],
}

export class FakeThreadPanels implements ThreadPanelsApi {
  /** Every call, for tests. */
  readonly calls: Array<{ method: string; threadId: string }> = []

  constructor(private readonly latencyMs = 0) {}

  private wait(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, this.latencyMs))
  }

  async offer(_kind: 'changes' | 'pullRequest' | 'browser', _threadId: string): Promise<PanelOffer> {
    await this.wait()
    return true
  }

  async changedFiles(threadId: string, scope: ReviewScopeKind): Promise<ChangedFiles> {
    this.calls.push({ method: 'changedFiles', threadId })
    await this.wait()
    const files = scope === 'thread' ? FILES : FILES.slice(1)
    return { files: files.map(({ before: _before, after: _after, ...file }) => file), truncated: false }
  }

  async changedFile(threadId: string, _scope: ReviewScopeKind, file: Pick<ChangedFile, 'path'>): Promise<ChangedFileSides> {
    this.calls.push({ method: 'changedFile', threadId })
    await this.wait()
    const found = FILES.find((entry) => entry.path === file.path)
    if (!found) throw new NetError('not_found', 'This file is gone.')
    return { original: found.before === null ? null : { content: found.before }, modified: found.after === null ? null : { content: found.after } }
  }

  async pullRequest(threadId: string): Promise<PullRequestLookup> {
    this.calls.push({ method: 'pullRequest', threadId })
    await this.wait()
    if (threadId !== 't-redesign') return { state: 'none' }
    const { body: _body, author: _author, reviewDecision: _decision, reviews: _reviews, comments: _comments, checkRuns: _runs, ...info } = PULL_REQUEST
    return { state: 'found', pullRequest: info }
  }

  async pullRequestDetail(threadId: string): Promise<PullRequestDetail> {
    this.calls.push({ method: 'pullRequestDetail', threadId })
    await this.wait()
    return PULL_REQUEST
  }

  async diffStats(): Promise<DiffStats | undefined> {
    await this.wait()
    return { additions: 4, deletions: 1, filesChanged: 2 }
  }

  async browser(threadId: string): Promise<BrowserState> {
    this.calls.push({ method: 'browser', threadId })
    await this.wait()
    return {
      open: true,
      control: 'bot',
      tab: { url: 'http://localhost:5173/', title: 'Mousse' },
      tabId: 'tab-1',
      tabs: [{ id: 'tab-1', url: 'http://localhost:5173/', title: 'Mousse' }, { id: 'tab-2', url: 'https://developer.android.com/', title: 'Android Developers' }],
      loading: false,
      windowed: false,
    }
  }
}
