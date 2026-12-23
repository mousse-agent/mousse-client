// @vitest-environment node
// How an open thread recovers on this phone's own thread streams, over a routed (engine) link.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CATCH_UP_RETRY_MS, RealComputerSession } from '../../src/connection/computerSession'
import type { ChatItem, ThreadDisplayState } from '../../src/connection/types'
import { EngineClient } from '../../src/net/engine/client'
import { RoutedSessionLink } from '../../src/net/engine/routedSession'
import type { SessionLink } from '../../src/net/session'
import { memoryThreadCacheBackend, ThreadCache } from '../../src/connection/threadCache'
import { FakeConnection, flush, type ServerStream } from '../net/engine/harness'
import { message, snapshotBodies } from './helpers'

type Seen = Array<{ items: ChatItem[]; state?: ThreadDisplayState }>
type Refusal = { code: string; reason?: string }

const enc = new TextEncoder()

/** The thread's records, as the computer sends them on a routed subscription. */
function threadRecords(stream: string, text: string) {
  const bodies = snapshotBodies('t1', { messages: [message('m1', 'user', text)], activeTurn: { active: false, running: false } })
  const rows = bodies.map((_, index) => ({ epoch: 1, seq: index + 1, recvTs: 1 }))
  const parts = bodies.flatMap((body, index) => [
    enc.encode(JSON.stringify({ v: 1, minor: 0, id: `e${index + 1}`, stream, type: body.type, crit: false, author: { user: 'u', node: 'n', keyEpoch: 1 }, ts: 1, body: body.body })),
    new Uint8Array(64),
  ])
  return { rows, parts, head: { epoch: 1, seq: bodies.length } }
}

/**
 * A computer that answers thread opens, snapshot reads and live subscriptions from scripts: each entry is `ok`, or a
 * refusal. Every open gives a new stream, so a reopen reads its snapshot.
 */
function routedComputer() {
  const opens: Array<'ok' | Refusal> = []
  const snapshots: Array<'ok' | Refusal> = []
  const lives: Array<'ok' | Refusal> = []
  const log: string[] = []
  const live = new Map<string, ServerStream>()
  let streams = 0
  let text = 'Hi'
  const refuse = (stream: ServerStream, refusal: Refusal) => stream.send({ t: 'error', error: { code: refusal.code, message: refusal.code, ...(refusal.reason ? { reason: refusal.reason } : {}) } })
  const connection = new FakeConnection((stream, msg) => {
    const h = msg.header
    if (h.t === 'call' && h.method === 'routed.stream.open') {
      log.push('open')
      const outcome = opens.shift() ?? 'ok'
      if (outcome !== 'ok') return stream.send({ t: 'result', result: { ok: false, error: { code: outcome.code, message: outcome.code } } })
      const id = `str_t1_${++streams}`
      return stream.send({ t: 'result', result: { ok: true, result: { descriptor: { id }, head: { epoch: 1, seq: 3 }, kind: 'thread' } } })
    }
    if (h.t === 'call') return stream.send({ t: 'result', result: { ok: true, result: {} } })
    if (h.t !== 'subscribe') return
    const id = h.stream as string
    const after = h.after as { seq: number }
    const records = threadRecords(id, text)
    if (after.seq === 0) {
      log.push('snapshot')
      const outcome = snapshots.shift() ?? 'ok'
      if (outcome !== 'ok') return refuse(stream, outcome)
      stream.send({ t: 'subscribed', head: records.head, replayThrough: records.head.seq })
      stream.send({ t: 'records', records: records.rows }, records.parts)
      stream.send({ t: 'caughtUp' })
      return
    }
    log.push('subscribe')
    const outcome = lives.shift() ?? 'ok'
    if (outcome !== 'ok') return refuse(stream, outcome)
    live.set(id, stream)
    stream.send({ t: 'subscribed', head: records.head, replayThrough: records.head.seq })
    stream.send({ t: 'caughtUp' })
  })
  return {
    connection,
    opens,
    snapshots,
    lives,
    log,
    /** Ends the live subscription the computer serves now. */
    end(error: Refusal) {
      const [id, stream] = [...live.entries()].at(-1)!
      live.delete(id)
      refuse(stream, error)
    },
    setText(next: string) {
      text = next
    },
  }
}

function setup(cache?: ReturnType<ThreadCache['scope']>) {
  const computer = routedComputer()
  const link = new RoutedSessionLink(new EngineClient(computer.connection))
  const left: string[] = []
  ;(link as unknown as { threadLeft(threadId: string): void }).threadLeft = (threadId) => left.push(threadId)
  const session = new RealComputerSession({ nodeId: 'studio', leaf: link as unknown as SessionLink, privateThreadStreams: true, threadCache: cache })
  return { computer, link, session, left }
}

const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await flush()
    await vi.advanceTimersByTimeAsync(0)
  }
}
const errorShown = (seen: Seen) => seen.some((entry) => entry.items.some((item) => item.status === 'error'))
const lastText = (seen: Seen) => seen.at(-1)?.items.map((item) => item.text)

afterEach(() => vi.useRealTimers())

describe('recovering an open thread on its own stream', () => {
  it('shows catching up with no error after a refused open, then opens on a later try', async () => {
    vi.useFakeTimers()
    const { computer, session } = setup()
    computer.opens.push({ code: 'rate_limited' }, { code: 'rate_limited' })
    const seen: Seen = []
    const opening = session.openThread('t1', (items, state) => seen.push({ items, state }))
    await settle()
    expect(seen.at(-1)).toMatchObject({ items: [], state: { catchingUp: true } })
    await vi.advanceTimersByTimeAsync(CATCH_UP_RETRY_MS[0]! - 1)
    expect(computer.log).toEqual(['open'])
    await vi.advanceTimersByTimeAsync(1)
    await settle()
    expect(computer.log).toEqual(['open', 'open'])
    await vi.advanceTimersByTimeAsync(CATCH_UP_RETRY_MS[1]!)
    await settle()
    const release = await opening
    expect(lastText(seen)).toEqual(['Hi'])
    expect(seen.at(-1)?.state?.catchingUp).toBeUndefined()
    expect(errorShown(seen)).toBe(false)
    release()
    session.close()
  })

  it('retries a transient open failure quietly instead of failing, also on Retry and while the link is connecting', async () => {
    vi.useFakeTimers()
    for (const code of ['deadline_exceeded', 'peer_offline', 'route_unreachable']) {
      const { computer, session, link } = setup()
      // A link still connecting must not hold the bounded retry forever.
      Object.defineProperty(link, 'state', { configurable: true, get: () => 'connecting' })
      computer.opens.push({ code }, { code })
      const seen: Seen = []
      const opening = session.openThread('t1', (items, state) => seen.push({ items, state }))
      await settle()
      expect(seen.at(-1)?.state?.catchingUp).toBe(true)
      await vi.advanceTimersByTimeAsync(CATCH_UP_RETRY_MS[0]!)
      await settle()
      expect(computer.log).toEqual(['open', 'open'])
      // Retry tries again at once, without waiting the next back-off.
      seen.at(-1)!.state!.retry!()
      await settle()
      const release = await opening
      expect(computer.log.filter((entry) => entry === 'open')).toHaveLength(3)
      expect(lastText(seen)).toEqual(['Hi'])
      expect(errorShown(seen)).toBe(false)
      release()
      session.close()
    }
  })

  it('stops retrying once the thread is left during the retries, and tells the link it left', async () => {
    vi.useFakeTimers()
    const { computer, session, left } = setup()
    computer.opens.push({ code: 'rate_limited' })
    const opening = session.openThread('t1', () => undefined)
    await settle()
    opening.release()
    expect(await opening).toBeTypeOf('function')
    expect(left).toEqual(['t1'])
    await vi.advanceTimersByTimeAsync(120_000)
    expect(computer.log).toEqual(['open'])
    session.close()
  })

  it('does not retry a final error, and clears catching up first', async () => {
    vi.useFakeTimers()
    for (const code of ['thread_not_found', 'not_found', 'stream_unknown', 'revoked', 'bad_request', 'forbidden']) {
      const { computer, session } = setup()
      // A refusal first, so the thread is catching up when the final error comes.
      computer.opens.push({ code: 'rate_limited' }, { code })
      const seen: Seen = []
      const opening = session.openThread('t1', (items, state) => seen.push({ items, state }))
      const failed = expect(opening).rejects.toMatchObject({ code })
      await settle()
      await vi.advanceTimersByTimeAsync(CATCH_UP_RETRY_MS[0]!)
      await settle()
      await failed
      expect(seen.at(-1)?.state?.catchingUp).toBeFalsy()
      await vi.advanceTimersByTimeAsync(120_000)
      expect(computer.log).toEqual(['open', 'open'])
      session.close()
    }
  })

  it('opens the thread again when its stream ends, at most three times a minute', async () => {
    vi.useFakeTimers()
    const { computer, session } = setup()
    const seen: Seen = []
    const opening = session.openThread('t1', (items, state) => seen.push({ items, state }))
    await settle()
    await opening
    for (let i = 0; i < 3; i++) {
      computer.setText(`Hi ${i}`)
      computer.end({ code: 'stream_unknown' })
      await settle()
      expect(lastText(seen)).toEqual([`Hi ${i}`])
    }
    expect(errorShown(seen)).toBe(false)
    computer.end({ code: 'forbidden' })
    await settle()
    expect(seen.at(-1)?.items.at(-1)?.text).toMatch(/This thread stopped updating/)
    expect(computer.log.filter((entry) => entry === 'open')).toHaveLength(4)
    session.close()
  })

  it('says the thread stopped updating at once when the computer’s policy ends its stream', async () => {
    vi.useFakeTimers()
    const { computer, session } = setup()
    const seen: Seen = []
    const opening = session.openThread('t1', (items, state) => seen.push({ items, state }))
    await settle()
    await opening
    computer.end({ code: 'forbidden', reason: 'blocked' })
    await settle()
    expect(seen.at(-1)).toMatchObject({ items: [], state: { accessError: expect.stringContaining('That isn’t allowed from this device') } })
    expect(computer.log.filter((entry) => entry === 'open')).toHaveLength(1)
    session.close()
  })

  it('removes the saved and visible transcript when the computer refuses a restored thread', async () => {
    vi.useFakeTimers()
    const cache = new ThreadCache(memoryThreadCacheBackend())
    const scope = cache.scope('engine', 'studio')
    scope.write('t1', { stream: 'cached', head: { epoch: 1, seq: 3 }, state: { messages: [message('m1', 'user', 'Old private row')], active: false }, savedAt: 1 })
    const { computer, session } = setup(scope)
    computer.opens.push({ code: 'forbidden' })
    const seen: Seen = []
    const opening = session.openThread('t1', (items, state) => seen.push({ items, state }))
    expect(lastText(seen)).toEqual(['Old private row'])
    expect(seen.at(-1)?.state?.fromCache).toBe(true)
    await settle()
    expect(seen.at(-1)).toMatchObject({ items: [], state: { accessError: expect.stringContaining('That isn’t allowed from this device') } })
    expect(scope.peek('t1')).toBeUndefined()
    expect(await scope.read('t1')).toBeUndefined()
    opening.release()
    session.close()
  })

  it('waits quietly when each live subscription is refused for room, without spending reopens', async () => {
    vi.useFakeTimers()
    const { computer, session } = setup()
    computer.lives.push(...Array.from({ length: 5 }, () => ({ code: 'rate_limited' })))
    const seen: Seen = []
    const opening = session.openThread('t1', (items, state) => seen.push({ items, state }))
    await settle()
    await opening
    for (const wait of CATCH_UP_RETRY_MS.concat(CATCH_UP_RETRY_MS.at(-1)!)) {
      expect(seen.at(-1)?.state?.catchingUp).toBe(true)
      await vi.advanceTimersByTimeAsync(wait)
      await settle()
    }
    // The sixth subscription is served: the thread follows on, with no error line.
    expect(computer.log.filter((entry) => entry === 'subscribe')).toHaveLength(6)
    expect(seen.at(-1)?.state?.catchingUp).toBeUndefined()
    expect(errorShown(seen)).toBe(false)
    session.close()
  })

  it('opens again when a replacement snapshot is refused with a bare forbidden', async () => {
    vi.useFakeTimers()
    const { computer, session } = setup()
    const seen: Seen = []
    const opening = session.openThread('t1', (items, state) => seen.push({ items, state }))
    await settle()
    await opening
    // The computer asks for a new snapshot, then refuses that read: the thread opens again instead of freezing.
    computer.snapshots.push({ code: 'forbidden' })
    computer.setText('Fresh')
    const live = computer.connection.opened.filter((entry) => entry.label === 'mousse.sub').at(-1)!.server
    live.send({ t: 'snapshotRequired', reason: 'gap', head: { epoch: 1, seq: 3 } })
    await settle()
    expect(lastText(seen)).toEqual(['Fresh'])
    expect(computer.log.filter((entry) => entry === 'open')).toHaveLength(2)
    expect(errorShown(seen)).toBe(false)
    session.close()
  })

  it('opens again when the first snapshot is refused with a bare forbidden', async () => {
    vi.useFakeTimers()
    const { computer, session } = setup()
    computer.snapshots.push({ code: 'forbidden' })
    const seen: Seen = []
    const opening = session.openThread('t1', (items, state) => seen.push({ items, state }))
    await settle()
    await opening
    expect(lastText(seen)).toEqual(['Hi'])
    expect(computer.log.filter((entry) => entry === 'open')).toHaveLength(2)
    session.close()
  })

  it('starts no live subscription when the last view leaves as the thread first shows', async () => {
    vi.useFakeTimers()
    const { computer, session, left } = setup()
    // As the Actions panel's first-message check does: leave inside the first items callback.
    const opening = session.openThread('t1', (items) => {
      if (items.length) opening.release()
    })
    await settle()
    expect(computer.log).toEqual(['open', 'snapshot'])
    expect(left).toEqual(['t1'])
    session.close()
  })
})
