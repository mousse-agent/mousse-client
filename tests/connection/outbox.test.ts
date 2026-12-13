import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Outbox } from '../../src/connection/outbox'
import { LinkDownError, unreachable } from '../../src/connection/types'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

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
      // The first attempt uploads for two minutes, then the link drops.
      if (keys.length === 1) {
        await new Promise((resolve) => setTimeout(resolve, 120_000))
        throw unreachable(new Error('dropped'))
      }
      return 'ok'
    })
    await vi.advanceTimersByTimeAsync(121_000)
    await expect(sent).resolves.toBe('ok')
    expect(keys).toEqual(['k1', 'k1'])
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
