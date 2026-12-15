// The phone's end of a browser hold's input channel, as the desktop's (mousse `browserInputChannel.ts`): each input the
// person makes gets the hold's next number and the picture it was made on, goes to the computer in order
// (`browser.view.send`), and stays until the computer answers it.
//
// - Numbered once, per hold, from the hold's `lastSeq` + 1. A new hold starts a new sender: numbers never carry over.
// - A pointer move or a scroll waits `MERGE_MS` to merge with the next of its kind; anything else goes at once.
// - At most `MAX_UNANSWERED` wait for an answer; past that, a new input is refused here at once.
// - An answer `gap` or `busy` (the computer did not use the number) sends it again, backing off. `invalid` and
//   `dropped` settle it: it is never sent again. A call that failed on the way goes again with the same number, which
//   the computer answers as a duplicate if it took it already: an uncertain input is never sent as a new one.
// - Nothing answered for `UNREACHABLE_AFTER_MS`: health `unreachable` ("Can't reach the page"). An input unanswered for
//   `GIVE_UP_AFTER_MS` is dropped and its number goes as a skip, so the computer's count never waits on a hole.
// - No outbox: `close()` (the hold ended, or the link dropped) drops everything waiting, and nothing is sent later.

/** One input of a person on the page (the desktop's `WatchedBrowserInput`): its `kind`, and the rest as the kind says. */
export type BrowserInput = { kind: string } & Record<string, unknown>

/** One numbered input of a hold, or a number to skip (`WatchedBrowserSent`). */
/** `focus`: for `type`, `compose` and `paste`, the focus generation the text was typed for (the computer refuses it once that moved on). */
export type BrowserSent = { seq: number; picture?: number; focus?: number; input: BrowserInput } | { seq: number; skip: true }

/** The computer's answer to one numbered input (`WatchedBrowserAck`). */
export interface BrowserAck {
  seq: number
  status: 'applied' | 'duplicate' | 'refused'
  reason?: string
  text?: string
  /** A press that opened a native dropdown: its list, for the phone to draw (`BrowserSelectPicker`). */
  picker?: BrowserSelectPicker
  /** The field that has the keyboard after this input (`WatchedBrowserFocus`). */
  focus?: BrowserFocus
}

/** What kind of field has the keyboard in the page, and its generation (`BrowserFocus`): never its value or name. */
export interface BrowserFocus {
  kind: 'text' | 'password' | 'textarea' | 'contenteditable' | 'none'
  generation: number
}

/** A native `<select>`'s list as the computer sends it with an ack: a browser without a window never draws it. */
export interface BrowserSelectPicker {
  options: Array<{ index: number; label: string; group?: string; disabled?: true }>
  selected: number
}

export type InputHealth = 'ok' | 'sending' | 'unreachable'

/** Half a second unanswered: sending. */
export const SENDING_AFTER_MS = 500
/** Three seconds unanswered: "Can't reach the page". */
export const UNREACHABLE_AFTER_MS = 3_000
/** Ten seconds unanswered: the input is dropped (its number skipped). */
export const GIVE_UP_AFTER_MS = 10_000
/** How long a move or a scroll waits to merge with the next. */
export const MERGE_MS = 25
/** What an input given up on says: sent but never answered, or never sent at all. */
export const NOT_CONFIRMED_TEXT = 'Not confirmed: the page didn’t answer in time'
export const NOT_SENT_TEXT = 'Not sent: the page didn’t answer in time'
/** The most inputs waiting for an answer. */
export const MAX_UNANSWERED = 24
/** The most inputs one call carries (the desktop's `MAX_WATCHED_BROWSER_SENT`). */
export const MAX_SENT_PER_CALL = 64
const RESEND_FIRST_MS = 250
const RESEND_MAX_MS = 4_000

type Timer = { clear(): void }

export interface InputSenderOptions {
  /** Sends a batch of the hold (`browser.view.send`); resolves with the computer's answers. */
  send(inputs: BrowserSent[]): Promise<{ acks: BrowserAck[]; lastSeq: number }>
  /** The hold's last number when it was taken: numbering goes on after it. */
  lastSeq?: number
  health?(health: InputHealth): void
  /** An input was answered (or dropped, or refused here). */
  answered?(ack: BrowserAck, input: BrowserInput): void
  now?(): number
  setTimer?(fn: () => void, ms: number): Timer
}

interface Entry {
  seq: number
  picture?: number
  /** The focus generation typed text was made for. */
  focus?: number
  input?: BrowserInput
  skip?: boolean
  at: number
  sent: boolean
  /** Sent at least once: its number may already be applied, so what it carries never changes again. */
  tried?: boolean
  notBefore: number
  backoff: number
  settled?: boolean
  resolve(ack: BrowserAck): void
  done: Promise<BrowserAck>
}

const defaultTimer = (fn: () => void, ms: number): Timer => {
  const timer = setTimeout(fn, ms)
  return { clear: () => clearTimeout(timer) }
}

const merges = (last: BrowserInput, next: BrowserInput): boolean =>
  (last.kind === 'pointer' && next.kind === 'pointer' && last.type === 'move' && next.type === 'move' && last.buttons === next.buttons) ||
  (last.kind === 'scroll' && next.kind === 'scroll') ||
  (last.kind === 'compose' && next.kind === 'compose')

const merged = (last: BrowserInput, next: BrowserInput): BrowserInput =>
  last.kind === 'scroll' ? { ...next, deltaX: Number(last.deltaX ?? 0) + Number(next.deltaX ?? 0), deltaY: Number(last.deltaY ?? 0) + Number(next.deltaY ?? 0) } : next

const waits = (input: BrowserInput): boolean => (input.kind === 'pointer' && input.type === 'move') || input.kind === 'scroll' || input.kind === 'compose'

export class BrowserInputSender {
  private next: number
  private readonly entries: Entry[] = []
  private flushTimer?: Timer
  private healthTimer?: Timer
  private retryTimer?: Timer
  private inFlight = 0
  private state: InputHealth = 'ok'
  private closed = false
  private localSeq = 0
  private readonly now: () => number
  private readonly setTimer: (fn: () => void, ms: number) => Timer

  constructor(private readonly options: InputSenderOptions) {
    this.next = (options.lastSeq ?? 0) + 1
    this.now = options.now ?? Date.now
    this.setTimer = options.setTimer ?? defaultTimer
  }

  get health(): InputHealth {
    return this.state
  }

  /** Inputs not answered yet. */
  get unanswered(): number {
    return this.entries.length
  }

  /** The person's input, made on picture `picture`: numbered (or merged into the one before it) and on its way, or refused here. */
  push(input: BrowserInput, picture?: number, focus?: number): { seq: number; done: Promise<BrowserAck> } {
    if (this.closed) return this.refuseHere(input, 'not-held', 'You don’t have control now')
    const last = this.entries.at(-1)
    // Merged only into one never sent: a retry goes under the same number, which the computer may already have applied.
    if (last?.input && !last.tried && !last.skip && last.focus === focus && merges(last.input, input)) {
      last.input = merged(last.input, input)
      if (picture !== undefined) last.picture = picture
      this.schedule(input)
      return { seq: last.seq, done: last.done }
    }
    if (this.entries.length >= MAX_UNANSWERED) {
      this.setHealth('unreachable')
      return this.refuseHere(input, 'busy', 'Not sent: the page isn’t taking input now')
    }
    const entry = this.entry(this.next++, input, picture)
    if (focus !== undefined) entry.focus = focus
    this.entries.push(entry)
    this.schedule(input)
    this.watchHealth()
    return { seq: entry.seq, done: entry.done }
  }

  /** Settles once every input taken so far is answered (or refused): what a Resume waits for first. */
  drained(): Promise<void> {
    return Promise.all(this.entries.filter((entry) => entry.input).map((entry) => entry.done)).then(() => undefined)
  }

  /** The hold ended or the link dropped: everything waiting is refused here and nothing more is sent, ever. */
  close(text = 'You don’t have control now'): void {
    if (this.closed) return
    this.closed = true
    this.flushTimer?.clear()
    this.healthTimer?.clear()
    this.retryTimer?.clear()
    for (const entry of this.entries.splice(0)) this.settle(entry, { seq: entry.seq, status: 'refused', reason: 'not-held', text })
    this.setHealth('ok')
  }

  private entry(seq: number, input: BrowserInput | undefined, picture?: number): Entry {
    let resolve!: (ack: BrowserAck) => void
    const done = new Promise<BrowserAck>((settle) => { resolve = settle })
    return { seq, at: this.now(), sent: false, notBefore: 0, backoff: 0, resolve, done, ...(input ? { input } : { skip: true, settled: true }), ...(picture !== undefined ? { picture } : {}) }
  }

  private refuseHere(input: BrowserInput, reason: string, text: string): { seq: number; done: Promise<BrowserAck> } {
    const ack: BrowserAck = { seq: --this.localSeq, status: 'refused', reason, text }
    this.options.answered?.(ack, input)
    return { seq: ack.seq, done: Promise.resolve(ack) }
  }

  private settle(entry: Entry, ack: BrowserAck): void {
    if (entry.settled || !entry.input) return
    entry.settled = true
    entry.resolve(ack)
    this.options.answered?.(ack, entry.input)
  }

  private schedule(input: BrowserInput): void {
    if (this.flushTimer && waits(input)) return
    this.flushTimer?.clear()
    this.flushTimer = this.setTimer(() => {
      this.flushTimer = undefined
      this.flush()
    }, waits(input) ? MERGE_MS : 0)
  }

  /** Sends what is not sent yet, in order, up to the first that must still wait. */
  private flush(): void {
    if (this.closed) return
    const now = this.now()
    const due: Entry[] = []
    for (const entry of this.entries) {
      if (entry.sent) continue
      if (entry.notBefore > now) {
        this.retryAfter(entry.notBefore - now)
        break
      }
      due.push(entry)
    }
    for (let at = 0; at < due.length; at += MAX_SENT_PER_CALL) this.call(due.slice(at, at + MAX_SENT_PER_CALL))
  }

  private call(batch: Entry[]): void {
    for (const entry of batch) {
      entry.sent = true
      entry.tried = true
    }
    this.inFlight += 1
    const sent: BrowserSent[] = batch.map((entry) => (entry.skip || !entry.input
      ? { seq: entry.seq, skip: true }
      : { seq: entry.seq, ...(entry.picture !== undefined ? { picture: entry.picture } : {}), ...(entry.focus !== undefined ? { focus: entry.focus } : {}), input: entry.input }))
    void this.options.send(sent).then(({ acks, lastSeq }) => {
      this.inFlight -= 1
      if (this.closed) return
      let gap = false
      const now = this.now()
      for (const ack of acks) {
        const entry = this.entries.find((candidate) => candidate.seq === ack.seq)
        if (!entry) continue
        if (ack.status === 'refused' && (ack.reason === 'gap' || ack.reason === 'busy')) {
          // Not used: it goes again, backing off.
          gap ||= ack.reason === 'gap'
          entry.sent = false
          entry.backoff = entry.backoff ? Math.min(RESEND_MAX_MS, entry.backoff * 2) : RESEND_FIRST_MS
          entry.notBefore = now + (ack.reason === 'gap' && entry.backoff === RESEND_FIRST_MS ? 0 : entry.backoff)
          continue
        }
        // Applied, a duplicate, or refused for good (`invalid`, `dropped`, `page-changed`, ...): never sent again.
        this.entries.splice(this.entries.indexOf(entry), 1)
        this.settle(entry, ack)
      }
      if (gap) this.fillHoles(lastSeq)
      this.watchHealth()
      this.flush()
    }, () => {
      this.inFlight -= 1
      if (this.closed) return
      // Not known to have arrived: it goes again under the same number, which the computer takes once.
      for (const entry of batch) if (this.entries.includes(entry)) {
        entry.sent = false
        entry.backoff = entry.backoff ? Math.min(RESEND_MAX_MS, entry.backoff * 2) : RESEND_FIRST_MS * 2
        entry.notBefore = this.now() + entry.backoff
      }
      this.watchHealth()
      this.flush()
    })
  }

  /** Numbers between the computer's last and the first still here were lost on the way: each goes as a skip. */
  private fillHoles(lastSeq: number): void {
    const first = this.entries[0]?.seq
    if (first === undefined || lastSeq + 1 >= first) return
    const holes: Entry[] = []
    for (let seq = lastSeq + 1; seq < first; seq += 1) holes.push(this.entry(seq, undefined))
    this.entries.unshift(...holes)
  }

  private retryAfter(ms: number): void {
    if (this.retryTimer) return
    this.retryTimer = this.setTimer(() => {
      this.retryTimer = undefined
      this.flush()
    }, Math.max(0, ms))
  }

  /** Health follows the oldest input not answered; one waiting `GIVE_UP_AFTER_MS` is dropped and skipped. */
  private watchHealth(): void {
    this.healthTimer?.clear()
    this.healthTimer = undefined
    if (this.closed) return
    const now = this.now()
    for (const entry of this.entries) {
      if (entry.skip || now - entry.at < GIVE_UP_AFTER_MS) continue
      // Sent once already, it may have arrived: the page just never confirmed it. Never tried: it was not sent.
      this.settle(entry, { seq: entry.seq, status: 'refused', reason: 'dropped', text: entry.tried ? NOT_CONFIRMED_TEXT : NOT_SENT_TEXT })
      entry.skip = true
      entry.sent = false
      entry.notBefore = 0
      // Its time stays as it was: health stays unreachable until a reply takes the skip away.
    }
    // Health follows the oldest input still unanswered, a skip too: a new input never makes it look well while an
    // older skip still waits for a reply.
    const oldestOf = (entries: Entry[]) => entries.reduce<Entry | undefined>((best, entry) => (!best || entry.at < best.at ? entry : best), undefined)
    const oldest = oldestOf(this.entries)
    if (!oldest) return this.setHealth('ok')
    const age = now - oldest.at
    this.setHealth(age >= UNREACHABLE_AFTER_MS || this.entries.length >= MAX_UNANSWERED ? 'unreachable' : age >= SENDING_AFTER_MS ? 'sending' : 'ok')
    // The next check: when health would change, or when the oldest input not yet given up on reaches its limit.
    const waits: number[] = []
    if (age < SENDING_AFTER_MS) waits.push(SENDING_AFTER_MS - age)
    else if (age < UNREACHABLE_AFTER_MS) waits.push(UNREACHABLE_AFTER_MS - age)
    const live = oldestOf(this.entries.filter((entry) => !entry.skip))
    if (live) waits.push(GIVE_UP_AFTER_MS - (now - live.at))
    if (!waits.length) return
    this.healthTimer = this.setTimer(() => {
      this.watchHealth()
      this.flush()
    }, Math.max(1, Math.min(...waits)))
  }

  private setHealth(health: InputHealth): void {
    if (this.state === health) return
    this.state = health
    this.options.health?.(health)
  }
}
