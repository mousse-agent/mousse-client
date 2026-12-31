// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { RealComputerSession, STOP_CHECK_DEADLINE_MS, type RealSessionOptions } from '../../src/connection/computerSession'
import { LiveViews } from '../../src/connection/liveViews'
import { quoteSourcesNote } from '../../src/connection/quoteSources'
import type { ChatItem, ThreadDisplayState } from '../../src/connection/types'
import { SteerNotReadyError } from '../../src/connection/types'
import { NetError } from '../../src/net/errors'
import { sha256 } from '../../src/net/crypto'
import { appletReply, fakeComputer, message, until } from './helpers'

function setup(options: Partial<RealSessionOptions> = {}) {
  const remote = fakeComputer()
  const leaf = remote.link
  let closed = 0
  const session = new RealComputerSession({ nodeId: 'computer', leaf, onClose: () => closed++, ...options })
  return { session, remote, leaf, closed: () => closed }
}

/** A session with thread `t1` open: what it showed, and the computer's side of its view. */
async function openThread(state: Record<string, unknown>, options: Partial<RealSessionOptions> = {}) {
  const made = setup(options)
  const seen: Array<{ items: ChatItem[]; state?: ThreadDisplayState }> = []
  const stop = made.session.openThread('t1', (items, shown) => seen.push({ items, state: shown }))
  const view = await made.remote.view('thread')
  view.full({ activeTurn: { active: false, running: false }, ...state })
  await until(() => seen.length > 0 && !seen.at(-1)!.state?.live)
  return { ...made, seen, stop, view, shown: () => seen.at(-1)!.items.map((item) => item.id) }
}

const said = (entry: ReturnType<typeof message>) => ({ type: 'thread.message', data: { threadId: 't1', message: entry } })

/** How long a send waits for an early failure before it counts as started (`SEND_EARLY_WINDOW_MS` in computerSession). */
const SEND_EARLY_WINDOW_MS = 1_500

describe('computer session', () => {
  it('explains why an older desktop created the thread but could not return it inline', async () => {
    const { session, remote } = setup()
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
    const { session, remote } = setup()
    const projects = session.listProjects()
    const projectsCall = await remote.answer('projects.list', { projects: [{ id: 'p1', name: 'Site', path: '/w/site', order: 0 }, { bad: true }] })
    expect(projectsCall.params).toEqual({})
    expect(await projects).toEqual([{ id: 'p1', name: 'Site', path: '/w/site' }])

    // Only the archived ones: the live lists carry the others.
    const archived = session.archivedThreads()
    const listCall = await remote.answer('threads.list', {
      threads: [
        { id: 't1', name: 'Open', projectId: 'p1', updatedAt: '2026-01-01T00:00:00Z' },
        { id: 't0', name: 'Archived', projectId: 'p1', updatedAt: '2025-12-01T00:00:00Z', archivedAt: '2025-12-02T00:00:00Z' },
        { id: 't9', name: 'Hidden', projectId: 'p1', updatedAt: '2025-12-01T00:00:00Z', archivedAt: '2025-12-02T00:00:00Z', hidden: true },
      ],
    })
    expect(listCall.params).toEqual({})
    expect((await archived).map((thread) => [thread.id, thread.title, thread.settled])).toEqual([['t0', 'Archived', true]])

    const created = session.createThread({ projectId: 'p1', title: '' })
    const createCall = await remote.answer('threads.create', { thread: { id: 't3', name: 'New thread', projectId: 'p1', updatedAt: '2026-03-01T00:00:00Z' }, threads: [] })
    expect(createCall.params).toEqual({ name: 'New Thread', projectId: 'p1' })
    expect(createCall.idem).toBeTruthy()
    expect(await created).toMatchObject({ id: 't3', title: 'New thread', projectId: 'p1' })

    // Made with its model and mode in the one call, and forked into another mode in one too.
    const model = { instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'low' }
    const chosen = session.createThread({ projectId: '', model, permissionMode: 'full' })
    expect((await remote.answer('threads.create', { thread: { id: 't4', name: 'New thread' } })).params).toEqual({ name: 'New Thread', model, permissionMode: 'full' })
    await chosen
    const forked = session.forkThread('t4', { permissionMode: 'ask', clientRequestId: 'fork-1' })
    const forkCall = await remote.answer('thread.fork', { threadId: 't5', transferId: 'x', replayed: false })
    expect([forkCall.params, forkCall.idem]).toEqual([{ sourceThreadId: 't4', permissionMode: 'ask', clientRequestId: 'fork-1' }, 'fork-1'])
    expect(await forked).toBe('t5')
    const onto = session.forkThread('t4', { permissionMode: 'ask', model: { instanceId: 'agy', model: 'gemini' }, clientRequestId: 'fork-2' })
    expect((await remote.answer('thread.fork', { threadId: 't6' })).params).toEqual({ sourceThreadId: 't4', permissionMode: 'ask', model: { instanceId: 'agy', model: 'gemini' }, clientRequestId: 'fork-2' })
    await onto
    // Until the fork's own first message its mode is a choice, and that message carries it.
    const read = session.getThread('t5')
    await remote.answer('threads.get', { thread: { id: 't5', permissionMode: 'ask', firstSendPending: true } })
    expect(await read).toEqual({ id: 't5', permissionMode: 'ask', firstSendPending: true })
    const first = session.send('t5', 'Go on', { permissionMode: 'full' })
    expect((await remote.answer('orchestrator.send', { runId: 'r5' })).params).toMatchObject({ threadId: 't5', content: 'Go on', expect: { permissionMode: 'full' } })
    await first

    // A folder on the computer becomes a project; the computer's refusal comes back in its words.
    const opened = session.openProject('/home/me/code/notes')
    const openCall = await remote.answer('projects.open', { project: { id: 'p9', name: 'notes', path: '/home/me/code/notes' }, projects: [] })
    expect(openCall.params).toEqual({ path: '/home/me/code/notes' })
    expect(openCall.idem).toBeTruthy()
    expect(await opened).toEqual({ id: 'p9', name: 'notes', path: '/home/me/code/notes' })
    const refused = session.openProject('/')
    await remote.send({ t: 'rpc.result', id: (await remote.next()).id, error: { code: 'project_refused', message: 'Pick a folder, not the root of the disk.' } })
    await expect(refused).rejects.toThrow('Pick a folder, not the root of the disk.')

    // Its folders, to find that one: the call it answers for its other computers too.
    const listed = session.browseFolders('/home/me')
    const browseCall = await remote.answer('folders.browse', { path: '/home/me', parent: '/home', folders: [{ name: 'code', path: '/home/me/code' }] })
    expect(browseCall.params).toEqual({ path: '/home/me' })
    expect(await listed).toEqual({ path: '/home/me', parent: '/home', folders: [{ name: 'code', path: '/home/me/code' }] })
    const missing = session.browseFolders('/home/me/nope')
    await remote.send({ t: 'rpc.result', id: (await remote.next()).id, error: { code: 'not_found', message: 'That folder does not exist on this computer.' } })
    await expect(missing).rejects.toMatchObject({ code: 'not_found' })
    session.close()
  })

  it('shows a thread and what changes in it, until it is left', async () => {
    const { session, seen, stop, view } = await openThread({ messages: [message('m1', 'user', 'Hi'), message('m0', 'system', 'hidden', 500, { hidden: true })] })
    expect(view.subject).toEqual({ kind: 'thread', threadId: 't1' })
    expect(view.after).toBeUndefined()
    expect(seen[0]?.state?.live).toBe('loading')
    expect(seen.at(-1)?.items.map((item) => item.text)).toEqual(['Hi'])

    view.send(said(message('m2', 'assistant', 'Hello', 2_000)))
    await until(() => seen.at(-1)?.items.length === 2)
    expect(seen.at(-1)?.items[1]).toMatchObject({ id: 'm2', role: 'assistant', text: 'Hello', status: 'done' })

    stop()
    await until(() => view.closed())
    session.close()
  })

  it('goes on in the middle of a reply after a dropped link, and never puts older text after newer', async () => {
    const views = new LiveViews()
    const first = await openThread({ messages: [message('m1', 'user', 'Hi')], activeTurn: { active: true, running: true, runId: 'run-1' } }, { views })
    const texts: string[] = []
    first.session.openThread('t1', (items) => texts.push(items.find((item) => item.id === 'm2')?.text ?? ''))
    first.view.send(said(message('m2', 'assistant', 'One', 2_000, { streaming: true })))
    await until(() => texts.at(-1) === 'One')

    // The link drops: what is shown stays, and is being brought up to date. Nothing says the computer is offline.
    first.remote.drop()
    await until(() => first.seen.at(-1)?.state?.live === 'catching_up')
    expect(first.shown()).toEqual(['m1', 'm2'])

    // The next link asks for what came after the last whole batch, and gets the reply as it is by now.
    const second = setup({ views })
    const again = await second.remote.view('thread')
    expect(again.after).toEqual({ run: 'run-1', seq: 1 })
    again.send(said(message('m2', 'assistant', 'One two three', 2_000, { streaming: true })))
    await until(() => texts.at(-1) === 'One two three')
    expect(first.seen.at(-1)?.state?.live).toBeUndefined()
    // A batch the old link still held is no news.
    first.view.send(said(message('m2', 'assistant', 'One two', 2_000, { streaming: true })))
    again.send(said(message('m2', 'assistant', 'One two three four', 2_000)), { type: 'turn.completed', data: { threadId: 't1' } })
    await until(() => texts.at(-1) === 'One two three four')
    expect(texts.filter((text, index) => text !== texts[index - 1])).toEqual(['', 'One', 'One two three', 'One two three four'])
    second.session.close()
  })

  it('takes the whole thread again after the computer started again, and keeps the older pages in front', async () => {
    const views = new LiveViews()
    const all = Array.from({ length: 6 }, (_, n) => message(`m${n}`, 'assistant', `reply ${n}`, 1_000 + n))
    const first = await openThread({ messages: all.slice(3, 5), earlier: { before: 'm3', count: 3 } }, { views })
    const older = first.session.loadEarlier('t1')
    await first.remote.answer('thread.messages', { messages: all.slice(1, 3), earlier: { before: 'm1', count: 1 } })
    await older
    first.remote.drop()

    const second = setup({ views })
    const again = await second.remote.view('thread')
    expect(again.after).toMatchObject({ run: 'run-1' })
    again.full({ messages: all.slice(3), earlier: { before: 'm3', count: 3 } }, 'run-2')
    await until(() => first.shown().includes('m5'))
    expect(first.shown()).toEqual(['local-earlier', 'm1', 'm2', 'm3', 'm4', 'm5'])
    expect(first.seen.at(-1)!.state?.earlier).toEqual({ count: 1, loadable: true })
    // Changes go on from the new run.
    again.send(said(message('m6', 'user', 'Thanks', 9_000)))
    await until(() => first.shown().at(-1) === 'm6')
    second.session.close()
  })

  it('shows the whole newest state to a phone that read too slowly for every change', async () => {
    const { session, seen, shown, view } = await openThread({ messages: [message('m1', 'user', 'Hi')] })
    // What fell out while it was behind comes as the whole state, in parts, in place of the changes.
    const long = message('m2', 'assistant', 'x'.repeat(200_000), 2_000)
    view.full({ messages: [message('m1', 'user', 'Hi'), long, message('m3', 'user', 'Next', 3_000)] })
    await until(() => shown().length === 3)
    expect(seen.map((entry) => entry.items.length)).not.toContain(2)
    expect(seen.at(-1)!.items[1]!.text).toHaveLength(200_000)
    session.close()
  })

  it.each([
    ['the thread turned private or went away', 'stream_unknown'],
    ['this phone may no longer read it', 'forbidden'],
  ])('takes an open thread off the screen when %s', async (_, code) => {
    const { session, seen, view } = await openThread({ messages: [message('m1', 'user', 'Secret')] })
    const ended = vi.fn()
    session.onThreadAccessEnd(ended)
    view.end({ code })
    await until(() => seen.at(-1)?.state?.accessError !== undefined)
    expect(seen.at(-1)).toMatchObject({ items: [], state: { live: 'refused', accessError: expect.stringMatching(/no longer lets this phone open it/) } })
    expect(ended).toHaveBeenCalledWith('t1')

    // Shared again: it is read whole, from nothing.
    const stop = session.openThread('t1', () => undefined)
    session.close()
    stop()
  })

  it('says a computer without live views needs an update', async () => {
    const { session, remote } = setup()
    const seen: Array<ThreadDisplayState | undefined> = []
    session.openThread('t1', (_items, state) => seen.push(state))
    const view = await remote.view('thread')
    view.end({ code: 'not_supported' })
    await until(() => seen.at(-1)?.live === 'refused')
    expect(seen.at(-1)?.problem).toMatch(/Update Mousse/)
    session.close()
  })

  it('reads a thread it cannot show again, whole, after a wait', async () => {
    const { session, seen, remote, view, shown } = await openThread({ messages: [message('m1', 'user', 'Hi')] })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      view.full({ nothing: 'readable' })
      await vi.waitFor(() => expect(seen.at(-1)?.state?.problem).toBeTruthy())
      expect(shown()).toEqual(['m1'])
      await vi.advanceTimersByTimeAsync(1_000)
      const again = await remote.view('thread')
      expect(again.after).toBeUndefined()
      again.full({ messages: [message('m1', 'user', 'Hi'), message('m2', 'assistant', 'Hello', 2_000)] })
      await vi.waitFor(() => expect(shown()).toEqual(['m1', 'm2']))
      expect(seen.at(-1)?.state?.problem).toBeUndefined()
    } finally {
      vi.useRealTimers()
      session.close()
    }
  })

  it('shows the older messages of a long thread page by page, including a page sent in parts', async () => {
    const all = Array.from({ length: 12 }, (_, n) => message(`m${n}`, 'assistant', `reply ${n} ${'x'.repeat(n === 7 ? 70_000 : 10)}`, 1_000 + n))
    // The computer's state starts at m10 and says ten older messages are left.
    const { session, remote, seen, shown } = await openThread({ messages: all.slice(10), earlier: { before: 'm10', count: 10 } })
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
    ['a page that overlaps the first by one', [[45, 86], [5, 45], [0, 5]]],
  ] as const)('pages back cleanly from the newest 40 messages of a longer thread: %s', async (_, ranges) => {
    // 125 messages; the computer sends the newest 40 and an `earlier` cursor for the other 85.
    const all = Array.from({ length: 125 }, (_, n) => message(`m${n}`, 'assistant', `reply ${n} ${'x'.repeat(6_400)}`, 1_000 + n))
    const { session, remote, seen, shown } = await openThread({ messages: all.slice(85), earlier: { before: 'm85', count: 85 } })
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
    const { session, remote, shown } = await openThread({ messages: [message('m3', 'user', 'Hi')], earlier: { before: 'm3', count: 3 } })

    const old = session.loadEarlier('t1')
    const refused = await remote.next()
    await remote.send({ t: 'rpc.result', id: refused.id, error: { code: 'forbidden', message: 'forbidden', retryable: false } })
    await expect(old).rejects.toThrow('This computer cannot send older messages to the phone yet')

    const forged = session.loadEarlier('t1')
    const body = new TextEncoder().encode(JSON.stringify({ messages: [message('evil', 'assistant', 'not what was hashed')] }))
    await remote.answer('thread.messages', { paged: { id: 'reply-2', bytes: body.length, pages: 1, sha256: '0'.repeat(64) } })
    await remote.answer('reply.page', { index: 0, data: Buffer.from(body).toString('base64') })
    await expect(forged).rejects.toThrow()
    expect(shown()).toEqual(['local-earlier', 'm3'])
    session.close()
  })

  it('shows a large applet reply once all its parts are here', async () => {
    const { session, seen, view } = await openThread({ messages: [message('m1', 'user', 'Make a budget tool')] })
    view.send(said(appletReply('m2', 2_000)))
    await until(() => seen.at(-1)?.items.length === 2)
    expect(seen.at(-1)?.items[1]).toMatchObject({ id: 'm2', role: 'assistant', status: 'done', text: 'Here is a budget tool.\n\nMove the slider.' })
    expect(seen.at(-1)?.items[1]!.parts?.[1]).toMatchObject({ type: 'applet', applet: { title: 'Budget', source: { title: 'Budget' } } })
    session.close()
  })

  it('reads the background work when told of it, and again each time the thread caught up', async () => {
    const views = new LiveViews()
    const { session, remote, view } = await openThread({ messages: [message('m1', 'user', 'Hi')] }, { views })
    const seen: string[][] = []
    session.background!.watch('t1', (jobs) => seen.push(jobs.map((job) => job.key)))
    const job = (id: string) => ({ id, kind: 'background', description: 'npm test', startedAt: '2026-12-08T10:00:00Z', until: '2026-12-08T11:00:00Z' })
    const work = (...items: unknown[]) => ({ threadId: 't1', providerWork: false, items })
    await remote.answer('routed.threads.backgroundWork', work())
    await remote.answer('routed.subagents.list', { threadId: 't1', subagents: [] })
    view.notice('thread.backgroundWork', work(job('b1')))
    await until(() => seen.at(-1)?.[0] === 'b1')
    remote.drop()

    // A notice is not sent again: a job that started while the link was down shows from the read after it.
    const second = setup({ views })
    const stop = second.session.background!.watch('t1', (jobs) => seen.push(jobs.map((entry) => entry.key)))
    await second.remote.answer('routed.threads.backgroundWork', work(job('b1')))
    await second.remote.answer('routed.subagents.list', { threadId: 't1', subagents: [] })
    ;(await second.remote.view('thread')).send()
    await second.remote.answer('routed.threads.backgroundWork', work(job('b1'), job('b2')))
    await until(() => seen.at(-1)?.includes('b2') === true)
    stop()
    second.session.close()
  })

  it('shows a reply as it is written and answers pending questions', async () => {
    const pending = [{ requestId: 'q1', threadId: 't1', questions: [{ id: 'pick', prompt: 'Which?', options: [{ id: 'a', label: 'A' }] }] }]
    const { session, remote, seen, view } = await openThread({ messages: [message('m1', 'user', 'Hi')], pendingQuestions: pending })
    expect(seen.at(-1)?.state?.questions.map((entry) => entry.requestId)).toEqual(['q1'])

    view.send(said(message('m2', 'assistant', 'Wor', 2_000, { streaming: true })))
    await until(() => seen.at(-1)?.items.length === 2)
    expect(seen.at(-1)?.items[1]).toMatchObject({ id: 'm2', text: 'Wor', status: 'streaming' })

    // Every try of one answer names the same key, so the computer takes it once.
    const answering = session.answerQuestions('t1', 'q1', { pick: 'a' }, { key: 'answer-key-1' })
    const call = await remote.answer('orchestrator.answerQuestions', { ok: true })
    expect(call.params).toEqual({ threadId: 't1', requestId: 'q1', answers: { pick: 'a' } })
    expect(call.idem).toBe('answer-key-1')
    expect(await answering).toEqual({ ok: true })
    expect(seen.at(-1)?.state?.questions).toEqual([])

    // Answered first elsewhere: the phone learns with what, and from where.
    const late = session.answerQuestions('t1', 'q3', { approval: 'reject' })
    const lateCall = await remote.answer('orchestrator.answerQuestions', { ok: false, reason: 'already_answered', decision: 'allow', answeredBy: { kind: 'user', via: 'gui' } })
    expect(lateCall.idem).toBeTruthy()
    expect(await late).toEqual({ ok: false, reason: 'already_answered', decision: 'allow', answeredBy: { kind: 'user', via: 'gui' } })

    const dismissing = session.dismissQuestions('t1', 'q2')
    const dismiss = await remote.answer('orchestrator.dismissQuestions', { ok: false })
    expect(dismiss.params).toEqual({ threadId: 't1', requestId: 'q2' })
    expect(await dismissing).toBe(false)
    session.close()
  })

  it('sends, stops its own run and stops turns started elsewhere', async () => {
    const { session, remote, closed } = setup()
    // The send waits out its early-failure window: jump past it instead of sleeping.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      // A turn this phone did not start is stopped too, under a fresh id an older computer's bridge accepts.
      const elsewhere = session.abort('t1')
      const other = await remote.answer('orchestrator.abort', { ok: true })
      expect(other.params).toEqual({ threadId: 't1' })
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
      const failing = await remote.next()
      await remote.send({ t: 'rpc.result', id: failing.id, error: { code: 'unavailable', message: 'unavailable', retryable: true } })
      await uncheckedCheck

      // A check with no answer gives up at the limit and is cancelled, not left to retry.
      const silent = session.abort('t1')
      const silentCheck = expect(silent).rejects.toThrow(/didn’t confirm this reply stopped/)
      await remote.answer('orchestrator.abort', { ok: false })
      const unanswered = await remote.next()
      expect(unanswered.method).toBe('orchestrator.isTurnActive')
      await vi.advanceTimersByTimeAsync(STOP_CHECK_DEADLINE_MS)
      await silentCheck
      expect(remote.cancelled(unanswered.id)).toBe(true)

      // An older computer refuses a Stop of another device's send (or from a phone without the chat grant) with a bare
      // `forbidden`: the phone says where to stop it.
      const theirs = session.abort('t1')
      const theirsCheck = expect(theirs).rejects.toMatchObject({ code: 'forbidden', reason: 'forbidden' })
      const refused = await remote.next()
      await remote.send({ t: 'rpc.result', id: refused.id, error: { code: 'forbidden', message: 'forbidden', retryable: false } })
      await theirsCheck

      const sending = session.send('t1', 'Do it')
      const request = await remote.next()
      expect(request).toMatchObject({ method: 'orchestrator.send', params: { threadId: 't1', content: 'Do it' } })
      expect(request.idem).toBeTruthy()
      expect(request.deadlineMs).toBe(6 * 60 * 60 * 1000)
      await vi.advanceTimersByTimeAsync(SEND_EARLY_WINDOW_MS)
      await sending
      await expect(session.send('t1', 'again')).rejects.toThrow(/already running/)

      const stopping = session.abort('t1')
      const abort = await remote.next()
      expect(abort).toMatchObject({ method: 'orchestrator.abort', params: { threadId: 't1' } })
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
    const { session, remote } = setup({ routedStop: true })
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
    const open = (routedStop: boolean, state: Record<string, unknown>) => openThread({ messages: [message('m1', 'user', 'Hi')], ...state }, { routedStop })
    const turn = (data: Record<string, unknown>) => ({ type: 'turn.state', data: { threadId: 't1', ...data } })
    const named = await open(false, { activeTurn: { active: true, running: true, runId: 'run-1' } })
    const stopping = named.session.abort('t1')
    const stopped = expect(stopping).rejects.toThrow(/another one started before the Stop arrived/)
    const call = await named.remote.answer('orchestrator.abort', { ok: false })
    expect(call.params).toMatchObject({ threadId: 't1', runId: 'run-1' })
    await named.remote.answer('orchestrator.isTurnActive', { active: true })
    await stopped
    named.session.close()

    // A thread opened idle whose reply starts live.
    const live = await open(false, { activeTurn: { active: false, running: false } })
    live.view.send(turn({ turnId: 'run-live', phase: 'thinking' }))
    await until(() => live.seen.at(-1)?.state?.phase === 'thinking')
    const liveStop = live.session.abort('t1')
    const liveCall = await live.remote.answer('orchestrator.abort', { ok: true })
    expect(liveCall.params).toMatchObject({ threadId: 't1', runId: 'run-live' })
    await liveStop
    live.session.close()

    // A run still being set up is named too.
    const queued = await open(true, {})
    queued.view.send(turn({ turnId: 'run-q', phase: 'queued' }))
    await until(() => queued.seen.at(-1)?.state?.phase === 'queued')
    const queuedStop = queued.session.abort('t1')
    const queuedCall = await queued.remote.answer('orchestrator.abort', { ok: true })
    expect(queuedCall.params).toMatchObject({ runId: 'run-q' })
    await queuedStop
    queued.session.close()

    // One that ended with nothing running since is done.
    const routed = await open(true, { activeTurn: { active: true, running: true }, turnState: { threadId: 't1', turnId: 'run-2', phase: 'streaming' } })
    const routedStop = routed.session.abort('t1')
    const routedCall = await routed.remote.answer('orchestrator.abort', { ok: false, ignored: true, reason: 'run_not_active' })
    expect(routedCall.params).toMatchObject({ threadId: 't1', runId: 'run-2' })
    await routed.remote.answer('orchestrator.isTurnActive', { active: false })
    await routedStop
    routed.session.close()
  })

  it('asks the computer to send again what it kept when the agent could not start, and words a refusal', async () => {
    const { session, remote } = setup()
    try {
      const retried = session.retrySetup('t1')
      const call = await remote.answer('orchestrator.retrySetup', { ok: true, queued: false })
      expect(call.params).toEqual({ threadId: 't1' })
      expect(call.idem).toBeTruthy()
      await retried
      const refused = expect(session.retrySetup('t1')).rejects.toThrow('This was already sent again.')
      await remote.send({ t: 'rpc.result', id: (await remote.next()).id, error: { code: 'nothing_to_retry', message: 'Nothing to retry.' } })
      await refused
    } finally {
      session.close()
    }
  })

  it('has no more to say of a drop that came with no words', () => {
    const { session, leaf } = setup()
    leaf.close(new NetError('peer_offline', undefined, { reason: 'offline' }))
    expect([session.endMessage(), session.endCode()]).toEqual([undefined, 'peer_offline'])
  })

  it('keeps the close error message as one short line', async () => {
    const { session, leaf } = setup()
    expect(session.endMessage()).toBeUndefined()
    leaf.close(new NetError('route_unreachable', `The relay closed\n the connection ${'x'.repeat(300)}`))
    expect(session.endReason()).toBe('ended')
    const message = session.endMessage()!
    expect(message.startsWith('The relay closed the connection x')).toBe(true)
    expect(message).toHaveLength(160)
    expect(message.endsWith('…')).toBe(true)
  })

  it.each(['send', 'enqueue'] as const)('ends thread access when %s admission finds the thread missing', async (method) => {
    const { session, remote } = setup({ routedStop: true })
    const ended = vi.fn()
    session.onThreadAccessEnd(ended)
    try {
      const sending = session[method]('t1', 'Hi', { waitForAcceptance: true })
      const request = await remote.next()
      await remote.send({ t: 'rpc.result', id: request.id, error: { code: 'thread_not_found', message: 'The thread is gone.', retryable: false } })
      await expect(sending).rejects.toMatchObject({ code: 'thread_not_found' })
      expect(ended).toHaveBeenCalledExactlyOnceWith('t1')
    } finally {
      session.close()
    }
  })

  it('throws a send that fails at once', async () => {
    const { session, remote } = setup()
    const sending = session.send('t1', 'Hi')
    const request = await remote.next()
    await remote.send({ t: 'rpc.result', id: request.id, error: { code: 'forbidden', message: 'forbidden', retryable: false } })
    await expect(sending).rejects.toMatchObject({ code: 'forbidden' })
    session.close()
  })
})

describe('composer controls', () => {
  it('reads the computer options and the thread model, and stores a new model on the thread', async () => {
    const { session, remote } = setup()
    const options = session.composerOptions({ threadId: 't1' })
    const optionsCall = await remote.answer('composer.options', {
      providers: [
        {
          id: 'anthropic',
          instanceId: 'pi:anthropic',
          label: 'Anthropic',
          modes: ['ask', 'full', 'later'],
          models: [
            { id: 'claude-opus-4-8', label: 'Claude Opus 4.8', efforts: ['off', 'low', 'high'], defaultEffort: 'high', thinkingOff: false, speed: 'weird' },
            { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' },
            { bad: 1 },
          ],
        },
        // An account is known by its instance: a row that names none can't be chosen.
        { id: 'claude', label: 'Claude Code', models: [{ id: 'opus', label: 'Opus' }] },
        { nope: true },
      ],
      defaultModel: { instanceId: 'pi:anthropic', llmProvider: 'anthropic', model: 'claude-opus-4-8', effort: 'high' },
      modes: ['plan', 'agent', 'build'],
      skills: [{ id: 's1', name: 'Review', description: 'Look', skillPath: '/secret' }],
      commands: [{ name: 'new', description: 'New', aliases: ['reset'], argsHint: '[title]' }],
    })
    expect(optionsCall.params).toEqual({ threadId: 't1' })
    expect(await options).toEqual({
      providers: [{
        id: 'anthropic',
        instanceId: 'pi:anthropic',
        label: 'Anthropic',
        models: [
          { id: 'claude-opus-4-8', label: 'Claude Opus 4.8', efforts: ['low', 'high'], defaultEffort: 'high', thinkingOff: false },
          { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', efforts: [] },
        ],
        modes: ['ask', 'full'],
      }],
      defaultModel: { instanceId: 'pi:anthropic', model: 'claude-opus-4-8', effort: 'high' },
      modes: ['plan', 'agent', 'build'],
      skills: [{ id: 's1', name: 'Review', description: 'Look' }],
      commands: [{ name: 'new', description: 'New', aliases: ['reset'], argsHint: '[title]' }],
    })

    // A new thread's catalog is read in its project's scope.
    const forProject = session.composerOptions({ projectId: 'p2' })
    expect((await remote.answer('composer.options', { providers: [] })).params).toEqual({ projectId: 'p2' })
    await forProject

    // The thread's choice comes as the computer stores it: the level apart from the model.
    const details = session.getThread('t1')
    await remote.answer('threads.get', { thread: { id: 't1', projectId: 'p1', modelOverride: { instanceId: 'pi:openai', llmProvider: 'openai', model: 'gpt-5.5', effort: 'xhigh', name: 'GPT 5.5' } } })
    expect(await details).toEqual({ id: 't1', projectId: 'p1', model: { instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'xhigh' } })

    // And goes back the same way: a listed id, and the level as `effort`.
    const setting = session.setThreadModel('t1', { instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'low' })
    const setCall = await remote.answer('threads.setModel', { ok: true })
    expect(setCall.params).toEqual({ threadId: 't1', model: { instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'low' } })
    expect(setCall.idem).toBeTruthy()
    await setting

    // Off is a level like any other; no level leaves it to the model.
    const off = session.setThreadModel('t1', { instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'off' })
    expect((await remote.answer('threads.setModel', { ok: true })).params).toEqual({ threadId: 't1', model: { instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'off' } })
    await off
    const plain = session.setThreadModel('t1', { instanceId: 'pi:openai', model: 'gpt-5.5' })
    expect((await remote.answer('threads.setModel', { ok: true })).params).toEqual({ threadId: 't1', model: { instanceId: 'pi:openai', model: 'gpt-5.5' } })
    await plain

    // A choice without an account is no choice.
    const unnamed = session.getThread('t1')
    await remote.answer('threads.get', { thread: { id: 't1', modelOverride: { llmProvider: 'gemini', model: 'gemini-4-neon' } } })
    expect((await unnamed).model).toBeUndefined()

    const refused = session.setThreadModel('t1', { instanceId: 'gone', model: 'x' })
    await remote.answer('threads.setModel', { ok: false, error: 'Unknown provider instance' })
    await expect(refused).rejects.toThrow('Unknown provider instance')
    session.close()
  })

  it('names staged images in the routed send and preserves the mode', async () => {
    const { session, remote } = setup()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const stage = `stg_${'a'.repeat(32)}`
      const data = 'A'.repeat(48 * 1024 + 8)
      const sending = session.send('t1', 'Look', { mode: 'plan', images: [{ name: 'shot.png', mimeType: 'image/png', data }] })
      await remote.answer('net.info', { routed: { 'send.open': 1, 'orchestrator.send': 2 } })
      const open = await remote.answer('send.open', { state: 'accepted', items: [{ stage, received: 0 }] })
      expect(open.params).toMatchObject({ method: 'orchestrator.send', items: [{ size: expect.any(Number), blob: expect.stringMatching(/^blb_/) }] })
      const request = await remote.next()
      expect(request).toMatchObject({
        method: 'orchestrator.send',
        params: { threadId: 't1', content: 'Look', mode: 'plan', stagedValues: { images: stage } },
      })
      await vi.advanceTimersByTimeAsync(SEND_EARLY_WINDOW_MS)
      await sending
      session.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('surfaces a turn the computer refused', async () => {
    const { session, remote } = setup()
    const sending = session.send('t1', 'Hi')
    const request = await remote.next()
    await remote.send({ t: 'rpc.result', id: request.id, result: { text: '', silent: false, error: 'Thread already has a running turn: t1' } })
    await expect(sending).rejects.toThrow(/already has a running turn/)
    session.close()
  })

  it('queues, lists, reorders, removes and steers queued messages', async () => {
    const { session, remote } = setup()
    const queueing = session.enqueue('t1', 'Next', { mode: { type: 'skill', skillId: 's1' } })
    const enqueue = await remote.answer('queue.enqueue', { ok: true, item: { id: 'q1' }, items: [] })
    expect(enqueue.params).toEqual({ threadId: 't1', content: 'Next', requestId: expect.any(String), mode: { type: 'skill', skillId: 's1' } })
    await queueing

    const listing = session.listQueue('t1')
    await remote.answer('queue.list', { items: [{ id: 'q1', content: 'Next', images: [{ name: 'a.png', mimeType: 'image/png' }], clientRequestId: 'send-1', enqueuedAt: '2026-01-01T00:00:00Z', intent: 'normal', state: 'pending' }, { bad: true }] })
    expect(await listing).toEqual([{ id: 'q1', content: 'Next', images: [{ name: 'a.png', mimeType: 'image/png' }], clientRequestId: 'send-1', enqueuedAt: Date.parse('2026-01-01T00:00:00Z'), intent: 'normal', state: 'pending' }])

    // What another thread's agent queued says who, and its words without the header around them.
    const agents = session.listQueue('t1')
    const [head, words, tail] = ['[Message from an agent in thread "Build" (t9), not from the user.]\n\n', 'Use the new port.', '\n[End of message from an agent]']
    await remote.answer('queue.list', { items: [{ id: 'q3', content: head + words + tail, enqueuedAt: '2026-01-01T00:00:00Z', intent: 'normal', state: 'pending', origin: { kind: 'agent', threadId: 't9', title: 'Build', body: { head: head.length, tail: tail.length } } }] })
    expect((await agents)[0]).toMatchObject({ id: 'q3', agent: { threadId: 't9', title: 'Build' }, agentWords: words })

    const reordering = session.reorderQueue('t1', ['q2', 'q1'])
    expect((await remote.answer('queue.reorder', { ok: true, items: [] })).params).toEqual({ threadId: 't1', orderedIds: ['q2', 'q1'] })
    await reordering

    const removing = session.removeQueued('t1', 'q1')
    await remote.answer('queue.remove', { ok: false, error: 'This message already started or is no longer queued.' })
    await expect(removing).rejects.toThrow(/already started/)

    // A message whose delivery is uncertain: a person sends it again or lets it go.
    const resending = session.resolveUncertain('t1', 'q1', 'resend')
    expect((await remote.answer('queue.resolveUncertain', { outcome: 'resent', items: [] })).params).toEqual({ threadId: 't1', itemId: 'q1', action: 'resend', clientRequestId: expect.any(String) })
    await resending

    // Send now names the wait it was shown for; a wait that changed meanwhile is no failure.
    for (const [answer, sent] of [[{ ok: true }, true], [{ ok: false, reason: 'stale' }, false]] as const) {
      const sending = session.sendSteersNow('t1', { runId: 'run-1', waitRev: 7 })
      expect((await remote.answer('queue.interrupt', answer)).params).toEqual({ threadId: 't1', runId: 'run-1', waitRev: 7 })
      await expect(sending).resolves.toBe(sent)
    }

    // Steering a turn this phone did not start: queue the text, then move it into the turn.
    const steering = session.steer('t1', 'Use the other API')
    const steerQueue = await remote.answer('queue.enqueue', { ok: true, item: { id: 'q9' } })
    expect(steerQueue.params).toEqual({ threadId: 't1', content: 'Use the other API', requestId: expect.any(String) })
    expect((await remote.answer('queue.promoteToSteer', { ok: true, items: [] })).params).toEqual({ threadId: 't1', itemId: 'q9' })
    await steering
    session.close()
  })

  it('compacts until the computer says it ended, and says why the computer refused one', async () => {
    const { session, remote } = setup()
    const started = session.compact('t1', 'the test names')
    await remote.answer('orchestrator.contextUsage', { percent: 5, used: 1, limit: 20, canCompact: true })
    const call = await remote.answer('threads.compact', { outcome: 'native' })
    await expect(started).resolves.toBeUndefined()
    expect(call.params).toEqual({ threadId: 't1', focus: 'the test names' })
    const refused = session.compact('t1')
    const said = expect(refused).rejects.toThrow('Wait for the turn to finish before compacting.')
    await remote.answer('orchestrator.contextUsage', { percent: 5, used: 1, limit: 20, canCompact: true })
    const again = await remote.next()
    expect(again.params).toEqual({ threadId: 't1' })
    await remote.send({ t: 'rpc.result', id: again.id, error: { code: 'thread_busy', message: 'Wait for the turn to finish before compacting.' } })
    await said
    // One that comes late is said too: the computer had no room for the request at first.
    const late = expect(session.compact('t1')).rejects.toThrow('Wait for the turn to finish before compacting.')
    await remote.answer('orchestrator.contextUsage', { percent: 5, used: 1, limit: 20, canCompact: true })
    const slow = await remote.next()
    await new Promise((resolve) => setTimeout(resolve, 1_700))
    await remote.send({ t: 'rpc.result', id: slow.id, error: { code: 'thread_busy', message: 'Wait for the turn to finish before compacting.' } })
    await late
    const unable = expect(session.compact('t1')).rejects.toThrow('This thread’s agent can’t compact its context.')
    await remote.answer('orchestrator.contextUsage', { percent: 5, used: 1, limit: 20, canCompact: false })
    await unable
    expect(remote.asked()).toBe(false)
    session.close()
  })

  it('clears a thread’s context, and sets, reads and clears its goal', async () => {
    const { session, remote } = setup()
    const cleared = session.clearContext('t1')
    await remote.answer('net.info', { routed: { 'threads.clearContext': 1, 'threads.goal': 1, 'thread.fork': 2 } })
    expect((await remote.answer('threads.clearContext', { ok: true })).params).toEqual({ threadId: 't1' })
    await expect(cleared).resolves.toBeUndefined()
    const set = session.threadGoal('t1', 'set', 'all tests pass')
    expect((await remote.answer('threads.goal', { text: 'Goal set.' })).params).toEqual({ threadId: 't1', action: 'set', text: 'all tests pass' })
    await set
    const shown = session.threadGoal('t1', 'show')
    expect((await remote.answer('threads.goal', { text: 'Goal: all tests pass' })).params).toEqual({ threadId: 't1', action: 'show' })
    await expect(shown).resolves.toBe('Goal: all tests pass')
    const side = session.startSideChat('t1', 'key-1')
    const call = await remote.answer('thread.fork', { threadId: 't2' })
    expect(call).toMatchObject({ idem: 'key-1', params: { sourceThreadId: 't1', sideChat: true, clientRequestId: 'key-1' } })
    await expect(side).resolves.toBe('t2')
    session.close()
  })

  it('asks an older computer for none of these: it would fork the thread for a side chat', async () => {
    const { session, remote } = setup()
    const refused = [session.clearContext('t1'), session.threadGoal('t1', 'show'), session.startSideChat('t1', 'key-1')].map((made) => expect(made).rejects.toMatchObject({ code: 'upgrade_required' }))
    await remote.answer('net.info', { routed: { 'thread.fork': 1 } })
    await Promise.all(refused)
    expect(remote.asked()).toBe(false)
    session.close()
  })

  it('counts a steer as delivered when the computer started the queued message before the promote reached it', async () => {
    const { session, remote } = setup()
    // The answer lists the queue: the message is gone from it, so it already started.
    const started = session.steer('t1', 'Use the other API', { spoken: true })
    await remote.answer('net.info', { routed: {} })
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
    const { session, remote } = setup()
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
    const { session, remote } = setup()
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

  it('sends only the visible text to computers that cannot hide notes in queues and search', async () => {
    const { session, remote } = setup()
    const words = '> retry\n\nwhy?'
    const quoteNote = quoteSourcesNote(['retry'], [{ quote: 0, messageId: 'm7' }])
    const sending = session.send('t1', words, { quoteNote })
    await remote.answer('net.info', { routed: { 'queue.edit': 2 } })
    expect((await remote.answer('orchestrator.send', { runId: 'r1' })).params).toMatchObject({ content: words })
    await sending
    const queued = session.enqueue('t1', words, { quoteNote })
    expect((await remote.answer('queue.enqueue', { item: { id: 'q1' } })).params).toMatchObject({ content: words })
    await queued
    session.close()
  })

  it('tells the agent where the quotes are from after the words, and shows and edits the words alone', async () => {
    const { session, remote } = setup()
    const quoteNote = quoteSourcesNote(['retry the build'], [{ quote: 0, messageId: 'm7', part: 0, start: 4, end: 19, before: 'Now ', after: '' }])
    const words = '> retry the build\n\nwhy?'
    const pending = (id: string, content: string) => ({ id, content, enqueuedAt: '2026-01-01T00:00:00Z', intent: 'normal', state: 'pending' })
    const queueing = session.enqueue('t1', words, { quoteNote })
    await remote.answer('net.info', { routed: { 'queue.edit': 3 } })
    expect((await remote.answer('queue.enqueue', { ok: true, item: { id: 'q1' } })).params).toMatchObject({ content: `${words}\n\n${quoteNote}` })
    await queueing
    // v3 returns only visible words. The owner reconciles its saved note against the edited quotes.
    const listing = session.listQueue('t1')
    await remote.answer('queue.list', { items: [pending('q1', words)] })
    expect((await listing)[0]!.content).toBe(words)
    for (const text of ['> retry the build\n\nwhy not?', '> retry it\n\nwhy?']) {
      const editing = session.editQueued('t1', 'q1', text, words)
      await remote.answer('queue.list', { items: [pending('q1', words)] })
      expect((await remote.answer('queue.edit', { item: pending('q1', text), items: [] })).params).toMatchObject({ content: text })
      expect((await editing).item.content).toBe(text)
    }

    const sending = session.send('t1', words, { quoteNote })
    expect((await remote.answer('orchestrator.send', { runId: 'r1' })).params).toMatchObject({ content: `${words}\n\n${quoteNote}` })
    await sending
    session.close()
  })

  it('edits by replacing the message where the computer refuses queue.edit', async () => {
    const { session, remote } = setup()
    const pending = (id: string, content: string) => ({ id, content, enqueuedAt: '2026-01-01T00:00:00Z', intent: 'normal', state: 'pending' })
    const editing = session.editQueued('t1', 'q1', 'New', 'Old')
    await remote.answer('queue.list', { items: [pending('q1', 'Old'), pending('q2', 'Later')] })
    const refused = await remote.next()
    expect(refused.method).toBe('queue.edit')
    await remote.send({ t: 'rpc.result', id: refused.id, error: { code: 'forbidden', message: 'forbidden', retryable: false } })
    expect((await remote.answer('queue.enqueue', { ok: true, item: { id: 'q3' } })).params).toEqual({ threadId: 't1', content: 'New', requestId: expect.any(String) })
    expect((await remote.answer('queue.remove', { outcome: 'removed' })).params).toEqual({ threadId: 't1', itemId: 'q1' })
    // A steer the reply has already is listed too; the computer refuses an order that names it.
    await remote.answer('queue.list', { items: [{ ...pending('s1', 'Steered'), intent: 'steer', state: 'claimed' }, pending('q2', 'Later'), pending('q3', 'New')] })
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

  it('leaves spoken metadata out when the routed computer does not advertise support', async () => {
    const { session, remote } = setup()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const sending = session.send('t1', 'Said aloud', { spoken: true })
      await remote.answer('net.info', { routed: {} })
      const send = await remote.next()
      expect(send.method).toBe('orchestrator.send')
      expect(send.params).toMatchObject({ threadId: 't1', content: 'Said aloud' })
      expect(send.params).not.toHaveProperty('spoken')
      await vi.advanceTimersByTimeAsync(SEND_EARLY_WINDOW_MS)
      await sending

      const queueing = session.enqueue('t1', 'Next', { spoken: true })
      expect((await remote.answer('queue.enqueue', { ok: true, item: { id: 'q1' } })).params).toEqual({ threadId: 't1', content: 'Next', requestId: expect.any(String) })
      await queueing
      session.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('steers its own run too by queueing the message and moving it in, under the send’s key', async () => {
    const { session, remote } = setup()
    // The send waits out its early-failure window: jump past it instead of sleeping.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const sending = session.send('t1', 'Do it')
      await remote.next()
      await vi.advanceTimersByTimeAsync(SEND_EARLY_WINDOW_MS)
      await sending
      const steering = session.steer('t1', 'Faster', { clientRequestId: 'k1' })
      const queued = await remote.answer('queue.enqueue', { ok: true, item: { id: 'q1' } })
      expect(queued).toMatchObject({ idem: 'k1', params: { threadId: 't1', content: 'Faster' } })
      expect((await remote.answer('queue.promoteToSteer', { ok: true })).params).toEqual({ threadId: 't1', itemId: 'q1' })
      await steering
      session.close()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('files sent with a message', () => {
  it('reads one from the thread’s attachment folder, and never asks for another path', async () => {
    const { session, remote, leaf } = setup()
    try {
      await expect(session.attachedFile('t1', '/home/ada/.ssh/id_ed25519', () => undefined)).rejects.toMatchObject({ code: 'not_attached_file' })
      expect(remote.asked()).toBe(false)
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
