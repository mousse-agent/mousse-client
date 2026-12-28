// A bot's own browser, watched and used from the phone exactly as a thread agent's is: the same live view
// (`ThreadBrowserWatch` over a view stream), the same state, pictures and updates, and the same hold and numbered input
// (`BrowserControl`). Only where it goes differs (mousse `src/shared/bots/personal/browser.ts`):
//
// - The state, the hold and input are the bot rows `bots.browser.get`, `hold` and `send` on the bot channel
//   (`mousse.botrpc`), named by the bot's id; a device may call them when `net.info.bots` names them (Use to watch,
//   Full to hold and send, read again by the computer on each call).
// - The pictures come on a `mousse.botview` stream of their own (`RemoteBotBrowsers`): the same messages as a thread's
//   view (`view`, `update`, `part`, `ack`, `error`), with a `watch` naming the bot. As a thread's, the
//   page is laid out at the phone's size only while this phone holds it.
// - A page's file picker is answered only in Mousse on the computer (`bots.browser.files` is its main process's alone).
import type { ThreadViewHandlers, ThreadViewStream } from '../net/engine/threadView'
import type { BrowserAck, BrowserFocus, BrowserSent } from './browserInput'
import type { BrowserHold, HoldRequest } from './browserControl'
import { browserStateOf, holdAnswerOf, sendAnswerOf, tabAnswerOf, ThreadBrowserWatch, type BrowserNeed, type BrowserTabAnswer, type BrowserTabRequest, type BrowserSource, type BrowserState, type BrowserWatch, type LiveBrowser } from './threadPanels'

type Rpc = (method: string, params: Record<string, unknown>) => Promise<unknown>
export type OpenBotView = (botId: string, watchId: string, handlers: ThreadViewHandlers) => ThreadViewStream

/** The bot rows a device needs to watch a bot's browser, and to use it. */
export const BOT_BROWSER_VIEW_ROWS = ['bots.browser.get'] as const
export const BOT_BROWSER_CONTROL_ROWS = ['bots.browser.hold', 'bots.browser.send'] as const
/**
 * The row of a view's tab operations. An older computer has it too (Show and Close of the followed tab), so the phone
 * offers an operation only where the browser's own `tabOperations` names it.
 */
export const BOT_BROWSER_TAB_ROW = 'bots.browser.tab'
/**
 * The `bots.browser.send` version with focus checks (`focus` on typed text). The computer's bot rows report version 1
 * today, so typing in a bot's page uses the Secure keyboard until the computer says more.
 */
export const BOT_BROWSER_FOCUS_CHECKS_VERSION = 2

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const answer = (value: unknown, method: string): Record<string, unknown> => {
  if (!isObject(value)) throw new Error(`The computer sent an unexpected answer to ${method}.`)
  return value
}

/** A computer's bots' browsers, as the Browser screen reads them, and whether the computer offers them at all. */
export interface BotBrowsers extends BrowserSource {
  offered(): Promise<boolean>
  /** Opens a bot's view stream on this session's link; absent on a link without one. */
  readonly openView?: OpenBotView
}

/** The reads of a bot's browser, which wait for the link while it reconnects (`liveApi`'s `waits`). */
export const BOT_BROWSER_READS: ReadonlySet<string> = new Set(['offered', 'browser', 'browserControl', 'browserFocusChecks', 'browserTabs', 'browserResume'])

export class SessionBotBrowsers implements BotBrowsers {
  constructor(
    private readonly rpc: Rpc,
    /** The bot rows' versions (`net.info.bots`); a computer that names none is older. */
    private readonly versions: () => Promise<Record<string, unknown>>,
    /** Opens a bot's view stream; absent on a link without one (then the state is read instead). */
    readonly openView?: OpenBotView,
  ) {}

  /** A failed read of the versions is not an older computer: `strict` lets it throw, so the caller can try again. */
  private async version(method: string, strict = false): Promise<number> {
    const versions = strict ? await this.versions() : await this.versions().catch(() => ({}) as Record<string, unknown>)
    const version = versions[method]
    return typeof version === 'number' && Number.isFinite(version) ? version : 0
  }

  /**
   * The computer offers a bot's browser to this phone at all; throws when the computer couldn't be asked (a link that
   * dropped, a read that timed out), which says nothing of its version.
   */
  async offered(): Promise<boolean> {
    for (const row of BOT_BROWSER_VIEW_ROWS) if ((await this.version(row, true)) < 1) return false
    return true
  }

  async browser(botId: string): Promise<BrowserState> {
    const result = answer(await this.rpc('bots.browser.get', { botId }), 'bots.browser.get')
    return browserStateOf(isObject(result.browser) ? result.browser : answer(undefined, 'bots.browser.get'))
  }

  watchBrowser(botId: string, need: BrowserNeed, listener: (live: LiveBrowser) => void): BrowserWatch {
    return new ThreadBrowserWatch(botId, need, listener, this.openView)
  }

  async browserControl(): Promise<boolean> {
    for (const row of BOT_BROWSER_CONTROL_ROWS) if ((await this.version(row)) < 1) return false
    return true
  }

  async browserFocusChecks(): Promise<boolean> {
    return (await this.version('bots.browser.send')) >= BOT_BROWSER_FOCUS_CHECKS_VERSION
  }

  async holdBrowser(botId: string, viewId: string, request: HoldRequest): Promise<{ hold?: BrowserHold; focus?: BrowserFocus }> {
    return holdAnswerOf(answer(await this.rpc('bots.browser.hold', { botId, viewId, request }), 'bots.browser.hold'))
  }

  async sendBrowser(botId: string, viewId: string, holdId: string, inputs: BrowserSent[]): Promise<{ acks: BrowserAck[]; lastSeq: number }> {
    return sendAnswerOf(answer(await this.rpc('bots.browser.send', { botId, viewId, holdId, inputs }), 'bots.browser.send'))
  }

  async browserResume(): Promise<boolean> {
    return (await this.version('bots.browser.resume')) >= 1
  }

  async resumeBrowser(botId: string, viewId: string, holdId: string, requestId: string): Promise<{ state: BrowserState }> {
    const result = answer(await this.rpc('bots.browser.resume', { botId, viewId, holdId, requestId }), 'bots.browser.resume')
    return { state: browserStateOf(isObject(result.browser) ? result.browser : answer(undefined, 'bots.browser.resume')) }
  }

  async browserTabs(): Promise<boolean> {
    return (await this.version(BOT_BROWSER_TAB_ROW)) >= 1
  }

  async tabBrowser(botId: string, viewId: string, request: BrowserTabRequest): Promise<BrowserTabAnswer> {
    // A bot's browser never answers a page's leave question from here.
    if ('answer' in request) throw new Error('A bot’s browser can’t answer a page from the phone.')
    return tabAnswerOf(answer(await this.rpc(BOT_BROWSER_TAB_ROW, { botId, viewId, request }), BOT_BROWSER_TAB_ROW), BOT_BROWSER_TAB_ROW)
  }
}
