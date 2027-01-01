// The connection principle (docs/connection.md) at the store: a drop is retried quietly with backoff, short blips never
// reach the screen, the hint and the error wait their turn, and the parts screens hold (bots, the outbox) survive a
// reconnect, including a return from the background.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ComputerStore, memoryListsCache, QUIET_RECONNECT_MS, RECONNECTING_HINT_MS } from '../../src/connection/computerStore'
import { publishPeerStates } from '../../src/net/engine/peerState'
import type { PeerConnectionState } from '../../src/net/engine/contract'
import { NOT_CONNECTED } from '../../src/connection/liveApi'
import { manualNetworkSignals } from '../../src/connection/networkSignals'
import type { ComputerSession, ListsHandlers, SessionEndReason, SessionState } from '../../src/connection/types'
import { isLinkDown, unreachable } from '../../src/connection/types'
import { SessionBots, type BotChatMessage, type ComputerBots } from '../../src/connection/bots'
import { NetError } from '../../src/net/errors'

class Session {
  readonly nodeId = 'node'
  current: SessionState = 'open'
  reason: SessionEndReason = 'ended'
  private listeners = new Set<(state: SessionState) => void>()
  readonly sent: Array<{ botId: string; text: string; key?: string }> = []
  sendFails: Error[] = []
  readonly bots = {
    saved: undefined,
    chat: vi.fn(async () => ({ messages: [], hasMore: false })),
    pause: vi.fn(async () => ({})),
    markRead: vi.fn(async () => undefined),
    stopHearing: vi.fn(),
    onVoiceAsk: vi.fn((_botId: string, _listener: () => void) => this.bots.stopHearing),
    sandbox: vi.fn(async () => ({})),
    browsers: {
      offered: vi.fn(async () => true),
      browser: vi.fn(async () => ({ open: true, control: 'bot', tabs: [], loading: false, windowed: false })),
      holdBrowser: vi.fn(async () => ({})),
      browserTabs: vi.fn(async () => true),
      tabBrowser: vi.fn(async () => ({ state: { open: true, control: 'bot', tabs: [], loading: false, windowed: false } })),
      browserResume: vi.fn(async () => true),
      resumeBrowser: vi.fn(async () => ({ state: { open: true, control: 'bot', tabs: [], loading: false, windowed: false } })),
    },
    send: vi.fn(async (botId: string, text: string, _replyTo?: string, key?: string): Promise<BotChatMessage> => {
      const failure = this.sendFails.shift()
      if (failure) throw failure
      this.sent.push({ botId, text, key })
      return { seq: this.sent.length, id: `m${this.sent.length}`, at: new Date().toISOString(), author: 'owner', kind: 'text', text, chips: [], ...(key ? { clientRequestId: key } : {}) }
    }),
  }
  state() { return this.current }
  onStateChange(listener: (state: SessionState) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  endReason() { return this.current === 'closed' ? this.reason : undefined }
  watchLists(_handlers: ListsHandlers) { return () => undefined }
  close(reason: SessionEndReason) { this.reason = reason; this.current = 'closed'; for (const listener of [...this.listeners]) listener('closed') }
  readonly answered: Array<{ requestId: string; key?: string }> = []
  readonly secretAnswers: Array<{ requestId: string; key: string }> = []
  readonly secretRequests = {
    support: async () => ({ offered: true, useSaved: false }),
    list: async () => [],
    send: async (answer: { requestId: string }, attempt: { key: string }) => {
      this.secretAnswers.push({ requestId: answer.requestId, key: attempt.key })
      return { ok: true as const, name: 'KEY' }
    },
  }
  readonly speech = { rpc: vi.fn(async (method: string, _params: unknown): Promise<unknown> =>
    method === 'speech.listen' ? { ok: true, text: 'Heard.' } : { ok: true, bytes: 0, selection: null, providers: [], local: [] }) }
  answerQuestions = vi.fn(async (_threadId: string, requestId: string, _answers: unknown, options?: { key?: string }) => {
    this.answered.push({ requestId, key: options?.key })
    return { ok: true }
  })
}

const offline = () => unreachable(new NetError('peer_offline', 'The other computer stopped answering.'))

function setup(reachable: () => boolean = () => true, opened: (session: Session) => void = () => undefined) {
  const sessions: Session[] = []
  const network = manualNetworkSignals()
  const store = new ComputerStore({
    nodeId: 'node',
    accountId: 'acct',
    cache: memoryListsCache(),
    network,
    drop: () => undefined,
    open: async () => {
      if (!reachable()) throw offline()
      sessions.push(new Session())
      opened(sessions.at(-1)!)
      return sessions.at(-1)! as unknown as ComputerSession
    },
  })
  const links: string[] = []
  const hints: boolean[] = []
  store.subscribe(() => { links.push(store.view().link); hints.push(Boolean(store.view().reconnecting)) })
  return { store, sessions, links, hints, network }
}

/** `setup` for a computer that says whose the phone is: the owner's own, with everything. */
function setupOwned() {
  const sessions: Session[] = []
  const store = new ComputerStore({
    nodeId: 'node',
    accountId: 'acct',
    cache: memoryListsCache(),
    network: manualNetworkSignals(),
    drop: () => undefined,
    access: () => ({ level: 'full', isMe: true }),
    open: async () => {
      const session = new Session()
      // A session after the first takes no sound: a recording that should have ended fails here at once, not forever.
      if (sessions.length > 0) {
        session.speech.rpc.mockImplementation(async (method: string, params: unknown) => {
          if (method === 'speech.upload' && (params as { data?: string }).data) throw new Error('Sound reached a later session.')
          return method === 'speech.upload' ? { ok: true, bytes: 0 } : new Promise(() => undefined)
        })
      }
      sessions.push(session)
      return session as unknown as ComputerSession
    },
  })
  return { store, sessions }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('native session recovery', () => {
  const peer: PeerConnectionState = {
    identity: 'node', name: 'Computer', generation: 'g1', state: 'connected', path: 'relay',
    reason: null, routes: [], appReady: true, deadline: null, candidate: null, companion: null,
  }

  it.each(['lost', 'unreachable', 'refused'])('handles %s across same-route updates', async (failure) => {
    const session = new Session()
    const open = vi.fn(async () => new Session() as unknown as ComputerSession)
    if (failure === 'lost') open.mockResolvedValueOnce(session as unknown as ComputerSession)
    else open.mockRejectedValueOnce(failure === 'unreachable' ? offline() : new Error('Refused'))
    const publish = (state: PeerConnectionState) =>
      publishPeerStates(new Map([['node', state]]), { open, retry: vi.fn() })
    publish(peer)
    const { store, links } = setup()
    try {
      await vi.advanceTimersByTimeAsync(0)
      if (failure === 'lost') session.close('lost')
      await vi.advanceTimersByTimeAsync(500)
      publish({ ...peer, candidate: 'g2' })
      await vi.advanceTimersByTimeAsync(500)
      if (failure === 'refused') {
        expect(store.view()).toMatchObject({ link: 'closed', error: 'Refused' })
        expect(open).toHaveBeenCalledTimes(1)
        publish({ ...peer, generation: 'g2' })
        await vi.advanceTimersByTimeAsync(0)
      } else {
        expect(links).not.toContain('closed')
      }
      expect(store.view().link).toBe('open')
      expect(open).toHaveBeenCalledTimes(2)
    } finally {
      store.dispose()
      publishPeerStates(undefined)
    }
  })

  it('knows a computer doesn’t let this phone in when that was told before anything followed it, and connects once it does', async () => {
    const open = vi.fn(async () => new Session() as unknown as ComputerSession)
    const publish = (state: PeerConnectionState) =>
      publishPeerStates(new Map([['node', state]]), { open, retry: vi.fn() })
    publish({ ...peer, generation: null, state: 'offline', path: null, reason: 'access_denied', appReady: false })
    const { store } = setup()
    try {
      expect(store.view().link).toBe('removed')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(open).not.toHaveBeenCalled()
      // Let in again: the connection says so, then publishes the new state.
      store.paired()
      publish(peer)
      await vi.advanceTimersByTimeAsync(0)
      expect(store.view().link).toBe('open')
    } finally {
      store.dispose()
      publishPeerStates(undefined)
    }
  })
})

describe('a failure on screen while the engine dials', () => {
  const up: PeerConnectionState = {
    identity: 'node', name: 'Computer', generation: 'g1', state: 'connected', path: 'lan',
    reason: null, routes: [], appReady: true, deadline: null, candidate: null, companion: null,
  }
  const down = (state: 'connecting' | 'offline'): PeerConnectionState => ({ ...up, generation: null, state, path: null, appReady: false })
  const say = async (state: PeerConnectionState, ms: number) => {
    publishPeerStates(new Map([['node', state]]), { open: async () => new Session() as unknown as ComputerSession, retry: () => undefined })
    await vi.advanceTimersByTimeAsync(ms)
  }
  /** A computer that was open for a while, and what a screen is told from here on. */
  async function opened() {
    await say(up, 0)
    const { store, network } = setup()
    await vi.advanceTimersByTimeAsync(60_000)
    const seen: string[] = []
    store.subscribe(() => seen.push(store.view().reconnecting ? 'reconnecting' : store.view().link))
    return { store, network, seen }
  }
  /** The engine tries quietly first, then says it is offline and dials again, for 2 seconds each time. */
  async function goAway() {
    await say(down('connecting'), 8_000)
    for (const wait of [1_000, 2_000, 4_000]) {
      await say(down('offline'), wait)
      await say(down('connecting'), 2_000)
    }
  }
  afterEach(() => publishPeerStates(undefined))

  it('stays through every dial until the link is open', async () => {
    const { store, seen } = await opened()
    await goAway()
    expect(seen).toEqual(['connecting', 'reconnecting', 'closed'])
    // What waits for the link still waits for the dial that is on its way.
    const waiting = store.whenOpen(false)
    await say({ ...up, generation: 'g2' }, 0)
    expect(seen).toEqual(['connecting', 'reconnecting', 'closed', 'open'])
    await expect(waiting).resolves.toBe(store.view().session)
    store.dispose()
  })

  it('never shows for a drop that heals at once', async () => {
    const { store, seen } = await opened()
    await say(down('connecting'), 2_000)
    await say({ ...up, generation: 'g2' }, 0)
    expect(seen).not.toContain('closed')
    expect(seen.at(-1)).toBe('open')
    store.dispose()
  })

  it('is not kept for a link that drops again soon after it came back, until a try fails', async () => {
    const { store } = await opened()
    const drop = () => (store.view().session as unknown as Session).close('lost')
    drop()
    await say(down('connecting'), QUIET_RECONNECT_MS)
    await say({ ...up, generation: 'g2' }, 5_000)
    drop()
    await say(down('connecting'), 2_000)
    expect(store.view().link).toBe('connecting')
    await say(down('offline'), 1_000)
    await say(down('connecting'), 2_000)
    expect(store.view().link).toBe('closed')
    store.dispose()
  })

  it('is over when the app comes back, also when the engine only then tells of the drop, but not on a network change', async () => {
    const { store, network } = await opened()
    await goAway()
    network.fire()
    expect(store.view().link).toBe('closed')
    network.fire(true)
    await say(down('offline'), 0)
    await say(down('connecting'), 0)
    expect(store.view().link).toBe('connecting')
    store.dispose()
  })

  it('is not kept from what the engine says as the app starts', async () => {
    await say(down('offline'), 0)
    const { store } = setup()
    await say(down('connecting'), 0)
    expect(store.view().link).toBe('connecting')
    store.dispose()
  })

  it('says Reconnecting after a tap on Retry, until that try fails', async () => {
    const { store, seen } = await opened()
    await goAway()
    await say(down('offline'), 0)
    // An action that asks for the link is not a tap: the line stays as it is.
    void store.whenOpen().catch(() => undefined)
    expect(store.view().link).toBe('closed')
    seen.length = 0
    store.retry()
    await say(down('connecting'), 2_000)
    await say(down('offline'), 0)
    expect(seen).toEqual(['reconnecting', 'closed'])
    store.dispose()
  })
})

describe('quiet reconnect', () => {
  it('keeps a short blip off the screen: no hint, no error', async () => {
    const { store, sessions, links, hints } = setup()
    await vi.advanceTimersByTimeAsync(0)
    links.length = 0
    sessions[0]!.close('lost')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(store.view().link).toBe('open')
    expect(links).not.toContain('closed')
    expect(links).not.toContain('error')
    expect(hints).not.toContain(true)
    store.dispose()
  })

  it('shows the reconnecting hint only after its wait, and the error only after the quiet window', async () => {
    let reachable = true
    const { store, sessions, links } = setup(() => reachable)
    await vi.advanceTimersByTimeAsync(0)
    reachable = false
    sessions[0]!.close('lost')
    await vi.advanceTimersByTimeAsync(RECONNECTING_HINT_MS - 1)
    expect(store.view()).toMatchObject({ link: 'connecting' })
    expect(store.view().reconnecting).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(store.view().reconnecting).toBe(true)
    // Still quiet well into the window.
    await vi.advanceTimersByTimeAsync(QUIET_RECONNECT_MS - 10_000)
    expect(store.view().link).toBe('connecting')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(store.view().link).toBe('error')
    expect(store.view().reconnecting).toBeUndefined()
    // It stays while the phone tries again.
    links.length = 0
    await vi.advanceTimersByTimeAsync(120_000)
    expect(links).toEqual([])
    // Back: the hint is gone at once.
    reachable = true
    store.retry()
    await vi.advanceTimersByTimeAsync(0)
    expect(store.view()).toMatchObject({ link: 'open' })
    expect(store.view().reconnecting).toBeUndefined()
    store.dispose()
  })

  it('retries a first attempt that could not reach the computer quietly too', async () => {
    let reachable = false
    const { store, links } = setup(() => reachable)
    await vi.advanceTimersByTimeAsync(0)
    expect(store.view().link).toBe('connecting')
    reachable = true
    await vi.advanceTimersByTimeAsync(1_000)
    expect(store.view().link).toBe('open')
    expect(links).not.toContain('error')
    store.dispose()
  })

  it('still shows a refusal at once', async () => {
    const { store, sessions } = setup()
    await vi.advanceTimersByTimeAsync(0)
    sessions[0]!.close('ended')
    expect(store.view().link).toBe('closed')
    store.dispose()
  })
})

describe('what screens hold across a reconnect', () => {
  it('keeps the same bots object; its calls wait for the link and go to the new session', async () => {
    const { store, sessions } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const bots = store.bots()!
    expect(bots).toBeDefined()
    sessions[0]!.close('lost')
    expect(store.view().session).toBeUndefined()
    expect(store.bots()).toBe(bots)
    const read = bots.chat('bot-1')
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(read).resolves.toEqual({ messages: [], hasMore: false })
    expect(sessions[0]!.bots.chat).not.toHaveBeenCalled()
    expect(sessions[1]!.bots.chat).toHaveBeenCalledWith('bot-1')
    expect(store.bots()).toBe(bots)
    store.dispose()
  })

  it('keeps the same bots object, whose prepare reads the new session\'s net.info after a reconnect', async () => {
    // Each session's computer says for itself whether it takes bots.chat.prepare: the first does, the next does not.
    const offers = [true, false]
    const calls: Array<{ session: number; method: string }> = []
    let opened = 0
    const { store, sessions } = setup(() => true, (session) => {
      const index = opened++
      const real = new SessionBots(async (method) => {
        calls.push({ session: index, method })
        return method === 'net.info' ? { bots: offers[index] ? { 'bots.chat.prepare': 1 } : {} } : { ok: true }
      })
      Object.assign(session.bots, { prepare: real.prepare.bind(real) })
    })
    await vi.advanceTimersByTimeAsync(0)
    const bots = store.bots()!
    await bots.prepare!('bot-1')
    expect(calls).toEqual([{ session: 0, method: 'net.info' }, { session: 0, method: 'bots.chat.prepare' }])
    sessions[0]!.close('lost')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(store.view().link).toBe('open')
    expect(store.bots()).toBe(bots)
    await bots.prepare!('bot-1')
    expect(calls.slice(2)).toEqual([{ session: 1, method: 'net.info' }])
    store.dispose()
  })

  it('hears what a bot asks of voice chat at once, and answers a stop a screen can call when it closes', async () => {
    const { store, sessions } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const heard = vi.fn()
    const stop = store.bots()!.onVoiceAsk!('bot-1', heard)
    expect(sessions[0]!.bots.onVoiceAsk).toHaveBeenCalledWith('bot-1', heard)
    // React calls it as the clean-up when the chat closes: a promise here took the whole app down.
    stop()
    expect(sessions[0]!.bots.stopHearing).toHaveBeenCalledTimes(1)
    store.dispose()
  })

  it('keeps the same speech object: a recording and the options wait for the link, a choice fails at once', async () => {
    const { store, sessions } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const speech = store.speech()!
    sessions[0]!.close('lost')
    expect(store.speech()).toBe(speech)
    const choice = speech.choose('dictation', { source: 'local', modelId: 'm' }).catch((error: unknown) => error)
    expect(isLinkDown(await choice)).toBe(true)
    const recording = speech.startRecording('audio/webm', () => undefined)
    const options = speech.options('dictation')
    await vi.advanceTimersByTimeAsync(2_000)
    await expect(options).resolves.toMatchObject({ providers: [] })
    await expect(recording.finish()).resolves.toBe('Heard.')
    expect(sessions[0]!.speech.rpc).not.toHaveBeenCalled()
    expect(sessions[1]!.speech.rpc.mock.calls.map(([method]) => method)).toEqual(expect.arrayContaining(['speech.options', 'speech.listen']))
    store.dispose()
  })

  it('asks a recording call’s last question once the link is back, right before it goes, and sends nothing when it says no', async () => {
    const { store, sessions } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const rpc = store.speech()!.rpc!
    sessions[0]!.close('lost')
    const order: string[] = []
    const call = rpc('speech.upload', { upload: 'rec_x', at: 0, data: 'AA==' }, { beforeSend: () => { order.push(`asked:${sessions.length}`); throw new Error('Somebody else’s now.') } })
    call.catch(() => undefined)
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(call).rejects.toThrow('Somebody else’s now.')
    // Asked on the new link, not on the old one, and nothing went on either.
    expect(order).toEqual(['asked:2'])
    expect(sessions[0]!.speech.rpc).not.toHaveBeenCalledWith('speech.upload', expect.anything(), expect.anything())
    expect(sessions[1]!.speech.rpc).not.toHaveBeenCalledWith('speech.upload', expect.anything(), expect.anything())
    store.dispose()
  })

  it('ends a recording for good when the computer took sound of it and then removed this phone', async () => {
    const { store, sessions } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const speech = store.speech()!
    sessions[0]!.speech.rpc.mockImplementation(async (method: string, params: unknown) =>
      method === 'speech.upload' ? { ok: true, bytes: ((params as { at: number }).at) + 1 } : new Promise(() => undefined))
    const recording = speech.startRecording('audio/webm', () => undefined)
    recording.add(new Uint8Array(1))
    await vi.advanceTimersByTimeAsync(0)
    store.endAccess()
    recording.add(new Uint8Array(1))
    const finished = recording.finish()
    finished.catch(() => undefined)
    await vi.advanceTimersByTimeAsync(30_000)
    await expect(finished).rejects.toMatchObject({ stopped: true })
    store.dispose()
  })

  it('ends a recording for good when its first sound went out unanswered and the computer then removed this phone', async () => {
    const { store, sessions } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const speech = store.speech()!
    let cut!: (error: Error) => void
    sessions[0]!.speech.rpc.mockImplementation((method: string, params: unknown) => {
      // The first piece reaches the computer; its answer never comes, and the call ends when this phone is removed.
      if (method === 'speech.upload' && (params as { data?: string }).data) return new Promise((_, reject) => { cut = reject })
      return new Promise(() => undefined)
    })
    const recording = speech.startRecording('audio/webm', () => undefined)
    recording.add(new Uint8Array(1))
    await vi.advanceTimersByTimeAsync(0)
    store.endAccess()
    cut(new NetError('cancelled'))
    const finished = recording.finish()
    finished.catch(() => undefined)
    await vi.advanceTimersByTimeAsync(30_000)
    await expect(finished).rejects.toMatchObject({ stopped: true })
    store.dispose()
  })

  it('never sends a recording again once the computer removed this phone, though it gave it back to the same person before the next try', async () => {
    const { store, sessions } = setupOwned()
    store.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    const speech = store.speech()!
    let cut!: (error: Error) => void
    sessions[0]!.speech.rpc.mockImplementation((method: string, params: unknown) => {
      if (method === 'speech.upload' && (params as { data?: string }).data) return new Promise((_, reject) => { cut = reject })
      return new Promise(() => undefined)
    })
    const recording = speech.startRecording('audio/webm', () => undefined)
    recording.add(new Uint8Array(1))
    await vi.advanceTimersByTimeAsync(0)
    // Removed, the call under way lost, and given back to the owner before the recording tries again.
    store.endAccess()
    cut(new NetError('cancelled'))
    store.paired()
    const finished = recording.finish()
    finished.catch(() => undefined)
    await vi.advanceTimersByTimeAsync(30_000)
    await expect(finished).rejects.toMatchObject({ stopped: true })
    const resent = sessions.slice(1).flatMap((session) => session.speech.rpc.mock.calls).filter(([method, params]) => method === 'speech.upload' && (params as { data?: string }).data)
    expect(resent).toEqual([])
    store.dispose()
  })

  it('never sends a recording again on Retry once the computer removed this phone and gave it back meanwhile', async () => {
    const { store, sessions } = setupOwned()
    store.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    const speech = store.speech()!
    sessions[0]!.speech.rpc.mockImplementation(async (method: string, params: unknown) =>
      method === 'speech.upload' ? { ok: true, bytes: ((params as { at: number }).at) + 1 } : { ok: false, code: 'busy', error: 'Busy.' })
    const recording = speech.startRecording('audio/webm', () => undefined)
    recording.add(new Uint8Array(1))
    await expect(recording.finish()).rejects.toMatchObject({ code: 'busy' })
    store.endAccess()
    store.paired()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(store.view().link).toBe('open')
    // Retry: the same person again, after a removal.
    const again = recording.finish()
    again.catch(() => undefined)
    await vi.advanceTimersByTimeAsync(30_000)
    await expect(again).rejects.toMatchObject({ stopped: true })
    const resent = sessions.slice(1).flatMap((session) => session.speech.rpc.mock.calls).filter(([method, params]) => method === 'speech.upload' && (params as { data?: string }).data)
    expect(resent).toEqual([])
    store.dispose()
  })

  it('warms dictation only on the link whose options said it is safe: after a reconnect, not until they are read again', async () => {
    const { store, sessions } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const speech = store.speech()!
    const warms = (index: number) => sessions[index]!.speech.rpc.mock.calls.filter(([method]) => method === 'speech.warm').map(([, params]) => (params as { kind: string }).kind)
    // This computer's Mousse leaves a running recording alone when it warms dictation.
    sessions[0]!.speech.rpc.mockImplementation(async (method: string) =>
      method === 'speech.options' ? { ok: true, selection: null, providers: [], local: [], warmKeepsListening: true } : { ok: true })
    await speech.options('dictation')
    speech.warm!()
    await vi.advanceTimersByTimeAsync(0)
    expect(warms(0)).toEqual(['dictation', 'readAloud'])
    // It comes back on an older Mousse, which does not say so: what the old link said does not count on the new one.
    sessions[0]!.close('lost')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(store.view().link).toBe('open')
    speech.warm!()
    await vi.advanceTimersByTimeAsync(0)
    expect(warms(1)).toEqual(['readAloud'])
    await speech.options('dictation')
    speech.warm!()
    await vi.advanceTimersByTimeAsync(0)
    expect(warms(1)).toEqual(['readAloud', 'readAloud'])
    store.dispose()
  })

  it('marks voice chat recordings only on the link whose options said so: not after a reconnect to an older Mousse, nor after losing access', async () => {
    const { store, sessions } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const speech = store.speech()!
    const voiceOf = (index: number) => sessions[index]!.speech.rpc.mock.calls.filter(([method]) => method === 'speech.listen').map(([, params]) => (params as { voice?: boolean }).voice)
    const record = async () => {
      const recording = speech.startRecording('audio/webm', () => undefined, { voice: true })
      recording.add(new Uint8Array(1))
      await vi.advanceTimersByTimeAsync(0)
      await recording.finish()
    }
    const takes = (index: number) => sessions[index]!.speech.rpc.mockImplementation(async (method: string) =>
      method === 'speech.options' ? { ok: true, selection: null, providers: [], local: [], takesVoice: true } : method === 'speech.listen' ? { ok: true, text: 'Heard.' } : { ok: true, bytes: 1 })
    takes(0)
    await speech.options('dictation')
    await record()
    expect(voiceOf(0)).toEqual([true])
    // Back on an older Mousse, which does not say: nothing is marked, before or after its options are read.
    sessions[0]!.close('lost')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(store.view().link).toBe('open')
    await record()
    await speech.options('dictation')
    await record()
    expect(voiceOf(1)).toEqual([undefined, undefined])
    // That computer is updated and says so: marked again, until the computer removes this phone.
    takes(1)
    await speech.options('dictation')
    await record()
    expect(voiceOf(1)).toEqual([undefined, undefined, true])
    store.endAccess()
    store.paired()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(store.view().link).toBe('open')
    const after = sessions.length - 1
    takes(after)
    await record()
    // A new grant, a new link: not marked until its options are read there.
    expect(voiceOf(after)).toEqual([undefined])
    await speech.options('dictation')
    await record()
    expect(voiceOf(after)).toEqual([undefined, true])
    store.dispose()
  })

  it('does not trust options asked on one link and answered after a reconnect, nor a late answer from the old link', async () => {
    const { store, sessions } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const speech = store.speech()!
    let answerOld!: (value: unknown) => void
    sessions[0]!.speech.rpc.mockImplementation((method: string) =>
      method === 'speech.options' ? new Promise((resolve) => { answerOld = resolve }) : Promise.resolve({ ok: true }))
    const asked = speech.options('dictation')
    await vi.advanceTimersByTimeAsync(0)
    sessions[0]!.close('lost')
    await vi.advanceTimersByTimeAsync(1_000)
    // The old link's answer comes late and says safe: the link it came over is gone.
    answerOld({ ok: true, selection: null, providers: [], local: [], warmKeepsListening: true })
    await asked
    speech.warm!()
    await vi.advanceTimersByTimeAsync(0)
    const warmed = sessions[1]!.speech.rpc.mock.calls.filter(([method]) => method === 'speech.warm').map(([, params]) => (params as { kind: string }).kind)
    expect(warmed).toEqual(['readAloud'])
    expect(sessions[0]!.speech.rpc.mock.calls.filter(([method]) => method === 'speech.warm')).toEqual([])
    store.dispose()
  })

  it('does an action only on a link open now: while it reconnects, the action fails at once and is never replayed', async () => {
    const { store, sessions } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const bots = store.bots()!
    sessions[0]!.close('lost')
    const paused = bots.pause('bot-1').catch((error: unknown) => error)
    // A read receipt is a write too: it fails now and is never sent later through the new session.
    const receipt = bots.markRead('bot-1', 3).catch((error: unknown) => error)
    expect(isLinkDown(await receipt)).toBe(true)
    expect(isLinkDown(await paused)).toBe(true)
    expect((await paused as Error).message).toBe(NOT_CONNECTED)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(store.view().link).toBe('open')
    expect(sessions[1]!.bots.pause).not.toHaveBeenCalled()
    expect(sessions[1]!.bots.markRead).not.toHaveBeenCalled()
    // On an open link it goes at once.
    await bots.pause('bot-1')
    expect(sessions[1]!.bots.pause).toHaveBeenCalledWith('bot-1')
    store.dispose()
  })

  it('waits for the link to read the sandbox, but restarts it only on a link open now', async () => {
    const { store, sessions } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const bots = store.bots()!
    sessions[0]!.close('lost')
    const restart = bots.sandbox!('bot-1', true).catch((error: unknown) => error)
    const read = bots.sandbox!('bot-1')
    expect(isLinkDown(await restart)).toBe(true)
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(read).resolves.toEqual({})
    expect(sessions[1]!.bots.sandbox.mock.calls).toEqual([['bot-1']])
    store.dispose()
  })

  it('waits for the link to read a bot’s browser, as other bot reads do, but takes control only on a link open now', async () => {
    const { store, sessions } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const browsers = store.bots()!.browsers!
    expect(store.bots()!.browsers).toBe(browsers)
    sessions[0]!.close('lost')
    const offered = browsers.offered()
    const read = browsers.browser('bot-1')
    const hold = browsers.holdBrowser('bot-1', 'v1', { op: 'take', platform: 'other' }).catch((error: unknown) => error)
    expect(isLinkDown(await hold)).toBe(true)
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(offered).resolves.toBe(true)
    await expect(read).resolves.toMatchObject({ open: true })
    expect(sessions[0]!.bots.browsers.offered).not.toHaveBeenCalled()
    expect(sessions[1]!.bots.browsers.offered).toHaveBeenCalled()
    expect(sessions[1]!.bots.browsers.holdBrowser).not.toHaveBeenCalled()
    store.dispose()
  })

  it('reads a bot browser’s tab capability through the link, and changes a tab only on a link open now, never later', async () => {
    const { store, sessions } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const browsers = store.bots()!.browsers!
    sessions[0]!.close('lost')
    const capable = browsers.browserTabs!()
    const shown = browsers.tabBrowser!('bot-1', 'v1', { op: 'show', tabId: 't2' }).catch((error: unknown) => error)
    expect(isLinkDown(await shown)).toBe(true)
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(capable).resolves.toBe(true)
    expect(sessions[1]!.bots.browsers.tabBrowser).not.toHaveBeenCalled()
    await browsers.tabBrowser!('bot-1', 'v1', { op: 'close', tabId: 't2' })
    expect(sessions[1]!.bots.browsers.tabBrowser).toHaveBeenCalledWith('bot-1', 'v1', { op: 'close', tabId: 't2' })
    store.dispose()
  })

  it('reads a bot browser’s Resume route through the link, and resumes only on a link open now, never later', async () => {
    const { store, sessions } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const browsers = store.bots()!.browsers!
    sessions[0]!.close('lost')
    const route = browsers.browserResume!()
    const resumed = browsers.resumeBrowser!('bot-1', 'v1', 'h1', 'r1').catch((error: unknown) => error)
    expect(isLinkDown(await resumed)).toBe(true)
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(route).resolves.toBe(true)
    expect(sessions[1]!.bots.browsers.resumeBrowser).not.toHaveBeenCalled()
    store.dispose()
  })

  it('gives up a waiting call with a link-down error once the failure is real', async () => {
    let reachable = true
    const { store, sessions } = setup(() => reachable)
    await vi.advanceTimersByTimeAsync(0)
    const bots = store.bots()!
    reachable = false
    sessions[0]!.close('lost')
    const read = bots.chat('bot-1').catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(QUIET_RECONNECT_MS + 30_000)
    expect(isLinkDown(await read)).toBe(true)
    store.dispose()
  })

  it('rejects a waiting call on a disposed store, even while its view still says open', async () => {
    const { store } = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(store.view().link).toBe('open')
    store.dispose()
    await expect(store.whenOpen()).rejects.toSatisfy(isLinkDown)
  })

  it('comes back from the background without a banner, keeping the bots object', async () => {
    let reachable = true
    const { store, sessions, links, network } = setup(() => reachable)
    await vi.advanceTimersByTimeAsync(0)
    const bots = store.bots()
    // The app goes to the background; the link drops and the phone is away for two minutes.
    reachable = false
    sessions[0]!.close('lost')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(store.view().link).toBe('error')
    // Back in the app: the first attempt still fails while the path wakes up, then it connects. No new error shows.
    links.length = 0
    network.fire()
    await vi.advanceTimersByTimeAsync(0)
    expect(store.view().link).toBe('connecting')
    reachable = true
    await vi.advanceTimersByTimeAsync(1_000)
    expect(store.view().link).toBe('open')
    expect(links).not.toContain('error')
    expect(links).not.toContain('closed')
    expect(store.bots()).toBe(bots)
    store.dispose()
  })
})

describe('offline sends', () => {
  it('queues a message sent while the link is down and sends it once, in order, when it is back', async () => {
    const { store, sessions } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const bots = store.bots() as ComputerBots
    sessions[0]!.close('lost')
    const first = bots.send('bot-1', 'one', undefined, 'key-1')
    const second = bots.send('bot-1', 'two', undefined, 'key-2')
    expect(store.outbox.items().map((item) => [item.key, item.state])).toEqual([['key-1', 'waiting'], ['key-2', 'waiting']])
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(first).resolves.toMatchObject({ text: 'one' })
    await expect(second).resolves.toMatchObject({ text: 'two' })
    expect(sessions[1]!.sent).toEqual([{ botId: 'bot-1', text: 'one', key: 'key-1' }, { botId: 'bot-1', text: 'two', key: 'key-2' }])
    expect(store.outbox.items()).toEqual([])
    store.dispose()
  })

  it('keeps a message waiting while the computer is offline for hours, and sends it once when it is back', async () => {
    const peer: PeerConnectionState = {
      identity: 'node', name: 'Computer', generation: 'g1', state: 'connected', path: 'lan',
      reason: null, routes: [], appReady: true, deadline: null, candidate: null, companion: null,
    }
    const sessions: Session[] = []
    const publish = async (state: Partial<PeerConnectionState>) => {
      publishPeerStates(new Map([['node', { ...peer, ...state }]]), {
        open: async () => { const session = new Session(); sessions.push(session); return session as unknown as ComputerSession },
        retry: () => undefined,
      })
      await vi.advanceTimersByTimeAsync(0)
    }
    await publish({})
    const { store } = setup()
    try {
      await vi.advanceTimersByTimeAsync(0)
      const bots = store.bots() as ComputerBots
      const down = { generation: null, path: null, appReady: false }
      await publish({ ...down, state: 'connecting' })
      const first = bots.send('bot-1', 'one', undefined, 'key-1')
      // The engine gives up and dials again now and then, as for a laptop that sleeps.
      for (let turn = 0; turn < 60; turn++) {
        await publish({ ...down, state: 'offline' })
        await vi.advanceTimersByTimeAsync(2 * 60_000)
        await publish({ ...down, state: 'connecting' })
        await vi.advanceTimersByTimeAsync(2_000)
      }
      const second = bots.send('bot-1', 'two', undefined, 'key-2')
      expect(store.outbox.items().map((item) => [item.key, item.state])).toEqual([['key-1', 'waiting'], ['key-2', 'waiting']])
      await publish({ generation: 'g2' })
      await expect(first).resolves.toMatchObject({ text: 'one' })
      await expect(second).resolves.toMatchObject({ text: 'two' })
      expect(sessions.flatMap((session) => session.sent.map((sent) => sent.key))).toEqual(['key-1', 'key-2'])
      // One that refuses only the route says so, and a message waits for another route.
      await publish({ ...down, state: 'offline', reason: 'route_not_allowed' })
      expect(store.view()).toMatchObject({ link: 'closed', unreachable: true, error: 'It doesn’t allow this phone over this route.' })
      const held = bots.send('bot-1', 'held', undefined, 'key-held')
      expect(store.outbox.items().map((item) => [item.key, item.state])).toEqual([['key-held', 'waiting']])
      await publish({ generation: 'g3' })
      await expect(held).resolves.toMatchObject({ text: 'held' })
      // One that needs an update does not come back by itself: a message to it says so.
      await publish({ ...down, state: 'connecting' })
      const refused = bots.send('bot-1', 'three', undefined, 'key-3').catch((error: unknown) => error)
      await publish({ ...down, state: 'offline', reason: 'update_needed' })
      expect(isLinkDown(await refused)).toBe(true)
      expect(store.outbox.items().map((item) => [item.key, item.state])).toEqual([['key-3', 'failed']])
    } finally {
      store.dispose()
      publishPeerStates(undefined)
    }
  })

  it('keeps a file send’s names for its pending row', async () => {
    const { store, sessions } = setup()
    await vi.advanceTimersByTimeAsync(0)
    sessions[0]!.close('lost')
    const file = new File(['x'], 'plan.pdf', { type: 'application/pdf' })
    void (store.bots() as ComputerBots).send('bot-1', '', undefined, 'key-f', [file])
    expect(store.outbox.items()[0]!.meta).toMatchObject({ botId: 'bot-1', text: '', attachments: [{ name: 'plan.pdf', mime: 'application/pdf' }] })
    await vi.advanceTimersByTimeAsync(1_000)
    store.dispose()
  })

  it('drops what waits or failed for a computer that removed this phone', async () => {
    let removed = false
    const { store, sessions } = setup(() => true, (session) => {
      // The computer removed this phone meanwhile: the next session ends at once, saying so.
      if (removed) { session.current = 'closed'; session.reason = 'removed' }
    })
    await vi.advanceTimersByTimeAsync(0)
    const bots = store.bots() as ComputerBots
    removed = true
    sessions[0]!.close('lost')
    const waiting = bots.send('bot-1', 'one', undefined, 'key-1').catch((error: unknown) => error)
    expect(store.outbox.items()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(store.view().link).toBe('removed')
    expect(isLinkDown(await waiting)).toBe(true)
    expect(store.outbox.items()).toEqual([])
    expect(sessions[1]!.sent).toEqual([])
    store.dispose()
  })

  it('keeps a voice chat message spoken on every try, a retry after it failed too', async () => {
    const { store, sessions } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const bots = store.bots() as ComputerBots
    sessions[0]!.close('lost')
    await vi.advanceTimersByTimeAsync(1_000)
    sessions[1]!.sendFails.push(offline(), new Error('The computer said no.'))
    const sent = bots.send('bot-1', 'hello', undefined, 'key-s', [], { spoken: true }).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await sent).toBeInstanceOf(Error)
    expect(store.outbox.items().map((item) => [item.key, item.state])).toEqual([['key-s', 'failed']])
    await store.outbox.retry('bot.send', 'key-s')
    expect(sessions[1]!.bots.send.mock.calls.map((call) => call.slice(3))).toEqual([
      ['key-s', [], { spoken: true }],
      ['key-s', [], { spoken: true }],
      ['key-s', [], { spoken: true }],
    ])
    store.dispose()
  })

  it('tries a send cut off on its way again with the same key, and a send of the same key twice goes once', async () => {
    const { store, sessions } = setup()
    await vi.advanceTimersByTimeAsync(0)
    const bots = store.bots() as ComputerBots
    sessions[0]!.close('lost')
    await vi.advanceTimersByTimeAsync(1_000)
    sessions[1]!.sendFails.push(offline())
    const sent = bots.send('bot-1', 'hello', undefined, 'key-1')
    const again = bots.send('bot-1', 'hello', undefined, 'key-1')
    await vi.advanceTimersByTimeAsync(2_000)
    await expect(sent).resolves.toMatchObject({ text: 'hello' })
    await expect(again).resolves.toMatchObject({ text: 'hello' })
    expect(sessions[1]!.bots.send.mock.calls.map((call) => call[3])).toEqual(['key-1', 'key-1'])
    expect(sessions[1]!.sent).toHaveLength(1)
    store.dispose()
  })
})

describe('answers to approvals and questions', () => {
  it('keeps an answer going while the computer is out of reach, and sends it once, with one key, when it is back', async () => {
    let reachable = true
    const { store, sessions } = setup(() => reachable)
    await vi.advanceTimersByTimeAsync(0)
    reachable = false
    sessions[0]!.close('lost')
    const shown = store.answers.send({ threadId: 't1', requestId: 'r1', answers: { approval: 'approve' } })
    await vi.advanceTimersByTimeAsync(QUIET_RECONNECT_MS)
    // Its thread may close now: the answer belongs to the computer's store, not to the screen.
    await expect(shown).resolves.toEqual({ ok: false, reason: 'not_sent', retrying: true, delay: 'offline' })
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(store.answers.pending()).toBe(1)
    reachable = true
    await vi.advanceTimersByTimeAsync(60_000)
    const answered = sessions.flatMap((session) => session.answered)
    expect(answered).toHaveLength(1)
    expect(answered[0]).toMatchObject({ requestId: 'r1', key: expect.any(String) })
    expect(store.answers.pending()).toBe(0)
    expect(store.answers.snapshot()).toEqual({})
    store.dispose()
  })

  it('never dials the computer more often while an answer waits than the link would by itself', async () => {
    const dials = async (answering: boolean) => {
      let opens = 0
      let up = true
      const { store, sessions } = setup(() => { opens += 1; return up })
      await vi.advanceTimersByTimeAsync(0)
      up = false
      sessions[0]!.close('lost')
      if (answering) void store.answers.send({ threadId: 't1', requestId: 'r1', answers: { approval: 'approve' } })
      await vi.advanceTimersByTimeAsync(30 * 60_000)
      store.dispose()
      return opens
    }
    const alone = await dials(false)
    expect(await dials(true)).toBeLessThanOrEqual(alone + 1)
  })

  it('keeps reconnecting for an answer still being sent while no screen follows the link', async () => {
    let reachable = true
    const sessions: Session[] = []
    const store = new ComputerStore({
      nodeId: 'node',
      accountId: 'acct',
      cache: memoryListsCache(),
      drop: () => undefined,
      open: async () => {
        if (!reachable) throw offline()
        sessions.push(new Session())
        return sessions.at(-1)! as unknown as ComputerSession
      },
    })
    // A screen opened the link, then went (Settings opened), and the computer went away meanwhile.
    const leave = store.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    leave()
    reachable = false
    sessions[0]!.close('lost')
    void store.answers.send({ threadId: 't1', requestId: 'r1', answers: { approval: 'approve' } })
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    reachable = true
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(sessions.flatMap((session) => session.answered)).toHaveLength(1)
    expect(store.answers.pending()).toBe(0)
    store.dispose()
  })

  it('keeps reconnecting for a secret answer still being sent while no screen follows the link', async () => {
    let reachable = true
    const sessions: Session[] = []
    const store = new ComputerStore({
      nodeId: 'node',
      accountId: 'acct',
      cache: memoryListsCache(),
      drop: () => undefined,
      open: async () => {
        if (!reachable) throw offline()
        sessions.push(new Session())
        return sessions.at(-1)! as unknown as ComputerSession
      },
    })
    const leave = store.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    leave()
    reachable = false
    sessions[0]!.close('lost')
    void store.secrets.send({ threadId: 't1', requestId: 'r1', choice: { kind: 'value', value: 'dummy-value', keep: 'day' } })
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    reachable = true
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(sessions.flatMap((session) => session.secretAnswers)).toHaveLength(1)
    expect(store.secrets.pending()).toBe(0)
    store.dispose()
  })

  it('keeps reconnecting for a commit on its way while no screen follows the link, and asks with the same key', async () => {
    let reachable = true
    const sessions: Session[] = []
    const asked: Array<{ key: string; again?: boolean }> = []
    const store = new ComputerStore({
      nodeId: 'node',
      accountId: 'acct',
      cache: memoryListsCache(),
      drop: () => undefined,
      open: async () => {
        if (!reachable) throw offline()
        const session = new Session()
        const first = !sessions.length
        const git = {
          // The first link drops before the answer is there.
          commit: (_threadId: string, _plan: unknown, call: { key: string; again?: boolean }) => {
            asked.push(call)
            return first ? new Promise<void>((_, reject) => { session.onStateChange(() => reject(offline())) }) : Promise.resolve()
          },
        }
        sessions.push(Object.assign(session, { git }))
        return session as unknown as ComputerSession
      },
    })
    const leave = store.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    const run = store.commits.start('t1', { branch: 'b', message: 'Back off', selection: { mode: 'all' }, shown: '', steps: ['commit'] })
    await vi.advanceTimersByTimeAsync(0)
    leave()
    reachable = false
    sessions[0]!.close('lost')
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    expect(store.commits.of('t1')).toMatchObject({ state: 'running' })
    reachable = true
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(await run).toMatchObject({ state: 'done' })
    expect(asked).toEqual([{ key: asked[0]!.key }, { key: asked[0]!.key, again: true }])
    store.dispose()
  })

  it('makes no dial kept only for an answer once that answer is gone', async () => {
    let opens = 0
    const sessions: Session[] = []
    const store = new ComputerStore({
      nodeId: 'node',
      accountId: 'acct',
      cache: memoryListsCache(),
      drop: () => undefined,
      open: async () => {
        opens += 1
        if (opens > 1) throw offline()
        sessions.push(new Session())
        return sessions.at(-1)! as unknown as ComputerSession
      },
    })
    const leave = store.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    leave()
    sessions[0]!.close('lost')
    void store.answers.send({ threadId: 't1', requestId: 'r1', answers: { approval: 'approve' } })
    await vi.advanceTimersByTimeAsync(QUIET_RECONNECT_MS + 5_000)
    // The person dismisses it: the reconnect waiting for it is not made.
    store.answers.cancel('r1')
    const before = opens
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(opens).toBe(before)
    store.dispose()
  })

  it('stops an answer still being sent when the computer removes this phone', async () => {
    const { store, sessions } = setup(() => false)
    await vi.advanceTimersByTimeAsync(0)
    void store.answers.send({ threadId: 't1', requestId: 'r1', answers: { approval: 'approve' } })
    store.dispose()
    expect(store.answers.pending()).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sessions.flatMap((session) => session.answered)).toEqual([])
  })
})
