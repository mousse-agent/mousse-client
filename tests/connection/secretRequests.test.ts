// The secret answer sender's timing and the list parser.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NetError } from '../../src/net/errors'
import { SecretAnswerSender, parseSecretRequest, type SecretAnswer } from '../../src/connection/secretRequests'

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
    expect(last.at(-1)?.id).toBe('sq-c1')
  })
})
