// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NetError } from '../../src/net/errors'
import type { SessionLink, StreamRecord, SubscriptionHandlers } from '../../src/net/session'
import { PROJECT_SHELL_AGENT_ID, SessionTerminals, splitInput, type TerminalEvent } from '../../src/connection/terminals'
import { snapshotBodies, until } from './helpers'

const STREAM = 'str_terminal'
const OWNER = 'nod_owner'
const PTY = 'pty-1'
const SUBJECT = `mousse:pty:${PTY}`

let seq = 0
function record(type: string, body: unknown, { stream = STREAM, node = OWNER } = {}): StreamRecord {
  seq += 1
  return {
    seq,
    epoch: 1,
    recvTs: 0,
    bytes: new Uint8Array(),
    envelope: { v: 1, minor: 0, id: `e${seq}`, stream, type, crit: false, author: { user: 'u', node, keyEpoch: 1 }, ts: 0, body },
  }
}
const terminalSnapshot = (scrollback: string, sequence: number, alive = true) =>
  snapshotBodies(SUBJECT, { kind: 'mousse.terminal', version: 1, threadId: 't1', ptyId: PTY, scrollback, sequence, alive }).map(({ type, body }) => record(type, body))
const data = (sequence: number, text: string, extra: Record<string, unknown> = {}) =>
  record('thread.event', { threadId: SUBJECT, type: 'pty.data', data: { ptyId: PTY, sequence, data: text, ...extra } })

type Handler = (params: Record<string, unknown>) => unknown

function fakeLink(handlers: Record<string, Handler>, snapshot: () => StreamRecord[]) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  const subs: SubscriptionHandlers[] = []
  const stateListeners = new Set<(state: string) => void>()
  const link = {
    state: 'open',
    onStateChange: (listener: (state: string) => void) => {
      stateListeners.add(listener)
      return () => stateListeners.delete(listener)
    },
    rpc: vi.fn(async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params })
      const handler = handlers[method]
      if (!handler) throw new NetError('forbidden')
      return handler(params)
    }),
    snapshot: vi.fn(async () => {
      const records = snapshot()
      return { target: { epoch: 1, seq: records.at(-1)?.seq ?? 0 }, records }
    }),
    subscribe: vi.fn((_stream: string, _after: unknown, sub: SubscriptionHandlers) => {
      subs.push(sub)
      return () => undefined
    }),
  }
  return { link: link as unknown as SessionLink, calls, subs, stateListeners }
}

const ok = (result: unknown) => ({ ok: true, result })
const attachHandlers = (overrides: Record<string, Handler> = {}): Record<string, Handler> => ({
  'routed.pty.lookup': () => ok({ alive: true, ptyId: PTY, threadId: 't1', lastSeq: 4 }),
  'routed.stream.open': () => ok({ kind: 'terminal', subject: SUBJECT, descriptor: { kind: 'node.thread', id: STREAM, authority: OWNER }, head: { epoch: 1, seq: 0 } }),
  'routed.stream.close': () => ok({}),
  'routed.pty.write': () => ok({}),
  'routed.pty.resize': () => ok({}),
  ...overrides,
})

afterEach(() => vi.useRealTimers())

describe('a thread’s terminals', () => {
  it('lists, opens and closes terminals with the desktop’s routed rows', async () => {
    const { link, calls } = fakeLink({
      'net.info': () => ({ routed: { 'pty.list': 1, 'pty.create': 3, 'pty.kill': 1, 'pty.lookup': 1, 'pty.write': 1, 'pty.resize': 1 } }),
      'routed.pty.list': () => ok({ ptys: [{ ptyId: 'a', agentId: PROJECT_SHELL_AGENT_ID }, { ptyId: 'b', label: ' dev server ' }, { nope: true }] }),
      'routed.pty.create': () => ok({ ptyId: 'c' }),
      'routed.pty.kill': () => ok({}),
    }, () => [])
    const terminals = new SessionTerminals(link)
    expect(await terminals.supported()).toBe(true)
    expect(await terminals.list('t1')).toEqual([{ id: 'a', label: 'Terminal 1' }, { id: 'b', label: 'dev server' }])
    expect(await terminals.create('t1')).toBe('c')
    await terminals.kill('t1', 'c')
    expect(calls.map((call) => call.method)).toEqual(['net.info', 'routed.pty.list', 'routed.pty.create', 'routed.pty.kill'])
    expect(calls[2].params).toEqual({ threadId: 't1', agentId: PROJECT_SHELL_AGENT_ID })
    expect(calls[3].params).toEqual({ threadId: 't1', ptyId: 'c' })
  })

  it('is not offered by a computer without terminal rows, and reports refusals', async () => {
    const { link } = fakeLink({
      'net.info': () => ({ routed: { 'threads.list': 1 } }),
      'routed.pty.list': () => ({ ok: false, error: { code: 'forbidden', message: 'Terminal is off for this device.' } }),
    }, () => [])
    const terminals = new SessionTerminals(link)
    expect(await terminals.supported()).toBe(false)
    await expect(terminals.list('t1')).rejects.toMatchObject({ code: 'forbidden', message: 'Terminal is off for this device.' })
  })

  it('attaches: shows the scrollback, adds numbered output once, and numbers input from the computer’s last', async () => {
    const { link, calls, subs } = fakeLink(attachHandlers(), () => [...terminalSnapshot('$ ', 7), data(7, 'old'), data(8, 'ls\r\n')])
    const events: TerminalEvent[] = []
    const attached = new SessionTerminals(link).attach('t1', PTY, (event) => events.push(event))
    await until(() => subs.length === 1)
    expect(calls[1]).toEqual({ method: 'routed.stream.open', params: { kind: 'terminal', threadId: 't1', ptyId: PTY } })
    expect(events).toEqual([{ type: 'output', text: '$ ', reset: true }, { type: 'output', text: 'ls\r\n', reset: false }])
    // Not ready until caught up: input is refused.
    expect(attached.write(1, 'x')).toBe(false)
    subs[0].caughtUp!()
    expect(events.at(-1)).toEqual({ type: 'ready', generation: 1 })
    // A part of one numbered chunk, then its second part; a resend of a chunk already shown is skipped.
    subs[0].records([data(9, 'a', { part: 0, parts: 2 }), data(9, 'b', { part: 1, parts: 2 }), data(9, 'b', { part: 1, parts: 2 })], false)
    expect(events.slice(-2)).toEqual([{ type: 'output', text: 'a', reset: false }, { type: 'output', text: 'b', reset: false }])
    expect(attached.write(1, 'pwd\r')).toBe(true)
    expect(attached.resize(1, 1000, 1)).toBe(true)
    await until(() => calls.some((call) => call.method === 'routed.pty.resize'))
    expect(calls.filter((call) => call.method.startsWith('routed.pty.w') || call.method.endsWith('resize')).map((call) => call.params)).toEqual([
      { threadId: 't1', ptyId: PTY, seq: 5, data: 'pwd\r' },
      { threadId: 't1', ptyId: PTY, seq: 6, cols: 512, rows: 2 },
    ])
    attached.stop()
    await until(() => calls.some((call) => call.method === 'routed.stream.close'))
    expect(attached.write(1, 'late')).toBe(false)
  })

  it('reports the end of the shell', async () => {
    const { link, subs } = fakeLink(attachHandlers(), () => terminalSnapshot('bye', 1))
    const events: TerminalEvent[] = []
    new SessionTerminals(link).attach('t1', PTY, (event) => events.push(event))
    await until(() => subs.length === 1)
    subs[0].records([record('thread.event', { threadId: SUBJECT, type: 'pty.exit', data: { ptyId: PTY } })], false)
    expect(events.at(-1)).toEqual({ type: 'exited' })
  })

  it('says a terminal that is gone has exited', async () => {
    const { link } = fakeLink(attachHandlers({ 'routed.pty.lookup': () => ok({ alive: false }) }), () => [])
    const events: TerminalEvent[] = []
    new SessionTerminals(link).attach('t1', PTY, (event) => events.push(event))
    await until(() => events.length === 1)
    expect(events).toEqual([{ type: 'exited' }])
  })

  it('refuses output another device signed', async () => {
    const { link } = fakeLink(attachHandlers(), () => [...terminalSnapshot('', 0), record('thread.event', { type: 'pty.data', data: { ptyId: PTY, sequence: 1, data: 'x' } }, { node: 'nod_other' })])
    const events: TerminalEvent[] = []
    new SessionTerminals(link).attach('t1', PTY, (event) => events.push(event))
    await until(() => events.some((event) => event.type === 'paused'))
    expect(events.at(-1)).toMatchObject({ type: 'paused', final: true })
  })

  it('starts a new generation after a failure, and input typed for the old one is never sent', async () => {
    vi.useFakeTimers()
    let failWrite = true
    const { link, calls, subs } = fakeLink(attachHandlers({
      'routed.pty.write': () => {
        if (failWrite) throw new NetError('deadline_exceeded')
        return ok({})
      },
    }), () => terminalSnapshot('$ ', 0))
    const events: TerminalEvent[] = []
    const attached = new SessionTerminals(link).attach('t1', PTY, (event) => events.push(event))
    await vi.waitFor(() => expect(subs.length).toBe(1))
    subs[0].caughtUp!()
    expect(attached.write(1, 'first')).toBe(true)
    expect(attached.write(1, 'queued')).toBe(true)
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'paused', final: false }))
    expect(attached.write(1, 'after')).toBe(false)
    failWrite = false
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => expect(subs.length).toBe(2))
    subs[1].caughtUp!()
    expect(events.at(-1)).toEqual({ type: 'ready', generation: 2 })
    expect(attached.write(1, 'old')).toBe(false)
    expect(attached.write(2, 'new')).toBe(true)
    await vi.waitFor(() => expect(calls.filter((call) => call.method === 'routed.pty.write').at(-1)?.params.data).toBe('new'))
    expect(calls.filter((call) => call.method === 'routed.pty.write').map((call) => call.params.data)).toEqual(['first', 'new'])
    attached.stop()
  })

  it('splits long input without cutting a character in two', () => {
    expect(splitInput('abcdef', 4)).toEqual(['abcd', 'ef'])
    expect(splitInput('abc😀d', 4)).toEqual(['abc', '😀d'])
    expect(splitInput('')).toEqual([])
  })
})
