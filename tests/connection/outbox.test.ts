import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Outbox } from '../../src/connection/outbox'
import { LinkDownError, unreachable } from '../../src/connection/types'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** A gate the test opens and fails by hand. */
function gate() {
  let open = false
  let waiting: Array<{ resolve(): void; reject(error: Error): void }> = []
  return {
    whenOpen: () => (open ? Promise.resolve() : new Promise<void>((resolve, reject) => { waiting.push({ resolve, reject }) })),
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
    expect(outbox.items()).toEqual([])
  })
})
