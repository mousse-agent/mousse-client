// A browser of the computer (a thread agent's or a bot's), watched and used from the phone over the same five calls and
// one live view as another computer's (mousse `src/shared/browserView.ts`): each names whose browser it is by its thread
// or its bot, and nothing else differs. The computer says who may use it, what its tabs take and who holds it.
import { NetError } from '../net/errors'
import { THREAD_VIEW_REFUSALS, THREAD_VIEW_RENEW_MS, type ThreadViewHandlers, type ThreadViewPicture, type ThreadViewStream } from '../net/engine/threadView'
import type { SessionLink } from '../net/session'
import type { BrowserAck, BrowserFocus, BrowserSent } from './browserInput'
import type { BrowserHold, HoldRequest } from './browserControl'
import { bad, isObject, panelMessage, panelRefusal } from './threadPanels'

export interface BrowserTab { id: string; url: string; title: string }

/** An agent's open ask for a person on one page. */
export interface BrowserHostAsk { tabId: string; requestId: string; reason: string }

export type BrowserTabOp = 'show' | 'new' | 'close'
export type BrowserTabRequest =
  | { op: 'show'; tabId: string }
  | { op: 'new'; url?: string }
  | { op: 'close'; tabId: string }

/** The browser as the computer tells it to one view (`BrowserViewState`). */
export interface BrowserState {
  open: boolean
  /** Who has it, as this view sees it. */
  holder: 'bot' | 'this-view' | 'another-view'
  /** Whether this phone may use it, or only watch. */
  canUse: boolean
  /** The followed tab; `pageKey` names its page (the tab and navigation), as the computer's pictures name theirs. */
  tab?: { url: string; title: string; pageKey: string }
  tabId?: string
  tabs: BrowserTab[]
  /** The tab operations it takes, each with this view's own selection. */
  tabOperations: BrowserTabOp[]
  loading: boolean
  /** The field that has the keyboard in the followed tab, told to the view that holds it. */
  focus?: BrowserFocus
  /** The open ask on the page this view shows, which its Resume names (told only to a view that may use the page). */
  ask?: { tabId: string; requestId: string }
  /** Every open ask for a person, oldest first, whichever page it is on. */
  hostAsks: BrowserHostAsk[]
  /** Why its pictures cannot reach a view now. */
  stalled?: string
}

/** A call's answer: the view after it, and the hold this view has then. */
export interface BrowserAnswer {
  state: BrowserState
  hold?: BrowserHold
}

/** The words of the agent's open ask on the page shown. */
export const shownAsk = (state: BrowserState | undefined): string | undefined =>
  state?.hostAsks.find((ask) => ask.tabId === state.tabId)?.reason

/** The tab operations this phone may ask: all the browser takes, or only which tab it looks at where it may only watch. */
export const offeredTabOps = (state: BrowserState | undefined): ReadonlySet<BrowserTabOp> =>
  new Set(state?.tabOperations.filter((op) => state.canUse || op === 'show'))

/** The page's size the Browser screen asks for: its CSS pixels and the screen's pixel ratio. */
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

/** The desktop's bounds on a page size. */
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
export type BrowserPicture = ThreadViewPicture

/** Input may be aimed at this picture: it is current, and its number and the page's size it shows are known. */
export function pictureTakesInput(picture: BrowserPicture | undefined, stale: boolean): boolean {
  return Boolean(picture && !stale && picture.id !== undefined && picture.viewport)
}

/**
 * The picture shows another page than the state does (the agent went on, and the new page's picture has not come yet):
 * the panel waits for the new one at the last one's shape. Unknown without a tab.
 */
export function showsOtherPage(state: BrowserState, picture: BrowserPicture): boolean {
  return picture.pageKey !== undefined && state.tab !== undefined && picture.pageKey !== state.tab.pageKey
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
  /** Why there is no live view: the computer refused it. */
  unsupported?: string
  /** Why the first watch failed; it is tried again. */
  error?: string
  /** How many times this watch's stream was lost: a new number means anything held through it is gone. */
  lost?: number
  /** This view's hold ended without its Hand back (`holdEnded`), and a count so each end is heard once. */
  holdEnded?: { reason: string; count: number }
}

/** A live watch of a browser. */
export interface BrowserWatch {
  /** This view's own id, sent with each watch and with its holds, tabs and input. */
  readonly viewId?: string
  /** The panel's size changed: the watch asks for this from now on. */
  resize(need: BrowserNeed): void
  /** A call's answer: the browser as the computer says it now, for this view. */
  adopt?(state: BrowserState): void
  stop(): void
}

/** Pictures a second the Browser panel asks for: enough to follow the agent, and light on the phone's data. */
export const BROWSER_VIEW_FPS = 5
/** The widest picture the Browser panel asks for, in pixels. */
export const BROWSER_VIEW_MAX_WIDTH = 1280
/** What the panel says when the computer refuses the live view without saying why. */
export const BROWSER_LIVE_ELSEWHERE = 'The live picture of the page shows in Mousse on the computer.'

/** The version of the calls and the live view, as `net.info` says it (`browser`): any other computer offers no browser. */
export const BROWSER_VERSION = 1

/** One kind of browser of a computer (its threads', or its bots'), each named by its thread's or bot's id. */
export interface BrowserSource {
  /** Whether the computer has these calls; throws when it couldn't be asked, which says nothing of its version. */
  offered(): Promise<boolean>
  browser(id: string): Promise<BrowserState>
  /** Watches it live while a panel shows it: `listener` hears each change; `stop` ends the watch. */
  watchBrowser(id: string, need: BrowserNeed, listener: (live: LiveBrowser) => void): BrowserWatch
  /** Takes, renews or gives back this view's hold. */
  holdBrowser(id: string, viewId: string, request: HoldRequest): Promise<BrowserAnswer>
  /** Sends numbered inputs of a hold. */
  sendBrowser(id: string, viewId: string, holdId: string, inputs: BrowserSent[]): Promise<{ acks: BrowserAck[]; lastSeq: number }>
  /** Shows, opens or closes a tab for this view. */
  tabBrowser(id: string, viewId: string, request: BrowserTabRequest): Promise<BrowserAnswer>
  /** Lets the agent go on from its ask `requestId` on the page this view holds with `holdId`; the hold stays. */
  resumeBrowser(id: string, viewId: string, holdId: string, requestId: string): Promise<BrowserAnswer>
  /** Opens a live view's stream on this session's link. */
  readonly openView?: (id: string, watchId: string, handlers: ThreadViewHandlers) => ThreadViewStream
}

/** The calls that only read, which may wait for the link while it reconnects; every other goes once, on a link open now. */
export const BROWSER_READS: ReadonlySet<string> = new Set(['offered', 'browser'])

export class SessionBrowsers implements BrowserSource {
  constructor(
    private readonly link: Pick<SessionLink, 'rpc' | 'netInfo' | 'openBrowserView'>,
    private readonly whose: 'thread' | 'bot',
  ) {}

  private on(id: string): { threadId: string } | { botId: string } {
    return this.whose === 'bot' ? { botId: id } : { threadId: id }
  }

  private async call(method: string, id: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const result = await this.link.rpc(method, { ...this.on(id), ...params })
    return isObject(result) ? result : bad(method)
  }

  private async told(method: string, id: string, params?: Record<string, unknown>): Promise<BrowserAnswer> {
    const { browser, hold } = await this.call(method, id, params)
    if (!isObject(browser)) return bad(method)
    return { state: browserStateOf(browser), ...(isObject(hold) ? { hold: hold as unknown as BrowserHold } : {}) }
  }

  async offered(): Promise<boolean> {
    const info = await (this.link.netInfo ? this.link.netInfo() : this.link.rpc('net.info', {}))
    return isObject(info) && info.browser === BROWSER_VERSION
  }

  async browser(id: string): Promise<BrowserState> {
    return (await this.told('browser.get', id)).state
  }

  readonly openView = (id: string, watchId: string, handlers: ThreadViewHandlers): ThreadViewStream => {
    if (!this.link.openBrowserView) throw new NetError('not_supported')
    return this.link.openBrowserView(this.on(id), watchId, handlers)
  }

  watchBrowser(id: string, need: BrowserNeed, listener: (live: LiveBrowser) => void): BrowserWatch {
    return new LiveBrowserWatch((watchId, handlers) => this.openView(id, watchId, handlers), need, listener)
  }

  holdBrowser(id: string, viewId: string, request: HoldRequest): Promise<BrowserAnswer> {
    return this.told('browser.hold', id, { viewId, request })
  }

  async sendBrowser(id: string, viewId: string, holdId: string, inputs: BrowserSent[]): Promise<{ acks: BrowserAck[]; lastSeq: number }> {
    const { acks, lastSeq } = await this.call('browser.send', id, { viewId, holdId, inputs })
    return Array.isArray(acks) && typeof lastSeq === 'number' ? { acks: acks as BrowserAck[], lastSeq } : bad('browser.send')
  }

  tabBrowser(id: string, viewId: string, request: BrowserTabRequest): Promise<BrowserAnswer> {
    return this.told('browser.tab', id, { viewId, request })
  }

  resumeBrowser(id: string, viewId: string, holdId: string, requestId: string): Promise<BrowserAnswer> {
    return this.told('browser.resume', id, { viewId, holdId, requestId })
  }
}

/** The browser as the computer told it. With no tab left it is closed, and nothing of its last page is true any more. */
export function browserStateOf(told: Record<string, unknown>): BrowserState {
  const { tab, tabId, focus, ask, stalled } = told
  const tabs = Array.isArray(told.tabs) ? (told.tabs as BrowserTab[]) : []
  const open = tabs.length > 0
  return {
    open,
    holder: told.holder === 'this-view' || told.holder === 'another-view' ? told.holder : 'bot',
    canUse: told.canUse === true,
    tabs,
    tabOperations: Array.isArray(told.tabOperations) ? (told.tabOperations as BrowserTabOp[]) : [],
    loading: open && told.loading === true,
    hostAsks: Array.isArray(told.hostAsks) ? (told.hostAsks as BrowserHostAsk[]) : [],
    ...(open && isObject(tab) ? { tab: tab as BrowserState['tab'], tabId: tabId as string } : {}),
    ...(open && isObject(focus) ? { focus: focus as unknown as BrowserFocus } : {}),
    ...(open && isObject(ask) ? { ask: ask as BrowserState['ask'] } : {}),
    ...(typeof stalled === 'string' ? { stalled } : {}),
  }
}

/** How long a lost watch waits before it is opened again, first; it doubles up to the renewal interval. */
const WATCH_RETRY_MS = 1_000

const clampNeed = (need: BrowserNeed): BrowserNeed => ({
  width: Math.max(1, Math.min(BROWSER_VIEW_MAX_WIDTH, Math.round(need.width))),
  fps: Math.max(1, Math.round(need.fps)),
  ...(need.page ? { page: { ...need.page } } : {}),
})
const sameNeed = (a: BrowserNeed, b: BrowserNeed): boolean => a.width === b.width && a.fps === b.fps && samePageSize(a.page, b.page)
const newId = (letter: string): string => `${letter}${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`

/**
 * The live watch of a browser: one view stream (`ThreadViewStream`), its watch renewed every `THREAD_VIEW_RENEW_MS`, and
 * opened again after a lost stream.
 *
 * - Each answer to a watch is the browser's whole state, and each update after it changes parts of it, in the stream's
 *   order. The last word stands.
 * - A call's answer (`adopt`) comes beside the stream, so what the stream still says may be older or newer than it. It
 *   shows at once, and the watch is asked again: until that is answered, updates change nothing but the picture.
 * - A picture names its page, so one of another page is never shown, or aimed at, as this one's (`showsOtherPage`).
 */
export class LiveBrowserWatch implements BrowserWatch {
  private readonly watchId = newId('w')
  /** Stays the same for this screen's whole watch, across renewals and streams opened again. */
  readonly viewId = newId('v')
  private stream?: ThreadViewStream
  private current: LiveBrowser = { live: false }
  private need: BrowserNeed
  private renewTimer?: ReturnType<typeof setTimeout>
  private retryTimer?: ReturnType<typeof setTimeout>
  private retryMs = WATCH_RETRY_MS
  private stopped = false
  /** This stream's watches sent and answered, and how many answers it takes until it is past the last call's answer. */
  private asked = 0
  private answers = 0
  private past = 0

  constructor(
    private readonly open: (watchId: string, handlers: ThreadViewHandlers) => ThreadViewStream,
    need: BrowserNeed,
    private readonly listener: (live: LiveBrowser) => void,
  ) {
    this.need = clampNeed(need)
    this.start()
  }

  resize(need: BrowserNeed): void {
    const next = clampNeed(need)
    // A page size alone changing is a change too: the page is laid out again.
    if (sameNeed(next, this.need)) return
    this.need = next
    if (this.current.connected) void this.renew()
  }

  adopt(state: BrowserState): void {
    if (this.stopped || !this.current.connected) return
    this.set({ ...this.current, state })
    void this.renew()
    this.past = this.asked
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
    if (this.stopped) return
    let stream: ThreadViewStream | undefined
    this.asked = this.answers = this.past = 0
    try {
      stream = this.open(this.watchId, {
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
      // Told after the constructor, once whoever watches has this watch.
      queueMicrotask(() => { if (!this.stopped) this.lost(error) })
      return
    }
    this.stream = stream
    void this.renew()
  }

  private async renew(): Promise<void> {
    clearTimeout(this.renewTimer)
    const stream = this.stream
    if (!stream || this.stopped) return
    this.asked += 1
    try {
      // The answer itself is heard on the stream (`answered`), in order with the updates around it.
      await stream.watch({ ...this.need, viewId: this.viewId })
    } catch (error) {
      if (this.stream === stream) this.lost(error)
      return
    }
    if (this.stream !== stream || this.stopped) return
    // One renewal at a time, whichever watch (a resize's, the last renewal's) answered last.
    clearTimeout(this.renewTimer)
    this.renewTimer = setTimeout(() => void this.renew(), THREAD_VIEW_RENEW_MS)
  }

  private answered(browser: Record<string, unknown>): void {
    this.retryMs = WATCH_RETRY_MS
    this.answers += 1
    if (this.answers < this.past) return
    const stalled = this.current.state?.stalled
    const state = browserStateOf({ ...browser, stalled })
    const { error: _error, ...rest } = this.current
    this.set({ ...rest, state, live: state.open && !stalled, connected: true })
  }

  private heard(event: Record<string, unknown>, picture?: ThreadViewPicture): void {
    const { stalled, live, holdEnded, ...news } = event
    const next: LiveBrowser = { ...this.current }
    if (next.state && this.answers >= this.past) {
      // Where the keyboard is belongs to one tab: another one's is told afresh.
      next.state = browserStateOf({ ...next.state, ...(news.tabId === undefined ? {} : { focus: undefined }), ...news })
    }
    if (typeof holdEnded === 'string') next.holdEnded = { reason: holdEnded, count: (next.holdEnded?.count ?? 0) + 1 }
    // Only the computer's word, or a new picture, changes whether pictures can arrive.
    if (typeof stalled === 'string') {
      next.live = false
      if (next.state) next.state = { ...next.state, stalled }
    } else if (live === true || picture) {
      next.live = true
      if (next.state?.stalled) {
        const { stalled: _stalled, ...state } = next.state
        next.state = state
      }
    }
    if (picture) {
      next.picture = picture
      delete next.stale
    }
    this.set(next)
  }

  /** The stream ended or its watch failed: a refusal ends the live view; anything else opens it again after a while. */
  private lost(error: unknown): void {
    const stream = this.stream
    this.stream = undefined
    stream?.close()
    clearTimeout(this.renewTimer)
    if (this.stopped) return
    const { connected: _connected, state: told, ...kept } = this.current
    // Where the keyboard is, and whether pictures come, only the next stream says again.
    const { focus: _focus, stalled: _stalled, ...state } = told ?? {}
    const next: LiveBrowser = {
      ...kept,
      ...(told ? { state: state as BrowserState } : {}),
      live: false,
      // Every loss, a refusal too, is told: control held through it is gone.
      lost: (kept.lost ?? 0) + 1,
      // The picture stays, as what the page was: it is current again only once a next stream sends one.
      ...(kept.picture ? { stale: true } : {}),
    }
    if ((error instanceof NetError && THREAD_VIEW_REFUSALS.has(error.code)) || panelRefusal(error))
      return this.set({ ...next, unsupported: panelMessage(error, BROWSER_LIVE_ELSEWHERE) })
    this.set({ ...next, ...(told ? {} : { error: panelMessage(error, 'Couldn’t watch the thread’s browser.') }) })
    this.retryTimer = setTimeout(() => this.start(), this.retryMs)
    this.retryMs = Math.min(THREAD_VIEW_RENEW_MS, this.retryMs * 2)
  }

  private set(next: LiveBrowser): void {
    if (this.stopped) return
    // A closed browser has no page to show.
    if (next.state && !next.state.open) {
      delete next.picture
      delete next.stale
      next.live = false
    }
    this.current = next
    this.listener(next)
  }
}
