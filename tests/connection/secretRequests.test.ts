// The secret answer sender's timing and the list parser.
import { RealComputerSession } from '../../src/connection/computerSession'
import { LiveViews, VIEW_LIVE } from '../../src/connection/liveViews'
import type { LiveChange } from '../../src/net/live'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NetError } from '../../src/net/errors'
import { SecretAnswerSender, SessionSecretRequests, botSecretPlace, parseSecretRequest, type SecretAnswer } from '../../src/connection/secretRequests'

const ANSWER: SecretAnswer = { threadId: 't1', requestId: 'r1', choice: { kind: 'value', value: 'dummy-value', keep: 'day' } }

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('SecretAnswerSender', () => {
  it('says it is offline when the quiet window ends, even before any try failed', async () => {
    // The first try is still waiting for the link (it never settles) when the 45 s are over.
    const sender = new SecretAnswerSender({ attempt: () => new Promise(() => undefined), quietMs: 45_000, delayNow: () => 'offline' })
    void sender.send(ANSWER)
    expect(sender.snapshot().r1).toEqual({ sending: true })
    await vi.advanceTimersByTimeAsync(45_000)
    expect(sender.snapshot().r1).toEqual({ sending: true, delay: 'offline' })
  })

  it('ends as uncertain when the time runs out after a try was sent', async () => {
    const sender = new SecretAnswerSender({
      windowMs: 60_000,
      attempt: (_answer, attempt) => {
        attempt.onSent?.()
        return new Promise((_resolve, reject) => attempt.signal?.addEventListener('abort', () => reject(new NetError('cancelled'))))
      },
    })
    const outcome = sender.send(ANSWER)
    await vi.advanceTimersByTimeAsync(61_000)
    expect(await outcome).toEqual({ ok: false, reason: 'uncertain' })
  })

  it('ends as not sent when the time runs out before anything was sent', async () => {
    const sender = new SecretAnswerSender({
      windowMs: 60_000,
      attempt: (_answer, attempt) => new Promise((_resolve, reject) => attempt.signal?.addEventListener('abort', () => reject(new NetError('cancelled')))),
    })
    const outcome = sender.send(ANSWER)
    await vi.advanceTimersByTimeAsync(61_000)
    expect(await outcome).toMatchObject({ ok: false, reason: 'not_sent' })
  })
})

describe('parseSecretRequest', () => {
  it('keeps a request whose agent stopped waiting, marked detached', () => {
    expect(parseSecretRequest({ requestId: 'r1', name: 'KEY', label: 'Key', detached: true }, 't1')).toMatchObject({ requestId: 'r1', detached: true })
  })
})

describe('the secret demo thread', () => {
  it('keeps its request waiting until it is answered', async () => {
    vi.useRealTimers()
    const { createFakeConnection } = await import('../../src/ui/dev/fakeConnection')
    const connection = createFakeConnection({ signedIn: true, latencyMs: 0 })
    const session = await connection.openComputer('node-studio')
    let last: Array<{ id: string; status?: string }> = []
    session.openThread('t-secret', (items) => { last = items })
    await new Promise((resolve) => setTimeout(resolve, 1500))
    expect(last.find((item) => item.id === 'sq-c1')?.status).toBe('streaming')
    expect(last.at(-1)?.id).toBe('sq-c2')
  })
})

describe('the secret demo thread, answered', () => {
  it('sends a message queued while the request waited', async () => {
    vi.useRealTimers()
    const { createFakeConnection } = await import('../../src/ui/dev/fakeConnection')
    const connection = createFakeConnection({ signedIn: true, latencyMs: 0 })
    const session = await connection.openComputer('node-studio') as unknown as { enqueue(t: string, x: string): Promise<string>; sent: Array<{ kind: string; text: string }>; secretRequests: { send(a: SecretAnswer, t: { key: string; sentBefore: boolean }): Promise<unknown> } }
    await session.enqueue('t-secret', 'Then deploy it.')
    await session.secretRequests.send({ threadId: 't-secret', requestId: 'sr-demo-1', choice: { kind: 'decline' } }, { key: 'k1', sentBefore: false })
    await session.secretRequests.send({ threadId: 't-secret', requestId: 'sr-demo-2', choice: { kind: 'decline' } }, { key: 'k2', sentBefore: false })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(session.sent.some((entry) => entry.kind === 'send' && entry.text === 'Then deploy it.')).toBe(true)
  })
})

describe('SessionSecretRequests.watch', () => {
  it('follows only the secrets.requests.changed notice of its thread', async () => {
    const { SessionSecretRequests } = await import('../../src/connection/secretRequests')
    let note: ((change: LiveChange) => void) | undefined
    const watched: string[] = []
    const api = new SessionSecretRequests(async () => ({}), undefined, (threadId, listener) => { watched.push(threadId); note = listener; return () => { note = undefined } })
    const seen = vi.fn()
    const stop = api.watch('t1', seen)
    note!({ type: 'questions.updated', data: {} })
    note!({ type: 'something.new', data: {} })
    note!({ type: 'secrets.requests.changed', data: {} })
    expect(watched).toEqual(['t1'])
    expect(seen).toHaveBeenCalledTimes(1)
    // The view caught up after a gap: a change told of meanwhile was missed, so they are read again.
    note!({ type: VIEW_LIVE, data: undefined })
    expect(seen).toHaveBeenCalledTimes(2)
    stop()
    expect(note).toBeUndefined()
  })
})

describe('the answer key', () => {
  it('is a wire rpc id, since it is also the call id', async () => {
    const keys: string[] = []
    const sender = new SecretAnswerSender({ attempt: async (_answer, attempt) => { keys.push(attempt.key); return { ok: true } } })
    await sender.send(ANSWER)
    expect(keys[0]).toMatch(/^rpc_[0-9a-hjkmnp-tv-z]{26}$/)
  })
})

describe('sharing a pasted key with a thread', () => {
  const REMOTE = ['secrets.requests.list', 'secrets.requests.answer', 'secrets.requests.decline', 'secrets.keepPasted']
  it.each([
    ['offers it to a phone that works on threads', { 'secrets.share': 1 }, { work: true }, true],
    ['tries where the computer does not say what the phone may do', { 'secrets.share': 1 }, undefined, true],
    ['not to a phone that only views threads', { 'secrets.share': 1 }, { work: false }, false],
    ['not from a computer without the call', {}, { work: true }, false],
  ])('%s', async (_, routed, access, share) => {
    const api = new SessionSecretRequests(async (method) => {
      if (method === 'net.info') return { remote: REMOTE, routed }
      if (access) return access
      throw new NetError('forbidden')
    })
    expect(await api.support('t1')).toMatchObject({ offered: true, share })
  })

  it('asks again once what the phone may do there changed', async () => {
    let work = false
    const api = new SessionSecretRequests(async (method) => (method === 'net.info' ? { remote: REMOTE, routed: { 'secrets.share': 1 } } : { work }))
    expect(await api.support('t1')).toMatchObject({ share: false })
    work = true
    api.invalidateAccess()
    expect(await api.support('t1')).toMatchObject({ share: true })
  })
})

describe('keepDurationText', () => {
  it('says a keep time in plain words', async () => {
    const { keepDurationText, SECRET_DAY_MS } = await import('../../src/connection/secretRequests')
    expect(keepDurationText(SECRET_DAY_MS)).toBe('24 hours')
    expect(keepDurationText(3_600_000)).toBe('1 hour')
    expect(keepDurationText(7 * SECRET_DAY_MS)).toBe('7 days')
  })
})

// A bot's requests go by the bot, whatever thread the computer files them under, and its chat's live view tells of them.
describe('the secrets a bot asks for', () => {
  const request = { requestId: 'r1', threadId: 'home-thread', label: 'Weather API key', reason: '', name: 'WEATHER_API_KEY', savedExists: false }

  it('are listed and answered by the bot', async () => {
    const rpc = vi.fn(async (method: string) => (method.endsWith('secrets.requests.list') ? { requests: [request] } : { ok: true, name: 'WEATHER_API_KEY' }))
    const api = new SessionSecretRequests(rpc as never)
    const place = botSecretPlace('bot-1')
    const [listed] = await api.list(place)
    expect(listed).toMatchObject({ requestId: 'r1', threadId: place })
    for (const choice of [{ kind: 'value', value: 'made-up-key', keep: 'day' }, { kind: 'use_saved' }, { kind: 'decline' }] as const)
      await api.send({ threadId: listed!.threadId, requestId: 'r1', choice }, { key: 'rpc_k', sentBefore: false })
    expect(rpc.mock.calls.map(([method, params]: unknown[]) => [method, params])).toEqual([
      ['bots.secrets.requests.list', { botId: 'bot-1', window: 'person' }],
      ['bots.secrets.requests.answer', { botId: 'bot-1', window: 'person', requestId: 'r1', value: 'made-up-key', keep: 'day' }],
      ['bots.secrets.requests.useSaved', { botId: 'bot-1', window: 'person', requestId: 'r1' }],
      ['bots.secrets.requests.decline', { botId: 'bot-1', window: 'person', requestId: 'r1' }],
    ])
    // A thread's list still drops another thread's request.
    expect(await api.list('t1')).toEqual([])
  })

  it('are offered by a computer that lists the bot calls, whatever it lists for threads', async () => {
    const at = (info: unknown) => new SessionSecretRequests(async () => info)
    expect(await at({ remote: [], bots: { 'bots.secrets.requests.list': 1 } }).support(botSecretPlace('bot-1'))).toEqual({ offered: true, useSaved: true })
    expect(await at({ remote: ['secrets.requests.list', 'secrets.requests.answer', 'secrets.requests.decline'], bots: {} }).support(botSecretPlace('bot-1'))).toEqual({ offered: false, useSaved: false })
  })

  it("are heard on the bot's own live view, and the stop is a function", () => {
    const views = new LiveViews()
    const stop = vi.fn()
    const hear = vi.spyOn(views, 'hear').mockReturnValue(stop)
    const session = new RealComputerSession({ nodeId: 'n', leaf: { rpc: vi.fn(), onStateChange: () => () => undefined, onClose: () => () => undefined } as never, views })
    session.secretRequests.watch(botSecretPlace('bot-1'), () => undefined)()
    session.secretRequests.watch('t1', () => undefined)
    expect(hear.mock.calls.map(([subject]) => subject)).toEqual([{ kind: 'bot', botId: 'bot-1' }, { kind: 'thread', threadId: 't1' }])
    expect(stop).toHaveBeenCalledTimes(1)
  })
})
