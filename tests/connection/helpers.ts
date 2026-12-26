import { appletSourceHash, validateAppletSubmission } from '../../src/connection/applets'
import { EngineClient } from '../../src/net/engine/client'
import { RoutedSessionLink } from '../../src/net/engine/routedSession'
import { liveParts, type LiveChange, type LiveKind, type LivePosition, type LiveSubject } from '../../src/net/live'
import { FakeConnection, type ServerStream } from '../net/engine/harness'
import { FULL } from '../access'

export const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

export async function until(check: () => boolean, rounds = 50): Promise<void> {
  for (let i = 0; i < rounds && !check(); i++) await tick()
  if (!check()) throw new Error('Condition not reached.')
}

type Request = { id: string; method: string; params: unknown; idem?: string; deadlineMs?: number }
type Reply = { t: 'rpc.result'; id: string; result?: unknown; error?: unknown }

/** One view the phone opened, from the computer's side. */
export interface OpenView {
  subject: LiveSubject
  /** Where the phone goes on from; undefined when it has nothing yet. */
  after?: LivePosition
  /** Sends the whole state, as the first batch of a run. */
  full(state: unknown, run?: string): void
  /** Sends one batch of changes. */
  send(...changes: LiveChange[]): void
  notice(type: string, data: unknown): void
  /** Ends it with an error, or as a stream lost on the way. */
  end(error: { code: string; message?: string }): void
  lose(): void
  /** The phone closed it. */
  closed(): boolean
}

/** Scripted desktop for session tests, using the engine's real frames. */
export function fakeComputer(access = FULL) {
  const inbox: Request[] = []
  const opened: OpenView[] = []
  const waiters: Array<() => void> = []
  const calls = new Map<string, { stream: ServerStream; routed: boolean }>()

  const wake = () => waiters.splice(0).forEach((resolve) => resolve())
  const woken = () => new Promise<void>((resolve) => waiters.push(resolve))

  function openView(stream: ServerStream, { t: _, after, ...subject }: Record<string, unknown>): OpenView {
    let at: LivePosition = (after as LivePosition | undefined) ?? { run: 'run-1', seq: 0 }
    const parts = (header: Record<string, unknown>, value: unknown) => {
      const pieces = liveParts(JSON.stringify(value))
      pieces.forEach((piece, index) => stream.send({ ...header, ...(index < pieces.length - 1 ? { more: true } : {}) } as { t: string }, [piece]))
    }
    return {
      subject: subject as unknown as LiveSubject,
      after: after as LivePosition | undefined,
      full(state, run = at.run) {
        at = { run, seq: run === at.run ? at.seq : 0 }
        parts({ t: 'batch', ...at, full: true }, state)
      },
      send(...changes) {
        at = { run: at.run, seq: at.seq + changes.length }
        parts({ t: 'batch', ...at }, changes)
      },
      notice: (type, data) => parts({ t: 'notice', type }, data),
      end(error) {
        stream.send({ t: 'end', error })
        stream.fin()
      },
      lose: () => stream.reset('internal'),
      closed: () => stream.ended || stream.resetReason !== undefined,
    }
  }

  const connection = new FakeConnection((stream, { header }) => {
    if (header.t === 'call') {
      const id = String(header.id)
      const routedMethod = String(header.method)
      const routed = routedMethod.startsWith('routed.')
      let method = routedMethod.replace(/^routed\./, '')
      if (method === 'page') method = 'reply.page'
      else if (method === 'subagents.list' || method === 'threads.backgroundWork') method = routedMethod
      calls.set(id, { stream, routed })
      inbox.push({ id, method, params: header.params, idem: header.idem as string | undefined, deadlineMs: header.deadline as number })
      wake()
    } else if (header.t === 'view') {
      opened.push(openView(stream, header))
      wake()
    }
  })

  const link = new RoutedSessionLink(new EngineClient(connection), access)

  async function next(): Promise<Request> {
    while (!inbox.length) await woken()
    return inbox.shift()!
  }

  async function send(reply: Reply) {
    const call = calls.get(reply.id)
    if (!call) throw new Error(`No pending call ${reply.id}`)
    calls.delete(reply.id)
    if (call.routed) call.stream.send({ t: 'result', result: reply.error ? { ok: false, error: reply.error } : { ok: true, result: reply.result } })
    else if (reply.error) call.stream.send({ t: 'error', error: reply.error })
    else call.stream.send({ t: 'result', result: reply.result })
  }

  return {
    link,
    send,
    /** The next call the phone makes. */
    next,
    /** The next view of `kind` the phone opens. */
    async view(kind: LiveKind): Promise<OpenView> {
      for (;;) {
        const index = opened.findIndex((view) => view.subject.kind === kind)
        if (index >= 0) return opened.splice(index, 1)[0]!
        await woken()
      }
    },
    /** Whether the phone made a call, or opened a view, nothing took yet. */
    asked: () => inbox.length > 0,
    viewed: () => opened.length > 0,
    cancelled(id: string) { return Boolean(calls.get(id)?.stream.resetReason || calls.get(id)?.stream.ended) },
    /** The connection to it goes away. */
    drop: () => connection.drop('offline'),
    async answer(method: string, result: unknown) {
      const request = await next()
      if (request.method !== method) throw new Error(`Expected ${method}, got ${request.method}`)
      await send({ t: 'rpc.result', id: request.id, result })
      return request
    },
  }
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
