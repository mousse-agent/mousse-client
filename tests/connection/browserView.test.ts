// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EngineClient } from '../../src/net/engine/client'
import { PIPE_PRIORITY } from '../../src/net/engine/contract'
import { RoutedSessionLink } from '../../src/net/engine/routedSession'
import { THREAD_VIEW_RENEW_MS } from '../../src/net/engine/threadView'
import { BrowserControl } from '../../src/connection/browserControl'
import { BROWSER_LIVE_ELSEWHERE, browserPageSize, browserStateOf, keyboardShown, offeredTabOps, pageWhileTyping, pictureTakesInput, SessionBrowsers, shownAsk, showsOtherPage, type LiveBrowser } from '../../src/connection/browserView'
import { FakeConnection, type ServerStream } from '../net/engine/harness'

const TABS = [{ id: 't1', url: 'https://a.test/', title: 'A' }, { id: 't2', url: 'https://b.test/', title: 'B' }]
const BROWSER = { holder: 'bot', canUse: true, loading: false, tab: { url: 'https://a.test/', title: 'A', pageKey: 't1.1' }, tabId: 't1', tabs: TABS, tabOperations: ['show', 'new', 'close'], hostAsks: [] }
const ON_B = { ...BROWSER, tab: { url: 'https://b.test/', title: 'B', pageKey: 't2.1' }, tabId: 't2' }
const frame = { mimeType: 'image/jpeg', width: 720, height: 1280, at: 9, id: 7, pageKey: 't1.1' }

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())
const settle = () => vi.advanceTimersByTimeAsync(0)

type OnCall = (method: string, params: Record<string, unknown>) => unknown

/** A computer on the engine wire: `onWatch` answers its view streams, `onCall` its calls. */
function computer(whose: 'thread' | 'bot' = 'thread', onWatch: (stream: ServerStream) => void = (stream) => stream.send({ t: 'view', browser: BROWSER, acks: true }), onCall: OnCall = () => ({ ok: true, result: { browser: BROWSER } })) {
  const calls: Array<{ label: string; method: string; params: Record<string, unknown> }> = []
  const connection = new FakeConnection((stream, { header }) => {
    if (header.t === 'browser.watch') return onWatch(stream)
    if (header.t !== 'call') return
    const method = header.method as string
    const params = header.params as Record<string, unknown>
    calls.push({ label: stream.label, method, params })
    stream.send({ t: 'result', result: onCall(method, params) as never })
  })
  const browsers = new SessionBrowsers(new RoutedSessionLink(new EngineClient(connection)), whose)
  const views = () => connection.opened.filter((open) => open.server.received[0]?.header.t === 'browser.watch').map((open) => open.server)
  const seen: LiveBrowser[] = []
  const watch = (need: Parameters<SessionBrowsers['watchBrowser']>[1] = { width: 600, fps: 5 }) => browsers.watchBrowser('x1', need, (live) => seen.push(live))
  const update = (event: Record<string, unknown>, bytes?: number, at = views().length - 1) =>
    views()[at]!.send({ t: 'update', event: { watchId: 'w', ...event }, ...(bytes === undefined ? {} : { pieces: 1, n: bytes }) }, bytes === undefined ? [] : [new Uint8Array([bytes])])
  return { connection, browsers, calls, views, seen, watch, update, last: () => seen.at(-1)! }
}

describe.each([
  { whose: 'thread' as const, on: { threadId: 'x1' }, label: 'mousse.rpc', viewLabel: 'mousse.rpc' },
  { whose: 'bot' as const, on: { botId: 'x1' }, label: 'mousse.botrpc', viewLabel: 'mousse.botview' },
])('a $whose’s browser on the wire', ({ whose, on, label, viewLabel }) => {
  it('makes each call by its own name and place, naming whose browser it is', async () => {
    const { browsers, calls } = computer(whose, undefined, (method, params) => ({
      ok: true,
      result: method === 'browser.send'
        ? { acks: (params.inputs as Array<{ seq: number }>).map(({ seq }) => ({ seq, status: 'applied' })), lastSeq: 5 }
        : { browser: { ...BROWSER, holder: 'this-view' }, hold: { id: 'h1', lastSeq: 4 } },
    }))
    expect(await browsers.browser('x1')).toMatchObject({ open: true, holder: 'this-view', tabId: 't1' })
    expect(await browsers.holdBrowser('x1', 'v1', { op: 'take' })).toEqual({ state: expect.objectContaining({ holder: 'this-view' }), hold: { id: 'h1', lastSeq: 4 } })
    expect(await browsers.sendBrowser('x1', 'v1', 'h1', [{ seq: 5, picture: 7, input: { kind: 'click', x: 1, y: 2 } }])).toEqual({ acks: [{ seq: 5, status: 'applied' }], lastSeq: 5 })
    await browsers.tabBrowser('x1', 'v1', { op: 'show', tabId: 't2' })
    await browsers.resumeBrowser('x1', 'v1', 'h1', 'r1')
    expect(calls).toEqual([
      { label, method: 'browser.get', params: { ...on } },
      { label, method: 'browser.hold', params: { ...on, viewId: 'v1', request: { op: 'take' } } },
      { label, method: 'browser.send', params: { ...on, viewId: 'v1', holdId: 'h1', inputs: [{ seq: 5, picture: 7, input: { kind: 'click', x: 1, y: 2 } }] } },
      { label, method: 'browser.tab', params: { ...on, viewId: 'v1', request: { op: 'show', tabId: 't2' } } },
      { label, method: 'browser.resume', params: { ...on, viewId: 'v1', holdId: 'h1', requestId: 'r1' } },
    ])
  })

  it('watches on one stream, with one view id through renewals and a stream opened again', async () => {
    const { connection, watch, views, last } = computer(whose)
    const watching = watch({ width: 1080, fps: 15, page: { width: 360, height: 640, scale: 3 } })
    await settle()
    expect(connection.opened.map((open) => [open.label, open.priority])).toEqual([[viewLabel, PIPE_PRIORITY.BULK]])
    // A bot's page is never laid out at the phone's size.
    expect(views()[0]!.received[0]!.header).toEqual({ t: 'browser.watch', ...on, watchId: expect.stringMatching(/^w/), width: 1080, fps: 15, acks: 1, viewId: watching.viewId, ...(whose === 'thread' ? { page: { width: 360, height: 640, scale: 3 } } : {}) })
    expect(last()).toMatchObject({ live: true, connected: true, state: { open: true, tab: { title: 'A' } } })
    await vi.advanceTimersByTimeAsync(THREAD_VIEW_RENEW_MS)
    views()[0]!.reset('internal')
    await vi.advanceTimersByTimeAsync(1_000)
    const ids = views().flatMap((view) => view.received.map((message) => message.header.viewId))
    expect(ids).toHaveLength(3)
    expect(new Set(ids)).toEqual(new Set([watching.viewId]))
    watching.stop()
  })
})

describe('the calls', () => {
  it('tells a refusal with its own code, and refuses an answer without the browser', async () => {
    let answer: unknown = { ok: false, error: { code: 'held_elsewhere', message: 'Someone else has it.' } }
    const { browsers } = computer('thread', undefined, () => answer)
    await expect(browsers.holdBrowser('x1', 'v1', { op: 'take' })).rejects.toMatchObject({ code: 'held_elsewhere', message: 'Someone else has it.' })
    answer = { ok: true, result: {} }
    await expect(browsers.tabBrowser('x1', 'v1', { op: 'close', tabId: 't2' })).rejects.toThrow(/unexpected answer to browser.tab/)
  })

  it('are offered only by a computer with this very version, and a read that failed says nothing of it', async () => {
    const info = vi.fn(async (): Promise<Record<string, unknown>> => ({ browser: 1 }))
    const browsers = new SessionBrowsers({ rpc: vi.fn(), netInfo: info }, 'bot')
    expect(await browsers.offered()).toBe(true)
    for (const other of [{}, { browser: 2 }, { routed: { 'browser.view.get': 1 } }]) {
      info.mockResolvedValueOnce(other)
      expect(await browsers.offered()).toBe(false)
    }
    info.mockRejectedValueOnce(new Error('deadline_exceeded'))
    await expect(browsers.offered()).rejects.toThrow()
  })

  it('takes control and numbers input from the hold, through the same BrowserControl for both', async () => {
    const { browsers, calls } = computer('bot', undefined, (method, params) => ({
      ok: true,
      result: method === 'browser.send'
        ? { acks: (params.inputs as Array<{ seq: number }>).map(({ seq }) => ({ seq, status: 'applied' })), lastSeq: 5 }
        : { browser: BROWSER, hold: { id: 'h1', lastSeq: 4 } },
    }))
    const control = new BrowserControl({
      transport: { hold: async (request) => ({ hold: (await browsers.holdBrowser('b1', 'v1', request)).hold }), send: (holdId, inputs) => browsers.sendBrowser('b1', 'v1', holdId, inputs) },
      listener: () => undefined,
    })
    await control.take()
    control.setInputReady(true)
    const sent = control.send({ kind: 'click', x: 1, y: 2 }, 7)
    await vi.advanceTimersByTimeAsync(10)
    expect(await sent.done).toMatchObject({ seq: 5, status: 'applied' })
    expect(calls.at(-1)).toMatchObject({ method: 'browser.send', params: { botId: 'b1', holdId: 'h1', inputs: [{ seq: 5, picture: 7 }] } })
    control.dispose()
  })
})

describe('what the computer says of the browser', () => {
  it('reads a browser without tabs as closed, with nothing of its last page', () => {
    expect(browserStateOf({ ...BROWSER, tabs: [], loading: true, focus: { kind: 'text', generation: 1 }, ask: { tabId: 't1', requestId: 'r1' } })).toEqual({
      open: false, holder: 'bot', canUse: true, tabs: [], tabOperations: ['show', 'new', 'close'], loading: false, hostAsks: [],
    })
  })

  it('offers a phone that may only watch nothing but which tab it looks at', () => {
    expect([...offeredTabOps(browserStateOf(BROWSER))]).toEqual(['show', 'new', 'close'])
    expect([...offeredTabOps(browserStateOf({ ...BROWSER, canUse: false }))]).toEqual(['show'])
    expect([...offeredTabOps(browserStateOf({ ...BROWSER, tabOperations: ['show', 'close'] }))]).toEqual(['show', 'close'])
    expect(offeredTabOps(undefined).size).toBe(0)
  })

  it('says the ask on the page shown, to a phone that may only watch too, and none of another page', () => {
    const hostAsks = [{ tabId: 't2', requestId: 'r2', reason: 'Sign in' }, { tabId: 't1', requestId: 'r1', reason: 'Solve this' }]
    expect(shownAsk(browserStateOf({ ...BROWSER, canUse: false, hostAsks }))).toBe('Solve this')
    expect(shownAsk(browserStateOf({ ...BROWSER, hostAsks: hostAsks.slice(0, 1) }))).toBeUndefined()
  })
})

describe('the live watch', () => {
  it('builds the picture from its parts, acks it, and applies what each update changes', async () => {
    const { views, watch, update, last } = computer()
    const watching = watch()
    await settle()
    views()[0]!.send({ t: 'update', event: { watchId: 'w', viewport: { width: 360, height: 640 }, frame }, pieces: 2, n: 1 }, [new Uint8Array([1, 2])])
    views()[0]!.send({ t: 'part' }, [new Uint8Array([3])])
    await settle()
    expect(last().picture).toMatchObject({ bytes: new Uint8Array([1, 2, 3]), id: 7, pageKey: 't1.1', viewport: { width: 360, height: 640 } })
    expect(views()[0]!.received.some(({ header }) => header.t === 'ack' && header.n === 1)).toBe(true)
    update({ holder: 'this-view', focus: { kind: 'password', generation: 5 }, loading: true })
    await settle()
    expect(last().state).toMatchObject({ holder: 'this-view', focus: { kind: 'password', generation: 5 }, loading: true, tabId: 't1', canUse: true })
    // Null clears, and another tab's keyboard is told afresh.
    update({ ask: { tabId: 't1', requestId: 'r1' } })
    update({ ask: null, tabId: 't2', tab: ON_B.tab })
    await settle()
    expect(last().state).toMatchObject({ tabId: 't2', tab: { title: 'B' } })
    expect(last().state).not.toHaveProperty('ask')
    expect(last().state).not.toHaveProperty('focus')
    watching.stop()
  })

  it('knows a picture of another page than the one shown', async () => {
    const { watch, update, last } = computer()
    const watching = watch()
    await settle()
    update({ frame }, 1)
    await settle()
    const other = () => showsOtherPage(last().state!, last().picture!)
    expect(other()).toBe(false)
    // The page went on: its picture has not come yet.
    update({ tab: { ...BROWSER.tab, pageKey: 't1.2' } })
    await settle()
    expect(other()).toBe(true)
    update({ frame: { ...frame, pageKey: 't1.2' } }, 2)
    await settle()
    expect(other()).toBe(false)
    watching.stop()
  })

  it('shows a call’s answer at once, and nothing the stream said before the computer answered the watch asked after it', async () => {
    let answers = 0
    const { views, watch, update, last } = computer('thread', (stream) => { if (++answers === 1) stream.send({ t: 'view', browser: BROWSER, acks: true }) })
    const watching = watch()
    await settle()
    // A renewal is on its way when the call's answer comes: its answer may be older too.
    watching.resize({ width: 700, fps: 5 })
    watching.adopt!(browserStateOf(ON_B))
    expect(last().state).toMatchObject({ tabId: 't2', tab: { pageKey: 't2.1' } })
    await settle()
    expect(views()[0]!.received).toHaveLength(3)
    update({ tabId: 't1', tab: BROWSER.tab, tabs: TABS })
    views()[0]!.send({ t: 'view', browser: BROWSER, acks: true })
    update({ loading: true, frame: { ...frame, pageKey: 't2.1' } }, 1)
    await settle()
    // Only the picture counted, and it is of the tab chosen.
    expect(last().state).toMatchObject({ tabId: 't2', loading: false })
    expect(showsOtherPage(last().state!, last().picture!)).toBe(false)
    // The answer to the watch asked after the call: from here the stream is the word again.
    views()[0]!.send({ t: 'view', browser: { ...ON_B, loading: true }, acks: true })
    await settle()
    expect(last().state).toMatchObject({ tabId: 't2', loading: true })
    update({ tabId: 't1', tab: BROWSER.tab })
    await settle()
    expect(last().state).toMatchObject({ tabId: 't1' })
    watching.stop()
  })

  it('forgets a call’s answer it waited to confirm when the stream is lost: the next stream’s first answer stands', async () => {
    let answers = 0
    const { views, watch, last } = computer('thread', (stream) => { if (++answers !== 2) stream.send({ t: 'view', browser: BROWSER, acks: true }) })
    const watching = watch()
    await settle()
    watching.adopt!(browserStateOf(ON_B))
    await settle()
    views()[0]!.reset('internal')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(last().state).toMatchObject({ tabId: 't1' })
    watching.stop()
  })

  it('closes with the last tab, drops its picture, and opens again with the next', async () => {
    const { watch, update, last } = computer()
    const watching = watch()
    await settle()
    update({ frame }, 1)
    await settle()
    expect(last()).toMatchObject({ live: true, picture: { id: 7 } })
    update({ tabs: [], tabId: null, tab: null })
    await settle()
    expect(last()).toMatchObject({ live: false, connected: true, state: { open: false } })
    expect(last()).not.toHaveProperty('picture')
    update({ tabs: [TABS[1]], tabId: 't2', tab: ON_B.tab, frame: { ...frame, pageKey: 't2.1' } }, 2)
    await settle()
    expect(last()).toMatchObject({ live: true, state: { open: true, tabId: 't2' }, picture: { pageKey: 't2.1' } })
    watching.stop()
  })

  it('renews on the desktop’s interval, asks a new size at once, sends nothing when nothing changed, and ends with stop', async () => {
    // Each answer takes 10 ms, so a resize can come while a renewal waits for its answer.
    const { views, watch } = computer('thread', (stream) => { setTimeout(() => stream.send({ t: 'view', browser: BROWSER, acks: true }), 10) })
    const page = { width: 360, height: 640, scale: 2 }
    const asked = () => views()[0]!.received.map(({ header }) => [header.width, (header.page as { height?: number })?.height])
    const watching = watch({ width: 600, fps: 5, page })
    await vi.advanceTimersByTimeAsync(10 + THREAD_VIEW_RENEW_MS)
    expect(asked()).toEqual([[600, 640], [600, 640]])
    watching.resize({ width: 600, fps: 5, page: { ...page } })
    expect(asked()).toHaveLength(2)
    watching.resize({ width: 600, fps: 5, page: { ...page, height: 600 } })
    expect(asked()).toHaveLength(3)
    // Still one renewal every interval after the resize.
    await vi.advanceTimersByTimeAsync(20 + THREAD_VIEW_RENEW_MS)
    expect(asked()).toEqual([[600, 640], [600, 640], [600, 600], [600, 600]])
    watching.stop()
    expect(views()[0]!.ended).toBe(true)
    await vi.advanceTimersByTimeAsync(THREAD_VIEW_RENEW_MS * 3)
    expect(asked()).toHaveLength(4)
    expect(views()).toHaveLength(1)
  })

  it('opens again after a lost stream, with the last picture stale and no input until a new one with its size', async () => {
    const { views, watch, update, last } = computer()
    const watching = watch()
    await settle()
    const ready = () => pictureTakesInput(last().picture, last().stale === true)
    update({ stalled: 'The page is busy.' })
    await settle()
    expect(last()).toMatchObject({ live: false, state: { stalled: 'The page is busy.' } })
    update({ live: true, viewport: { width: 360, height: 640 }, frame }, 1)
    await settle()
    expect(last()).toMatchObject({ live: true, picture: { id: 7 } })
    expect(last().state).not.toHaveProperty('stalled')
    expect(ready()).toBe(true)
    views()[0]!.reset('internal')
    await settle()
    expect(last()).toMatchObject({ live: false, stale: true, lost: 1, picture: { id: 7 } })
    expect(last()).not.toHaveProperty('connected')
    expect(ready()).toBe(false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(last()).toMatchObject({ live: true, connected: true, stale: true })
    // The new stream has not said the page's size yet.
    update({ frame: { ...frame, id: 1 } }, 2)
    await settle()
    expect(last().stale).toBeUndefined()
    expect(ready()).toBe(false)
    update({ viewport: { width: 360, height: 640 }, frame: { ...frame, id: 2 } }, 3)
    await settle()
    expect(ready()).toBe(true)
    watching.stop()
  })

  it('stops for good on a refusal, says why, and keeps the last picture as what the page was', async () => {
    const { views, watch, update, last } = computer()
    const watching = watch()
    await settle()
    update({ frame }, 1)
    await settle()
    views()[0]!.send({ t: 'error', error: { code: 'forbidden', reason: 'work_off' } })
    views()[0]!.reset('forbidden')
    await settle()
    expect(last()).toMatchObject({ live: false, stale: true, unsupported: 'This computer lets this phone view threads only.' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(views()).toHaveLength(1)
    watching.stop()

    // A link without live views.
    const heard: LiveBrowser[] = []
    new SessionBrowsers({ rpc: vi.fn() }, 'thread').watchBrowser('x1', { width: 600, fps: 5 }, (live) => heard.push(live))
    await settle()
    expect(heard).toEqual([{ live: false, lost: 1, unsupported: BROWSER_LIVE_ELSEWHERE }])
  })
})

describe('the page’s size', () => {
  it('is as wide as the phone or twice, in quarter scales within the picture cap and the desktop’s bounds', () => {
    // A 1440 px phone at 640 dpi: 360 CSS px at a ratio of 4.
    expect(browserPageSize({ width: 360, height: 700 }, 4, 1)).toEqual({ width: 360, height: 700, scale: 2 })
    expect(browserPageSize({ width: 360, height: 700 }, 4, 2)).toEqual({ width: 720, height: 1400, scale: 1.5 })
    expect(browserPageSize({ width: 360, height: 500 }, 4, 2)).toEqual({ width: 720, height: 1000, scale: 1.5 })
    expect(browserPageSize({ width: 360, height: 500 }, 4, 2, 1440)).toEqual({ width: 720, height: 1000, scale: 2 })
    expect(browserPageSize({ width: 412, height: 800 }, 2.625, 1)).toEqual({ width: 412, height: 800, scale: 2 })
    expect(browserPageSize({ width: 412, height: 800 }, 1.6, 1)).toEqual({ width: 412, height: 800, scale: 1.5 })
    expect(browserPageSize({ width: 412, height: 800 }, 2, 2)).toEqual({ width: 824, height: 1600, scale: 1.25 })
    // Within the bounds: never under 320x240 nor over 3840x2160, and a scale never under 1.
    expect(browserPageSize({ width: 200, height: 100 }, 1, 1)).toEqual({ width: 320, height: 240, scale: 1 })
    expect(browserPageSize({ width: 2400, height: 1200 }, 3, 2)).toEqual({ width: 3840, height: 2160, scale: 1 })
  })

  it('stays as asked while the soft keyboard is open', () => {
    const asked = { width: 360, height: 700, scale: 2 }
    const under = { width: 360, height: 380, scale: 2 }
    expect(keyboardShown(380, 760)).toBe(true)
    expect(keyboardShown(700, 760)).toBe(false)
    expect(pageWhileTyping(asked, under, keyboardShown(380, 760))).toBe(asked)
    expect(pageWhileTyping(asked, under, false)).toBe(under)
    expect(pageWhileTyping(undefined, under, true)).toBe(under)
    // The phone turned while typing: the new width is asked all the same.
    const turned = { width: 700, height: 300, scale: 2 }
    expect(pageWhileTyping(asked, turned, true)).toBe(turned)
  })
})
