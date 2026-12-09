// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { RealComputerSession, SEND_LANE_WAIT_MS } from '../../src/connection/computerSession'
import { SendWaitTimeout, type ChatItem, type ThreadDisplayState } from '../../src/connection/types'
import { newId } from '../../src/net/canonical'
import { NetError } from '../../src/net/errors'
import { sha256 } from '../../src/net/crypto'
import { generateNodeKeys } from '../../src/net/keys'
import { LeafSession, SNAPSHOT_DEADLINE_MS } from '../../src/net/session'
import { streamPair } from '../../src/net/stream'
import { delegate, roster, testComputer, testUser } from '../net/fixtures'
import { appletReply, channelOf, fakeComputer, message, snapshotBodies, until } from './helpers'

async function setup(options: { privateThreadStreams?: boolean } = {}) {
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
    const last = session.loadEarlier('t1')
    expect((await remote.answer('thread.messages', { messages: all.slice(0, 5) })).params).toEqual({ threadId: 't1', before: 'm5' })
    await last
    expect(shown()).toEqual(all.map((entry) => entry.id))
    expect(seen.at(-1)!.state?.earlier).toBeUndefined()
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

    const answering = session.answerQuestions('t1', 'q1', { pick: 'a' })
    const call = await remote.answer('orchestrator.answerQuestions', { ok: true })
    expect(call.params).toEqual({ threadId: 't1', requestId: 'q1', answers: { pick: 'a' } })
    expect(call.idem).toBeTruthy()
    await remote.answer('orchestrator.pendingQuestions', { pending: [] })
    expect(await answering).toBe(true)
    expect(seen.at(-1)?.state?.questions).toEqual([])

    const dismissing = session.dismissQuestions('t1', 'q2')
    const dismiss = await remote.answer('orchestrator.dismissQuestions', { ok: false })
    expect(dismiss.params).toEqual({ threadId: 't1', requestId: 'q2' })
    await remote.answer('orchestrator.pendingQuestions', { pending: [] })
    expect(await dismissing).toBe(false)
    session.close()
  })

  it('sends, stops its own run and refuses runs from elsewhere', async () => {
    const { session, remote, closed } = await setup()
    // The send waits out its early-failure window: jump past it instead of sleeping.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await expect(session.abort('t1')).rejects.toThrow(/another device/)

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

  it('tells a send’s caller of a refusal that comes after the send resolved', async () => {
    const { session, remote } = await setup()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const late: Error[] = []
      const sending = session.send('t1', 'Commit and push', { untilAccepted: true, onLateFailure: (error) => late.push(error) })
      const request = await remote.next('rpc.request')
      // The older link answers a send only when its turn ends: the send resolves after its first moments.
      await vi.advanceTimersByTimeAsync(SEND_EARLY_WINDOW_MS)
      await sending
      expect(late).toEqual([])
      await remote.send({ t: 'rpc.result', id: request.id, result: { text: '', silent: false, error: 'The thread is busy.' } })
      await vi.waitFor(() => expect(late.map((error) => error.message)).toEqual(['The thread is busy.']))
    } finally {
      vi.useRealTimers()
      session.close()
    }
  })

  it('waits for the computer to take a send where the link says so, and queues one for a running turn', async () => {
    const { session, remote, leaf } = await setup()
    // As an engine link: it answers a send once the turn is admitted.
    Object.assign(leaf, { stageValues: async () => ({}) })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let done = false
      const sending = session.sendOrQueue('t1', 'Commit and push', { untilAccepted: true }).then(() => { done = true })
      // Straight to the computer, which queues it behind a running turn as it takes it: no question first.
      const request = await remote.next('rpc.request')
      expect(request).toMatchObject({ method: 'orchestrator.send', params: { threadId: 't1', content: 'Commit and push' } })
      await vi.advanceTimersByTimeAsync(SEND_EARLY_WINDOW_MS * 2)
      expect(done).toBe(false)
      await remote.send({ t: 'rpc.result', id: request.id, result: { ok: true, queued: true } })
      await sending
    } finally {
      vi.useRealTimers()
      session.close()
    }
  })

  it('queues a message for a running turn on the older link, whose queue runs it even if the turn has just ended', async () => {
    const { session, remote } = await setup()
    const queuing = session.sendOrQueue('t1', 'Commit and push')
    await remote.answer('orchestrator.isTurnActive', { active: true })
    const request = await remote.next('rpc.request')
    expect(request).toMatchObject({ method: 'queue.enqueue', params: { threadId: 't1', content: 'Commit and push' } })
    await remote.send({ t: 'rpc.result', id: request.id, result: { ok: true, item: { id: 'q1' } } })
    await queuing
    session.close()
  })

  it('sends an action’s message behind a send of this phone’s still waiting to be admitted, on an engine link', async () => {
    const { session, remote, leaf } = await setup()
    Object.assign(leaf, { stageValues: async () => ({}) })
    try {
      // The composer's send, not yet admitted.
      const composer = session.send('t1', 'Hi', { untilAccepted: true })
      const first = await remote.next('rpc.request')
      expect(first).toMatchObject({ method: 'orchestrator.send', params: { content: 'Hi' } })
      let failed: unknown
      const action = session.sendOrQueue('t1', 'Commit and push', { untilAccepted: true }).catch((error: unknown) => { failed = error })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(failed).toBeUndefined()
      // Once that one is admitted, the action's goes, and the computer queues it behind that turn.
      await remote.send({ t: 'rpc.result', id: first.id, result: { ok: true } })
      await composer
      const second = await remote.next('rpc.request')
      expect(second).toMatchObject({ method: 'orchestrator.send', params: { threadId: 't1', content: 'Commit and push' } })
      await remote.send({ t: 'rpc.result', id: second.id, result: { ok: true, queued: true } })
      await action
      expect(failed).toBeUndefined()
    } finally {
      session.close()
    }
  })

  it('queues an action’s message behind a send of this phone’s still on its way, on the older link', async () => {
    const { session, remote } = await setup()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      // The older link answers a send when its turn ends: the composer's send holds the thread until then.
      const composer = session.send('t1', 'Hi')
      const first = await remote.next('rpc.request')
      await vi.advanceTimersByTimeAsync(SEND_EARLY_WINDOW_MS)
      await composer
      const action = session.sendOrQueue('t1', 'Commit and push')
      // Queued at once, without asking whether a turn runs (it may not have started yet).
      const request = await remote.next('rpc.request')
      expect(request).toMatchObject({ method: 'queue.enqueue', params: { threadId: 't1', content: 'Commit and push' } })
      await remote.send({ t: 'rpc.result', id: request.id, result: { ok: true, item: { id: 'q1' } } })
      await action
      await remote.send({ t: 'rpc.result', id: first.id, result: { text: 'done', silent: false } })
    } finally {
      vi.useRealTimers()
      session.close()
    }
  })

  it('queues an action’s message only once a send still uploading its image has reached the computer, on the older link', async () => {
    const { session, remote } = await setup()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const composer = session.send('t1', 'Look', { images: [{ name: 'shot.png', mimeType: 'image/png', data: 'AAAA' }] })
      const upload = await remote.next('rpc.request')
      expect(upload).toMatchObject({ method: 'attachments.stage' })
      // The action is tapped while the image is still on its way.
      const action = session.sendOrQueue('t1', 'Commit and push')
      await remote.send({ t: 'rpc.result', id: upload.id, result: { ok: true, received: 1, total: 1 } })
      // The composer's message reaches the computer first.
      const first = await remote.next('rpc.request')
      expect(first).toMatchObject({ method: 'orchestrator.send', params: { content: 'Look' } })
      await vi.advanceTimersByTimeAsync(SEND_EARLY_WINDOW_MS)
      await composer
      const queued = await remote.next('rpc.request')
      expect(queued).toMatchObject({ method: 'queue.enqueue', params: { threadId: 't1', content: 'Commit and push' } })
      await remote.send({ t: 'rpc.result', id: queued.id, result: { ok: true, item: { id: 'q1' } } })
      await action
      await remote.send({ t: 'rpc.result', id: first.id, result: { text: 'done', silent: false } })
    } finally {
      vi.useRealTimers()
      session.close()
    }
  })

  it('sends an action’s message once when the send it waited behind fails, on the older link', async () => {
    const { session, remote } = await setup()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const composer = session.send('t1', 'Look', { images: [{ name: 'shot.png', mimeType: 'image/png', data: 'AAAA' }] }).catch((error: unknown) => error)
      const upload = await remote.next('rpc.request')
      const action = session.sendOrQueue('t1', 'Commit and push')
      await remote.send({ t: 'rpc.result', id: upload.id, error: { code: 'forbidden', message: 'forbidden', retryable: false } })
      expect(await composer).toMatchObject({ code: 'forbidden' })
      // No turn holds the thread: the action's message is sent, once.
      await remote.answer('orchestrator.isTurnActive', { active: false })
      const sent = await remote.next('rpc.request')
      expect(sent).toMatchObject({ method: 'orchestrator.send', params: { threadId: 't1', content: 'Commit and push' } })
      await vi.advanceTimersByTimeAsync(SEND_EARLY_WINDOW_MS)
      await action
      await remote.send({ t: 'rpc.result', id: sent.id, result: { text: 'done', silent: false } })
    } finally {
      vi.useRealTimers()
      session.close()
    }
  })

  it('sends or queues an action’s message behind a message the composer queued, still uploading its picture', async () => {
    const { session, remote } = await setup()
    // The composer queues a message with a picture; nothing tracks it as a send.
    const composer = session.enqueue('t1', 'Look at this', { images: [{ name: 'shot.png', mimeType: 'image/png', data: 'AAAA' }] })
    const upload = await remote.next('rpc.request')
    expect(upload).toMatchObject({ method: 'attachments.stage' })
    const action = session.sendOrQueue('t1', 'Commit and push')
    await remote.send({ t: 'rpc.result', id: upload.id, result: { ok: true, received: 1, total: 1 } })
    // The composer's message reaches the computer first; only then does the action ask, and queue behind it.
    const queued = await remote.next('rpc.request')
    expect(queued).toMatchObject({ method: 'queue.enqueue', params: { content: 'Look at this' } })
    await remote.send({ t: 'rpc.result', id: queued.id, result: { ok: true, item: { id: 'q1' } } })
    await composer
    await remote.answer('orchestrator.isTurnActive', { active: true })
    const second = await remote.next('rpc.request')
    expect(second).toMatchObject({ method: 'queue.enqueue', params: { content: 'Commit and push' } })
    await remote.send({ t: 'rpc.result', id: second.id, result: { ok: true, item: { id: 'q2' } } })
    await action
    session.close()
  })

  it('gives up on an action’s message, sending nothing, when the message before it never reaches the computer', async () => {
    const { session, remote } = await setup()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      // The composer's picture never finishes uploading.
      void session.send('t1', 'Look', { images: [{ name: 'shot.png', mimeType: 'image/png', data: 'AAAA' }] }).catch(() => undefined)
      await remote.next('rpc.request')
      let failed: unknown
      const action = session.sendOrQueue('t1', 'Commit and push').catch((error: unknown) => { failed = error })
      await vi.advanceTimersByTimeAsync(SEND_LANE_WAIT_MS - 1)
      expect(failed).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1)
      await action
      expect(failed).toBeInstanceOf(SendWaitTimeout)
      // The composer's own next message still goes after the same wait, as it did before there was a lane.
      const next = session.enqueue('t1', 'And this')
      await vi.advanceTimersByTimeAsync(SEND_LANE_WAIT_MS)
      const queued = await remote.next('rpc.request')
      expect(queued).toMatchObject({ method: 'queue.enqueue', params: { content: 'And this' } })
      await remote.send({ t: 'rpc.result', id: queued.id, result: { ok: true, item: { id: 'q1' } } })
      await next
    } finally {
      vi.useRealTimers()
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
