// The panels of a thread's page (ThreadPanels.tsx) beyond Terminal and Files, as the desktop's panels show them:
// Changes (the files the thread changed, and each one's diff), Pull request (the thread's branch's pull request: its
// state, checks, reviews and comments, and the size of the change), Browser (the state of the thread agent's browser)
// and Side chats (the thread's side chats, each opened as a thread).
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { BrowserState, ChangedFile, ChangedFiles, ChangedFileSides, DiffStats, PullRequestDetail, PullRequestLookup, ReviewScopeKind, ThreadPanelsApi } from '../../connection/threadPanels'
import { panelMessage } from '../../connection/threadPanels'
import { useComputer } from '../hooks/connection'
import { Check, CircleDotDashed, CircleX, ExternalLink, GitCompare, GitPullRequest, Globe, MessagesSquare, RefreshCw } from '../components/icons'
import { Button, IconButton, Notice, Segmented, Spinner, TopBar } from '../components/primitives'
import { diffLines } from '../lib/lineDiff'
import { openLink, safeHref } from '../timeline/actions'
import { agoWords } from '../usage/usage'

export interface PanelBar {
  /** The page's own buttons for the title bar: Back, and Switch panel. */
  leading: ReactNode
  trailing: ReactNode
}

/** A read that shows loading, its result, or why it failed with Try again; `reload` reads it again. */
function useRead<T>(read: (() => Promise<T>) | undefined, fallback: string) {
  const [value, setValue] = useState<T>()
  const [error, setError] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!read) return undefined
    let live = true
    setError(undefined)
    read().then(
      (result) => { if (live) setValue(result) },
      (failure: unknown) => { if (live) setError(panelMessage(failure, fallback)) },
    )
    return () => { live = false }
  }, [read, fallback, attempt])
  const reload = useCallback(() => setAttempt((count) => count + 1), [])
  return { value, error, reload }
}

function Failed({ icon, message, onRetry }: { icon: ReactNode; message: string; onRetry?: () => void }) {
  return (
    <div className="m-files__state" role="alert">
      {icon}
      <p>{message}</p>
      {onRetry && <Button variant="ghost" onClick={onRetry}>Try again</Button>}
    </div>
  )
}

function Empty({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return <div className="m-files__state">{icon}<p>{children}</p></div>
}

const loading = (label: string) => <div className="m-loading m-loading--late"><Spinner label={label} /></div>

// ------------------------------------------------------------------------------------------------ Changes

const STATUS_MARK: Record<ChangedFile['status'], string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R', typechange: 'T', untracked: 'U' }
const SCOPES: Array<{ value: ReviewScopeKind; label: string }> = [
  { value: 'thread', label: 'This thread' },
  { value: 'worktree', label: 'Uncommitted' },
]

function Counts({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="m-diff__counts">
      <span className="m-diff__add">+{additions}</span>
      <span className="m-diff__del">−{deletions}</span>
    </span>
  )
}

function why(side: ChangedFileSides['original']): string | undefined {
  if (!side || 'content' in side) return undefined
  return 'binary' in side ? 'This file is binary, so it has no diff to show.' : 'This file is too large to compare here.'
}

/** One file's diff: its hunks, each line with its old and new numbers. */
function FileDiff({ panels, threadId, scope, file }: { panels: ThreadPanelsApi; threadId: string; scope: ReviewScopeKind; file: Pick<ChangedFile, 'path' | 'oldPath'> }) {
  const read = useMemo(() => () => panels.changedFile(threadId, scope, file), [panels, threadId, scope, file])
  const { value, error, reload } = useRead(read, 'Couldn’t read this file’s changes.')
  const hunks = useMemo(() => {
    if (!value || why(value.original) || why(value.modified)) return undefined
    const before = value.original && 'content' in value.original ? value.original.content : ''
    const after = value.modified && 'content' in value.modified ? value.modified.content : ''
    return diffLines(before, after) ?? null
  }, [value])
  const name = file.path.slice(file.path.lastIndexOf('/') + 1)
  if (error) return <Failed icon={<GitCompare size={28} aria-hidden="true" />} message={error} onRetry={reload} />
  if (!value) return loading('Loading the diff')
  const reason = why(value.original) ?? why(value.modified)
  if (reason) return <Empty icon={<GitCompare size={28} aria-hidden="true" />}>{reason}</Empty>
  if (hunks === null) return <Empty icon={<GitCompare size={28} aria-hidden="true" />}>Too many lines changed to show here.</Empty>
  if (!hunks?.length) return <Empty icon={<GitCompare size={28} aria-hidden="true" />}>No lines changed.</Empty>
  return (
    <div className="m-diff" role="region" aria-label={`Changes in ${name}`} tabIndex={0}>
      {hunks.map((hunk) => (
        <div key={`${hunk.oldStart}:${hunk.newStart}`} className="m-diff__hunk">
          <div className="m-diff__hunk-head">@@ −{hunk.oldStart} +{hunk.newStart} @@</div>
          {hunk.lines.map((line, index) => (
            <div key={index} className="m-diff__line" data-kind={line.kind === '+' ? 'add' : line.kind === '-' ? 'del' : undefined}>
              <span className="m-diff__no" aria-hidden="true">{line.oldNo ?? ''}</span>
              <span className="m-diff__no" aria-hidden="true">{line.newNo ?? ''}</span>
              <span className="m-diff__sign" aria-hidden="true">{line.kind === ' ' ? '' : line.kind === '-' ? '−' : '+'}</span>
              <code className="m-diff__text">{line.text || ' '}</code>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

export function ChangesPanel({ panels, threadId, file, bar, onOpen }: { panels: ThreadPanelsApi; threadId: string; file?: string; bar: PanelBar; onOpen(path: string): void }) {
  const [scope, setScope] = useState<ReviewScopeKind>('thread')
  const read = useMemo(() => () => panels.changedFiles(threadId, scope), [panels, threadId, scope])
  const { value, error, reload } = useRead<ChangedFiles>(read, 'Couldn’t read the thread’s changes.')
  // The file's entry, for a rename's old name; a file opened from a route alone has none.
  const entry = useMemo(() => (file ? value?.files.find((item) => item.path === file) ?? { path: file } : undefined), [file, value])
  const name = file ? file.slice(file.lastIndexOf('/') + 1) : 'Changes'
  const subtitle = file?.includes('/') ? file.slice(0, file.lastIndexOf('/')) : undefined
  const refresh = !file ? <IconButton label="Refresh" onClick={reload}><RefreshCw size={18} /></IconButton> : null

  let body: ReactNode
  if (entry) body = <FileDiff panels={panels} threadId={threadId} scope={scope} file={entry} />
  else if (error) body = <Failed icon={<GitCompare size={28} aria-hidden="true" />} message={error} onRetry={reload} />
  else if (!value) body = loading('Loading changes')
  else if (!value.files.length) body = <Empty icon={<GitCompare size={28} aria-hidden="true" />}>{value.unavailable ?? (scope === 'thread' ? 'This thread changed no files.' : 'Nothing uncommitted.')}</Empty>
  else {
    const additions = value.files.reduce((sum, item) => sum + item.additions, 0)
    const deletions = value.files.reduce((sum, item) => sum + item.deletions, 0)
    body = (
      <>
        <p className="m-diff__summary">{value.files.length} {value.files.length === 1 ? 'file' : 'files'} <Counts additions={additions} deletions={deletions} />{value.truncated ? ' · more than shown' : ''}</p>
        <ul className="m-files__list" aria-label="Changed files">
          {value.files.map((item) => (
            <li key={item.path}>
              <button type="button" className="m-files__row" onClick={() => onOpen(item.path)}>
                <span className="m-diff__status" data-status={item.status} aria-label={item.status}>{STATUS_MARK[item.status]}</span>
                <span className="m-files__name">
                  {item.path.slice(item.path.lastIndexOf('/') + 1)}
                  {item.path.includes('/') && <small className="m-diff__folder">{item.path.slice(0, item.path.lastIndexOf('/'))}</small>}
                </span>
                {item.binary ? <small className="m-diff__folder">binary</small> : <Counts additions={item.additions} deletions={item.deletions} />}
              </button>
            </li>
          ))}
        </ul>
      </>
    )
  }
  return (
    <div className="m-screen m-panel">
      <TopBar leading={bar.leading} title={name} subtitle={subtitle} trailing={<>{refresh}{bar.trailing}</>} />
      {!file && (
        <div className="m-panel__scopes"><Segmented label="Which changes" options={SCOPES} value={scope} onChange={(next: ReviewScopeKind) => setScope(next)} /></div>
      )}
      <div className={file ? 'm-files__body m-files__body--file' : 'm-files__body'} data-overscroll="">{body}</div>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ Pull request

const PR_STATE: Record<string, string> = { open: 'Open', closed: 'Closed', merged: 'Merged', draft: 'Draft' }
const DECISION: Record<string, string> = { approved: 'Approved', changes_requested: 'Changes requested', review_required: 'Review required' }
const VERDICT: Record<string, string> = { approved: 'approved', changes_requested: 'asked for changes', commented: 'commented', dismissed: 'review dismissed', pending: 'review pending' }

function CheckIcon({ state }: { state: string }) {
  if (state === 'passing') return <Check size={16} className="m-pr__check--pass" aria-label="Passed" />
  if (state === 'failing') return <CircleX size={16} className="m-pr__check--fail" aria-label="Failed" />
  return <CircleDotDashed size={16} className="m-pr__check--wait" aria-label={state === 'skipped' ? 'Skipped' : 'Pending'} />
}

const when = (iso: string | null) => {
  const at = iso ? Date.parse(iso) : NaN
  return Number.isFinite(at) ? agoWords(at) : ''
}

function PullRequestView({ detail, stats }: { detail: PullRequestDetail; stats?: DiffStats }) {
  const state = detail.isDraft && detail.state === 'open' ? 'draft' : detail.state
  const counts = detail.checkCounts
  const href = safeHref(detail.url)
  return (
    <div className="m-pr">
      <div className="m-pr__head">
        <h2>{detail.title} <span className="m-pr__number">#{detail.number}</span></h2>
        <p className="m-pr__meta">
          <span className="m-pr__state" data-state={state}>{PR_STATE[state]}</span>
          {detail.headRefName && detail.baseRefName && <span className="m-pr__branches">{detail.headRefName} → {detail.baseRefName}</span>}
        </p>
        {detail.author && <p className="m-pr__meta">by {detail.author}{detail.reviewDecision ? ` · ${DECISION[detail.reviewDecision]}` : ''}</p>}
        {stats && <p className="m-pr__meta">{stats.filesChanged} {stats.filesChanged === 1 ? 'file' : 'files'} changed <Counts additions={stats.additions} deletions={stats.deletions} /></p>}
        {href && <Button icon={<ExternalLink size={16} />} onClick={() => openLink(href)}>Open in browser</Button>}
      </div>
      <section className="m-pr__section" aria-label="Checks">
        <h3>Checks</h3>
        {counts.total ? (
          <>
            <p className="m-pr__meta">{counts.passed} passed{counts.failed ? ` · ${counts.failed} failed` : ''}{counts.pending + counts.waiting ? ` · ${counts.pending + counts.waiting} pending` : ''}</p>
            <ul className="m-pr__list">
              {detail.checkRuns.map((run) => (
                <li key={`${run.workflowName ?? ''}/${run.name}`} className="m-pr__check">
                  <CheckIcon state={run.state} />
                  <span>{run.workflowName ? `${run.workflowName} / ${run.name}` : run.name}</span>
                </li>
              ))}
            </ul>
          </>
        ) : <p className="m-pr__meta">No checks.</p>}
      </section>
      {detail.body.trim() && (
        <section className="m-pr__section" aria-label="Description">
          <h3>Description</h3>
          <p className="m-pr__body">{detail.body}</p>
        </section>
      )}
      <section className="m-pr__section" aria-label="Reviews and comments">
        <h3>Reviews and comments</h3>
        {!detail.reviews.length && !detail.comments.length && <p className="m-pr__meta">No reviews or comments yet.</p>}
        <ul className="m-pr__list">
          {detail.reviews.map((review) => (
            <li key={review.id} className="m-pr__comment">
              <p className="m-pr__meta"><strong>{review.author}</strong> {VERDICT[review.state] ?? review.state}{review.submittedAt ? ` · ${when(review.submittedAt)}` : ''}</p>
              {review.body.trim() && <p className="m-pr__body">{review.body}</p>}
            </li>
          ))}
          {detail.comments.map((comment) => (
            <li key={comment.id} className="m-pr__comment">
              <p className="m-pr__meta">
                <strong>{comment.author}</strong>
                {comment.path ? <> on <code>{comment.path}{comment.line ? `:${comment.line}` : ''}</code></> : ''}
                {comment.createdAt ? ` · ${when(comment.createdAt)}` : ''}
              </p>
              <p className="m-pr__body">{comment.body}</p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

export function PullRequestPanel({ panels, threadId, threadTitle, bar }: { panels: ThreadPanelsApi; threadId: string; threadTitle: string; bar: PanelBar }) {
  const [force, setForce] = useState(false)
  const read = useMemo(() => async (): Promise<{ lookup: PullRequestLookup; detail?: PullRequestDetail; stats?: DiffStats }> => {
    const lookup = await panels.pullRequest(threadId, force)
    if (lookup.state !== 'found') return { lookup }
    const [detail, stats] = await Promise.all([panels.pullRequestDetail(threadId, lookup.pullRequest.number, force), panels.diffStats(threadId)])
    return { lookup, detail, ...(stats ? { stats } : {}) }
  }, [panels, threadId, force])
  const { value, error, reload } = useRead(read, 'Couldn’t read the pull request.')
  const refresh = () => { if (force) reload(); else setForce(true) }

  let body: ReactNode
  if (error) body = <Failed icon={<GitPullRequest size={28} aria-hidden="true" />} message={error} onRetry={reload} />
  else if (!value) body = loading('Loading the pull request')
  else if (value.lookup.state === 'unavailable') body = <Empty icon={<GitPullRequest size={28} aria-hidden="true" />}>{value.lookup.message}</Empty>
  else if (!value.detail) body = <Empty icon={<GitPullRequest size={28} aria-hidden="true" />}>This thread’s branch has no pull request.</Empty>
  else body = <PullRequestView detail={value.detail} {...(value.stats ? { stats: value.stats } : {})} />
  return (
    <div className="m-screen m-panel">
      <TopBar leading={bar.leading} title="Pull request" subtitle={threadTitle} trailing={<><IconButton label="Refresh" onClick={refresh}><RefreshCw size={18} /></IconButton>{bar.trailing}</>} />
      <div className="m-files__body" data-overscroll="">{body}</div>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ Browser

/** How often the browser's state is read again while its panel shows. */
export const BROWSER_POLL_MS = 5000

export function BrowserPanel({ panels, threadId, threadTitle, bar }: { panels: ThreadPanelsApi; threadId: string; threadTitle: string; bar: PanelBar }) {
  const read = useMemo(() => () => panels.browser(threadId), [panels, threadId])
  const { value, error, reload } = useRead<BrowserState>(read, 'Couldn’t read the thread’s browser.')
  useEffect(() => {
    const timer = window.setInterval(reload, BROWSER_POLL_MS)
    return () => window.clearInterval(timer)
  }, [reload])

  let body: ReactNode
  if (error && !value) body = <Failed icon={<Globe size={28} aria-hidden="true" />} message={error} onRetry={reload} />
  else if (!value) body = loading('Loading the browser')
  else if (!value.open) body = <Empty icon={<Globe size={28} aria-hidden="true" />}>The thread’s browser is closed. It opens when the agent browses.</Empty>
  else {
    body = (
      <div className="m-pr">
        {value.tab && (
          <div className="m-pr__head">
            <h2>{value.tab.title || value.tab.url}</h2>
            <p className="m-pr__meta m-browser__url">{value.tab.url}</p>
            <p className="m-pr__meta">
              {value.loading ? 'Loading… · ' : ''}
              {value.control === 'owner' ? 'Someone took it over' : 'The agent uses it'}
              {value.windowed ? ' · in a window on the computer' : ''}
            </p>
          </div>
        )}
        {value.asks && <Notice tone="info">{`The agent needs a person: ${value.asks}`}</Notice>}
        {value.problem && <Notice>{value.problem}</Notice>}
        {value.stalled && <Notice tone="info">{value.stalled}</Notice>}
        {error && <Notice>{error}</Notice>}
        {value.tabs.length > 1 && (
          <section className="m-pr__section" aria-label="Tabs">
            <h3>Tabs</h3>
            <ul className="m-pr__list">
              {value.tabs.map((tab) => (
                <li key={tab.id} className="m-pr__comment" aria-current={tab.id === value.tabId || undefined}>
                  <p className="m-pr__body">{tab.title || tab.url}</p>
                  <p className="m-pr__meta m-browser__url">{tab.url}</p>
                </li>
              ))}
            </ul>
          </section>
        )}
        <p className="m-pr__meta">The live picture of the page shows in Mousse on the computer.</p>
      </div>
    )
  }
  return (
    <div className="m-screen m-panel">
      <TopBar leading={bar.leading} title="Browser" subtitle={threadTitle} trailing={<><IconButton label="Refresh" onClick={reload}><RefreshCw size={18} /></IconButton>{bar.trailing}</>} />
      <div className="m-files__body" data-overscroll="">{body}</div>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ Side chats

export function SideChatsPanel({ nodeId, threadId, threadTitle, bar, onOpenThread }: { nodeId: string; threadId: string; threadTitle: string; bar: PanelBar; onOpenThread(threadId: string): void }) {
  const { lists } = useComputer(nodeId)
  // As the desktop's panel: the thread's side chats, newest first.
  const chats = useMemo(() => (lists?.threads ?? []).filter((thread) => thread.sideOf === threadId).sort((a, b) => b.updatedAt - a.updatedAt), [lists, threadId])
  let body: ReactNode
  if (!lists) body = loading('Loading side chats')
  else if (!chats.length) body = <Empty icon={<MessagesSquare size={28} aria-hidden="true" />}>No side chats yet. Start one beside this thread in Mousse on the computer.</Empty>
  else {
    body = (
      <ul className="m-files__list" aria-label="Side chats">
        {chats.map((chat) => {
          const running = lists.status[chat.id]?.state === 'processing'
          return (
            <li key={chat.id}>
              <button type="button" className="m-files__row" onClick={() => onOpenThread(chat.id)}>
                <span className="m-files__icon" aria-hidden="true"><MessagesSquare size={22} /></span>
                <span className="m-files__name">
                  {chat.title || 'Side chat'}
                  <small className="m-diff__folder">{running ? 'Working…' : agoWords(chat.updatedAt)}</small>
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    )
  }
  return (
    <div className="m-screen m-panel">
      <TopBar leading={bar.leading} title="Side chats" subtitle={threadTitle} trailing={bar.trailing} />
      <div className="m-files__body" data-overscroll="">{body}</div>
    </div>
  )
}
