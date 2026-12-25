// The reads behind a thread's Changes, Pull request and Browser panels (ThreadPanels.tsx), as the desktop's panels make
// them: routed rows of the desktop (mousse/src/shared/bridge/routed.ts) that take the thread. Changes lists the files
// the thread changed (`review.files`) and compares one (`review.file`); Pull request finds the thread's branch's pull
// request (`pullRequests.get`) and reads it (`pullRequests.detail`), with the size of the change (`git.diffStats`), or
// reads a pull request a message of the thread links (`pullRequests.view`, a link tapped in the thread); Browser reads
// the state of the thread agent's browser (`browser.view.get`), and watches it live on a view stream of its own
// (`ThreadBrowserWatch`). Replies too large for one RPC reply come paged (`routedRead`). Side chats need no call: they
// are threads of the lists.
import { NetError } from '../net/errors'
import { THREAD_VIEW_REFUSALS, THREAD_VIEW_RENEW_MS, type ThreadViewHandlers, type ThreadViewPicture, type ThreadViewStream } from '../net/engine/threadView'
import type { SessionLink } from '../net/session'
import type { BrowserAck, BrowserFocus, BrowserSelectPicker, BrowserSent } from './browserInput'
import type { BrowserHold, HoldRequest } from './browserControl'
import { needsComputerGrant } from './terminals'
import { routedRead } from './workspaceFiles'

type Link = Pick<SessionLink, 'rpc' | 'openThreadView'>

export type ReviewScopeKind = 'thread' | 'worktree'
export type ReviewFileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'typechange' | 'untracked'

export interface ChangedFile {
  path: string
  oldPath?: string
  status: ReviewFileStatus
  additions: number
  deletions: number
  binary: boolean
}

export interface ChangedFiles {
  files: ChangedFile[]
  truncated: boolean
  /** Why there is nothing to list, as the computer says it. */
  unavailable?: string
}

/** One side of a changed file: its text, or why it has none; null where the file is absent. */
export type ChangedSide = { content: string } | { tooLarge: true } | { binary: true } | null

export interface ChangedFileSides {
  original: ChangedSide
  modified: ChangedSide
}

export type CheckState = 'passing' | 'failing' | 'pending' | 'none'

export interface PullRequestInfo {
  number: number
  title: string
  url: string
  state: 'open' | 'closed' | 'merged'
  isDraft: boolean
  headRefName?: string
  baseRefName?: string
  checks: CheckState
  checkCounts: { passed: number; failed: number; pending: number; waiting: number; total: number }
}

export type PullRequestLookup =
  | { state: 'found'; pullRequest: PullRequestInfo }
  | { state: 'none' }
  | { state: 'unavailable'; message: string }

export interface PullRequestReview { id: string; author: string; state: string; body: string; submittedAt: string | null; url: string }
export interface PullRequestComment { id: string; author: string; body: string; createdAt: string; url: string; path: string | null; line: number | null }
export interface PullRequestCheck { name: string; state: string; url: string | null; workflowName?: string }

export interface PullRequestDetail extends PullRequestInfo {
  body: string
  author: string
  reviewDecision: 'approved' | 'changes_requested' | 'review_required' | null
  reviews: PullRequestReview[]
  comments: PullRequestComment[]
  checkRuns: PullRequestCheck[]
  mergeState?: string
}

/** A GitHub pull request named by its repository, as a link to it names it. */
export interface PullRequestIdentity {
  /** `github.com` */
  host: string
  /** `owner/repo` */
  nameWithOwner: string
  number: number
}

export interface DiffStats { additions: number; deletions: number; filesChanged: number }

export interface BrowserDialog {
  type: 'alert' | 'confirm' | 'prompt' | 'beforeunload'
  message: string
  defaultPrompt?: string
  /**
   * This phone's number for this opening of the dialog. The computer sends a dialog only when it changes, so the same
   * text opened twice in a row still comes as two (closed in between), and each gets its own number.
   */
  instance?: number
}

let dialogInstances = 0
const sameDialog = (a: BrowserDialog | undefined, b: BrowserDialog): boolean =>
  Boolean(a && a.type === b.type && a.message === b.message && a.defaultPrompt === b.defaultPrompt)
/** The dialog `next` numbered: the one before kept its number while still the same, a new opening gets a new one. */
export function numberedDialog(before: BrowserDialog | undefined, next: BrowserDialog): BrowserDialog {
  return { ...next, instance: before?.instance !== undefined && sameDialog(before, next) ? before.instance : ++dialogInstances }
}

export interface BrowserTab { id: string; url: string; title: string }

/** An agent's open ask for a person on one page (`WatchedBrowserHostAsk`). */
export interface BrowserHostAsk { tabId: string; requestId: string; reason: string }
/** The open ask on the shown page, as its Resume names it (`WatchedBrowserAskRef`). */
export interface BrowserAskRef { tabId: string; requestId: string }

const revisionOf = (value: unknown): number | undefined => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined)

function hostAsksOf(value: unknown): BrowserHostAsk[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.flatMap((entry) => (isObject(entry) && typeof entry.tabId === 'string' && typeof entry.requestId === 'string'
    ? [{ tabId: entry.tabId, requestId: entry.requestId, reason: typeof entry.reason === 'string' ? entry.reason : '' }] : []))
}
function askRefOf(value: unknown): BrowserAskRef | undefined {
  return isObject(value) && typeof value.tabId === 'string' && typeof value.requestId === 'string' ? { tabId: value.tabId, requestId: value.requestId } : undefined
}

/** A person's tab operation in a view (`WatchedBrowserTabRequest`): show one, open a new one, close one. */
export type BrowserTabOp = 'show' | 'new' | 'close'
export const BROWSER_TAB_OPS: readonly BrowserTabOp[] = ['show', 'new', 'close']
export type BrowserTabRequest =
  | { op: 'show'; tabId: string }
  | { op: 'new'; url?: string; platform: 'other' }
  | { op: 'close'; tabId: string }
  /** A thread browser's close that answers the page's leave question it asked this view (`closePrompt`). Never a bot's. */
  | { op: 'close'; tabId: string; answer: { promptId: string; leave: boolean } }

/**
 * A close this view asked for that has not finished (`WatchedBrowserClosePrompt`): the page asks to leave (with
 * `promptId` only for this view's own question), it did not answer in time, or the close was given up. None is a close.
 */
export interface BrowserClosePrompt {
  tabId: string
  reason: 'beforeunload' | 'stalled' | 'cancelled'
  promptId?: string
}

/** A tab operation's answer (`browser.view.tab`, `bots.browser.tab`): the view after it, and a hold it gave this view. */
export interface BrowserTabAnswer {
  state: BrowserState
  hold?: BrowserHold
}

export interface BrowserState {
  open: boolean
  control: 'bot' | 'owner'
  /** The followed tab; `pageKey` names its page (the tab and navigation), as the computer's pictures name theirs. */
  tab?: { url: string; title: string; pageKey?: string }
  tabId?: string
  tabs: BrowserTab[]
  loading: boolean
  /** The agent asked for a person on the shown page, and why. */
  asks?: string
  /**
   * Every open ask for a person on a computer with shared pages (`hostAsks`, oldest first), whichever page it is on.
   * Absent from an older computer.
   */
  hostAsks?: BrowserHostAsk[]
  /** The open ask on the page this view shows, which its Resume names (told only to a view that may use the page). */
  ask?: BrowserAskRef
  /**
   * The revision of `tabs` (a computer with shared pages numbers each list, always going up): a list numbered lower than
   * the one shown is older and never replaces it. Absent from other computers.
   */
  tabRevision?: number
  /** Why its pictures cannot reach a view now. */
  stalled?: string
  /** What its page ran into, in the computer's words. */
  problem?: string
  /** The followed tab is not the one in front, so Chromium does not paint it: its picture is a still. */
  behind?: boolean
  windowed: boolean
  /** Who holds it, as this view sees it (`WatchedBrowserHolder`), when the computer says. */
  holder?: 'bot' | 'this-view' | 'another-view'
  /** The page's open alert, confirm, prompt or leave-page question (`WatchedBrowserDialog`). */
  dialog?: BrowserDialog
  /** The field that has the keyboard in the followed tab (`WatchedBrowserFocus`), when the computer reports it. */
  focus?: BrowserFocus
  /**
   * The page asks for files (`WatchedBrowserChooser`): only Mousse on the computer can answer it, from its own file
   * dialog (`bots.browser.files` and the thread's are the desktop app's alone).
   */
  chooser?: { multiple: boolean; site?: string }
  /**
   * The tab operations this view may ask of the computer (`tabOperations`), each with this view's own selection (a
   * computer that runs shared pages). Absent from an older computer: its tabs are listed only, never switched here.
   */
  tabOperations?: BrowserTabOp[]
  /** A close this view asked for that has not finished; cleared by the computer (`null`) once it has. */
  closePrompt?: BrowserClosePrompt
}

/**
 * Why the agent asks for a person on the page this view shows, if it does: an ask that names another page is that
 * page's (its tab is marked).
 */
export function pageAsk(state: BrowserState): string | undefined {
  const { ask, asks, hostAsks } = state
  if (!ask) return asks
  if (ask.tabId !== state.tabId) return undefined
  return asks ?? (hostAsks?.find((entry) => entry.requestId === ask.requestId && entry.tabId === ask.tabId)?.reason || undefined)
}

/**
 * The tab operations this view offers: those the computer says it supports for the view, and only when it accepts the
 * tab row at all (`methodAvailable`). An older computer (no `tabOperations`) offers none.
 */
export function offeredTabOps(state: BrowserState | undefined, methodAvailable: boolean | undefined): ReadonlySet<BrowserTabOp> {
  if (!methodAvailable || !state?.tabOperations) return new Set()
  return new Set(state.tabOperations)
}

/** The page's size the Browser screen asks for: its CSS pixels and the screen's pixel ratio (`WatchedBrowserPageSize`). */
export interface BrowserPageSize {
  width: number
  height: number
  scale: number
}

/**
 * The picture's width in pixels and pictures a second the Browser panel asks for, and the page's size when it is the full
 * Browser screen. A small preview never sends `page`: only the full screen lays the agent's page out.
 */
export interface BrowserNeed {
  width: number
  fps: number
  page?: BrowserPageSize
}

/** The desktop's bounds on a page size (`WATCHED_BROWSER_PAGE`). */
export const BROWSER_PAGE_BOUNDS = { min: { width: 320, height: 240 }, max: { width: 3840, height: 2160 }, maxScale: 2 } as const
/** The widest picture asked over the relay, and on a direct path, in pixels. */
export const BROWSER_PICTURE_CAP = { relay: 1080, direct: 1440 } as const

/**
 * The page's size for a box of `box` CSS pixels on a screen of `pixelRatio`: as wide as the box (`layout` 1) or twice
 * (`layout` 2, "Desktop site"), the box's shape, and a scale of the pixel ratio up to 2 in quarters, lowered so the
 * picture (width × scale) stays within `cap`. Kept within the desktop's bounds, and the scale never below 1, as it does.
 */
export function browserPageSize(box: { width: number; height: number }, pixelRatio: number, layout: 1 | 2, cap: number = BROWSER_PICTURE_CAP.relay): BrowserPageSize {
  const bounds = BROWSER_PAGE_BOUNDS
  const clamp = (value: number, min: number, max: number) => Math.round(Math.min(max, Math.max(min, value)))
  const width = clamp((box.width || 360) * layout, bounds.min.width, bounds.max.width)
  const height = clamp((box.height || 640) * layout, bounds.min.height, bounds.max.height)
  const ratio = Math.min(Number.isFinite(pixelRatio) && pixelRatio > 0 ? pixelRatio : 1, bounds.maxScale, cap / width, bounds.max.width / width, bounds.max.height / height)
  return { width, height, scale: Math.max(1, Math.floor(ratio * 4) / 4) }
}

/** The soft keyboard covers the screen: the visible height is well under the tallest seen at this width. */
export function keyboardShown(visibleHeight: number, tallestHeight: number): boolean {
  return tallestHeight > 0 && visibleHeight < tallestHeight * 0.75
}

/**
 * The page size to ask: the last one asked while the soft keyboard is open, so the page does not lay out again under it.
 * A new width (the phone turned) is asked all the same.
 */
export function pageWhileTyping(asked: BrowserPageSize | undefined, next: BrowserPageSize, keyboard: boolean): BrowserPageSize {
  return keyboard && asked && asked.width === next.width ? asked : next
}

export const samePageSize = (a: BrowserPageSize | undefined, b: BrowserPageSize | undefined): boolean =>
  a === b || Boolean(a && b && a.width === b.width && a.height === b.height && a.scale === b.scale)

/** A whole picture of the browser's followed tab: a JPEG, and its size in pixels. */
export interface BrowserPicture {
  bytes: Uint8Array
  /** Its media type: a JPEG from the computer. */
  type: string
  width: number
  height: number
  /** When it was taken (ms since the epoch). */
  at: number
  /** The page it shows (`pageIdentity`): the computer's key for it, else the page the state showed when it came. */
  pageKey?: string
  /** The computer's number for it (`frame.id`). */
  id?: number
  /** The page was still when it was taken. */
  sharp?: boolean
  /** The page's size in CSS pixels it shows; undefined until the computer said it on this view's stream. */
  viewport?: { width: number; height: number }
}

/**
 * Input may be aimed at this picture: it is current (not from before the view last opened again), and its number and
 * the page's size it shows are known. Nothing sends input yet; later work reads this.
 */
export function pictureTakesInput(picture: BrowserPicture | undefined, stale: boolean): boolean {
  return Boolean(picture && !stale && picture.id !== undefined && picture.viewport)
}

/** The page the state shows, as a picture names the page it shows (the desktop's `watchedPageKey`). */
export function pageIdentity(view: { tab?: { url: string; pageKey?: string }; tabId?: string }): string {
  return view.tab?.pageKey ?? JSON.stringify([view.tabId ?? null, view.tab?.url ?? null])
}

/**
 * The picture shows another page than the state does (the agent went on, and the new page's picture has not come yet):
 * the desktop's view waits for the new one at the last one's shape, and so does the panel. Unknown without a tab.
 */
export function showsOtherPage(state: BrowserState, picture: BrowserPicture): boolean {
  return picture.pageKey !== undefined && state.tab !== undefined && picture.pageKey !== pageIdentity(state)
}

/** What the Browser panel shows while it watches the browser live. */
export interface LiveBrowser {
  /** The browser's state, once the computer answered the watch. */
  state?: BrowserState
  /** The latest whole picture of its page. */
  picture?: BrowserPicture
  /**
   * The picture came before the view last opened again (its stream was lost, or the panel watches anew): it shows what
   * the page was, until a new one comes.
   */
  stale?: boolean
  /** Pictures can arrive now. */
  live: boolean
  /** The stream is open and its watch was answered since it last dropped: actions can go now (an open page or not). */
  connected?: boolean
  /** Why there is no live view (an older Mousse, a link without one): the panel reads the state instead. */
  unsupported?: string
  /** Why the first watch failed; it is tried again. */
  error?: string
  /** How many times this watch's stream was lost: a new number means anything held through it is gone. */
  lost?: number
  /** This view's hold ended without its Hand back (`holdEnded`), and a count so each end is heard once. */
  holdEnded?: { reason: string; count: number }
}

/** A live watch of a thread's browser. */
export interface BrowserWatch {
  /** This view's own id, sent with each watch (and later with its holds and input). */
  readonly viewId?: string
  /** The panel's size changed: the watch asks for this from now on. */
  resize(need: BrowserNeed): void
  /**
   * A tab operation's answer: the browser as the computer says it now, for this view. It replaces the state at once, so
   * a picture of the tab before is not shown (or aimed at) as the new one; the stream's next answer replaces it again.
   */
  adopt?(state: BrowserState, sentAt?: number): void
  /**
   * A mark of where the stream is now, taken as a tab call goes: its answer (`adopt`) then knows whether the stream
   * said more of the answered tab's page since, which the answer must not undo.
   */
  mark?(): number
  stop(): void
}

/** Pictures a second the Browser panel asks for: enough to follow the agent, and light on the phone's data. */
export const BROWSER_VIEW_FPS = 5
/** The widest picture the Browser panel asks for, in pixels. */
export const BROWSER_VIEW_MAX_WIDTH = 1280
/** What the panel says when the computer's Mousse has no live views for phones. */
export const BROWSER_LIVE_OUTDATED = 'Update Mousse on this computer to watch the page live from the phone.'
/** What the panel says when this connection has no live views. */
export const BROWSER_LIVE_ELSEWHERE = 'The live picture of the page shows in Mousse on the computer.'

/** A panel the computer offers this phone: `true`, a short reason it can't be opened, or undefined when it has none. */
export type PanelOffer = true | string | undefined

/**
 * One browser's live view and control, whoever it belongs to: a thread agent's (`ThreadPanelsApi`, by thread id) or a
 * bot's (`SessionBotBrowsers`, by bot id). The Browser screen reads nothing else, so it shows either the same way.
 */
export type BrowserSource = Pick<ThreadPanelsApi, 'browser' | 'watchBrowser' | 'browserControl' | 'browserFocusChecks' | 'holdBrowser' | 'sendBrowser' | 'browserTabs' | 'tabBrowser' | 'answersClosePrompts' | 'browserAccess' | 'browserResume' | 'resumeBrowser'>

export interface ThreadPanelsApi {
  /** Whether this computer offers the panel to this phone, asked once per thread. */
  offer(kind: 'changes' | 'pullRequest' | 'browser', threadId: string): Promise<PanelOffer>
  changedFiles(threadId: string, scope: ReviewScopeKind): Promise<ChangedFiles>
  changedFile(threadId: string, scope: ReviewScopeKind, file: Pick<ChangedFile, 'path' | 'oldPath'>): Promise<ChangedFileSides>
  pullRequest(threadId: string, force?: boolean): Promise<PullRequestLookup>
  pullRequestDetail(threadId: string, number: number, force?: boolean): Promise<PullRequestDetail>
  /**
   * A pull request a message of the thread links, read by the thread's computer with its GitHub login. It refuses one
   * no message of the thread links; a Mousse too old to read it fails with `upgrade_required`.
   */
  viewPullRequest(threadId: string, pullRequest: PullRequestIdentity, force?: boolean): Promise<PullRequestDetail>
  /** The size of the thread's change; undefined where the computer does not tell it or this phone may not read it. */
  diffStats(threadId: string): Promise<DiffStats | undefined>
  browser(threadId: string): Promise<BrowserState>
  /**
   * Watches the browser live while the panel shows it: its state, and pictures of its page at `need`. `listener` hears
   * each change; `stop` ends the watch.
   */
  watchBrowser(threadId: string, need: BrowserNeed, listener: (live: LiveBrowser) => void): BrowserWatch
  /**
   * Whether this computer lets a device use the page (`browser.view.hold` and `browser.view.send`), apart from the rows
   * the panel needs: a computer without them still shows the page.
   */
  browserControl(): Promise<boolean>
  /**
   * Whether this computer checks the focus typed text was made for (`browser.view.send` version 2 or higher): only then
   * does the phone type into a field it knows of.
   */
  browserFocusChecks(): Promise<boolean>
  /** Takes, renews or gives back this view's hold of the browser (`browser.view.hold`). */
  holdBrowser(threadId: string, viewId: string, request: HoldRequest): Promise<{ hold?: BrowserHold; focus?: BrowserFocus }>
  /** Sends numbered inputs of a hold (`browser.view.send`). Never queued, never replayed. */
  sendBrowser(threadId: string, viewId: string, holdId: string, inputs: BrowserSent[]): Promise<{ acks: BrowserAck[]; lastSeq: number }>
  /**
   * Whether this computer accepts a view's tab operations (`browser.view.tab`). Which ones it does for a browser is that
   * browser's `tabOperations`; without both, the tabs are only listed. Absent where the phone never asks.
   */
  browserTabs?(): Promise<boolean>
  /**
   * What this computer lets this phone do with its threads now (`bridge.access.mine`): `use` (work on threads, so take
   * and use a browser), `view` (read only), or `unknown` (an older computer, or no answer): then the rows decide and a
   * refusal says why. Asked again by each new session (a changed role ends the old one).
   */
  browserAccess?(): Promise<BrowserAccess>
  /** Whether this computer takes a deliberate Resume of an ask (`browser.view.resume`). Absent where the phone never asks. */
  browserResume?(): Promise<boolean>
  /**
   * Lets the agent go on from its ask `requestId` on the page this view holds with `holdId` (`browser.view.resume`). The
   * hold stays: giving it back is the caller's next step. Never queued, retried or replayed.
   */
  resumeBrowser?(threadId: string, viewId: string, holdId: string, requestId: string): Promise<{ state: BrowserState }>
  /** Whether a close may answer the page's leave question (`answer`): a thread's browser only, never a bot's. */
  readonly answersClosePrompts?: boolean
  /** Shows, opens or closes a tab for this view (`browser.view.tab`). Never queued, never replayed. */
  tabBrowser?(threadId: string, viewId: string, request: BrowserTabRequest): Promise<BrowserTabAnswer>
}

export type BrowserAccess = 'use' | 'view' | 'unknown'

/** The `browser.view.send` version with focus checks (`focus` on typed text, the `focus-changed` refusal). */
export const BROWSER_FOCUS_CHECKS_VERSION = 2

/** The rows a device needs to use the page, not only watch it. */
export const BROWSER_CONTROL_ROWS = ['browser.view.hold', 'browser.view.send'] as const
/** The row of a view's tab operations. */
export const BROWSER_TAB_ROW = 'browser.view.tab'

/** The rows each panel needs. */
export const PANEL_ROWS = {
  changes: ['review.files', 'review.file'],
  pullRequest: ['pullRequests.get', 'pullRequests.detail'],
  browser: ['browser.view.get'],
} as const

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0)
const bad = (what: string): never => {
  throw new NetError('bad_request', `The computer sent an unexpected answer to ${what}.`)
}

/** Why a panel's call was refused, for the list of panels; undefined when it was not a refusal of this phone. */
export function panelRefusal(error: unknown): string | undefined {
  if (needsComputerGrant(error)) return 'Needs the access this computer gives its other computers'
  if (error instanceof NetError && error.reason === 'work_off') return 'This computer lets this phone view threads only'
  return undefined
}

/** What to say when a panel's read failed; `fallback` when the computer gave no reason. */
export function panelMessage(error: unknown, fallback: string): string {
  const refused = panelRefusal(error)
  if (refused) return `${refused}.`
  if (error instanceof NetError) {
    if (error.code === 'upgrade_required' || error.code === 'unsupported_version') return 'Update Mousse on this computer to see this from the phone.'
    if (error.code === 'deadline_exceeded' || error.code === 'peer_offline' || error.code === 'route_unreachable') return 'The computer didn’t answer.'
    if (!error.unsaid) return error.message
  }
  return fallback
}

function pullRequestInfo(value: unknown, what: string): PullRequestInfo {
  if (!isObject(value) || typeof value.number !== 'number' || typeof value.title !== 'string' || typeof value.url !== 'string') return bad(what)
  const state = value.state === 'merged' || value.state === 'closed' ? value.state : 'open'
  const checks = value.checks === 'passing' || value.checks === 'failing' || value.checks === 'pending' ? value.checks : 'none'
  const counts = isObject(value.checkCounts) ? value.checkCounts : {}
  return {
    number: value.number,
    title: value.title,
    url: value.url,
    state,
    isDraft: value.isDraft === true,
    ...(text(value.headRefName) ? { headRefName: value.headRefName as string } : {}),
    ...(text(value.baseRefName) ? { baseRefName: value.baseRefName as string } : {}),
    checks,
    checkCounts: { passed: count(counts.passed), failed: count(counts.failed), pending: count(counts.pending), waiting: count(counts.waiting), total: count(counts.total) },
  }
}

const list = <T>(value: unknown, read: (entry: Record<string, unknown>) => T | undefined): T[] =>
  Array.isArray(value) ? value.flatMap((entry) => {
    if (!isObject(entry)) return []
    const item = read(entry)
    return item === undefined ? [] : [item]
  }) : []

function side(value: unknown): ChangedSide {
  if (!isObject(value)) return null
  if (typeof value.content === 'string') return { content: value.content }
  if (value.binary === true) return { binary: true }
  return { tooLarge: true }
}

/** What the browser's page ran into, in a plain line (the desktop's BrowserProblem). */
function problemLine(problem: Record<string, unknown>): string {
  const site = text(problem.host) ?? 'The site'
  switch (problem.kind) {
    case 'unreachable': return `${site} can’t be reached.`
    case 'blocked': return `${site} blocked the browser.`
    case 'needs-you': return problem.reason === 'sign-in' ? `${site} needs someone to sign in.` : `${site} needs a person to go on.`
    case 'browser-refused': return 'The browser refused to open this address.'
    case 'cannot-start': return text(problem.cause) ?? 'The browser can’t start.'
    default: return 'The page ran into a problem.'
  }
}

/** A pull request's detail in a reply (`pullRequests.detail`, `pullRequests.view`). */
function pullRequestDetail(result: Record<string, unknown>, what: string): PullRequestDetail {
  const detail = isObject(result.detail) ? result.detail : bad(what)
  const decision = detail.reviewDecision
  return {
    ...pullRequestInfo(detail, what),
    body: text(detail.body) ?? '',
    author: text(detail.author) ?? '',
    reviewDecision: decision === 'approved' || decision === 'changes_requested' || decision === 'review_required' ? decision : null,
    reviews: list(detail.reviews, (entry) => (typeof entry.id === 'string' ? {
      id: entry.id,
      author: text(entry.author) ?? '',
      state: text(entry.state) ?? 'commented',
      body: text(entry.body) ?? '',
      submittedAt: text(entry.submittedAt) ?? null,
      url: text(entry.url) ?? '',
    } : undefined)),
    comments: list(detail.comments, (entry) => (typeof entry.id === 'string' ? {
      id: entry.id,
      author: text(entry.author) ?? '',
      body: text(entry.body) ?? '',
      createdAt: text(entry.createdAt) ?? '',
      url: text(entry.url) ?? '',
      path: text(entry.path) ?? null,
      line: typeof entry.line === 'number' ? entry.line : null,
    } : undefined)),
    checkRuns: list(detail.checkRuns, (entry) => (typeof entry.name === 'string' ? {
      name: entry.name,
      state: text(entry.state) ?? 'none',
      url: text(entry.url) ?? null,
      ...(text(entry.workflowName) ? { workflowName: entry.workflowName as string } : {}),
    } : undefined)),
    ...(text(detail.mergeState) ? { mergeState: detail.mergeState as string } : {}),
  }
}

export class SessionThreadPanels implements ThreadPanelsApi {
  private routes?: Promise<Record<string, unknown> | undefined>
  private readonly offers = new Map<string, Promise<PanelOffer>>()

  constructor(private readonly link: Link) {}

  /** The routed rows this computer accepts (`net.info`'s `routed`); undefined from a Mousse that does not say. */
  private routed(): Promise<Record<string, unknown> | undefined> {
    this.routes ??= this.link.rpc('net.info', {}).then(
      (info) => (isObject(info) && isObject(info.routed) ? info.routed : undefined),
      (error: unknown) => {
        this.routes = undefined
        throw error
      },
    )
    return this.routes
  }

  offer(kind: 'changes' | 'pullRequest' | 'browser', threadId: string): Promise<PanelOffer> {
    const key = `${kind}:${threadId}`
    let offered = this.offers.get(key)
    if (!offered) {
      offered = this.ask(kind, threadId)
      // A failure that is not a refusal (the computer didn't answer) is asked again next time.
      offered.catch(() => this.offers.delete(key))
      this.offers.set(key, offered)
    }
    return offered
  }

  private async ask(kind: 'changes' | 'pullRequest' | 'browser', threadId: string): Promise<PanelOffer> {
    const routed = await this.routed()
    if (!routed || !PANEL_ROWS[kind].every((row) => row in routed)) return undefined
    // A pull request read asks GitHub, so it is not made just to ask: its panel says why it was refused, if it is.
    if (kind === 'pullRequest') return true
    // `net.info` lists the rows whether or not this phone may call them: one call tells.
    try {
      if (kind === 'changes') await this.changedFiles(threadId, 'thread')
      else await this.browser(threadId)
      return true
    } catch (error) {
      const refused = panelRefusal(error)
      if (refused) return refused
      throw error
    }
  }

  async changedFiles(threadId: string, scope: ReviewScopeKind): Promise<ChangedFiles> {
    const result = await routedRead(this.link, 'review.files', { threadId, scope: { kind: scope } })
    if (!Array.isArray(result.files)) return bad('review.files')
    const files = list(result.files, (entry): ChangedFile | undefined => {
      if (typeof entry.path !== 'string') return undefined
      const status = (['added', 'modified', 'deleted', 'renamed', 'typechange', 'untracked'] as const).find((item) => item === entry.status) ?? 'modified'
      return {
        path: entry.path,
        ...(text(entry.oldPath) ? { oldPath: entry.oldPath as string } : {}),
        status,
        additions: count(entry.additions),
        deletions: count(entry.deletions),
        binary: entry.binary === true,
      }
    })
    return { files, truncated: result.truncated === true, ...(text(result.unavailable) ? { unavailable: result.unavailable as string } : {}) }
  }

  async changedFile(threadId: string, scope: ReviewScopeKind, file: Pick<ChangedFile, 'path' | 'oldPath'>): Promise<ChangedFileSides> {
    const result = await routedRead(this.link, 'review.file', { threadId, scope: { kind: scope }, path: file.path, ...(file.oldPath ? { oldPath: file.oldPath } : {}) })
    return { original: side(result.original), modified: side(result.modified) }
  }

  async pullRequest(threadId: string, force = false): Promise<PullRequestLookup> {
    const result = await routedRead(this.link, 'pullRequests.get', { threadId, ...(force ? { force: true } : {}) })
    const lookup = isObject(result.lookup) ? result.lookup : bad('pullRequests.get')
    if (lookup.state === 'found') return { state: 'found', pullRequest: pullRequestInfo(lookup.pullRequest, 'pullRequests.get') }
    if (lookup.state === 'unavailable') return { state: 'unavailable', message: text(lookup.message) || 'The computer can’t look up pull requests for this thread.' }
    return { state: 'none' }
  }

  async pullRequestDetail(threadId: string, number: number, force = false): Promise<PullRequestDetail> {
    const result = await routedRead(this.link, 'pullRequests.detail', { threadId, number, ...(force ? { force: true } : {}) })
    return pullRequestDetail(result, 'pullRequests.detail')
  }

  async viewPullRequest(threadId: string, pullRequest: PullRequestIdentity, force = false): Promise<PullRequestDetail> {
    const routed = await this.routed()
    if (!routed || !('pullRequests.view' in routed)) throw new NetError('upgrade_required', 'Update Mousse on this computer to see this from the phone.')
    const { host, nameWithOwner, number } = pullRequest
    const result = await routedRead(this.link, 'pullRequests.view', { threadId, host, nameWithOwner, number, ...(force ? { force: true } : {}) })
    return pullRequestDetail(result, 'pullRequests.view')
  }

  async diffStats(threadId: string): Promise<DiffStats | undefined> {
    const routed = await this.routed().catch(() => undefined)
    if (!routed || !('git.diffStats' in routed)) return undefined
    try {
      const result = await routedRead(this.link, 'git.diffStats', { threadId })
      const stats = isObject(result.stats) ? result.stats : undefined
      return stats ? { additions: count(stats.additions), deletions: count(stats.deletions), filesChanged: count(stats.filesChanged) } : undefined
    } catch {
      // The size is a detail of the pull request: without it the rest still shows.
      return undefined
    }
  }

  async browser(threadId: string): Promise<BrowserState> {
    const result = await routedRead(this.link, 'browser.view.get', { threadId })
    return browserStateOf(isObject(result.browser) ? result.browser : bad('browser.view.get'))
  }

  watchBrowser(threadId: string, need: BrowserNeed, listener: (live: LiveBrowser) => void): BrowserWatch {
    const open = this.link.openThreadView?.bind(this.link)
    return new ThreadBrowserWatch(threadId, need, listener, open)
  }

  async browserFocusChecks(): Promise<boolean> {
    const routed = await this.routed()
    const version = routed?.['browser.view.send']
    return typeof version === 'number' && version >= BROWSER_FOCUS_CHECKS_VERSION
  }

  async browserControl(): Promise<boolean> {
    const routed = await this.routed()
    return Boolean(routed && BROWSER_CONTROL_ROWS.every((row) => row in routed))
  }

  async holdBrowser(threadId: string, viewId: string, request: HoldRequest): Promise<{ hold?: BrowserHold; focus?: BrowserFocus }> {
    return holdAnswerOf(await routedRead(this.link, 'browser.view.hold', { threadId, viewId, request }))
  }

  readonly answersClosePrompts = true

  private access?: Promise<BrowserAccess>
  invalidateAccess(): void {
    this.access = undefined
  }

  browserAccess(): Promise<BrowserAccess> {
    if (this.access) return this.access
    const read = this.link.rpc('bridge.access.mine', {}).then(
      (mine) => (isObject(mine) && typeof mine.work === 'boolean' ? (mine.work ? 'use' : 'view') : 'unknown'),
      // No answer is not a refusal: asked again next time.
      () => { if (this.access === read) this.access = undefined; return 'unknown' as const },
    )
    this.access = read
    return read
  }

  async browserResume(): Promise<boolean> {
    const routed = await this.routed()
    return Boolean(routed && 'browser.view.resume' in routed)
  }

  async resumeBrowser(threadId: string, viewId: string, holdId: string, requestId: string): Promise<{ state: BrowserState }> {
    const result = await routedRead(this.link, 'browser.view.resume', { threadId, viewId, holdId, requestId })
    return { state: browserStateOf(isObject(result.browser) ? result.browser : bad('browser.view.resume')) }
  }

  async browserTabs(): Promise<boolean> {
    const routed = await this.routed()
    return Boolean(routed && BROWSER_TAB_ROW in routed)
  }

  async tabBrowser(threadId: string, viewId: string, request: BrowserTabRequest): Promise<BrowserTabAnswer> {
    return tabAnswerOf(await routedRead(this.link, BROWSER_TAB_ROW, { threadId, viewId, request }), BROWSER_TAB_ROW)
  }

  async sendBrowser(threadId: string, viewId: string, holdId: string, inputs: BrowserSent[]): Promise<{ acks: BrowserAck[]; lastSeq: number }> {
    return sendAnswerOf(await routedRead(this.link, 'browser.view.send', { threadId, viewId, holdId, inputs }))
  }
}

/** A tab operation's answer: the view after it (required), and a hold it gave this view. */
export function tabAnswerOf(result: Record<string, unknown>, method: string): BrowserTabAnswer {
  if (!isObject(result.browser)) bad(method)
  const state = browserStateOf(result.browser as Record<string, unknown>)
  const { hold } = holdAnswerOf(result)
  return { state, ...(hold ? { hold } : {}) }
}

/** A hold's answer (`browser.view.hold`, `bots.browser.hold`): the hold, and where the keyboard is as it begins. */
export function holdAnswerOf(result: Record<string, unknown>): { hold?: BrowserHold; focus?: BrowserFocus } {
  const hold = isObject(result.hold) && typeof result.hold.id === 'string' ? { id: result.hold.id, lastSeq: count(result.hold.lastSeq) } : undefined
  const focus = isObject(result.browser) ? focusOf(result.browser.focus) : undefined
  return { ...(hold ? { hold } : {}), ...(focus ? { focus } : {}) }
}

/** A send's answer (`browser.view.send`, `bots.browser.send`): each input's ack, and the last number the computer took. */
export function sendAnswerOf(result: Record<string, unknown>): { acks: BrowserAck[]; lastSeq: number } {
  const acks = list(result.acks, (ack): BrowserAck | undefined => (typeof ack.seq === 'number' && (ack.status === 'applied' || ack.status === 'duplicate' || ack.status === 'refused')
    ? { seq: ack.seq, status: ack.status, ...(text(ack.reason) ? { reason: ack.reason as string } : {}), ...(text(ack.text) ? { text: ack.text as string } : {}), ...(pickerOf(ack.picker) ? { picker: pickerOf(ack.picker)! } : {}), ...(focusOf(ack.focus) ? { focus: focusOf(ack.focus)! } : {}) }
    : undefined))
  return { acks, lastSeq: count(result.lastSeq) }
}

/** A tab as the computer lists it; undefined without its address. */
function browserTabOf(value: unknown): { url: string; title: string; pageKey?: string } | undefined {
  if (!isObject(value) || typeof value.url !== 'string') return undefined
  return { url: value.url, title: text(value.title) ?? '', ...(text(value.pageKey) ? { pageKey: value.pageKey as string } : {}) }
}

/** The tabs as the computer lists them, each with its id and address. */
function browserTabsOf(value: unknown): BrowserTab[] {
  return list(value, (entry) => (typeof entry.id === 'string' && typeof entry.url === 'string' ? { id: entry.id, url: entry.url, title: text(entry.title) ?? '' } : undefined))
}

/** What the browser's page ran into, in a plain line; undefined when it ran into nothing. */
function browserProblemOf(value: unknown): string | undefined {
  return isObject(value) ? problemLine(value) : undefined
}

/** The browser's state as the computer says it (`ThreadBrowserView`: a `browser.view.get` reply, or a watch's answer). */
export function browserStateOf(view: Record<string, unknown>): BrowserState {
  const tab = browserTabOf(view.tab)
  const problem = browserProblemOf(view.problem)
  return {
    open: view.open === true,
    control: view.control === 'owner' ? 'owner' : 'bot',
    ...(tab ? { tab } : {}),
    ...(text(view.tabId) ? { tabId: view.tabId as string } : {}),
    tabs: browserTabsOf(view.tabs),
    loading: view.loading === true,
    ...(text(view.asks) ? { asks: view.asks as string } : {}),
    ...(hostAsksOf(view.hostAsks) ? { hostAsks: hostAsksOf(view.hostAsks)! } : {}),
    ...(askRefOf(view.ask) ? { ask: askRefOf(view.ask)! } : {}),
    ...(revisionOf(view.tabRevision) !== undefined ? { tabRevision: revisionOf(view.tabRevision)! } : {}),
    ...(text(view.stalled) ? { stalled: view.stalled as string } : {}),
    ...(problem ? { problem } : {}),
    ...(view.behind === true ? { behind: true } : {}),
    windowed: view.windowed === true,
    ...(holderOf(view.holder) ? { holder: holderOf(view.holder)! } : {}),
    ...(dialogOf(view.dialog) ? { dialog: dialogOf(view.dialog)! } : {}),
    ...(focusOf(view.focus) ? { focus: focusOf(view.focus)! } : {}),
    ...(chooserOf(view.chooser) ? { chooser: chooserOf(view.chooser)! } : {}),
    ...(tabOperationsOf(view.tabOperations) ? { tabOperations: tabOperationsOf(view.tabOperations)! } : {}),
    ...(closePromptOf(view.closePrompt) ? { closePrompt: closePromptOf(view.closePrompt)! } : {}),
  }
}

/** A close that did not finish, as the computer says it; undefined when it is not one. */
function closePromptOf(value: unknown): BrowserClosePrompt | undefined {
  if (!isObject(value) || typeof value.tabId !== 'string') return undefined
  const reason = value.reason
  if (reason !== 'beforeunload' && reason !== 'stalled' && reason !== 'cancelled') return undefined
  return { tabId: value.tabId, reason, ...(typeof value.promptId === 'string' && value.promptId ? { promptId: value.promptId } : {}) }
}

/** The tab operations a computer names, known ones only; undefined when it names none (an older computer). */
function tabOperationsOf(value: unknown): BrowserTabOp[] | undefined {
  if (!Array.isArray(value)) return undefined
  return BROWSER_TAB_OPS.filter((op) => value.includes(op))
}

/** A page's request for files as the computer says it; undefined when it is not one. */
function chooserOf(value: unknown): BrowserState['chooser'] {
  if (!isObject(value)) return undefined
  return { multiple: value.multiple === true, ...(text(value.site) ? { site: value.site as string } : {}) }
}

/** A page's dialog as the computer says it; undefined when it is not one. */
function dialogOf(value: unknown): BrowserDialog | undefined {
  if (!isObject(value) || typeof value.message !== 'string') return undefined
  const type = value.type
  if (type !== 'alert' && type !== 'confirm' && type !== 'prompt' && type !== 'beforeunload') return undefined
  return { type, message: value.message, ...(typeof value.defaultPrompt === 'string' ? { defaultPrompt: value.defaultPrompt } : {}) }
}

/** A focus report as the computer says it; undefined when it is not one. */
export function focusOf(value: unknown): BrowserFocus | undefined {
  if (!isObject(value) || typeof value.generation !== 'number' || !Number.isFinite(value.generation)) return undefined
  const kind = value.kind
  if (kind !== 'text' && kind !== 'password' && kind !== 'textarea' && kind !== 'contenteditable' && kind !== 'none') return undefined
  return { kind, generation: value.generation }
}

/** A dropdown's list on an ack; undefined without options. */
function pickerOf(value: unknown): BrowserSelectPicker | undefined {
  if (!isObject(value) || !Array.isArray(value.options)) return undefined
  const options = list(value.options, (option) => (typeof option.index === 'number' && typeof option.label === 'string'
    ? { index: option.index, label: option.label, ...(typeof option.group === 'string' ? { group: option.group } : {}), ...(option.disabled === true ? { disabled: true as const } : {}) }
    : undefined))
  return options.length ? { options, selected: typeof value.selected === 'number' ? value.selected : -1 } : undefined
}

const holderOf = (value: unknown): BrowserState['holder'] =>
  value === 'bot' || value === 'this-view' || value === 'another-view' ? value : undefined

/** Ends of a watch that say the computer's Mousse has no live views for phones. */
const OUTDATED = new Set(['not_supported', 'bad_request', 'incompatible_peer', 'unsupported_version', 'upgrade_required'])
/** How long a lost watch waits before it is opened again, first; it doubles up to the renewal interval. */
const WATCH_RETRY_MS = 1_000

export type OpenThreadView = (threadId: string, watchId: string, handlers: ThreadViewHandlers) => ThreadViewStream

const clampNeed = (need: BrowserNeed): BrowserNeed => ({
  width: Math.max(1, Math.min(BROWSER_VIEW_MAX_WIDTH, Math.round(need.width))),
  fps: Math.max(1, Math.round(need.fps)),
  ...(need.page ? { page: { ...need.page } } : {}),
})
const sameNeed = (a: BrowserNeed, b: BrowserNeed): boolean => a.width === b.width && a.fps === b.fps && samePageSize(a.page, b.page)
/** A view's id, as the computer takes one (`[A-Za-z0-9_-]{1,64}`). */
/** The page key of a state whose own key is not known yet (`ThreadBrowserWatch.checked`): no picture names it. */
const UNCONFIRMED = '\u0000unconfirmed:'
/**
 * What an update says of one page (of the tab the stream is on), not of the whole browser: as the desktop's view reads
 * it (`watchedBrowserStore.ts` PAGE_FIELDS). Tabs, holds, offers and stalls are the browser's and always apply.
 */
const PAGE_FIELDS = ['dialog', 'chooser', 'focus', 'loading', 'problem', 'behind', 'tab', 'ask', 'asks'] as const
/** What the view keeps of one page (its address too): a late answer leaves it as the stream said it. */
const PAGE_STATE = PAGE_FIELDS

/** An update without what it says of one page (set or cleared). */
function withoutTabBound(event: Record<string, unknown>): Record<string, unknown> {
  if (!PAGE_FIELDS.some((key) => key in event)) return event
  const rest = { ...event }
  // An ask names its own tab (`ask.tabId`): it is never another page's news, and its reason goes with it. It is shown
  // only on its page (`ask.tabId` is the shown tab), and goes with a close or `ask: null`.
  const named = askRefOf(event.ask) !== undefined || event.ask === null
  for (const key of PAGE_FIELDS) if (!(named && (key === 'ask' || key === 'asks'))) delete rest[key]
  return rest
}

/** The page keys remembered per tab, and in all (`ThreadBrowserWatch.remember`). */
const PAGE_KEYS_PER_TAB = 4
const PAGE_KEYS_MAX = 256
const newViewId = (): string => `v${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`

/** The state after one update of the browser, as the desktop's viewer applies it (`watchedBrowserStore.ts`). */
function updatedState(state: BrowserState, event: Record<string, unknown>): BrowserState {
  const next: BrowserState = { ...state }
  if (event.control === 'bot' || event.control === 'owner') next.control = event.control
  const tab = browserTabOf(event.tab)
  if (tab) next.tab = tab
  if (typeof event.tabId === 'string') next.tabId = event.tabId
  if (Array.isArray(event.tabs)) next.tabs = browserTabsOf(event.tabs)
  if (event.loading === true || event.loading === false) next.loading = event.loading
  if (event.problem === null) delete next.problem
  else {
    const problem = browserProblemOf(event.problem)
    if (problem) next.problem = problem
  }
  if (event.behind === true) next.behind = true
  else if (event.behind === false) delete next.behind
  if (typeof event.stalled === 'string') next.stalled = event.stalled
  // Asks: a list replaces the open ones (`[]`: none); `null` clears the shown page's ask and its reason.
  if (Array.isArray(event.tabs) && revisionOf(event.tabRevision) !== undefined) next.tabRevision = revisionOf(event.tabRevision)!
  const hostAsks = hostAsksOf(event.hostAsks)
  if (hostAsks) next.hostAsks = hostAsks
  // An ask is of a page still open: one of a page no longer listed went with it.
  if (next.hostAsks && Array.isArray(event.tabs)) next.hostAsks = next.hostAsks.filter((ask) => next.tabs.some((tab) => tab.id === ask.tabId))
  if (event.ask === null) delete next.ask
  else if (askRefOf(event.ask)) next.ask = askRefOf(event.ask)!
  if (event.asks === null) delete next.asks
  else if (typeof event.asks === 'string') next.asks = event.asks
  if (event.live === true) delete next.stalled
  if (focusOf(event.focus)) next.focus = focusOf(event.focus)!
  // Another tab followed: its focus is not known until the computer says it.
  else if (typeof event.tabId === 'string' && event.tabId !== state.tabId) delete next.focus
  if (event.chooser === null) delete next.chooser
  else if (chooserOf(event.chooser)) next.chooser = chooserOf(event.chooser)!
  if (event.dialog === null) delete next.dialog
  // Sent only when it changes: anything sent is a new opening, even with the same text as the one before.
  else if (dialogOf(event.dialog)) next.dialog = numberedDialog(undefined, dialogOf(event.dialog)!)
  const holder = holderOf(event.holder)
  if (holder) next.holder = holder
  const operations = tabOperationsOf(event.tabOperations)
  if (operations) next.tabOperations = operations
  // A computer with shared pages lists no tab any more: its last tab closed, so nothing is open (the next answer says so
  // too). Older computers' browsers keep their own word for it.
  if (Array.isArray(event.tabs) && next.tabs.length === 0 && next.tabOperations !== undefined) {
    next.open = false
    delete next.tab
    delete next.tabId
  }
  if (event.closePrompt === null) delete next.closePrompt
  else if (closePromptOf(event.closePrompt)) next.closePrompt = closePromptOf(event.closePrompt)!
  return next
}

/**
 * The Browser panel's live watch of a thread agent's browser: one view stream (`ThreadViewStream`), its watch renewed
 * every `THREAD_VIEW_RENEW_MS` as the desktop renews its own, and opened again after a lost stream. Each renewal's answer
 * is the browser's whole state; updates in between change parts of it, and pictures come with them. A computer that
 * refuses the watch for its version, or a link with no view streams, leaves the panel to read the state instead.
 */
export class ThreadBrowserWatch implements BrowserWatch {
  private readonly watchId = `w${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`
  /** Stays the same for this screen's whole watch, across renewals and streams opened again. */
  readonly viewId = newViewId()
  private stream?: ThreadViewStream
  private current: LiveBrowser = { live: false }
  private need: BrowserNeed
  private renewTimer?: ReturnType<typeof setTimeout>
  private retryTimer?: ReturnType<typeof setTimeout>
  private retryMs = WATCH_RETRY_MS
  private stopped = false

  constructor(
    private readonly threadId: string,
    need: BrowserNeed,
    private readonly listener: (live: LiveBrowser) => void,
    private readonly open: OpenThreadView | undefined,
  ) {
    this.need = clampNeed(need)
    if (open) this.start()
    else queueMicrotask(() => this.set({ live: false, unsupported: BROWSER_LIVE_ELSEWHERE }))
  }

  resize(need: BrowserNeed): void {
    const next = clampNeed(need)
    // A page size alone changing is a change too: the page is laid out again.
    if (sameNeed(next, this.need)) return
    this.need = next
    if (this.stream && this.current.state) void this.renew()
  }

  mark(): number {
    return ++this.clock
  }

  adopt(state: BrowserState, sentAt?: number): void {
    if (this.stopped || !this.current.state) return
    const shown = this.current.state
    // A computer that numbers its tab lists (`tabRevision`) settles which list is newer; the guesses below are for one
    // that does not.
    if (state.tabRevision !== undefined) {
      if (this.tabRev !== undefined && state.tabRevision < this.tabRev) {
        // An older list: the tabs, the shown one and its page stay as the newer list left them; who holds it is the reply's.
        this.set({ ...this.current, state: { ...shown, ...(state.holder ? { holder: state.holder } : {}), control: state.control } })
        return
      }
      this.tabRev = state.tabRevision
      this.awaitListing.clear()
      this.closedNow = state.tabOperations !== undefined && state.tabs.length === 0
      if (this.closedNow) {
        const next: LiveBrowser = { ...this.current, state: { ...state } }
        this.closeAll(next)
        this.set(next)
        return
      }
    } else if (state.tabOperations !== undefined && state.tabs.length === 0) {
      // A last close answered after a tab this call never knew opened (a reopen elsewhere, a New): the newer page stays.
      // The same tabs retitled or renamed meanwhile are no newer page: the close stands.
      if (shown.tabs.some((tab) => (this.firstSeen.get(tab.id) ?? 0) > (sentAt ?? 0))) {
        this.set({ ...this.current, state: { ...shown, ...(state.holder ? { holder: state.holder } : {}), control: state.control } })
        return
      }
      const next: LiveBrowser = { ...this.current, state: { ...state } }
      this.closeAll(next)
      this.set(next)
      return
    }
    // Tabs this answer lists that the stream has not listed yet (a New): until it does, its older lists close nothing.
    if (state.tabRevision === undefined && state.tabOperations !== undefined && state.tabs.length > 0) {
      const known = new Set(shown.tabs.map((tab) => tab.id))
      for (const tab of state.tabs) if (!known.has(tab.id)) this.awaitListing.add(tab.id)
      // Answers to watches sent until now may be older than this: they do not remove these tabs.
      if (this.awaitListing.size) this.awaitUntilWatch = this.watchesSent
      this.closedNow = false
      this.seen(state.tabs.map((tab) => tab.id))
    }
    // The stream already named this tab and said more of its page after the call went (its document, picture, dialog):
    // the answer, older than that, keeps the page as the stream left it and takes only what is the browser's. An answer
    // without a mark counts as sent before anything the stream said (the stream is the newer word on the page).
    const reached = state.tabId !== undefined && this.streamTab === state.tabId && this.pageAt > (sentAt ?? 0) && shown.tabId === state.tabId
    if (reached) {
      const merged: BrowserState = { ...state }
      for (const key of PAGE_STATE) {
        if (shown[key] !== undefined) (merged as unknown as Record<string, unknown>)[key] = shown[key]
        else delete (merged as unknown as Record<string, unknown>)[key]
      }
      // The stream is on this tab: nothing is chosen ahead of it.
      if (this.chosen?.tabId === state.tabId) this.chosen = undefined
      this.set({ ...this.current, state: merged })
      return
    }
    const before = shown.dialog
    const next = this.checked(state.dialog ? { ...state, dialog: numberedDialog(before, state.dialog) } : state)
    // Another tab shown: the picture on screen is of the tab before, so it takes no input until a new one comes.
    const switched = next.tabId !== shown.tabId
    // The person's choice stands over what the stream sent before the computer made it (`honoured`), until the computer
    // names this tab itself or answers a watch asked after it (the next renewal at the latest).
    // An answer that keeps the same tab (Close of another, Show of the shown one) chooses nothing new: the stream's
    // events for this tab go on applying as they come.
    if (switched) this.chosen = next.tabId !== undefined ? { tabId: next.tabId, after: this.watchesSent } : undefined
    this.set({ ...this.current, state: next, ...(switched && this.current.picture ? { stale: true } : {}) })
  }

  /** Tabs closed for good, and their pages' keys: what they still send late is dropped. Cleared with the stream. */
  private readonly dead = { tabs: new Set<string>(), keys: new Set<string>() }
  /** The last tab closed and nothing is listed again yet. */
  private closedNow = false
  /** Tabs a newer answer listed that the stream has not listed yet. */
  private readonly awaitListing = new Set<string>()
  /** The newest tab list revision taken (`tabRevision`); undefined from a computer that does not number them. */
  private tabRev?: number
  /** Answers to watches numbered up to this are older than the tabs `awaitListing` waits for. */
  private awaitUntilWatch = 0
  /** The watches sent on this stream and not answered yet, in order (the stream answers them in that order). */
  private readonly unanswered: number[] = []
  /** When each tab was first seen (listed, named or answered): a reply older than that knew nothing of it. */
  private readonly firstSeen = new Map<string, number>()

  private seen(ids: Iterable<string>): void {
    for (const id of ids) if (!this.firstSeen.has(id)) this.firstSeen.set(id, ++this.clock)
    while (this.firstSeen.size > 256) this.firstSeen.delete(this.firstSeen.keys().next().value as string)
  }

  /** The last tab closed: the browser shows closed, with no tab, picture, page news, prompt or choice left of it. */
  private closeAll(next: LiveBrowser): void {
    const before = this.current.state
    for (const tab of before?.tabs ?? []) this.dead.tabs.add(tab.id)
    if (before?.tabId) this.dead.tabs.add(before.tabId)
    for (const [key, owner] of this.pageTabs) if (this.dead.tabs.has(owner)) this.dead.keys.add(key)
    if (this.current.picture?.pageKey) this.dead.keys.add(this.current.picture.pageKey)
    // Bounded: only the newest few hundred are kept.
    for (const set of [this.dead.tabs, this.dead.keys]) while (set.size > 256) set.delete(set.values().next().value as string)
    this.closedNow = true
    this.chosen = undefined
    this.awaitListing.clear()
    if (next.state) {
      const { tab: _tab, tabId: _tabId, closePrompt: _prompt, ...rest } = next.state
      const cleared = { ...rest, open: false, loading: false, tabs: [], ...(rest.hostAsks ? { hostAsks: [] } : {}) } as BrowserState
      for (const key of PAGE_STATE) delete (cleared as unknown as Record<string, unknown>)[key]
      next.state = cleared
    }
    delete next.picture
    delete next.stale
  }

  /** A count the stream's page news and tab calls are numbered by (`mark`). */
  private clock = 0
  /** The tab the ordered stream last named, and when it last said something of a page. */
  private streamTab?: string
  private pageAt = 0

  /** The tab this view chose last (a tab operation's answer), and the watches asked before it. */
  private chosen?: { tabId: string; after: number }
  /** How many watches this stream was asked; an answer to one asked after a choice is the computer's word after it. */
  private watchesSent = 0
  /** The newest watch answer as the computer sent it, applied whole once the choice it was held back for is over. */
  private lastAnswer?: BrowserState

  /**
   * The state with the person's choice kept: while it stands, a tab the stream names other than the chosen one is from
   * before the computer made the choice, so the chosen tab stays shown (the rest of the state still applies). The
   * computer naming the chosen tab itself ends the wait.
   */
  private honoured(state: BrowserState, named: string | undefined): BrowserState {
    const chosen = this.chosen
    // Only a tab the computer names now is evidence: a partial update (loading, live, a picture) names none.
    if (!chosen || named === undefined) return state
    if (named === chosen.tabId) {
      this.chosen = undefined
      return state
    }
    // Named for another tab: what belongs to one tab (its dialog, file picker, focus) is that tab's, never the chosen one's.
    const shown = this.current.state
    const { tab: _tab, tabId: _tabId, focus: _focus, dialog: _dialog, chooser: _chooser, ...rest } = state
    return {
      ...rest,
      ...(shown?.tab ? { tab: shown.tab } : {}),
      ...(shown?.tabId ? { tabId: shown.tabId } : {}),
      ...(shown?.dialog ? { dialog: shown.dialog } : {}),
      ...(shown?.chooser ? { chooser: shown.chooser } : {}),
      ...(shown?.focus ? { focus: shown.focus } : {}),
    }
  }

  /** Which tab each page key was seen with: a key the computer names for another tab is not this tab's page. */
  private readonly pageTabs = new Map<string, string>()

  /** Remembers `key` as `tabId`'s, keeping the few newest keys of each listed tab only. */
  private remember(key: string, tabId: string, tabs: BrowserTab[]): void {
    this.pageTabs.delete(key)
    this.pageTabs.set(key, tabId)
    const listed = new Set(tabs.map((tab) => tab.id))
    const perTab = new Map<string, number>()
    // Newest first: a tab's older pages, a closed tab's, and anything past the cap are forgotten.
    for (const [known, owner] of [...this.pageTabs].reverse()) {
      const count = (perTab.get(owner) ?? 0) + 1
      perTab.set(owner, count)
      const gone = listed.size > 0 && !listed.has(owner) && owner !== tabId
      if (gone || count > PAGE_KEYS_PER_TAB) this.pageTabs.delete(known)
    }
    while (this.pageTabs.size > PAGE_KEYS_MAX) this.pageTabs.delete(this.pageTabs.keys().next().value as string)
  }

  /**
   * The state with a page key that belongs to it: one the computer names for a tab it named with another tab before (an
   * answer that selects B with A's key) is replaced by a key no picture has, so A's picture is never shown, or aimed
   * at, as B's. B's own first picture confirms its key (`heard`).
   */
  private checked(state: BrowserState): BrowserState {
    const key = state.tab?.pageKey
    const tabId = state.tabId
    if (!key || !tabId || !state.tab) return state
    if (key.startsWith(UNCONFIRMED)) return state
    const owner = this.pageTabs.get(key)
    if (owner !== undefined && owner !== tabId) return { ...state, tab: { ...state.tab, pageKey: `${UNCONFIRMED}${tabId}` } }
    this.remember(key, tabId, state.tabs)
    return state
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    clearTimeout(this.renewTimer)
    clearTimeout(this.retryTimer)
    const stream = this.stream
    this.stream = undefined
    stream?.close()
  }

  private start(): void {
    if (this.stopped || !this.open) return
    let stream: ThreadViewStream | undefined
    try {
      stream = this.open(this.threadId, this.watchId, {
        answer: (browser) => {
          if (stream && this.stream === stream) this.answered(browser)
        },
        update: (event, picture) => {
          if (stream && this.stream === stream) this.heard(event, picture)
        },
        ended: (error) => {
          if (stream && this.stream === stream) this.lost(error)
        },
      })
    } catch (error) {
      this.lost(error)
      return
    }
    this.stream = stream
    void this.renew()
  }

  private async renew(): Promise<void> {
    clearTimeout(this.renewTimer)
    const stream = this.stream
    if (!stream || this.stopped) return
    const asked = ++this.watchesSent
    this.unanswered.push(asked)
    try {
      // The answer itself is heard on the stream (`answered`), in order with the updates around it.
      await stream.watch({ ...this.need, viewId: this.viewId })
    } catch (error) {
      if (this.stream === stream) this.lost(error)
      return
    }
    if (this.stream !== stream || this.stopped) return
    // Answered after the person's choice: the computer's word now stands, whichever tab it names.
    if (this.chosen && asked > this.chosen.after) {
      this.chosen = undefined
      const answer = this.lastAnswer
      if (answer && this.current.state && answer.tabId !== this.current.state.tabId) this.set({ ...this.current, state: this.checked(answer), ...(this.current.picture ? { stale: true } : {}) })
    }
    // One renewal at a time, whichever watch (a resize's, the last renewal's) answered last.
    clearTimeout(this.renewTimer)
    this.renewTimer = setTimeout(() => void this.renew(), THREAD_VIEW_RENEW_MS)
  }

  /**
   * A watch's answer, heard where it is on the stream. The computer makes each answer as it reads the watch and sends it
   * at once: it is newer than every update before it, so it replaces what they changed (only their picture stays: an
   * answer carries none), and every update after it applies on top.
   */
  private answered(browser: Record<string, unknown>): void {
    this.retryMs = WATCH_RETRY_MS
    const fresh = browserStateOf(browser)
    // A dialog still open across an answer (the watch renewed) is the same opening: it keeps its number.
    const before = this.current.state?.dialog
    const whole = fresh.dialog ? { ...fresh, dialog: numberedDialog(before, fresh.dialog) } : fresh
    this.lastAnswer = whole
    const ordinal = this.unanswered.shift()
    const { error: _error, ...rest } = this.current
    const shown = this.current.state
    // An answer to a watch sent before a reply opened tabs it does not list: older than that reply. It keeps those tabs,
    // the shown one and its page; the rest of it stands. Any other answer is the computer's whole word on the tabs.
    // With numbered lists (`tabRevision`) the number alone says so; without, the watch's order and the tabs it knew do.
    const older = shown !== undefined && (whole.tabRevision !== undefined
      ? this.tabRev !== undefined && whole.tabRevision < this.tabRev
      : this.awaitListing.size > 0 && ordinal !== undefined && ordinal <= this.awaitUntilWatch
        && [...this.awaitListing].some((id) => !whole.tabs.some((tab) => tab.id === id)))
    if (older) {
      const kept: BrowserState = { ...whole, open: shown.open, tabs: shown.tabs }
      for (const key of ['tab', 'tabId', ...PAGE_STATE] as const) {
        if (shown[key] !== undefined) (kept as unknown as Record<string, unknown>)[key] = shown[key]
        else delete (kept as unknown as Record<string, unknown>)[key]
      }
      this.set({ ...rest, state: kept, live: kept.open && !kept.windowed && !kept.stalled, connected: true })
      return
    }
    this.lastAnswer = whole
    if (whole.tabId !== undefined) this.streamTab = whole.tabId
    if (whole.tabRevision !== undefined) this.tabRev = whole.tabRevision
    this.awaitListing.clear()
    this.seen(whole.tabs.map((tab) => tab.id))
    const state = this.checked(this.honoured(whole, whole.tabId))
    const next: LiveBrowser = { ...rest, state, live: state.open && !state.windowed && !state.stalled, connected: true }
    // A closed answer (no tab) from a computer with shared pages: what was shown of the closed pages goes too.
    if (whole.tabOperations !== undefined && whole.tabs.length === 0) {
      if (shown && (shown.tabs.length || this.current.picture)) this.closeAll(next)
      this.closedNow = true
    } else if (whole.tabOperations !== undefined) this.closedNow = false
    this.set(next)
  }

  private heard(event: Record<string, unknown>, picture?: ThreadViewPicture): void {
    const state = this.current.state
    // A numbered tab list (`tabRevision`) older than the one shown never replaces it; a newer one is the computer's word.
    const revision = Array.isArray(event.tabs) ? revisionOf(event.tabRevision) : undefined
    if (revision !== undefined) {
      if (this.tabRev !== undefined && revision < this.tabRev) {
        const { tabs: _older, tabRevision: _number, ...rest } = event
        event = rest
      } else {
        this.tabRev = revision
        this.awaitListing.clear()
      }
    }
    const listed = Array.isArray(event.tabs) ? (event.tabs as unknown[]) : undefined
    // What a tab closed for good still sends, late (its name, page news, a picture of its page), is not applied.
    if (typeof event.tabId === 'string' && this.dead.tabs.has(event.tabId)) {
      const { tabId: _late, ...rest } = withoutTabBound(event)
      event = rest
    }
    if (picture?.pageKey && this.dead.keys.has(picture.pageKey)) picture = undefined
    // A list sent before the close still names closed tabs: they are not listed again (and do not open the browser).
    if (listed && this.dead.tabs.size) {
      const alive = listed.filter((entry) => !(isObject(entry) && typeof entry.id === 'string' && this.dead.tabs.has(entry.id)))
      if (alive.length !== listed.length) event = { ...event, tabs: alive }
      if (alive.length === 0 && listed.length > 0) {
        const { tabs: _stale, ...rest } = event
        event = rest
      }
    }
    // The stream naming a tab a newer answer opened is past that answer: its lists are current from here.
    if (typeof event.tabId === 'string' && this.awaitListing.has(event.tabId)) this.awaitListing.clear()
    // A stream list that lacks tabs a newer answer opened (New) is from before it: it closes nothing.
    if (listed && this.awaitListing.size) {
      const ids = new Set(browserTabsOf(listed).map((tab) => tab.id))
      if ([...this.awaitListing].every((id) => ids.has(id))) this.awaitListing.clear()
      else {
        const { tabs: _older, ...rest } = event
        event = rest
      }
    }
    const reopened = Array.isArray(event.tabs) && (event.tabs as unknown[]).length > 0
    if (reopened) this.closedNow = false
    // Closed, and nothing listed anew: a picture is of the page that closed.
    if (this.closedNow && picture) picture = undefined
    const named = typeof event.tabId === 'string' ? event.tabId : undefined
    if (named !== undefined) this.streamTab = named
    if (named !== undefined || picture || PAGE_FIELDS.some((key) => event[key] !== undefined)) this.pageAt = ++this.clock
    if (Array.isArray(event.tabs)) this.seen(browserTabsOf(event.tabs).map((tab) => tab.id))
    if (named !== undefined) this.seen([named])
    // Until the stream names the tab this view chose, what it says of one page (a dialog, a file picker, focus, loading,
    // a problem, the address, or their clearing) is of the tab the stream is still on: never applied to the chosen tab. The stream names the chosen tab once the
    // computer made the choice, and a renewal answers whole (the chosen tab's own dialog included) at the latest.
    const unattributed = this.chosen !== undefined && named !== this.chosen.tabId
    const applied = unattributed ? withoutTabBound(event) : event
    const next: LiveBrowser = { ...this.current, ...(state ? { state: this.checked(this.honoured(updatedState(state, applied), named)) } : {}) }
    // The shown tab's key was not known (`checked`): its first picture under a key no other tab has is its page.
    const unconfirmed = next.state?.tab?.pageKey?.startsWith(UNCONFIRMED)
    if (picture?.pageKey && unconfirmed && next.state?.tab && next.state.tabId) {
      const owner = this.pageTabs.get(picture.pageKey)
      if (owner === undefined || owner === next.state.tabId) {
        this.remember(picture.pageKey, next.state.tabId, next.state.tabs)
        next.state = { ...next.state, tab: { ...next.state.tab, pageKey: picture.pageKey } }
      }
    }
    // A picture is of an open browser, and one shown here (not in a window on the computer): an agent that opened its
    // browser after the panel did shows it at once, not at the next answer.
    if (picture && next.state) next.state = { ...next.state, open: true, windowed: false }
    // Tabs listed again after a last close: the browser is open again (its tab and picture follow).
    if (reopened && next.state && !next.state.open && next.state.tabOperations !== undefined) next.state = { ...next.state, open: true }
    // The last tab closed (the computer lists none): everything of the closed pages goes.
    if (next.state && Array.isArray(event.tabs) && next.state.tabs.length === 0 && next.state.tabOperations !== undefined) {
      this.closeAll(next)
      this.set(next)
      return
    }
    if (picture) {
      // The page it shows: the computer's key for it, else the page shown now (its update names the page when it changed).
      const shown = pageIdentity(next.state ?? { ...(browserTabOf(event.tab) ? { tab: browserTabOf(event.tab)! } : {}), ...(text(event.tabId) ? { tabId: event.tabId as string } : {}) })
      const page = picture.pageKey ?? shown
      const kept = this.current.picture
      // A late picture of the page before never replaces a current one of the page shown now, as on the desktop.
      // So is a picture of a page known to be another tab's (a frame that left before this view's Show was made).
      const owner = picture.pageKey ? this.pageTabs.get(picture.pageKey) : undefined
      const otherTab = owner !== undefined && next.state?.tabId !== undefined && owner !== next.state.tabId
      const late = otherTab || (page !== shown && kept !== undefined && !this.current.stale && kept.pageKey === shown)
      if (!late) {
        // One record: the picture with its number, page, stillness and the page's size it shows.
        next.picture = {
          bytes: picture.bytes,
          type: picture.type,
          width: picture.width,
          height: picture.height,
          at: picture.at,
          pageKey: page,
          ...(picture.id !== undefined ? { id: picture.id } : {}),
          ...(picture.sharp ? { sharp: true } : {}),
          ...(picture.viewport ? { viewport: { ...picture.viewport } } : {}),
        }
        delete next.stale
      }
    }
    // Only the computer's word, or a new picture, changes whether pictures can arrive.
    if (typeof event.holdEnded === 'string') next.holdEnded = { reason: event.holdEnded, count: (this.current.holdEnded?.count ?? 0) + 1 }
    if (typeof event.stalled === 'string') next.live = false
    else if (event.live === true || picture) next.live = true
    this.set(next)
  }

  /** The stream ended or its watch failed: a refusal ends the live view; anything else opens it again after a while. */
  private lost(error: unknown): void {
    const stream = this.stream
    this.stream = undefined
    stream?.close()
    clearTimeout(this.renewTimer)
    if (this.stopped) return
    // Where the keyboard was is not known any more: only the next answer says it again.
    if (this.current.state?.focus) {
      const { focus: _focus, ...state } = this.current.state
      this.current = { ...this.current, state }
    }
    // What this stream said is over: the next answer is the computer's word, whole.
    this.chosen = undefined
    this.streamTab = undefined
    this.pageAt = 0
    this.dead.tabs.clear()
    this.dead.keys.clear()
    this.closedNow = false
    this.awaitListing.clear()
    this.unanswered.length = 0
    this.firstSeen.clear()
    this.tabRev = undefined
    this.lastAnswer = undefined
    this.pageTabs.clear()
    // Every loss, a refusal too, is told: control held through it is gone.
    const lost = (this.current.lost ?? 0) + 1
    const { connected: _connected, ...kept } = this.current
    this.current = kept
    const code = error instanceof NetError ? error.code : undefined
    // Refused for good: the page and its picture are not this phone's to see any more, so none of it stays.
    if (code && OUTDATED.has(code)) return this.set({ lost, live: false, unsupported: BROWSER_LIVE_OUTDATED })
    // A thread this computer does not share with its devices (one it shows from another computer) has no view here.
    if (code === 'stream_unknown') return this.set({ lost, live: false, unsupported: BROWSER_LIVE_ELSEWHERE })
    if ((code && THREAD_VIEW_REFUSALS.has(code)) || panelRefusal(error))
      return this.set({ lost, live: false, unsupported: panelMessage(error, BROWSER_LIVE_ELSEWHERE) })
    // The picture stays, as what the page was: it is current again only once a next stream sends one.
    const stale = this.current.picture ? { stale: true } : {}
    this.set({
      ...this.current,
      live: false,
      lost,
      ...stale,
      ...(this.current.state ? {} : { error: panelMessage(error, 'Couldn’t watch the thread’s browser.') }),
    })
    this.retryTimer = setTimeout(() => this.start(), this.retryMs)
    this.retryMs = Math.min(THREAD_VIEW_RENEW_MS, this.retryMs * 2)
  }

  private set(next: LiveBrowser): void {
    if (this.stopped) return
    this.current = next
    this.listener(next)
  }
}
