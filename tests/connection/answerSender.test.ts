import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AnswerSender, answerDelay, ANSWER_BACKGROUND_EVERY_MS, ANSWER_KEEP_TRYING_MS, ANSWER_QUIET_MS } from '../../src/connection/answerSender'
import { LinkDownError, type QuestionAnswerOutcome } from '../../src/connection/types'
import { NetError } from '../../src/net/errors'

const answer = { threadId: 't1', requestId: 'r1', answers: { approval: 'approve' } }

/** A sender whose tries answer from `script` in turn (an error is thrown), the last one again once it runs out. */
function senderWith(script: Array<QuestionAnswerOutcome | Error>) {
  const keys: string[] = []
  let key = 0
  const sender = new AnswerSender({
    attempt: async (_answer, sent) => {
      keys.push(sent)
      const next = script[Math.min(keys.length - 1, script.length - 1)]!
      if (next instanceof Error) throw next
      return next
    },
    newKey: () => `key-${++key}`,
  })
  return { sender, keys }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('sending an answer', () => {
  it('tries again quietly while the computer is busy or offline, with one key, until it is taken', async () => {
    const { sender, keys } = senderWith([new NetError('rate_limited'), new LinkDownError(), new NetError('outcome_uncertain'), { ok: true }])
    const outcome = sender.send(answer)
    expect(sender.snapshot()).toEqual({ r1: { sending: true } })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await outcome).toEqual({ ok: true })
    expect(keys).toEqual(['key-1', 'key-1', 'key-1', 'key-1'])
    // Taken: the card has nothing more to say, and nothing is still being sent.
    expect(sender.snapshot()).toEqual({})
    expect(sender.pending()).toBe(0)
  })

  it('says "not sent yet" calmly after 45 s, then sends every 15 s in the background for up to 30 minutes', async () => {
    const { sender, keys } = senderWith([new LinkDownError()])
    const outcome = sender.send(answer)
    await vi.advanceTimersByTimeAsync(ANSWER_QUIET_MS)
    expect(await outcome).toEqual({ ok: false, reason: 'not_sent', retrying: true, delay: 'offline' })
    expect(sender.snapshot().r1).toEqual({ sending: false, outcome: { ok: false, reason: 'not_sent', retrying: true, delay: 'offline' } })
    const quick = keys.length
    await vi.advanceTimersByTimeAsync(ANSWER_BACKGROUND_EVERY_MS * 2)
    expect(keys.length - quick).toBe(2)
    await vi.advanceTimersByTimeAsync(ANSWER_KEEP_TRYING_MS)
    // Given up: the card says so, in red, and a tap starts again.
    expect(sender.snapshot().r1?.outcome).toEqual({ ok: false, reason: 'not_sent', delay: 'offline' })
    expect(sender.pending()).toBe(0)
    expect(new Set(keys)).toEqual(new Set(['key-1']))
  })

  it('tries at once when the same answer is tapped again, and waits on it again', async () => {
    const { sender, keys } = senderWith([new NetError('peer_offline')])
    void sender.send(answer)
    await vi.advanceTimersByTimeAsync(ANSWER_QUIET_MS + 1_000)
    const before = keys.length
    void sender.send({ ...answer, answers: { approval: 'approve' } })
    expect(sender.snapshot().r1).toEqual({ sending: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(keys.length).toBe(before + 1)
    expect(keys.at(-1)).toBe('key-1')
  })

  it('sends a different answer with its own key, and the first stops', async () => {
    const { sender, keys } = senderWith([new NetError('peer_offline'), new NetError('peer_offline'), { ok: true }])
    void sender.send(answer)
    await vi.advanceTimersByTimeAsync(ANSWER_QUIET_MS)
    const next = sender.send({ ...answer, answers: { approval: 'reject' } })
    await vi.advanceTimersByTimeAsync(ANSWER_BACKGROUND_EVERY_MS)
    expect(await next).toEqual({ ok: true })
    expect(keys.at(-1)).toBe('key-2')
    const firstTries = keys.filter((key) => key === 'key-1').length
    await vi.advanceTimersByTimeAsync(ANSWER_BACKGROUND_EVERY_MS * 4)
    expect(keys.filter((key) => key === 'key-1').length).toBe(firstTries)
  })

  it('ends at once on a refusal that is not about reaching the computer', async () => {
    const { sender, keys } = senderWith([new NetError('bad_request', 'The answer is not one of the options.')])
    const outcome = await sender.send(answer)
    expect(outcome).toEqual({ ok: false, reason: 'failed', message: 'The answer is not one of the options.' })
    expect(keys).toHaveLength(1)
    expect(sender.snapshot().r1).toEqual({ sending: false, outcome })
  })

  it('tells an older computer’s refusal to answer on the computer', async () => {
    const { sender } = senderWith([new NetError('unknown_method')])
    expect(await sender.send(answer)).toEqual({ ok: false, reason: 'failed', message: 'This computer does not take answers from the phone yet.', answerOnComputer: true })
  })

  it('passes on what the computer said of a request that no longer waits', async () => {
    const already: QuestionAnswerOutcome = { ok: false, reason: 'already_answered', decision: 'allow', answeredBy: { kind: 'user', via: 'gui' } }
    expect(await senderWith([already]).sender.send(answer)).toEqual(already)
    // A bare refusal means it no longer waits there.
    expect(await senderWith([{ ok: false }]).sender.send(answer)).toEqual({ ok: false, reason: 'expired' })
  })

  it('stops when the request is dismissed, or a message goes to its thread', async () => {
    const { sender, keys } = senderWith([new NetError('peer_offline')])
    const dismissed = sender.send(answer)
    void sender.send({ threadId: 't2', requestId: 'r2', answers: { pick: 'a' } })
    await vi.advanceTimersByTimeAsync(2_000)
    sender.cancel('r1')
    expect(await dismissed).toEqual({ ok: false, reason: 'not_sent', message: 'This answer was replaced or withdrawn.' })
    sender.cancelThread('t2')
    expect(sender.snapshot()).toEqual({})
    const tries = keys.length
    await vi.advanceTimersByTimeAsync(ANSWER_KEEP_TRYING_MS)
    expect(keys.length).toBe(tries)
    expect(sender.pending()).toBe(0)
  })
})

describe('what a try is told', () => {
  it('lets only a try the person waits on wake the link: the first, and one a second tap asks for', async () => {
    const urgent: boolean[] = []
    const sender = new AnswerSender({ attempt: async (_answer, _key, attempt) => { urgent.push(attempt.urgent); throw new LinkDownError() } })
    void sender.send(answer)
    await vi.advanceTimersByTimeAsync(ANSWER_QUIET_MS + ANSWER_BACKGROUND_EVERY_MS * 2)
    expect(urgent[0]).toBe(true)
    expect(urgent.slice(1).every((value) => !value)).toBe(true)
    const before = urgent.length
    void sender.send(answer)
    await vi.advanceTimersByTimeAsync(0)
    expect(urgent.slice(before)).toEqual([true])
    sender.cancelAll()
  })

  it('sends nothing for an answer dismissed or replaced while its try waited for the link', async () => {
    const sent: string[] = []
    const waiting: Array<() => void> = []
    /** The link comes back: every try waiting for it goes on. */
    const linkBack = () => { for (const resume of waiting.splice(0)) resume() }
    const sender = new AnswerSender({
      attempt: async (tried, _key, attempt) => {
        // Waits for the link, as the store's tries do, then checks the answer is still wanted before sending it.
        await new Promise<void>((resolve) => { waiting.push(resolve) })
        if (!attempt.wanted()) throw new Error('withdrawn')
        sent.push(String(tried.answers.approval))
        return { ok: true }
      },
    })
    const first = sender.send(answer)
    await vi.advanceTimersByTimeAsync(0)
    const second = sender.send({ ...answer, answers: { approval: 'reject' } })
    await vi.advanceTimersByTimeAsync(0)
    linkBack()
    expect(await first).toEqual({ ok: false, reason: 'not_sent', message: 'This answer was replaced or withdrawn.' })
    expect(await second).toEqual({ ok: true })
    expect(sent).toEqual(['reject'])

    const dismissed = sender.send({ ...answer, requestId: 'r2' })
    await vi.advanceTimersByTimeAsync(0)
    sender.cancel('r2')
    linkBack()
    expect(await dismissed).toEqual({ ok: false, reason: 'not_sent', message: 'This answer was replaced or withdrawn.' })
    expect(sent).toEqual(['reject'])
  })

  it('aborts the signal of a try in flight when its answer is withdrawn, and only then', async () => {
    const signals: AbortSignal[] = []
    const sender = new AnswerSender({ attempt: (_answer, _key, attempt) => { signals.push(attempt.signal); return new Promise(() => undefined) } })
    void sender.send(answer)
    void sender.send({ ...answer, requestId: 'r2', threadId: 't2' })
    await vi.advanceTimersByTimeAsync(0)
    sender.cancel('r1')
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false])
    sender.cancelThread('t2')
    expect(signals[1]!.aborted).toBe(true)
  })

  it('aborts the signal of a try still waiting when the time to keep trying is over', async () => {
    let signal: AbortSignal | undefined
    const sender = new AnswerSender({
      attempt: (_answer, _key, attempt) => {
        signal = attempt.signal
        // Waits for a path that comes back only after the limit, and stops when told to.
        return new Promise((_resolve, reject) => attempt.signal.addEventListener('abort', () => reject(new NetError('cancelled'))))
      },
    })
    const outcome = sender.send(answer)
    await vi.advanceTimersByTimeAsync(ANSWER_KEEP_TRYING_MS)
    expect(signal?.aborted).toBe(true)
    expect(await outcome).toEqual({ ok: false, reason: 'not_sent', retrying: true, delay: 'slow' })
    expect(sender.snapshot().r1?.outcome).toEqual({ ok: false, reason: 'not_sent', delay: 'slow' })
    expect(sender.pending()).toBe(0)
  })

  it('updates why it has not gone yet: offline, then busy once the computer is back but full', async () => {
    let busy = false
    const sender = new AnswerSender({ attempt: async () => { throw busy ? new NetError('rate_limited') : new LinkDownError() } })
    void sender.send(answer)
    await vi.advanceTimersByTimeAsync(ANSWER_QUIET_MS)
    expect(sender.snapshot().r1?.outcome?.delay).toBe('offline')
    busy = true
    await vi.advanceTimersByTimeAsync(ANSWER_BACKGROUND_EVERY_MS)
    expect(sender.snapshot().r1).toEqual({ sending: false, outcome: { ok: false, reason: 'not_sent', retrying: true, delay: 'busy' } })
    sender.cancelAll()
  })
})

describe('when it ends and what it is told', () => {
  it('tells listeners of an answer that ended in the background, after its tap was told "not sent yet"', async () => {
    const back = Date.now() + ANSWER_QUIET_MS + 10_000
    const sender = new AnswerSender({
      attempt: async () => {
        if (Date.now() < back) throw new LinkDownError()
        return { ok: false, reason: 'already_answered', decision: 'allow', answeredBy: { kind: 'user', via: 'gui' } }
      },
    })
    const settled: Array<{ told: boolean; reason?: string }> = []
    sender.onSettled(({ outcome, told }) => settled.push({ told, reason: outcome.reason }))
    void sender.send(answer)
    await vi.advanceTimersByTimeAsync(ANSWER_QUIET_MS + ANSWER_BACKGROUND_EVERY_MS * 4)
    expect(settled).toEqual([{ told: false, reason: 'already_answered' }])
  })

  it('tries at once after a try that failed while a second tap waited on it', async () => {
    const started: number[] = []
    let fail: (error: unknown) => void = () => undefined
    const sender = new AnswerSender({ attempt: () => { started.push(Date.now()); return new Promise((_resolve, reject) => { fail = reject }) } })
    void sender.send(answer)
    await vi.advanceTimersByTimeAsync(ANSWER_QUIET_MS + 1_000)
    expect(started).toHaveLength(1)
    void sender.send(answer)
    fail(new LinkDownError())
    await vi.advanceTimersByTimeAsync(0)
    expect(started).toHaveLength(2)
    sender.cancelAll()
  })

  it('sends nothing once the time to keep trying is over, even after the phone slept through it', async () => {
    const { sender, keys } = senderWith([new LinkDownError()])
    void sender.send(answer)
    await vi.advanceTimersByTimeAsync(ANSWER_QUIET_MS + 1_000)
    const tries = keys.length
    // Asleep: no timer ran, and the clock moved on two hours.
    vi.setSystemTime(Date.now() + 2 * 60 * 60_000)
    await vi.advanceTimersByTimeAsync(ANSWER_BACKGROUND_EVERY_MS)
    expect(keys).toHaveLength(tries)
    expect(sender.snapshot().r1?.outcome).toEqual({ ok: false, reason: 'not_sent', delay: 'offline' })
    expect(sender.pending()).toBe(0)
  })

  it('does not send a try that waited for the link past the time to keep trying', async () => {
    const sent: string[] = []
    let linkBack: () => void = () => undefined
    const sender = new AnswerSender({
      attempt: async (tried, _key, attempt) => {
        await new Promise<void>((resolve) => { linkBack = resolve })
        if (!attempt.wanted()) throw new Error('no longer wanted')
        sent.push(tried.requestId)
        return { ok: true }
      },
    })
    const outcome = sender.send(answer)
    vi.setSystemTime(Date.now() + ANSWER_KEEP_TRYING_MS + 1_000)
    linkBack()
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toEqual([])
    expect(await outcome).toEqual({ ok: false, reason: 'not_sent', delay: 'slow' })
  })
})

describe('answerDelay', () => {
  it('tells busy, offline and slow apart from a refusal', () => {
    expect(answerDelay(new NetError('rate_limited'))).toBe('busy')
    expect(answerDelay(new LinkDownError())).toBe('offline')
    expect(answerDelay(new NetError('peer_offline'))).toBe('offline')
    expect(answerDelay(new NetError('deadline_exceeded'))).toBe('slow')
    expect(answerDelay(new NetError('outcome_uncertain'))).toBe('slow')
    expect(answerDelay(new NetError('forbidden'))).toBeUndefined()
    expect(answerDelay(new Error('Refused'))).toBeUndefined()
  })
})
