// The panels of a thread's page (ThreadPanels.tsx) beyond Terminal and Files, as the desktop's panels show them:
// Changes (the files the thread changed, and each one's diff), Pull request (the thread's branch's pull request, or one
// a link in the thread names: its state, checks, reviews and comments, and the size of the change), Browser (the
// thread agent's browser, watched live: a picture of its page with its address, title and tabs; view only) and Side
// chats (the thread's side chats, each opened as a thread).
import { useBrowserAccess, useBrowserControl as useTakeControl } from '../browser/BrowserControlBar'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { BrowserPicture, BrowserState, LiveBrowser, BrowserSource } from '../../connection/browserView'
import type { ChangedFile, ChangedFiles, ChangedFileSides, DiffStats, PullRequestDetail, ReviewScopeKind, ThreadPanelsApi } from '../../connection/threadPanels'
import { panelMessage } from '../../connection/threadPanels'
import { Capacitor } from '@capacitor/core'
import { StatusBar } from '@capacitor/status-bar'
import { useAutoPip, usePipSupported } from '../browser/BrowserPip'
import { enterPip, setImmersive, useInPictureInPicture, useShownInPictureInPicture } from '../lib/pictureInPicture'
import { OpenTabButton, useTabOps, useTabRow } from '../browser/BrowserTabs'
import { CONTROL_VIEW_ONLY_TEXT } from '../../connection/browserControl'
import { BrowserView, useLiveBrowser, type BrowserLayout } from '../browser/BrowserView'
import { useBackLayer } from '../state/backLayers'
import { useComputer } from '../hooks/connection'
import { Check, CircleDotDashed, CircleX, ExternalLink, GitCompare, GitPullRequest, Globe, MessagesSquare, RefreshCw } from '../components/icons'
import { Button, IconButton, Notice, Segmented, Spinner, TopBar } from '../components/primitives'
import { diffLines } from '../lib/lineDiff'
import { openLink, opensLinksLater, safeHref } from '../timeline/actions'
import { agoWords } from '../usage/usage'
import type { LinkedPullRequest } from '../state/router'

export interface PanelBar {
  /** The page's own buttons for the title bar: Back, and Switch panel. */
  leading: ReactNode
  trailing: ReactNode
  /** Shows the list of panels (the Browser screen offers it in its ⋮ menu, as it has no title bar of its own). */
  onPanels?: () => void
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

function Failed({ icon, message, onRetry, children }: { icon: ReactNode; message: string; onRetry?: () => void; children?: ReactNode }) {
  return (
    <div className="m-files__state" role="alert">
      {icon}
      <p>{message}</p>
      {children}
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

function PullRequestView({ detail, stats, repo }: { detail: PullRequestDetail; stats?: DiffStats; repo?: string }) {
  const state = detail.isDraft && detail.state === 'open' ? 'draft' : detail.state
  const counts = detail.checkCounts
  const href = safeHref(detail.url)
  return (
    <div className="m-pr">
      <div className="m-pr__head">
        {repo && <p className="m-pr__meta">{repo}</p>}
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

/**
 * The linked pull requests already handed to the browser on their own, by opening (the route's object): a panel
 * mounted again for the same opening (the connection came back) does not hand it over again without a tap.
 */
const handedOver = new WeakSet<LinkedPullRequest>()

/**
 * The thread's branch's pull request, or `linked`: one a link in the thread names, read by the thread's computer. When
 * the computer can't show a linked one (an older Mousse, a refusal, no answer), `onCantShow` hands it to the browser,
 * which closes the panel once the browser took it. Where a link can't open without a tap (the web build), or the
 * browser didn't take it, the panel says why and offers Open in browser, which hands it over the same way.
 */
export function PullRequestPanel({ panels, threadId, threadTitle, bar, linked, onCantShow }: { panels: ThreadPanelsApi; threadId: string; threadTitle: string; bar: PanelBar; linked?: LinkedPullRequest; onCantShow?(url: string): void }) {
  const [force, setForce] = useState(false)
  const host = linked?.host
  const nameWithOwner = linked?.nameWithOwner
  const number = linked?.number
  const read = useMemo(() => async (): Promise<{ detail?: PullRequestDetail; stats?: DiffStats; unavailable?: string }> => {
    if (host && nameWithOwner && number) return { detail: await panels.viewPullRequest(threadId, { host, nameWithOwner, number }, force) }
    const lookup = await panels.pullRequest(threadId, force)
    if (lookup.state === 'unavailable') return { unavailable: lookup.message }
    if (lookup.state !== 'found') return {}
    const [detail, stats] = await Promise.all([panels.pullRequestDetail(threadId, lookup.pullRequest.number, force), panels.diffStats(threadId)])
    return { detail, ...(stats ? { stats } : {}) }
  }, [panels, threadId, force, host, nameWithOwner, number])
  const { value, error, reload } = useRead(read, 'Couldn’t read the pull request.')
  const refresh = () => { if (force) reload(); else setForce(true) }
  // A linked pull request the computer never showed goes to the browser, once per opening; a refresh that fails later
  // says why.
  const url = linked?.url
  useEffect(() => {
    if (!linked || !onCantShow || !error || value || handedOver.has(linked) || !opensLinksLater()) return
    handedOver.add(linked)
    onCantShow(linked.url)
  }, [linked, onCantShow, error, value])

  let body: ReactNode
  if (error) {
    body = (
      <Failed icon={<GitPullRequest size={28} aria-hidden="true" />} message={error} onRetry={reload}>
        {url && <Button icon={<ExternalLink size={16} />} onClick={() => (onCantShow ? onCantShow(url) : void openLink(url))}>Open in browser</Button>}
      </Failed>
    )
  }
  else if (!value) body = loading('Loading the pull request')
  else if (value.unavailable) body = <Empty icon={<GitPullRequest size={28} aria-hidden="true" />}>{value.unavailable}</Empty>
  else if (!value.detail) body = <Empty icon={<GitPullRequest size={28} aria-hidden="true" />}>This thread’s branch has no pull request.</Empty>
  else body = <PullRequestView detail={value.detail} {...(value.stats ? { stats: value.stats } : {})} {...(nameWithOwner ? { repo: nameWithOwner } : {})} />
  return (
    <div className="m-screen m-panel">
      <TopBar leading={bar.leading} title="Pull request" subtitle={threadTitle} trailing={<><IconButton label="Refresh" onClick={refresh}><RefreshCw size={18} /></IconButton>{bar.trailing}</>} />
      <div className="m-files__body" data-overscroll="">{body}</div>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ Browser

/** How often the browser's state is read again while its panel shows it without a live view. */
export const BROWSER_POLL_MS = 5000

export { PICTURE_WAIT_MS } from '../browser/BrowserView'
export type { BrowserLayout } from '../browser/BrowserView'

/**
 * Whether the app is in front: in the background (or with the screen off) the panel watches nothing. In Android's
 * picture-in-picture the page still shows, in its small window, so it counts as shown while that window is on screen.
 */
export function usePageShown(): boolean {
  // Only while the PiP window is on screen: with the screen off Android keeps PiP mode but stops the app.
  const pip = useShownInPictureInPicture()
  const [shown, setShown] = useState(() => document.visibilityState !== 'hidden')
  useEffect(() => {
    const update = () => setShown(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  return shown || pip
}

/**
 * The threads whose Browser screen is full screen. A rotation can lay the app out anew (the list beside the thread on a
 * wide screen), which shows the screen again from scratch: it stays full screen if it comes back within a moment.
 */
const fullscreenThreads = new Map<string, number | undefined>()

/** The thread's Browser screen opens full screen next time it shows (a needs-you chip's Open page). */
export function openBrowserFullscreen(threadId: string): void {
  fullscreenThreads.set(threadId, undefined)
}
const FULLSCREEN_KEPT_MS = 1500

/**
 * Full screen for the page: the panel's top bar and the page's details hide, and on Android the status and navigation
 * bars too (immersive; a swipe from the edge shows them for a moment), so the
 * page shows edge to edge. Back (or the button) leaves it.
 */
function useBrowserFullscreen(threadId: string, showable: boolean): [boolean, (on: boolean) => void] {
  const [fullscreen, setShown] = useState(() => fullscreenThreads.has(threadId))
  const setFullscreen = useCallback((on: boolean) => {
    if (on) fullscreenThreads.set(threadId, undefined)
    else fullscreenThreads.delete(threadId)
    setShown(on)
  }, [threadId])
  // Full screen holds only while the page can show: closed, or moved into a window on the computer, it ends, and with
  // it the Back layer, the status bar and the page's marker.
  const on = fullscreen && showable
  const wasShowable = useRef(showable)
  useEffect(() => {
    if (wasShowable.current && !showable && fullscreen) setFullscreen(false)
    wasShowable.current = showable
  }, [showable, fullscreen, setFullscreen])
  useBackLayer(on, () => setFullscreen(false))
  useEffect(() => {
    if (!on) return undefined
    window.clearTimeout(fullscreenThreads.get(threadId))
    fullscreenThreads.set(threadId, undefined)
    document.documentElement.dataset.browserFullscreen = ''
    const native = Capacitor.isNativePlatform()
    const android = Capacitor.getPlatform() === 'android'
    if (android) void setImmersive(true)
    else if (native) void StatusBar.hide().catch(() => undefined)
    return () => {
      delete document.documentElement.dataset.browserFullscreen
      if (android) void setImmersive(false)
      else if (native) void StatusBar.show().catch(() => undefined)
      // Gone for good unless the screen shows again at once (the app laid out anew).
      if (fullscreenThreads.has(threadId)) fullscreenThreads.set(threadId, window.setTimeout(() => fullscreenThreads.delete(threadId), FULLSCREEN_KEPT_MS))
    }
  }, [on, threadId])
  return [on, setFullscreen]
}

/** Whether `panels` (one session) takes a deliberate Resume; undefined until it says. */
function useResumeRoute(panels: BrowserSource): boolean | undefined {
  const [known, setKnown] = useState<{ panels: BrowserSource; yes: boolean }>()
  useEffect(() => {
    let current = true
    if (!panels.browserResume || !panels.resumeBrowser) { setKnown({ panels, yes: false }); return undefined }
    panels.browserResume().then((yes) => { if (current) setKnown({ panels, yes }) }, () => { if (current) setKnown({ panels, yes: false }) })
    return () => { current = false }
  }, [panels])
  return known?.panels === panels ? known.yes : undefined
}

/**
 * The Resume of the agent's ask on the shown page, offered only when all hold: the computer takes it on this session,
 * this phone may use the page, the view holds the shown page now, and the computer names a live ask for that page
 * (`ask`, still among `hostAsks`). It names that ask and this hold; on success that hold is given back.
 */
function useResume(panels: BrowserSource, threadId: string, viewId: string | undefined, live: LiveBrowser | undefined, control: ReturnType<typeof useTakeControl>, adopt: (state: BrowserState, viewId: string, sentAt?: number) => void, mark: (viewId: string) => number | undefined, usable: boolean): { busy: boolean; run(): void } | undefined {
  const route = useResumeRoute(panels)
  const [busy, setBusy] = useState(false)
  const state = live?.state
  const ask = state?.ask
  const live_ = Boolean(ask && state && state.tabId === ask.tabId && state.hostAsks?.some((entry) => entry.requestId === ask.requestId && entry.tabId === ask.tabId))
  const held = control.state.phase === 'held' && control.viewId === viewId && Boolean(control.control)
  if (!route || !usable || !viewId || !ask || !live_ || !held || !panels.resumeBrowser) return undefined
  const controller = control.control!
  const requestId = ask.requestId
  return {
    busy,
    run: () => {
      if (busy) return
      setBusy(true)
      const sentAt = mark(viewId)
      void controller.resume(requestId, async (holdId) => {
        const answer = await panels.resumeBrowser!(threadId, viewId, holdId, requestId)
        adopt(answer.state, viewId, sentAt)
      }).finally(() => setBusy(false))
    },
  }
}

export function BrowserPanel({ panels, threadId, threadTitle, computerName, bar }: { panels: BrowserSource; threadId: string; threadTitle: string; computerName?: string; bar: PanelBar }) {
  // The box the page fills: the page is laid out at its size.
  const box = useRef<HTMLDivElement>(null)
  const shown = usePageShown()
  const pip = useInPictureInPicture()
  const pipSupported = usePipSupported()
  // The page laid out at the phone's width, or twice it for a site made for computers.
  const [layout, setLayout] = useState<BrowserLayout>(1)
  // Whether the computer takes tab operations. The watch does not wait for it: until it is known the watch asks no page
  // size (as for shared pages), and an older computer's page is sized as soon as it is.
  const tabRow = useTabRow(panels)
  // The watch whose page this screen may size: the one it holds, or one whose own answer named no tab operations.
  const [sizedView, setSizedView] = useState<string>()
  const { live, restart, boxChanged, viewId, adopt, mark } = useLiveBrowser(panels, threadId, box, shown, layout, pip, { always: tabRow === false, ...(sizedView ? { viewId: sizedView } : {}) })
  // Control follows the page's shown signal: the app in the background hands it back (Android PiP counts as shown).
  // The one access decision for this session: control is made only where it says so.
  const control = useBrowserAccess(panels)
  const takeControl = useTakeControl(panels, threadId, viewId, live, shown, control === true)
  const tabOps = useTabOps(panels, threadId, viewId, live, tabRow, takeControl, adopt, control === undefined ? undefined : control === true, mark)
  const holding = takeControl.state.phase === 'held' && takeControl.viewId === viewId
  const resume = useResume(panels, threadId, viewId, live, takeControl, adopt, mark, control === true)
  // Only this watch's own answer counts: a state carried over from the watch before is not this computer's word.
  const olderAnswer = live?.connected === true && live.state !== undefined && live.state.tabOperations === undefined
  useEffect(() => setSizedView(viewId && (holding || olderAnswer) ? viewId : undefined), [holding, olderAnswer, viewId])
  // The page can show full screen: watched live, open, and not in a window on the computer.
  const showable = live?.unsupported === undefined && live?.state?.open === true && !live.state.windowed
  const [fullscreen, setFullscreen] = useBrowserFullscreen(threadId, showable)
  // Without a live view (an older Mousse, a connection without one), the state is read every few seconds instead, while
  // the app is in front as the live view is.
  const reading = live?.unsupported !== undefined
  const read = useMemo(() => (reading ? () => panels.browser(threadId) : undefined), [panels, threadId, reading])
  const { value, error, reload } = useRead<BrowserState>(read, 'Couldn’t read the thread’s browser.')
  const missed = useRef(false)
  useEffect(() => {
    if (!reading) return undefined
    if (!shown) {
      missed.current = true
      return undefined
    }
    // Back in front: the state is read now, then every few seconds.
    if (missed.current) {
      missed.current = false
      reload()
    }
    const timer = window.setInterval(reload, BROWSER_POLL_MS)
    return () => window.clearInterval(timer)
  }, [reload, reading, shown])

  const closed = (
    <div className="m-files__state">
      <Globe size={28} aria-hidden="true" />
      <p>The thread’s browser is closed. It opens when the agent browses.</p>
      <OpenTabButton ops={tabOps} />
    </div>
  )
  const viewOnly = control === 'update' ? `Update Mousse on ${computerName || 'the computer'} to use the page from the phone.` : control === 'view' ? CONTROL_VIEW_ONLY_TEXT : undefined
  const liveOpen = !reading && live?.state?.open === true
  // Leaving the app while a live page shows shrinks it into picture-in-picture (Android), at the page's shape.
  const pageShape = live?.picture ? { width: live.picture.width, height: live.picture.height } : undefined
  const livePage = liveOpen && live?.live === true && !live.state?.windowed
  useAutoPip(pipSupported, livePage, pageShape)
  const onPip = pipSupported && livePage ? () => { void enterPip(pageShape) } : undefined
  // The Browser screen draws its own one bar (Back, the address, tabs and ⋮): the panel's title bar steps aside for it.
  const browserBar = { leading: bar.leading, ...(bar.onPanels ? { onPanels: bar.onPanels } : {}) }
  let body: ReactNode
  if (reading) {
    if (error && !value) body = <Failed icon={<Globe size={28} aria-hidden="true" />} message={error} onRetry={reload} />
    else if (!value) body = loading('Loading the browser')
    else if (!value.open) body = closed
    else body = <BrowserView state={value} note={live.unsupported} {...(error ? { error } : {})} {...browserBar} onRestart={reload} />
  } else if (live?.state) {
    body = live.state.open
      ? <BrowserView state={live.state} live={live.live} stale={live.stale === true} layout={layout} onLayout={setLayout} fullscreen={fullscreen} onFullscreen={setFullscreen} onBox={boxChanged} control={takeControl} tabs={tabOps} {...(resume ? { resume } : {})} pip={pip} {...(onPip ? { onPip } : {})} {...(viewOnly ? { viewOnly } : {})} {...(live.picture ? { picture: live.picture } : {})} {...browserBar} onRestart={restart} />
      : closed
  } else if (live?.error) body = <Failed icon={<Globe size={28} aria-hidden="true" />} message={live.error} onRetry={restart} />
  else body = loading('Loading the browser')
  const full = fullscreen || pip
  // The page shows (live, or read on an older computer): the Browser screen's own bar replaces the title bar.
  const ownBar = reading ? Boolean(value?.open) : live?.state?.open === true
  return (
    <div className="m-screen m-panel m-browser-panel" data-fullscreen={full || undefined} data-pip={pip || undefined}>
      {!full && !ownBar && <TopBar leading={bar.leading} title="Browser" subtitle={threadTitle} trailing={<><IconButton label="Refresh" onClick={reading ? reload : restart}><RefreshCw size={18} /></IconButton>{bar.trailing}</>} />}
      <div ref={box} className="m-files__body m-browser__body" data-live-page={liveOpen || undefined}>{body}</div>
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
