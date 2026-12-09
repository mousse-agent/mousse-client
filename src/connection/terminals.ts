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
/** UTF-8 bytes of input that may wait to be sent, as on Mousse Mobile. */
export const INPUT_LIMIT = 512 * 1024
/** How long a new subscription may take to catch up, as on Mousse Mobile. */
const CATCH_UP_MS = 20_000
/** Output chunks held while waiting for a gap to fill. */
const EARLY_LIMIT = 256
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
  /** Attaching again at once, with nothing to say: input waits for the next `ready`. */
  | { type: 'connecting' }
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
  /**
   * Whether this phone can use the thread's terminals on this computer: the computer has the routed terminal rows,
   * and lets this phone call them (they need the computer grant, which phones are not given by default).
   */
  supported(threadId: string): Promise<boolean>
  list(threadId: string): Promise<TerminalRow[]>
  /** Opens a shell in the thread's folder; resolves with its id. */
  create(threadId: string): Promise<string>
  kill(threadId: string, ptyId: string): Promise<void>
  /**
   * Types `text` into a terminal without showing it (a quick action's command, into the terminal it just opened),
   * numbered after the input the computer already has from this phone.
   */
  type(threadId: string, ptyId: string, text: string): Promise<void>
  attach(threadId: string, ptyId: string, onEvent: (event: TerminalEvent) => void): TerminalAttachment
}

type Link = Pick<SessionLink, 'state' | 'onStateChange' | 'rpc' | 'subscribe' | 'snapshot'>

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isHead = (value: unknown): value is StreamHead =>
  isObject(value) && Number.isSafeInteger(value.epoch) && Number.isSafeInteger(value.seq)
const bad = (what: string) => new NetError('bad_request', `The computer sent an unexpected answer to ${what}.`)

/** Whether a reply is a routed envelope (`{ ok: true, result }`, `{ ok: true, paged }`, `{ ok: false, error }`). */
export function isRoutedEnvelope(reply: Record<string, unknown>): boolean {
  return (reply.ok === true && ('result' in reply || 'paged' in reply)) || (reply.ok === false && 'error' in reply)
}

/**
 * Answers a routed call. A Mousse net link hands over the envelope (`{ ok: true, result }` or `{ ok: false, error }`);
 * an engine link (RoutedSessionLink) has already unwrapped it, and hands over the result itself or throws the refusal.
 */
export async function routedCall(link: Pick<Link, 'rpc'>, method: string, params: Record<string, unknown>, options?: RpcOptions): Promise<Record<string, unknown>> {
  const reply = await link.rpc(`routed.${method}`, params, options)
  if (!isObject(reply)) throw bad(method)
  if (!isRoutedEnvelope(reply)) return reply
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

/**
 * The computer refused because terminals, like every routed thread call, need the grant it gives its other computers
 * ("Works on threads"); a phone does not get it.
 */
export function needsComputerGrant(error: unknown): boolean {
  return error instanceof NetError && error.code === 'forbidden' && error.reason === 'capability'
}

export function terminalMessage(error: unknown): string {
  if (error instanceof NetError) {
    if (needsComputerGrant(error)) return 'Terminals need this phone to have the access this computer gives its other computers. Phones don’t have it, so use the terminal on the computer.'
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

  async supported(threadId: string): Promise<boolean> {
    const routed = await this.routed()
    if (!routed || !['pty.list', 'pty.create', 'pty.kill', 'pty.lookup', 'pty.write', 'pty.resize', 'stream.open', 'stream.close'].every((row) => row in routed)) return false
    // `net.info` lists the rows whether or not this phone may call them: ask once, so a phone without the grant is
    // not offered a screen that can only be refused.
    try {
      await this.list(threadId)
      return true
    } catch (error) {
      if (needsComputerGrant(error)) return false
      throw error
    }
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

  async type(threadId: string, ptyId: string, text: string): Promise<void> {
    const found = await routedCall(this.link, 'pty.lookup', { threadId, ptyId })
    if (found.alive === false) throw new NetError('pty_not_found', 'The terminal closed.')
    if (found.alive !== true || !Number.isSafeInteger(found.lastSeq)) throw bad('pty.lookup')
    let seq = found.lastSeq as number
    for (const data of splitInput(text)) {
      seq += 1
      const reply = await routedCall(this.link, 'pty.write', { threadId, ptyId, seq, data })
      if (reply.duplicate === true) throw new NetError('outcome_uncertain', UNCERTAIN)
    }
  }

  private readonly streams = new StreamClaims()

  attach(threadId: string, ptyId: string, onEvent: (event: TerminalEvent) => void): TerminalAttachment {
    const attached = new AttachedTerminal(this.link, threadId, ptyId, onEvent, { streams: this.streams })
    attached.start()
    return attached
  }
}

/** One open of a terminal's stream on the computer, which keeps one per device and terminal. */
interface Claim {
  key: string
  /** Its `stream.open` on its way: settles once that open answered and, if its attach ended meanwhile, was closed. */
  opening?: Promise<void>
}

/**
 * Who holds each terminal's stream on this phone. The computer keys the stream by caller and terminal, so a close
 * from an attach that was replaced would close its replacement: only the current holder closes, and a new open waits
 * for a close already on its way.
 */
export class StreamClaims {
  private readonly holders = new Map<string, Claim>()
  private readonly closing = new Map<string, Promise<void>>()

  /**
   * Waits for a close of `key` on its way, and for an earlier holder's open still on its way (an attach that ended
   * meanwhile closes what that open made), then holds it; an earlier holder no longer closes it.
   */
  async take(key: string): Promise<Claim> {
    for (;;) {
      const closing = this.closing.get(key)
      if (closing) {
        await closing
        continue
      }
      const opening = this.holders.get(key)?.opening
      if (opening) {
        await opening
        continue
      }
      break
    }
    const claim: Claim = { key }
    this.holders.set(key, claim)
    return claim
  }

  holds(claim: Claim): boolean {
    return this.holders.get(claim.key) === claim
  }

  /** Lets go of `claim`; closes the stream only while it is still the holder. */
  release(claim: Claim, close: () => Promise<unknown>): void {
    if (!this.holds(claim)) return
    this.holders.delete(claim.key)
    const done: Promise<void> = close().then(
      () => undefined,
      () => undefined,
    ).finally(() => {
      if (this.closing.get(claim.key) === done) this.closing.delete(claim.key)
    })
    this.closing.set(claim.key, done)
  }
}

type Action = { kind: 'write'; data: string; bytes: number } | { kind: 'resize'; cols: number; rows: number }

/** Thrown inside one generation: the terminal ended, so nothing is retried. */
class Exited extends Error {}

/** The computer had already applied an input number it was sent: what this phone typed may or may not have arrived. */
const UNCERTAIN = 'Some of what you typed may not have reached the terminal. Check it before typing again.'

const NODE_ID = /^nod_[0-9abcdefghjkmnpqrstvwxyz]{26}$/
const STREAM_ID = /^str_[0-9abcdefghjkmnpqrstvwxyz]{26}$/
const utf8Length = (text: string): number => new TextEncoder().encode(text).length

export interface AttachOptions {
  streams?: StreamClaims
  retryMs?: number
  /** How long a new subscription may take to catch up before the attach is tried again. */
  catchUpMs?: number
}

/** One attach of one terminal, reopened on each new generation until it exits, fails for good or is stopped. */
/** An attach made again at once after its path went away allows the next only this long after. */
export const REATTACH_HEALTHY_MS = 30_000

export class AttachedTerminal implements TerminalAttachment {
  private generation = 0
  private ready = false
  private stopped = false
  private seq = 0
  private actions: Action[] = []
  /** UTF-8 bytes of the input waiting to be sent. */
  private queuedBytes = 0
  private sending = false
  private unsubscribe?: () => void
  private stream?: string
  private claim?: Claim
  private retry?: ReturnType<typeof setTimeout>
  private catchUp?: ReturnType<typeof setTimeout>
  private offState?: () => void
  /** Cancels the current generation's calls; its input is never sent again once aborted. */
  private abort?: AbortController
  /** The params of this generation's input calls still in flight, emptied when the generation ends. */
  private inFlight = new Set<Record<string, unknown>>()
  /** A failed generation waits to be tried again. */
  private waiting = false
  /** The generation whose output is being followed, and where it is in the terminal's numbered output. */
  private sequence?: number
  private nextPart = 0
  /** Numbered output that arrived ahead of a gap, by `<sequence>:<part>`. */
  private early = new Map<string, { position: number; part: number; parts: number; text: string }>()
  private assembler?: SnapshotAssembler
  private authority?: string
  private readonly streams: StreamClaims
  private readonly retryMs: number
  private readonly catchUpMs: number

  constructor(
    private readonly link: Link,
    private readonly threadId: string,
    private readonly ptyId: string,
    private readonly emit: (event: TerminalEvent) => void,
    options: AttachOptions = {},
  ) {
    this.streams = options.streams ?? new StreamClaims()
    this.retryMs = options.retryMs ?? RETRY_MS
    this.catchUpMs = options.catchUpMs ?? CATCH_UP_MS
  }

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
    // Nothing is queued while the connection is not open: the connection would hold it and could send it on a new path.
    if (!this.accepts(generation) || !data || this.link.state !== 'open') return false
    const bytes = utf8Length(data)
    if (this.queuedBytes + bytes > INPUT_LIMIT) return false
    for (const part of splitInput(data)) this.actions.push({ kind: 'write', data: part, bytes: utf8Length(part) })
    this.queuedBytes += bytes
    void this.drain(generation)
    return true
  }

  resize(generation: number, cols: number, rows: number): boolean {
    if (!this.accepts(generation) || this.link.state !== 'open' || !Number.isFinite(cols) || !Number.isFinite(rows)) return false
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

  /**
   * Leaves the current generation: its queued input is dropped, its calls cancelled and its stream closed. A call the
   * connection would send again after a lost path carries the same params object: emptied here, the computer refuses
   * it (`ptyId` and `seq` are required), so input never reaches the terminal after its screen let go.
   */
  private endGeneration(): void {
    this.ready = false
    this.actions = []
    this.queuedBytes = 0
    this.abort?.abort()
    this.abort = undefined
    for (const params of this.inFlight) for (const key of Object.keys(params)) delete params[key]
    this.inFlight.clear()
    clearTimeout(this.retry)
    clearTimeout(this.catchUp)
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.stream = undefined
    // A claim whose open is still on its way is let go of when that open answers (see `open`): closing now could reach
    // the computer before the open does and leave the stream open.
    if (this.claim && !this.claim.opening) this.releaseClaim(this.claim)
    this.claim = undefined
  }

  private releaseClaim(claim: Claim): void {
    const link = this.link
    this.streams.release(claim, () =>
      link.state === 'open' ? routedCall(link, 'stream.close', this.target, { deadlineMs: CLOSE_DEADLINE_MS }) : Promise.resolve(),
    )
  }

  /** When the terminal last attached again at once after its path went away. */
  private reattachedAt = -Infinity

  private async open(): Promise<void> {
    if (this.stopped) return
    this.waiting = false
    this.endGeneration()
    const generation = ++this.generation
    this.abort = new AbortController()
    const signal = this.abort.signal
    const current = () => !this.stopped && generation === this.generation
    try {
      const found = await routedCall(this.link, 'pty.lookup', { threadId: this.threadId, ptyId: this.ptyId }, { signal })
      if (!current()) return
      if (found.alive === false) throw new Exited()
      if (found.alive !== true || found.ptyId !== this.ptyId || (found.threadId !== undefined && found.threadId !== this.threadId) || !Number.isSafeInteger(found.lastSeq))
        throw bad('pty.lookup')
      this.seq = found.lastSeq as number
      const claim = await this.streams.take(this.ptyId)
      if (!current()) return this.releaseClaim(claim)
      this.claim = claim
      let opened: Record<string, unknown> | undefined
      let failure: unknown
      const opening = routedCall(this.link, 'stream.open', this.target).then(
        (value) => { opened = value },
        (error: unknown) => { failure = error },
      ).then(() => {
        claim.opening = undefined
        // The attach ended while its open was on its way: close what it opened, unless a newer attach holds it.
        if (!current()) this.releaseClaim(claim)
      })
      claim.opening = opening
      await opening
      if (!current()) return
      if (failure !== undefined || !opened) throw failure ?? bad('stream.open')
      const descriptor = opened.descriptor
      if (
        opened.kind !== 'terminal' ||
        opened.subject !== this.subject ||
        !isObject(descriptor) ||
        descriptor.kind !== 'node.thread' ||
        typeof descriptor.id !== 'string' ||
        !STREAM_ID.test(descriptor.id) ||
        typeof descriptor.authority !== 'string' ||
        !NODE_ID.test(descriptor.authority)
      )
        throw bad('stream.open')
      this.stream = descriptor.id
      this.authority = descriptor.authority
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
    this.early.clear()
    this.nextPart = 0
    this.assembler = new SnapshotAssembler(this.subject)
    this.receive(snapshot.records)
    if (this.sequence === undefined) throw bad('snapshot.get')
    const live = () => !this.stopped && generation === this.generation
    // A subscription that never catches up is tried again, as any other failure.
    this.catchUp = setTimeout(() => {
      if (live() && !this.ready) this.fail(new NetError('deadline_exceeded'))
    }, this.catchUpMs)
    this.unsubscribe = this.link.subscribe(stream, snapshot.target, {
      records: (records) => {
        if (!live()) return
        try {
          this.receive(records)
        } catch (error) {
          this.fail(error)
        }
      },
      caughtUp: () => {
        if (!live() || this.ready) return
        clearTimeout(this.catchUp)
        this.ready = true
        this.emit({ type: 'ready', generation })
      },
      // Read again through the delayed retry, so a computer that keeps asking cannot make it spin.
      snapshotRequired: () => {
        if (live()) this.fail(new NetError('snapshot_required', 'The terminal is catching up.'))
      },
      ended: (error) => {
        if (!live()) return
        this.unsubscribe = undefined
        // Only the path this stream ran on went away (a relay leg retired after a direct path took over) while the
        // computer stays connected: attach again at once, with no paused line. Once per `REATTACH_HEALTHY_MS`; a loss
        // sooner after that takes the paused line and the usual delay.
        const now = Date.now()
        // Input sent or waiting would be dropped by the new attach: that pauses, so it is not lost unseen.
        const quiet = this.inFlight.size === 0 && this.actions.length === 0
        if (quiet && this.ready && now - this.reattachedAt >= REATTACH_HEALTHY_MS && this.link.state === 'open' && error instanceof NetError && error.code === 'peer_offline') {
          this.reattachedAt = now
          this.emit({ type: 'connecting' })
          void this.open()
          return
        }
        this.fail(error)
      },
    })
  }

  /** Applies records in order: the terminal's snapshot resets the screen, numbered output is added once. */
  private receive(records: StreamRecord[]): void {
    const foreign = () => new NetError('forbidden', 'The terminal sent output that is not its own.')
    for (const record of records) {
      const { envelope } = record
      if (envelope.stream !== this.stream || envelope.author?.node !== this.authority) throw foreign()
      const body = envelope.body
      // Every record of this stream is about this terminal: a snapshot part or event naming another is refused.
      if (envelope.type.startsWith('thread.') && (!isObject(body) || body.threadId !== this.subject)) throw foreign()
      const snapshot = this.assembler!.apply([record])
      if (snapshot !== undefined) {
        if (
          !isObject(snapshot) ||
          snapshot.kind !== 'mousse.terminal' ||
          snapshot.version !== 1 ||
          snapshot.threadId !== this.threadId ||
          snapshot.ptyId !== this.ptyId ||
          !Number.isSafeInteger(snapshot.sequence)
        )
          throw foreign()
        this.sequence = snapshot.sequence as number
        this.nextPart = 0
        this.early.clear()
        this.emit({ type: 'output', text: typeof snapshot.scrollback === 'string' ? snapshot.scrollback : '', reset: true })
        if (snapshot.alive === false) throw new Exited()
        continue
      }
      if (envelope.type !== 'thread.event' || !isObject(body)) continue
      const { type, data } = body
      if (!isObject(data)) continue
      if (data.ptyId !== this.ptyId) throw foreign()
      // Output from before the snapshot was taken is already in its scrollback.
      if (this.sequence === undefined) continue
      if (type === 'pty.exit') throw new Exited()
      if (type !== 'pty.data') continue
      const position = data.sequence
      const part = data.part ?? 0
      const parts = data.parts ?? 1
      if (!Number.isSafeInteger(position) || !Number.isSafeInteger(part) || !Number.isSafeInteger(parts) || typeof data.data !== 'string') throw bad('the terminal output')
      if ((position as number) <= this.sequence) continue
      if ((part as number) < 0 || (part as number) >= (parts as number)) throw bad('the terminal output')
      const chunk = { position: position as number, part: part as number, parts: parts as number, text: data.data }
      if (chunk.position === this.sequence + 1 && chunk.part === this.nextPart) {
        this.show(chunk)
        // Output that came ahead of the replay filling its gap follows on now.
        for (let next = this.early.get(this.nextKey()); next; next = this.early.get(this.nextKey())) {
          this.early.delete(this.nextKey())
          this.show(next)
        }
      } else {
        // Ahead of what is shown: held until the gap fills, within a bound; past it the attach reads everything again.
        if (this.early.size >= EARLY_LIMIT) throw bad('the terminal output')
        this.early.set(`${chunk.position}:${chunk.part}`, chunk)
      }
    }
  }

  private nextKey(): string {
    return `${this.sequence! + 1}:${this.nextPart}`
  }

  private show(chunk: { position: number; parts: number; text: string }): void {
    this.emit({ type: 'output', text: chunk.text, reset: false })
    this.nextPart += 1
    if (this.nextPart === chunk.parts) {
      this.sequence = chunk.position
      this.nextPart = 0
    }
  }

  /** Sends this generation's input in order; a failure starts the next generation, which drops what is left. */
  private async drain(generation: number): Promise<void> {
    if (this.sending) return
    this.sending = true
    const signal = this.abort?.signal
    try {
      while (this.actions.length && generation === this.generation && !this.stopped && signal && !signal.aborted && this.link.state === 'open') {
        const action = this.actions.shift()!
        this.seq += 1
        const params: Record<string, unknown> = { threadId: this.threadId, ptyId: this.ptyId, seq: this.seq }
        if (action.kind === 'write') params.data = action.data
        else Object.assign(params, { cols: action.cols, rows: action.rows })
        this.inFlight.add(params)
        try {
          const reply = await routedCall(this.link, action.kind === 'write' ? 'pty.write' : 'pty.resize', params, { signal })
          // The computer had this number already (a resend, or another attach used it): stop, and number again from
          // where the computer is, as Mousse Mobile does.
          if (reply.duplicate === true) throw new NetError('outcome_uncertain', UNCERTAIN)
        } finally {
          this.inFlight.delete(params)
          // Counted until the computer answers, so input in flight counts against the limit too.
          if (action.kind === 'write' && generation === this.generation) this.queuedBytes -= action.bytes
        }
      }
    } catch (error) {
      if (generation === this.generation && !this.stopped) this.fail(error)
    } finally {
      this.sending = false
    }
    // Input left when the connection dropped is not kept for a new path: it is dropped.
    if (this.link.state !== 'open' && generation === this.generation) {
      this.actions = []
      this.queuedBytes = 0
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
