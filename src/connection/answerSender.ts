// Sends a person's answer to a thread's approval or questions, and keeps sending it quietly while the computer is
// busy, offline or slow, as the desktop app does (mousse `src/main/questionAnswerSender.ts`). Every try of one answer
// carries the same idempotency key: the computer answers a repeat from its request ledger, so an answer that got through
// once is never taken twice, and a key only ever names one request and one answer.
//
// For `quietMs` a tap only shows that it is sending. Still not through then, the card is told `not_sent` (calm words)
// and the answer goes on being sent in the background, every `backgroundEveryMs`, for up to `keepTryingMs`, until the
// computer takes it or says the request no longer waits. Tapping the same answer again tries at once. A refusal that
// is not about reaching the computer ends it at once as `failed`. One sender serves a computer (`ComputerStore`), so an
// answer keeps going while its thread is closed or the link reconnects.
import { isLinkDown, isUnreachable, type QuestionAnswerOutcome, type QuestionAnswers } from './types'

/** Codes that say the answer did not reach the computer, or that its outcome is unknown: worth sending again. */
const OFFLINE = new Set(['peer_offline', 'route_unreachable', 'offline', 'unavailable'])
const SLOW = new Set(['deadline_exceeded', 'outcome_uncertain', 'cancelled'])

export interface QuestionAnswer {
  threadId: string
  requestId: string
  answers: QuestionAnswers
}

/** Why a try did not get through, when it is worth trying again: a word the card turns into a sentence. */
export type AnswerDelay = NonNullable<QuestionAnswerOutcome['delay']>

/** Whether `error` only says the answer has not reached the computer yet, and why; undefined for a real refusal. */
export function answerDelay(error: unknown): AnswerDelay | undefined {
  const code = (error as { code?: unknown } | undefined)?.code
  if (code === 'rate_limited') return 'busy'
  if (typeof code === 'string' && SLOW.has(code)) return 'slow'
  if (isLinkDown(error) || isUnreachable(error) || (typeof code === 'string' && OFFLINE.has(code))) return 'offline'
  return undefined
}

/** An older computer refuses the answer methods: the answer is given on the computer instead. */
const NOT_TAKEN = new Set(['forbidden', 'not_found', 'unknown_method'])

/** The words of a refusal, for `AnswerSenderOptions.describe`. */
export function answerRefusal(error: unknown): { message: string; answerOnComputer?: boolean } {
  const code = (error as { code?: unknown } | undefined)?.code
  if (typeof code === 'string' && NOT_TAKEN.has(code)) return { message: 'This computer does not take answers from the phone yet.', answerOnComputer: true }
  return { message: error instanceof Error && error.message ? error.message : 'The computer refused it.' }
}

/** What a card shows for a request while its answer is on its way, or after it did not get through. */
export interface AnswerStatus {
  /** A tap is waiting for its outcome (`quietMs` at most): the card says "Sending…". */
  sending: boolean
  /** Not through yet and still being sent (`retrying`), given up, or refused. */
  outcome?: QuestionAnswerOutcome
}

/** What a try knows besides the answer and its key. */
export interface AnswerTry {
  /**
   * The person is waiting on this try (the first one, or one a second tap asked for): it may wake a link shown as failed.
   * A background try sees the link as it is, as the outbox's own retries do.
   */
  urgent: boolean
  /** Whether the answer is still wanted: a try that waited for the link checks it before it sends anything. */
  wanted(): boolean
  /**
   * Aborted once the answer is withdrawn (dismissed, answered differently, a message sent to the thread) or the time to
   * keep trying is over: passed to the call, so one still waiting for the path to recover is not sent then either.
   */
  signal: AbortSignal
  /** When the time to keep trying ends (ms since the epoch): the call is not sent after it, even after a sleep. */
  notAfter: number
}

export interface AnswerSenderOptions {
  /**
   * One try, with the answer's key. Throws what the computer or the link threw. A try that finds the answer no longer
   * wanted (`AnswerTry.wanted`) sends nothing and throws.
   */
  attempt(answer: QuestionAnswer, key: string, attempt: AnswerTry): Promise<QuestionAnswerOutcome>
  /** Why an answer cannot go right now whatever its last try said, such as `offline` while the link is down. */
  delayNow?(): AnswerDelay | undefined
  /** The words of a refusal (`failed`), and whether to answer on the computer instead of trying again. */
  describe?(error: unknown): { message: string; answerOnComputer?: boolean }
  quietMs?: number
  keepTryingMs?: number
  backgroundEveryMs?: number
  firstWaitMs?: number
  maxWaitMs?: number
  /** A fresh key for a new answer. */
  newKey?(): string
}

export const ANSWER_QUIET_MS = 45_000
export const ANSWER_KEEP_TRYING_MS = 30 * 60_000
export const ANSWER_BACKGROUND_EVERY_MS = 15_000

interface Sending {
  /** The answer, to tell a second tap with the same answer from a new one. */
  same: string
  threadId: string
  /** A different answer took over, or the person dismissed the request or moved on: this one stops trying. */
  replaced: boolean
  /** Ends the wait before the next try. */
  wake?: () => void
  /** A tap asked for the next try: it may wake a link shown as failed. */
  urgent: boolean
  /** Aborted when the answer is withdrawn. */
  withdrawn: AbortController
  /** Each tap waiting for its outcome, told `not_sent` after `quietMs` from its own tap, or the outcome at the end. */
  waiting: Set<(outcome: QuestionAnswerOutcome) => void>
  last?: AnswerDelay
}

const NO_STATUS: Readonly<Record<string, AnswerStatus>> = Object.freeze({})

/** How an answer's sending ended; `told`: a tap was still waiting for it (else it ended in the background). */
export interface AnswerSettled {
  answer: QuestionAnswer
  outcome: QuestionAnswerOutcome
  told: boolean
}

export class AnswerSender {
  private readonly sending = new Map<string, Sending>()
  private statuses: Readonly<Record<string, AnswerStatus>> = NO_STATUS
  private readonly listeners = new Set<() => void>()
  private readonly settledListeners = new Set<(settled: AnswerSettled) => void>()
  private readonly quietMs: number
  private readonly keepTryingMs: number
  private readonly backgroundEveryMs: number
  private readonly firstWaitMs: number
  private readonly maxWaitMs: number

  constructor(private readonly options: AnswerSenderOptions) {
    this.quietMs = options.quietMs ?? ANSWER_QUIET_MS
    this.keepTryingMs = options.keepTryingMs ?? ANSWER_KEEP_TRYING_MS
    this.backgroundEveryMs = options.backgroundEveryMs ?? ANSWER_BACKGROUND_EVERY_MS
    this.firstWaitMs = options.firstWaitMs ?? 500
    this.maxWaitMs = options.maxWaitMs ?? 8_000
  }

  /** Every request's status, by request id: the same object until something changes, for useSyncExternalStore. */
  readonly snapshot = (): Readonly<Record<string, AnswerStatus>> => this.statuses

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Follows every answer's end, also one that ended in the background after its tap was told "Not sent yet" (the
   * computer took it then, or said another device answered first).
   */
  onSettled(listener: (settled: AnswerSettled) => void): () => void {
    this.settledListeners.add(listener)
    return () => { this.settledListeners.delete(listener) }
  }

  /**
   * Sends `answer`, or tries the same answer again at once when it is still being sent. Settles with the outcome, or
   * with `not_sent` (`retrying`) after `quietMs` while it goes on being sent.
   */
  send(answer: QuestionAnswer): Promise<QuestionAnswerOutcome> {
    const same = JSON.stringify(Object.entries(answer.answers).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    const current = this.sending.get(answer.requestId)
    if (current && !current.replaced && current.same === same) {
      // The same answer again (a second tap, or a tap after "Not sent yet"): it tries now and waits again.
      const shown = this.wait(answer.requestId, current)
      current.urgent = true
      current.wake?.()
      return shown
    }
    // A different answer to the same request: the one before stops trying. If it got through meanwhile, this one is
    // told the request was already answered, and with what.
    if (current) this.withdraw(current)
    const entry: Sending = { same, threadId: answer.threadId, replaced: false, urgent: true, withdrawn: new AbortController(), waiting: new Set() }
    this.sending.set(answer.requestId, entry)
    const shown = this.wait(answer.requestId, entry)
    void this.run(answer, this.options.newKey?.() ?? crypto.randomUUID(), entry)
    return shown
  }

  /** Stops sending the answer to a request: the person dismissed it. Its status goes too. */
  cancel(requestId: string): void {
    const current = this.sending.get(requestId)
    if (current) {
      this.sending.delete(requestId)
      this.withdraw(current)
    }
    this.setStatus(requestId, undefined)
  }

  /** Stops every answer still being sent to `threadId`: the person sent the thread a message, which moves it on. */
  cancelThread(threadId: string): void {
    for (const [requestId, entry] of [...this.sending]) if (entry.threadId === threadId) this.cancel(requestId)
  }

  /** Stops everything (the computer removed this phone, or the account changed). */
  cancelAll(): void {
    for (const requestId of [...this.sending.keys()]) this.cancel(requestId)
    this.statuses = NO_STATUS
    this.emit()
  }

  /** How many answers are still being sent. */
  pending(): number {
    return this.sending.size
  }

  /** One tap's outcome: the end of the sending, or `not_sent` after `quietMs` while it goes on. */
  private wait(requestId: string, entry: Sending): Promise<QuestionAnswerOutcome> {
    this.setStatus(requestId, { sending: true })
    return new Promise((resolve) => {
      const told = (outcome: QuestionAnswerOutcome): void => {
        clearTimeout(quiet)
        entry.waiting.delete(told)
        resolve(outcome)
      }
      const quiet = setTimeout(() => {
        const outcome: QuestionAnswerOutcome = { ok: false, reason: 'not_sent', retrying: true, delay: this.options.delayNow?.() ?? entry.last ?? 'slow' }
        // The card says it calmly, unless another tap of the same answer is still waiting on it.
        if (this.sending.get(requestId) === entry && entry.waiting.size === 1) this.setStatus(requestId, { sending: false, outcome })
        told(outcome)
      }, this.quietMs)
      entry.waiting.add(told)
    })
  }

  private async run(answer: QuestionAnswer, key: string, entry: Sending): Promise<void> {
    const startedAt = Date.now()
    /** Past the time to keep trying: also checked before each try, as a phone that slept may wake long after. */
    const expired = (): boolean => Date.now() - startedAt >= this.keepTryingMs
    // Out of time, a call still waiting for its path (or for its answer) stops too: nothing goes after the promised time.
    const deadline = setTimeout(() => entry.withdrawn.abort(), this.keepTryingMs)
    const done = (outcome: QuestionAnswerOutcome): void => {
      clearTimeout(deadline)
      if (this.sending.get(answer.requestId) === entry) {
        this.sending.delete(answer.requestId)
        // A request that still waits keeps saying why its answer did not go; one that was taken or closed has nothing.
        const stillWaits = !outcome.ok && (outcome.reason === 'not_sent' || outcome.reason === 'failed')
        this.setStatus(answer.requestId, stillWaits ? { sending: false, outcome } : undefined)
      }
      const told = entry.waiting.size > 0
      for (const waiter of [...entry.waiting]) waiter(outcome)
      for (const listener of [...this.settledListeners]) listener({ answer, outcome, told })
    }
    const withdrawn = (): void => done({ ok: false, reason: 'not_sent', message: 'This answer was replaced or withdrawn.' })
    const givenUp = (): void => done({ ok: false, reason: 'not_sent', delay: this.options.delayNow?.() ?? entry.last ?? 'slow' })
    for (let tries = 0; ; tries += 1) {
      if (entry.replaced) return withdrawn()
      if (tries > 0 && expired()) return givenUp()
      const urgent = entry.urgent
      entry.urgent = false
      try {
        const outcome = await this.options.attempt(answer, key, { urgent, wanted: () => !entry.replaced && !expired(), signal: entry.withdrawn.signal, notAfter: startedAt + this.keepTryingMs })
        // Taken, or refused by the computer: a bare refusal means the request no longer waits there.
        return done(outcome.ok || outcome.reason ? outcome : { ...outcome, reason: 'expired' })
      } catch (error) {
        // Dismissed or answered differently while this try waited (for the link), or out of time then: it sent nothing.
        if (entry.replaced) return withdrawn()
        if (expired()) return givenUp()
        const delay = answerDelay(error)
        if (!delay) {
          const refusal = (this.options.describe ?? answerRefusal)(error)
          return done({ ok: false, reason: 'failed', message: refusal.message, ...(refusal.answerOnComputer ? { answerOnComputer: true } : {}) })
        }
        entry.last = delay
        this.showDelay(answer.requestId, entry)
      }
      const elapsed = Date.now() - startedAt
      // A tap during the try that just failed asks for the next one now.
      if (entry.urgent) continue
      // Quick tries while someone waits on the card, then one every `backgroundEveryMs`.
      const pause = elapsed < this.quietMs ? Math.min(this.maxWaitMs, this.firstWaitMs * 2 ** Math.min(tries, 8)) : this.backgroundEveryMs
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, pause)
        entry.wake = () => {
          clearTimeout(timer)
          resolve()
        }
      })
      entry.wake = undefined
    }
  }

  /** Stops an answer: its loop ends at its next step, and a call still waiting to be sent is not sent. */
  private withdraw(entry: Sending): void {
    entry.replaced = true
    entry.withdrawn.abort()
    entry.wake?.()
  }

  /** A card that already says "Not sent yet" follows why: offline, then busy once the computer is back but full. */
  private showDelay(requestId: string, entry: Sending): void {
    const shown = this.statuses[requestId]
    if (this.sending.get(requestId) !== entry || entry.waiting.size > 0 || !shown?.outcome?.retrying) return
    const delay = this.options.delayNow?.() ?? entry.last
    if (delay && delay !== shown.outcome.delay) this.setStatus(requestId, { sending: false, outcome: { ...shown.outcome, delay } })
  }

  private setStatus(requestId: string, status: AnswerStatus | undefined): void {
    if (!status && !(requestId in this.statuses)) return
    const { [requestId]: _old, ...rest } = this.statuses
    this.statuses = status ? { ...rest, [requestId]: status } : rest
    this.emit()
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }
}
