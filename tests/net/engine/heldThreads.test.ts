import { describe, expect, it, vi } from 'vitest'
import { NetError } from '../../../src/net/errors'
import { HeldThreads } from '../../../src/net/engine/heldThreads'
import { EngineClient } from '../../../src/net/engine/client'
import { RoutedSessionLink } from '../../../src/net/engine/routedSession'
import { FakeConnection, flush } from './harness'

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

function visit(held: HeldThreads, threadId: string) {
  return held.open(threadId, async () => ({ threadId })).then(() => () => held.threadLeft(threadId))
}

/** A closer whose replies wait until `finish` is called. */
function slowCloser() {
  const pending: Array<() => void> = []
  const sent: string[] = []
  const closer = (id: string) => {
    sent.push(id)
    return new Promise<void>((resolve) => pending.push(resolve))
  }
  return { closer, sent, finishAll: () => pending.splice(0).forEach((resolve) => resolve()) }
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

  it('with slow closes, never has more than 5 streams allocated: a sixth open waits for a close', async () => {
    const held = new HeldThreads()
    const slow = slowCloser()
    held.attach(slow.closer)
    let allocated = 0
    let peak = 0
    const open = (id: string) =>
      held.open(id, async () => {
        allocated++
        peak = Math.max(peak, allocated)
      })
    for (let i = 0; i < 5; i++) {
      await open(`t${i}`)
      held.threadLeft(`t${i}`)
    }
    await tick()
    expect(slow.sent).toEqual(['t0'])
    const sixth = open('t5')
    await tick()
    expect(allocated).toBe(5)
    allocated-- // t0's close lands
    slow.finishAll()
    await sixth
    expect(peak).toBe(5)
  })

  it('a sixth open waits while five opens are still under way', async () => {
    const held = new HeldThreads()
    const closed: string[] = []
    held.attach(async (id) => void closed.push(id))
    const finish: Array<() => void> = []
    const sent: string[] = []
    const opens = ['t0', 't1', 't2', 't3', 't4'].map((id) =>
      held.open(id, () => {
        sent.push(id)
        return new Promise<void>((resolve) => finish.push(resolve))
      }),
    )
    const sixth = held.open('t5', async () => void sent.push('t5'))
    await tick()
    expect(sent).toEqual(['t0', 't1', 't2', 't3', 't4'])
    held.threadLeft('t0')
    finish.splice(0).forEach((resolve) => resolve())
    await Promise.all([...opens, sixth])
    expect(closed).toEqual(['t0'])
    expect(sent.at(-1)).toBe('t5')
  })

  it('a thread left mid-open is still closed', async () => {
    const held = new HeldThreads()
    const closed: string[] = []
    held.attach(async (id) => void closed.push(id))
    let finish!: () => void
    const open = held.open('a', () => new Promise<void>((resolve) => (finish = resolve)))
    await tick()
    held.threadLeft('a')
    finish()
    await open
    await held.release()
    expect(closed).toEqual(['a'])
    expect(held.heldThreads()).toEqual([])
  })

  it('stays on screen between the open and the subscribe, until the screen leaves', async () => {
    const held = new HeldThreads()
    const closed: string[] = []
    held.attach(async (id) => void closed.push(id))
    await held.open('a', async () => undefined)
    await held.release()
    expect(closed).toEqual([])
    held.threadLeft('a')
    await held.release()
    expect(closed).toEqual(['a'])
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

    held.threadLeft('b')
    const detach = held.attach(closer)
    detach()
    await held.release()
    expect(held.heldThreads()).toEqual(['b'])
    held.attach(closer)
    await tick()
    expect(closer).toHaveBeenLastCalledWith('b')
    expect(held.heldThreads()).toEqual([])
  })

  it('a reopen after a close of unknown outcome closes again on the current link first', async () => {
    const held = new HeldThreads()
    const order: string[] = []
    held.attach(async () => {
      order.push('old close fails')
      throw new NetError('timeout')
    })
    ;(await visit(held, 'a'))()
    await held.release()
    held.attach(async (id) => void order.push(`close ${id}`))
    await held.open('a', async () => void order.push('open a'))
    expect(order.slice(-2)).toEqual(['close a', 'open a'])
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

  it('a thread refused for room that never had a stream is not held', async () => {
    const held = new HeldThreads()
    await expect(held.open('a', async () => Promise.reject(new NetError('rate_limited')))).rejects.toMatchObject({ code: 'rate_limited' })
    held.threadLeft('a')
    expect(held.heldThreads()).toEqual([])
  })

  it('a refused revisit keeps the stream the computer still holds, and closes it on leaving', async () => {
    const held = new HeldThreads()
    const closed: string[] = []
    held.attach(async (id) => void closed.push(id))
    ;(await visit(held, 'a'))()
    await expect(held.open('a', async () => Promise.reject(new NetError('rate_limited')))).rejects.toMatchObject({ code: 'rate_limited' })
    held.threadLeft('a')
    expect(held.heldThreads()).toEqual(['a'])
    await held.release()
    expect(closed).toEqual(['a'])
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
      first.link.threadLeft(`t${i}`)
      expect(first.link.isWarm(`str_t${i}`)).toBe(false)
    }
    await flush()
    expect(first.closes).toEqual(['t0'])
    expect(held.heldThreads()).toEqual(['t1', 't2', 't3', 't4'])

    first.connection.drop('offline')
    const second = make(held)
    await second.link.rpc('bridge.thread.open', { threadId: 't5' })
    second.link.subscribe('str_t5', { epoch: 1, seq: 0 }, { records: () => {} })()
    second.link.threadLeft('t5')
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
