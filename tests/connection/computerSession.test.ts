// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { PATH_RETRY_MS, RealComputerSession, STOP_CHECK_DEADLINE_MS } from '../../src/connection/computerSession'
import type { ChatItem, ThreadDisplayState } from '../../src/connection/types'
import { SteerNotReadyError } from '../../src/connection/types'
import { isId, newId } from '../../src/net/canonical'
import { NetError } from '../../src/net/errors'
import { sha256 } from '../../src/net/crypto'
import { generateNodeKeys } from '../../src/net/keys'
import { LeafSession, SNAPSHOT_DEADLINE_MS } from '../../src/net/session'
import { streamPair } from '../../src/net/stream'
import { delegate, roster, testComputer, testUser } from '../net/fixtures'
import { effortsOf, reasoningLevelLabel } from '../../src/ui/components/ComposerSheets'
import { appletReply, channelOf, fakeComputer, message, snapshotBodies, until } from './helpers'

async function setup(options: { privateThreadStreams?: boolean; routedStop?: boolean } = {}) {
  const user = testUser()
  const computer = testComputer(user)
  const phone = newId('node')
  const phoneDelegation = delegate(user, phone, generateNodeKeys(), { name: 'Phone' })
  const signedRoster = roster(user, computer.node)
  const [a, b] = streamPair()
  const leaf = new LeafSession(channelOf(a, computer.keys.transport.spki), {
    identity: { user: user.user, rootKey: user.rootKey, node: phone, roster: signedRoster, delegation: phoneDelegation },
    peerNode: computer.node,
  })
  const remote = fakeComputer(b, user, computer, signedRoster)
  await remote.handshake()
  await leaf.opened
  let closed = 0
  const session = new RealComputerSession({ nodeId: computer.node, leaf, onClose: () => closed++, ...options })
  return { session, remote, leaf, closed: () => closed }
}

/** How long a send waits for an early failure before it counts as started (`SEND_EARLY_WINDOW_MS` in computerSession). */
const SEND_EARLY_WINDOW_MS = 1_500

describe('leaf session snapshots', () => {
  it('lets a slow snapshot finish while chunks keep arriving, and fails one that stalls', async () => {
    const { leaf, remote } = await setup()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const slow = leaf.snapshot('str_slow')
      await remote.next('snapshot.get')
      const records = [remote.record('str_slow', 'thread.event', { n: 1 }), remote.record('str_slow', 'thread.event', { n: 2 })]
      await vi.advanceTimersByTimeAsync(SNAPSHOT_DEADLINE_MS - 10_000)
      await remote.snapshotChunk('str_slow', records.slice(0, 1), false)
      await vi.advanceTimersByTimeAsync(SNAPSHOT_DEADLINE_MS - 10_000)
      // Longer than the deadline in total, but never that long without a chunk.
      await remote.snapshotChunk('str_slow', records.slice(1))
      expect((await slow).records).toHaveLength(2)

      const stalled = leaf.snapshot('str_stall')
      const failed = expect(stalled).rejects.toMatchObject({ code: 'deadline_exceeded' })
      await remote.next('snapshot.get')
      await remote.snapshotChunk('str_stall', [remote.record('str_stall', 'thread.event', { n: 3 })], false)
      await vi.advanceTimersByTimeAsync(SNAPSHOT_DEADLINE_MS + 1)
      await failed
    } finally {
      vi.useRealTimers()
      leaf.close()
    }
  })

  it('collects a verified snapshot and shares one transfer between callers', async () => {
    const { leaf, remote } = await setup()
    const first = leaf.snapshot('str_a')
    const second = leaf.snapshot('str_a')
    expect(await remote.next('snapshot.get')).toEqual({ t: 'snapshot.get', stream: 'str_a' })
    const records = [remote.record('str_a', 'thread.event', { n: 1 }), remote.record('str_a', 'thread.event', { n: 2 })]
    await remote.snapshotChunk('str_a', records)
    const snapshot = await first
    expect(await second).toBe(snapshot)
    expect(snapshot.target).toEqual({ epoch: 1, seq: 2 })
    expect(snapshot.records.map((record) => record.envelope.body)).toEqual([{ n: 1 }, { n: 2 }])
    leaf.close()
  })

  it('fails the session on a forged snapshot record', async () => {
    const { leaf, remote } = await setup()
    const pending = leaf.snapshot('str_b')
    await remote.next('snapshot.get')
    const record = remote.record('str_b', 'thread.event', {})
    record.signature = new Uint8Array(64)
    await remote.snapshotChunk('str_b', [record])
    await expect(pending).rejects.toMatchObject({ code: 'bad_signature' })
    expect(leaf.state).toBe('closed')
  })
})

describe('computer session', () => {
  it('explains why an older desktop created the thread but could not return it inline', async () => {
    const { session, remote } = await setup()
    try {
      const created = session.createThread({ projectId: '' })
      const rejected = expect(created).rejects.toMatchObject({
        code: 'upgrade_required',
        message: expect.stringMatching(/created the thread.*Update Mousse/),
      })
      const request = await remote.answer('threads.create', { kind: 'bridge.artifact.result.v1' })
      expect(request.params).toEqual({ name: 'New Thread' })
      await rejected
    } finally {
      session.close()
    }
  })

  it('maps projects and threads to the desktop RPCs', async () => {
    const { session, remote } = await setup()
    const projects = session.listProjects()
    const projectsCall = await remote.answer('projects.list', { projects: [{ id: 'p1', name: 'Site', path: '/w/site', order: 0 }, { bad: true }] })
    expect(projectsCall.params).toEqual({})
    expect(await projects).toEqual([{ id: 'p1', name: 'Site', path: '/w/site' }])

    const threads = session.listThreads({ projectId: 'p1' })
    const listCall = await remote.answer('threads.list', {
      threads: [
        { id: 't1', name: 'Old', projectId: 'p1', updatedAt: '2026-01-01T00:00:00Z' },
        { id: 't2', name: 'New', projectId: 'p1', updatedAt: '2026-02-01T00:00:00Z', pinnedAt: '2026-02-01T00:00:00Z' },
      ],
    })
    expect(listCall.params).toEqual({ projectId: 'p1' })
    expect((await threads).map((thread) => [thread.id, thread.pinned])).toEqual([
      ['t2', true],
      ['t1', false],
    ])

    const search = session.listThreads({ query: ' fix ' })
    const searchCall = await remote.answer('threads.search', { results: [{ threadId: 't1', threadName: 'Old' }, { threadId: 'gone' }] })
    expect(searchCall.params).toEqual({ query: 'fix', limit: 50 })
    await remote.answer('threads.list', { threads: [{ id: 't1', name: 'Old', updatedAt: '2026-01-01T00:00:00Z' }] })
    expect((await search).map((thread) => thread.id)).toEqual(['t1'])

    const created = session.createThread({ projectId: 'p1', title: '' })
    const createCall = await remote.answer('threads.create', { thread: { id: 't3', name: 'New thread', projectId: 'p1', updatedAt: '2026-03-01T00:00:00Z' }, threads: [] })
    expect(createCall.params).toEqual({ name: 'New Thread', projectId: 'p1' })
    expect(createCall.idem).toBeTruthy()
    expect(await created).toMatchObject({ id: 't3', title: 'New thread', projectId: 'p1' })

    // A folder on the computer becomes a project; the computer's refusal comes back in its words.
    const opened = session.openProject('/home/me/code/notes')
    const openCall = await remote.answer('projects.open', { ok: true, project: { id: 'p9', name: 'notes', path: '/home/me/code/notes' } })
    expect(openCall.params).toEqual({ path: '/home/me/code/notes' })
    expect(openCall.idem).toBeTruthy()
    expect(await opened).toEqual({ ok: true, project: { id: 'p9', name: 'notes', path: '/home/me/code/notes' } })
    const refused = session.openProject('/')
    await remote.answer('projects.open', { ok: false, error: 'Pick a folder, not the root of the disk.' })
    expect(await refused).toEqual({ ok: false, error: 'Pick a folder, not the root of the disk.' })
    session.close()
  })

  it('opens a thread from its snapshot and follows live events', async () => {
    const { session, remote } = await setup()
    const seen: ChatItem[][] = []
    const opening = session.openThread('t1', (items) => seen.push(items))
    const open = await remote.answer('bridge.thread.open', { descriptor: { id: 'str_t1' }, head: { epoch: 1, seq: 3 } })
    expect(open.params).toEqual({ threadId: 't1' })
    await remote.next('snapshot.get')
    const snapshot = { messages: [message('m1', 'user', 'Hi'), message('m0', 'system', 'hidden', 500, { hidden: true })], activeTurn: { active: false, running: false } }
    await remote.snapshotChunk(
      'str_t1',
      snapshotBodies('t1', snapshot).map((entry) => remote.record('str_t1', entry.type, entry.body)),
    )
    const unsubscribe = await opening
    expect(await remote.next('subscribe')).toEqual({ t: 'subscribe', stream: 'str_t1', after: { epoch: 1, seq: 3 } })
    expect(seen.at(-1)?.map((item) => item.text)).toEqual(['Hi'])

    await remote.events('str_t1', [
      remote.record('str_t1', 'thread.event', { threadId: 't1', type: 'thread.message', data: { threadId: 't1', message: message('m2', 'assistant', 'Hello', 2_000) } }),
    ])
    await until(() => seen.at(-1)?.length === 2)
    expect(seen.at(-1)?.[1]).toMatchObject({ id: 'm2', role: 'assistant', text: 'Hello', status: 'done' })

    unsubscribe()
    expect(await remote.next('unsubscribe')).toEqual({ t: 'unsubscribe', stream: 'str_t1' })
    session.close()
  })

  it('shows the older messages of a long thread page by page, including a page sent in parts', async () => {
    const { session, remote } = await setup()
    const seen: Array<{ items: ChatItem[]; state?: ThreadDisplayState }> = []
    const opening = session.openThread('t1', (items, state) => seen.push({ items, state }))
    await remote.answer('bridge.thread.open', { descriptor: { id: 'str_t1' }, head: { epoch: 1, seq: 3 } })
    await remote.next('snapshot.get')
    const all = Array.from({ length: 12 }, (_, n) => message(`m${n}`, 'assistant', `reply ${n} ${'x'.repeat(n === 7 ? 70_000 : 10)}`, 1_000 + n))
    // The computer's snapshot starts at m10 and says ten older messages are left.
    const snapshot = { messages: all.slice(10), earlier: { before: 'm10', count: 10 }, activeTurn: { active: false, running: false } }
    await remote.snapshotChunk('str_t1', snapshotBodies('t1', snapshot).map((entry) => remote.record('str_t1', entry.type, entry.body)))
    await opening
    await remote.next('subscribe')
    const shown = () => seen.at(-1)!.items.map((item) => item.id)
    expect(shown()).toEqual(['local-earlier', 'm10', 'm11'])
    expect(seen.at(-1)!.state?.earlier).toEqual({ count: 10, loadable: true })

    // The first page is larger than one RPC reply: it comes in two parts, checked against its hash.
    const first = session.loadEarlier('t1')
    const whole = new TextEncoder().encode(JSON.stringify({ messages: all.slice(5, 10), earlier: { before: 'm5', count: 5 } }))
    const half = Math.ceil(whole.length / 2)
    const hex = [...sha256(whole)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
    const request = await remote.answer('thread.messages', { paged: { id: 'reply-1', bytes: whole.length, pages: 2, sha256: hex } })
    expect(request.params).toEqual({ threadId: 't1', before: 'm10' })
    for (const [index, part] of [whole.subarray(0, half), whole.subarray(half)].entries()) {
      const page = await remote.answer('reply.page', { index, data: Buffer.from(part).toString('base64') })
      expect(page.params).toEqual({ id: 'reply-1', index })
    }
    await first
    expect(shown()).toEqual(['local-earlier', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10', 'm11'])
    expect(seen.at(-1)!.items[0]!.text).toBe('5 earlier messages')

    // The last page leaves nothing on the computer: the note goes.
    // Finding a quoted message asks for a bigger page; a plain read asks for none.
    const last = session.loadEarlier('t1', { limit: 500 })
    expect((await remote.answer('thread.messages', { messages: all.slice(0, 5) })).params).toEqual({ threadId: 't1', before: 'm5', limit: 500 })
    await last
    expect(shown()).toEqual(all.map((entry) => entry.id))
    expect(seen.at(-1)!.state?.earlier).toBeUndefined()
    session.close()
  })

  it.each([
    // The desktop's pages: each ends just before its cursor, 40 messages at most.
    ['exclusive pages, as the desktop sends them', [[45, 85], [5, 45], [0, 5]]],
    // A computer that repeats the cursor's message: the repeat is dropped.
    ['a page that overlaps the snapshot by one', [[45, 86], [5, 45], [0, 5]]],
  ] as const)('pages back cleanly from a 40-message, 256 KiB snapshot of a longer thread: %s', async (_, ranges) => {
    const { session, remote } = await setup()
    const seen: Array<{ items: ChatItem[]; state?: ThreadDisplayState }> = []
    const opening = session.openThread('t1', (items, state) => seen.push({ items, state }))
    await remote.answer('bridge.thread.open', { descriptor: { id: 'str_t1' }, head: { epoch: 1, seq: 3 } })
    await remote.next('snapshot.get')
    // 125 messages; the computer sends the newest 40 (about 256 KiB) and an `earlier` cursor for the other 85.
    const all = Array.from({ length: 125 }, (_, n) => message(`m${n}`, 'assistant', `reply ${n} ${'x'.repeat(6_400)}`, 1_000 + n))
    const snapshot = { messages: all.slice(85), earlier: { before: 'm85', count: 85 }, activeTurn: { active: false, running: false } }
    // The desktop's cap: at most 40 messages and 256 KiB of them; one more would not fit.
    const bytes = (rows: unknown[]) => new TextEncoder().encode(JSON.stringify(rows)).length
    expect(bytes(snapshot.messages)).toBeLessThanOrEqual(256 * 1024)
    expect(bytes(all.slice(84))).toBeGreaterThan(256 * 1024)
    await remote.snapshotChunk('str_t1', snapshotBodies('t1', snapshot).map((entry) => remote.record('str_t1', entry.type, entry.body)))
    await opening
    await remote.next('subscribe')
    const shown = () => seen.at(-1)!.items.map((item) => item.id)
    expect(shown()).toEqual(['local-earlier', ...all.slice(85).map((entry) => entry.id)])
    expect(seen.at(-1)!.state?.earlier).toEqual({ count: 85, loadable: true })

    // Two pages of 40, then the last 5.
    const pages = ranges.map(([from, to], index) => ({
      before: `m${[85, 45, 5][index]}`,
      body: { messages: all.slice(from, to), ...(from ? { earlier: { before: `m${from}`, count: from } } : {}) },
    }))
    for (const page of pages) {
      const loading = session.loadEarlier('t1')
      // A second scroll while a page is in flight shares the read.
      expect(session.loadEarlier('t1')).toBeInstanceOf(Promise)
      // A page this big is a paged reply, checked against its hash.
      const whole = new TextEncoder().encode(JSON.stringify(page.body))
      const parts = Math.ceil(whole.length / 48_000)
      const hex = [...sha256(whole)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
      const id = `reply-${page.before}`
      expect((await remote.answer('thread.messages', { paged: { id, bytes: whole.length, pages: parts, sha256: hex } })).params).toEqual({ threadId: 't1', before: page.before })
      for (let index = 0; index < parts; index++) {
        const part = whole.subarray(index * 48_000, (index + 1) * 48_000)
        await remote.answer('reply.page', { index, data: Buffer.from(part).toString('base64') })
      }
      await loading
    }
    expect(shown()).toEqual(all.map((entry) => entry.id))
    expect(new Set(shown()).size).toBe(all.length)
    expect(seen.at(-1)!.state?.earlier).toBeUndefined()
    // Nothing older is left: another scroll asks for nothing.
    await session.loadEarlier('t1')
    session.close()
  })

  it('says where the older messages are when the computer cannot send them, and drops a page that does not match its hash', async () => {
    const { session, remote } = await setup()
    const seen: ChatItem[][] = []
    const opening = session.openThread('t1', (items) => seen.push(items))
    await remote.answer('bridge.thread.open', { descriptor: { id: 'str_t1' }, head: { epoch: 1, seq: 3 } })
    await remote.next('snapshot.get')
    const snapshot = { messages: [message('m3', 'user', 'Hi')], earlier: { before: 'm3', count: 3 }, activeTurn: { active: false, running: false } }
    await remote.snapshotChunk('str_t1', snapshotBodies('t1', snapshot).map((entry) => remote.record('str_t1', entry.type, entry.body)))
    await opening
    await remote.next('subscribe')

    const old = session.loadEarlier('t1')
    const refused = await remote.next('rpc.request')
    await remote.send({ t: 'rpc.result', id: refused.id, error: { code: 'forbidden', message: 'forbidden', retryable: false } })
    await expect(old).rejects.toThrow('This computer cannot send older messages to the phone yet')

    const forged = session.loadEarlier('t1')
    const body = new TextEncoder().encode(JSON.stringify({ messages: [message('evil', 'assistant', 'not what was hashed')] }))
    await remote.answer('thread.messages', { paged: { id: 'reply-2', bytes: body.length, pages: 1, sha256: '0'.repeat(64) } })
    await remote.answer('reply.page', { index: 0, data: Buffer.from(body).toString('base64') })
    await expect(forged).rejects.toThrow()
    expect(seen.at(-1)!.map((item) => item.id)).toEqual(['local-earlier', 'm3'])
    session.close()
  })

  it('reads the thread again when the computer skips a live record of a large applet reply', async () => {
    const { session, remote } = await setup()
    const seen: ChatItem[][] = []
    const opening = session.openThread('t1', (items) => seen.push(items))
    await remote.answer('bridge.thread.open', { descriptor: { id: 'str_t1' }, head: { epoch: 1, seq: 3 } })
    await remote.next('snapshot.get')
    await remote.snapshotChunk(
      'str_t1',
      snapshotBodies('t1', { messages: [message('m1', 'user', 'Make a budget tool')] }).map((entry) => remote.record('str_t1', entry.type, entry.body)),
    )
    await opening
    await remote.next('subscribe')
    await remote.send({ t: 'caughtUp', stream: 'str_t1' })

    // The finished reply is over 48 KiB, so the computer republishes the whole thread as a fresh
    // snapshot: begin, 32 KiB chunks and end. An older computer dropped some of those records.
    const reply = appletReply('m2', 2_000)
    const refreshed = { messages: [message('m1', 'user', 'Make a budget tool'), reply] }
    const records = snapshotBodies('t1', refreshed).map((entry) => remote.record('str_t1', entry.type, entry.body))
    expect(records.length).toBeGreaterThan(4)
    for (const [index, record] of records.entries()) if (index !== 2) await remote.events('str_t1', [record])

    // The phone notices the gap and reads the thread again instead of staying behind for good.
    expect(await remote.next('unsubscribe')).toEqual({ t: 'unsubscribe', stream: 'str_t1' })
    await remote.next('snapshot.get')
    await remote.snapshotChunk('str_t1', snapshotBodies('t1', refreshed).map((entry) => remote.record('str_t1', entry.type, entry.body)))
    expect(await remote.next('subscribe')).toEqual({ t: 'subscribe', stream: 'str_t1', after: { epoch: 1, seq: remote.seq } })
    await until(() => seen.at(-1)?.length === 2)
    expect(seen.at(-1)?.[1]).toMatchObject({ id: 'm2', role: 'assistant', status: 'done', text: 'Here is a budget tool.\n\nMove the slider.' })
    expect(seen.at(-1)?.[1].parts?.[1]).toMatchObject({ type: 'applet', applet: { title: 'Budget', source: { title: 'Budget' } } })
    expect(session.state()).toBe('open')
    session.close()
  })

  it('follows on silently on the current path when a retired path ends the thread’s stream', async () => {
    const { session, remote } = await setup()
    const seen: ChatItem[][] = []
    const opening = session.openThread('t1', (items) => seen.push(items))
    await remote.answer('bridge.thread.open', { descriptor: { id: 'str_t1' }, head: { epoch: 1, seq: 3 } })
    await remote.next('snapshot.get')
    await remote.snapshotChunk('str_t1', snapshotBodies('t1', { messages: [message('m1', 'user', 'Hi')] }).map((entry) => remote.record('str_t1', entry.type, entry.body)))
    await opening
    await remote.next('subscribe')
    await remote.send({ t: 'caughtUp', stream: 'str_t1' })
    const head = remote.seq

    // The relay leg retires after a direct path took over; the computer itself stays connected.
    const retired = { code: 'peer_offline', message: 'peer_offline (stream ended: connection closed: closed here (path_replaced))' }
    await remote.send({ t: 'error', re: 'str_t1', error: retired } as never)

    // The stream follows on from the last record, with no second read of the thread and no error line.
    expect(await remote.next('subscribe')).toEqual({ t: 'subscribe', stream: 'str_t1', after: { epoch: 1, seq: head } })
    await remote.events('str_t1', [
      remote.record('str_t1', 'thread.event', { threadId: 't1', type: 'thread.message', data: { threadId: 't1', message: message('m2', 'assistant', 'Hello', 2_000) } }),
    ])
    await until(() => seen.at(-1)?.length === 2)
    expect(remote.has('snapshot.get')).toBe(false)
    expect(seen.flat().some((item) => item.status === 'error' || /stopped updating/.test(item.text ?? ''))).toBe(false)
    expect(session.state()).toBe('open')
    session.close()
  })

  it('follows on at once only twice, then after a growing wait, then says the thread stopped updating', async () => {
    const { session, remote } = await setup()
    const seen: ChatItem[][] = []
    const opening = session.openThread('t1', (items) => seen.push(items))
    await remote.answer('bridge.thread.open', { descriptor: { id: 'str_t1' }, head: { epoch: 1, seq: 3 } })
    await remote.next('snapshot.get')
    await remote.snapshotChunk('str_t1', snapshotBodies('t1', { messages: [message('m1', 'user', 'Hi')] }).map((entry) => remote.record('str_t1', entry.type, entry.body)))
    await opening
    await remote.next('subscribe')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const lose = () => remote.send({ t: 'error', re: 'str_t1', error: { code: 'peer_offline', message: 'path_replaced' } } as never)
      const errorShown = () => seen.flat().some((item) => item.status === 'error')
      for (let i = 0; i < 2; i++) {
        await lose()
        await remote.next('subscribe')
      }
      for (const wait of [PATH_RETRY_MS, 2 * PATH_RETRY_MS, 4 * PATH_RETRY_MS]) {
        await lose()
        await vi.advanceTimersByTimeAsync(wait - 1)
        expect(remote.has('subscribe')).toBe(false)
        await vi.advanceTimersByTimeAsync(1)
        await remote.next('subscribe')
      }
      expect(errorShown()).toBe(false)
      await lose()
      await until(errorShown)
      expect(seen.at(-1)?.at(-1)?.text).toMatch(/This thread stopped updating/)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(remote.has('subscribe')).toBe(false)
    } finally {
      vi.useRealTimers()
      session.close()
    }
  })

  it('drops a waiting follow-on when the thread is closed, with no error and no new subscription', async () => {
    const { session, remote } = await setup()
    const seen: ChatItem[][] = []
    const opening = session.openThread('t1', (items) => seen.push(items))
    await remote.answer('bridge.thread.open', { descriptor: { id: 'str_t1' }, head: { epoch: 1, seq: 3 } })
    await remote.next('snapshot.get')
    await remote.snapshotChunk('str_t1', snapshotBodies('t1', { messages: [message('m1', 'user', 'Hi')] }).map((entry) => remote.record('str_t1', entry.type, entry.body)))
    const unsubscribe = await opening
    await remote.next('subscribe')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      for (let i = 0; i < 3; i++) {
        await remote.send({ t: 'error', re: 'str_t1', error: { code: 'peer_offline', message: 'path_replaced' } } as never)
        if (i < 2) await remote.next('subscribe')
      }
      // The third waits; the thread is left meanwhile.
      unsubscribe()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(remote.has('subscribe')).toBe(false)
      expect(seen.flat().some((item) => item.status === 'error')).toBe(false)
    } finally {
      vi.useRealTimers()
      session.close()
    }
  })

  it('reads the thread again on the current path when that read is also lost with the retired path', async () => {
    const { session, remote } = await setup()
    const seen: ChatItem[][] = []
    const opening = session.openThread('t1', (items) => seen.push(items))
    await remote.answer('bridge.thread.open', { descriptor: { id: 'str_t1' }, head: { epoch: 1, seq: 3 } })
    await remote.next('snapshot.get')
    const bodies = () => snapshotBodies('t1', { messages: [message('m1', 'user', 'Hi')] }).map((entry) => remote.record('str_t1', entry.type, entry.body))
    await remote.snapshotChunk('str_t1', bodies())
    await opening
    await remote.next('subscribe')
    await remote.send({ t: 'caughtUp', stream: 'str_t1' })

    // The computer asks for a fresh read, and that read is cut off when the old path retires.
    await remote.snapshotRequired('str_t1', 'gap')
    await remote.next('snapshot.get')
    const retired = { code: 'peer_offline', message: 'peer_offline (stream ended: connection closed: closed here (path_replaced))' }
    await remote.send({ t: 'error', re: 'str_t1', error: retired } as never)

    // It is read again, and nothing says the thread stopped updating.
    await remote.next('snapshot.get')
    await remote.snapshotChunk('str_t1', bodies())
    await remote.next('subscribe')
    expect(seen.flat().some((item) => item.status === 'error' || /stopped updating/.test(item.text ?? ''))).toBe(false)
    session.close()
  })

  it('holds live records that overtake the replay until the replay fills the gap', async () => {
    const { session, remote } = await setup()
    const seen: ChatItem[][] = []
    const opening = session.openThread('t1', (items) => seen.push(items))
    await remote.answer('bridge.thread.open', { descriptor: { id: 'str_t1' }, head: { epoch: 1, seq: 3 } })
    await remote.next('snapshot.get')
    await remote.snapshotChunk(
      'str_t1',
      snapshotBodies('t1', { messages: [message('m1', 'user', 'Hi')] }).map((entry) => remote.record('str_t1', entry.type, entry.body)),
    )
    await opening
    await remote.next('subscribe')
    const event = (id: string, at: number) =>
      remote.record('str_t1', 'thread.event', { threadId: 't1', type: 'thread.message', data: { threadId: 't1', message: message(id, 'assistant', id, at) } })
    const replayed = event('m2', 2_000)
    const live = event('m3', 3_000)
    // Live records travel on the control lane and can arrive before replayed ones on the bulk lane.
    await remote.events('str_t1', [live])
    await remote.events('str_t1', [replayed], true)
    await remote.send({ t: 'caughtUp', stream: 'str_t1' })
    await until(() => seen.at(-1)?.length === 3)
    expect(seen.at(-1)?.map((item) => item.id)).toEqual(['m1', 'm2', 'm3'])
    expect(remote.has('snapshot.get')).toBe(false)
    session.close()
  })

  it('reads the pending questions again when the stream follows on after a lost path', async () => {
    const { session, remote } = await setup()
    const states: Array<ThreadDisplayState | undefined> = []
    const opening = session.openThread('t1', (_items, state) => states.push(state))
    await remote.answer('bridge.thread.open', { descriptor: { id: 'str_t1' }, head: { epoch: 1, seq: 3 } })
    await remote.next('snapshot.get')
    await remote.snapshotChunk('str_t1', snapshotBodies('t1', { messages: [message('m1', 'user', 'Hi')] }).map((entry) => remote.record('str_t1', entry.type, entry.body)))
    await opening
    await remote.next('subscribe')

    await remote.send({ t: 'error', re: 'str_t1', error: { code: 'peer_offline', message: 'path_replaced' } } as never)
    await remote.next('subscribe')
    // A question asked while the stream was lost shows from the read after it follows on.
    const pending = [{ requestId: 'q1', threadId: 't1', questions: [{ id: 'a', prompt: 'Go?', options: [{ id: 'y', label: 'Yes' }] }] }]
    await remote.answer('orchestrator.pendingQuestions', { pending })
    await until(() => states.at(-1)?.questions.length === 1)
    session.close()
  })

  it('never lets an older pending-questions answer undo a newer list after a lost path', async () => {
    const { session, remote } = await setup()
    const states: Array<ThreadDisplayState | undefined> = []
    const opening = session.openThread('t1', (_items, state) => states.push(state))
    await remote.answer('bridge.thread.open', { descriptor: { id: 'str_t1' }, head: { epoch: 1, seq: 3 } })
    await remote.next('snapshot.get')
    await remote.snapshotChunk('str_t1', snapshotBodies('t1', { messages: [message('m1', 'user', 'Hi')] }).map((entry) => remote.record('str_t1', entry.type, entry.body)))
    await opening
    await remote.next('subscribe')

    await remote.send({ t: 'error', re: 'str_t1', error: { code: 'peer_offline', message: 'path_replaced' } } as never)
    await remote.next('subscribe')
    const ask = await remote.next('rpc.request')
    expect(ask).toMatchObject({ method: 'orchestrator.pendingQuestions' })
    const question = (requestId: string) => ({ requestId, threadId: 't1', questions: [{ id: 'a', prompt: 'Go?', options: [{ id: 'y', label: 'Yes' }] }] })
    // The stream sends an empty list, the same as shown: the older answer still does not undo it.
    await remote.delta('str_t1', { threadId: 't1', type: 'questions.updated', data: { threadId: 't1', pending: [] } })
    await remote.send({ t: 'rpc.result', id: ask.id, result: { pending: [question('q1')] } })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(states.at(-1)?.questions ?? []).toEqual([])

    // A snapshot the stream sends with no questions also wins over a read that began before it.
    await remote.send({ t: 'error', re: 'str_t1', error: { code: 'peer_offline', message: 'path_replaced' } } as never)
    await remote.next('subscribe')
    const beforeSnapshot = await remote.next('rpc.request')
    await remote.events('str_t1', snapshotBodies('t1', { messages: [message('m1', 'user', 'Hi')], pendingQuestions: [] }).map((entry) => remote.record('str_t1', entry.type, entry.body)))
    await remote.send({ t: 'rpc.result', id: beforeSnapshot.id, result: { pending: [question('q1')] } })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(states.at(-1)?.questions ?? []).toEqual([])

    // Two reads overlap: the later one's answer wins, whichever comes first, and one read never blocks another.
    for (let i = 0; i < 2; i++) {
      await remote.send({ t: 'error', re: 'str_t1', error: { code: 'peer_offline', message: 'path_replaced' } } as never)
      await remote.next('subscribe')
    }
    const first = await remote.next('rpc.request')
    const second = await remote.next('rpc.request')
    await remote.send({ t: 'rpc.result', id: second.id, result: { pending: [question('q2')] } })
    await until(() => states.at(-1)?.questions[0]?.requestId === 'q2')
    await remote.send({ t: 'rpc.result', id: first.id, result: { pending: [question('q1')] } })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(states.at(-1)?.questions.map((entry) => entry.requestId)).toEqual(['q2'])
    session.close()
  })

  it('does not bring back an answered question from a read that began before the answer', async () => {
    const { session, remote } = await setup()
    const states: Array<ThreadDisplayState | undefined> = []
    const opening = session.openThread('t1', (_items, state) => states.push(state))
    await remote.answer('bridge.thread.open', { descriptor: { id: 'str_t1' }, head: { epoch: 1, seq: 3 } })
    await remote.next('snapshot.get')
    const q1 = { requestId: 'q1', threadId: 't1', questions: [{ id: 'a', prompt: 'Go?', options: [{ id: 'y', label: 'Yes' }] }] }
    await remote.snapshotChunk('str_t1', snapshotBodies('t1', { messages: [message('m1', 'user', 'Hi')], pendingQuestions: [q1] }).map((entry) => remote.record('str_t1', entry.type, entry.body)))
    await opening
    await remote.next('subscribe')

    await remote.send({ t: 'error', re: 'str_t1', error: { code: 'peer_offline', message: 'path_replaced' } } as never)
    await remote.next('subscribe')
    const early = await remote.next('rpc.request')
    expect(early).toMatchObject({ method: 'orchestrator.pendingQuestions' })
    const answering = session.answerQuestions('t1', 'q1', { a: 'y' })
    await remote.answer('orchestrator.answerQuestions', { ok: true })
    await remote.answer('orchestrator.pendingQuestions', { pending: [] })
    expect(await answering).toEqual({ ok: true })
    await remote.send({ t: 'rpc.result', id: early.id, result: { pending: [q1] } })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(states.at(-1)?.questions).toEqual([])
    session.close()
  })

  it('has the background work read again when the stream follows on after a lost path', async () => {
    const { session, remote } = await setup({ privateThreadStreams: true })
    const opening = session.openThread('t1', () => undefined)
    await remote.answer('bridge.thread.open', { descriptor: { id: 'str_t1' }, head: { epoch: 1, seq: 3 } })
    await remote.next('snapshot.get')
    await remote.snapshotChunk('str_t1', snapshotBodies('t1', { messages: [message('m1', 'user', 'Hi')] }).map((entry) => remote.record('str_t1', entry.type, entry.body)))
    await opening
    await remote.next('subscribe')
    const seen: string[][] = []
    const stop = session.background.watch('t1', (jobs) => seen.push(jobs.map((job) => job.key)))
    await remote.answer('routed.threads.backgroundWork', { ok: true, result: { threadId: 't1', providerWork: false, items: [] } })
    await remote.answer('routed.subagents.list', { ok: true, result: { threadId: 't1', subagents: [] } })

    await remote.send({ t: 'error', re: 'str_t1', error: { code: 'peer_offline', message: 'path_replaced' } } as never)
    await remote.next('subscribe')
    // A job that started while the stream was lost shows from the read after it follows on.
    const item = { id: 'b1', kind: 'background', description: 'npm test', startedAt: '2026-12-08T10:00:00Z', until: '2026-12-08T11:00:00Z' }
    await remote.answer('routed.threads.backgroundWork', { ok: true, result: { threadId: 't1', providerWork: false, items: [item] } })
    await until(() => seen.at(-1)?.[0] === 'b1')
    stop()
    session.close()
  })

  it('hands the background work its thread’s stream pushes to whoever follows it', async () => {
    const { session, remote } = await setup({ privateThreadStreams: true })
    const opening = session.openThread('t1', () => undefined)
    await remote.answer('bridge.thread.open', { descriptor: { id: 'str_t1' }, head: { epoch: 1, seq: 3 } })
    await remote.next('snapshot.get')
    await remote.snapshotChunk('str_t1', snapshotBodies('t1', { messages: [message('m1', 'user', 'Hi')] }).map((entry) => remote.record('str_t1', entry.type, entry.body)))
    await opening
    await remote.next('subscribe')

    const seen: string[][] = []
    const stop = session.background.watch('t1', (jobs) => seen.push(jobs.map((job) => job.key)))
    await remote.answer('routed.threads.backgroundWork', { ok: true, result: { threadId: 't1', providerWork: false, items: [] } })
    await remote.answer('routed.subagents.list', { ok: true, result: { threadId: 't1', subagents: [] } })
    await remote.delta('str_t1', {
      threadId: 't1',
      type: 'thread.backgroundWork',
      data: { threadId: 't1', providerWork: false, items: [{ id: 'b1', kind: 'background', description: 'npm test', startedAt: '2026-12-08T10:00:00Z', until: '2026-12-08T11:00:00Z' }] },
    })
    await until(() => seen.at(-1)?.[0] === 'b1')
    stop()
    session.close()
  })

  it('streams live deltas and answers pending questions', async () => {
    const { session, remote, leaf } = await setup()
    expect(leaf.caps).toBeDefined()
    const seen: Array<{ items: ChatItem[]; state?: ThreadDisplayState }> = []
    const opening = session.openThread('t1', (items, state) => seen.push({ items, state }))
    await remote.answer('bridge.thread.open', { descriptor: { id: 'str_t1' }, head: { epoch: 1, seq: 3 } })
    await remote.next('snapshot.get')
    const pending = [{ requestId: 'q1', threadId: 't1', questions: [{ id: 'pick', prompt: 'Which?', options: [{ id: 'a', label: 'A' }] }] }]
    await remote.snapshotChunk(
      'str_t1',
      snapshotBodies('t1', { messages: [message('m1', 'user', 'Hi')], pendingQuestions: pending }).map((entry) => remote.record('str_t1', entry.type, entry.body)),
    )
    await opening
    await remote.next('subscribe')
    expect(seen.at(-1)?.state?.questions.map((entry) => entry.requestId)).toEqual(['q1'])

    // Presence is ignored; a delta for the subscribed stream shows the reply as it is written.
    await remote.presence('str_t1')
    await remote.delta('str_t1', { threadId: 't1', type: 'thread.message', data: { threadId: 't1', message: message('m2', 'assistant', 'Wor', 2_000, { streaming: true }) } })
    await until(() => seen.at(-1)?.items.length === 2)
    expect(seen.at(-1)?.items[1]).toMatchObject({ id: 'm2', text: 'Wor', status: 'streaming' })
    expect(session.state()).toBe('open')

    // Every try of one answer names the same key, so the computer takes it once.
    const answering = session.answerQuestions('t1', 'q1', { pick: 'a' }, { key: 'answer-key-1' })
    const call = await remote.answer('orchestrator.answerQuestions', { ok: true })
    expect(call.params).toEqual({ threadId: 't1', requestId: 'q1', answers: { pick: 'a' } })
    expect(call.idem).toBe('answer-key-1')
    await remote.answer('orchestrator.pendingQuestions', { pending: [] })
    expect(await answering).toEqual({ ok: true })
    expect(seen.at(-1)?.state?.questions).toEqual([])

    // Answered first elsewhere: the phone learns with what, and from where.
    const late = session.answerQuestions('t1', 'q3', { approval: 'reject' })
    const lateCall = await remote.answer('orchestrator.answerQuestions', { ok: false, reason: 'already_answered', decision: 'allow', answeredBy: { kind: 'user', via: 'gui' } })
    expect(lateCall.idem).toBeTruthy()
    await remote.answer('orchestrator.pendingQuestions', { pending: [] })
    expect(await late).toEqual({ ok: false, reason: 'already_answered', decision: 'allow', answeredBy: { kind: 'user', via: 'gui' } })

    const dismissing = session.dismissQuestions('t1', 'q2')
    const dismiss = await remote.answer('orchestrator.dismissQuestions', { ok: false })
    expect(dismiss.params).toEqual({ threadId: 't1', requestId: 'q2' })
    await remote.answer('orchestrator.pendingQuestions', { pending: [] })
    expect(await dismissing).toBe(false)
    session.close()
  })

  it('sends, stops its own run and stops turns started elsewhere', async () => {
    const { session, remote, closed } = await setup()
    // The send waits out its early-failure window: jump past it instead of sleeping.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      // A turn this phone did not start is stopped too, under a fresh id an older computer's bridge accepts.
      const elsewhere = session.abort('t1')
      const other = await remote.answer('orchestrator.abort', { ok: true })
      const sent = other.params as { threadId: string; run: unknown }
      expect(sent.threadId).toBe('t1')
      expect(isId('rpc', sent.run)).toBe(true)
      await elsewhere

      // Nothing was running: no error.
      const idle = session.abort('t1')
      await remote.answer('orchestrator.abort', { ok: false })
      await remote.answer('orchestrator.isTurnActive', { active: false })
      await idle

      // An older computer kept the turn: the phone says so instead of looking stopped.
      const kept = session.abort('t1')
      const keptCheck = expect(kept).rejects.toThrow(/still running in this thread/)
      await remote.answer('orchestrator.abort', { ok: false })
      const status = await remote.answer('orchestrator.isTurnActive', { active: true })
      expect(status.deadlineMs).toBe(STOP_CHECK_DEADLINE_MS)
      await keptCheck

      // A turn the computer is still starting counts as running.
      const starting = session.abort('t1')
      const startingCheck = expect(starting).rejects.toThrow(/still running in this thread/)
      await remote.answer('orchestrator.abort', { ok: false })
      await remote.answer('orchestrator.isTurnActive', { active: false, running: true })
      await startingCheck

      // A check that fails is not taken as stopped.
      const unchecked = session.abort('t1')
      const uncheckedCheck = expect(unchecked).rejects.toThrow(/didn’t confirm this reply stopped/)
      await remote.answer('orchestrator.abort', { ok: false })
      const failing = await remote.next('rpc.request')
      await remote.send({ t: 'rpc.result', id: failing.id, error: { code: 'unavailable', message: 'unavailable', retryable: true } })
      await uncheckedCheck

      // A check with no answer gives up at the limit and is cancelled, not left to retry.
      const silent = session.abort('t1')
      const silentCheck = expect(silent).rejects.toThrow(/didn’t confirm this reply stopped/)
      await remote.answer('orchestrator.abort', { ok: false })
      const unanswered = await remote.next('rpc.request')
      expect(unanswered.method).toBe('orchestrator.isTurnActive')
      await vi.advanceTimersByTimeAsync(STOP_CHECK_DEADLINE_MS)
      await silentCheck
      expect(await remote.next('rpc.cancel')).toMatchObject({ id: unanswered.id })

      // An older computer refuses a Stop of another device's send (or from a phone without the chat grant) with a bare
      // `forbidden`: the phone says where to stop it.
      const theirs = session.abort('t1')
      const theirsCheck = expect(theirs).rejects.toThrow(/didn’t let this phone stop this reply/)
      const refused = await remote.next('rpc.request')
      await remote.send({ t: 'rpc.result', id: refused.id, error: { code: 'forbidden', message: 'forbidden', retryable: false } })
      await theirsCheck

      const sending = session.send('t1', 'Do it')
      const request = await remote.next('rpc.request')
      expect(request).toMatchObject({ method: 'orchestrator.send', params: { threadId: 't1', content: 'Do it' } })
      expect(request.idem).toBeTruthy()
      expect(request.deadlineMs).toBe(6 * 60 * 60 * 1000)
      await vi.advanceTimersByTimeAsync(SEND_EARLY_WINDOW_MS)
      await sending
      await expect(session.send('t1', 'again')).rejects.toThrow(/already running/)

      const stopping = session.abort('t1')
      const abort = await remote.next('rpc.request')
      expect(abort).toMatchObject({ method: 'orchestrator.abort', params: { threadId: 't1', run: request.id } })
      await remote.send({ t: 'rpc.result', id: abort.id, result: { ok: true } })
      await stopping
      await remote.send({ t: 'rpc.result', id: request.id, result: { ok: true } })

      const active = session.isTurnActive('t1')
      const check = await remote.answer('orchestrator.isTurnActive', { active: true, running: true })
      expect(check.params).toEqual({ threadId: 't1' })
      expect(await active).toBe(true)

      session.close()
      await until(() => closed() === 1)
      expect(session.state()).toBe('closed')
    } finally {
      vi.useRealTimers()
    }
  })

  it('takes a routed Stop’s ok: false as already ended, with no second look', async () => {
    const { session, remote } = await setup({ routedStop: true })
    const stopping = session.abort('t1')
    await remote.answer('orchestrator.abort', { ok: false })
    await stopping
    // The next request is the one after the Stop, not a status check.
    const active = session.isTurnActive('t1')
    await remote.answer('orchestrator.isTurnActive', { active: false })
    expect(await active).toBe(false)
    session.close()
  })

  it('names the run it saw in a Stop, and says so when another started before the Stop arrived', async () => {
    const open = async (routedStop: boolean, snapshot: Record<string, unknown>) => {
      const { session, remote } = await setup({ routedStop })
      const states: Array<ThreadDisplayState | undefined> = []
      const opening = session.openThread('t1', (_items, state) => states.push(state))
      await remote.answer('bridge.thread.open', { descriptor: { id: 'str_t1' }, head: { epoch: 1, seq: 3 } })
      await remote.next('snapshot.get')
      await remote.snapshotChunk('str_t1', snapshotBodies('t1', { messages: [message('m1', 'user', 'Hi')], ...snapshot }).map((entry) => remote.record('str_t1', entry.type, entry.body)))
      await opening
      await remote.next('subscribe')
      return { session, remote, states }
    }
    // A computer's bridge that names the run in its snapshot takes it in the Stop.
    const named = await open(false, { activeTurn: { active: true, running: true, runId: 'run-1' } })
    const stopping = named.session.abort('t1')
    const stopped = expect(stopping).rejects.toThrow(/another one started before the Stop arrived/)
    const call = await named.remote.answer('orchestrator.abort', { ok: false })
    expect(call.params).toMatchObject({ threadId: 't1', runId: 'run-1' })
    await named.remote.answer('orchestrator.isTurnActive', { active: true })
    await stopped
    named.session.close()

    // An older bridge names no run, and says nothing of a named Stop: the Stop names none either, as before.
    const older = await open(false, { activeTurn: { active: true, running: true }, turnState: { threadId: 't1', turnId: 'run-1', phase: 'running' } })
    const plain = older.session.abort('t1')
    await older.remote.answer('net.info', {})
    const plainCall = await older.remote.answer('orchestrator.abort', { ok: true })
    expect(plainCall.params).not.toHaveProperty('runId')
    await plain
    older.session.close()

    // A thread opened idle whose reply starts live: the computer says it takes a named Stop, so the Stop names the run.
    const live = await open(false, { activeTurn: { active: false, running: false } })
    await live.remote.events('str_t1', [live.remote.record('str_t1', 'thread.event', { threadId: 't1', type: 'turn.state', data: { threadId: 't1', turnId: 'run-live', phase: 'thinking' } })])
    await until(() => live.states.at(-1)?.phase === 'thinking')
    const liveStop = live.session.abort('t1')
    await live.remote.answer('net.info', { stopRun: 1 })
    const liveCall = await live.remote.answer('orchestrator.abort', { ok: true })
    expect(liveCall.params).toMatchObject({ threadId: 't1', runId: 'run-live' })
    await liveStop
    live.session.close()

    // A routed Stop of a run still being set up names it only to a computer that takes that; an older one gets none.
    const queued = await open(true, { activeTurn: { active: false, running: false } })
    await queued.remote.events('str_t1', [queued.remote.record('str_t1', 'thread.event', { threadId: 't1', type: 'turn.state', data: { threadId: 't1', turnId: 'run-q', phase: 'queued' } })])
    await until(() => queued.states.at(-1)?.phase === 'queued')
    const queuedStop = queued.session.abort('t1')
    await queued.remote.answer('net.info', {})
    const queuedCall = await queued.remote.answer('orchestrator.abort', { ok: true })
    expect(queuedCall.params).not.toHaveProperty('runId')
    await queuedStop
    queued.session.close()

    // A routed Stop takes the run from every computer, from the turn state; one that ended with nothing running since is done.
    const routed = await open(true, { activeTurn: { active: true, running: true }, turnState: { threadId: 't1', turnId: 'run-2', phase: 'running' } })
    const routedStop = routed.session.abort('t1')
    const routedCall = await routed.remote.answer('orchestrator.abort', { ok: false, ignored: true, reason: 'run_not_active' })
    expect(routedCall.params).toMatchObject({ threadId: 't1', runId: 'run-2' })
    await routed.remote.answer('orchestrator.isTurnActive', { active: false })
    await routedStop
    routed.session.close()
  })

  it('keeps the close error message as one short line', async () => {
    const { session, leaf } = await setup()
    expect(session.endMessage()).toBeUndefined()
    leaf.close(new NetError('route_unreachable', `The relay closed\n the connection ${'x'.repeat(300)}`))
    expect(session.endReason()).toBe('ended')
    const message = session.endMessage()!
    expect(message.startsWith('The relay closed the connection x')).toBe(true)
    expect(message).toHaveLength(160)
    expect(message.endsWith('…')).toBe(true)
  })

  it.each(['send', 'enqueue'] as const)('ends thread access when %s admission finds the thread missing', async (method) => {
    const { session, remote } = await setup({ routedStop: true })
    const ended = vi.fn()
    session.onThreadAccessEnd(ended)
    try {
      const sending = session[method]('t1', 'Hi', { waitForAcceptance: true })
      const request = await remote.next('rpc.request')
      await remote.send({ t: 'rpc.result', id: request.id, error: { code: 'thread_not_found', message: 'The thread is gone.', retryable: false } })
      await expect(sending).rejects.toMatchObject({ code: 'thread_not_found' })
      expect(ended).toHaveBeenCalledExactlyOnceWith('t1')
    } finally {
      session.close()
    }
  })

  it('throws a send that fails at once', async () => {
    const { session, remote } = await setup()
    const sending = session.send('t1', 'Hi')
    const request = await remote.next('rpc.request')
    await remote.send({ t: 'rpc.result', id: request.id, error: { code: 'forbidden', message: 'forbidden', retryable: false } })
    await expect(sending).rejects.toMatchObject({ code: 'forbidden' })
    session.close()
  })
})

describe('composer controls', () => {
  it('reads the computer options and the thread model, and stores a new model on the thread', async () => {
    const { session, remote } = await setup()
    const options = session.composerOptions('t1')
    const optionsCall = await remote.answer('composer.options', {
      providers: [
        { id: 'anthropic', instanceId: 'pi:anthropic', label: 'Anthropic', models: [{ id: 'claude-opus-4-8', label: 'Claude Opus 4.8', efforts: ['low', 'high'], speed: 'weird' }, { bad: 1 }] },
        { nope: true },
      ],
      defaultModel: { instanceId: 'pi:anthropic', llmProvider: 'anthropic', model: 'claude-opus-4-8:high' },
      modes: ['plan', 'agent', 'build'],
      skills: [{ id: 's1', name: 'Review', description: 'Look', skillPath: '/secret' }],
      commands: [{ name: 'new', description: 'New', aliases: ['reset'], argsHint: '[title]' }],
    })
    expect(optionsCall.params).toEqual({ threadId: 't1' })
    expect(await options).toEqual({
      providers: [{ id: 'anthropic', instanceId: 'pi:anthropic', label: 'Anthropic', models: [{ id: 'claude-opus-4-8', label: 'Claude Opus 4.8', efforts: ['low', 'high'] }] }],
      defaultModel: { instanceId: 'pi:anthropic', llmProvider: 'anthropic', model: 'claude-opus-4-8:high' },
      modes: ['plan', 'agent', 'build'],
      skills: [{ id: 's1', name: 'Review', description: 'Look' }],
      commands: [{ name: 'new', description: 'New', aliases: ['reset'], argsHint: '[title]' }],
    })

    const details = session.getThread('t1')
    await remote.answer('threads.get', { thread: { id: 't1', projectId: 'p1', modelOverride: { instanceId: 'pi:openai', llmProvider: 'openai', model: 'gpt-5.5:xhigh' } } })
    expect(await details).toEqual({ id: 't1', projectId: 'p1', model: { instanceId: 'pi:openai', llmProvider: 'openai', model: 'gpt-5.5:xhigh' } })

    const setting = session.setThreadModel('t1', { instanceId: 'pi:openai', llmProvider: 'openai', model: 'gpt-5.5:low' })
    const setCall = await remote.answer('threads.setModel', { ok: true })
    expect(setCall.params).toEqual({ threadId: 't1', model: { instanceId: 'pi:openai', llmProvider: 'openai', model: 'gpt-5.5:low' } })
    expect(setCall.idem).toBeTruthy()
    await setting

    // The desktop may keep the level apart from the model: it shows (and goes back) as that level, not the default.
    const split = session.getThread('t1')
    await remote.answer('threads.get', { thread: { id: 't1', modelOverride: { llmProvider: 'gemini', model: 'gemini-4-neon', effort: 'high' } } })
    const shown = (await split).model!
    expect(shown).toEqual({ llmProvider: 'gemini', model: 'gemini-4-neon:high', effort: 'high' })
    const providers = [{ id: 'gemini', label: 'Gemini', models: [{ id: 'gemini-4-neon', label: 'Neon', efforts: ['low', 'high'] }] }]
    expect(reasoningLevelLabel(effortsOf(providers, shown.llmProvider, shown.model).current!)).toBe('High')
    const back = session.setThreadModel('t1', shown)
    expect((await remote.answer('threads.setModel', { ok: true })).params).toEqual({ threadId: 't1', model: { llmProvider: 'gemini', model: 'gemini-4-neon', effort: 'high' } })
    await back

    const refused = session.setThreadModel('t1', { llmProvider: 'gone', model: 'x' })
    await remote.answer('threads.setModel', { ok: false, error: 'Unknown provider instance' })
    await expect(refused).rejects.toThrow('Unknown provider instance')
    session.close()
  })

  it('stages images in chunks, then sends them with the mode', async () => {
    const { session, remote } = await setup()
    // The send waits out its early-failure window: jump past it instead of sleeping.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const data = 'A'.repeat(48 * 1024 + 8)
      const sending = session.send('t1', 'Look', { mode: 'plan', images: [{ name: 'shot.png', mimeType: 'image/png', data }] })
      const first = await remote.answer('attachments.stage', { ok: true, received: 1, total: 2 })
      const upload = (first.params as { upload: string }).upload
      expect(first.params).toMatchObject({ index: 0, total: 2, name: 'shot.png', mimeType: 'image/png', data: 'A'.repeat(48 * 1024) })
      const second = await remote.answer('attachments.stage', { ok: true, received: 2, total: 2 })
      expect(second.params).toMatchObject({ upload, index: 1, data: 'AAAAAAAA' })
      const request = await remote.next('rpc.request')
      expect(request).toMatchObject({ method: 'orchestrator.send', params: { threadId: 't1', content: 'Look', mode: 'plan', attachments: [upload] } })
      await vi.advanceTimersByTimeAsync(SEND_EARLY_WINDOW_MS)
      await sending
      session.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('surfaces a turn the computer refused', async () => {
    const { session, remote } = await setup()
    const sending = session.send('t1', 'Hi')
    const request = await remote.next('rpc.request')
    await remote.send({ t: 'rpc.result', id: request.id, result: { text: '', silent: false, error: 'Thread already has a running turn: t1' } })
    await expect(sending).rejects.toThrow(/already has a running turn/)
    session.close()
  })

  it('queues, lists, reorders, removes and steers queued messages', async () => {
    const { session, remote } = await setup()
    const queueing = session.enqueue('t1', 'Next', { mode: { type: 'skill', skillId: 's1' } })
    const enqueue = await remote.answer('queue.enqueue', { ok: true, item: { id: 'q1' }, items: [] })
    expect(enqueue.params).toEqual({ threadId: 't1', content: 'Next', mode: { type: 'skill', skillId: 's1' } })
    await queueing

    const listing = session.listQueue('t1')
    await remote.answer('queue.list', { items: [{ id: 'q1', content: 'Next', images: [{ name: 'a.png' }], enqueuedAt: '2026-01-01T00:00:00Z', intent: 'normal', state: 'pending' }, { bad: true }] })
    expect(await listing).toEqual([{ id: 'q1', content: 'Next', imageCount: 1, enqueuedAt: Date.parse('2026-01-01T00:00:00Z'), intent: 'normal', state: 'pending' }])

    const reordering = session.reorderQueue('t1', ['q2', 'q1'])
    expect((await remote.answer('queue.reorder', { ok: true, items: [] })).params).toEqual({ threadId: 't1', orderedIds: ['q2', 'q1'] })
    await reordering

    const removing = session.removeQueued('t1', 'q1')
    await remote.answer('queue.remove', { ok: false, error: 'This message already started or is no longer queued.' })
    await expect(removing).rejects.toThrow(/already started/)

    // Steering a turn this phone did not start: queue the text, then move it into the turn.
    const steering = session.steer('t1', 'Use the other API')
    const steerQueue = await remote.answer('queue.enqueue', { ok: true, item: { id: 'q9' } })
    expect(steerQueue.params).toEqual({ threadId: 't1', content: 'Use the other API' })
    expect((await remote.answer('queue.promoteToSteer', { ok: true, items: [] })).params).toEqual({ threadId: 't1', itemId: 'q9' })
    await steering
    session.close()
  })

  it('counts a steer as delivered when the computer started the queued message before the promote reached it', async () => {
    const { session, remote } = await setup()
    // The answer lists the queue: the message is gone from it, so it already started.
    const started = session.steer('t1', 'Use the other API', { spoken: true })
    await remote.answer('queue.enqueue', { ok: true, item: { id: 'q9' } })
    await remote.answer('queue.promoteToSteer', { ok: false, items: [] })
    await expect(started).resolves.toBeUndefined()

    // A refusal with no list: the queue is read again by the message's id.
    const gone = session.steer('t1', 'Use the other API')
    await remote.answer('queue.enqueue', { ok: true, item: { id: 'q10' } })
    await remote.answer('queue.promoteToSteer', { ok: false, error: 'This message already started or is no longer queued.' })
    await remote.answer('queue.list', { items: [{ id: 'q1', content: 'Other', state: 'pending' }, { id: 'q10', content: 'Use the other API', state: 'running' }] })
    await expect(gone).resolves.toBeUndefined()

    // Still waiting in the queue: the computer refused the steer, so the message goes after the reply. It is queued,
    // never also failed back to the composer.
    const refused = session.steer('t1', 'Use the other API')
    await remote.answer('queue.enqueue', { ok: true, item: { id: 'q11' } })
    await remote.answer('queue.promoteToSteer', { ok: false, error: 'This turn takes no steer.', items: [{ id: 'q11', content: 'Use the other API', state: 'pending' }] })
    await expect(refused).resolves.toEqual({ itemId: 'q11', notReady: false })

    // The queue cannot be read: it is not counted as delivered, and stays the queue's.
    const unknown = session.steer('t1', 'Use the other API')
    await remote.answer('queue.enqueue', { ok: true, item: { id: 'q12' } })
    await remote.answer('queue.promoteToSteer', { ok: false, error: 'Busy.' })
    await remote.answer('queue.list', { nope: true })
    await expect(unknown).resolves.toEqual({ itemId: 'q12', notReady: false })
    session.close()
  })

  it('tells a steer that came before the reply started its turn apart, by its code or an older computer’s words', async () => {
    const { session, remote } = await setup()
    // An older computer's words, naming the run: the phone tries again quietly and never shows them.
    const early = session.steer('t1', 'When will it be ready?')
    await remote.answer('queue.enqueue', { ok: true, item: { id: 'q13' } })
    await remote.answer('queue.promoteToSteer', {
      ok: false,
      error: 'Run run:thread:9530dcd2-e248-4436-8991-32f78be289cc:ordinal:254 has not started its turn yet, so its mode is not known; try again once it is running.',
      items: [{ id: 'q13', content: 'When will it be ready?', state: 'pending' }],
    })
    await expect(early).resolves.toEqual({ itemId: 'q13', notReady: true })

    // A computer that names the reason.
    const typed = session.steer('t1', 'When will it be ready?')
    await remote.answer('queue.enqueue', { ok: true, item: { id: 'q14' } })
    await remote.answer('queue.promoteToSteer', { ok: false, code: 'run_not_ready', error: 'The reply has not started yet.', items: [{ id: 'q14', content: 'When will it be ready?', state: 'pending' }] })
    await expect(typed).resolves.toEqual({ itemId: 'q14', notReady: true })

    // Send now on a queued message gets the same typed error, without the run's id.
    const promote = session.steerQueued('t1', 'q14')
    await remote.answer('queue.promoteToSteer', { ok: false, reason: 'steer_target_not_ready', error: 'Run run:thread:x:ordinal:3 has not started its turn yet.', items: [{ id: 'q14', content: 'When will it be ready?', state: 'pending' }] })
    await expect(promote).rejects.toThrow(SteerNotReadyError)

    // A reply that ended keeps its code, so the composer stays quiet about the steer.
    const ended = session.steerQueued('t1', 'q14')
    await remote.answer('queue.promoteToSteer', { ok: false, code: 'run_not_active', error: 'That reply has ended.', items: [{ id: 'q14', content: 'When will it be ready?', state: 'pending' }] })
    await expect(ended).rejects.toMatchObject({ code: 'run_not_active' })

    // Any other refusal that names a run is said without it.
    const other = session.removeQueued('t1', 'q14')
    await remote.answer('queue.remove', { ok: false, error: 'Run run:thread:x:ordinal:3 holds this message.' })
    await expect(other).rejects.toThrow('The computer refused the request.')
    session.close()
  })

  it('edits a queued message in place and keeps newer text', async () => {
    const { session, remote } = await setup()
    const pending = (id: string, content: string) => ({ id, content, enqueuedAt: '2026-01-01T00:00:00Z', intent: 'normal', state: 'pending' })
    const editing = session.editQueued('t1', 'q1', ' Better ', 'Old')
    await remote.answer('queue.list', { items: [pending('q1', 'Old')], revision: 'r7' })
    const edit = await remote.answer('queue.edit', { item: pending('q1', 'Better'), items: [] })
    expect(edit.params).toEqual({ threadId: 't1', itemId: 'q1', content: 'Better', expectedRevision: 'r7' })
    expect((await editing).item.content).toBe('Better')

    // Changed elsewhere since the edit started: nothing is saved.
    const stale = session.editQueued('t1', 'q1', 'Mine', 'Old')
    await remote.answer('queue.list', { items: [pending('q1', 'Theirs')] })
    expect(await stale).toEqual({ item: expect.objectContaining({ content: 'Theirs' }), changed: true })
    session.close()
  })

  it('edits by replacing the message where the computer refuses queue.edit', async () => {
    const { session, remote } = await setup()
    const pending = (id: string, content: string) => ({ id, content, enqueuedAt: '2026-01-01T00:00:00Z', intent: 'normal', state: 'pending' })
    const editing = session.editQueued('t1', 'q1', 'New', 'Old')
    await remote.answer('queue.list', { items: [pending('q1', 'Old'), pending('q2', 'Later')] })
    const refused = await remote.next('rpc.request')
    expect(refused.method).toBe('queue.edit')
    await remote.send({ t: 'rpc.result', id: refused.id, error: { code: 'forbidden', message: 'forbidden', retryable: false } })
    expect((await remote.answer('queue.enqueue', { ok: true, item: { id: 'q3' } })).params).toEqual({ threadId: 't1', content: 'New' })
    expect((await remote.answer('queue.remove', { outcome: 'removed' })).params).toEqual({ threadId: 't1', itemId: 'q1' })
    await remote.answer('queue.list', { items: [pending('q2', 'Later'), pending('q3', 'New')] })
    expect((await remote.answer('queue.reorder', { items: [] })).params).toEqual({ threadId: 't1', orderedIds: ['q3', 'q2'] })
    expect(await editing).toEqual({ item: expect.objectContaining({ id: 'q3', content: 'New' }) })

    // The refusal is remembered: the next edit replaces at once, and a failed removal takes the copy back.
    const again = session.editQueued('t1', 'q2', 'Sooner')
    await remote.answer('queue.list', { items: [pending('q3', 'New'), pending('q2', 'Later')] })
    await remote.answer('queue.enqueue', { ok: true, item: { id: 'q4' } })
    await remote.answer('queue.remove', { ok: false, error: 'Queued message already started.' })
    expect((await remote.answer('queue.remove', { outcome: 'removed' })).params).toEqual({ threadId: 't1', itemId: 'q4' })
    await expect(again).rejects.toThrow(/already started/)
    session.close()
  })

  it('never sends spoken over a v1 link, whose computer may refuse keys it does not know', async () => {
    const { session, remote } = await setup()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const sending = session.send('t1', 'Said aloud', { spoken: true })
      const send = await remote.next('rpc.request')
      expect(send.params).toEqual({ threadId: 't1', content: 'Said aloud' })
      await vi.advanceTimersByTimeAsync(SEND_EARLY_WINDOW_MS)
      await sending

      const steering = session.steer('t1', 'Faster', { spoken: true })
      expect((await remote.answer('orchestrator.steer', { ok: true })).params).toEqual({ threadId: 't1', run: send.id, text: 'Faster' })
      await steering

      const queueing = session.enqueue('t1', 'Next', { spoken: true })
      expect((await remote.answer('queue.enqueue', { ok: true, item: { id: 'q1' } })).params).toEqual({ threadId: 't1', content: 'Next' })
      await queueing
      session.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('steers its own run directly', async () => {
    const { session, remote } = await setup()
    // The send waits out its early-failure window: jump past it instead of sleeping.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const sending = session.send('t1', 'Do it')
      const run = await remote.next('rpc.request')
      await vi.advanceTimersByTimeAsync(SEND_EARLY_WINDOW_MS)
      await sending
      const steering = session.steer('t1', 'Faster')
      const steer = await remote.answer('orchestrator.steer', { ok: true })
      expect(steer.params).toEqual({ threadId: 't1', run: run.id, text: 'Faster' })
      await steering
      session.close()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('files sent with a message', () => {
  it('reads one from the thread’s attachment folder, and never asks for another path', async () => {
    const { session, remote, leaf } = await setup()
    try {
      await expect(session.attachedFile('t1', '/home/ada/.ssh/id_ed25519', () => undefined)).rejects.toMatchObject({ code: 'not_attached_file' })
      expect(remote.has('rpc.request')).toBe(false)
      const path = '/tmp/mousse-attachments/t1/4d-notes.pdf'
      const pieces: string[] = []
      const read = session.attachedFile('t1', path, (piece) => void pieces.push(piece.data))
      const request = await remote.answer('thread.attachedFile', { name: 'notes.pdf', mime: 'application/pdf', size: 3, offset: 0, dataB64: 'YWJj', mtimeMs: 1 })
      expect(request.params).toEqual({ threadId: 't1', path, offset: 0 })
      expect(await read).toEqual({ size: 3, mimeType: 'application/pdf' })
      expect(pieces).toEqual(['YWJj'])
    } finally {
      leaf.close()
    }
  })
})
