// The panels of a thread's page (ThreadPanels.tsx) beyond Terminal and Files, as the desktop's panels show them:
// Changes (the files the thread changed, and each one's diff), Browser (the thread agent's browser, watched live: a
// picture of its page with its address, title and tabs; view only) and Side chats (the thread's side chats, each opened
// as a thread). Pull request is a page of its own (ui/github).
import { useBrowserUse, useBrowserControl as useTakeControl } from '../browser/BrowserControlBar'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { BrowserPicture, BrowserState, ChangedFile, ChangedFiles, ChangedFileSides, LiveBrowser, ReviewScopeKind, ThreadPanelsApi, BrowserSource } from '../../connection/threadPanels'
import { panelMessage } from '../../connection/threadPanels'
import { Capacitor } from '@capacitor/core'
import { StatusBar } from '@capacitor/status-bar'
import { useAutoPip, usePipSupported } from '../browser/BrowserPip'
import { enterPip, setImmersive, useInPictureInPicture, useShownInPictureInPicture } from '../lib/pictureInPicture'
import { OpenTabButton, useTabOps, useTabRow } from '../browser/BrowserTabs'
import { BrowserView, useLiveBrowser, type BrowserLayout } from '../browser/BrowserView'
import { useBackLayer } from '../state/backLayers'
import { useComputer } from '../hooks/connection'
import type { UncommittedFile } from '../../connection/threadGit'
import { CommitCard, useCommitRun } from '../changes/CommitCard'
import { useWorkingFiles, type Working } from '../changes/useWorkingFiles'
import { ConnectionNotice } from '../components/ConnectionNotice'
import { Check, GitCompare, Globe, MessagesSquare, Minus, RefreshCw } from '../components/icons'
import { Button, IconButton, Notice, Segmented, Spinner, TopBar } from '../components/primitives'
import { diffLines } from '../lib/lineDiff'
import { agoWords } from '../usage/usage'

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

/** The computer's reads of a thread's changes. */
export type ChangesApi = Pick<ThreadPanelsApi, 'changedFiles' | 'changedFile'>

const STATUS_MARK: Record<ChangedFile['status'], string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R', typechange: 'T', untracked: 'U' }
const SCOPES: Array<{ value: ReviewScopeKind | ''; label: string }> = [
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
function FileDiff({ panels, threadId, scope, file }: { panels: ChangesApi; threadId: string; scope: ReviewScopeKind; file: Pick<ChangedFile, 'path' | 'oldPath'> }) {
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

const CHANGE_MARK: Record<UncommittedFile['change'], string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R', conflict: '!' }

/** A changed file's row, which opens its diff. */
function FileRow({ path, status, mark, binary, additions, deletions, onOpen }: { path: string; status: string; mark: string; binary: boolean; additions: number; deletions: number; onOpen(path: string): void }) {
  return (
    <button type="button" className="m-files__row" onClick={() => onOpen(path)}>
      <span className="m-diff__status" data-status={status} aria-label={status}>{mark}</span>
      <span className="m-files__name">
        {path.slice(path.lastIndexOf('/') + 1)}
        {path.includes('/') && <small className="m-diff__folder">{path.slice(0, path.lastIndexOf('/'))}</small>}
      </span>
      {binary ? <small className="m-diff__folder">binary</small> : <Counts additions={additions} deletions={deletions} />}
    </button>
  )
}

/** The files that are not committed, each with whether the next commit takes it. */
function UncommittedList({ working, committing, onOpen }: { working: Working; committing: boolean; onOpen(path: string): void }) {
  const { files, truncated } = working.files!
  const locked = committing || working.folder?.agentWorking === true
  const chosen = files.filter((file) => file.included !== 'no').length
  const all = files.every((file) => file.included === 'yes')
  return (
    <>
      <div className="m-changes__summary">
        <p role="status">{chosen} of {files.length} {files.length === 1 ? 'file' : 'files'} chosen{truncated ? ' · more than shown' : ''}</p>
        <button type="button" disabled={locked} onClick={() => working.tick('all', !all)}>{all ? 'Untick all' : 'Tick all'}</button>
      </div>
      <ul className="m-files__list" aria-label="Changed files">
        {files.map((item) => (
          <li key={item.path} className="m-changes__file" data-left-out={item.included === 'no' || undefined}>
            <button
              type="button" className="m-changes__tick" role="checkbox" aria-checked={item.included === 'partial' ? 'mixed' : item.included === 'yes'}
              aria-label={`Commit ${item.path.slice(item.path.lastIndexOf('/') + 1)}`} disabled={locked || item.change === 'conflict'}
              // Some of it was picked on the computer: a tap takes the rest in too.
              onClick={() => working.tick(item.path, item.included !== 'yes')}
            >
              <span>{item.included === 'yes' ? <Check size={15} strokeWidth={2.4} aria-hidden="true" /> : item.included === 'partial' ? <Minus size={15} strokeWidth={2.4} aria-hidden="true" /> : null}</span>
            </button>
            <FileRow {...item} status={item.change} mark={CHANGE_MARK[item.change]} binary={item.binary || item.tooLarge} onOpen={onOpen} />
          </li>
        ))}
      </ul>
    </>
  )
}

export interface ChangesPanelProps {
  panels: ChangesApi
  nodeId: string
  threadId: string
  threadTitle: string
  computerName: string
  file?: string
  bar: PanelBar
  onOpen(path: string): void
  onPullRequest(): void
  /** Back to the thread. */
  onClose(): void
}

/**
 * The thread's changed files and each one's diff. With a computer that takes commits from a phone, the files not
 * committed yet have ticks, and the card at the foot says what is next: commit, push, pull request (changes/CommitCard).
 */
export function ChangesPanel({ panels, nodeId, threadId, threadTitle, computerName, file, bar, onOpen, onPullRequest, onClose }: ChangesPanelProps) {
  const computer = useComputer(nodeId)
  const { store, lists, link } = computer
  const linked = link === 'open'
  const git = store.git()
  const agent = lists?.status[threadId]?.state
  const run = useCommitRun(store, threadId)
  const working = useWorkingFiles(git, threadId, { linked, agent, run })
  const [scope, setScope] = useState<ReviewScopeKind>()
  // It opens on what is not committed, when there is any to commit from here; then it stays where the person put it.
  if (!scope && (file || working.offered === false || working.files || working.error)) setScope(!file && working.files?.files.length ? 'worktree' : 'thread')
  const ticks = scope === 'worktree' && working.offered === true

  const read = useMemo(() => (scope && !ticks ? () => panels.changedFiles(threadId, scope).then((result) => ({ ...result, scope })) : undefined), [panels, threadId, scope, ticks])
  const { value: listed, error, reload } = useRead<ChangedFiles & { scope: ReviewScopeKind }>(read, 'Couldn’t read the thread’s changes.')
  // The agent stopped, or the link is back: read again behind what shows.
  const moment = `${linked} ${agent}`
  const shownAt = useRef(moment)
  useEffect(() => {
    if (shownAt.current === moment) return
    shownAt.current = moment
    if (linked) reload()
  }, [moment, linked, reload])

  // The file's entry, for a rename's old name; a file opened from a route alone has none.
  const entry = useMemo(() => {
    if (!file) return undefined
    const files: readonly Pick<ChangedFile, 'path' | 'oldPath'>[] | undefined = ticks ? working.files?.files : listed?.files
    const oldPath = files?.find((item) => item.path === file)?.oldPath
    return { path: file, ...(oldPath ? { oldPath } : {}) }
  }, [file, ticks, working.files, listed])
  const value = listed?.scope === scope ? listed : undefined
  const name = file ? file.slice(file.lastIndexOf('/') + 1) : 'Changes'
  const subtitle = file?.includes('/') ? file.slice(0, file.lastIndexOf('/')) : undefined
  const refreshAll = () => {
    working.refresh(true)
    reload()
  }
  const refresh = !file ? <IconButton label="Refresh" onClick={refreshAll}><RefreshCw size={18} /></IconButton> : null
  const icon = <GitCompare size={28} aria-hidden="true" />

  let body: ReactNode
  if (entry && scope) body = <FileDiff panels={panels} threadId={threadId} scope={scope} file={entry} />
  else if (!scope) body = loading('Loading changes')
  else if (ticks) {
    if (working.files?.files.length) body = <UncommittedList working={working} committing={run?.state === 'running' && run.steps[run.at] === 'commit'} onOpen={onOpen} />
    else if (working.files) body = <Empty icon={icon}>{working.folder?.isRepo === false ? 'This folder isn’t in Git, so there is nothing to commit.' : 'Nothing uncommitted.'}</Empty>
    else if (working.error) body = <Failed icon={icon} message={working.error} onRetry={refreshAll} />
    else body = loading('Loading changes')
  } else if (error && !value) body = <Failed icon={icon} message={error} onRetry={reload} />
  else if (!value) body = loading('Loading changes')
  else if (!value.files.length) body = <Empty icon={icon}>{value.unavailable ?? (scope === 'thread' ? 'This thread changed no files.' : 'Nothing uncommitted.')}</Empty>
  else {
    const additions = value.files.reduce((sum, item) => sum + item.additions, 0)
    const deletions = value.files.reduce((sum, item) => sum + item.deletions, 0)
    body = (
      <>
        <p className="m-diff__summary">{value.files.length} {value.files.length === 1 ? 'file' : 'files'} <Counts additions={additions} deletions={deletions} />{value.truncated ? ' · more than shown' : ''}</p>
        <ul className="m-files__list" aria-label="Changed files">
          {value.files.map((item) => <li key={item.path}><FileRow {...item} mark={STATUS_MARK[item.status]} onOpen={onOpen} /></li>)}
        </ul>
      </>
    )
  }
  return (
    <div className="m-screen m-panel">
      <TopBar leading={bar.leading} title={name} subtitle={subtitle} trailing={<>{refresh}{bar.trailing}</>} />
      <ConnectionNotice name={computerName} view={computer} onRetry={() => store.retry()} />
      {!file && (
        <div className="m-panel__scopes"><Segmented label="Which changes" options={SCOPES} value={scope ?? ''} onChange={(next) => { if (next) setScope(next) }} /></div>
      )}
      <div className={file ? 'm-files__body m-files__body--file' : 'm-files__body'} data-overscroll="">{body}</div>
      {git && working.offered && (
        <CommitCard
          store={store} git={git} nodeId={nodeId} threadId={threadId} threadTitle={threadTitle} computerName={computerName}
          working={working} hidden={file !== undefined} onPullRequest={onPullRequest} onAsked={onClose}
        />
      )}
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
  const control = useBrowserUse(panels)
  const takeControl = useTakeControl(panels, threadId, viewId, live, shown, control === true)
  const tabOps = useTabOps(panels, threadId, viewId, live, tabRow, takeControl, adopt, control, mark)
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
  const viewOnly = control === false ? `Update Mousse on ${computerName || 'the computer'} to use the page from the phone.` : undefined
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
  else if (!chats.length) body = <Empty icon={<MessagesSquare size={28} aria-hidden="true" />}>No side chats yet. Type /sidechat in this thread to ask something on the side.</Empty>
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
