// A thread's terminals on its computer: list, open, close and attach to one. Every call is a routed row the desktop
// already answers for other devices (`routed.pty.*`), and what a terminal shows is its own live view (`liveViews.ts`).
// Input and resizes are numbered per attach ("generation"). What was typed for one connection is never sent on the next
// by itself: whoever attached hears what did not go through, and whether it still fits is for them to say.
import { NetError } from '../net/errors'
import type { LiveBatch } from '../net/live'
import type { LiveState } from '../net/liveReader'
import type { RpcOptions, SessionLink } from '../net/session'
import type { LiveModel, LiveViews } from './liveViews'
import { isUnreachable } from './types'

/** The desktop's agent id for a plain shell in the thread's folder (mousse/src/shared/types.ts). */
export const PROJECT_SHELL_AGENT_ID = '__project-shell__'
/** Characters per `pty.write`; the desktop takes up to 256,000, and smaller parts keep each frame small. */
const INPUT_PART = 8 * 1024
/** UTF-8 bytes of input that may wait to be sent, as on Mousse Mobile. */
export const INPUT_LIMIT = 512 * 1024
/** A terminal's text kept to draw it again when it is opened again: cut to this once it holds twice as much. */
const KEPT_CHARS = 512 * 1024
const RETRY_MS = 1_000
/** The output says that this phone has the terminal now at most so long after the answer to its asking. */
const TAKES_MS = 500

export interface TerminalRow {
  id: string
  /** The quick action that opened it, or its place among the thread's terminals. */
  label: string
  /** The program it runs now: the shell itself when nothing else does. */
  program?: string
  /** It runs something other than its shell. */
  busy?: boolean
  /** The title its programs gave it, else the folder it was opened in. */
  detail?: string
}

/** What was typed and got no answer, since when (`performance.now()`), and what the terminal printed meanwhile. */
export interface UnsentInput {
  text: string
  since: number
  shown: string
}

/** How many characters a terminal has room for. */
export interface TerminalSize {
  cols: number
  rows: number
}

export type TerminalEvent =
  /**
   * Output to show; `reset` clears what was shown first (the terminal's scrollback follows, last printed for `size`).
   * `past`: it was printed before now, so what it asks the terminal is asked no more.
   */
  | { type: 'output'; text: string; reset: boolean; past: boolean; size?: TerminalSize }
  /**
   * Attached and caught up: input and resizes for this generation go through. `had`: so many characters of the
   * `unsent` text had arrived after all.
   */
  | { type: 'ready'; generation: number; had?: number }
  /**
   * Whether this phone is the screen of the terminal in use, from the output so far on: it answers what programs ask
   * there. Nothing when none is. `size`: what they draw for from there on; absent while this phone takes the terminal,
   * so that it does not show at the other screen's size for that moment.
   */
  | { type: 'used'; here?: boolean; size?: TerminalSize }
  /** Attaching again at once, with nothing to say: input waits for the next `ready`. */
  | { type: 'connecting'; unsent?: UnsentInput }
  /** Not attached now. `final`: it will not try again (no access, or the computer's Mousse is too old). */
  | { type: 'paused'; message: string; final: boolean; unsent?: UnsentInput }
  /** The terminal's shell ended, or the terminal is gone. */
  | { type: 'exited' }

export interface TerminalAttachment {
  /**
   * Types into the terminal; false when `generation` is not the current, ready one or too much waits already. Not
   * `typed`: the answer to what a program asked, which is never handed back, as the program may no longer wait for it.
   */
  write(generation: number, data: string, typed?: boolean): boolean
  /**
   * The size this screen shows the terminal at, which has it while this is the screen in use; false when `generation` is
   * not the current, ready one.
   */
  resize(generation: number, cols: number, rows: number): boolean
  /**
   * The person used the terminal here: it takes this screen's size back from another that was used since. `back`: they
   * came back to the app, whose connection may be gone without its knowing.
   */
  use(back?: boolean): void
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

type Link = Pick<SessionLink, 'state' | 'rpc'>

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const sizeOf = (value: unknown): TerminalSize | undefined =>
  isObject(value) && typeof value.cols === 'number' && typeof value.rows === 'number' ? { cols: value.cols, rows: value.rows } : undefined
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

const lastFolder = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path

/**
 * A terminal's title, short enough for a phone: without the "user@computer:" many shells start it with, and a path as
 * its last folder.
 */
export function terminalTitle(title: string | undefined): string {
  const text = (title ?? '').replace(/^[^\s@:]+@[^\s:]+:\s*/, '').trim()
  return /^(~|\/|[A-Za-z]:\\)\S*$/.test(text) ? lastFolder(text) : text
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

/** Of a pause that ends by itself: without the advice to try again, which a code that came without words carries. */
const interruptedMessage = (error: unknown): string => {
  const message = terminalMessage(error)
  return error instanceof NetError && error.unsaid && message === error.message ? 'The terminal was interrupted.' : message
}

export class SessionTerminals implements ThreadTerminals {
  private routes?: Promise<Record<string, unknown> | undefined>

  constructor(
    private readonly link: Link,
    private readonly views: LiveViews,
  ) {}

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
    if (!routed || !['pty.list', 'pty.create', 'pty.kill', 'pty.lookup', 'pty.write', 'pty.resize'].every((row) => row in routed)) return false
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
      const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined)
      const label = text(entry.label)
      const program = text(entry.program)
      const detail = label ?? (terminalTitle(text(entry.title)) || terminalTitle(text(entry.cwd)))
      return [{ id: entry.ptyId, label: label ?? `Terminal ${index + 1}`, ...(program ? { program, busy: entry.busy === true } : {}), ...(program && detail ? { detail } : {}) }]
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

  attach(threadId: string, ptyId: string, onEvent: (event: TerminalEvent) => void): TerminalAttachment {
    return new AttachedTerminal(this.link, this.views, threadId, ptyId, onEvent)
  }
}

/** What a terminal shows, and whether its shell still runs, for whoever follows it. */
class TerminalScreen implements LiveModel {
  text = ''
  alive = true
  live: LiveState = 'loading'
  error?: NetError
  /** Whether this phone is the screen of the terminal in use, as its computer says; nothing when none is. */
  here?: boolean
  /** The size its programs draw for, that of the screen in use. */
  size?: TerminalSize
  readonly listeners = new Set<{ output(text: string, reset: boolean, past: boolean): void; used(here?: boolean): void; state(): void }>()

  apply(batch: LiveBatch, live: boolean): void {
    if ('full' in batch) {
      const { full } = batch
      if (!isObject(full) || typeof full.scrollback !== 'string') throw bad('the terminal')
      this.alive = full.alive !== false
      this.text = full.scrollback
      this.size = sizeOf(full.size)
      for (const listener of [...this.listeners]) listener.output(this.text, true, true)
      this.used(full)
    } else
      for (const { type, data } of batch.changes) {
        if (type === 'pty.exit') this.alive = false
        if (type === 'pty.used' && isObject(data)) this.used(data)
        if (type !== 'pty.data' || !isObject(data) || typeof data.data !== 'string') continue
        this.text += data.data
        // Cut at a line's end, so no half of a control sequence starts it.
        if (this.text.length > 2 * KEPT_CHARS) this.text = this.text.slice(this.text.indexOf('\n', this.text.length - KEPT_CHARS) + 1)
        for (const listener of [...this.listeners]) listener.output(data.data, false, !live)
      }
    if (!this.alive) for (const listener of [...this.listeners]) listener.state()
  }

  private used({ here, size }: Record<string, unknown>): void {
    this.here = typeof here === 'boolean' ? here : undefined
    this.size = sizeOf(size)
    for (const listener of [...this.listeners]) listener.used(this.here)
  }

  changed(state: LiveState, error?: NetError): void {
    this.live = state
    this.error = error
    for (const listener of [...this.listeners]) listener.state()
  }
}

type Action = { kind: 'write'; data: string; typed: boolean; bytes: number; since: number; shown: string } | ({ kind: 'resize' } & TerminalSize)

/** The computer had already applied an input number it was sent: what this phone typed may or may not have arrived. */
const UNCERTAIN = 'Some of what you typed may not have reached the terminal. Check it before typing again.'

const utf8Length = (text: string): number => new TextEncoder().encode(text).length

/**
 * One attach of one terminal, over whichever link its views have: what it shows stays through a reconnect, and input
 * goes through while it is live, numbered anew each time it becomes so.
 */
export class AttachedTerminal implements TerminalAttachment {
  private generation = 0
  private ready = false
  private stopped = false
  private seq = 0
  private actions: Action[] = []
  /** UTF-8 bytes of the input waiting to be sent. */
  private queuedBytes = 0
  private sending = false
  /** What went out last, until the computer answers. */
  private inFlight?: Action & { seq: number; use?: boolean }
  /** What was on its way when its generation ended. Its number tells whether it arrived. */
  private onItsWay?: { seq: number; length: number; use?: boolean }
  private retry?: ReturnType<typeof setTimeout>
  /** Cancels the current generation's calls; its input is never sent again once aborted. */
  private abort?: AbortController
  /** The size this screen shows the terminal at, and the one the computer knows of. */
  private size?: TerminalSize
  private told?: TerminalSize
  /** The person used it here, as by opening it, and the computer was not told yet. */
  private claims = true
  /** The same, until the output says so: the terminal does not turn small for that moment. */
  private taking = true
  private taken?: ReturnType<typeof setTimeout>
  private readonly screen: TerminalScreen
  private readonly release: () => void

  constructor(
    private readonly link: Link,
    private readonly views: LiveViews,
    private readonly threadId: string,
    private readonly ptyId: string,
    private readonly emit: (event: TerminalEvent) => void,
  ) {
    const { model, release } = views.follow({ kind: 'terminal', threadId, ptyId }, () => new TerminalScreen())
    this.screen = model
    const listener = {
      output: (text: string, reset: boolean, past: boolean) => {
        for (const input of this.unanswered()) input.shown += text
        this.emit({ type: 'output', text, reset, past, ...(reset ? { size: model.size } : {}) })
      },
      used: (here?: boolean) => {
        if (here) this.taking = false
        this.tellUse()
        // The computer may have forgotten this screen, as after a long absence.
        if (here === undefined) this.told = undefined
        this.tellSize()
      },
      state: () => this.look(),
    }
    model.listeners.add(listener)
    this.release = () => {
      model.listeners.delete(listener)
      release()
    }
    if (model.text) emit({ type: 'output', text: model.text, reset: true, past: true, size: model.size })
    this.tellUse()
    this.look()
  }

  private tellUse(): void {
    const { here, size } = this.screen
    this.emit({ type: 'used', here, ...(this.taking ? {} : { size }) })
  }

  /** The computer answered this phone's asking. If its output does not say soon that the phone has it, another screen has. */
  private answered(): void {
    clearTimeout(this.taken)
    this.taken = setTimeout(() => {
      this.taking = false
      this.tellUse()
    }, TAKES_MS)
  }

  /** The link input goes over now. */
  private get at(): Link {
    return this.views.current ?? this.link
  }

  write(generation: number, data: string, typed = true): boolean {
    if (!this.accepts(generation) || !data) return false
    if (typed) this.use()
    const bytes = utf8Length(data)
    if (this.queuedBytes + bytes > INPUT_LIMIT) return false
    for (const part of splitInput(data)) this.actions.push({ kind: 'write', data: part, typed, bytes: utf8Length(part), since: performance.now(), shown: '' })
    this.queuedBytes += bytes
    void this.drain(generation)
    return true
  }

  resize(generation: number, cols: number, rows: number): boolean {
    if (!this.accepts(generation) || this.at.state !== 'open' || !Number.isFinite(cols) || !Number.isFinite(rows)) return false
    const clamp = (value: number, max: number) => Math.min(max, Math.max(2, Math.round(value)))
    this.size = { cols: clamp(cols, 512), rows: clamp(rows, 256) }
    this.tellSize()
    return true
  }

  use(back = false): void {
    if (!back && this.screen.here !== false) return
    this.claims = this.taking = true
    clearTimeout(this.taken)
    this.tellSize()
  }

  /** The terminal has the size of the screen in use: another's stays until the person uses this one. */
  private tellSize(): void {
    const { size, told } = this
    if (!size || !this.accepts(this.generation) || (!this.claims && told?.cols === size.cols && told.rows === size.rows)) return
    this.told = size
    // One that waits becomes this one, unless something typed at that size waits after it.
    const last = this.actions.at(-1)
    if (last?.kind === 'resize') Object.assign(last, size)
    else this.actions.push({ kind: 'resize', ...size })
    void this.drain(this.generation)
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    clearTimeout(this.taken)
    this.endGeneration()
    this.release()
  }

  private accepts(generation: number): boolean {
    return !this.stopped && this.ready && generation !== 0 && generation === this.generation
  }

  /** What was typed and the computer has not answered yet, oldest first. */
  private unanswered() {
    return [this.inFlight, ...this.actions].filter((action) => action?.kind === 'write').filter((input) => input.typed)
  }

  /** Leaves the current generation: its queued input is dropped and its calls cancelled. Hands back what got no answer. */
  private endGeneration(): { unsent?: UnsentInput } {
    const { inFlight } = this
    const [first, ...more] = this.unanswered()
    if (inFlight) this.onItsWay = { seq: inFlight.seq, length: inFlight.kind === 'write' && inFlight.typed ? inFlight.data.length : 0, use: inFlight.use }
    this.generation += 1
    this.ready = false
    this.told = undefined
    this.actions = []
    this.queuedBytes = 0
    this.inFlight = undefined
    this.abort?.abort()
    this.abort = undefined
    clearTimeout(this.retry)
    return first ? { unsent: { text: first.data + more.map((input) => input.data).join(''), since: first.since, shown: first.shown } } : {}
  }

  /** The view's state, as what this attach can do now. */
  private look(): void {
    if (this.stopped) return
    const { alive, live, error } = this.screen
    if (!alive || (live === 'refused' && error?.code === 'stream_unknown')) return this.exited()
    if (live === 'live') return void this.number()
    const typed = this.endGeneration()
    if (live === 'refused') this.emit({ type: 'paused', message: terminalMessage(error), final: true, ...typed })
    else if (live === 'offline') this.emit({ type: 'paused', message: 'The computer is offline.', final: false, ...typed })
    // Of one that only went away the computer's own notice tells.
    else if (error && !isUnreachable(error)) this.emit({ type: 'paused', message: interruptedMessage(error), final: false, ...typed })
    else this.emit({ type: 'connecting', ...typed })
  }

  private exited(): void {
    this.stop()
    this.emit({ type: 'exited' })
  }

  /** Starts a generation: input is numbered from what the computer already has from this phone. */
  private async number(): Promise<void> {
    this.endGeneration()
    const generation = this.generation
    this.abort = new AbortController()
    try {
      const found = await routedCall(this.at, 'pty.lookup', { threadId: this.threadId, ptyId: this.ptyId }, { signal: this.abort.signal })
      if (generation !== this.generation) return
      if (found.alive === false) return this.exited()
      if (found.alive !== true || !Number.isSafeInteger(found.lastSeq)) throw bad('pty.lookup')
      this.seq = found.lastSeq as number
      this.ready = true
      const { onItsWay } = this
      this.onItsWay = undefined
      const arrived = onItsWay && onItsWay.seq <= this.seq
      if (onItsWay?.use) {
        if (arrived) this.answered()
        else this.claims = true
      }
      this.emit({ type: 'ready', generation, ...(arrived ? { had: onItsWay.length } : {}) })
    } catch (error) {
      if (generation === this.generation) this.fail(error)
    }
  }

  /** Sends this generation's input in order; a failure starts the next generation, which drops what is left. */
  private async drain(generation: number): Promise<void> {
    if (this.sending) return
    this.sending = true
    const signal = this.abort?.signal
    try {
      while (this.actions.length && generation === this.generation && signal && !signal.aborted) {
        const action = this.actions.shift()!
        this.seq += 1
        // Only a computer that says which screen is in use knows of `use`: any other gives each size it is told.
        const claims = action.kind === 'resize' && this.claims
        const use = claims && this.screen.here !== undefined
        const params = { threadId: this.threadId, ptyId: this.ptyId, seq: this.seq, ...(action.kind === 'write' ? { data: action.data } : { cols: action.cols, rows: action.rows, ...(use ? { use } : {}) }) }
        this.inFlight = { ...action, seq: this.seq, use }
        if (claims) {
          this.claims = false
          this.taking = use
        }
        const reply = await routedCall(this.at, action.kind === 'write' ? 'pty.write' : 'pty.resize', params, { signal })
        if (generation !== this.generation) break
        // The computer had this number already (another attach used it): stop, and number again from where it is.
        if (reply.duplicate === true) throw new NetError('outcome_uncertain', UNCERTAIN)
        this.inFlight = undefined
        if (use && !this.claims) this.answered()
        // Counted until the computer answers, so input in flight counts against the limit too.
        if (action.kind === 'write') this.queuedBytes -= action.bytes
      }
    } catch (error) {
      if (generation === this.generation) this.fail(error)
    } finally {
      this.sending = false
    }
    if (this.actions.length && this.accepts(this.generation)) void this.drain(this.generation)
  }

  /** Input or its numbering failed while the terminal still shows: it is numbered again soon. */
  private fail(error: unknown): void {
    if (error instanceof NetError && error.code === 'pty_not_found') return this.exited()
    const code = error instanceof NetError ? error.code : ''
    const final = FINAL_CODES.has(code)
    const typed = this.endGeneration()
    // The computer took its number and not the input; or something else had the number, and who can say what arrived?
    if (code === 'rate_limited' || code === 'outcome_uncertain') {
      if (this.onItsWay?.use) {
        this.claims = true
        this.answered()
      }
      this.onItsWay = undefined
    }
    if (code === 'outcome_uncertain' && typed.unsent) typed.unsent.since = -Infinity
    this.emit({ type: 'paused', message: final ? terminalMessage(error) : interruptedMessage(error), final, ...typed })
    if (!final)
      this.retry = setTimeout(() => {
        if (this.screen.live === 'live') void this.number()
      }, RETRY_MS)
  }
}
