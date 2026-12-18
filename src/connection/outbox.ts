// One computer's outbox: messages and actions sent while its link is down wait here and go, in the order they were
// queued, once it is back. Each item carries an idempotency key that every attempt reuses, so a send tried again after
// a dropped answer is the same send to the computer, never a second one. An item fails only on a real failure: the
// computer refused it, or the link is still down after the quiet window (see docs/connection.md). A failed item stays
// here, with what it carried, until the person sends it again (`retry`, with the same key) or gives it up (`forget`),
// so closing a screen never loses it.
import { isLinkDown, isUnreachable } from './types'
import { subscribeUploads, uploadProgress } from './uploadProgress'

/**
 * A failure on the way to the computer, not a refusal by it: the computer could not be reached or did not answer in
 * time, or another attempt with the same key is still running there (`outcome_uncertain`). The item is tried again
 * with that key, so whichever attempt the computer keeps, it keeps once.
 */
export function failedOnItsWay(error: unknown): boolean {
  return isUnreachable(error) || (error as { code?: unknown } | null)?.code === 'outcome_uncertain'
}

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
   * Resolves when the link is open; rejects once the failure is real (the quiet window is over, or a refusal).
   * `retry`: a link already shown as failed may be tried once more, because a person just asked for this item.
   */
  whenOpen(retry: boolean): Promise<unknown>
}

export interface OutboxOptions {
  /** Waits before trying an item again after an attempt that could not reach the computer. */
  retryDelaysMs?: number[]
  /** How long one item keeps trying after it was queued before its failure shows. */
  giveUpAfterMs?: number
  /**
   * An attempt that ran this long before it failed, while bytes of its files reached the computer, was getting through:
   * the give-up window starts again. Waiting alone is no progress (a call that ran to its deadline, or whose link
   * dropped while it waited for an answer), so the window goes on.
   */
  longAttemptMs?: number
  /** How long one item keeps trying, from when it was queued, however far its attempts got. */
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

/**
 * `work`, or `timeout()` once `deadline()` (read again each time it comes) has passed. Work already done (a link open
 * now) always wins: the first check comes after it.
 */
function by<T>(work: Promise<T>, deadline: () => number, timeout: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let done = false
    const check = () => {
      if (done) return
      const left = deadline() - Date.now()
      if (left > 0) {
        timer = setTimeout(check, left)
        return
      }
      done = true
      reject(timeout())
    }
    work.then(
      (value) => { done = true; clearTimeout(timer); resolve(value) },
      (error: unknown) => { done = true; clearTimeout(timer); reject(error) },
    )
    timer = setTimeout(check, Math.max(0, deadline() - Date.now()))
  })
}

const notConnectedInTime = () => Object.assign(new Error('The computer wasn’t connected in time.'), { code: 'offline' })
const noAnswerInTime = () => Object.assign(new Error('The computer didn’t answer in time.'), { code: 'deadline_exceeded' })
/** How many answers of items that went are kept for `answer`. */
const OUTBOX_ANSWERS_KEPT = 64

interface Entry {
  item: OutboxItem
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
  run: (key: string) => Promise<unknown>
}

export class Outbox {
  private readonly queue: Entry[] = []
  private failed: Failed[] = []
  /** What recent items answered, by kind and key: a screen opened after an item went can still show what it became. */
  private readonly answered = new Map<string, unknown>()
  private readonly listeners = new Set<() => void>()
  private snapshot: readonly OutboxItem[] = []
  private draining = false

  constructor(private readonly gate: OutboxGate, private readonly options: OutboxOptions = {}) {}

  /**
   * Queues `run`, called with the item's key on each attempt, behind everything queued before. Settles with the first
   * attempt that the computer answered, or with the real failure. A key already queued joins that item instead; a key
   * that failed before is queued again.
   */
  enqueue<T>(kind: string, key: string, meta: unknown, run: (key: string) => Promise<T>): Promise<T> {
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
      this.queue.push({ item: { key, kind, meta, state: 'waiting', queuedAt: Date.now() }, run, resolve: resolve as (value: unknown) => void, reject })
      this.changed()
      void this.drain()
    })
  }

  /** What is queued, oldest first, then what failed; the same array until something changes. */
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

  /** Gives a failed item up. */
  forget(kind: string, key: string): void {
    if (this.dropFailed(kind, key)) this.changed()
  }

  /**
   * Sends a failed item again, at the end of the queue, with its key and everything it carried. The promise settles
   * like `enqueue`'s; the item shows as failed again if this attempt fails too. False when no such item failed.
   */
  retry(kind: string, key: string): Promise<unknown> | false {
    const failed = this.failed.find((entry) => entry.item.kind === kind && entry.item.key === key)
    if (!failed) return false
    return this.enqueue(kind, key, failed.item.meta, failed.run)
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

  private async drain(): Promise<void> {
    if (this.draining) return
    this.draining = true
    try {
      while (this.queue.length) {
        const entry = this.queue[0]!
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
        if (this.queue[0] !== entry) continue
        this.queue.shift()
        if ('value' in outcome) {
          this.keepAnswer(entry, outcome.value)
          entry.resolve(outcome.value)
          this.changed()
          continue
        }
        // Everything still waiting waited on the same link: a link that is down for real fails them all together,
        // instead of each starting the wait (and a fresh quiet window) again.
        const together = isLinkDown(outcome.error) ? [entry, ...this.queue.splice(0)] : [entry]
        for (const failed of together) this.keepFailed(failed, outcome.error)
        this.changed()
        for (const failed of together) failed.reject(outcome.error)
      }
    } finally {
      this.draining = false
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
    this.failed = [...this.failed, { item, run: entry.run }]
  }

  private async attempt(entry: Entry): Promise<unknown> {
    const delays = this.options.retryDelaysMs ?? OUTBOX_RETRY_DELAYS_MS
    const window = this.options.giveUpAfterMs ?? OUTBOX_GIVE_UP_MS
    // However far its attempts get, an item stops trying in the end, so it never shows as sending for good.
    const last = entry.item.queuedAt + (this.options.maxTryingMs ?? OUTBOX_MAX_TRYING_MS)
    // The window for its answer starts once it is first in line (time spent behind another item is not its own). Its
    // wait for the link counts from when it was queued, as everything queued waited on that same link.
    let until = Math.max(entry.item.queuedAt, Date.now()) + window
    let linkUntil = entry.item.queuedAt + window
    // The most bytes of its files the computer was seen to hold: only more than that is progress.
    let furthest = -1
    // Read afresh after each wait: `confirm` may have settled the item meanwhile.
    const seen = (): { value: unknown } | undefined => entry.confirmed
    const files = carriesFiles(entry.item.meta)
    const stall = this.options.uploadStallMs ?? OUTBOX_UPLOAD_STALL_MS
    for (let tries = 0; this.queue[0] === entry; tries++) {
      this.mark(entry, 'waiting')
      // Only an item's first wait may ask a failed link to try again; its own retries wait on the link as it is. The
      // wait counts against the window: once it is over, the item fails, never starts on a link that comes back later.
      if (!this.gate.openNow?.()) await by(this.gate.whenOpen(tries === 0), () => Math.min(until, linkUntil), notConnectedInTime)
      const held = seen()
      if (held) return held.value
      if (this.queue[0] !== entry) return
      if (Date.now() >= until) throw notConnectedInTime()
      this.mark(entry, 'sending')
      if (this.queue[0] !== entry) return
      const started = Date.now()
      let moved = false
      // When bytes of its files last reached the computer: an upload that keeps moving may run past the window.
      let lastBytes = started
      const offUploads = subscribeUploads(() => {
        const sent = uploadProgress(entry.item.key)?.sent
        if (sent === undefined || sent <= furthest) return
        if (furthest >= 0) moved = true
        furthest = sent
        lastBytes = Date.now()
      })
      try {
        // A call without files never runs past what is left of the window; one with files, until its bytes stall.
        return await by(entry.run(entry.item.key), () => (files ? Math.max(until, lastBytes + stall) : until), noAnswerInTime)
      } catch (error) {
        const held = seen()
        if (held) return held.value
        // An attempt that went on for a while with its files' bytes going up was getting through: its drop is a new
        // one, so the quiet window starts again from it, and the next attempt goes on from what the computer holds. A
        // call that only waited (for an answer until its deadline, or until its link dropped) got nowhere: tried again,
        // it stays inside the window, so it fails in time.
        if (moved && Date.now() - started >= (this.options.longAttemptMs ?? OUTBOX_LONG_ATTEMPT_MS)) {
          until = Math.min(Date.now() + window, last)
          linkUntil = until
          tries = 0
        }
        // Only a failure on the way is tried again, with the same key; a refusal is the answer.
        const wait = delays[Math.min(tries, delays.length - 1)] ?? 0
        if (!failedOnItsWay(error) || Date.now() + wait > until) throw error
        await new Promise((resolve) => setTimeout(resolve, wait))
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
    this.snapshot = [...this.queue.map((entry) => entry.item), ...this.failed.map((entry) => entry.item)]
    for (const listener of [...this.listeners]) listener()
  }
}
