// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EngineClient } from '../../src/net/engine/client'
import { PIPE_PRIORITY } from '../../src/net/engine/contract'
import { RoutedSessionLink } from '../../src/net/engine/routedSession'
import { SessionBotBrowsers } from '../../src/connection/botBrowser'
import { BrowserControl } from '../../src/connection/browserControl'
import type { LiveBrowser } from '../../src/connection/threadPanels'
import { FakeConnection, type ServerStream } from '../net/engine/harness'
import { FULL } from '../access'

afterEach(() => vi.useRealTimers())

const BROWSER = { open: true, control: 'bot', loading: false, tab: { url: 'https://kaveri.test/pay', title: 'Kaveri', pageKey: 'k1' }, tabs: [] }
const frame = { mimeType: 'image/jpeg', width: 720, height: 1280, at: 9, id: 7, pageKey: 'k1' }

/** A bot's computer: its view streams answer each `watch` with the browser's state; `rpc` answers the bot rows. */
function computer(versions: Record<string, unknown> = { 'bots.browser.get': 1, 'bots.browser.hold': 1, 'bots.browser.send': 1 }) {
  const connection = new FakeConnection((stream, message) => {
    if (message.header.t === 'watch') stream.send({ t: 'view', browser: BROWSER, acks: true })
  })
  const link = new RoutedSessionLink(new EngineClient(connection), FULL)
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  const answers: Record<string, unknown> = {
    'bots.browser.get': { browser: BROWSER },
    'bots.browser.hold': { browser: { ...BROWSER, holder: 'this-view', focus: { kind: 'text', generation: 3 } }, hold: { id: 'h1', lastSeq: 4 } },
  }
  const rpc = async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params })
    if (method === 'bots.browser.send') {
      const inputs = params.inputs as Array<{ seq: number }>
      return { acks: inputs.map((input) => ({ seq: input.seq, status: 'applied', focus: { kind: 'text', generation: 3 } })), lastSeq: inputs.at(-1)!.seq }
    }
    return answers[method]
  }
  const browsers = new SessionBotBrowsers(rpc, async () => versions, (botId, watchId, handlers) => link.openBotView(botId, watchId, handlers))
  const views = () => connection.opened.filter((open) => open.label === 'mousse.botview').map((open) => open.server as ServerStream)
  const seen: LiveBrowser[] = []
  return { connection, browsers, calls, views, seen, listen: (live: LiveBrowser) => seen.push(live) }
}

describe('a bot’s browser on the phone', () => {
  it('opens its own mousse.botview stream on the bulk lane, watching the bot, with the page size it is given', async () => {
    vi.useFakeTimers()
    const { connection, browsers, views, seen, listen } = computer()
    const watch = browsers.watchBrowser('bot-chat', { width: 1080, fps: 15, page: { width: 360, height: 640, scale: 3 } }, listen)
    await vi.advanceTimersByTimeAsync(0)
    expect(connection.opened.map((open) => [open.label, open.priority])).toEqual([['mousse.botview', PIPE_PRIORITY.BULK]])
    expect(views()[0]!.received[0]!.header).toEqual({ t: 'watch', botId: 'bot-chat', watchId: expect.stringMatching(/^w/), width: 1080, fps: 15, acks: 1, viewId: watch.viewId, page: { width: 360, height: 640, scale: 3 } })
    expect(seen.at(-1)).toMatchObject({ live: true, state: { open: true, tab: { title: 'Kaveri' } } })
    watch.stop()
  })

  it('builds the same LiveBrowser from its pictures and updates: id, viewport, page, focus, dialog, holder, file picker', async () => {
    vi.useFakeTimers()
    const { browsers, views, seen, listen } = computer()
    const watch = browsers.watchBrowser('bot-chat', { width: 1080, fps: 15 }, listen)
    await vi.advanceTimersByTimeAsync(0)
    views()[0]!.send({ t: 'update', event: { watchId: 'w', viewport: { width: 360, height: 640 }, frame }, pieces: 2, n: 1 }, [new Uint8Array([1, 2])])
    views()[0]!.send({ t: 'part' }, [new Uint8Array([3])])
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)!.picture).toMatchObject({ bytes: new Uint8Array([1, 2, 3]), id: 7, pageKey: 'k1', viewport: { width: 360, height: 640 } })
    // The whole picture is acked, as on a thread's view.
    expect(views()[0]!.received.some((message) => message.header.t === 'ack' && message.header.n === 1)).toBe(true)
    views()[0]!.send({ t: 'update', event: { watchId: 'w', holder: 'this-view', focus: { kind: 'password', generation: 5 }, dialog: { type: 'prompt', message: 'OTP?' }, chooser: { multiple: false, site: 'kaveri.test' } } })
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)!.state).toMatchObject({ holder: 'this-view', focus: { kind: 'password', generation: 5 }, dialog: { type: 'prompt', message: 'OTP?' }, chooser: { multiple: false, site: 'kaveri.test' } })
    views()[0]!.send({ t: 'update', event: { watchId: 'w', chooser: null, dialog: null } })
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)!.state!.chooser).toBeUndefined()
    expect(seen.at(-1)!.state!.dialog).toBeUndefined()
    watch.stop()
  })

  it('opens the view again quietly after a lost stream, keeping the last picture stale until a new one', async () => {
    vi.useFakeTimers()
    const { browsers, views, seen, listen } = computer()
    const watch = browsers.watchBrowser('bot-chat', { width: 1080, fps: 15 }, listen)
    await vi.advanceTimersByTimeAsync(0)
    views()[0]!.send({ t: 'update', event: { watchId: 'w', frame }, pieces: 1, n: 1 }, [new Uint8Array([1])])
    await vi.advanceTimersByTimeAsync(0)
    views()[0]!.reset('internal')
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)).toMatchObject({ live: false, stale: true })
    expect(seen.at(-1)!.error).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(views()).toHaveLength(2)
    expect(views()[1]!.received[0]!.header).toMatchObject({ t: 'watch', botId: 'bot-chat', viewId: watch.viewId })
    views()[1]!.send({ t: 'update', event: { watchId: 'w', frame: { ...frame, id: 8 } }, pieces: 1, n: 1 }, [new Uint8Array([2])])
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)).toMatchObject({ live: true, picture: { id: 8 } })
    expect(seen.at(-1)!.stale).toBeUndefined()
    watch.stop()
  })

  it('reads the state, and holds and sends through the bot rows with their answers', async () => {
    const { browsers, calls } = computer()
    expect(await browsers.browser('bot-chat')).toMatchObject({ open: true, tab: { title: 'Kaveri' } })
    expect(await browsers.holdBrowser('bot-chat', 'v1', { op: 'take', platform: 'other' })).toEqual({ hold: { id: 'h1', lastSeq: 4 }, focus: { kind: 'text', generation: 3 } })
    expect(await browsers.sendBrowser('bot-chat', 'v1', 'h1', [{ seq: 5, picture: 7, input: { kind: 'click', x: 10, y: 20 } }])).toEqual({
      acks: [{ seq: 5, status: 'applied', focus: { kind: 'text', generation: 3 } }],
      lastSeq: 5,
    })
    expect(calls).toEqual([
      { method: 'bots.browser.get', params: { botId: 'bot-chat' } },
      { method: 'bots.browser.hold', params: { botId: 'bot-chat', viewId: 'v1', request: { op: 'take', platform: 'other' } } },
      { method: 'bots.browser.send', params: { botId: 'bot-chat', viewId: 'v1', holdId: 'h1', inputs: [{ seq: 5, picture: 7, input: { kind: 'click', x: 10, y: 20 } }] } },
    ])
  })

  it('takes control and numbers input from the hold, through the same BrowserControl as a thread', async () => {
    vi.useFakeTimers()
    const { browsers, calls } = computer()
    const control = new BrowserControl({ transport: { hold: (request) => browsers.holdBrowser('bot-chat', 'v1', request), send: (holdId, inputs) => browsers.sendBrowser('bot-chat', 'v1', holdId, inputs) }, listener: () => undefined })
    await control.take()
    control.setInputReady(true)
    const sent = control.send({ kind: 'click', x: 1, y: 2 }, 7)
    await vi.advanceTimersByTimeAsync(50)
    expect(await sent.done).toMatchObject({ seq: 5, status: 'applied' })
    expect(calls.find((call) => call.method === 'bots.browser.send')!.params).toMatchObject({ holdId: 'h1', inputs: [{ seq: 5, picture: 7, input: { kind: 'click', x: 1, y: 2 } }] })
    control.dispose()
  })

  it('offers the view, control and focus checks only as the computer’s bot rows say', async () => {
    expect(await computer({}).browsers.offered()).toBe(false)
    expect(await computer({}).browsers.browserControl()).toBe(false)
    const viewOnly = computer({ 'bots.browser.get': 1 }).browsers
    expect(await viewOnly.offered()).toBe(true)
    expect(await viewOnly.browserControl()).toBe(false)
    const both = computer().browsers
    expect(await both.browserControl()).toBe(true)
    // Version 1 of the send has no focus checks: typing uses the Secure keyboard.
    expect(await both.browserFocusChecks()).toBe(false)
    expect(await computer({ 'bots.browser.get': 1, 'bots.browser.hold': 1, 'bots.browser.send': 2 }).browsers.browserFocusChecks()).toBe(true)
  })

  it('leaves the screen to read the state when the computer has no bot view streams', async () => {
    vi.useFakeTimers()
    const connection = new FakeConnection((stream) => stream.reset('not_supported'))
    const link = new RoutedSessionLink(new EngineClient(connection), FULL)
    const browsers = new SessionBotBrowsers(async () => ({ browser: BROWSER }), async () => ({ 'bots.browser.get': 1 }), (botId, watchId, handlers) => link.openBotView(botId, watchId, handlers))
    const seen: LiveBrowser[] = []
    const watch = browsers.watchBrowser('bot-chat', { width: 1080, fps: 15 }, (live) => seen.push(live))
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)!.unsupported).toBeTruthy()
    watch.stop()
  })
})

describe('a bot’s files folder from the phone', () => {
  it('throws when the computer’s versions couldn’t be read, and lists once they can; only a real answer says not offered', async () => {
    const { SessionBots } = await import('../../src/connection/bots')
    let infoFails = true
    const rpc = async (method: string) => {
      if (method === 'net.info') {
        if (infoFails) throw new Error('deadline_exceeded')
        return { bots: { 'bots.files.list': 1 } }
      }
      if (method === 'bots.files.list') return { entries: [{ name: 'inbox', kind: 'directory' }] }
      return {}
    }
    const bots = new SessionBots(rpc)
    await expect(bots.folder('b1')).rejects.toThrow()
    infoFails = false
    expect(await bots.folder('b1')).toEqual({ entries: [{ name: 'inbox', kind: 'directory' }] })
    const older = new SessionBots(async (method: string) => (method === 'net.info' ? { bots: {} } : {}))
    expect(await older.folder('b1')).toBeUndefined()
  })
})
