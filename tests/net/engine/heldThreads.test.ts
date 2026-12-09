import { describe, expect, it, vi } from 'vitest'
import { NetError } from '../../../src/net/errors'
import { HeldThreads } from '../../../src/net/engine/heldThreads'
import { EngineClient } from '../../../src/net/engine/client'
import { RoutedSessionLink } from '../../../src/net/engine/routedSession'
import { FakeConnection, flush } from './harness'

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

function visit(held: HeldThreads, threadId: string) {
  return held.open(threadId, async () => ({ threadId })).then(() => held.subscribed(threadId))
}

describe('HeldThreads', () => {
  it('flicking through 20 threads holds at most 5 and closes the rest, oldest first', async () => {
    const held = new HeldThreads()
    const closed: string[] = []
    held.attach(async (id) => void closed.push(id))
    let peak = 0
    for (let i = 0; i < 20; i++) {
      const leave = await visit(held, `t${i}`)
      await tick()
      peak = Math.max(peak, held.heldThreads().length)
      leave()
      await tick()
    }
    expect(peak).toBeLessThanOrEqual(5)
    expect(held.heldThreads()).toEqual(['t16', 't17', 't18', 't19'])
    expect(closed).toEqual(Array.from({ length: 16 }, (_, i) => `t${i}`))
  })

  it('a thread left mid-open is still closed', async () => {
    const held = new HeldThreads()
    const closed: string[] = []
    held.attach(async (id) => void closed.push(id))
    let finish!: () => void
    const open = held.open('a', () => new Promise<void>((resolve) => (finish = resolve)))
    for (const id of ['b', 'c', 'd', 'e']) (await visit(held, id))()
    expect(held.heldThreads()).toContain('a')
    finish()
    await open
    for (const id of ['f']) (await visit(held, id))()
    await tick()
    expect(closed).toContain('b')
    await held.release()
    expect(closed).toContain('a')
    expect(held.heldThreads()).toEqual([])
  })

  it('sends a failed close again on the next open and on reconnect', async () => {
    const held = new HeldThreads()
    const closer = vi.fn().mockRejectedValueOnce(new NetError('timeout')).mockResolvedValue(undefined)
    held.attach(closer)
    ;(await visit(held, 'a'))()
    await held.release()
    expect(closer).toHaveBeenCalledTimes(1)
    expect(held.heldThreads()).toEqual(['a'])
    await held.open('b', async () => undefined)
    await tick()
    expect(closer).toHaveBeenCalledTimes(2)
    expect(held.heldThreads()).toEqual(['b'])

    // Detached (session lost): the close fails, then the next session sends it.
    const detach = held.attach(closer)
    detach()
    await held.release()
    expect(held.heldThreads()).toEqual(['b'])
    held.attach(closer)
    await tick()
    expect(closer).toHaveBeenLastCalledWith('b')
    expect(held.heldThreads()).toEqual([])
  })

  it('A → B → A with a slow close: the open of A waits for its close', async () => {
    const held = new HeldThreads()
    const order: string[] = []
    let finishClose!: () => void
    held.attach((id) => {
      order.push(`close ${id}`)
      return new Promise<void>((resolve) => (finishClose = resolve))
    })
    ;(await visit(held, 'A'))()
    const releasing = held.release()
    await tick()
    const openB = held.open('B', async () => void order.push('open B'))
    const openA = held.open('A', async () => void order.push('open A'))
    await openB
    await tick()
    expect(order).toEqual(['close A', 'open B'])
    finishClose()
    await Promise.all([releasing, openA])
    expect(order).toEqual(['close A', 'open B', 'open A'])
    expect(held.heldThreads()).toContain('A')
  })

  it('repeated opens of one thread share one open', async () => {
    const held = new HeldThreads()
    const run = vi.fn(async () => 'opened')
    const [a, b] = await Promise.all([held.open('a', run), held.open('a', run)])
    expect([a, b]).toEqual(['opened', 'opened'])
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('a thread refused for room is not held', async () => {
    const held = new HeldThreads()
    await expect(held.open('a', async () => Promise.reject(new NetError('rate_limited')))).rejects.toMatchObject({ code: 'rate_limited' })
    expect(held.heldThreads()).toEqual([])
  })
})

describe('RoutedSessionLink with held threads', () => {
  const make = (held: HeldThreads) => {
    const closes: string[] = []
    const connection = new FakeConnection((stream, message) => {
      if (message.header.t !== 'call') return
      const params = message.header.params as { threadId?: string }
      if (message.header.method === 'routed.stream.close') closes.push(params.threadId!)
      const result = message.header.method === 'routed.stream.open' ? { descriptor: { id: `str_${params.threadId ?? 'lists'}` }, head: { epoch: 1, seq: 0 } } : {}
      stream.send({ t: 'result', result: { ok: true, result } })
    })
    return { connection, closes, link: new RoutedSessionLink(new EngineClient(connection), { held }) }
  }

  it('unsubscribes a thread at once on leaving, and the held list survives a reconnect', async () => {
    const held = new HeldThreads()
    const first = make(held)
    for (let i = 0; i < 5; i++) {
      await first.link.rpc('bridge.thread.open', { threadId: `t${i}` })
      first.link.subscribe(`str_t${i}`, { epoch: 1, seq: 0 }, { records: () => {} })()
      expect(first.link.isWarm(`str_t${i}`)).toBe(false)
    }
    await flush()
    expect(first.closes).toEqual(['t0'])
    expect(held.heldThreads()).toEqual(['t1', 't2', 't3', 't4'])

    first.connection.drop('offline')
    const second = make(held)
    await second.link.rpc('bridge.thread.open', { threadId: 't5' })
    second.link.subscribe('str_t5', { epoch: 1, seq: 0 }, { records: () => {} })()
    await flush()
    expect(second.closes).toEqual(['t1'])
    await second.link.releaseHeldThreads()
    expect(second.closes.sort()).toEqual(['t1', 't2', 't3', 't4', 't5'])
  })

  it('lists keep their warm period', async () => {
    const held = new HeldThreads()
    const { link } = make(held)
    await link.rpc('bridge.lists.open', {})
    link.subscribe('str_lists', { epoch: 1, seq: 0 }, { records: () => {} })()
    expect(link.isWarm('str_lists')).toBe(true)
  })
})
