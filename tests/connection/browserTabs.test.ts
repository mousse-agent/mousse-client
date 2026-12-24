// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { NetError } from '../../src/net/errors'
import { SessionBotBrowsers } from '../../src/connection/botBrowser'
import { BrowserControl, CONTROL_VIEW_ONLY_TEXT, RESUME_UNKNOWN_TEXT, type HoldRequest } from '../../src/connection/browserControl'
import { browserStateOf, offeredTabOps, showsOtherPage, ThreadBrowserWatch, type LiveBrowser } from '../../src/connection/browserView'
import { SessionThreadPanels } from '../../src/connection/threadPanels'
import type { ThreadViewHandlers } from '../../src/net/engine/threadView'

const VIEW = { open: true, control: 'bot', tabs: [{ id: 't1', url: 'https://a.test/', title: 'A' }, { id: 't2', url: 'https://b.test/', title: 'B' }], tabId: 't1', loading: false }

describe('tab operations on the wire', () => {
  it('reads the operations a computer names for a view, known ones only, and none from an older computer', () => {
    expect(browserStateOf({ ...VIEW, tabOperations: ['show', 'close', 'pin'] }).tabOperations).toEqual(['show', 'close'])
    expect(browserStateOf(VIEW).tabOperations).toBeUndefined()
    const pilot = browserStateOf({ ...VIEW, tabOperations: ['show', 'new', 'close'] })
    expect([...offeredTabOps(pilot, true)]).toEqual(['show', 'new', 'close'])
    // The row missing, or the field: nothing is offered.
    expect(offeredTabOps(pilot, false).size).toBe(0)
    expect(offeredTabOps(browserStateOf(VIEW), true).size).toBe(0)
    expect(offeredTabOps(undefined, true).size).toBe(0)
  })

  it('asks a thread’s computer with browser.view.tab only where it routes it, and reads the view and a hold back', async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = []
    let routed: Record<string, number> = { 'browser.view.get': 1 }
    const link = {
      rpc: vi.fn(async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params })
        if (method === 'net.info') return { routed }
        if (method === 'routed.browser.view.tab') return { browser: { ...VIEW, tabId: 't3', tabOperations: ['show'] }, hold: { id: 'h9', lastSeq: 0 } }
        throw new NetError('forbidden')
      }),
    }
    expect(await new SessionThreadPanels(link).browserTabs()).toBe(false)
    routed = { 'browser.view.get': 1, 'browser.view.tab': 1 }
    const panels = new SessionThreadPanels(link)
    expect(await panels.browserTabs()).toBe(true)
    const answer = await panels.tabBrowser('th1', 'v1', { op: 'new', platform: 'other' })
    expect(calls.at(-1)).toEqual({ method: 'routed.browser.view.tab', params: { threadId: 'th1', viewId: 'v1', request: { op: 'new', platform: 'other' } } })
    expect(answer.state.tabId).toBe('t3')
    expect(answer.hold).toEqual({ id: 'h9', lastSeq: 0 })
  })

  it('asks a bot’s computer with bots.browser.tab, and refuses an answer without the view', async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = []
    let reply: unknown = { browser: { ...VIEW, tabId: 't2' } }
    const browsers = new SessionBotBrowsers(async (method, params) => {
      calls.push({ method, params })
      return reply
    }, async () => ({ 'bots.browser.get': 1, 'bots.browser.tab': 1 }))
    expect(await browsers.browserTabs()).toBe(true)
    const answer = await browsers.tabBrowser('bot1', 'v1', { op: 'show', tabId: 't2' })
    expect(calls).toEqual([{ method: 'bots.browser.tab', params: { botId: 'bot1', viewId: 'v1', request: { op: 'show', tabId: 't2' } } }])
    expect(answer).toEqual({ state: expect.objectContaining({ tabId: 't2' }) })
    reply = { ok: true }
    await expect(browsers.tabBrowser('bot1', 'v1', { op: 'close', tabId: 't2' })).rejects.toThrow(/unexpected answer/)
    const older = new SessionBotBrowsers(async () => undefined, async () => ({ 'bots.browser.get': 1 }))
    expect(await older.browserTabs()).toBe(false)
  })
})

describe('a hold a tab operation gives', () => {
  it('is held as if taken, with a fresh input count and focus unknown, and a later one replaces it without a release', async () => {
    const holds: HoldRequest[] = []
    const sends: Array<{ holdId: string; seqs: number[] }> = []
    const control = new BrowserControl({
      transport: {
        hold: async (request) => { holds.push(request); return {} },
        send: async (holdId, inputs) => { sends.push({ holdId, seqs: inputs.map((input) => input.seq) }); return { acks: inputs.map((input) => ({ seq: input.seq, status: 'applied' as const })), lastSeq: inputs.at(-1)!.seq } },
      },
      listener: () => undefined,
    })
    control.adoptHold({ id: 'h1', lastSeq: 5 })
    expect(control.current.phase).toBe('held')
    expect(control.current.focus).toBeUndefined()
    control.setInputReady(true)
    await control.send({ kind: 'reload' }).done
    expect(sends.at(-1)).toEqual({ holdId: 'h1', seqs: [6] })
    // The same hold again changes nothing.
    control.adoptHold({ id: 'h1', lastSeq: 0 })
    await control.send({ kind: 'reload' }).done
    expect(sends.at(-1)).toEqual({ holdId: 'h1', seqs: [7] })
    control.adoptHold({ id: 'h2', lastSeq: 0 })
    await control.send({ kind: 'reload' }).done
    expect(sends.at(-1)).toEqual({ holdId: 'h2', seqs: [1] })
    expect(holds).toEqual([])
    control.dispose()
  })

  it('refuses all input but letting go of a button while a tab operation is on its way, and types only after a new focus report', async () => {
    const control = new BrowserControl({
      transport: {
        hold: async () => ({}),
        send: async (_holdId, inputs) => ({ acks: inputs.map((input) => ({ seq: input.seq, status: 'applied' as const })), lastSeq: inputs.at(-1)!.seq }),
      },
      listener: () => undefined,
    })
    control.adoptHold({ id: 'h1', lastSeq: 0 })
    control.setInputReady(true)
    control.heardFocus({ kind: 'text', generation: 2 })
    expect(control.current.typable).toBe(true)
    control.setSwitching(true)
    expect(control.current.typable).toBe(false)
    expect(control.current.usable).toBe(false)
    expect((await control.send({ kind: 'type', text: 'x' }).done).status).toBe('refused')
    expect((await control.send({ kind: 'reload' }).done).status).toBe('refused')
    expect((await control.send({ kind: 'pointer', type: 'up', x: 1, y: 1 } as never).done).status).toBe('applied')
    // Answered without a new hold: still held, but the field known before is not the one now.
    control.setSwitching(false)
    expect(control.current.phase).toBe('held')
    expect(control.current.focus).toBeUndefined()
    expect(control.current.focusPending).toBe(true)
    control.heardFocus({ kind: 'text', generation: 1 })
    expect(control.current.focusPending).toBeUndefined()
    control.dispose()
  })
})

describe('a close the page answers', () => {
  it('reads the close prompt, and its clearing by an update', async () => {
    const view = { ...VIEW, closePrompt: { tabId: 't2', reason: 'beforeunload', promptId: 'p1' } }
    expect(browserStateOf(view).closePrompt).toEqual({ tabId: 't2', reason: 'beforeunload', promptId: 'p1' })
    expect(browserStateOf({ ...VIEW, closePrompt: { tabId: 't2', reason: 'force' } }).closePrompt).toBeUndefined()
    const { watch, handlers, seen } = watched(view)
    await Promise.resolve()
    expect(seen.at(-1)!.state!.closePrompt?.promptId).toBe('p1')
    handlers().update({ closePrompt: { tabId: 't2', reason: 'stalled' } })
    expect(seen.at(-1)!.state!.closePrompt).toEqual({ tabId: 't2', reason: 'stalled' })
    handlers().update({ closePrompt: null })
    expect(seen.at(-1)!.state!.closePrompt).toBeUndefined()
    watch.stop()
  })

  it('sends a thread’s answer with its prompt id, and never a bot’s', async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = []
    const link = { rpc: vi.fn(async (method: string, params: Record<string, unknown>) => { calls.push({ method, params }); return method === 'net.info' ? { routed: { 'browser.view.tab': 1 } } : { browser: VIEW } }) }
    const panels = new SessionThreadPanels(link)
    expect(panels.answersClosePrompts).toBe(true)
    await panels.tabBrowser('th1', 'v1', { op: 'close', tabId: 't2', answer: { promptId: 'p1', leave: false } })
    expect(calls.at(-1)!.params.request).toEqual({ op: 'close', tabId: 't2', answer: { promptId: 'p1', leave: false } })
    const rpc = vi.fn(async () => ({ browser: VIEW }))
    const bots = new SessionBotBrowsers(rpc, async () => ({ 'bots.browser.tab': 1 }))
    expect((bots as { answersClosePrompts?: boolean }).answersClosePrompts).toBeUndefined()
    await expect(bots.tabBrowser('b1', 'v1', { op: 'close', tabId: 't2', answer: { promptId: 'p1', leave: true } })).rejects.toThrow()
    expect(rpc).not.toHaveBeenCalled()
  })
})

/** A watch on a hand-driven view stream that answers each watch with `view`. */
function watched(view: Record<string, unknown>) {
  let current: ThreadViewHandlers | undefined
  const seen: LiveBrowser[] = []
  const watch = new ThreadBrowserWatch('th1', { width: 400, fps: 5 }, (live) => seen.push(live), (_id, _watchId, handlers) => {
    current = handlers
    return { watch: async () => { handlers.answer(view) }, close: () => undefined } as never
  })
  return { watch, seen, handlers: () => current! }
}

describe('pictures across fast tab changes', () => {
  const picture = (key: string, id: number) => ({ bytes: new Uint8Array([id]), type: 'image/jpeg', width: 400, height: 300, at: id, pageKey: key, id, viewport: { width: 400, height: 300 } })
  const tabbed = (tabId: string, key: string) => ({ ...VIEW, tabId, tab: { url: `https://${tabId}.test/`, title: tabId, pageKey: key } })

  it('never takes A’s picture as B’s when an answer selects B with A’s page key, until B’s own picture comes', async () => {
    const { watch, handlers, seen } = watched(tabbed('t1', 'kA'))
    await Promise.resolve()
    handlers().update({}, picture('kA', 1))
    expect(seen.at(-1)!.stale).toBeUndefined()
    // The computer's answer to Show B still names A's key (a real host bug).
    watch.adopt(browserStateOf(tabbed('t2', 'kA')))
    let live = seen.at(-1)!
    expect(live.state!.tabId).toBe('t2')
    expect(showsOtherPage(live.state!, live.picture!)).toBe(true)
    expect(live.stale).toBe(true)
    // A late picture of A changes nothing; B's own picture is B's page.
    handlers().update({}, picture('kA', 2))
    live = seen.at(-1)!
    expect(showsOtherPage(live.state!, live.picture!)).toBe(true)
    handlers().update({}, picture('kB', 3))
    live = seen.at(-1)!
    expect(live.state!.tab!.pageKey).toBe('kB')
    expect(showsOtherPage(live.state!, live.picture!)).toBe(false)
    expect(live.stale).toBeUndefined()
    watch.stop()
  })

  it('on A, B, A before B’s picture: A’s picture before is kept only as a still that takes no input', async () => {
    const { watch, handlers, seen } = watched(tabbed('t1', 'kA'))
    await Promise.resolve()
    handlers().update({}, picture('kA', 1))
    watch.adopt(browserStateOf(tabbed('t2', 'kB')))
    expect(showsOtherPage(seen.at(-1)!.state!, seen.at(-1)!.picture!)).toBe(true)
    watch.adopt(browserStateOf(tabbed('t1', 'kA')))
    const live = seen.at(-1)!
    expect(showsOtherPage(live.state!, live.picture!)).toBe(false)
    expect(live.stale).toBe(true)
    handlers().update({}, picture('kA', 4))
    expect(seen.at(-1)!.stale).toBeUndefined()
    watch.stop()
  })
})

describe('the person’s tab choice against what the stream sent before it', () => {
  // Two tabs on the same address: only their page keys tell them apart.
  const two = [{ id: 'A', url: 'https://same.test/', title: 'A' }, { id: 'B', url: 'https://same.test/', title: 'B' }]
  const view = (id: string, key = id) => ({ open: true, control: 'bot', loading: false, tabOperations: ['show', 'new', 'close'], tabs: two, tabId: id, tab: { url: 'https://same.test/', title: id, pageKey: `doc${key}` } })
  const pic = (key: string, n: number) => ({ bytes: new Uint8Array([n]), type: 'image/jpeg', width: 400, height: 300, at: n, id: n, pageKey: `doc${key}`, viewport: { width: 400, height: 300 } })

  /** A watch whose renewals are answered by hand (`answerNext`), in the stream's order. */
  function stream() {
    let handlers: ThreadViewHandlers | undefined
    const waiting: Array<() => void> = []
    const seen: LiveBrowser[] = []
    let answer: Record<string, unknown> = view('A')
    const watch = new ThreadBrowserWatch('th1', { width: 400, fps: 5 }, (live) => seen.push(live), (_id, _watchId, h) => {
      handlers = h
      return { watch: () => new Promise<void>((done) => waiting.push(() => { h.answer(answer); done() })), close: () => undefined } as never
    })
    const live = () => seen.at(-1)!
    const summary = () => [live().state!.tabId, live().picture?.pageKey, showsOtherPage(live().state!, live().picture!)]
    return { watch, live, summary, update: (event: Record<string, unknown>, picture?: ReturnType<typeof pic>) => handlers!.update(event, picture), answerNext: async (next: Record<string, unknown>) => { answer = next; waiting.shift()!(); await Promise.resolve(); await Promise.resolve() } }
  }

  for (const late of ['metadata and picture', 'picture only', 'metadata only'] as const) {
    it(`keeps A after Show A, B, A when B’s ${late} come late, and takes A’s next picture`, async () => {
      const s = stream()
      await s.answerNext(view('A'))
      s.update({}, pic('A', 1))
      s.watch.adopt(browserStateOf(view('B')))
      s.watch.adopt(browserStateOf(view('A')))
      if (late !== 'picture only') s.update({ tabId: 'B', tab: view('B').tab }, late === 'metadata and picture' ? pic('B', 2) : undefined)
      else s.update({}, pic('B', 2))
      expect(s.summary()).toEqual(['A', 'docA', false])
      s.update({}, pic('A', 3))
      expect(s.summary()).toEqual(['A', 'docA', false])
      expect(s.live().stale).toBeUndefined()
      s.watch.stop()
    })
  }

  for (const between of ['a watch answered that was asked before the choice', 'a loading update', 'a live signal', 'an old picture', 'a tab operations update'] as const) {
    it(`keeps the chosen tab through ${between}, then late B metadata with its picture, and takes A’s next picture`, async () => {
      const s = stream()
      await s.answerNext(view('B'))
      s.update({}, pic('B', 1))
      if (between === 'a watch answered that was asked before the choice') s.watch.resize({ width: 500, fps: 5 })
      s.watch.adopt(browserStateOf(view('A')))
      if (between === 'a watch answered that was asked before the choice') await s.answerNext(view('B'))
      if (between === 'a loading update') s.update({ loading: true })
      if (between === 'a live signal') s.update({ live: true })
      if (between === 'an old picture') s.update({}, pic('B', 2))
      if (between === 'a tab operations update') s.update({ tabOperations: [] })
      expect(s.live().state!.tabId).toBe('A')
      s.update({ tabId: 'B', tab: view('B').tab }, pic('B', 3))
      expect(s.live().state!.tabId).toBe('A')
      s.update({}, pic('A', 4))
      expect(s.summary()).toEqual(['A', 'docA', false])
      s.watch.stop()
    })
  }

  it('takes a watch answered after the choice as the computer’s word, even naming the other tab', async () => {
    const s = stream()
    await s.answerNext(view('B'))
    s.update({}, pic('B', 1))
    s.watch.adopt(browserStateOf(view('A')))
    s.watch.resize({ width: 500, fps: 5 })
    await s.answerNext(view('B'))
    s.update({ tabId: 'B', tab: view('B').tab }, pic('B', 3))
    expect(s.summary()).toEqual(['B', 'docB', false])
    s.watch.stop()
  })

  it('takes the computer’s own later selection once it caught up, by naming the chosen tab or by a renewal after it', async () => {
    const s = stream()
    await s.answerNext(view('A'))
    s.watch.adopt(browserStateOf(view('B')))
    // The computer names B: caught up. The agent then moves the view to A: that stands.
    s.update({ tabId: 'B', tab: view('B').tab })
    s.update({ tabId: 'A', tab: view('A').tab }, pic('A', 2))
    expect(s.summary()).toEqual(['A', 'docA', false])
    // A choice the stream never echoes ends at the next renewal's answer, which stands whole.
    s.watch.adopt(browserStateOf(view('B')))
    s.watch.resize({ width: 300, fps: 5 })
    await s.answerNext(view('A'))
    expect(s.live().state!.tabId).toBe('A')
    s.watch.stop()
  })

  it('follows navigation within the shown tab, and keeps only a few page keys per listed tab', async () => {
    const s = stream()
    await s.answerNext(view('A'))
    for (let i = 0; i < 1000; i++) s.update({ tabId: 'A', tab: view('A', `A${i}`).tab }, pic(`A${i}`, i + 10))
    expect(s.summary()).toEqual(['A', 'docA999', false])
    const remembered = (s.watch as unknown as { pageTabs: Map<string, string> }).pageTabs
    expect(remembered.size).toBeLessThanOrEqual(4)
    // B closes: its keys go.
    s.update({ tabId: 'B', tab: view('B').tab })
    s.update({ tabId: 'A', tab: view('A', 'A999').tab, tabs: [two[0]] })
    expect([...remembered.values()]).not.toContain('B')
    s.watch.stop()
  })
})

describe('found on the real host (phone code over the engine wire)', () => {
  function controlled() {
    const holds: HoldRequest[] = []
    let releaseDone: () => void = () => undefined
    const control = new BrowserControl({
      transport: {
        hold: (request) => {
          holds.push(request)
          if (request.op === 'release') return new Promise((done) => { releaseDone = () => done({}) })
          return Promise.resolve(request.op === 'take' ? { hold: { id: 'h1', lastSeq: 0 } } : {})
        },
        send: async () => ({ acks: [], lastSeq: 0 }),
      },
      listener: () => undefined,
    })
    return { control, holds, finishRelease: () => releaseDone() }
  }

  it('gives back the hold the computer kept through a dropped link once a shared-pages view is back, before any new take', async () => {
    const { control, holds, finishRelease } = controlled()
    control.setPassiveReconnect(true)
    await control.take()
    control.disconnected()
    control.reconnected('this-view')
    expect(holds).toEqual([{ op: 'take', platform: 'other' }, { op: 'release', holdId: 'h1' }])
    expect(control.current.phase).toBe('view')
    // The person takes control at once: the take goes only after the release is answered (the id may be the same).
    const taking = control.take()
    await Promise.resolve()
    expect(holds).toHaveLength(2)
    finishRelease()
    await taking
    expect(holds.at(-1)).toEqual({ op: 'take', platform: 'other' })
    expect(control.current.phase).toBe('held')
    // A second drop and return without a hold gives nothing back twice.
    control.release()
    control.disconnected()
    control.reconnected('bot')
    expect(holds.filter((h) => h.op === 'release')).toHaveLength(2)
    control.dispose()
  })

  it('takes control again by itself on an older computer, and gives nothing back', async () => {
    const { control, holds } = controlled()
    await control.take()
    control.disconnected()
    control.reconnected('this-view')
    await Promise.resolve()
    expect(holds.map((h) => h.op)).toEqual(['take', 'take'])
    control.dispose()
  })

  it('shows a shared-pages browser closed once its last tab is gone, and leaves an older computer’s as it was', async () => {
    for (const pilot of [true, false]) {
      const { watch, handlers, seen } = watched({ ...VIEW, ...(pilot ? { tabOperations: ['show', 'new', 'close'] } : {}), tab: { url: 'https://a.test/', title: 'A' } })
      await Promise.resolve()
      handlers().update({ tabs: [], stalled: 'The tab closed.' })
      const state = seen.at(-1)!.state!
      expect([state.open, state.tabId, state.tab]).toEqual(pilot ? [false, undefined, undefined] : [true, 't1', { url: 'https://a.test/', title: 'A' }])
      watch.stop()
    }
  })
})

describe('what belongs to one tab (dialog, file picker, focus) across a Show', () => {
  const both = [{ id: 'A', url: 'http://127.0.0.1/form.html', title: 'A' }, { id: 'B', url: 'http://127.0.0.1/form.html', title: 'B' }]
  const ops = ['show', 'new', 'close']
  const page = (id: string, extra: Record<string, unknown> = {}) => ({ open: true, control: 'bot', loading: false, tabs: both, tabOperations: ops, tabId: id, tab: { ...both.find((t) => t.id === id)!, pageKey: `doc${id}` }, ...extra })
  const pic = (key: string, n: number) => ({ bytes: new Uint8Array([n]), type: 'image/jpeg', width: 400, height: 300, at: n, id: n, pageKey: `doc${key}`, viewport: { width: 400, height: 300 } })
  const dialog = { type: 'alert', message: 'Hello from the page' }
  const chooser = { multiple: false, site: '127.0.0.1' }
  const focus = { kind: 'text', generation: 7 }

  /** A watch whose watches are answered by hand, in the stream's order (`answer`), each with the browser given. */
  function hand() {
    let handlers: ThreadViewHandlers | undefined
    const waiting: Array<(view: Record<string, unknown>) => void> = []
    const seen: LiveBrowser[] = []
    const watch = new ThreadBrowserWatch('th1', { width: 400, fps: 5 }, (live) => seen.push(live), (_id, _w, h) => {
      handlers = h
      return { watch: () => new Promise<void>((done) => waiting.push((view) => { h.answer(view); done() })), close: () => undefined } as never
    })
    const answer = async (view: Record<string, unknown>) => { waiting.shift()!(view); await Promise.resolve(); await Promise.resolve() }
    return { watch, seen, update: (e: Record<string, unknown>, p?: ReturnType<typeof pic>) => handlers!.update(e, p), answer, ended: (error: NetError) => handlers!.ended(error) }
  }
  const onB = (seen: LiveBrowser[], from: number, key: 'dialog' | 'chooser' | 'focus') => seen.slice(from).some((l) => l.state?.tabId === 'B' && l.state[key] !== undefined)

  for (const key of ['dialog', 'chooser', 'focus'] as const) {
    const value = key === 'dialog' ? dialog : key === 'chooser' ? chooser : focus
    for (const order of ['untagged', 'tagged with A'] as const) {
      it(`never puts A’s ${key} on B, even for a moment, when it comes ${order} after Show B; B’s own then applies`, async () => {
        const s = hand()
        await s.answer(page('A'))
        s.update({}, pic('A', 1))
        s.watch.adopt(browserStateOf(page('B')))
        const from = s.seen.length
        s.update({ [key]: value, ...(order === 'tagged with A' ? { tabId: 'A' } : {}) })
        s.update({ tabs: both, tabOperations: ops })
        expect(onB(s.seen, from, key)).toBe(false)
        // The stream names B: from here on what it says is B's.
        s.update({ tabId: 'B', tab: page('B').tab })
        s.update({}, pic('B', 2))
        expect(s.seen.at(-1)!.state![key]).toBeUndefined()
        expect(showsOtherPage(s.seen.at(-1)!.state!, s.seen.at(-1)!.picture!)).toBe(false)
        s.update({ [key]: value })
        expect(s.seen.at(-1)!.state![key]).toBeDefined()
        s.watch.stop()
      })
    }
  }

  it('keeps B’s own dialog from the Show answer through a late clearing and a stale answer of A, and renews to the truth', async () => {
    const s = hand()
    await s.answer(page('A', { dialog }))
    s.watch.resize({ width: 300, fps: 5 })
    s.watch.adopt(browserStateOf(page('B', { dialog: { type: 'confirm', message: 'B asks' } })))
    // A's dialog answered on A: its clearing comes late, untagged; then the watch asked before the Show answers with A.
    s.update({ dialog: null })
    await s.answer(page('A', { dialog, focus }))
    const state = s.seen.at(-1)!.state!
    expect([state.tabId, state.dialog?.message, state.focus]).toEqual(['B', 'B asks', undefined])
    // A renewal asked after the Show answers whole: its word stands.
    s.watch.resize({ width: 320, fps: 5 })
    await s.answer(page('B'))
    expect(s.seen.at(-1)!.state!.dialog).toBeUndefined()
    s.watch.stop()
  })

  it('applies a same-tab dialog at once after an answer that keeps the shown tab, and a switch the stream sends before the answer', async () => {
    const s = hand()
    await s.answer(page('A'))
    // Close of another tab: the shown tab stays, nothing is held back.
    s.watch.adopt(browserStateOf(page('A')))
    s.update({ dialog })
    expect(s.seen.at(-1)!.state!.dialog?.message).toBe(dialog.message)
    s.update({ dialog: null })
    // The stream says B first (the computer made the Show), then B's dialog, then the Show's answer: nothing waits.
    s.update({ tabId: 'B', tab: page('B').tab })
    s.update({ chooser })
    expect(s.seen.at(-1)!.state!.chooser).toEqual(chooser)
    s.watch.adopt(browserStateOf(page('B', { chooser })))
    s.update({ focus })
    expect(s.seen.at(-1)!.state!.focus).toEqual(focus)
    s.watch.stop()
  })

  it('forgets a choice the stream had not confirmed when the link drops: the next stream’s events apply', async () => {
    const s = hand()
    await s.answer(page('A'))
    s.watch.adopt(browserStateOf(page('B')))
    s.ended(new NetError('peer_offline'))
    await new Promise((done) => setTimeout(done, 1100))
    await s.answer(page('B'))
    s.update({ dialog })
    expect(s.seen.at(-1)!.state!.dialog?.message).toBe(dialog.message)
    s.watch.stop()
  })
})

describe('a Show answer that comes after the stream already reached that tab', () => {
  const both = [{ id: 'A', url: 'http://127.0.0.1/form.html', title: 'A' }, { id: 'B', url: 'http://127.0.0.1/form.html', title: 'B' }]
  const ops = ['show', 'new', 'close']
  const page = (id: string, key = `doc${id}`, extra: Record<string, unknown> = {}) => ({ open: true, control: 'bot', loading: false, tabs: both, tabOperations: ops, tabId: id, tab: { ...both.find((t) => t.id === id)!, pageKey: key }, ...extra })
  const pic = (key: string, n: number) => ({ bytes: new Uint8Array([n]), type: 'image/jpeg', width: 400, height: 300, at: n, id: n, pageKey: key, viewport: { width: 400, height: 300 } })
  const alert = { type: 'alert', message: 'from beta' }
  function open() {
    let h: ThreadViewHandlers | undefined
    const seen: LiveBrowser[] = []
    const watch = new ThreadBrowserWatch('th1', { width: 400, fps: 5 }, (l) => seen.push(l), (_t, _w, handlers) => {
      h = handlers
      return { watch: async () => { handlers.answer(page('A')) }, close: () => undefined } as never
    })
    return { watch, last: () => seen.at(-1)!, update: (e: Record<string, unknown>, p?: ReturnType<typeof pic>) => h!.update(e, p), ended: (e: NetError) => h!.ended(e) }
  }

  for (const marked of [true, false]) {
    it(`keeps B’s document, picture and alert the stream gave before the answer${marked ? '' : ' (an answer without a mark)'}, and takes its tabs and offer`, async () => {
      const s = open()
      await Promise.resolve()
      s.update({}, pic('docA', 1))
      const sentAt = marked ? s.watch.mark() : undefined
      // The stream reaches B first: its document, a picture of it, and B's own alert.
      s.update({ tabId: 'B', tab: page('B', 'placeholderB').tab })
      s.update({ tab: page('B').tab })
      s.update({}, pic('docB', 2))
      s.update({ dialog: alert })
      const answer = browserStateOf(page('B', 'placeholderB', { tabs: [...both, { id: 'C', url: 'http://127.0.0.1/c.html', title: 'C' }] }))
      s.watch.adopt(answer, sentAt)
      const state = s.last().state!
      expect([state.tabId, state.tab?.pageKey, state.dialog?.message, state.tabs.length]).toEqual(['B', 'docB', 'from beta', 3])
      expect(showsOtherPage(state, s.last().picture!)).toBe(false)
      expect(s.last().stale).toBeUndefined()
      // Nothing is left waiting on B: the stream's next news of the page applies.
      s.update({ dialog: null })
      expect(s.last().state!.dialog).toBeUndefined()
      s.watch.stop()
    })
  }

  it('does not bring back a prompt the stream cancelled before the answer, nor undo a same-tab navigation', async () => {
    const s = open()
    await Promise.resolve()
    s.update({ tabId: 'B', tab: page('B').tab }, pic('docB', 2))
    const sentAt = s.watch.mark()
    s.update({ dialog: alert })
    s.update({ dialog: null })
    s.update({ tab: page('B', 'docB2').tab }, pic('docB2', 3))
    s.watch.adopt(browserStateOf(page('B', 'docB', { dialog: alert })), sentAt)
    const state = s.last().state!
    expect([state.tab?.pageKey, state.dialog]).toEqual(['docB2', undefined])
    expect(showsOtherPage(state, s.last().picture!)).toBe(false)
    s.watch.stop()
  })

  it('takes the answer’s page when it is newer than what the stream said, and still protects a switch the stream has not reached', async () => {
    const s = open()
    await Promise.resolve()
    s.update({ tabId: 'B', tab: page('B').tab, dialog: alert }, pic('docB', 2))
    // Answered after the stream's news: the answer's own word on B's page stands (its alert was answered).
    s.watch.adopt(browserStateOf(page('B')), s.watch.mark())
    expect(s.last().state!.dialog).toBeUndefined()
    // Show A, not yet on the stream: B's late page news never lands on A.
    s.watch.adopt(browserStateOf(page('A')), s.watch.mark())
    s.update({ dialog: alert })
    expect([s.last().state!.tabId, s.last().state!.dialog]).toEqual(['A', undefined])
    s.watch.stop()
  })

  it('forgets where the stream was when it drops: the next stream’s answer stands whole', async () => {
    const s = open()
    await Promise.resolve()
    s.update({ tabId: 'B', tab: page('B').tab, dialog: alert }, pic('docB', 2))
    s.ended(new NetError('peer_offline'))
    s.watch.adopt(browserStateOf(page('B', 'docB', { dialog: { type: 'confirm', message: 'from the answer' } })), undefined)
    expect(s.last().state!.dialog?.message).toBe('from the answer')
    s.watch.stop()
  })
})

describe('this phone’s access to a computer’s threads (bridge.access.mine)', () => {
  it('reads work as use, its absence as view, an older answer as unknown, and asks again after no answer', async () => {
    const answers: unknown[] = [{ v: 1, threads: true, work: false }, { v: 1, threads: true, work: true }, { v: 1 }]
    let fail = true
    const link = { rpc: vi.fn(async (method: string) => {
      if (method !== 'bridge.access.mine') throw new NetError('forbidden')
      if (fail) { fail = false; throw new NetError('peer_offline') }
      return answers.shift()
    }) }
    // No answer is not a refusal: unknown, and the next screen asks again.
    const panels = new SessionThreadPanels(link)
    expect(await panels.browserAccess()).toBe('unknown')
    expect(await panels.browserAccess()).toBe('view')
    // Asked once per session (a changed role ends the session): the same answer while it lasts.
    expect(await panels.browserAccess()).toBe('view')
    expect(await new SessionThreadPanels(link).browserAccess()).toBe('use')
    expect(await new SessionThreadPanels(link).browserAccess()).toBe('unknown')
  })
})

describe('the last tab closed, and what comes late or after', () => {
  const ops = ['show', 'new', 'close']
  const A = { id: 'tA', url: 'http://127.0.0.1/a', title: 'A' }
  const B = { id: 'tB', url: 'http://127.0.0.1/b', title: 'B' }
  const page = (tab: typeof A, extra: Record<string, unknown> = {}) => ({ open: true, control: 'bot', loading: false, tabOperations: ops, tabs: [tab], tabId: tab.id, tab: { url: tab.url, title: tab.title, pageKey: `k${tab.title}` }, ...extra })
  const pic = (key: string, n: number) => ({ bytes: new Uint8Array([n]), type: 'image/jpeg', width: 400, height: 300, at: n, id: n, pageKey: key, viewport: { width: 400, height: 300 } })
  function opened(view: Record<string, unknown> = page(A)) {
    let h: ThreadViewHandlers | undefined
    const seen: LiveBrowser[] = []
    const watch = new ThreadBrowserWatch('th1', { width: 400, fps: 5 }, (l) => seen.push(l), (_t, _w, handlers) => {
      h = handlers
      return { watch: async () => { handlers.answer(view) }, close: () => undefined } as never
    })
    return { watch, last: () => seen.at(-1)!, update: (e: Record<string, unknown>, p?: ReturnType<typeof pic>) => h!.update(e, p), answer: (v: Record<string, unknown>) => h!.answer(v) }
  }
  const closedNow = (l: LiveBrowser) => [l.state!.open, l.state!.tabs.length, l.state!.tabId ?? null, l.picture ?? null, l.state!.dialog ?? null, l.state!.closePrompt ?? null]

  for (const how of ['the Close answer', 'the stream'] as const) {
    it(`stays closed after ${how} says so, through a late picture and late news of the closed tab`, async () => {
      const s = opened(page(A, { dialog: { type: 'alert', message: 'A asks' }, closePrompt: { tabId: 'tA', reason: 'stalled' } }))
      await Promise.resolve()
      s.update({ tabId: 'tA' }, pic('kA', 1))
      const sentAt = s.watch.mark()
      if (how === 'the Close answer') s.watch.adopt(browserStateOf({ open: false, control: 'bot', tabs: [], tabOperations: ops }), sentAt)
      else s.update({ tabs: [], control: 'bot', holder: 'bot', tabOperations: ops })
      expect(closedNow(s.last())).toEqual([false, 0, null, null, null, null])
      s.update({ tabId: 'tA' }, pic('kA', 2))
      s.update({}, pic('kA', 3))
      s.update({ tabId: 'tA', dialog: { type: 'alert', message: 'late' }, tab: { url: A.url, title: 'A', pageKey: 'kA' } })
      expect(closedNow(s.last())).toEqual([false, 0, null, null, null, null])
      s.watch.stop()
    })
  }

  it('opens again as the real host sends it: an empty list, a new list, the new tab named, then its picture', async () => {
    const s = opened()
    await Promise.resolve()
    s.update({}, pic('kA', 1))
    s.update({ tabs: [], tabOperations: ops })
    s.update({ tabs: [B], tabOperations: ops })
    expect(s.last().state!.open).toBe(true)
    s.update({ tabId: 'tB', tab: { url: B.url, title: 'B', pageKey: 'kB' } })
    s.update({}, pic('kA', 2))
    expect(s.last().picture).toBeUndefined()
    s.update({}, pic('kB', 3))
    const l = s.last()
    expect([l.state!.open, l.state!.tabId, l.picture?.id, showsOtherPage(l.state!, l.picture!)]).toEqual([true, 'tB', 3, false])
    // A's late picture never replaces B's.
    s.update({}, pic('kA', 4))
    expect(s.last().picture?.id).toBe(3)
    s.watch.stop()
  })

  it('opens again from one event (list, name and picture together)', async () => {
    const s = opened()
    await Promise.resolve()
    s.update({ tabs: [], tabOperations: ops })
    s.update({ tabs: [B], tabId: 'tB', tab: { url: B.url, title: 'B', pageKey: 'kB' }, tabOperations: ops }, pic('kB', 5))
    expect([s.last().state!.open, s.last().state!.tabId, s.last().picture?.id]).toEqual([true, 'tB', 5])
    s.watch.stop()
  })

  it('keeps a page the stream opened after a Close went, when that Close answers late with no tabs', async () => {
    const s = opened()
    await Promise.resolve()
    const sentAt = s.watch.mark()
    s.update({ tabs: [], tabOperations: ops })
    s.update({ tabs: [B], tabId: 'tB', tab: { url: B.url, title: 'B', pageKey: 'kB' }, tabOperations: ops }, pic('kB', 6))
    s.watch.adopt(browserStateOf({ open: false, control: 'bot', tabs: [], tabOperations: ops }), sentAt)
    expect([s.last().state!.open, s.last().state!.tabId, s.last().picture?.id]).toEqual([true, 'tB', 6])
    s.watch.stop()
  })

  it('never lets an older empty list wipe a tab a newer New opened, and closes on a real one later', async () => {
    const s = opened()
    await Promise.resolve()
    s.update({ tabs: [], tabOperations: ops })
    const sentAt = s.watch.mark()
    s.watch.adopt(browserStateOf(page(B)), sentAt)
    // Sent before the New: an empty list again.
    s.update({ tabs: [], tabOperations: ops })
    expect([s.last().state!.open, s.last().state!.tabId]).toEqual([true, 'tB'])
    s.update({ tabs: [B], tabOperations: ops }, pic('kB', 7))
    expect(s.last().picture?.id).toBe(7)
    s.update({ tabs: [], tabOperations: ops })
    expect(s.last().state!.open).toBe(false)
    s.watch.stop()
  })

  it('leaves an older computer’s browser as its own word says, and forgets the closed pages with the stream', async () => {
    const s = opened({ ...page(A), tabOperations: undefined })
    await Promise.resolve()
    s.update({ tabs: [] }, pic('kA', 1))
    expect(s.last().state!.open).toBe(true)
    s.watch.stop()
  })

  it('ends control when the browser closes, gives the hold back, and never takes it again by itself', async () => {
    const holds: HoldRequest[] = []
    const control = new BrowserControl({ transport: { hold: async (r) => { holds.push(r); return r.op === 'take' ? { hold: { id: 'h1', lastSeq: 0 } } : {} }, send: async () => ({ acks: [], lastSeq: 0 }) }, listener: () => undefined })
    await control.take()
    control.closed()
    expect(control.current).toMatchObject({ phase: 'view', ended: 'closed' })
    control.disconnected()
    control.reconnected('bot')
    await Promise.resolve()
    expect(holds).toEqual([{ op: 'take', platform: 'other' }, { op: 'release', holdId: 'h1' }])
    control.dispose()
  })
})

describe('a list sent before the last close, arriving after it', () => {
  it('neither opens the browser nor lists the closed tab again; a new tab beside it still shows', async () => {
    const ops = ['show', 'new', 'close']
    const A = { id: 'tA', url: 'http://127.0.0.1/a', title: 'A' }
    const N = { id: 'tN', url: 'http://127.0.0.1/n', title: 'N' }
    let h: ThreadViewHandlers | undefined
    const seen: LiveBrowser[] = []
    const watch = new ThreadBrowserWatch('th1', { width: 400, fps: 5 }, (l) => seen.push(l), (_t, _w, handlers) => {
      h = handlers
      return { watch: async () => { handlers.answer({ open: true, control: 'bot', tabOperations: ops, tabs: [A], tabId: 'tA', tab: { url: A.url, title: 'A', pageKey: 'kA' } }) }, close: () => undefined } as never
    })
    await Promise.resolve()
    h!.update({ tabs: [], tabOperations: ops })
    h!.update({ tabs: [A], tabOperations: ops })
    expect([seen.at(-1)!.state!.open, seen.at(-1)!.state!.tabs.length]).toEqual([false, 0])
    h!.update({ tabs: [A, N], tabOperations: ops })
    expect([seen.at(-1)!.state!.open, seen.at(-1)!.state!.tabs.map((t) => t.id)]).toEqual([true, ['tN']])
    watch.stop()
  })
})

describe('closing and opening against renewals and replies in either order', () => {
  const ops = ['show', 'new', 'close']
  const T1 = { id: 't1', url: 'https://a.test/', title: 'A' }
  const T2 = { id: 't2', url: 'https://b.test/', title: 'B' }
  const closed = { open: false, control: 'bot', tabs: [], tabOperations: ops }
  const page = (t: typeof T1, title = t.title) => ({ open: true, control: 'bot', tabOperations: ops, tabs: [{ ...t, title }], tabId: t.id, tab: { url: t.url, title, pageKey: `k${t.id}` } })
  const pic = (key: string, n: number) => ({ bytes: new Uint8Array([n]), type: 'image/jpeg', width: 400, height: 300, at: n, id: n, pageKey: key, viewport: { width: 400, height: 300 } })
  const see = (l: LiveBrowser) => [l.state?.open, l.state?.tabId ?? null, l.picture?.id ?? null]
  /** A watch whose answers come only when the test lets each one go, in the order the watches went. */
  function stream(first: Record<string, unknown>) {
    let h: ThreadViewHandlers | undefined
    const seen: LiveBrowser[] = []
    const answers: Array<(view: Record<string, unknown>) => void> = []
    const watch = new ThreadBrowserWatch('th1', { width: 400, fps: 5 }, (l) => seen.push(l), (_t, _w, handlers) => {
      h = handlers
      return { watch: () => new Promise<void>((done) => answers.push((view) => { handlers.answer(view); done() })), close: () => undefined } as never
    })
    const answer = async (view: Record<string, unknown>) => { answers.shift()!(view); await Promise.resolve(); await Promise.resolve() }
    return { watch, last: () => seen.at(-1)!, update: (e: Record<string, unknown>, p?: ReturnType<typeof pic>) => h!.update(e, p), answer, first: () => answer(first) }
  }

  it('clears the picture and page of a tab that closed before it was listed, once the stream or a renewal says closed', async () => {
    for (const how of ['stream', 'renewal'] as const) {
      const s = stream(closed)
      await s.first()
      s.watch.adopt(browserStateOf(page(T1)), s.watch.mark())
      s.update({ tabId: 't1', tab: page(T1).tab }, pic('kt1', 1))
      if (how === 'stream') s.update({ tabs: [], tabOperations: ops })
      else { s.watch.resize({ width: 700, fps: 5 }); await s.answer(closed) }
      expect(see(s.last())).toEqual([false, null, null])
      // The next page never shows the closed one's picture.
      s.update({ tabs: [T2], tabId: 't2', tab: page(T2).tab })
      expect(s.last().picture).toBeUndefined()
      s.update({}, pic('kt2', 2))
      expect(see(s.last())).toEqual([true, 't2', 2])
      s.watch.stop()
    }
  })

  it('keeps a New’s tab through an empty answer to a watch sent before it, and through overlapping older answers; a newer one closes', async () => {
    const s = stream(closed)
    await s.first()
    s.watch.resize({ width: 600, fps: 5 })
    s.watch.resize({ width: 650, fps: 5 })
    s.watch.adopt(browserStateOf(page(T1)), s.watch.mark())
    await s.answer(closed)
    await s.answer(closed)
    expect(see(s.last())).toEqual([true, 't1', null])
    s.update({ tabId: 't1' }, pic('kt1', 1))
    expect(see(s.last())).toEqual([true, 't1', 1])
    // Asked after the New: the computer's word. Closed now, it closes.
    s.watch.resize({ width: 700, fps: 5 })
    await s.answer(closed)
    expect(see(s.last())).toEqual([false, null, null])
    s.watch.stop()
  })

  it('closes on the Close reply though the stream retitled the same tab meanwhile, and keeps a tab first seen after the Close went', async () => {
    const s = stream(page(T1))
    await s.first()
    s.update({ tabId: 't1' }, pic('kt1', 1))
    const sent = s.watch.mark()
    s.update({ tabs: [{ ...T1, title: 'changed' }], tabOperations: ops })
    s.watch.adopt(browserStateOf(closed), sent)
    expect(see(s.last())).toEqual([false, null, null])
    // Opposite: a newer tab opens elsewhere before the Close answers; the late Close keeps it.
    const s2 = stream(page(T1))
    await s2.first()
    const sent2 = s2.watch.mark()
    s2.update({ tabs: [], tabOperations: ops })
    s2.update({ tabs: [T2], tabId: 't2', tab: page(T2).tab }, pic('kt2', 3))
    s2.watch.adopt(browserStateOf(closed), sent2)
    expect(see(s2.last())).toEqual([true, 't2', 3])
    s.watch.stop()
    s2.watch.stop()
  })
})

describe('asks for a person and a deliberate Resume', () => {
  const ops = ['show', 'new', 'close']
  const T1 = { id: 't1', url: 'https://a.test/', title: 'A' }
  const T2 = { id: 't2', url: 'https://b.test/', title: 'B' }
  const asks = [{ tabId: 't1', requestId: 'r1', reason: 'Sign in' }, { tabId: 't2', requestId: 'r2', reason: 'Sign in' }]
  const view = (extra: Record<string, unknown> = {}) => ({ open: true, control: 'owner', tabOperations: ops, tabs: [T1, T2], tabId: 't1', tab: { url: T1.url, title: 'A', pageKey: 'k1' }, hostAsks: asks, ask: { tabId: 't1', requestId: 'r1' }, asks: 'Sign in', ...extra })

  it('reads every open ask (two with the same reason too), the shown page’s ask, and their changes and clearing', async () => {
    const full = browserStateOf(view())
    expect([full.hostAsks?.map((a) => a.requestId), full.ask, full.asks]).toEqual([['r1', 'r2'], { tabId: 't1', requestId: 'r1' }, 'Sign in'])
    expect(browserStateOf(view({ ask: undefined })).ask).toBeUndefined()
    const { watch, handlers, seen } = watched(view())
    await Promise.resolve()
    handlers().update({ loading: false })
    expect(seen.at(-1)!.state!.hostAsks).toHaveLength(2)
    handlers().update({ hostAsks: [asks[1]], ask: null, asks: null })
    expect([seen.at(-1)!.state!.hostAsks, seen.at(-1)!.state!.ask, seen.at(-1)!.state!.asks]).toEqual([[asks[1]], undefined, undefined])
    // A page no longer listed takes its ask with it; the last close clears them all.
    handlers().update({ tabs: [T1] })
    expect(seen.at(-1)!.state!.hostAsks).toEqual([])
    handlers().update({ hostAsks: [asks[0]] })
    handlers().update({ tabs: [], tabOperations: ops })
    expect(seen.at(-1)!.state!.hostAsks).toEqual([])
    handlers().update({ hostAsks: [] })
    expect(seen.at(-1)!.state!.hostAsks).toEqual([])
    watch.stop()
  })

  it('never takes the page before’s ask as the one of a page this view just showed: it keeps naming its own tab', async () => {
    const { watch, handlers, seen } = watched(view())
    await Promise.resolve()
    watch.adopt(browserStateOf(view({ tabId: 't2', tab: { url: T2.url, title: 'B', pageKey: 'k2' }, ask: undefined, asks: undefined })), watch.mark())
    handlers().update({ ask: { tabId: 't1', requestId: 'r1' }, asks: 'Sign in' })
    // Shown on t2; the ask names t1, so neither its line nor Resume is offered on t2.
    expect([seen.at(-1)!.state!.tabId, seen.at(-1)!.state!.ask?.tabId]).toEqual(['t2', 't1'])
    watch.stop()
  })

  it('names the resume row by its route on each computer, and calls it with the view, hold and ask', async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = []
    let routed: Record<string, number> = { 'browser.view.get': 1 }
    const link = { rpc: vi.fn(async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params })
      if (method === 'net.info') return { routed }
      return { ok: true, result: { browser: view({ hostAsks: [asks[1]], ask: undefined }) } }
    }) }
    expect(await new SessionThreadPanels(link).browserResume()).toBe(false)
    routed = { 'browser.view.get': 1, 'browser.view.resume': 1 }
    const panels = new SessionThreadPanels(link)
    expect(await panels.browserResume()).toBe(true)
    const answer = await panels.resumeBrowser('th1', 'v1', 'h1', 'r1')
    expect(calls.at(-1)).toEqual({ method: 'routed.browser.view.resume', params: { threadId: 'th1', viewId: 'v1', holdId: 'h1', requestId: 'r1' } })
    expect(answer.state.hostAsks).toEqual([asks[1]])
    const botCalls: Array<{ method: string; params: Record<string, unknown> }> = []
    const bots = new SessionBotBrowsers(async (method, params) => { botCalls.push({ method, params }); return { browser: view() } }, async () => ({ 'bots.browser.get': 1, 'bots.browser.resume': 1 }))
    expect(await bots.browserResume()).toBe(true)
    await bots.resumeBrowser('b1', 'v1', 'h1', 'r1')
    expect(botCalls).toEqual([{ method: 'bots.browser.resume', params: { botId: 'b1', viewId: 'v1', holdId: 'h1', requestId: 'r1' } }])
    expect(await new SessionBotBrowsers(async () => undefined, async () => ({ 'bots.browser.get': 1 })).browserResume()).toBe(false)
  })
})

describe('BrowserControl.resume', () => {
  function control(sendDelay?: Promise<void>) {
    const holds: HoldRequest[] = []
    const order: string[] = []
    const made = new BrowserControl({
      transport: {
        hold: async (r) => { holds.push(r); order.push(`hold:${r.op}`); return r.op === 'take' ? { hold: { id: 'h1', lastSeq: 0 } } : {} },
        send: async (_h, inputs) => { if (sendDelay) await sendDelay; order.push('send'); return { acks: inputs.map((i) => ({ seq: i.seq, status: 'applied' as const })), lastSeq: inputs.at(-1)!.seq } },
      },
      listener: () => undefined,
    })
    return { made, holds, order }
  }

  it('answers input already taken first, then resumes with this hold, then gives back that same hold', async () => {
    let letGo: () => void = () => undefined
    const { made, holds, order } = control(new Promise<void>((done) => { letGo = done }))
    await made.take()
    made.setInputReady(true)
    made.send({ kind: 'reload' })
    const call = vi.fn(async (holdId: string) => { order.push(`resume:${holdId}`) })
    const resumed = made.resume('r1', call)
    await new Promise((done) => setTimeout(done, 30))
    expect(call).not.toHaveBeenCalled()
    letGo()
    expect(await resumed).toBe(true)
    expect(order).toEqual(['hold:take', 'send', 'resume:h1', 'hold:release'])
    expect(holds.at(-1)).toEqual({ op: 'release', holdId: 'h1' })
    expect(made.current.phase).toBe('view')
  })

  it('keeps control and says why on a refusal or an unknown outcome, and never sends it again', async () => {
    for (const [error, note, phase] of [
      [new NetError('stale_ask'), 'The agent no longer asks on this page.', 'held'],
      [new NetError('deadline_exceeded'), RESUME_UNKNOWN_TEXT, 'held'],
      [new NetError('forbidden'), CONTROL_VIEW_ONLY_TEXT, 'held'],
      [new NetError('hold_ended'), undefined, 'view'],
    ] as const) {
      const { made, holds } = control()
      await made.take()
      const call = vi.fn(async () => { throw error })
      expect(await made.resume('r1', call)).toBe(false)
      expect(call).toHaveBeenCalledTimes(1)
      expect([made.current.phase, made.current.note]).toEqual([phase, note])
      expect(holds.filter((h) => h.op === 'release')).toEqual([])
      made.dispose()
    }
  })

  it('gives back nothing when the link dropped or another hold replaced this one while the Resume was on its way', async () => {
    for (const how of ['dropped', 'replaced'] as const) {
      const { made, holds } = control()
      await made.take()
      let answer: () => void = () => undefined
      const resumed = made.resume('r1', () => new Promise<void>((done) => { answer = done }))
      await new Promise((done) => setTimeout(done, 0))
      if (how === 'dropped') made.disconnected()
      else made.adoptHold({ id: 'h2', lastSeq: 0 })
      answer()
      expect(await resumed).toBe(true)
      expect(holds.filter((h) => h.op === 'release')).toEqual([])
      // A second Resume while one is on its way is not sent.
      made.dispose()
    }
    const { made } = control()
    await made.take()
    const call = vi.fn(() => new Promise<void>(() => undefined))
    void made.resume('r1', call)
    await new Promise((done) => setTimeout(done, 0))
    expect(await made.resume('r1', call)).toBe(false)
    expect(call).toHaveBeenCalledTimes(1)
  })
})

describe('an ask told before the stream names the tab it is on', () => {
  const ops = ['show', 'new', 'close']
  const T1 = { id: 'tab_1', url: 'https://example.test/tab_1', title: 'Page tab_1' }
  const T2 = { id: 'tab_2', url: 'https://example.test/tab_2', title: 'Page tab_2' }
  const ASKS = [{ requestId: 'ask_2', tabId: 'tab_2', reason: 'Check the form' }, { requestId: 'ask_1', tabId: 'tab_1', reason: 'Check the form' }]
  const view = { open: true, control: 'bot', tabOperations: ops, tabs: [T1, T2], tabId: 'tab_1', tab: { url: T1.url, title: T1.title, pageKey: 'k1' }, hostAsks: [ASKS[0]] }
  const told = { hostAsks: ASKS.slice(0, 1), ask: { tabId: 'tab_2', requestId: 'ask_2' }, asks: 'Check the form' }
  const named = { tabId: 'tab_2', tab: { url: T2.url, title: T2.title, pageKey: 'k2' } }
  const pic = { bytes: new Uint8Array([2]), type: 'image/jpeg', width: 400, height: 300, at: 2, id: 2, pageKey: 'k2', viewport: { width: 400, height: 300 } }
  const askOf = (l: LiveBrowser) => [l.state!.tabId, l.state!.ask?.requestId ?? null, l.state!.asks ?? null]

  for (const how of ['the agent moved the view', 'this phone showed it'] as const) {
    for (const order of ['ask, then tab', 'tab, then ask', 'one event'] as const) {
      it(`keeps the ask of tab_2 (${how}; ${order})`, async () => {
        const { watch, handlers, seen } = watched(view)
        await Promise.resolve()
        if (how === 'this phone showed it') watch.adopt(browserStateOf({ ...view, tabId: 'tab_2', tab: named.tab }), watch.mark())
        if (order === 'ask, then tab') { handlers().update(told); handlers().update(named, pic) }
        if (order === 'tab, then ask') { handlers().update(named, pic); handlers().update(told) }
        if (order === 'one event') handlers().update({ ...told, ...named }, pic)
        expect(askOf(seen.at(-1)!)).toEqual(['tab_2', 'ask_2', 'Check the form'])
        watch.stop()
      })
    }
  }

  it('drops the ask with the last close', async () => {
    const { watch, handlers, seen } = watched(view)
    await Promise.resolve()
    handlers().update(told)
    handlers().update({ tabs: [], tabOperations: ops })
    expect([seen.at(-1)!.state!.ask, seen.at(-1)!.state!.asks, seen.at(-1)!.state!.hostAsks]).toEqual([undefined, undefined, []])
    watch.stop()
  })
})

describe('numbered tab lists (tabRevision)', () => {
  const ops = ['show', 'new', 'close']
  const A = { id: 'tA', url: 'http://127.0.0.1/a', title: 'A' }
  const B = { id: 'tB', url: 'http://127.0.0.1/b', title: 'B' }
  const page = (tab: typeof A, rev: number, extra: Record<string, unknown> = {}) => ({ open: true, control: 'bot', tabOperations: ops, tabs: [tab], tabRevision: rev, tabId: tab.id, tab: { url: tab.url, title: tab.title, pageKey: `k${tab.title}` }, ...extra })
  const closed = (rev: number) => ({ open: false, control: 'bot', tabs: [], tabOperations: ops, tabRevision: rev })
  const pic = (key: string, n: number) => ({ bytes: new Uint8Array([n]), type: 'image/jpeg', width: 400, height: 300, at: n, id: n, pageKey: key, viewport: { width: 400, height: 300 } })
  function stream(first: Record<string, unknown>) {
    let h: ThreadViewHandlers | undefined
    const seen: LiveBrowser[] = []
    const answers: Array<(view: Record<string, unknown>) => void> = []
    const watch = new ThreadBrowserWatch('th1', { width: 400, fps: 5 }, (l) => seen.push(l), (_t, _w, handlers) => {
      h = handlers
      return { watch: () => new Promise<void>((done) => answers.push((view) => { handlers.answer(view); done() })), close: () => undefined } as never
    })
    const answer = async (view: Record<string, unknown>) => { answers.shift()!(view); await Promise.resolve(); await Promise.resolve() }
    return { watch, last: () => seen.at(-1)!, update: (e: Record<string, unknown>, p?: ReturnType<typeof pic>) => h!.update(e, p), answer, first: () => answer(first) }
  }
  const see = (l: LiveBrowser) => [l.state!.open, l.state!.tabs.map((t) => t.id), l.state!.tabId ?? null]

  it('never takes an older list from an update, and takes a newer one at once', async () => {
    const s = stream(page(A, 5))
    await s.first()
    s.update({ tabs: [], tabRevision: 4, tabOperations: ops })
    expect(see(s.last())).toEqual([true, ['tA'], 'tA'])
    s.update({ tabs: [A, B], tabRevision: 6 })
    expect(see(s.last())).toEqual([true, ['tA', 'tB'], 'tA'])
    s.watch.stop()
  })

  it('never takes an older list from a full answer (a renewal sent before New), and a newer closed one closes', async () => {
    const s = stream(closed(1))
    await s.first()
    s.watch.resize({ width: 600, fps: 5 })
    s.watch.adopt(browserStateOf(page(A, 2)), s.watch.mark())
    await s.answer(closed(1))
    expect(see(s.last())).toEqual([true, ['tA'], 'tA'])
    s.update({ tabId: 'tA' }, pic('kA', 1))
    s.watch.resize({ width: 700, fps: 5 })
    await s.answer(closed(3))
    expect([...see(s.last()), s.last().picture ?? null]).toEqual([false, [], null, null])
    s.watch.stop()
  })

  it('keeps an empty list from before a New out, and a late list that still names a closed tab', async () => {
    const s = stream(closed(1))
    await s.first()
    s.watch.adopt(browserStateOf(page(B, 3)), s.watch.mark())
    s.update({ tabs: [], tabRevision: 2, tabOperations: ops })
    expect(see(s.last())).toEqual([true, ['tB'], 'tB'])
    s.update({ tabs: [], tabRevision: 4, tabOperations: ops })
    expect(see(s.last())[0]).toBe(false)
    s.update({ tabs: [B], tabRevision: 3, tabOperations: ops })
    expect(see(s.last())).toEqual([false, [], null])
    s.watch.stop()
  })

  it('weighs a late Close reply by its number: a retitle before it does not stop it, a reopen after it does', async () => {
    const s = stream(page(A, 1))
    await s.first()
    const sent = s.watch.mark()
    s.update({ tabs: [{ ...A, title: 'changed' }], tabRevision: 2 })
    s.watch.adopt(browserStateOf(closed(3)), sent)
    expect(see(s.last())).toEqual([false, [], null])
    const s2 = stream(page(A, 1))
    await s2.first()
    const sent2 = s2.watch.mark()
    s2.update({ tabs: [], tabRevision: 2, tabOperations: ops })
    s2.update({ tabs: [B], tabRevision: 3, tabId: 'tB', tab: { url: B.url, title: 'B', pageKey: 'kB' } }, pic('kB', 4))
    s2.watch.adopt(browserStateOf(closed(2)), sent2)
    expect([...see(s2.last()), s2.last().picture?.id]).toEqual([true, ['tB'], 'tB', 4])
    s.watch.stop()
    s2.watch.stop()
  })

  it('forgets the number with the stream: the next stream’s first list stands whatever its number', async () => {
    const s = stream(page(A, 9))
    await s.first()
    ;(s.watch as unknown as { lost(error: unknown): void }).lost(new NetError('peer_offline'))
    await new Promise((done) => setTimeout(done, 1100))
    await s.answer(page(B, 1))
    expect(see(s.last())).toEqual([true, ['tB'], 'tB'])
    s.watch.stop()
  })
})

describe('a holder heard while Take control is on its way', () => {
  it('is no reconnect: the take completes with no note, on shared pages and older computers', async () => {
    for (const passive of [true, false]) {
      let answer: (value: { hold: { id: string; lastSeq: number } }) => void = () => undefined
      const holds: HoldRequest[] = []
      const control = new BrowserControl({ transport: { hold: (r) => { holds.push(r); return r.op === 'take' ? new Promise((done) => { answer = done }) : Promise.resolve({}) }, send: async () => ({ acks: [], lastSeq: 0 }) }, listener: () => undefined })
      control.setPassiveReconnect(passive)
      const taking = control.take()
      // The stream says this view holds it before the take's own answer arrives.
      control.reconnected('this-view')
      answer({ hold: { id: 'h1', lastSeq: 0 } })
      await taking
      expect([control.current.phase, control.current.note ?? null, holds.map((h) => h.op)]).toEqual(['held', null, ['take']])
      control.dispose()
    }
  })
})
