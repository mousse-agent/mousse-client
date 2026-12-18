import { appletSourceHash, validateAppletSubmission } from '../../src/connection/applets'
import { b64url, utf8 } from '../../src/net/bytes'
import { canonicalJson, newId } from '../../src/net/canonical'
import { sha256 } from '../../src/net/crypto'
import { EngineClient, type EngineSubscribeOptions } from '../../src/net/engine/client'
import { HeldThreads } from '../../src/net/engine/heldThreads'
import { RoutedSessionLink } from '../../src/net/engine/routedSession'
import { FakeConnection, type ServerStream } from '../net/engine/harness'

export const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

export async function until(check: () => boolean, rounds = 50): Promise<void> {
  for (let i = 0; i < rounds && !check(); i++) await tick()
  if (!check()) throw new Error('Condition not reached.')
}

interface Record {
  seq: number
  envelope: Uint8Array
}

type Request =
  | { t: 'rpc.request'; id: string; method: string; params: unknown; idem?: string; deadlineMs?: number }
  | { t: 'subscribe'; stream: string; after: { epoch: number; seq: number } }
  | { t: 'snapshot.get'; stream: string }
  | { t: 'unsubscribe'; stream: string }

type Reply =
  | { t: 'rpc.result'; id: string; result?: unknown; error?: unknown }
  | { t: 'snapshotRequired' | 'caughtUp'; stream: string; reason?: string; head?: { epoch: number; seq: number } }
  | { t: 'error'; re: string; error: unknown }

/** Scripted desktop for computer-session tests, using the engine's real frames. */
export function fakeComputer(node: string) {
  const inbox: Request[] = []
  const waiters: Array<() => void> = []
  const calls = new Map<string, { stream: ServerStream; routed: boolean }>()
  const subscriptions = new Map<string, ServerStream>()
  const snapshots = new Map<string, ServerStream>()
  const requests = new Map<ServerStream, string>()
  const snapshotRequests = new Set<string>()
  let seq = 0
  let epoch = 1

  function received(request: Request) {
    inbox.push(request)
    waiters.splice(0).forEach((wake) => wake())
  }

  const connection = new FakeConnection((stream, { header }) => {
    if (header.t === 'call') {
      const id = String(header.id)
      const routedMethod = String(header.method)
      const routed = routedMethod.startsWith('routed.')
      let method = routedMethod.replace(/^routed\./, '')
      let params = header.params
      if (method === 'stream.close') {
        stream.send({ t: 'result', result: { ok: true, result: {} } })
        return
      }
      if (method === 'stream.open') {
        const open = params as { kind: string; threadId?: string }
        method = open.kind === 'lists' ? 'bridge.lists.open' : 'bridge.thread.open'
        params = open.kind === 'lists' ? {} : { threadId: open.threadId }
      } else if (method === 'page') {
        method = 'reply.page'
      } else if (method === 'subagents.list' || method === 'threads.backgroundWork') {
        method = routedMethod
      }
      calls.set(id, { stream, routed })
      received({ t: 'rpc.request', id, method, params, idem: header.idem as string | undefined, deadlineMs: header.deadline as number })
    } else if (header.t === 'subscribe') {
      const id = String(header.stream)
      requests.set(stream, id)
      if (snapshotRequests.delete(id)) {
        snapshots.set(id, stream)
        stream.send({ t: 'snapshotRequired', head: { epoch, seq } })
      } else {
        subscriptions.set(id, stream)
        received({ t: 'subscribe', stream: id, after: header.after as { epoch: number; seq: number } })
      }
    } else if (header.t === 'snapshot.get') {
      received({ t: 'snapshot.get', stream: String(header.stream) })
    } else if (header.t === 'unsubscribe') {
      const id = requests.get(stream)!
      if (subscriptions.get(id) === stream) {
        subscriptions.delete(id)
        received({ t: 'unsubscribe', stream: id })
      }
    }
  })

  class TestClient extends EngineClient {
    override snapshot(stream: string, options?: EngineSubscribeOptions) {
      snapshotRequests.add(stream)
      return super.snapshot(stream, options)
    }
  }

  const link = new RoutedSessionLink(new TestClient(connection), { held: new HeldThreads() })

  async function next<T extends Request['t']>(t: T): Promise<Extract<Request, { t: T }>> {
    for (;;) {
      const index = inbox.findIndex((message) => message.t === t)
      if (index >= 0) return inbox.splice(index, 1)[0] as Extract<Request, { t: T }>
      await new Promise<void>((resolve) => waiters.push(resolve))
    }
  }

  async function send(reply: Reply) {
    if (reply.t === 'rpc.result') {
      const call = calls.get(reply.id)
      if (!call) throw new Error(`No pending call ${reply.id}`)
      calls.delete(reply.id)
      if (call.routed) {
        call.stream.send({ t: 'result', result: reply.error
          ? { ok: false, error: reply.error }
          : { ok: true, result: reply.result } })
      } else if (reply.error) {
        call.stream.send({ t: 'error', error: reply.error })
      } else {
        call.stream.send({ t: 'result', result: reply.result })
      }
    } else if (reply.t === 'error') {
      const target = snapshots.get(reply.re) ?? subscriptions.get(reply.re)
      snapshots.delete(reply.re)
      target?.send({ t: 'error', error: reply.error })
    } else {
      subscriptions.get(reply.stream)?.send({ t: reply.t, reason: reply.reason, head: reply.head })
    }
  }

  function batch(records: Record[]) {
    return {
      rows: records.map((entry) => ({ seq: entry.seq, epoch, recvTs: entry.seq })),
      parts: records.flatMap((entry) => [entry.envelope, new Uint8Array(64)]),
    }
  }

  return {
    link,
    send,
    next,
    record(stream: string, type: string, body: unknown): Record {
      seq++
      const envelope = canonicalJson({
        v: 1,
        minor: 0,
        id: newId('event'),
        stream,
        type,
        crit: false,
        author: { user: 'test-user', node, keyEpoch: 1 },
        ts: Date.now(),
        body,
      })
      return { seq, envelope }
    },
    get seq() { return seq },
    get epoch() { return epoch },
    position(nextEpoch: number, nextSeq: number) { epoch = nextEpoch; seq = nextSeq },
    cancelled(id: string) { return Boolean(calls.get(id)?.stream.resetReason || calls.get(id)?.stream.ended) },
    has(t: Request['t']) { return inbox.some((message) => message.t === t) },
    async answer(method: string, result: unknown) {
      const request = await next('rpc.request')
      if (request.method !== method) throw new Error(`Expected ${method}, got ${request.method}`)
      await send({ t: 'rpc.result', id: request.id, result })
      return request
    },
    async snapshotChunk(stream: string, records: Record[], done = true) {
      const channel = snapshots.get(stream)!
      const target = { epoch, seq }
      if (!records.length) channel.send({ t: 'snapshot', target, records: [], done })
      records.forEach((record, index) => {
        const { rows, parts } = batch([record])
        channel.send({ t: 'snapshot', target, records: rows, done: done && index === records.length - 1 }, parts)
      })
      if (done) snapshots.delete(stream)
    },
    async delta(stream: string, data: unknown) {
      subscriptions.get(stream)?.send({ t: 'delta', data })
    },
    async events(stream: string, records: Record[], replay = false) {
      const { rows, parts } = batch(records)
      subscriptions.get(stream)?.send({ t: 'records', records: rows, replay }, parts)
    },
    async snapshotRequired(stream: string, reason: string) {
      await send({ t: 'snapshotRequired', stream, reason, head: { epoch, seq } })
    },
  }
}

/** The desktop's snapshot records for one thread's JSON snapshot, in 32 KiB chunks like the desktop's. */
export function snapshotBodies(threadId: string, snapshot: unknown): Array<{ type: string; body: unknown }> {
  const bytes = utf8(JSON.stringify(snapshot))
  const id = crypto.randomUUID()
  const hash = b64url(sha256(bytes))
  const size = 32 * 1024
  const chunks = Math.ceil(bytes.length / size)
  return [
    { type: 'thread.snapshot.begin', body: { threadId, snapshot: id, totalBytes: bytes.length, chunks, sha256: hash } },
    ...Array.from({ length: chunks }, (_, index) => ({
      type: 'thread.snapshot.chunk',
      body: { threadId, snapshot: id, index, data: b64url(bytes.subarray(index * size, (index + 1) * size)) },
    })),
    { type: 'thread.snapshot.end', body: { threadId, snapshot: id, sha256: hash } },
  ]
}

/** A reply carrying an in-response applet the way the desktop stores it: the fence in the text, plus its presentation parts. */
export function appletReply(id: string, at: number, htmlBytes = 96 * 1024) {
  const source = {
    schemaVersion: 1,
    title: 'Budget',
    description: 'Adjust monthly income.',
    html: `<main><label>Income <input id="income" type="range" min="0" max="10000" value="4000"></label><output id="total"></output></main><!-- ${'x'.repeat(htmlBytes)} -->`,
    css: 'main{max-width:100%;padding:16px}input{width:100%}',
    js: "const input=document.getElementById('income'),out=document.getElementById('total');function update(){out.textContent='$'+input.value;window.mousseApplet.saveState({income:input.value})}if(window.mousseApplet.state)input.value=window.mousseApplet.state.income;input.addEventListener('input',update);update();",
  }
  const content = `Here is a budget tool.\n\n\`\`\`mousse-applet\n${JSON.stringify(source)}\n\`\`\`\n\nMove the slider.`
  return message(id, 'assistant', content, at, {
    presentationParts: [
      { type: 'text', text: 'Here is a budget tool.\n\n' },
      { type: 'applet', reference: { appletId: 'applet_1', revisionId: 'rev_1', sourceHash: appletSourceHash(validateAppletSubmission(source)), title: source.title, description: source.description } },
      { type: 'text', text: '\n\nMove the slider.' },
    ],
  })
}

export function message(id: string, role: 'user' | 'assistant' | 'system', content: string, at = 1_000, extra: object = {}) {
  return { id, role, content, timestamp: new Date(at).toISOString(), ...extra }
}
