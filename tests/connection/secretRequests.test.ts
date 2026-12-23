// The secret answer sender's timing and the list parser.
import { VIEW_LIVE } from '../../src/connection/liveViews'
import type { LiveChange } from '../../src/net/live'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NetError } from '../../src/net/errors'
import { SecretAnswerSender, SessionSecretRequests, parseSecretRequest, type SecretAnswer } from '../../src/connection/secretRequests'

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

describe('secrets.keepPasted', () => {
  it('reads whether the computer offers it, and sends the thread, value and keep under one key without a request id', async () => {
    const calls: Array<{ method: string; params: Record<string, unknown>; options?: unknown }> = []
    const rpc = vi.fn(async (method: string, params: Record<string, unknown>, options?: unknown) => {
      calls.push({ method, params, options })
      if (method === 'net.info') return { remote: ['secrets.keepPasted'] }
      return { ok: true, name: 'OPENAI_API_KEY' }
    })
    const api = new SessionSecretRequests(rpc as never)
    expect(await api.support()).toEqual({ offered: false, useSaved: false, keepPasted: true })
    const reply = await api.send({ threadId: 't1', requestId: 'pasted:x', choice: { kind: 'pasted', value: 'sk-test-value', keep: 'day' } }, { key: 'rpc_k1', sentBefore: false })
    expect(reply).toEqual({ ok: true, name: 'OPENAI_API_KEY' })
    expect(calls[1]).toMatchObject({ method: 'secrets.keepPasted', params: { threadId: 't1', value: 'sk-test-value', keep: 'day' }, options: { id: 'rpc_k1', idem: 'rpc_k1', replay: false } })
    expect(calls[1]!.params).not.toHaveProperty('requestId')
  })
})

it('sends a bot pasted key with its bot id and no thread', async () => {
  const rpc = vi.fn(async () => ({ ok: true, name: 'RESEND_API_KEY' }))
  const api = new SessionSecretRequests(rpc as never)
  await api.send({ threadId: '', requestId: 'pasted:y', choice: { kind: 'pasted', value: 're_x', keep: 'day', botId: 'bot-1' } }, { key: 'rpc_k2', sentBefore: false })
  expect(rpc).toHaveBeenCalledWith('secrets.keepPasted', { botId: 'bot-1', value: 're_x', keep: 'day' }, expect.anything())
})

describe('keepDurationText', () => {
  it('says a keep time in plain words', async () => {
    const { keepDurationText, SECRET_DAY_MS } = await import('../../src/connection/secretRequests')
    expect(keepDurationText(SECRET_DAY_MS)).toBe('24 hours')
    expect(keepDurationText(3_600_000)).toBe('1 hour')
    expect(keepDurationText(7 * SECRET_DAY_MS)).toBe('7 days')
  })
})
