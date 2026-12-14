// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { NetError } from '../../src/net/errors'
import { SessionBotBrowsers } from '../../src/connection/botBrowser'
import { BrowserControl, type HoldRequest } from '../../src/connection/browserControl'
import { browserStateOf, offeredTabOps, SessionThreadPanels } from '../../src/connection/threadPanels'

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
