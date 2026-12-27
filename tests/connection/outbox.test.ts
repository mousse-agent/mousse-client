import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isTakenBack, Outbox } from '../../src/connection/outbox'
import { LinkDownError, unreachable } from '../../src/connection/types'
import { reportUpload, resetUploads } from '../../src/connection/uploadProgress'
import { NetError } from '../../src/net/errors'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); resetUploads() })

/** How a promise stands now, without waiting for it. */
function watch<T>(promise: Promise<T>) {
  const state: { settled: boolean; value?: T; error?: unknown } = { settled: false }
  promise.then((value) => { state.settled = true; state.value = value }, (error: unknown) => { state.settled = true; state.error = error })
  return state
}

/** A gate the test opens and fails by hand. */
function gate() {
  let open = false
  let waiting: Array<{ resolve(): void; reject(error: Error): void }> = []
  const asked: boolean[] = []
  return {
    asked,
    whenOpen: (retry: boolean) => { asked.push(retry); return open ? Promise.resolve() : new Promise<void>((resolve, reject) => { waiting.push({ resolve, reject }) }) },
    open() { open = true; for (const waiter of waiting) waiter.resolve(); waiting = [] },
    close() { open = false },
    fail() { for (const waiter of waiting) waiter.reject(new LinkDownError()); waiting = [] },
  }
}

describe('outbox', () => {
  it('waits for the link and sends in the order queued', async () => {
    const link = gate()
    const outbox = new Outbox(link)
    const order: string[] = []
    const a = outbox.enqueue('send', 'a', {}, async (key) => { order.push(key); return key })
    const b = outbox.enqueue('send', 'b', {}, async (key) => { order.push(key); return key })
    await vi.advanceTimersByTimeAsync(0)
    expect(order).toEqual([])
    expect(outbox.items().map((item) => item.state)).toEqual(['waiting', 'waiting'])
    link.open()
    await expect(a).resolves.toBe('a')
    await expect(b).resolves.toBe('b')
    expect(order).toEqual(['a', 'b'])
  })

  it('starts the quiet window again after a long attempt, so a long upload that drops goes on with the same key', async () => {
    const link = gate()
    link.open()
    const outbox = new Outbox(link, { giveUpAfterMs: 60_000, longAttemptMs: 5_000 })
    const keys: string[] = []
    const sent = outbox.enqueue('bot.send', 'k1', { files: [{}] }, async (key) => {
      keys.push(key)
      // The first attempt uploads for two minutes, its bytes going up, then the link drops.
      if (keys.length === 1) {
        reportUpload(key, 0, 10_000)
        for (let minute = 1; minute <= 2; minute++) {
          await new Promise((resolve) => setTimeout(resolve, 60_000))
          reportUpload(key, minute * 1_000, 10_000)
        }
        throw unreachable(new Error('dropped'))
      }
      return 'ok'
    })
    await vi.advanceTimersByTimeAsync(121_000)
    await expect(sent).resolves.toBe('ok')
    expect(keys).toEqual(['k1', 'k1'])
  })

  it('goes on with a long upload whose call ran out of time while its bytes went up', async () => {
    const link = gate()
    link.open()
    const outbox = new Outbox(link, { giveUpAfterMs: 60_000, longAttemptMs: 5_000 })
    const keys: string[] = []
    const sent = outbox.enqueue('bot.send', 'k1', { files: [{}] }, async (key) => {
      keys.push(key)
      if (keys.length === 1) {
        // Two minutes of bytes going up, then the computer stops answering until the call's deadline.
        reportUpload(key, 0, 10_000)
        for (let minute = 1; minute <= 2; minute++) {
          await new Promise((resolve) => setTimeout(resolve, 60_000))
          reportUpload(key, minute * 1_000, 10_000)
        }
        await new Promise((resolve) => setTimeout(resolve, 30_000))
        throw new NetError('deadline_exceeded')
      }
      return 'ok'
    })
    await vi.advanceTimersByTimeAsync(151_000)
    await expect(sent).resolves.toBe('ok')
    expect(keys).toEqual(['k1', 'k1'])
  })

  it('fails a send the computer never answers within a bounded time, and the one behind it goes', async () => {
    const link = gate()
    link.open()
    const outbox = new Outbox(link, { giveUpAfterMs: 60_000, longAttemptMs: 5_000 })
    // The link stays up but no answer comes back: each attempt runs to the call's 30 second deadline.
    const run = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30_000))
      throw new NetError('deadline_exceeded')
    })
    const stuck = watch(outbox.enqueue('bot.send', 'a', {}, run))
    const next = watch(outbox.enqueue('bot.send', 'b', {}, async () => 'b'))
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    // Tried again quietly inside its window, with its one key, then failed: not an attempt every 30 seconds for good.
    expect(run.mock.calls.length).toBeLessThanOrEqual(3)
    expect(stuck).toMatchObject({ settled: true, error: expect.objectContaining({ code: 'deadline_exceeded' }) })
    expect(next).toMatchObject({ settled: true, value: 'b' })
    expect(outbox.items().map((item) => [item.key, item.state])).toEqual([['a', 'failed']])
  })

  it('fails a send whose link keeps dropping while it waits, with nothing going up, within its window', async () => {
    const link = gate()
    link.open()
    const outbox = new Outbox(link, { giveUpAfterMs: 60_000, longAttemptMs: 5_000 })
    // Words alone: each attempt waits 20 seconds for an answer, then the link under it drops. Waiting is not progress.
    const run = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20_000))
      throw new NetError('peer_offline')
    })
    const stuck = watch(outbox.enqueue('bot.send', 'a', {}, run))
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(stuck).toMatchObject({ settled: true, error: expect.any(Error) })
    expect(run.mock.calls.length).toBeLessThanOrEqual(4)
  })

  it('keeps waiting when the computer says an earlier attempt with the same key is still running there', async () => {
    const link = gate()
    link.open()
    const outbox = new Outbox(link, { retryDelaysMs: [1_000] })
    const keys: string[] = []
    const sent = watch(outbox.enqueue('bot.send', 'k', {}, async (key) => {
      keys.push(key)
      // Its outcome is not known yet: the first attempt is still being saved on the computer. Not a refusal.
      if (keys.length === 1) throw new NetError('outcome_uncertain')
      return 'saved'
    }))
    await vi.advanceTimersByTimeAsync(2_000)
    expect(sent).toMatchObject({ settled: true, value: 'saved' })
    expect(keys).toEqual(['k', 'k'])
  })

  it('never starts a message’s upload again while its attempt is still going up, however long it takes', async () => {
    const link = gate()
    link.open()
    const outbox = new Outbox(link, { giveUpAfterMs: 60_000, maxTryingMs: 5 * 60_000 })
    let out = 0
    let most = 0
    const run = vi.fn(async (key: string) => {
      out += 1
      most = Math.max(most, out)
      // Ten minutes of bytes going up: past the window and the longest wait, then it goes through.
      for (let minute = 1; minute <= 10; minute++) {
        await new Promise((resolve) => setTimeout(resolve, 60_000))
        reportUpload(key, minute * 1_000, 10_000)
      }
      out -= 1
      return 'sent'
    })
    const sent = watch(outbox.enqueue('bot.send', 'k', { files: [{}] }, run))
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    expect(sent).toMatchObject({ settled: true, value: 'sent' })
    expect(run).toHaveBeenCalledTimes(1)
    expect(most).toBe(1)
  })

  it('waits for a link that is down however long that takes, then sends everything once, in order', async () => {
    const link = gate()
    const outbox = new Outbox(link)
    const order: string[] = []
    const a = outbox.enqueue('send', 'a', {}, async (key) => { order.push(key); return key })
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    const b = outbox.enqueue('send', 'b', {}, async (key) => { order.push(key); return key })
    await vi.advanceTimersByTimeAsync(3 * 60 * 60_000)
    expect(outbox.items().map((item) => [item.key, item.state])).toEqual([['a', 'waiting'], ['b', 'waiting']])
    link.open()
    await expect(a).resolves.toBe('a')
    await expect(b).resolves.toBe('b')
    expect(order).toEqual(['a', 'b'])
  })

  it('goes on with the same key after the link was down for long in the middle of a send', async () => {
    const link = gate()
    link.open()
    const outbox = new Outbox(link)
    const keys: string[] = []
    const sent = outbox.enqueue('send', 'a', {}, async (key) => {
      keys.push(key)
      if (keys.length > 1) return 'ok'
      link.close()
      throw new NetError('peer_offline')
    })
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000)
    expect(outbox.items().map((item) => item.state)).toEqual(['waiting'])
    link.open()
    await expect(sent).resolves.toBe('ok')
    expect(keys).toEqual(['a', 'a'])
  })

  it('does not count the time the phone slept: a send interrupted by a locked screen is tried again', async () => {
    const link = gate()
    link.open()
    const outbox = new Outbox(link)
    const run = vi.fn(async () => {
      if (run.mock.calls.length > 1) return 'ok'
      await new Promise((resolve) => setTimeout(resolve, 2_000))
      throw new NetError('peer_offline')
    })
    const sent = watch(outbox.enqueue('send', 'a', {}, run))
    await vi.advanceTimersByTimeAsync(1_000)
    // Ten minutes asleep: the clock goes on, the app's timers do not.
    vi.setSystemTime(Date.now() + 10 * 60_000)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(sent).toMatchObject({ settled: true, value: 'ok' })
  })

  it('takes a waiting message back: it never goes, and the one behind it does', async () => {
    const link = gate()
    const outbox = new Outbox(link)
    const first = vi.fn(async () => 'a')
    const a = outbox.enqueue('send', 'a', {}, first).catch((error: unknown) => error)
    const b = outbox.enqueue('send', 'b', {}, async () => 'b')
    await vi.advanceTimersByTimeAsync(0)
    outbox.forget('send', 'a')
    expect(isTakenBack(await a)).toBe(true)
    expect(outbox.items().map((item) => item.key)).toEqual(['b'])
    link.open()
    await expect(b).resolves.toBe('b')
    expect(first).not.toHaveBeenCalled()
    expect(outbox.items()).toEqual([])
  })

  it('leaves a message on its way alone when it is taken back too late', async () => {
    const link = gate()
    link.open()
    const outbox = new Outbox(link)
    const sent = outbox.enqueue('send', 'a', {}, () => new Promise((resolve) => setTimeout(() => resolve('a'), 1_000)))
    await vi.advanceTimersByTimeAsync(100)
    outbox.forget('send', 'a')
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(sent).resolves.toBe('a')
  })

  it('never lets a call without files run past what is left of its window, and the one behind it goes', async () => {
    const link = gate()
    link.open()
    const outbox = new Outbox(link, { giveUpAfterMs: 60_000 })
    // The link stays up, but this call never answers and nothing goes up.
    const stuck = watch(outbox.enqueue('bot.send', 'a', {}, () => new Promise<string>(() => undefined)))
    const next = watch(outbox.enqueue('bot.send', 'b', {}, async () => 'b'))
    await vi.advanceTimersByTimeAsync(59_000)
    expect(stuck.settled).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(stuck).toMatchObject({ settled: true, error: expect.objectContaining({ code: 'deadline_exceeded' }) })
    expect(next).toMatchObject({ settled: true, value: 'b' })
    expect(outbox.items().map((item) => [item.key, item.state])).toEqual([['a', 'failed']])
  })

  it('lets a slow upload that keeps moving bytes run past the window, and fails one whose bytes stop', async () => {
    const link = gate()
    link.open()
    const outbox = new Outbox(link, { giveUpAfterMs: 60_000, uploadStallMs: 60_000 })
    // Three minutes of bytes going up every ten seconds, then it goes through.
    const healthy = watch(outbox.enqueue('bot.send', 'slow', { files: [{}] }, async (key) => {
      for (let step = 0; step <= 18; step++) {
        reportUpload(key, step * 1_000, 18_000)
        await new Promise((resolve) => setTimeout(resolve, 10_000))
      }
      return 'sent'
    }))
    await vi.advanceTimersByTimeAsync(200_000)
    expect(healthy).toMatchObject({ settled: true, value: 'sent' })
    // Thirty seconds of bytes, then nothing more and no answer: the attempt ends a stall after its last bytes, past the
    // window. It got somewhere, so it is tried once more from what the computer holds; that one moves nothing and fails.
    const stalledRun = vi.fn(async (key: string) => {
      for (let step = 0; step <= 3; step++) {
        reportUpload(key, step * 1_000, 18_000)
        await new Promise((resolve) => setTimeout(resolve, 10_000))
      }
      return new Promise<string>(() => undefined)
    })
    const stalled = watch(outbox.enqueue('bot.send', 'stalled', { files: [{}] }, stalledRun))
    await vi.advanceTimersByTimeAsync(85_000)
    expect(stalled.settled).toBe(false)
    expect(stalledRun).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(80_000)
    expect(stalled).toMatchObject({ settled: true, error: expect.objectContaining({ code: 'deadline_exceeded' }) })
    expect(stalledRun).toHaveBeenCalledTimes(2)
  })

  it('stops trying in the end, even while each attempt gets a little further', async () => {
    const link = gate()
    link.open()
    const outbox = new Outbox(link, { giveUpAfterMs: 60_000, longAttemptMs: 5_000, maxTryingMs: 20 * 60_000 })
    let held = 0
    const run = vi.fn(async (key: string) => {
      // Each attempt moves a few more bytes, then the link drops after six minutes.
      reportUpload(key, held, 1_000_000)
      await new Promise((resolve) => setTimeout(resolve, 6 * 60_000))
      reportUpload(key, (held += 1_000), 1_000_000)
      throw unreachable(new Error('dropped'))
    })
    const result = watch(outbox.enqueue('bot.send', 'k', { files: [{}] }, run))
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(result).toMatchObject({ settled: true, error: expect.any(Error) })
    expect(run.mock.calls.length).toBeLessThanOrEqual(4)
  })

  it('settles an item the computer is seen to hold at once, while its attempt still waits for an answer', async () => {
    const link = gate()
    link.open()
    const outbox = new Outbox(link)
    let calls = 0
    const stuck = outbox.enqueue('bot.send', 'a', {}, () => { calls++; return new Promise<string>(() => undefined) })
    const next = outbox.enqueue('bot.send', 'b', {}, async () => 'b')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(outbox.items().map((item) => item.state)).toEqual(['sending', 'waiting'])
    // A chat read shows the message with this key: it reached the computer, only its answer is lost.
    expect(outbox.confirm('bot.send', 'a', 'saved')).toBe(true)
    await expect(stuck).resolves.toBe('saved')
    await expect(next).resolves.toBe('b')
    expect(outbox.answer('bot.send', 'a')).toBe('saved')
    expect(outbox.items()).toEqual([])
    expect(outbox.confirm('bot.send', 'a', 'again')).toBe(false)
    expect(calls).toBe(1)
  })

  it('settles a queued item the computer already holds without sending it', async () => {
    const link = gate()
    const outbox = new Outbox(link)
    const run = vi.fn(async () => 'sent')
    const queued = outbox.enqueue('bot.send', 'a', {}, run)
    expect(outbox.confirm('bot.send', 'a', 'saved')).toBe(true)
    await expect(queued).resolves.toBe('saved')
    link.open()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run).not.toHaveBeenCalled()
    expect(outbox.items()).toEqual([])
  })

  it('never retries a send cleared during its retry delay', async () => {
    const link = gate()
    link.open()
    const outbox = new Outbox(link)
    const run = vi.fn(async () => { throw unreachable(new Error('Lost the answer.')) })
    const sent = watch(outbox.enqueue('thread.send', 'a', {}, run))
    await vi.advanceTimersByTimeAsync(0)
    outbox.clear(new LinkDownError('This computer removed this phone.'))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sent).toMatchObject({ settled: true, error: expect.any(LinkDownError) })
    expect(run).toHaveBeenCalledTimes(1)
    expect(outbox.items()).toEqual([])
  })

  it('lets a new grant send even if the cleared request never answers', async () => {
    const link = gate()
    link.open()
    const outbox = new Outbox(link)
    const prior = watch(outbox.enqueue('thread.send', 'a', {}, () => new Promise(() => undefined)))
    await vi.advanceTimersByTimeAsync(0)
    outbox.clear(new LinkDownError())
    const next = outbox.enqueue('thread.send', 'b', {}, async () => 'sent')
    await expect(next).resolves.toBe('sent')
    expect(prior.error).toBeInstanceOf(LinkDownError)
  })

  it('does not try a refusal again', async () => {
    const link = gate()
    link.open()
    const outbox = new Outbox(link)
    const run = vi.fn(async () => { throw new Error('forbidden') })
    await expect(outbox.enqueue('send', 'a', {}, run)).rejects.toThrow('forbidden')
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('stops trying an unreachable send after its window and fails on a real link failure', async () => {
    const link = gate()
    link.open()
    const outbox = new Outbox(link, { retryDelaysMs: [1_000], giveUpAfterMs: 3_500 })
    const run = vi.fn(async () => { throw unreachable(new Error('offline')) })
    const sent = outbox.enqueue('send', 'a', {}, run).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await sent).toBeInstanceOf(Error)
    expect(run).toHaveBeenCalledTimes(4)
    link.close()
    const later = outbox.enqueue('send', 'b', {}, async () => 'b').catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(0)
    link.fail()
    expect(await later).toBeInstanceOf(LinkDownError)
    // Failed items stay, with why, until a screen takes them back.
    expect(outbox.items().map((item) => [item.key, item.state])).toEqual([['a', 'failed'], ['b', 'failed']])
    expect(outbox.items()[1]!.error).toBe('The computer is not connected.')
    outbox.forget('send', 'a')
    outbox.forget('send', 'b')
    expect(outbox.items()).toEqual([])
  })

  it('fails everything waiting on a link that is down for real together, without asking it to try again', async () => {
    const link = gate()
    const outbox = new Outbox(link)
    const sent = ['a', 'b', 'c'].map((key) => outbox.enqueue('send', key, { text: key }, async () => key).catch((error: unknown) => error))
    await vi.advanceTimersByTimeAsync(0)
    link.fail()
    for (const result of await Promise.all(sent)) expect(result).toBeInstanceOf(LinkDownError)
    // Only the first item waited; the others never started a wait (and a fresh quiet window) of their own.
    expect(link.asked).toEqual([true])
    expect(outbox.items().map((item) => item.state)).toEqual(['failed', 'failed', 'failed'])
    // Sending a failed one again queues it again, with its key.
    link.open()
    await expect(outbox.enqueue('send', 'b', { text: 'b' }, async (key) => key)).resolves.toBe('b')
    expect(outbox.items().map((item) => item.key)).toEqual(['a', 'c'])
  })

  it('keeps each line in its own order: a slow upload in one holds up only what is behind it there', async () => {
    const link = gate()
    link.open()
    const outbox = new Outbox(link)
    const order: string[] = []
    let uploaded!: () => void
    const send = (key: string, line: string, work: Promise<void> = Promise.resolve()) => outbox.enqueue('send', key, {}, async () => { await work; order.push(key) }, line)
    const all = [send('film', 'thread 1', new Promise((resolve) => { uploaded = resolve })), send('words', 'thread 1'), send('elsewhere', 'thread 2')]
    await vi.advanceTimersByTimeAsync(1_000)
    expect(order).toEqual(['elsewhere'])
    uploaded()
    await Promise.all(all)
    expect(order).toEqual(['elsewhere', 'film', 'words'])
  })

  it('sends a failed item again at the end of its own line', async () => {
    const link = gate()
    const outbox = new Outbox(link)
    const order: string[] = []
    const send = (key: string) => outbox.enqueue('send', key, {}, async () => { order.push(key) }, 'thread 1').catch(() => undefined)
    const lost = send('a')
    await vi.advanceTimersByTimeAsync(0)
    link.fail()
    await lost
    const behind = send('b')
    const again = outbox.retry('send', 'a')
    link.open()
    await Promise.all([behind, again])
    expect(order).toEqual(['b', 'a'])
  })

  it('keeps every failed item until it is sent again or deleted, however many fail', async () => {
    const link = gate()
    const outbox = new Outbox(link)
    const keys = Array.from({ length: 120 }, (_, n) => `k${n}`)
    const sent = keys.map((key) => outbox.enqueue('send', key, { text: key }, async () => key).catch(() => undefined))
    await vi.advanceTimersByTimeAsync(0)
    link.fail()
    await Promise.all(sent)
    expect(outbox.items().map((item) => item.key)).toEqual(keys)
    expect(outbox.items().every((item) => item.state === 'failed' && (item.meta as { text: string }).text === item.key)).toBe(true)
  })

  it('forgets everything, answers too, when cleared', async () => {
    const link = gate()
    link.open()
    const outbox = new Outbox(link)
    await outbox.enqueue('send', 'a', {}, async () => 'went')
    expect(outbox.answer('send', 'a')).toBe('went')
    link.close()
    const waiting = outbox.enqueue('send', 'b', {}, async () => 'b').catch((error: unknown) => error)
    outbox.clear(new LinkDownError('This computer removed this phone.'))
    expect(await waiting).toBeInstanceOf(LinkDownError)
    expect(outbox.items()).toEqual([])
    expect(outbox.answer('send', 'a')).toBeUndefined()
  })

  it('asks a failed link to try again only on an item’s first wait', async () => {
    const link = gate()
    link.open()
    const outbox = new Outbox(link, { retryDelaysMs: [100] })
    let tries = 0
    const sent = outbox.enqueue('send', 'a', {}, async () => { if (tries++ < 2) throw unreachable(new Error('offline')); return 'ok' })
    await vi.advanceTimersByTimeAsync(500)
    await expect(sent).resolves.toBe('ok')
    expect(link.asked).toEqual([true, false, false])
  })
})
