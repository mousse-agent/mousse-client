// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NetError } from '../../src/net/errors'
import type { SessionLink, StreamRecord, SubscriptionHandlers } from '../../src/net/session'
import { AttachedTerminal, INPUT_LIMIT, REATTACH_HEALTHY_MS, needsComputerGrant, PROJECT_SHELL_AGENT_ID, SessionTerminals, splitInput, StreamClaims, terminalMessage, type TerminalEvent } from '../../src/connection/terminals'
import { snapshotBodies, until } from './helpers'

const STREAM = 'str_00000000000000000000000002'
const OWNER = 'nod_00000000000000000000000001'
const OTHER = 'nod_00000000000000000000000003'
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
  const calls: Array<{ method: string; params: Record<string, unknown>; options?: { signal?: AbortSignal } }> = []
  const subs: SubscriptionHandlers[] = []
  const stateListeners = new Set<(state: string) => void>()
  const link = {
    state: 'open',
    onStateChange: (listener: (state: string) => void) => {
      stateListeners.add(listener)
      return () => stateListeners.delete(listener)
    },
    rpc: vi.fn(async (method: string, params: Record<string, unknown>, options?: { signal?: AbortSignal }) => {
      calls.push({ method, params, options })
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
      'net.info': () => ({ routed: { 'pty.list': 1, 'pty.create': 3, 'pty.kill': 1, 'pty.lookup': 1, 'pty.write': 1, 'pty.resize': 1, 'stream.open': 1, 'stream.close': 1 } }),
      'routed.pty.list': () => ok({ ptys: [{ ptyId: 'a', agentId: PROJECT_SHELL_AGENT_ID }, { ptyId: 'b', label: ' dev server ' }, { nope: true }] }),
      'routed.pty.create': () => ok({ ptyId: 'c' }),
      'routed.pty.kill': () => ok({}),
    }, () => [])
    const terminals = new SessionTerminals(link)
    expect(await terminals.supported('t1')).toBe(true)
    expect(await terminals.list('t1')).toEqual([{ id: 'a', label: 'Terminal 1' }, { id: 'b', label: 'dev server' }])
    expect(await terminals.create('t1')).toBe('c')
    await terminals.kill('t1', 'c')
    expect(calls.map((call) => call.method)).toEqual(['net.info', 'routed.pty.list', 'routed.pty.list', 'routed.pty.create', 'routed.pty.kill'])
    expect(calls[3].params).toEqual({ threadId: 't1', agentId: PROJECT_SHELL_AGENT_ID })
    expect(calls[4].params).toEqual({ threadId: 't1', ptyId: 'c' })
  })

  it('is not offered to a phone without the computer grant, which every routed row needs', async () => {
    // The desktop advertises the rows in `net.info`, then refuses a phone's call: forbidden, reason `capability`.
    const { link } = fakeLink({
      'net.info': () => ({ routed: { 'pty.list': 1, 'pty.create': 3, 'pty.kill': 1, 'pty.lookup': 1, 'pty.write': 1, 'pty.resize': 1, 'stream.open': 1, 'stream.close': 1 } }),
      'routed.pty.list': () => { throw new NetError('forbidden', 'forbidden', { reason: 'capability' }) },
    }, () => [])
    const terminals = new SessionTerminals(link)
    expect(await terminals.supported('t1')).toBe(false)
    const refusal = await terminals.list('t1').catch((error: unknown) => error)
    expect(needsComputerGrant(refusal)).toBe(true)
    expect(terminalMessage(refusal)).toMatch(/Phones don’t have it/)
    // Any other refusal is still reported, not taken as "no terminals".
    const other = fakeLink({
      'net.info': () => ({ routed: { 'pty.list': 1, 'pty.create': 3, 'pty.kill': 1, 'pty.lookup': 1, 'pty.write': 1, 'pty.resize': 1, 'stream.open': 1, 'stream.close': 1 } }),
      'routed.pty.list': () => { throw new NetError('deadline_exceeded') },
    }, () => [])
    await expect(new SessionTerminals(other.link).supported('t1')).rejects.toMatchObject({ code: 'deadline_exceeded' })
  })

  it('stops attaching for good, with that reason, when the computer refuses for the grant', async () => {
    const { link } = fakeLink(attachHandlers({ 'routed.pty.lookup': () => { throw new NetError('forbidden', 'forbidden', { reason: 'capability' }) } }), () => [])
    const events: TerminalEvent[] = []
    new AttachedTerminal(link, 't1', PTY, (event) => events.push(event)).start()
    await vi.waitFor(() => expect(events).toEqual([{ type: 'paused', final: true, message: expect.stringMatching(/Phones don’t have it/) }]))
  })

  it('attaches again at once, with no paused line, when a retired path ends its stream', async () => {
    const { link, subs } = fakeLink(attachHandlers(), () => terminalSnapshot('$ ', 0))
    const events: TerminalEvent[] = []
    const terminal = new SessionTerminals(link).attach('t1', PTY, (event) => events.push(event))
    await until(() => subs.length === 1)
    subs[0].caughtUp!()
    subs[0].ended!(new NetError('peer_offline', 'peer_offline (stream ended: connection closed: closed here (path_replaced))'))
    await until(() => subs.length === 2)
    // Input waits while it attaches again: the panel leaves the ready state at once.
    const ready = events.findIndex((event) => event.type === 'ready')
    expect(events.slice(ready + 1).find((event) => event.type !== 'output')).toEqual({ type: 'connecting' })
    subs[1].caughtUp!()
    expect(events.at(-1)).toEqual({ type: 'ready', generation: 2 })
    expect(events.some((event) => event.type === 'paused')).toBe(false)
    // Another loss soon after, even once caught up again, pauses and waits as before, so a path that keeps failing
    // cannot spin.
    subs[1].ended!(new NetError('peer_offline'))
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'paused', final: false }))
    expect(subs.length).toBe(2)
    terminal.stop()
  })

  it('pauses instead of attaching again unseen when typed input is still on its way', async () => {
    const { link, subs } = fakeLink(attachHandlers({ 'routed.pty.write': () => new Promise(() => undefined) }), () => terminalSnapshot('$ ', 0))
    const events: TerminalEvent[] = []
    const terminal = new SessionTerminals(link).attach('t1', PTY, (event) => events.push(event))
    await until(() => subs.length === 1)
    subs[0].caughtUp!()
    expect(terminal.write(1, 'ls\r')).toBe(true)
    subs[0].ended!(new NetError('peer_offline'))
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'paused', final: false }))
    expect(events.some((event) => event.type === 'connecting')).toBe(false)
    terminal.stop()
  })

  it('attaches again at once only after the last quick attach ran for a while', async () => {
    vi.useFakeTimers()
    const { link, subs } = fakeLink(attachHandlers(), () => terminalSnapshot('$ ', 0))
    const events: TerminalEvent[] = []
    const terminal = new SessionTerminals(link).attach('t1', PTY, (event) => events.push(event))
    await vi.waitFor(() => expect(subs.length).toBe(1))
    subs[0].caughtUp!()
    subs[0].ended!(new NetError('peer_offline'))
    await vi.waitFor(() => expect(subs.length).toBe(2))
    subs[1].caughtUp!()
    await vi.advanceTimersByTimeAsync(REATTACH_HEALTHY_MS)
    subs[1].ended!(new NetError('peer_offline'))
    await vi.waitFor(() => expect(subs.length).toBe(3))
    expect(events.some((event) => event.type === 'paused')).toBe(false)
    terminal.stop()
  })

  it('is not offered by a computer without terminal rows, and reports refusals', async () => {
    const { link } = fakeLink({
      'net.info': () => ({ routed: { 'threads.list': 1 } }),
      'routed.pty.list': () => ({ ok: false, error: { code: 'forbidden', message: 'Terminal is off for this device.' } }),
    }, () => [])
    const terminals = new SessionTerminals(link)
    expect(await terminals.supported('t1')).toBe(false)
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
    const { link } = fakeLink(attachHandlers(), () => [...terminalSnapshot('', 0), record('thread.event', { threadId: SUBJECT, type: 'pty.data', data: { ptyId: PTY, sequence: 1, data: 'x' } }, { node: OTHER })])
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

/** Attaches and waits for the subscription; returns what the test needs to drive it. */
async function attached(overrides: Record<string, Handler> = {}, snapshot = () => terminalSnapshot('$ ', 0), options = {}) {
  const fake = fakeLink(attachHandlers(overrides), snapshot)
  const events: TerminalEvent[] = []
  const terminal = new AttachedTerminal(fake.link, 't1', PTY, (event) => events.push(event), options)
  terminal.start()
  await vi.waitFor(() => expect(fake.subs.length).toBe(1))
  return { ...fake, events, terminal }
}

const writes = <T extends { method: string }>(calls: T[]): T[] => calls.filter((call) => call.method === 'routed.pty.write')

describe('terminal review fixes', () => {
  it('never lets input reach the terminal after the screen let go, even if the connection sends it again', async () => {
    let release!: () => void
    const { calls, subs, terminal, link } = await attached({
      'routed.pty.write': () => new Promise((resolve) => { release = () => resolve(ok({})) }),
    })
    subs[0].caughtUp!()
    expect(terminal.write(1, 'rm -rf build\r')).toBe(true)
    await vi.waitFor(() => expect(writes(calls)).toHaveLength(1))
    const write = writes(calls)[0]
    terminal.stop()
    // The call is cancelled, and the params a lost path would send again no longer name a terminal or an input number.
    expect(write.options?.signal?.aborted).toBe(true)
    expect(write.params).toEqual({})
    void link.rpc('routed.pty.write', write.params, write.options)
    expect(calls.at(-1)!.params).toEqual({})
    release()
  })

  it('waits for a close on its way, and a replaced attach never closes its replacement', async () => {
    const streams = new StreamClaims()
    let finishOpen!: () => void
    let firstOpen = true
    const order: string[] = []
    const answer = ok({ kind: 'terminal', subject: SUBJECT, descriptor: { kind: 'node.thread', id: STREAM, authority: OWNER }, head: { epoch: 1, seq: 0 } })
    const fake = fakeLink(attachHandlers({
      'routed.stream.open': () => {
        order.push('open')
        if (!firstOpen) return answer
        firstOpen = false
        return new Promise((resolve) => { finishOpen = () => resolve(answer) })
      },
      'routed.stream.close': () => { order.push('close'); return ok({}) },
    }), () => terminalSnapshot('$ ', 0))
    const a = new AttachedTerminal(fake.link, 't1', PTY, () => undefined, { streams })
    a.start()
    await vi.waitFor(() => expect(order).toEqual(['open']))
    // The first attach is replaced while its open is still on its way: the new one waits for that open.
    a.stop()
    const b = new AttachedTerminal(fake.link, 't1', PTY, () => undefined, { streams })
    b.start()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(order).toEqual(['open'])
    // The late open answers: what it made is closed first, then the new attach opens, and nothing closes that.
    finishOpen()
    await vi.waitFor(() => expect(order).toEqual(['open', 'close', 'open']))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(order).toEqual(['open', 'close', 'open'])
    b.stop()
    await vi.waitFor(() => expect(order).toEqual(['open', 'close', 'open', 'close']))
  })

  it('closes a stream whose open answers after the screen let go', async () => {
    let finishOpen!: () => void
    const order: string[] = []
    const answer = ok({ kind: 'terminal', subject: SUBJECT, descriptor: { kind: 'node.thread', id: STREAM, authority: OWNER }, head: { epoch: 1, seq: 0 } })
    const fake = fakeLink(attachHandlers({
      'routed.stream.open': () => { order.push('open'); return new Promise((resolve) => { finishOpen = () => resolve(answer) }) },
      'routed.stream.close': () => { order.push('close'); return ok({}) },
    }), () => terminalSnapshot('$ ', 0))
    const a = new AttachedTerminal(fake.link, 't1', PTY, () => undefined)
    a.start()
    await vi.waitFor(() => expect(order).toEqual(['open']))
    a.stop()
    // Nothing is closed before the open answers: a close that overtook it would leave the stream open.
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(order).toEqual(['open'])
    finishOpen()
    await vi.waitFor(() => expect(order).toEqual(['open', 'close']))
    expect(fake.subs).toHaveLength(0)
  })

  it('takes no input while the connection is not open, and drops what was waiting when it drops', async () => {
    const { subs, terminal, link, calls } = await attached({ 'routed.pty.write': () => new Promise(() => undefined) })
    subs[0].caughtUp!()
    expect(terminal.write(1, 'a')).toBe(true)
    expect(terminal.write(1, 'b')).toBe(true)
    ;(link as unknown as { state: string }).state = 'connecting'
    expect(terminal.write(1, 'c')).toBe(false)
    expect(terminal.resize(1, 80, 24)).toBe(false)
    expect(writes(calls)).toHaveLength(1)
    terminal.stop()
  })

  it('is not offered by a computer that lists the terminal rows but not private streams', async () => {
    const { link } = fakeLink({
      'net.info': () => ({ routed: { 'pty.list': 1, 'pty.create': 3, 'pty.kill': 1, 'pty.lookup': 1, 'pty.write': 1, 'pty.resize': 1 } }),
      'routed.pty.list': () => ok({ ptys: [] }),
    }, () => [])
    expect(await new SessionTerminals(link).supported('t1')).toBe(false)
  })

  it('stops sending when the computer already had an input number, says so, and numbers again from the computer', async () => {
    vi.useFakeTimers()
    let lookups = 0
    const { calls, subs, terminal, events } = await attached({
      'routed.pty.lookup': () => ok({ alive: true, ptyId: PTY, threadId: 't1', lastSeq: lookups++ === 0 ? 4 : 9 }),
      'routed.pty.write': (params) => ok(params.data === 'c' ? {} : { duplicate: true }),
    }, undefined, { retryMs: 1_000 })
    subs[0].caughtUp!()
    terminal.write(1, 'a')
    terminal.write(1, 'b')
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'paused', final: false, message: expect.stringContaining('may not have reached') }))
    // `b` was dropped with the generation, not sent after the uncertain one.
    expect(writes(calls)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => expect(subs.length).toBe(2))
    subs[1].caughtUp!()
    expect(terminal.write(2, 'c')).toBe(true)
    await vi.waitFor(() => expect(writes(calls)).toHaveLength(2))
    expect(writes(calls)[1].params).toMatchObject({ seq: 10, data: 'c' })
    terminal.stop()
  })

  it.each([
    ['a descriptor of another kind', { kind: 'node.lists', id: STREAM, authority: OWNER }],
    ['a descriptor with no authority', { kind: 'node.thread', id: STREAM }],
    ['a descriptor with a malformed authority', { kind: 'node.thread', id: STREAM, authority: 'owner' }],
  ])('does not follow %s', async (_name, descriptor) => {
    const { link, subs } = fakeLink(attachHandlers({ 'routed.stream.open': () => ok({ kind: 'terminal', subject: SUBJECT, descriptor }) }), () => terminalSnapshot('', 0))
    const events: TerminalEvent[] = []
    const terminal = new AttachedTerminal(link, 't1', PTY, (event) => events.push(event), { retryMs: 60_000 })
    terminal.start()
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'paused' }))
    expect(subs).toHaveLength(0)
    terminal.stop()
  })

  it('refuses an event about another terminal and a snapshot of another thread', async () => {
    const wrongSubject = record('thread.event', { threadId: 'mousse:pty:other', type: 'pty.data', data: { ptyId: PTY, sequence: 1, data: 'x' } })
    const first = fakeLink(attachHandlers(), () => [...terminalSnapshot('', 0), wrongSubject])
    const events: TerminalEvent[] = []
    new AttachedTerminal(first.link, 't1', PTY, (event) => events.push(event)).start()
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'paused', final: true }))

    const otherThread = snapshotBodies(SUBJECT, { kind: 'mousse.terminal', version: 1, threadId: 't2', ptyId: PTY, scrollback: 'secret', sequence: 0 }).map(({ type, body }) => record(type, body))
    const second = fakeLink(attachHandlers(), () => otherThread)
    const seen: TerminalEvent[] = []
    new AttachedTerminal(second.link, 't1', PTY, (event) => seen.push(event)).start()
    await vi.waitFor(() => expect(seen.at(-1)).toMatchObject({ type: 'paused', final: true }))
    expect(seen.some((event) => event.type === 'output')).toBe(false)
  })

  it('reads again after a delay when asked for a snapshot, and gives up on a subscription that never catches up', async () => {
    vi.useFakeTimers()
    const { calls, subs, events, terminal } = await attached({}, undefined, { retryMs: 1_000, catchUpMs: 5_000 })
    const lookups = () => calls.filter((call) => call.method === 'routed.pty.lookup').length
    subs[0].snapshotRequired!('gap', { epoch: 1, seq: 0 })
    subs[0].snapshotRequired!('gap', { epoch: 1, seq: 0 })
    await vi.advanceTimersByTimeAsync(0)
    expect(lookups()).toBe(1)
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => expect(subs.length).toBe(2))
    expect(lookups()).toBe(2)
    // The new subscription never says it caught up.
    await vi.advanceTimersByTimeAsync(5_000)
    expect(events.at(-1)).toMatchObject({ type: 'paused', final: false })
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => expect(subs.length).toBe(3))
    terminal.stop()
  })

  it('holds at most INPUT_LIMIT bytes of input waiting to be sent', async () => {
    const { subs, terminal } = await attached({ 'routed.pty.write': () => new Promise(() => undefined) })
    subs[0].caughtUp!()
    expect(terminal.write(1, 'é'.repeat(INPUT_LIMIT / 2 + 1))).toBe(false)
    expect(terminal.write(1, 'x'.repeat(INPUT_LIMIT - 10))).toBe(true)
    expect(terminal.write(1, '€€€€')).toBe(false)
    expect(terminal.write(1, 'y'.repeat(9))).toBe(true)
    terminal.stop()
  })
})

describe('terminal output out of order', () => {
  it('holds output that arrives ahead of its gap and shows it in order, without reattaching', async () => {
    const { subs, events, calls, terminal } = await attached({}, () => terminalSnapshot('$ ', 7))
    subs[0].caughtUp!()
    subs[0].records([data(9, 'c'), data(8, 'a', { part: 0, parts: 2 })], false)
    expect(events.filter((event) => event.type === 'output').map((event) => event.text)).toEqual(['$ ', 'a'])
    subs[0].records([data(8, 'b', { part: 1, parts: 2 })], false)
    expect(events.filter((event) => event.type === 'output').map((event) => event.text)).toEqual(['$ ', 'a', 'b', 'c'])
    expect(events.some((event) => event.type === 'paused')).toBe(false)
    expect(calls.filter((call) => call.method === 'routed.pty.lookup')).toHaveLength(1)
    terminal.stop()
  })
})
