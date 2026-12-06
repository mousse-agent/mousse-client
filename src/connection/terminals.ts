// A thread's terminals on its computer: list, open, close and attach to one. Every call is a routed row the desktop
// already answers for other devices (`routed.pty.*`), and output is the terminal's own private stream
// (`routed.stream.open { kind: 'terminal' }`), followed through the session's ordinary snapshot and subscription.
// Input and resizes are numbered per attach ("generation"): what was typed for one connection is never sent on the next.
import { NetError } from '../net/errors'
import type { RpcOptions, SessionLink, StreamHead, StreamRecord } from '../net/session'
import { SnapshotAssembler } from './lists'

/** The desktop's agent id for a plain shell in the thread's folder (mousse/src/shared/types.ts). */
export const PROJECT_SHELL_AGENT_ID = '__project-shell__'
/** Characters per `pty.write`; the desktop takes up to 256,000, and smaller parts keep each frame small. */
const INPUT_PART = 8 * 1024
/** What one write may carry in all, as on Mousse Mobile. */
export const INPUT_LIMIT = 512 * 1024
const RETRY_MS = 1_000
const CLOSE_DEADLINE_MS = 500

export interface TerminalRow {
  id: string
  label: string
}

export type TerminalEvent =
  /** Output to show; `reset` clears what was shown first (the terminal's scrollback follows). */
  | { type: 'output'; text: string; reset: boolean }
  /** Attached and caught up: input and resizes for this generation go through. */
  | { type: 'ready'; generation: number }
  /** Not attached now. `final`: it will not try again (no access, or the computer's Mousse is too old). */
  | { type: 'paused'; message: string; final: boolean }
  /** The terminal's shell ended, or the terminal is gone. */
  | { type: 'exited' }

export interface TerminalAttachment {
  /** Types into the terminal; false when `generation` is not the current, ready one or the text is too long. */
  write(generation: number, data: string): boolean
  /** Sets the terminal's size; false when `generation` is not the current, ready one. */
  resize(generation: number, cols: number, rows: number): boolean
  /** Detaches; the terminal keeps running on the computer. */
  stop(): void
}

export interface ThreadTerminals {
  /** Whether this computer lets a phone use terminals at all (an older Mousse has no routed terminal rows). */
  supported(): Promise<boolean>
  list(threadId: string): Promise<TerminalRow[]>
  /** Opens a shell in the thread's folder; resolves with its id. */
  create(threadId: string): Promise<string>
  kill(threadId: string, ptyId: string): Promise<void>
  attach(threadId: string, ptyId: string, onEvent: (event: TerminalEvent) => void): TerminalAttachment
}

type Link = Pick<SessionLink, 'state' | 'onStateChange' | 'rpc' | 'subscribe' | 'snapshot'>

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isHead = (value: unknown): value is StreamHead =>
  isObject(value) && Number.isSafeInteger(value.epoch) && Number.isSafeInteger(value.seq)
const bad = (what: string) => new NetError('bad_request', `The computer sent an unexpected answer to ${what}.`)

/** Answers a routed call: `{ ok: true, result }` or `{ ok: false, error }`. */
export async function routedCall(link: Pick<Link, 'rpc'>, method: string, params: Record<string, unknown>, options?: RpcOptions): Promise<Record<string, unknown>> {
  const reply = await link.rpc(`routed.${method}`, params, options)
  if (!isObject(reply)) throw bad(method)
  if (reply.ok === false) {
    const error = isObject(reply.error) ? reply.error : {}
    const code = typeof error.code === 'string' ? error.code : 'internal'
    const message = typeof error.message === 'string' && error.message ? error.message : code
    throw new NetError(code, message, typeof error.reason === 'string' ? { reason: error.reason } : undefined)
  }
  // A paged answer would be one far larger than any terminal row; it is not one of them.
  if (reply.ok !== true || !isObject(reply.result)) throw bad(method)
  return reply.result
}

/** Splits text into parts of at most `size` UTF-16 units without cutting a surrogate pair in two. */
export function splitInput(text: string, size = INPUT_PART): string[] {
  const parts: string[] = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(text.length, start + size)
    const last = text.charCodeAt(end - 1)
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end -= 1
    parts.push(text.slice(start, end))
    start = end
  }
  return parts
}

/** Why attaching stopped for good: no access, or a Mousse there with no terminal rows for devices. */
const FINAL_CODES = new Set(['forbidden', 'not_member', 'revoked', 'disabled', 'upgrade_required', 'unsupported_version'])

export function terminalMessage(error: unknown): string {
  if (error instanceof NetError) {
    if (error.code === 'forbidden') return 'This computer does not let this phone use its terminals. Turn on Terminal for this phone in its Settings → Devices.'
    if (error.code === 'upgrade_required' || error.code === 'unsupported_version') return 'Update Mousse on this computer to use its terminals from the phone.'
    if (error.code === 'deadline_exceeded' || error.code === 'peer_offline' || error.code === 'route_unreachable') return 'The computer didn’t answer.'
  }
  return error instanceof Error && error.message ? error.message : 'The terminal could not be reached.'
}

export class SessionTerminals implements ThreadTerminals {
  private routes?: Promise<Record<string, unknown> | undefined>

  constructor(private readonly link: Link) {}

  /** The routed rows this computer accepts (`net.info`'s `routed`); undefined from a Mousse that does not say. */
  private routed(): Promise<Record<string, unknown> | undefined> {
    this.routes ??= this.link.rpc('net.info', {}).then(
      (info) => (isObject(info) && isObject(info.routed) ? info.routed : undefined),
      (error: unknown) => {
        this.routes = undefined
        throw error
      },
    )
    return this.routes
  }

  async supported(): Promise<boolean> {
    const routed = await this.routed()
    return !!routed && ['pty.list', 'pty.create', 'pty.kill', 'pty.lookup', 'pty.write', 'pty.resize'].every((row) => row in routed)
  }

  async list(threadId: string): Promise<TerminalRow[]> {
    const result = await routedCall(this.link, 'pty.list', { threadId })
    if (!Array.isArray(result.ptys)) throw bad('pty.list')
    return result.ptys.flatMap((entry, index) => {
      if (!isObject(entry) || typeof entry.ptyId !== 'string' || !entry.ptyId) return []
      const label = typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim() : `Terminal ${index + 1}`
      return [{ id: entry.ptyId, label }]
    })
  }

  async create(threadId: string): Promise<string> {
    const result = await routedCall(this.link, 'pty.create', { threadId, agentId: PROJECT_SHELL_AGENT_ID }, { idem: crypto.randomUUID() })
    if (typeof result.ptyId !== 'string' || !result.ptyId) throw bad('pty.create')
    return result.ptyId
  }

  async kill(threadId: string, ptyId: string): Promise<void> {
    await routedCall(this.link, 'pty.kill', { threadId, ptyId }, { idem: crypto.randomUUID() })
  }

  attach(threadId: string, ptyId: string, onEvent: (event: TerminalEvent) => void): TerminalAttachment {
    const attached = new AttachedTerminal(this.link, threadId, ptyId, onEvent)
    attached.start()
    return attached
  }
}

type Action = { kind: 'write'; data: string } | { kind: 'resize'; cols: number; rows: number }

/** Thrown inside one generation: the terminal ended, so nothing is retried. */
class Exited extends Error {}

/** One attach of one terminal, reopened on each new generation until it exits, fails for good or is stopped. */
export class AttachedTerminal implements TerminalAttachment {
  private generation = 0
  private ready = false
  private stopped = false
  private seq = 0
  private actions: Action[] = []
  private sending = false
  private unsubscribe?: () => void
  private stream?: string
  private retry?: ReturnType<typeof setTimeout>
  private offState?: () => void
  /** A failed generation waits to be tried again. */
  private waiting = false
  /** The generation whose output is being followed, and where it is in the terminal's numbered output. */
  private sequence?: number
  private nextPart = 0
  private assembler?: SnapshotAssembler
  private authority?: string

  constructor(
    private readonly link: Link,
    private readonly threadId: string,
    private readonly ptyId: string,
    private readonly emit: (event: TerminalEvent) => void,
    private readonly retryMs = RETRY_MS,
  ) {}

  private get subject(): string {
    return `mousse:pty:${this.ptyId}`
  }

  private get target(): Record<string, unknown> {
    return { kind: 'terminal', threadId: this.threadId, ptyId: this.ptyId }
  }

  start(): void {
    void this.open()
  }

  write(generation: number, data: string): boolean {
    if (!this.accepts(generation) || !data || data.length > INPUT_LIMIT) return false
    for (const part of splitInput(data)) this.actions.push({ kind: 'write', data: part })
    void this.drain(generation)
    return true
  }

  resize(generation: number, cols: number, rows: number): boolean {
    if (!this.accepts(generation) || !Number.isFinite(cols) || !Number.isFinite(rows)) return false
    const clamp = (value: number, max: number) => Math.min(max, Math.max(2, Math.round(value)))
    // A resize waiting behind others is replaced: only the latest size matters.
    this.actions = this.actions.filter((action) => action.kind !== 'resize')
    this.actions.push({ kind: 'resize', cols: clamp(cols, 512), rows: clamp(rows, 256) })
    void this.drain(generation)
    return true
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    this.endGeneration()
    this.offState?.()
    this.offState = undefined
  }

  private accepts(generation: number): boolean {
    return !this.stopped && this.ready && generation !== 0 && generation === this.generation
  }

  /** Leaves the current generation: its queued input is dropped and its stream closed. */
  private endGeneration(): void {
    this.ready = false
    this.actions = []
    clearTimeout(this.retry)
    this.unsubscribe?.()
    this.unsubscribe = undefined
    if (this.stream && this.link.state === 'open') {
      const close = routedCall(this.link, 'stream.close', this.target, { deadlineMs: CLOSE_DEADLINE_MS })
      void close.catch(() => undefined)
    }
    this.stream = undefined
  }

  private async open(): Promise<void> {
    if (this.stopped) return
    this.waiting = false
    this.endGeneration()
    const generation = ++this.generation
    const current = () => !this.stopped && generation === this.generation
    try {
      const found = await routedCall(this.link, 'pty.lookup', { threadId: this.threadId, ptyId: this.ptyId })
      if (!current()) return
      if (found.alive === false) throw new Exited()
      if (found.alive !== true || found.ptyId !== this.ptyId || (found.threadId !== undefined && found.threadId !== this.threadId) || !Number.isSafeInteger(found.lastSeq))
        throw bad('pty.lookup')
      this.seq = found.lastSeq as number
      const opened = await routedCall(this.link, 'stream.open', this.target)
      if (!current()) {
        void routedCall(this.link, 'stream.close', this.target, { deadlineMs: CLOSE_DEADLINE_MS }).catch(() => undefined)
        return
      }
      const descriptor = opened.descriptor
      if (opened.kind !== 'terminal' || opened.subject !== this.subject || !isObject(descriptor) || typeof descriptor.id !== 'string' || !descriptor.id)
        throw bad('stream.open')
      this.stream = descriptor.id
      this.authority = typeof descriptor.authority === 'string' ? descriptor.authority : undefined
      await this.follow(generation, descriptor.id)
    } catch (error) {
      if (current()) this.fail(error)
    }
  }

  /** Reads the terminal's snapshot (its scrollback), then its output as it comes. */
  private async follow(generation: number, stream: string): Promise<void> {
    const snapshot = await this.link.snapshot(stream)
    if (this.stopped || generation !== this.generation) return
    if (!isHead(snapshot.target)) throw bad('snapshot.get')
    this.sequence = undefined
    this.nextPart = 0
    this.assembler = new SnapshotAssembler(this.subject)
    this.receive(snapshot.records)
    if (this.sequence === undefined) throw bad('snapshot.get')
    this.unsubscribe = this.link.subscribe(stream, snapshot.target, {
      records: (records) => {
        if (this.stopped || generation !== this.generation) return
        try {
          this.receive(records)
        } catch (error) {
          this.fail(error)
        }
      },
      caughtUp: () => {
        if (this.stopped || generation !== this.generation || this.ready) return
        this.ready = true
        this.emit({ type: 'ready', generation })
      },
      snapshotRequired: () => {
        if (generation === this.generation) void this.open()
      },
      ended: (error) => {
        if (generation !== this.generation) return
        this.unsubscribe = undefined
        this.fail(error)
      },
    })
  }

  /** Applies records in order: the terminal's snapshot resets the screen, numbered output is added once. */
  private receive(records: StreamRecord[]): void {
    for (const record of records) {
      const { envelope } = record
      if (envelope.stream !== this.stream || (this.authority && envelope.author.node !== this.authority))
        throw new NetError('forbidden', 'The terminal sent output that is not its own.')
      const snapshot = this.assembler!.apply([record])
      if (snapshot !== undefined) {
        if (!isObject(snapshot) || snapshot.kind !== 'mousse.terminal' || snapshot.version !== 1 || snapshot.ptyId !== this.ptyId || !Number.isSafeInteger(snapshot.sequence))
          throw bad('the terminal snapshot')
        this.sequence = snapshot.sequence as number
        this.nextPart = 0
        this.emit({ type: 'output', text: typeof snapshot.scrollback === 'string' ? snapshot.scrollback : '', reset: true })
        if (snapshot.alive === false) throw new Exited()
        continue
      }
      if (envelope.type !== 'thread.event' || !isObject(envelope.body)) continue
      const { type, data } = envelope.body
      if (!isObject(data)) continue
      if (data.ptyId !== this.ptyId) throw new NetError('forbidden', 'The terminal sent output that is not its own.')
      // Output from before the snapshot was taken is already in its scrollback.
      if (this.sequence === undefined) continue
      if (type === 'pty.exit') throw new Exited()
      if (type !== 'pty.data') continue
      const position = data.sequence
      const part = data.part ?? 0
      const parts = data.parts ?? 1
      if (!Number.isSafeInteger(position) || !Number.isSafeInteger(part) || !Number.isSafeInteger(parts) || typeof data.data !== 'string') throw bad('the terminal output')
      if ((position as number) <= this.sequence) continue
      if (position !== this.sequence + 1 || part !== this.nextPart || (part as number) >= (parts as number)) throw bad('the terminal output')
      this.emit({ type: 'output', text: data.data, reset: false })
      this.nextPart += 1
      if (this.nextPart === parts) {
        this.sequence = position as number
        this.nextPart = 0
      }
    }
  }

  /** Sends this generation's input in order; a failure starts the next generation, which drops what is left. */
  private async drain(generation: number): Promise<void> {
    if (this.sending) return
    this.sending = true
    try {
      while (this.actions.length && generation === this.generation && !this.stopped) {
        const action = this.actions.shift()!
        this.seq += 1
        const params = { threadId: this.threadId, ptyId: this.ptyId, seq: this.seq }
        if (action.kind === 'write') await routedCall(this.link, 'pty.write', { ...params, data: action.data })
        else await routedCall(this.link, 'pty.resize', { ...params, cols: action.cols, rows: action.rows })
      }
    } catch (error) {
      if (generation === this.generation && !this.stopped) this.fail(error)
    } finally {
      this.sending = false
    }
    if (this.actions.length && this.accepts(this.generation)) void this.drain(this.generation)
  }

  private fail(error: unknown): void {
    if (this.stopped) return
    if (error instanceof Exited || (error instanceof NetError && error.code === 'pty_not_found')) {
      this.stop()
      this.emit({ type: 'exited' })
      return
    }
    const final = (error instanceof NetError && FINAL_CODES.has(error.code)) || this.link.state === 'closed'
    this.endGeneration()
    this.emit({ type: 'paused', message: this.link.state === 'closed' ? 'The connection to the computer closed.' : terminalMessage(error), final })
    if (final) return this.stop()
    // Try again soon, or as soon as the connection is back.
    this.waiting = true
    this.retry = setTimeout(() => void this.open(), this.retryMs)
    this.offState ??= this.link.onStateChange((state) => {
      if (state === 'open' && this.waiting && !this.stopped) {
        clearTimeout(this.retry)
        void this.open()
      }
    })
  }
}
