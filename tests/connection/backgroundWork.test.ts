// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NetError } from '../../src/net/errors'
import { backgroundJobs, backgroundMessage, SessionBackground, STREAM_OPENED, subagentIdentities, subagentReader, type BackgroundJob, type SubagentIdentity, type ThreadNote } from '../../src/connection/backgroundWork'

type Handler = (params: Record<string, unknown>) => unknown

function fakeLink(handlers: Record<string, Handler>) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  const link = {
    rpc: vi.fn(async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params })
      const handler = handlers[method]
      if (!handler) throw new NetError('forbidden')
      return handler(params)
    }),
  }
  return { link, calls }
}

/** A thread's notes, pushed by the test as the stream would. */
function notes() {
  const listeners = new Map<string, Set<(note: ThreadNote) => void>>()
  return {
    notes: (threadId: string, listener: (note: ThreadNote) => void) => {
      if (!listeners.has(threadId)) listeners.set(threadId, new Set())
      listeners.get(threadId)!.add(listener)
      return () => listeners.get(threadId)!.delete(listener)
    },
    push: (threadId: string, note: ThreadNote) => { for (const listener of listeners.get(threadId) ?? []) listener(note) },
    count: (threadId: string) => listeners.get(threadId)?.size ?? 0,
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
/** A `SubagentIdentity` as the watch gives it (a thread and nothing of a job's), or an array holding one at any depth. */
const holdsSubagent = (value: unknown): boolean =>
  Array.isArray(value) ? value.some(holdsSubagent) : typeof value === 'object' && value !== null && 'childThreadId' in value && !('key' in value)
const T0 = '2026-12-08T10:00:00.000Z'
const T1 = '2026-12-08T11:00:00.000Z'
const WORK = {
  threadId: 't1',
  providerWork: false,
  items: [
    { id: 'b1', kind: 'background', description: 'npm test', command: 'npm test', startedAt: T0, until: T1, latest: 'ok\n  done' },
    { id: 'm1', kind: 'url', description: 'Deploy log', url: 'wss://x', startedAt: T0, until: T1 },
    { id: 'm2', kind: 'command', description: 'Tail', command: 'tail -f log', startedAt: T0, until: T1 },
    { id: 'h1', kind: 'keep_working', description: 'Waiting on CI', startedAt: T0, until: T1 },
    { id: 'w1', kind: 'wake', description: 'Check CI', waitsFor: 'when checks settle', startedAt: T0, until: T1 },
    { id: 'w2', kind: 'wake', description: 'Look again', startedAt: T0, until: T1 },
    { id: 'n1', kind: 'hologram', description: 'From a newer computer', startedAt: T0, until: T1 },
  ],
  jobs: [{ id: 'j1', name: 'Daily digest', schedule: { kind: 'daily' }, nextRunAt: T1 }, { id: 'j2', name: 'Off', schedule: { kind: 'daily' }, nextRunAt: null, paused: true }],
}
const SUBAGENTS = {
  threadId: 't1',
  subagents: [
    { childThreadId: 'c1', title: 'Review\n the diff', state: 'working', provider: 'claude-work', model: 'opus', createdAt: T0, tasks: [{ createdAt: T1 }] },
    { childThreadId: 'c2', title: 'Ask', state: 'needs_input', provider: null, createdAt: T0, tasks: [], computer: { node: 'node-pc', name: 'Studio PC', online: true } },
    { childThreadId: 'c3', title: 'Done', state: 'done', createdAt: T0, tasks: [] },
  ],
}

describe('a thread’s background work', () => {
  afterEach(() => vi.useRealTimers())

  it('lists each kind the desktop lists, in its order, and leaves out finished subagents and unknown kinds', () => {
    const jobs = backgroundJobs(SUBAGENTS, WORK)
    expect(jobs.map((job) => [job.key, job.kind, job.working])).toEqual([
      ['subagent:c1', 'subagent', true],
      ['subagent:c2', 'subagent', false],
      ['b1', 'command', true],
      ['m1', 'monitor', true],
      ['m2', 'monitor', true],
      ['h1', 'waiting', true],
      ['w1', 'wake', false],
      ['w2', 'wake', false],
      ['job:j1', 'schedule', false],
      ['job:j2', 'schedule', false],
    ])
    const byKey = Object.fromEntries(jobs.map((job) => [job.key, job])) as Record<string, BackgroundJob>
    expect(byKey['subagent:c1']).toMatchObject({ title: 'Review the diff', detail: 'opus', since: Date.parse(T1), childThreadId: 'c1', provider: 'claude-work' })
    expect(byKey['subagent:c2']).toMatchObject({ asks: true, state: 'needs_input' })
    // A subagent that runs on its computer's default names none; one on another computer keeps that computer.
    expect(byKey['subagent:c2']!.provider).toBeUndefined()
    expect(byKey['subagent:c2']!.computer).toEqual({ node: 'node-pc', name: 'Studio PC' })
    expect(byKey['subagent:c1']!.computer).toBeUndefined()
    // Its thread there, once that computer has made it.
    const [far] = backgroundJobs({ subagents: [{ childThreadId: 'c9', title: 'Far', state: 'working', createdAt: T0, tasks: [], computer: { node: 'node-pc', name: 'Studio PC', ref: 'node-pc:t9' } }] }, undefined)
    expect(far!.computer).toEqual({ node: 'node-pc', name: 'Studio PC', ref: 'node-pc:t9' })
    // The id that computer proves, where the list names one; anything else is not one.
    const named = (computer: unknown) => subagentIdentities({ subagents: [{ childThreadId: 'c9', computer: { node: 'nod_x', name: 'Studio PC', computer } }] })[0]!.computer
    expect(named('cmp_0123456789abcdefghjkmnpqrs')).toEqual({ node: 'nod_x', name: 'Studio PC', computer: 'cmp_0123456789abcdefghjkmnpqrs' })
    expect(named('Studio PC')).toEqual({ node: 'nod_x', name: 'Studio PC' })
    expect(byKey.b1).toMatchObject({ command: 'npm test', latest: 'ok done', since: Date.parse(T0), stopId: 'b1' })
    expect(byKey.m1).toMatchObject({ detail: 'wss://x' })
    // A wake-up on an event says what it waits for; one at a time counts down.
    expect(byKey.w1).toMatchObject({ waitsFor: 'when checks settle', stopId: 'w1' })
    expect(byKey.w1!.due).toBeUndefined()
    expect(byKey.w2!.due).toEqual({ from: Date.parse(T0), at: Date.parse(T1) })
    expect(byKey['job:j1']).toMatchObject({ nextRunAt: Date.parse(T1) })
    expect(byKey['job:j2']).toMatchObject({ paused: true, nextRunAt: null })
    expect(byKey['job:j2']!.stopId).toBeUndefined()
  })

  it('names every subagent of the thread, finished and removed ones too, with its provider and computer', async () => {
    const listed = { ...SUBAGENTS, removed: [{ childThreadId: 'c4', title: '', state: 'done', provider: 'codex', createdAt: T0, tasks: [], removed: true }] }
    expect(subagentIdentities(listed)).toEqual([
      { childThreadId: 'c1', provider: 'claude-work' },
      { childThreadId: 'c2', computer: { node: 'node-pc', name: 'Studio PC' } },
      { childThreadId: 'c3' },
      { childThreadId: 'c4', provider: 'codex', removed: true },
    ])
    expect(subagentIdentities(undefined)).toEqual([])
    // The watch gives them with the jobs, though the rail lists only the running ones.
    const { link } = fakeLink({ 'routed.threads.backgroundWork': () => WORK, 'routed.subagents.list': () => listed })
    const seen: SubagentIdentity[][] = []
    const stop = new SessionBackground(link, { pollMs: 60_000 }).watch('t1', (_jobs, subagents) => seen.push(subagents))
    await flush()
    expect(seen.at(-1)!.map((subagent) => subagent.childThreadId)).toEqual(['c1', 'c2', 'c3', 'c4'])
    stop()
  })

  it('keeps the computer a deleted subagent was seen on, which its row no longer names, and reads each list once', async () => {
    const far = { node: 'node-pc', name: 'Studio PC' }
    const running = { subagents: [{ childThreadId: 'c5', title: 'Far', state: 'working', createdAt: T0, tasks: [], computer: far }] }
    const deleted = { subagents: [], removed: [{ childThreadId: 'c5', title: '', state: 'done', createdAt: T0, tasks: [], removed: true }, { childThreadId: 'c6', title: '', state: 'done', createdAt: T0, tasks: [], removed: true }] }
    const read = subagentReader()
    expect(read(running)).toEqual([{ childThreadId: 'c5', computer: far }])
    // Seen running there before: still there. Never seen: only marked deleted, so its logo can't be guessed.
    const after = read(deleted)
    expect(after).toEqual([{ childThreadId: 'c5', computer: far, removed: true }, { childThreadId: 'c6', removed: true }])
    // The same answer again, or an equal one, gives the same list.
    expect(read(deleted)).toBe(after)
    expect(read(structuredClone(deleted))).toBe(after)

    // A watch reads the list only when its answer changes: updates to the rest of the work give the same list.
    const stream = notes()
    const { link } = fakeLink({ 'routed.threads.backgroundWork': () => WORK, 'routed.subagents.list': () => SUBAGENTS })
    const seen: SubagentIdentity[][] = []
    const stop = new SessionBackground(link, { notes: stream.notes, live: true }).watch('t1', (_jobs, subagents) => seen.push(subagents))
    await flush()
    const shown = seen.length
    const stringify = vi.spyOn(JSON, 'stringify')
    stream.push('t1', { type: 'thread.backgroundWork', data: { threadId: 't1', providerWork: false, items: [] } })
    expect(seen).toHaveLength(shown + 1)
    expect(seen.at(-1)).toBe(seen.at(-2))
    // Only the jobs were compared: the subagents' list was not written out again.
    expect(stringify.mock.calls.filter(([value]) => holdsSubagent(value))).toEqual([])
    stringify.mockRestore()
    stop()
  })

  it('lists the provider’s work as the desktop does: each task, with a Stop only where it can be stopped', () => {
    expect(backgroundJobs(undefined, { items: [], providerWork: true })).toEqual([
      { key: 'provider', kind: 'command', title: 'Agent background work', detail: 'Background agents or shells', working: true, stopId: 'provider' },
    ])
    const jobs = backgroundJobs(undefined, {
      items: [],
      providerWork: true,
      providerTasks: [
        { id: 'a', kind: 'shell', description: '', command: 'make', stoppable: true, startedAt: T0 },
        { id: 'b', kind: 'agent', description: 'Explore' },
        { id: 'c', kind: 'shell', description: 'Old', ended: true, stoppable: true },
      ],
    })
    expect(jobs.map((job) => [job.key, job.kind, job.title, job.stopId, job.finished])).toEqual([
      ['provider:a', 'command', 'make', 'provider:a', undefined],
      ['provider:b', 'subagent', 'Explore', undefined, undefined],
      ['provider:c', 'command', 'Old', undefined, true],
    ])
    // The only task, which the provider cannot stop alone, stops the whole of its work.
    expect(backgroundJobs(undefined, { items: [], providerWork: true, providerTasks: [{ id: 'x', kind: 'shell', description: 'Build' }] })[0]!.stopId).toBe('provider')
  })

  it('is offered when the computer lists the rows, and Stop when this phone may work on its threads', async () => {
    const rows = { 'threads.backgroundWork': 1, 'subagents.list': 1, 'threads.stopBackground': 1 }
    expect(await new SessionBackground(fakeLink({ 'net.info': () => ({ routed: { 'subagents.list': 1 } }) }).link).access()).toBeUndefined()
    expect(await new SessionBackground(fakeLink({ 'net.info': () => ({ routed: { 'threads.backgroundWork': 1 } }) }).link).access()).toEqual({ act: false })
    expect(await new SessionBackground(fakeLink({ 'net.info': () => ({ routed: rows }), 'bridge.access.mine': () => ({ v: 1, work: false }) }).link).access()).toEqual({ act: false })
    expect(await new SessionBackground(fakeLink({ 'net.info': () => ({ routed: rows }), 'bridge.access.mine': () => ({ v: 1, work: true }) }).link).access()).toEqual({ act: true })
    // A computer that does not say lets the phone try.
    expect(await new SessionBackground(fakeLink({ 'net.info': () => ({ routed: rows }) }).link).access()).toEqual({ act: true })
  })

  it('reads it when the thread opens and follows what the stream pushes, without polling', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const stream = notes()
    const { link, calls } = fakeLink({
      'routed.threads.backgroundWork': () => WORK,
      'routed.subagents.list': () => SUBAGENTS,
    })
    const background = new SessionBackground(link, { notes: stream.notes, live: true })
    const seen: BackgroundJob[][] = []
    const stop = background.watch('t1', (jobs) => seen.push(jobs))
    await flush()
    expect(seen.at(-1)!.map((job) => job.key)).toContain('b1')
    expect(calls.map((call) => call.method).sort()).toEqual(['routed.subagents.list', 'routed.threads.backgroundWork'])

    // A whole picture is taken as it is; one too large to send says only that it changed, and is read again.
    stream.push('t1', { type: 'thread.backgroundWork', data: { threadId: 't1', providerWork: false, items: [] } })
    expect(seen.at(-1)!.map((job) => job.kind)).toEqual(['subagent', 'subagent'])
    stream.push('t1', { type: 'thread.backgroundWork', data: { threadId: 't1', omitted: true } })
    stream.push('t1', { type: 'subagents.updated', data: { threadId: 't1' } })
    await flush()
    expect(calls.filter((call) => call.method === 'routed.threads.backgroundWork')).toHaveLength(2)
    expect(calls.filter((call) => call.method === 'routed.subagents.list')).toHaveLength(2)
    // The stream opening again reads both: anything pushed meanwhile was missed.
    stream.push('t1', { type: STREAM_OPENED })
    await flush()
    expect(calls.filter((call) => call.method === 'routed.subagents.list')).toHaveLength(3)

    vi.advanceTimersByTime(60_000)
    await flush()
    expect(calls).toHaveLength(6)
    stop()
    expect(stream.count('t1')).toBe(0)
  })

  it('keeps a push over the answer of a read sent before it', async () => {
    const stream = notes()
    let answer!: (value: unknown) => void
    const { link } = fakeLink({
      'routed.threads.backgroundWork': () => new Promise((resolve) => { answer = resolve }),
      'routed.subagents.list': () => ({ subagents: [] }),
    })
    const seen: BackgroundJob[][] = []
    new SessionBackground(link, { notes: stream.notes, live: true }).watch('t1', (jobs) => seen.push(jobs))
    await flush()
    stream.push('t1', { type: 'thread.backgroundWork', data: { threadId: 't1', providerWork: false, items: [WORK.items[0]] } })
    answer(WORK)
    await flush()
    expect(seen.at(-1)!.map((job) => job.key)).toEqual(['b1'])
  })

  it('reads it again every few seconds where the computer pushes no changes', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { link, calls } = fakeLink({ 'routed.threads.backgroundWork': () => WORK, 'routed.subagents.list': () => SUBAGENTS })
    const stop = new SessionBackground(link, { pollMs: 5000 }).watch('t1', () => undefined)
    await flush()
    expect(calls).toHaveLength(2)
    vi.advanceTimersByTime(5000)
    await flush()
    expect(calls).toHaveLength(4)
    stop()
    vi.advanceTimersByTime(20_000)
    expect(calls).toHaveLength(4)
  })

  it('stops work with threads.stopBackground, cancels a wake-up the same way, and stops a subagent’s run', async () => {
    const { link, calls } = fakeLink({
      'routed.threads.stopBackground': () => ({ ok: true }),
      'routed.orchestrator.abort': () => ({ ok: true }),
    })
    const background = new SessionBackground(link)
    const [subagent] = backgroundJobs(SUBAGENTS, undefined)
    const work = backgroundJobs(undefined, WORK)
    await background.stop('t1', work.find((job) => job.key === 'b1')!)
    await background.stop('t1', work.find((job) => job.key === 'w1')!)
    await background.stop('t1', subagent!)
    expect(calls.map((call) => [call.method, call.params])).toEqual([
      ['routed.threads.stopBackground', { threadId: 't1', id: 'b1' }],
      ['routed.threads.stopBackground', { threadId: 't1', id: 'w1' }],
      ['routed.orchestrator.abort', { threadId: 'c1' }],
    ])
    await expect(background.stop('t1', work.find((job) => job.key === 'job:j1')!)).rejects.toThrow('only be stopped on the computer')
  })

  it('says plainly why a Stop failed', () => {
    expect(backgroundMessage(new NetError('forbidden', 'x', { reason: 'work_off' }), 'f')).toBe('This computer lets this phone view its threads only, so stop it on the computer.')
    expect(backgroundMessage(new NetError('peer_offline'), 'f')).toBe('The computer didn’t answer.')
    expect(backgroundMessage(new Error('boom'), 'Couldn’t stop it.')).toBe('Couldn’t stop it.')
  })
})
