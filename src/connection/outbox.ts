// One computer's outbox: messages and actions sent while its link is down wait here and go, in the order they were
// queued, once it is back. Each item carries an idempotency key that every attempt reuses, so a send tried again after
// a dropped answer is the same send to the computer, never a second one. An item fails only on a real failure: the
// computer refused it, or the link is still down after the quiet window (see docs/connection.md). A failed item stays
// here, with what it carried, until the person sends it again (`retry`, with the same key) or gives it up (`forget`),
// so closing a screen never loses it.
import { isLinkDown, isUnreachable } from './types'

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
  /** An attempt that ran this long before it failed was getting through: the give-up window starts again. */
  longAttemptMs?: number
}

export const OUTBOX_RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000]
export const OUTBOX_GIVE_UP_MS = 60_000
export const OUTBOX_LONG_ATTEMPT_MS = 5_000
/** How many answers of items that went are kept for `answer`. */
const OUTBOX_ANSWERS_KEPT = 64

interface Entry {
  item: OutboxItem
  run: (key: string) => Promise<unknown>
  resolve(value: unknown): void
  reject(error: unknown): void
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
   * Drops everything, waiting or failed: the computer removed this phone, so nothing here can reach it or be shown.
   * Waiting items fail with `error`.
   */
  clear(error: Error): void {
    const waiting = this.queue.splice(0)
    this.failed = []
    this.answered.clear()
    this.changed()
    for (const entry of waiting) entry.reject(error)
  }

  /** What an item that went answered, while it is among the last few that went; undefined otherwise. */
  answer(kind: string, key: string): unknown {
    return this.answered.get(`${kind}\n${key}`)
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
          outcome = { value: await this.attempt(entry) }
        } catch (error) {
          outcome = { error }
        }
        // Cleared meanwhile (the computer removed this phone): the item was settled there.
        if (this.queue[0] !== entry) continue
        this.queue.shift()
        if ('value' in outcome) {
          this.answered.set(`${entry.item.kind}\n${entry.item.key}`, outcome.value)
          // Only the last few are kept: a screen asks just after the item left.
          if (this.answered.size > OUTBOX_ANSWERS_KEPT) this.answered.delete(this.answered.keys().next().value!)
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

  private keepFailed(entry: Entry, error: unknown): void {
    const message = error instanceof Error && error.message ? error.message : 'Not sent.'
    const item: OutboxItem = { ...entry.item, state: 'failed', error: message, cause: error }
    // Never trimmed: each is something the person sent, kept until they send it again or delete it.
    this.failed = [...this.failed, { item, run: entry.run }]
  }

  private async attempt(entry: Entry): Promise<unknown> {
    const delays = this.options.retryDelaysMs ?? OUTBOX_RETRY_DELAYS_MS
    const window = this.options.giveUpAfterMs ?? OUTBOX_GIVE_UP_MS
    let until = entry.item.queuedAt + window
    for (let tries = 0; ; tries++) {
      this.mark(entry, 'waiting')
      // Only an item's first wait may ask a failed link to try again; its own retries wait on the link as it is.
      await this.gate.whenOpen(tries === 0)
      this.mark(entry, 'sending')
      const started = Date.now()
      try {
        return await entry.run(entry.item.key)
      } catch (error) {
        // An attempt that went on for a while was getting through (a message with files going up, or the app held in
        // the background): its drop is a new one, so the quiet window starts again from it, and the next attempt goes
        // on from what the computer holds.
        if (Date.now() - started >= (this.options.longAttemptMs ?? OUTBOX_LONG_ATTEMPT_MS)) {
          until = Date.now() + window
          tries = 0
        }
        // Only a failure to reach the computer is tried again, with the same key; a refusal is the answer.
        const wait = delays[Math.min(tries, delays.length - 1)] ?? 0
        if (!isUnreachable(error) || Date.now() + wait > until) throw error
        await new Promise((resolve) => setTimeout(resolve, wait))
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
