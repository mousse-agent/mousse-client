// One computer's outbox: messages and actions sent while its link is down wait here and go, in the order they were
// queued, once it is back. Each thread's messages are a line of their own, so a large file on its way to one holds up
// no other. Each item carries an idempotency key that every attempt reuses, so a send tried again after a dropped
// answer is the same send to the computer, never a second one. While the link is down an item waits, however long that
// takes. It fails only on a real failure: the computer refused it, or was connected for the whole window without an
// answer (see docs/connection.md). A failed item stays here, with what it carried, until the person sends it again
// (`retry`, with the same key) or gives it up (`forget`), so closing a screen never loses it.
import { isLinkDown, isUnreachable, LinkDownError } from './types'
import { subscribeUploads, uploadProgress } from './uploadProgress'

/**
 * A failure on the way to the computer, not a refusal by it: the computer could not be reached or did not answer in
 * time, or another attempt with the same key is still running there (`outcome_uncertain`). The item is tried again
 * with that key, so whichever attempt the computer keeps, it keeps once.
 */
export function failedOnItsWay(error: unknown): boolean {
  return isUnreachable(error) || (error as { code?: unknown } | null)?.code === 'outcome_uncertain'
}

/** A message the person took back while it waited (`forget`): it was not sent, and nothing went wrong. */
export class TakenBackError extends LinkDownError {
  readonly takenBack = true
}

export const isTakenBack = (error: unknown): boolean => error instanceof TakenBackError

export interface OutboxItem<Meta = unknown> {
  /** The idempotency key: the same on every attempt of this item. */
  readonly key: string
  /** What kind of action this is, such as `bot.send`. */
  readonly kind: string
  /** What a screen needs to show the item, or to offer it again after a failure, such as the bot and the text. */
  readonly meta: Meta
  /** Waiting for the link, on its way to the computer now, or failed for real (`error` says why). */
  readonly state: 'waiting' | 'sending' | 'failed'
  readonly error?: string
  /** The failure itself, for a screen that words some failures its own way. */
  readonly cause?: unknown
  readonly queuedAt: number
}

export interface OutboxGate {
  /** A send on an open link can start immediately. */
  openNow?(): boolean
  /**
   * Resolves when the link is open, however long that takes; rejects only when it will not come back by itself (the
   * computer refuses this phone, or needs an update).
   * `retry`: a link already shown as failed may be tried once more, because a person just asked for this item.
   */
  whenOpen(retry: boolean): Promise<unknown>
}

export interface OutboxOptions {
  /** Waits before trying an item again after an attempt that could not reach the computer. */
  retryDelaysMs?: number[]
  /** How long an item may go without an answer, counted only while the computer is connected, before its failure shows. */
  giveUpAfterMs?: number
  /**
   * An attempt that ran this long before it failed, while bytes of its files reached the computer, was getting through:
   * the give-up window starts again. Waiting alone is no progress (a call that ran to its deadline, or whose link
   * dropped while it waited for an answer), so the window goes on.
   */
  longAttemptMs?: number
  /** How long one item keeps trying while the computer is connected, however far its attempts got. */
  maxTryingMs?: number
  /**
   * How long an attempt with files may go on past the give-up window with none of its bytes reaching the computer: a
   * slow upload that keeps moving finishes, a stalled one fails.
   */
  uploadStallMs?: number
}

export const OUTBOX_RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000]
export const OUTBOX_GIVE_UP_MS = 60_000
export const OUTBOX_LONG_ATTEMPT_MS = 5_000
export const OUTBOX_MAX_TRYING_MS = 30 * 60_000
export const OUTBOX_UPLOAD_STALL_MS = 90_000

/** An item that carries files: its attempts are timed by their bytes going up, not by the window alone. */
const carriesFiles = (meta: unknown): boolean => Array.isArray((meta as { files?: unknown } | null)?.files) && ((meta as { files: unknown[] }).files.length > 0)

/** The time an attempt takes is counted in steps this long, so a phone asleep (its timers stopped) counts one at most. */
const LAP_MS = 5_000

/** `work`, or `timeout()` once `left()` (read again after each `spend` of the time that went by) is over. */
function within<T>(work: Promise<T>, left: () => number, spend: (ms: number) => void, timeout: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let last = Date.now()
    const lap = () => {
      const now = Date.now()
      spend(Math.min(Math.max(0, now - last), LAP_MS))
      last = now
    }
    const next = () => { timer = setTimeout(check, Math.min(left(), LAP_MS)) }
    const check = () => {
      lap()
      if (left() > 0) next()
      else reject(timeout())
    }
    const done = () => { clearTimeout(timer); lap() }
    work.then(
      (value) => { done(); resolve(value) },
      (error: unknown) => { done(); reject(error) },
    )
    next()
  })
}

const noAnswerInTime = () => Object.assign(new Error('The computer didn’t answer in time.'), { code: 'deadline_exceeded' })
/** How many answers of items that went are kept for `answer`. */
const OUTBOX_ANSWERS_KEPT = 64

interface Entry {
  item: OutboxItem
  /** Only items of one line wait for each other. */
  line: string
  run: (key: string) => Promise<unknown>
  resolve(value: unknown): void
  reject(error: unknown): void
  /** Set once the computer is seen to hold the item (`confirm`): its attempts stop, and the queue goes on. */
  confirmed?: { value: unknown }
  /** Ends the wait for the item's attempt, with what the computer was seen to hold. */
  settle?(value: unknown): void
}

interface Failed {
  item: OutboxItem
  line: string
  run: (key: string) => Promise<unknown>
}

export class Outbox {
  private readonly queue: Entry[] = []
  private failed: Failed[] = []
  /** What recent items answered, by kind and key: a screen opened after an item went can still show what it became. */
  private readonly answered = new Map<string, unknown>()
  private readonly listeners = new Set<() => void>()
  private snapshot: readonly OutboxItem[] = []
  private readonly draining = new Set<string>()

  constructor(private readonly gate: OutboxGate, private readonly options: OutboxOptions = {}) {}

  /**
   * Queues `run`, called with the item's key on each attempt, behind everything queued before in its `line`. Settles
   * with the first attempt that the computer answered, or with the real failure. A key already queued joins that item
   * instead; a key that failed before is queued again.
   */
  enqueue<T>(kind: string, key: string, meta: unknown, run: (key: string) => Promise<T>, line = ''): Promise<T> {
    this.dropFailed(kind, key)
    const same = this.queue.find((entry) => entry.item.key === key && entry.item.kind === kind)
    if (same) {
      return new Promise<T>((resolve, reject) => {
        const { resolve: was, reject: wasReject } = same
        same.resolve = (value) => { was(value); resolve(value as T) }
        same.reject = (error) => { wasReject(error); reject(error) }
      })
    }
    return new Promise<T>((resolve, reject) => {
      this.queue.push({ item: { key, kind, meta, state: 'waiting', queuedAt: Date.now() }, line, run, resolve: resolve as (value: unknown) => void, reject })
      this.changed()
      void this.drain(line)
    })
  }

  /** What is queued or failed, oldest first; the same array until something changes. */
  items(): readonly OutboxItem[] {
    return this.snapshot
  }

  /**
   * Drops waiting and failed items when their grant ends, optionally for just one thread.
   * Waiting items fail with `error`.
   */
  clear(error: Error, matches?: (item: OutboxItem) => boolean): void {
    const waiting = this.queue.filter((entry) => !matches || matches(entry.item))
    for (const entry of waiting) this.queue.splice(this.queue.indexOf(entry), 1)
    this.failed = matches ? this.failed.filter((entry) => !matches(entry.item)) : []
    if (!matches) this.answered.clear()
    this.changed()
    for (const entry of waiting) {
      entry.reject(error)
      // A request whose answer never arrives must not hold the queue after its access ends.
      entry.settle?.(undefined)
    }
  }

  /** What an item that went answered, while it is among the last few that went; undefined otherwise. */
  answer(kind: string, key: string): unknown {
    return this.answered.get(`${kind}\n${key}`)
  }

  /**
   * The computer is seen to hold a queued item (a chat read shows it by its key): it is done, with `value` as its answer,
   * also while an attempt still waits for an answer that may never come back, so what is queued behind it goes on. An
   * attempt still on its way carries the same key, so the computer takes it as the one it holds. False when no such
   * item is queued.
   */
  confirm(kind: string, key: string, value: unknown): boolean {
    const entry = this.queue.find((candidate) => candidate.item.kind === kind && candidate.item.key === key)
    if (!entry || entry.confirmed) return false
    entry.confirmed = { value }
    if (entry.settle) {
      entry.settle(value)
      return true
    }
    // Not tried yet: it leaves the queue now.
    this.queue.splice(this.queue.indexOf(entry), 1)
    this.keepAnswer(entry, value)
    entry.resolve(value)
    this.changed()
    return true
  }

  /** Gives a failed item up, or takes back one that still waits: it settles with a `TakenBackError`. False for any other. */
  forget(kind: string, key: string): boolean {
    if (this.dropFailed(kind, key)) {
      this.changed()
      return true
    }
    const entry = this.queue.find(({ item }) => item.kind === kind && item.key === key && item.state === 'waiting')
    if (!entry) return false
    this.queue.splice(this.queue.indexOf(entry), 1)
    this.changed()
    entry.reject(new TakenBackError('Not sent.'))
    // First in line, it had the line waiting on its attempt.
    entry.settle?.(undefined)
    return true
  }

  /**
   * Sends a failed item again, at the end of its line, with its key and everything it carried. The promise settles
   * like `enqueue`'s; the item shows as failed again if this attempt fails too. False when no such item failed.
   */
  retry(kind: string, key: string): Promise<unknown> | false {
    const failed = this.failed.find((entry) => entry.item.kind === kind && entry.item.key === key)
    if (!failed) return false
    return this.enqueue(kind, key, failed.item.meta, failed.run, failed.line)
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private dropFailed(kind: string, key: string): boolean {
    const before = this.failed.length
    this.failed = this.failed.filter((entry) => !(entry.item.kind === kind && entry.item.key === key))
    return this.failed.length !== before
  }

  /** The item of a line that goes next. */
  private next(line: string): Entry | undefined {
    return this.queue.find((entry) => entry.line === line)
  }

  private async drain(line: string): Promise<void> {
    if (this.draining.has(line)) return
    this.draining.add(line)
    try {
      for (;;) {
        const entry = this.next(line)
        if (!entry) break
        // Settled through `entry` after the attempt: an enqueue of the same key meanwhile joined it.
        let outcome: { value: unknown } | { error: unknown }
        try {
          const settled = new Promise((resolve) => { entry.settle = resolve })
          outcome = { value: await Promise.race([this.attempt(entry), settled]) }
        } catch (error) {
          outcome = { error }
        }
        entry.settle = undefined
        // Cleared meanwhile (the computer removed this phone): the item was settled there.
        if (this.next(line) !== entry) continue
        this.queue.splice(this.queue.indexOf(entry), 1)
        if ('value' in outcome) {
          this.keepAnswer(entry, outcome.value)
          entry.resolve(outcome.value)
          this.changed()
          continue
        }
        // Everything still waiting in line waited on the same link: a link that is down for real fails them all
        // together, instead of each starting the wait (and a fresh quiet window) again.
        const behind = isLinkDown(outcome.error) ? this.queue.filter((other) => other.line === line) : []
        for (const other of behind) this.queue.splice(this.queue.indexOf(other), 1)
        const together = [entry, ...behind]
        for (const failed of together) this.keepFailed(failed, outcome.error)
        this.changed()
        for (const failed of together) failed.reject(outcome.error)
      }
    } finally {
      this.draining.delete(line)
    }
  }

  private keepAnswer(entry: Entry, value: unknown): void {
    this.answered.set(`${entry.item.kind}\n${entry.item.key}`, value)
    // Only the last few are kept: a screen asks just after the item left.
    if (this.answered.size > OUTBOX_ANSWERS_KEPT) this.answered.delete(this.answered.keys().next().value!)
  }

  private keepFailed(entry: Entry, error: unknown): void {
    const message = error instanceof Error && error.message ? error.message : 'Not sent.'
    const item: OutboxItem = { ...entry.item, state: 'failed', error: message, cause: error }
    // Never trimmed: each is something the person sent, kept until they send it again or delete it.
    this.failed = [...this.failed, { item, line: entry.line, run: entry.run }]
  }

  private async attempt(entry: Entry): Promise<unknown> {
    const delays = this.options.retryDelaysMs ?? OUTBOX_RETRY_DELAYS_MS
    const window = this.options.giveUpAfterMs ?? OUTBOX_GIVE_UP_MS
    const longest = this.options.maxTryingMs ?? OUTBOX_MAX_TRYING_MS
    // Only time with the computer connected counts, from when the item is first in line: a link that is down is waited
    // for as long as it takes, and one that is up but brings no answer ends the item in time.
    let left = window
    let tried = 0
    // The most bytes of its files the computer was seen to hold: only more than that is progress.
    let furthest = -1
    // Read afresh after each wait: `confirm` may have settled the item meanwhile.
    const seen = (): { value: unknown } | undefined => entry.confirmed
    const files = carriesFiles(entry.item.meta)
    const stall = this.options.uploadStallMs ?? OUTBOX_UPLOAD_STALL_MS
    const next = () => this.next(entry.line) === entry
    for (let tries = 0; next(); tries++) {
      this.mark(entry, 'waiting')
      // Only an item's first wait may ask a failed link to try again; its own retries wait on the link as it is.
      if (!this.gate.openNow?.()) await this.gate.whenOpen(tries === 0)
      const held = seen()
      if (held) return held.value
      if (!next()) return
      this.mark(entry, 'sending')
      if (!next()) return
      let ran = 0
      let moved = false
      // How long none of its files' bytes reached the computer: an upload that keeps moving may run past the window.
      let still = 0
      const spend = (ms: number) => {
        left -= ms
        tried += ms
        ran += ms
        still += ms
      }
      const offUploads = subscribeUploads(() => {
        const sent = uploadProgress(entry.item.key)?.sent
        if (sent === undefined || sent <= furthest) return
        if (furthest >= 0) moved = true
        furthest = sent
        still = 0
      })
      try {
        // A call without files never runs past what is left of the window; one with files, until its bytes stall.
        return await within(entry.run(entry.item.key), () => (files ? Math.max(left, stall - still) : left), spend, noAnswerInTime)
      } catch (error) {
        const held = seen()
        if (held) return held.value
        // An attempt that went on for a while with its files' bytes going up was getting through: its drop is a new
        // one, so the window starts again from it, and the next attempt goes on from what the computer holds. A call
        // that only waited (for an answer until its deadline, or until its link dropped) got nowhere: tried again, it
        // stays inside the window, so it fails in time.
        if (moved && ran >= (this.options.longAttemptMs ?? OUTBOX_LONG_ATTEMPT_MS)) {
          left = Math.min(window, longest - tried)
          tries = 0
        }
        // Only a failure on the way is tried again, with the same key; a refusal is the answer.
        const wait = delays[Math.min(tries, delays.length - 1)] ?? 0
        if (!failedOnItsWay(error) || wait > left) throw error
        await new Promise((resolve) => setTimeout(resolve, wait))
        // A link that stays up while every attempt fails at once ends the item too.
        if (this.gate.openNow?.() ?? true) {
          left -= wait
          tried += wait
        }
        const after = seen()
        if (after) return after.value
      } finally {
        offUploads()
      }
    }
  }

  private mark(entry: Entry, state: OutboxItem['state']): void {
    if (entry.item.state === state) return
    entry.item = { ...entry.item, state }
    this.changed()
  }

  private changed(): void {
    this.snapshot = [...this.failed, ...this.queue].map((entry) => entry.item).sort((a, b) => a.queuedAt - b.queuedAt)
    for (const listener of [...this.listeners]) listener()
  }
}
