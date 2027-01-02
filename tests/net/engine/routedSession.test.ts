import { afterEach, describe, expect, it, vi } from 'vitest'
import { b64url } from '../../../src/net/bytes'
import { sha256 } from '../../../src/net/crypto'
import { EngineClient } from '../../../src/net/engine/client'
import { PAGE_CONCURRENCY, PAGES_IN_FLIGHT, routedCall, RoutedSessionLink } from '../../../src/net/engine/routedSession'
import { PIPE_PRIORITY } from '../../../src/net/engine/contract'
import { FakeConnection, flush, type Handler, type ServerStream } from './harness'
import { FULL, READ } from '../../access'
import type { Access } from '../../../src/net/accessByPerson'

const make = (handler: Handler) => {
  const connection = new FakeConnection(handler)
  const client = new EngineClient(connection)
  return { connection, client, link: new RoutedSessionLink(client, FULL) }
}
const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
const toB64 = (bytes: Uint8Array) => b64url(bytes).replace(/-/g, '+').replace(/_/g, '/')

afterEach(() => vi.useRealTimers())

describe('routedCall', () => {
  it('maps v1 methods onto routed rows', () => {
    expect(routedCall('projects.list', {})).toMatchObject({ method: 'routed.projects.list', routed: true })
    expect(routedCall('threads.get', { threadId: 't' })).toMatchObject({ method: 'routed.threads.get', params: { threadId: 't' } })
    expect(routedCall('orchestrator.abort', { threadId: 't', run: 'r' }).params).toEqual({ threadId: 't' })
    expect(routedCall('usage.history', { range: 'week', agent: 'claude' }).params).toEqual({ range: 'week', provider: 'claude' })
    expect(routedCall('orchestrator.send', { threadId: 't', content: 'hi' }, { id: 'rq' }).params).toEqual({ threadId: 't', content: 'hi', clientRequestId: 'rq' })
    for (const method of ['queue.list', 'composer.options', 'pty.create', 'files.read', 'applets.get'])
      expect(routedCall(method, {}).method).toBe(`routed.${method}`)
    for (const method of ['bots.chat.send', 'speech.status', 'net.info'])
      expect(routedCall(method, { a: 1 })).toEqual({ method, params: { a: 1 }, routed: false })
  })
})

describe('RoutedSessionLink', () => {
  it('knows what this phone may do from the hello, and each change from the computer', async () => {
    let watch!: ServerStream
    const connection = new FakeConnection((stream, { header }) => {
      if (header.t === 'hello') stream.send({ t: 'hello', name: 'Desktop', features: [], access: { level: 'read', isMe: false } })
      if (header.t === 'access.watch') watch = stream
    })
    const client = new EngineClient(connection)
    const link = new RoutedSessionLink(client, await client.hello('Phone'))
    expect(link.access).toEqual({ level: 'read', isMe: false })
    const heard: unknown[] = []
    const stop = link.onAccessChange((access) => heard.push(access))
    watch.send({ t: 'access.changed', level: 'full', isMe: true })
    await flush()
    expect(link.access).toEqual({ level: 'full', isMe: true })
    // What can't be read allows nothing.
    watch.send({ t: 'access.changed', level: 'everything' })
    await flush()
    expect(link.access).toBeUndefined()
    expect(heard).toEqual([{ level: 'full', isMe: true }, undefined])
    stop()
    expect(watch.ended).toBe(true)
  })

  describe('below Full', () => {
    /** Every call the phone's code names, so one added later is asked about too. */
    const METHODS = [...new Set(Object.values(import.meta.glob<string>('../../../src/connection/**/*.ts', { query: '?raw', import: 'default', eager: true }))
      .flatMap((text) => [...text.matchAll(/'([a-z][A-Za-z]*(?:\.[a-z][A-Za-z]*)+)'/g)].map((match) => match[1]!)))]

    it.each([
      ['read', READ.access, ['net.info', 'reads.lists', 'reads.thread', 'result.get id-net.info', 'routed.thread.handedFile', 'routed.thread.messages']],
      ['off', { level: 'off' as const, isMe: false }, ['net.info', 'result.get id-net.info']],
      ['a level the computer didn’t say', undefined, ['net.info', 'reads.lists', 'reads.thread', 'result.get id-net.info', 'routed.thread.handedFile', 'routed.thread.messages']],
    ])('sends nothing that writes: %s', async (_, access, allowed) => {
      expect(METHODS).toEqual(expect.arrayContaining(['orchestrator.send', 'orchestrator.abort', 'orchestrator.answerQuestions', 'queue.enqueue', 'bots.chat.send', 'pty.write', 'net.info']))
      const sent = new Set<string>()
      const connection = new FakeConnection((stream, { header }) => {
        sent.add(header.t === 'view' ? `reads.${String(header.kind)}` : String(header.method ?? `${header.t} ${String(header.id)}`))
        if (header.t !== 'view') stream.send({ t: 'result', result: String(header.method).startsWith('routed.') ? { ok: true, result: {} } : {} })
      })
      const link = new RoutedSessionLink(new EngineClient(connection), { access })
      const nothing = { after: () => undefined, batch: () => undefined, notice: () => undefined, ended: () => undefined }
      const value = { size: 1, blob: 'blb_1', chunks: async function* () { yield new Uint8Array(1) } } as never
      await Promise.allSettled([
        ...METHODS.map((method) => link.rpc(method, {}, { id: `id-${method}`, idem: 'i' })),
        ...METHODS.map((method) => link.rpcResult(`id-${method}`, method)),
        ...METHODS.map((method) => link.sendValues(method, { a: 1 }, [value], 'i')),
        ...METHODS.map((method) => link.stageValues(method, { a: 1 }, 'i')),
        link.sendStaged([value], () => link.rpc('bots.send.open', {}), 'file'),
        link.readBotFile('b', 'p', 1),
        ...(['lists', 'thread', 'bot', 'terminal'] as const).map(async (kind) => link.view({ kind, threadId: 't', botId: 'b', terminalId: 'x' } as never, nothing)),
        (async () => link.openThreadView('t', 'w', {} as never))(),
        (async () => link.openBotView('b', 'w', {} as never))(),
      ])
      expect([...sent].sort()).toEqual(allowed)
    })

    it('refuses with whose choice it was and what to do', async () => {
      const said = (access: Access | undefined) => new RoutedSessionLink(new EngineClient(new FakeConnection(() => undefined)), { access }).rpc('orchestrator.send', {}).catch((error: Error) => error.message)
      expect(await said(READ.access)).toBe('The owner lets you read on this computer. Ask them for Full.')
      expect(await said({ level: 'off', isMe: false })).toBe('The owner doesn’t let you in on this computer. Ask them for access.')
      expect(await said(undefined)).toBe('Update Mousse on this computer to use it from this phone.')
    })
  })

  it('unwraps ok replies and passes bot replies through', async () => {
    const { connection, link } = make((stream, message) => {
      const method = message.header.method as string
      stream.send({ t: 'result', result: method.startsWith('routed.') ? { ok: true, result: { projects: [] } } : { raw: true } })
    })
    expect(await link.rpc('projects.list', {})).toEqual({ projects: [] })
    expect(await link.rpc('bots.list', {})).toEqual({ raw: true })
    expect(connection.opened.map((o) => o.label)).toEqual(['mousse.rpc', 'mousse.botrpc'])
  })

  it("asks a bot call's result by its id on the bot label, without its params", async () => {
    const asked: unknown[] = []
    const { connection, link } = make((stream, message) => {
      asked.push(message.header)
      stream.send({ t: 'result', result: { share: { shareId: 'sh-1' } } })
    })
    expect(await link.rpcResult('rpc_1', 'bots.secrets.share')).toEqual({ share: { shareId: 'sh-1' } })
    expect(asked).toEqual([expect.objectContaining({ t: 'result.get', id: 'rpc_1' })])
    expect(asked[0]).not.toHaveProperty('params')
    expect(connection.opened.map((o) => o.label)).toEqual(['mousse.botrpc'])
    // A routed call's answer is kept under its routed twin: it can't be asked for so.
    await expect(link.rpcResult('rpc_2', 'projects.list')).rejects.toMatchObject({ code: 'outcome_uncertain' })
  })

  it('asks the result of a call named by its routed name, unwrapped as the call itself is', async () => {
    const asked: Array<Record<string, unknown>> = []
    const { connection, link } = make((stream, message) => {
      asked.push(message.header)
      stream.send({ t: 'result', result: asked.length === 1 ? { ok: true, result: { commit: 'abc' } } : { ok: false, error: { code: 'stale', message: 'Files moved.' } } })
    })
    expect(await link.rpcResult('rpc_1', 'routed.git.commit', 60_000)).toEqual({ commit: 'abc' })
    await expect(link.rpcResult('rpc_1', 'routed.git.commit')).rejects.toMatchObject({ code: 'stale' })
    expect(asked[0]).toMatchObject({ t: 'result.get', id: 'rpc_1' })
    expect(connection.opened.map((o) => o.label)).toEqual(['mousse.rpc', 'mousse.rpc'])
  })

  it('maps routed refusals to NetErrors with the word as reason', async () => {
    const { link } = make((stream) => stream.send({ t: 'result', result: { ok: false, error: { code: 'not_found', message: 'That thread is gone.' } } }))
    await expect(link.rpc('threads.get', { threadId: 'x' })).rejects.toMatchObject({ code: 'not_found', reason: 'not_found', message: 'That thread is gone.' })
  })

  it('keeps what an archive the computer refused would stop', async () => {
    const blockers = [{ kind: 'wake', label: 'Wake-up', at: '2026-12-24T15:00:00.000Z' }]
    const { link } = make((stream) => stream.send({ t: 'result', result: { ok: false, error: { code: 'thread_busy', message: 'Not archived: a wake-up is still set', details: { blockers } } } }))
    await expect(link.rpc('threads.archive', { threadId: 't1', archived: true })).rejects.toMatchObject({ code: 'thread_busy', details: { blockers } })
  })

  it('keeps why the computer could not read GitHub, and when it can again', async () => {
    const details = { reason: 'rate-limited', resetAt: '2026-12-24T15:00:00.000Z' }
    const { link } = make((stream) => stream.send({ t: 'result', result: { ok: false, error: { code: 'pull_request_rate_limited', message: 'Limit.', details: { ...details, host: 'github.com' } } } }))
    await expect(link.rpc('routed.pullRequests.list', { projectId: 'p1' })).rejects.toMatchObject({ code: 'pull_request_rate_limited', message: 'Limit.', details })
  })

  it('keeps the reason a refusal gives, such as a phone without the grant', async () => {
    const { link } = make((stream) => stream.send({ t: 'result', result: { ok: false, error: { code: 'forbidden', message: 'forbidden', reason: 'capability' } } }))
    await expect(link.rpc('routed.pty.list', { threadId: 'x' })).rejects.toMatchObject({ code: 'forbidden', reason: 'capability' })
  })

  it('reassembles a paged reply fetching several pages at once and checks its hash', async () => {
    const whole = new TextEncoder().encode(JSON.stringify({ ok: true, result: { big: 'x'.repeat(120) } }))
    const pageSize = 8
    const pages = Math.ceil(whole.length / pageSize)
    const pending: Array<() => void> = []
    let peak = 0
    let active = 0
    const { link } = make((stream: ServerStream, message) => {
      if (message.header.method === 'net.info') return stream.send({ t: 'result', result: {} })
      if (message.header.method === 'routed.threads.list')
        return stream.send({ t: 'result', result: { ok: true, paged: { id: 'p1', bytes: whole.length, pages, sha256: hex(sha256(whole)) } } })
      const { index } = message.header.params as { index: number }
      active++
      peak = Math.max(peak, active)
      pending.push(() => {
        active--
        stream.send({ t: 'result', result: { ok: true, result: { index, data: toB64(whole.subarray(index * pageSize, (index + 1) * pageSize)) } } })
      })
    })
    const call = link.rpc('threads.list', {})
    while (true) {
      await flush()
      const next = pending.shift()
      if (!next) break
      next()
    }
    expect(await call).toEqual({ big: 'x'.repeat(120) })
    expect(peak).toBe(PAGE_CONCURRENCY)
  })

  it('fetches the pages of two paged replies together within one cap', async () => {
    const whole = new TextEncoder().encode(JSON.stringify({ ok: true, result: { big: 'x'.repeat(120) } }))
    const pageSize = 8
    const pages = Math.ceil(whole.length / pageSize)
    const pending: Array<() => void> = []
    let peak = 0
    let active = 0
    const { link } = make((stream: ServerStream, message) => {
      if (message.header.method === 'net.info') return stream.send({ t: 'result', result: {} })
      if (message.header.method === 'routed.threads.list')
        return stream.send({ t: 'result', result: { ok: true, paged: { id: `p-${(message.header.params as { n: number }).n}`, bytes: whole.length, pages, sha256: hex(sha256(whole)) } } })
      const { index } = message.header.params as { index: number }
      active++
      peak = Math.max(peak, active)
      pending.push(() => {
        active--
        stream.send({ t: 'result', result: { ok: true, result: { index, data: toB64(whole.subarray(index * pageSize, (index + 1) * pageSize)) } } })
      })
    })
    const calls = [link.rpc('threads.list', { n: 1 }), link.rpc('threads.list', { n: 2 })]
    while (true) {
      await flush()
      const next = pending.shift()
      if (!next) break
      next()
    }
    expect(await Promise.all(calls)).toEqual([{ big: 'x'.repeat(120) }, { big: 'x'.repeat(120) }])
    expect(peak).toBe(PAGES_IN_FLIGHT)
  })

  it('rejects a paged reply whose hash does not match', async () => {
    const whole = new TextEncoder().encode(JSON.stringify({ ok: true, result: 1 }))
    const { link } = make((stream, message) => {
      if (message.header.method === 'routed.threads.list')
        return stream.send({ t: 'result', result: { ok: true, paged: { id: 'p', bytes: whole.length, pages: 1, sha256: '0'.repeat(64) } } })
      stream.send({ t: 'result', result: { ok: true, result: { index: 0, data: toB64(whole) } } })
    })
    await expect(link.rpc('threads.list', {})).rejects.toMatchObject({ code: 'bad_request' })
  })

  describe('a paged reply read whole on the bulk lane', () => {
    const whole = new TextEncoder().encode(JSON.stringify({ ok: true, result: { big: 'y'.repeat(300) } }))
    const pageSize = 100
    const pages = Math.ceil(whole.length / pageSize)
    /** A computer that answers `threads.list` paged; `blob` answers a whole read, `replyBlob` what its `net.info` says. */
    const computer = (blob: (stream: ServerStream) => void, replyBlob: number | null = 1, sha = hex(sha256(whole))) => {
      const calls: string[] = []
      const made = make((stream, message) => {
        if (stream.label === 'mousse.blob') {
          calls.push(`blob:${String(message.header.t)}:${String(message.header.id)}`)
          return blob(stream)
        }
        const method = message.header.method as string
        calls.push(method)
        if (method === 'net.info') return stream.send({ t: 'result', result: replyBlob === null ? {} : { replyBlob } })
        if (method === 'routed.threads.list')
          return stream.send({ t: 'result', result: { ok: true, paged: { id: 'p1', bytes: whole.length, pages, sha256: sha } } })
        const { index } = message.header.params as { index: number }
        stream.send({ t: 'result', result: { ok: true, result: { index, data: toB64(whole.subarray(index * pageSize, (index + 1) * pageSize)) } } })
      })
      return { ...made, calls }
    }
    /** `computer`, with its `net.info` already answered, as it is once anything has asked. */
    const answered = async (...args: Parameters<typeof computer>) => {
      const made = computer(...args)
      await made.link.netInfo()
      return made
    }
    const serveWhole = (stream: ServerStream) => {
      stream.send({ t: 'blob', bytes: whole.length })
      stream.send({ t: 'bytes' }, [whole.subarray(0, 150)])
      stream.send({ t: 'bytes' }, [whole.subarray(150)])
      stream.send({ t: 'done' })
    }

    it('reads it in one stream from a computer that says replyBlob, asking for no pages', async () => {
      const { link, connection, calls } = await answered(serveWhole)
      expect(await link.rpc('threads.list', {})).toEqual({ big: 'y'.repeat(300) })
      expect(calls).toEqual(['net.info', 'routed.threads.list', 'blob:reply:p1'])
      expect(connection.opened.find((open) => open.label === 'mousse.blob')!.priority).toBe(PIPE_PRIORITY.BULK)
    })

    it('reads it in pages from a computer that does not say replyBlob', async () => {
      const { link, calls } = await answered(serveWhole, null)
      expect(await link.rpc('threads.list', {})).toEqual({ big: 'y'.repeat(300) })
      expect(calls.filter((call) => call.startsWith('blob:'))).toEqual([])
      expect(calls.filter((call) => call === 'routed.page')).toHaveLength(pages)
    })

    it('falls back to pages when the whole read is refused, held no longer, or cut short', async () => {
      const failures: Array<(stream: ServerStream) => void> = [
        (stream) => stream.send({ t: 'error', error: { code: 'bad_request' } }),
        (stream) => stream.send({ t: 'error', error: { code: 'stream_unknown', reason: 'reply_expired' } }),
        (stream) => {
          stream.send({ t: 'blob', bytes: whole.length })
          stream.send({ t: 'bytes' }, [whole.subarray(0, 50)])
          stream.reset('peer_offline')
        },
        // Fewer bytes than it said.
        (stream) => {
          stream.send({ t: 'blob', bytes: whole.length })
          stream.send({ t: 'bytes' }, [whole.subarray(0, 50)])
          stream.send({ t: 'done' })
        },
      ]
      for (const fail of failures) {
        const { link, calls } = await answered(fail)
        expect(await link.rpc('threads.list', {})).toEqual({ big: 'y'.repeat(300) })
        expect(calls.filter((call) => call === 'routed.page')).toHaveLength(pages)
      }
    })

    it('reads in pages when the whole read does not match the reply, and refuses a reply whose hash nothing matches', async () => {
      const { link } = await answered(serveWhole, 1, '0'.repeat(64))
      await expect(link.rpc('threads.list', {})).rejects.toMatchObject({ code: 'bad_request' })
      // Damaged bytes on the bulk lane, right ones in pages.
      const damaged = await answered((stream) => {
        const bad = whole.slice()
        bad[10] ^= 1
        stream.send({ t: 'blob', bytes: bad.length })
        stream.send({ t: 'bytes' }, [bad])
        stream.send({ t: 'done' })
      })
      expect(await damaged.link.rpc('threads.list', {})).toEqual({ big: 'y'.repeat(300) })
      expect(damaged.calls.filter((call) => call === 'routed.page')).toHaveLength(pages)
      const over = await answered((stream) => stream.send({ t: 'blob', bytes: whole.length + 1 }))
      // Refused unread, then read in pages.
      expect(await over.link.rpc('threads.list', {})).toEqual({ big: 'y'.repeat(300) })
      expect(over.calls.filter((call) => call === 'routed.page')).toHaveLength(pages)
    })

    it('reads at most two whole at once, as the computer allows per caller, and a third in pages', async () => {
      const held: ServerStream[] = []
      const { link, calls } = await answered((stream) => { held.push(stream) })
      const reads = [1, 2].map(() => link.rpc('threads.list', {}))
      await vi.waitFor(() => expect(held).toHaveLength(2))
      // Both places taken: the third is read in pages at once, not held behind them.
      expect(await link.rpc('threads.list', {})).toEqual({ big: 'y'.repeat(300) })
      expect(held).toHaveLength(2)
      expect(calls.filter((call) => call === 'routed.page')).toHaveLength(pages)
      held.forEach(serveWhole)
      expect(await Promise.all(reads)).toEqual([1, 2].map(() => ({ big: 'y'.repeat(300) })))
      // A place freed is used again.
      const after = calls.length
      const next = link.rpc('threads.list', {})
      await vi.waitFor(() => expect(held).toHaveLength(3))
      serveWhole(held[2]!)
      expect(await next).toEqual({ big: 'y'.repeat(300) })
      expect(calls.slice(after)).toEqual(['routed.threads.list', 'blob:reply:p1'])
    })

    it('is not held up while the computer has not said what it serves: it reads in pages and asks once', async () => {
      const asked: string[] = []
      const quiet = make((stream, message) => {
        if (stream.label === 'mousse.blob') { asked.push('blob'); return }
        const method = message.header.method as string
        asked.push(method)
        if (method === 'net.info') return // never answers
        if (method === 'routed.threads.list')
          return stream.send({ t: 'result', result: { ok: true, paged: { id: 'p1', bytes: whole.length, pages, sha256: hex(sha256(whole)) } } })
        const { index } = message.header.params as { index: number }
        stream.send({ t: 'result', result: { ok: true, result: { index, data: toB64(whole.subarray(index * pageSize, (index + 1) * pageSize)) } } })
      })
      expect(await quiet.link.rpc('threads.list', {})).toEqual({ big: 'y'.repeat(300) })
      expect(await quiet.link.rpc('threads.list', {})).toEqual({ big: 'y'.repeat(300) })
      expect(asked.filter((call) => call === 'net.info')).toHaveLength(1)
      expect(asked).not.toContain('blob')
    })

    it('does not fall back to pages when the read is cancelled', async () => {
      const controller = new AbortController()
      const { link, calls } = await answered(() => controller.abort())
      await expect(link.rpc('threads.list', {}, { signal: controller.signal })).rejects.toMatchObject({ code: 'cancelled' })
      expect(calls.filter((call) => call === 'routed.page')).toHaveLength(0)
    })
  })

  it('reads a large durable result the computer sent as an artifact', async () => {
    const whole = new TextEncoder().encode(JSON.stringify({ ok: true, result: { accepted: true, big: 'x'.repeat(50) } }))
    const blob = `blb_${hex(sha256(whole))}`
    const asked: unknown[] = []
    const { link } = make((stream, message) => {
      if (stream.label === 'mousse.blob') {
        asked.push(message.header)
        stream.send({ t: 'blob', bytes: whole.length })
        stream.send({ t: 'bytes' }, [whole.subarray(0, 10)])
        stream.send({ t: 'bytes' }, [whole.subarray(10)])
        return stream.send({ t: 'done' })
      }
      stream.send({ t: 'result', result: { kind: 'bridge.artifact.result.v1', descriptor: { id: 'str_a' }, artifact: { stream: 'str_a', event: 'evt_a', blob } } })
    })
    expect(await link.rpc('orchestrator.send', { threadId: 't', content: 'hi' })).toEqual({ accepted: true, big: 'x'.repeat(50) })
    expect(asked).toEqual([{ t: 'get', stream: 'str_a', blob }])
  })

  it('rejects an artifact result whose bytes do not match its digest', async () => {
    const whole = new TextEncoder().encode(JSON.stringify({ ok: true, result: 1 }))
    const { link } = make((stream) => {
      if (stream.label === 'mousse.blob') {
        stream.send({ t: 'blob', bytes: whole.length })
        stream.send({ t: 'bytes' }, [whole])
        return stream.send({ t: 'done' })
      }
      stream.send({ t: 'result', result: { kind: 'bridge.artifact.result.v1', descriptor: { id: 'str_a' }, artifact: { stream: 'str_a', event: 'evt_a', blob: `blb_${'0'.repeat(64)}` } } })
    })
    await expect(link.rpc('orchestrator.send', { threadId: 't' })).rejects.toMatchObject({ code: 'bad_request' })
  })

  it('closes and ends its views when the connection drops', async () => {
    const { connection, link } = make(() => {})
    const ended = vi.fn()
    const closed = vi.fn()
    link.onClose(closed)
    link.view({ kind: 'lists' }, { after: () => undefined, batch: () => {}, notice: () => {}, ended })
    connection.drop('offline')
    expect(link.state).toBe('closed')
    expect(ended).toHaveBeenCalled()
    expect(closed.mock.calls[0]![0]).toMatchObject({ code: 'peer_offline' })
    await expect(link.rpc('projects.list', {})).rejects.toMatchObject({ code: 'peer_offline' })
    expect(() => link.view({ kind: 'lists' }, { after: () => undefined, batch: () => {}, notice: () => {}, ended })).toThrow()
  })
})
