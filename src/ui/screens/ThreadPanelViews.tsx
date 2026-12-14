// The panels of a thread's page (ThreadPanels.tsx) beyond Terminal and Files, as the desktop's panels show them:
// Changes (the files the thread changed, and each one's diff), Pull request (the thread's branch's pull request, or one
// a link in the thread names: its state, checks, reviews and comments, and the size of the change), Browser (the
// thread agent's browser, watched live: a picture of its page with its address, title and tabs; view only) and Side
// chats (the thread's side chats, each opened as a thread).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { BrowserPicture, BrowserState, ChangedFile, ChangedFiles, ChangedFileSides, DiffStats, LiveBrowser, PullRequestDetail, ReviewScopeKind, ThreadPanelsApi } from '../../connection/threadPanels'
import type { BrowserNeed, BrowserPageSize } from '../../connection/threadPanels'
import { BROWSER_PICTURE_CAP, BROWSER_VIEW_FPS, browserPageSize, keyboardShown, pageWhileTyping, panelMessage, pictureTakesInput, showsOtherPage } from '../../connection/threadPanels'
import { decodePicture, decodesBitmaps, LatestPictureDecoder } from '../browser/frameDecoder'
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

/** Whether the app is in front: in the background (or with the screen off) the panel watches nothing. */
function usePageShown(): boolean {
  const [shown, setShown] = useState(() => document.visibilityState !== 'hidden')
  useEffect(() => {
    const update = () => setShown(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  return shown
}

/** How wide the page is laid out: the phone's width (1), or twice it for a site made for computers ("Wider page", 2). */
export type BrowserLayout = 1 | 2

/**
 * Sizes the page for the Browser screen: the area below the top bar (`scroller`), as wide as the phone or twice
 * (`layout`), at the screen's pixel ratio. While the soft keyboard is open the size asked last stays, so the page is not
 * laid out again under it. The phone does not know its path here, so pictures keep to the relay's cap.
 */
class PageSizer {
  /** The tallest visible height seen at each window width: the keyboard is open when far under it. */
  private readonly tallest = new Map<number, number>()
  private asked?: BrowserPageSize

  need(scroller: HTMLElement | null, layout: BrowserLayout): BrowserNeed {
    const width = window.innerWidth || 360
    const visible = window.visualViewport?.height ?? window.innerHeight ?? 0
    const tallest = Math.max(this.tallest.get(width) ?? 0, visible)
    this.tallest.set(width, tallest)
    const box = { width: scroller?.clientWidth || width, height: scroller?.clientHeight || window.innerHeight || 640 }
    const page = pageWhileTyping(this.asked, browserPageSize(box, window.devicePixelRatio || 1, layout), keyboardShown(visible, tallest))
    this.asked = page
    // The picture keeps to the relay's cap even when the page is laid out wider (Wider page on a wide screen): the page
    // width sets the layout, the picture width only what is sent.
    return { width: Math.min(page.width * page.scale, BROWSER_PICTURE_CAP.relay), fps: BROWSER_VIEW_FPS, page }
  }
}

/** What a watch showed, once it ended: its picture stays, as what the page was, but nothing about it is live now. */
function suspended(live: LiveBrowser): LiveBrowser {
  return { ...live, live: false, ...(live.picture ? { stale: true } : {}) }
}

/**
 * What a new watch says, with what the one before it showed kept until the new one says its own: the picture (stale)
 * until it sends one, and the state until it answers. A new watch that fails before its first answer leaves the last
 * page shown, dimmed, while it opens again; any state it does give (a closed browser too) is what shows.
 */
function carried(previous: LiveBrowser | undefined, next: LiveBrowser): LiveBrowser {
  const picture = !next.picture && previous?.picture
  const state = !next.state && previous?.state
  if (!picture && !state) return next
  return { ...next, ...(state ? { state } : {}), ...(picture ? { picture, stale: true } : {}) }
}

/** The thread's browser watched live while the panel shows and the app is in front (`shown`); `restart` opens it again. */
function useLiveBrowser(panels: ThreadPanelsApi, threadId: string, scroller: RefObject<HTMLElement | null>, shown: boolean, layout: BrowserLayout) {
  // What the watches of this thread showed: another thread's (or connection's) is never shown for this one.
  const [held, setHeld] = useState<{ panels: ThreadPanelsApi; threadId: string; live: LiveBrowser }>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!shown) return undefined
    const element = scroller.current
    const sizer = new PageSizer()
    const watch = panels.watchBrowser(threadId, sizer.need(element, layout), (next) =>
      setHeld((previous) => ({ panels, threadId, live: carried(previous?.panels === panels && previous.threadId === threadId ? previous.live : undefined, next) })))
    const resized = () => watch.resize(sizer.need(element, layout))
    const observer = element && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resized) : undefined
    if (element) observer?.observe(element)
    window.visualViewport?.addEventListener('resize', resized)
    return () => {
      observer?.disconnect()
      window.visualViewport?.removeEventListener('resize', resized)
      watch.stop()
      // The app went to the background, or Refresh opens a new watch: what this one showed is not live any more.
      setHeld((previous) => previous && { ...previous, live: suspended(previous.live) })
    }
  }, [panels, threadId, scroller, shown, attempt, layout])
  const restart = useCallback(() => setAttempt((count) => count + 1), [])
  const live = held && held.panels === panels && held.threadId === threadId ? held.live : undefined
  return { live, restart }
}

/** A picture the panel can show: decoded to a bitmap, or (a WebView without bitmaps) the address its bytes show from. */
interface ShownPicture {
  picture: BrowserPicture
  url?: string
  bitmap?: ImageBitmap
}

/**
 * The picture the panel shows, with its address: the newest one once its address is made, the one before until then.
 * The address is made and given up in one effect, so an effect that runs twice (React's StrictMode) never leaves the
 * page an address already given up. The picture comes with its own address, so what the panel says of a picture (its
 * page, "Live") is said of the pixels it shows, never of a newer picture still on its way.
 */
function useShownPicture(picture: BrowserPicture | undefined): ShownPicture | undefined {
  const [shown, setShown] = useState<ShownPicture>()
  const bitmaps = decodesBitmaps()
  // One decoder for the view: one decode at a time and the newest picture waiting, each replaced bitmap freed.
  const [decoder, setDecoder] = useState<LatestPictureDecoder<ImageBitmap>>()
  useEffect(() => {
    if (!bitmaps) return undefined
    const made = new LatestPictureDecoder<ImageBitmap>(decodePicture, (decoded) => setShown({ picture: decoded.picture, bitmap: decoded.image }))
    setDecoder(made)
    return () => made.stop()
  }, [bitmaps])
  useEffect(() => {
    if (!bitmaps) return
    if (!picture) setShown(undefined)
    else decoder?.push(picture)
  }, [bitmaps, decoder, picture])
  useEffect(() => {
    if (bitmaps) return undefined
    if (!picture || typeof URL.createObjectURL !== 'function') {
      setShown(undefined)
      return undefined
    }
    const url = URL.createObjectURL(new Blob([picture.bytes as BlobPart], { type: picture.type }))
    setShown({ picture, url })
    return () => URL.revokeObjectURL(url)
  }, [picture])
  return shown
}

/**
 * The agent uses another of its browser's tabs than the one the view follows: Chromium does not paint that one, so its
 * picture is a still until it is in front again. A person who took the browser over always has theirs in front.
 */
const onAnotherTab = (state: BrowserState): boolean => state.behind === true && state.control !== 'owner'

/** What the view says of the browser in a word or two, as the desktop's view says it. */
function browserStatus(state: BrowserState, live: boolean | undefined, current: boolean): string {
  if (state.windowed) return 'In a window on the computer'
  if (live === false) return 'Not updating'
  if (onAnotherTab(state)) return 'On another tab'
  if (state.loading) return 'Loading…'
  if (state.control === 'owner') return 'Someone took it over'
  // Live only over a current picture: a watch can be answered before any picture comes (or before a new one after the
  // view opened again), and on a still page none may come for a while.
  return live && current ? 'Live' : ''
}

/** How long the panel waits for the first picture before it says why there is none yet. */
export const PICTURE_WAIT_MS = 2000

/**
 * The live picture of the page, sized as it shows; a calm placeholder until the first one comes. The computer sends a
 * picture when the page paints: a still page that another view already watches sends none until it changes.
 */
function PagePicture({ picture, shown, live, title, otherPage, inputReady }: { picture?: BrowserPicture; shown?: ShownPicture; live: boolean; title: string; otherPage: boolean; inputReady: boolean }) {
  const [waited, setWaited] = useState(false)
  const pictured = Boolean(picture)
  useEffect(() => {
    if (pictured) return undefined
    const timer = window.setTimeout(() => setWaited(true), PICTURE_WAIT_MS)
    return () => window.clearTimeout(timer)
  }, [pictured])
  if (!picture || !shown) {
    return (
      <div className="m-browser__frame m-browser__frame--wait">
        {waited && !picture ? <p className="m-pr__meta" role="status">No picture yet. It shows when the page next changes.</p> : <Spinner label="Waiting for the page’s picture" />}
      </div>
    )
  }
  const shape = { aspectRatio: shown.picture.width > 0 && shown.picture.height > 0 ? `${shown.picture.width} / ${shown.picture.height}` : undefined }
  // The agent went on to another page: its picture is awaited at the last one's shape, so the panel does not jump.
  if (otherPage) {
    return (
      <div className="m-browser__frame m-browser__frame--wait" style={shape}>
        <Spinner label="Loading the page’s picture" />
      </div>
    )
  }
  const label = title ? `The page “${title}” in the thread’s browser` : 'The page in the thread’s browser'
  return (
    <div className="m-browser__frame" data-live={live || undefined} data-input-ready={inputReady || undefined} style={shape}>
      {shown.bitmap ? <BitmapPicture bitmap={shown.bitmap} label={label} /> : <img src={shown.url} alt={label} draggable={false} />}
    </div>
  )
}

/** A decoded picture drawn on a canvas at its own pixels; the frame sizes it as it shows. */
function BitmapPicture({ bitmap, label }: { bitmap: ImageBitmap; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const element = canvas.current
    if (!element) return
    if (element.width !== bitmap.width) element.width = bitmap.width
    if (element.height !== bitmap.height) element.height = bitmap.height
    try {
      element.getContext('2d')?.drawImage(bitmap, 0, 0)
    } catch {
      // A bitmap already freed (a newer one replaced it): the newer one draws next.
    }
  }, [bitmap])
  return <canvas ref={canvas} role="img" aria-label={label} />
}

function BrowserView({ state, live, picture, stale, note, error, layout, onLayout }: { state: BrowserState; live?: boolean; picture?: BrowserPicture; stale?: boolean; note?: string; error?: string; layout?: BrowserLayout; onLayout?: (layout: BrowserLayout) => void }) {
  // The page, "Live" and the dimming are read from the picture on screen: a newer one counts once it shows.
  const shown = useShownPicture(picture)
  // Every picture seen before the watch went stale is stale for good: the one received last, and an older one the
  // decoder may still show or hold. Only a picture that arrived after (from the stream now open) is current, so "Live"
  // and input readiness come back only once one of those is on screen.
  const [epochs] = useState(() => ({ now: 0, staleUpTo: -1, of: new WeakMap<BrowserPicture, number>() }))
  if (picture && !epochs.of.has(picture)) epochs.of.set(picture, epochs.now)
  if (stale && picture) {
    epochs.staleUpTo = epochs.now
    epochs.now += 1
  }
  const shownStale = shown !== undefined && (epochs.of.get(shown.picture) ?? epochs.now) <= epochs.staleUpTo
  const otherPage = shown !== undefined && showsOtherPage(state, shown.picture)
  const status = browserStatus(state, live, Boolean(shown) && !shownStale && !otherPage)
  // Input may be aimed at the picture on screen only once its number and the page's size it shows are known. Nothing
  // sends input yet.
  const inputReady = Boolean(shown) && !otherPage && pictureTakesInput(shown?.picture, shownStale)
  const title = state.tab?.title || state.tab?.url || ''
  return (
    <div className="m-pr">
      <div className="m-pr__head">
        {state.tab && <h2>{title}</h2>}
        {state.tab && <p className="m-pr__meta m-browser__url">{state.tab.url}</p>}
        <p className="m-pr__meta">
          {status && <span className="m-browser__status" data-live={status === 'Live' || undefined}>{status}</span>}
          {status && state.control === 'bot' && <span aria-hidden="true">·</span>}
          {state.control === 'bot' && <span>The agent uses it</span>}
        </p>
        {onLayout && (
          <button type="button" className="m-browser__wider" aria-pressed={layout === 2} onClick={() => onLayout(layout === 2 ? 1 : 2)}>
            Wider page
          </button>
        )}
      </div>
      {live !== undefined && !state.windowed && <PagePicture live={live && !shownStale && !onAnotherTab(state)} title={title} otherPage={otherPage} inputReady={inputReady} {...(picture ? { picture } : {})} {...(shown ? { shown } : {})} />}
      {live !== undefined && onAnotherTab(state) && <p className="m-pr__meta">The agent is using another of its tabs. This picture updates when it’s back on this one.</p>}
      {state.asks && <Notice tone="info">{`The agent needs a person: ${state.asks}`}</Notice>}
      {state.problem && <Notice>{state.problem}</Notice>}
      {state.stalled && <Notice tone="info">{state.stalled}</Notice>}
      {error && <Notice>{error}</Notice>}
      {state.tabs.length > 1 && (
        <section className="m-pr__section" aria-label="Tabs">
          <h3>Tabs</h3>
          <ul className="m-pr__list">
            {state.tabs.map((tab) => (
              <li key={tab.id} className="m-pr__comment" aria-current={tab.id === state.tabId || undefined}>
                <p className="m-pr__body">{tab.title || tab.url}</p>
                <p className="m-pr__meta m-browser__url">{tab.url}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
      {note && <p className="m-pr__meta">{note}</p>}
    </div>
  )
}

export function BrowserPanel({ panels, threadId, threadTitle, bar }: { panels: ThreadPanelsApi; threadId: string; threadTitle: string; bar: PanelBar }) {
  const scroller = useRef<HTMLDivElement>(null)
  const shown = usePageShown()
  // The page laid out at the phone's width, or twice it for a site made for computers.
  const [layout, setLayout] = useState<BrowserLayout>(1)
  const { live, restart } = useLiveBrowser(panels, threadId, scroller, shown, layout)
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

  const closed = <Empty icon={<Globe size={28} aria-hidden="true" />}>The thread’s browser is closed. It opens when the agent browses.</Empty>
  let body: ReactNode
  if (reading) {
    if (error && !value) body = <Failed icon={<Globe size={28} aria-hidden="true" />} message={error} onRetry={reload} />
    else if (!value) body = loading('Loading the browser')
    else if (!value.open) body = closed
    else body = <BrowserView state={value} note={live.unsupported} {...(error ? { error } : {})} />
  } else if (live?.state) {
    body = live.state.open ? <BrowserView state={live.state} live={live.live} stale={live.stale === true} layout={layout} onLayout={setLayout} {...(live.picture ? { picture: live.picture } : {})} /> : closed
  } else if (live?.error) body = <Failed icon={<Globe size={28} aria-hidden="true" />} message={live.error} onRetry={restart} />
  else body = loading('Loading the browser')
  return (
    <div className="m-screen m-panel">
      <TopBar leading={bar.leading} title="Browser" subtitle={threadTitle} trailing={<><IconButton label="Refresh" onClick={reading ? reload : restart}><RefreshCw size={18} /></IconButton>{bar.trailing}</>} />
      <div ref={scroller} className="m-files__body" data-overscroll="">{body}</div>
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
