// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NetError } from '../../src/net/errors'
import { EngineClient } from '../../src/net/engine/client'
import { RoutedSessionLink } from '../../src/net/engine/routedSession'
import { THREAD_VIEW_RENEW_MS } from '../../src/net/engine/threadView'
import { BROWSER_LIVE_ELSEWHERE, BROWSER_LIVE_OUTDATED, browserPageSize, keyboardShown, pageIdentity, pageWhileTyping, pictureTakesInput, showsOtherPage, type LiveBrowser } from '../../src/connection/browserView'
import { panelMessage, SessionThreadPanels } from '../../src/connection/threadPanels'
import { FakeConnection, type ServerStream } from '../net/engine/harness'

type Handler = (params: Record<string, unknown>) => unknown

const ALL_ROWS = { 'review.files': 1, 'review.file': 1, 'pullRequests.get': 1, 'pullRequests.detail': 1, 'browser.view.get': 1, 'git.diffStats': 1 }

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

const PR = { number: 7, title: 'Panels', url: 'https://github.com/o/r/pull/7', state: 'open', isDraft: false, headRefName: 'feat', baseRefName: 'main', checks: 'failing', checkCounts: { passed: 1, failed: 1, pending: 0, waiting: 0, total: 2 } }

describe('a thread’s panels', () => {
  it('offers a panel only when the computer lists its rows and lets this phone call them', async () => {
    const { link, calls } = fakeLink({
      'net.info': () => ({ routed: { 'review.files': 1, 'review.file': 1, 'pullRequests.get': 1, 'pullRequests.detail': 1 } }),
      'routed.review.files': () => { throw new NetError('forbidden', 'needs work access', { reason: 'work_off' }) },
    })
    const panels = new SessionThreadPanels(link)
    expect(await panels.offer('browser', 't1')).toBeUndefined()
    expect(await panels.offer('changes', 't1')).toBe('This computer lets this phone view threads only')
    // A pull request is offered on its rows alone: its lookup asks GitHub, so it is not made just to ask.
    expect(await panels.offer('pullRequest', 't1')).toBe(true)
    // Asked once per thread, and net.info once.
    await panels.offer('changes', 't1')
    expect(calls.filter((call) => call.method === 'net.info')).toHaveLength(1)
    expect(calls.filter((call) => call.method === 'routed.review.files')).toHaveLength(1)
    expect(calls.some((call) => call.method.startsWith('routed.pullRequests'))).toBe(false)
  })

  it('asks again after a failure that was not a refusal', async () => {
    let fail = true
    const panels = new SessionThreadPanels(fakeLink({
      'net.info': () => ({ routed: ALL_ROWS }),
      'routed.browser.view.get': () => {
        if (fail) { fail = false; throw new NetError('peer_offline') }
        return { browser: { open: false, control: 'bot', tabs: [], loading: false, windowed: false } }
      },
    }).link)
    await expect(panels.offer('browser', 't1')).rejects.toMatchObject({ code: 'peer_offline' })
    expect(await panels.offer('browser', 't1')).toBe(true)
  })

  it('lists the files the thread changed and reads one’s two sides', async () => {
    const { link, calls } = fakeLink({
      'routed.review.files': () => ({ root: '/w', scope: { kind: 'thread' }, truncated: false, files: [
        { path: 'a.ts', status: 'modified', additions: 2, deletions: 1, binary: false },
        { path: 'b.ts', oldPath: 'old/b.ts', status: 'renamed', additions: 0, deletions: 0 },
        { status: 'added' },
      ] }),
      'routed.review.file': () => ({ root: '/w', path: 'a.ts', original: { content: 'x\n', size: 2 }, modified: { tooLarge: true, size: 9, reason: 'bytes' } }),
    })
    const panels = new SessionThreadPanels(link)
    expect(await panels.changedFiles('t1', 'thread')).toEqual({
      files: [
        { path: 'a.ts', status: 'modified', additions: 2, deletions: 1, binary: false },
        { path: 'b.ts', oldPath: 'old/b.ts', status: 'renamed', additions: 0, deletions: 0, binary: false },
      ],
      truncated: false,
    })
    expect(await panels.changedFile('t1', 'worktree', { path: 'b.ts', oldPath: 'old/b.ts' })).toEqual({ original: { content: 'x\n' }, modified: { tooLarge: true } })
    expect(calls.map((call) => [call.method, call.params])).toEqual([
      ['routed.review.files', { threadId: 't1', scope: { kind: 'thread' } }],
      ['routed.review.file', { threadId: 't1', scope: { kind: 'worktree' }, path: 'b.ts', oldPath: 'old/b.ts' }],
    ])
  })

  it('finds the thread’s pull request, reads it, and says when there is none', async () => {
    const { link, calls } = fakeLink({
      'net.info': () => ({ routed: ALL_ROWS }),
      'routed.pullRequests.get': (params) => ({ lookup: params.threadId === 't1' ? { state: 'found', pullRequest: PR } : { state: 'none' } }),
      'routed.pullRequests.detail': () => ({ detail: {
        ...PR, body: 'Why', author: 'ann', reviewDecision: 'changes_requested',
        reviews: [{ id: 'r', author: 'bo', state: 'changes_requested', body: 'Fix', submittedAt: '2026-12-01T00:00:00Z', url: 'u' }],
        comments: [{ id: 'c', author: 'bo', body: 'Here', createdAt: '2026-12-01T00:00:00Z', url: 'u', path: 'a.ts', line: 3 }, { body: 'no id' }],
        checkRuns: [{ name: 'test', state: 'failing', url: null, workflowName: 'CI' }],
      } }),
      'routed.git.diffStats': () => ({ stats: { additions: 5, deletions: 2, filesChanged: 1 } }),
    })
    const panels = new SessionThreadPanels(link)
    const found = await panels.pullRequest('t1', true)
    expect(found).toMatchObject({ state: 'found', pullRequest: { number: 7, state: 'open', checks: 'failing', checkCounts: { failed: 1, total: 2 } } })
    expect(await panels.pullRequest('t2')).toEqual({ state: 'none' })
    const detail = await panels.pullRequestDetail('t1', 7)
    expect(detail).toMatchObject({ body: 'Why', author: 'ann', reviewDecision: 'changes_requested', checkRuns: [{ name: 'test', state: 'failing', workflowName: 'CI' }] })
    expect(detail.comments).toEqual([{ id: 'c', author: 'bo', body: 'Here', createdAt: '2026-12-01T00:00:00Z', url: 'u', path: 'a.ts', line: 3 }])
    expect(await panels.diffStats('t1')).toEqual({ additions: 5, deletions: 2, filesChanged: 1 })
    expect(calls.find((call) => call.method === 'routed.pullRequests.get')?.params).toEqual({ threadId: 't1', force: true })
    expect(calls.find((call) => call.method === 'routed.pullRequests.detail')?.params).toEqual({ threadId: 't1', number: 7 })
  })

  it('reads a pull request a message of the thread links, on the thread’s computer', async () => {
    const { link, calls } = fakeLink({
      'net.info': () => ({ routed: { ...ALL_ROWS, 'pullRequests.view': 1 } }),
      'routed.pullRequests.view': (params) => {
        if (params.number !== 7) throw new NetError('pull_request_not_linked', 'No message of that thread links this pull request.')
        return { detail: { ...PR, body: 'Why', author: 'ann', reviewDecision: 'approved', reviews: [], comments: [], checkRuns: [] } }
      },
    })
    const panels = new SessionThreadPanels(link)
    const pullRequest = { host: 'github.com', nameWithOwner: 'o/r', number: 7 }
    expect(await panels.viewPullRequest('t1', pullRequest, true)).toMatchObject({ number: 7, title: 'Panels', body: 'Why', author: 'ann', reviewDecision: 'approved' })
    expect(calls.find((call) => call.method === 'routed.pullRequests.view')?.params).toEqual({ threadId: 't1', host: 'github.com', nameWithOwner: 'o/r', number: 7, force: true })
    await expect(panels.viewPullRequest('t1', { ...pullRequest, number: 8 })).rejects.toMatchObject({ code: 'pull_request_not_linked' })
    expect(calls.filter((call) => call.method === 'routed.pullRequests.view').at(-1)?.params).toEqual({ threadId: 't1', host: 'github.com', nameWithOwner: 'o/r', number: 8 })
  })

  it('says a Mousse that can’t read a linked pull request needs an update, without asking it', async () => {
    const { link, calls } = fakeLink({ 'net.info': () => ({ routed: ALL_ROWS }) })
    const panels = new SessionThreadPanels(link)
    const failure = await panels.viewPullRequest('t1', { host: 'github.com', nameWithOwner: 'o/r', number: 7 }).catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'upgrade_required' })
    expect(panelMessage(failure, 'x')).toBe('Update Mousse on this computer to see this from the phone.')
    expect(calls.some((call) => call.method === 'routed.pullRequests.view')).toBe(false)
  })

  it('leaves the change’s size out when the computer does not tell it or refuses it', async () => {
    const without = new SessionThreadPanels(fakeLink({ 'net.info': () => ({ routed: { 'pullRequests.get': 1 } }) }).link)
    expect(await without.diffStats('t1')).toBeUndefined()
    const refused = new SessionThreadPanels(fakeLink({ 'net.info': () => ({ routed: ALL_ROWS }) }).link)
    expect(await refused.diffStats('t1')).toBeUndefined()
  })

  it('reads the thread’s browser and puts its problem in a plain line', async () => {
    const panels = new SessionThreadPanels(fakeLink({
      'routed.browser.view.get': () => ({ browser: {
        open: true, control: 'owner', tab: { url: 'https://x.dev', title: 'X' }, tabId: 'a',
        tabs: [{ id: 'a', url: 'https://x.dev', title: 'X' }, { id: 'b' }],
        loading: true, asks: 'Sign in please', problem: { kind: 'unreachable', host: 'x.dev' }, windowed: false,
      } }),
    }).link)
    expect(await panels.browser('t1')).toEqual({
      open: true, control: 'owner', tab: { url: 'https://x.dev', title: 'X' }, tabId: 'a',
      tabs: [{ id: 'a', url: 'https://x.dev', title: 'X' }],
      loading: true, asks: 'Sign in please', problem: 'x.dev can’t be reached.', windowed: false,
    })
  })

  it('refuses an answer of the wrong shape and words failures plainly', async () => {
    const panels = new SessionThreadPanels(fakeLink({ 'routed.review.files': () => ({ files: 'nope' }), 'routed.pullRequests.get': () => ({}) }).link)
    await expect(panels.changedFiles('t1', 'thread')).rejects.toMatchObject({ code: 'bad_request' })
    await expect(panels.pullRequest('t1')).rejects.toMatchObject({ code: 'bad_request' })
    expect(panelMessage(new NetError('peer_offline'), 'x')).toBe('The computer didn’t answer.')
    expect(panelMessage(new NetError('internal', 'gh is not signed in'), 'x')).toBe('gh is not signed in')
    expect(panelMessage(new Error('boom'), 'Couldn’t read it.')).toBe('Couldn’t read it.')
  })
})

describe('a thread’s browser, watched live', () => {
  afterEach(() => vi.useRealTimers())

  /** A computer whose answers to each watch come from `answer`, on view streams the test can reach. */
  function computer(answer: (watch: Record<string, unknown>, stream: ServerStream) => void = (_watch, stream) => stream.send({ t: 'view', browser: BROWSER_OPEN, acks: true })) {
    const connection = new FakeConnection((stream, message) => {
      if (message.header.t === 'browser.watch') answer(message.header, stream)
    })
    const panels = new SessionThreadPanels(new RoutedSessionLink(new EngineClient(connection)))
    const seen: LiveBrowser[] = []
    const views = () => connection.opened.filter((open) => open.label === 'mousse.rpc').map((open) => open.server)
    return { connection, panels, seen, views, listen: (live: LiveBrowser) => seen.push(live) }
  }
  const BROWSER_OPEN = { open: true, control: 'bot', loading: true }
  const frame = { mimeType: 'image/jpeg', width: 400, height: 250, at: 9 }

  it('shows the page’s address and title from the first picture, which the state alone lacks', async () => {
    vi.useFakeTimers()
    const { panels, seen, views, listen } = computer()
    const watch = panels.watchBrowser('t1', { width: 2000, fps: 5 }, listen)
    await vi.advanceTimersByTimeAsync(0)
    expect(views()[0]!.received[0]!.header).toEqual({ t: 'browser.watch', threadId: 't1', watchId: expect.stringMatching(/^w[a-z0-9]+$/), width: 1280, fps: 5, acks: 1, viewId: watch.viewId })
    expect(seen.at(-1)).toEqual({ state: { open: true, control: 'bot', tabs: [], loading: true, windowed: false }, live: true, connected: true })
    // The computer learns the tab from a picture of it: the first one comes with it.
    views()[0]!.send({ t: 'update', event: { watchId: 'w', tab: { url: 'https://example.com/', title: 'Example Domain' }, loading: false, frame }, pieces: 1, n: 1 }, [new Uint8Array([7])])
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)).toEqual({
      state: { open: true, control: 'bot', tab: { url: 'https://example.com/', title: 'Example Domain' }, tabs: [], loading: false, windowed: false },
      picture: { bytes: new Uint8Array([7]), type: 'image/jpeg', width: 400, height: 250, at: 9, pageKey: pageIdentity({ tab: { url: 'https://example.com/' } }) },
      live: true,
      connected: true,
    })
    expect(showsOtherPage(seen.at(-1)!.state!, seen.at(-1)!.picture!)).toBe(false)
    watch.stop()
  })

  it('numbers each opening of a page dialog, the same text asked twice too, and keeps the number across a renewal', async () => {
    vi.useFakeTimers()
    const dialog = { type: 'confirm', message: 'Again?' }
    let open = true
    const { panels, seen, views, listen } = computer((_watch, stream) => stream.send({ t: 'view', browser: { ...BROWSER_OPEN, ...(open ? { dialog } : {}) } }))
    const watch = panels.watchBrowser('t1', { width: 600, fps: 5 }, listen)
    await vi.advanceTimersByTimeAsync(0)
    const first = seen.at(-1)!.state!.dialog!
    expect(first).toMatchObject(dialog)
    // Renewed while it is still open: the same opening.
    await vi.advanceTimersByTimeAsync(THREAD_VIEW_RENEW_MS)
    expect(seen.at(-1)!.state!.dialog!.instance).toBe(first.instance)
    // Answered: it closes, and the page asks the same again. Each update is sent as the dialog changes.
    views()[0]!.send({ t: 'update', event: { watchId: 'w', dialog: null } })
    views()[0]!.send({ t: 'update', event: { watchId: 'w', dialog } })
    await vi.advanceTimersByTimeAsync(0)
    const second = seen.at(-1)!.state!.dialog!
    expect(second).toMatchObject(dialog)
    expect(second.instance).not.toBe(first.instance)
    open = false
    watch.stop()
  })

  it('takes each answer over the updates sent before it, keeping their picture as one of the page it showed', async () => {
    vi.useFakeTimers()
    const { panels, seen, listen } = computer((_watch, stream) => {
      // An update the computer sent before it read the watch, then the answer it made on reading it: one read here.
      stream.send({ t: 'update', event: { watchId: 'w', loading: true, tab: { url: 'https://a.test/', title: 'A' }, frame }, pieces: 1, n: 1 }, [new Uint8Array([3])])
      stream.send({ t: 'view', browser: { open: true, control: 'bot', loading: false, tab: { url: 'https://b.test/', title: 'B' } } })
    })
    const watch = panels.watchBrowser('t1', { width: 600, fps: 5 }, listen)
    await vi.advanceTimersByTimeAsync(0)
    const live = seen.at(-1)!
    expect(live).toEqual({
      state: { open: true, control: 'bot', tab: { url: 'https://b.test/', title: 'B' }, tabs: [], loading: false, windowed: false },
      picture: { bytes: new Uint8Array([3]), type: 'image/jpeg', width: 400, height: 250, at: 9, pageKey: pageIdentity({ tab: { url: 'https://a.test/' } }) },
      live: true,
      connected: true,
    })
    // The picture is of page A, the state of page B: the panel waits for B's picture.
    expect(showsOtherPage(live.state!, live.picture!)).toBe(true)
    watch.stop()
  })

  it('knows when an answer names another page than the picture, and keeps a late picture of the page before out', async () => {
    vi.useFakeTimers()
    let tab = { url: 'https://a.test/', title: 'A', pageKey: 'kA' }
    const { panels, seen, views, listen } = computer((_watch, stream) => stream.send({ t: 'view', browser: { open: true, control: 'bot', tab } }))
    const picture = (key: string, byte: number) => views()[0]!.send({ t: 'update', event: { watchId: 'w', frame: { ...frame, pageKey: key } }, pieces: 1, n: byte }, [new Uint8Array([byte])])
    const other = () => showsOtherPage(seen.at(-1)!.state!, seen.at(-1)!.picture!)
    const watch = panels.watchBrowser('t1', { width: 600, fps: 5 }, listen)
    await vi.advanceTimersByTimeAsync(0)
    picture('kA', 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(other()).toBe(false)
    // The agent went on to page B: the renewal's answer says so before B's picture comes.
    tab = { url: 'https://b.test/', title: 'B', pageKey: 'kB' }
    await vi.advanceTimersByTimeAsync(THREAD_VIEW_RENEW_MS)
    expect(seen.at(-1)).toMatchObject({ state: { tab: { pageKey: 'kB' } }, picture: { pageKey: 'kA' } })
    expect(other()).toBe(true)
    picture('kB', 2)
    await vi.advanceTimersByTimeAsync(0)
    expect(other()).toBe(false)
    // A late picture of page A never replaces B's.
    picture('kA', 3)
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)!.picture).toMatchObject({ bytes: new Uint8Array([2]), pageKey: 'kB' })
    watch.stop()
  })

  it('applies an update read together with the answer before it on top of that answer', async () => {
    vi.useFakeTimers()
    const { panels, seen, views, listen } = computer(() => undefined)
    const watch = panels.watchBrowser('t1', { width: 600, fps: 5 }, listen)
    await vi.advanceTimersByTimeAsync(0)
    // The answer for page A, then the update for page B the computer sent after it: one read on the phone.
    views()[0]!.sendTogether([
      { header: { t: 'view', browser: { open: true, control: 'bot', loading: false, tab: { url: 'https://a.test/', title: 'A' } } } },
      { header: { t: 'update', event: { watchId: 'w', loading: true, tab: { url: 'https://b.test/', title: 'B' }, frame }, pieces: 1, n: 1 }, parts: [new Uint8Array([4])] },
    ])
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)).toMatchObject({ state: { loading: true, tab: { url: 'https://b.test/', title: 'B' } }, picture: { bytes: new Uint8Array([4]) }, live: true })
    watch.stop()
  })

  it('shows a browser the agent opened after the panel did with its first picture, not at the next answer', async () => {
    vi.useFakeTimers()
    const { panels, seen, views, listen } = computer((_watch, stream) => stream.send({ t: 'view', browser: { open: false, control: 'bot' } }))
    const watch = panels.watchBrowser('t1', { width: 600, fps: 5 }, listen)
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)).toMatchObject({ state: { open: false }, live: false })
    views()[0]!.send({ t: 'update', event: { watchId: 'w', tab: { url: 'https://example.com/', title: 'Example Domain' }, frame }, pieces: 1, n: 1 }, [new Uint8Array([5])])
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)).toMatchObject({ state: { open: true, windowed: false, tab: { url: 'https://example.com/' } }, picture: { bytes: new Uint8Array([5]) }, live: true })
    watch.stop()
  })

  it('hears when the followed tab goes behind another and comes back to the front', async () => {
    vi.useFakeTimers()
    const { panels, seen, views, listen } = computer((_watch, stream) => stream.send({ t: 'view', browser: { ...BROWSER_OPEN, behind: true } }))
    const watch = panels.watchBrowser('t1', { width: 600, fps: 5 }, listen)
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)!.state!.behind).toBe(true)
    views()[0]!.send({ t: 'update', event: { watchId: 'w', behind: false } })
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)!.state).not.toHaveProperty('behind')
    views()[0]!.send({ t: 'update', event: { watchId: 'w', behind: true } })
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)!.state!.behind).toBe(true)
    watch.stop()
  })

  it('renews its watch on the desktop’s interval, asks the new size when the panel resizes, and ends with stop', async () => {
    vi.useFakeTimers()
    // Each answer takes 10 ms, so a resize can come while a renewal waits for its answer.
    const { panels, views, listen } = computer((_watch, stream) => { setTimeout(() => stream.send({ t: 'view', browser: BROWSER_OPEN, acks: true }), 10) })
    const widths = () => views()[0]!.received.map((message) => message.header.width)
    const watch = panels.watchBrowser('t1', { width: 600, fps: 5 }, listen)
    await vi.advanceTimersByTimeAsync(10 + THREAD_VIEW_RENEW_MS)
    expect(widths()).toEqual([600, 600])
    watch.resize({ width: 720, fps: 5 })
    expect(widths()).toEqual([600, 600, 720])
    // Still one renewal every interval after the resize.
    await vi.advanceTimersByTimeAsync(20 + THREAD_VIEW_RENEW_MS)
    expect(widths()).toEqual([600, 600, 720, 720])
    watch.stop()
    expect(views()[0]!.ended).toBe(true)
    await vi.advanceTimersByTimeAsync(THREAD_VIEW_RENEW_MS * 3)
    expect(views()).toHaveLength(1)
    expect(widths()).toHaveLength(4)
  })

  it('says it is not updating while a lost view opens again, and is live with its next picture', async () => {
    vi.useFakeTimers()
    const { panels, seen, views, listen } = computer()
    const watch = panels.watchBrowser('t1', { width: 600, fps: 5 }, listen)
    await vi.advanceTimersByTimeAsync(0)
    views()[0]!.send({ t: 'update', event: { watchId: 'w', stalled: 'The browser closed.' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)).toMatchObject({ live: false, state: { stalled: 'The browser closed.' } })
    views()[0]!.reset('internal')
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)).toMatchObject({ live: false })
    expect(seen.at(-1)!.error).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(views()).toHaveLength(2)
    views()[1]!.send({ t: 'update', event: { watchId: 'w', live: true, frame }, pieces: 1, n: 1 }, [new Uint8Array([1])])
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)).toMatchObject({ live: true, picture: { width: 400 } })
    watch.stop()
  })

  it('keeps the last picture marked stale after a lost view until the next stream sends one', async () => {
    vi.useFakeTimers()
    const { panels, seen, views, listen } = computer()
    const watch = panels.watchBrowser('t1', { width: 600, fps: 5 }, listen)
    await vi.advanceTimersByTimeAsync(0)
    views()[0]!.send({ t: 'update', event: { watchId: 'w', frame }, pieces: 1, n: 1 }, [new Uint8Array([1])])
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)).toMatchObject({ live: true, picture: { bytes: new Uint8Array([1]) } })
    expect(seen.at(-1)!.stale).toBeUndefined()
    views()[0]!.reset('internal')
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)).toMatchObject({ live: false, stale: true, picture: { bytes: new Uint8Array([1]) } })
    // The next stream's answer says pictures can come again: the old one is still what the page was.
    await vi.advanceTimersByTimeAsync(1_000)
    expect(seen.at(-1)).toMatchObject({ live: true, stale: true, picture: { bytes: new Uint8Array([1]) } })
    views()[1]!.send({ t: 'update', event: { watchId: 'w', frame }, pieces: 1, n: 1 }, [new Uint8Array([2])])
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)).toMatchObject({ live: true, picture: { bytes: new Uint8Array([2]) } })
    expect(seen.at(-1)!.stale).toBeUndefined()
    watch.stop()
  })

  it('leaves the panel to read the state from a Mousse too old for live views, or a link without them', async () => {
    const { panels, seen, listen } = computer((_watch, stream) => {
      stream.send({ t: 'error', error: { code: 'bad_request' } })
      stream.reset('bad_request')
    })
    const watch = panels.watchBrowser('t1', { width: 600, fps: 5 }, listen)
    await vi.waitFor(() => expect(seen.at(-1)).toEqual({ live: false, lost: 1, unsupported: BROWSER_LIVE_OUTDATED }))
    watch.stop()

    const plain = new SessionThreadPanels(fakeLink({}).link)
    const heard: LiveBrowser[] = []
    plain.watchBrowser('t1', { width: 600, fps: 5 }, (live) => heard.push(live))
    await vi.waitFor(() => expect(heard).toEqual([{ live: false, unsupported: BROWSER_LIVE_ELSEWHERE }]))
  })

  it('marks the last picture stale when the computer then refuses the view for good', async () => {
    vi.useFakeTimers()
    const { panels, seen, views, listen } = computer()
    const watch = panels.watchBrowser('t1', { width: 600, fps: 5 }, listen)
    await vi.advanceTimersByTimeAsync(0)
    views()[0]!.send({ t: 'update', event: { watchId: 'w', live: true, frame }, pieces: 1, n: 1 }, [new Uint8Array([1])])
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)).toMatchObject({ live: true, picture: { width: 400 } })
    views()[0]!.send({ t: 'error', error: { code: 'forbidden', reason: 'work_off' } })
    views()[0]!.reset('forbidden')
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)).toMatchObject({ live: false, stale: true, unsupported: 'This computer lets this phone view threads only.' })
    watch.stop()
    vi.useRealTimers()
  })

  it('words a refusal of this phone as the panel words it', async () => {
    const { panels, seen, listen } = computer((_watch, stream) => {
      stream.send({ t: 'error', error: { code: 'forbidden', reason: 'work_off' } })
      stream.reset('forbidden')
    })
    panels.watchBrowser('t1', { width: 600, fps: 5 }, listen)
    await vi.waitFor(() => expect(seen.at(-1)).toEqual({ live: false, lost: 1, unsupported: 'This computer lets this phone view threads only.' }))
  })
})

describe('the Browser screen’s page, frames and control', () => {
  afterEach(() => vi.useRealTimers())

  function computer(browser: Record<string, unknown> = { open: true, control: 'bot', loading: false }) {
    const connection = new FakeConnection((stream, message) => {
      if (message.header.t === 'browser.watch') stream.send({ t: 'view', browser, acks: true })
    })
    const panels = new SessionThreadPanels(new RoutedSessionLink(new EngineClient(connection)))
    const seen: LiveBrowser[] = []
    const views = () => connection.opened.filter((open) => open.label === 'mousse.rpc').map((open) => open.server)
    return { panels, seen, views, listen: (live: LiveBrowser) => seen.push(live) }
  }
  const frame = { mimeType: 'image/jpeg', width: 720, height: 1280, at: 9 }

  it('sends one view id on every watch, renewal and stream opened again', async () => {
    vi.useFakeTimers()
    const { panels, views, listen } = computer()
    const watch = panels.watchBrowser('t1', { width: 600, fps: 5 }, listen)
    expect(watch.viewId).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
    await vi.advanceTimersByTimeAsync(THREAD_VIEW_RENEW_MS)
    views()[0]!.reset('internal')
    await vi.advanceTimersByTimeAsync(1_000)
    const ids = views().flatMap((view) => view.received.filter((message) => message.header.t === 'browser.watch').map((message) => message.header.viewId))
    expect(ids.length).toBeGreaterThanOrEqual(3)
    expect(new Set(ids)).toEqual(new Set([watch.viewId]))
    watch.stop()
  })

  it('keeps each picture’s number, page, stillness and the page’s size, and takes input only once the size is known', async () => {
    vi.useFakeTimers()
    const { panels, seen, views, listen } = computer()
    const watch = panels.watchBrowser('t1', { width: 600, fps: 5 }, listen)
    await vi.advanceTimersByTimeAsync(0)
    views()[0]!.send({ t: 'update', event: { watchId: 'w', frame: { ...frame, id: 1, pageKey: 'k', sharp: true } }, pieces: 1, n: 1 }, [new Uint8Array([1])])
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)!.picture).toMatchObject({ id: 1, pageKey: 'k', sharp: true })
    expect(seen.at(-1)!.picture!.viewport).toBeUndefined()
    expect(pictureTakesInput(seen.at(-1)!.picture, false)).toBe(false)
    views()[0]!.send({ t: 'update', event: { watchId: 'w', viewport: { width: 360, height: 640 }, frame: { ...frame, id: 2, pageKey: 'k' } }, pieces: 1, n: 2 }, [new Uint8Array([2])])
    views()[0]!.send({ t: 'update', event: { watchId: 'w', frame: { ...frame, id: 3, pageKey: 'k' } }, pieces: 1, n: 3 }, [new Uint8Array([3])])
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)!.picture).toMatchObject({ id: 3, pageKey: 'k', viewport: { width: 360, height: 640 } })
    expect(pictureTakesInput(seen.at(-1)!.picture, seen.at(-1)!.stale === true)).toBe(true)
    // Lost: the picture is stale, and the stream opened again knows no size until the computer says one.
    views()[0]!.reset('internal')
    await vi.advanceTimersByTimeAsync(0)
    expect(pictureTakesInput(seen.at(-1)!.picture, seen.at(-1)!.stale === true)).toBe(false)
    await vi.advanceTimersByTimeAsync(1_000)
    views()[1]!.send({ t: 'update', event: { watchId: 'w', frame: { ...frame, id: 1, pageKey: 'k' } }, pieces: 1, n: 1 }, [new Uint8Array([4])])
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)!.stale).toBeUndefined()
    expect(seen.at(-1)!.picture!.viewport).toBeUndefined()
    expect(pictureTakesInput(seen.at(-1)!.picture, false)).toBe(false)
    watch.stop()
  })

  it('seeds the page’s size from the watch’s answer', async () => {
    vi.useFakeTimers()
    const { panels, seen, views, listen } = computer({ open: true, control: 'bot', loading: false, viewport: { width: 390, height: 700 } })
    const watch = panels.watchBrowser('t1', { width: 600, fps: 5 }, listen)
    await vi.advanceTimersByTimeAsync(0)
    views()[0]!.send({ t: 'update', event: { watchId: 'w', frame: { ...frame, id: 1 } }, pieces: 1, n: 1 }, [new Uint8Array([1])])
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.at(-1)!.picture!.viewport).toEqual({ width: 390, height: 700 })
    watch.stop()
  })

  it('sends a change of the page’s size alone, and nothing when nothing changed', async () => {
    vi.useFakeTimers()
    const { panels, views, listen } = computer()
    const page = { width: 360, height: 640, scale: 2 }
    const watch = panels.watchBrowser('t1', { width: 720, fps: 5, page }, listen)
    await vi.advanceTimersByTimeAsync(0)
    const watches = () => views()[0]!.received.filter((message) => message.header.t === 'browser.watch').map((message) => message.header.page)
    expect(watches()).toEqual([page])
    watch.resize({ width: 720, fps: 5, page: { ...page } })
    expect(watches()).toHaveLength(1)
    watch.resize({ width: 720, fps: 5, page: { ...page, height: 600 } })
    expect(watches()).toEqual([page, { ...page, height: 600 }])
    watch.stop()
  })

  it('sizes the page as wide as the phone or twice, in quarter scales within the picture cap and the desktop’s bounds', () => {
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

  it('keeps the page size asked while the soft keyboard is open', () => {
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

  it('tells whether the computer lets a device use the page, apart from the rows the panel needs', async () => {
    const without = new SessionThreadPanels(fakeLink({ 'net.info': () => ({ routed: ALL_ROWS }) }).link)
    expect(await without.browserControl()).toBe(false)
    const half = new SessionThreadPanels(fakeLink({ 'net.info': () => ({ routed: { ...ALL_ROWS, 'browser.view.hold': 1 } }) }).link)
    expect(await half.browserControl()).toBe(false)
    const both = new SessionThreadPanels(fakeLink({ 'net.info': () => ({ routed: { ...ALL_ROWS, 'browser.view.hold': 1, 'browser.view.send': 1 } }) }).link)
    expect(await both.browserControl()).toBe(true)
  })
})
