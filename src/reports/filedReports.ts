// The reports filed from this phone: sending one through Mousse Plus, the list Settings › About › Your reports shows, and
// Revoke. The list (number, title, when) sits in the app's preferences; each report's revoke token sits apart in
// secure storage, is read only to revoke, and never reaches the screen or a log. One entry and one token per filing,
// under a local id: two filings that land on the same issue (one opened it, a later one added a +1) each keep their own
// token, and Revoke on either takes back only what that filing did.
import { fileReport, reportOrigin, revokeReport, type ReportsHttp } from './reportsApi'
import { isSignature, prefilledIssueUrl, reportIssueUrl, withoutSignature, type ReportDraft } from './draft'
import { utf8 } from '../net/bytes'
import { fingerprint } from '../net/crypto'

/** A report filed from this phone. */
export interface FiledReport {
  /** This filing's own id, on this phone only. Its revoke token is kept under it. */
  id: string
  number: number
  title: string
  signature: string
  /** ISO time. */
  filedAt: string
  /** It added to an issue that was already open instead of opening one. */
  existing?: boolean
}

/** What sending a report did. */
export type FileOutcome =
  /** Delivery is confirmed even while Your reports still needs to reconcile the local entry. */
  | { status: 'filed' | 'existing'; number: number; url: string; listingPending?: string }
  /** Too many reports for now; nothing was sent. `retryAt`: when one may go again (ms), when Plus said. */
  | { status: 'limited'; message: string; retryAt?: number }
  /** The phone was offline before attempting a request. The full draft fits in GitHub's prefilled page. */
  | { status: 'browser'; url: string }
  | { status: 'not_sent'; message: string }
  | { status: 'review_required' }
  | { status: 'unconfirmed' }

/**
 * `removable`: there is nothing left to revoke from here (no key on this phone, or Plus doesn't know the report), so
 * the person may take it off the list. `retryAt`: when a limited Revoke may go again (ms), when Plus said.
 */
export type RevokeOutcome = { status: 'revoked'; stillListed?: true } | { status: 'failed'; message: string; removable?: true; retryAt?: number }

export interface ReportListStorage {
  read(): Promise<string | null>
  write(text: string): Promise<void>
}

/** Secure records by filing id (`FiledReport.id`). Older versions stored the token alone. */
export interface ReportTokenStorage {
  get(id: string): Promise<string | null>
  set(id: string, token: string): Promise<void>
  remove(id: string): Promise<void>
}

export interface ReportAttemptStorage extends ReportTokenStorage {
  keys(): Promise<string[]>
}

export interface ReportsOptions {
  http: ReportsHttp
  /** The Plus this phone uses now. */
  plusUrl(): string
  list: ReportListStorage
  tokens: ReportTokenStorage
  /** Pending wire signatures by fingerprint, in secure storage apart from withdrawal keys. */
  attempts: ReportAttemptStorage
  appVersion: string
  /** `android`, `ios` or `web`. */
  platform: string
  now?: () => number
  online?: () => boolean
}

/** The same problem goes from here at most once in this long; again, the earlier report is shown. */
const SAME_PROBLEM_MS = 24 * 60 * 60_000
/** Reports kept in the list, newest last. */
const KEEP = 200

export const LIMITED_TEXT = 'Too many reports from this phone for now.'
export const REVOKE_LIMITED_TEXT = 'Too many revokes from this phone for now.'
export const UNREACHABLE_TEXT = 'Couldn’t reach Mousse. Check your internet connection and try again.'
const OFFLINE_TEXT = 'The phone is offline. Try again when it is connected.'

interface FileOptions {
  retryUnconfirmed?: boolean
  approved?(): boolean
}

interface WithdrawalKey {
  origin: string
  token: string
  confirmation?: { fingerprint: string; entry: FiledReport }
}

interface ConfirmedFiling extends WithdrawalKey {
  confirmation: { fingerprint: string; entry: FiledReport }
}

interface FilingAttempt {
  id: string
  signature: string
}

interface PreviousAttempt {
  attempt: FilingAttempt
  confirmed?: ConfirmedFiling
  hasKey: boolean
}

function readAttempt(saved: string): FilingAttempt {
  const attempt = JSON.parse(saved) as Partial<FilingAttempt> | null
  if (typeof attempt?.id !== 'string' || !/^[0-9a-f]{24}$/.test(attempt.id)
    || typeof attempt.signature !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(attempt.signature)) {
    throw new Error('Couldn’t read the previous report attempt')
  }
  return { id: attempt.id, signature: attempt.signature }
}

function readWithdrawalKey(saved: string): WithdrawalKey | undefined {
  try {
    const key = JSON.parse(saved) as Partial<ConfirmedFiling> | null
    if (typeof key?.origin === 'string' && reportOrigin(key.origin) === key.origin && typeof key.token === 'string' && key.token) {
      const withdrawal = { origin: key.origin, token: key.token }
      const confirmation = key.confirmation
      if (typeof confirmation?.fingerprint === 'string' && /^[A-Za-z0-9_-]{43}$/.test(confirmation.fingerprint) && validFiled(confirmation.entry)) {
        return { ...withdrawal, confirmation }
      }
      return withdrawal
    }
  } catch { /* An older record has no verified origin. Leave it as stored. */ }
  return undefined
}

function validFiled(value: unknown): value is FiledReport {
  const entry = value as FiledReport
  return Boolean(entry) && typeof entry.id === 'string' && /^[0-9a-f]{16,64}$/.test(entry.id) && Number.isSafeInteger(entry.number) &&
    entry.number > 0 && typeof entry.title === 'string' && typeof entry.signature === 'string' && typeof entry.filedAt === 'string'
}

/** A new filing id: random, so it says nothing and never repeats. */
function filingId(): string {
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export class Reports {
  private readonly listeners = new Set<() => void>()
  /** Writes to the list one at a time. */
  private chain: Promise<unknown> = Promise.resolve()
  private readonly now: () => number
  /** Refusals (403) of each filing's key this session: one refused again may be taken off the list. */
  private readonly refused = new Map<string, number>()
  private readonly filing = new Map<string, Promise<FileOutcome | undefined>>()
  /** Keep the confirmed result if even writing its protected receipt needs to be retried. */
  private readonly confirmations = new Map<string, ConfirmedFiling>()
  /** The storage call to clear a known outcome failed. This process still knows that the attempt ended. */
  private readonly settledAttempts = new Set<string>()

  constructor(private readonly options: ReportsOptions) {
    this.now = options.now ?? Date.now
  }

  /** The reports filed from here, newest first. */
  async list(): Promise<FiledReport[]> {
    const keys = new Set([...(await this.options.attempts.keys().catch((): string[] => [])), ...this.confirmations.keys()])
    for (const key of keys) {
      if (this.filing.has(key)) continue
      await this.track(key, async () => {
        const previous = await this.previousAttempt(key)
        if (previous?.confirmed) return this.reconcile(previous.confirmed)
        return undefined
      }).catch(() => undefined)
    }
    return [...(await this.read())].reverse()
  }

  /** Coalesce equivalent submissions and require a deliberate retry when the previous delivery is unknown. */
  file(draft: ReportDraft, options: FileOptions = {}): Promise<FileOutcome> {
    const content = isSignature(draft.signature) ? draft.signature : [draft.title, withoutSignature(draft)]
    const key = draft.writtenFingerprint ?? fingerprint(utf8(JSON.stringify(content)))
    const pending = this.filing.get(key)
    if (pending) return pending.then((outcome) => outcome ?? this.file(draft, options))
    return this.track(key, () => this.fileOnce(draft, key, options))
  }

  private track<T extends FileOutcome | undefined>(key: string, run: () => Promise<T>): Promise<T> {
    const filing = run().finally(() => this.filing.delete(key))
    this.filing.set(key, filing)
    return filing
  }

  private async clearAttempt(key: string): Promise<void> {
    try {
      await this.options.attempts.remove(key)
      this.settledAttempts.delete(key)
    } catch {
      this.settledAttempts.add(key)
    }
  }

  private async previousAttempt(key: string): Promise<PreviousAttempt | undefined> {
    const local = this.confirmations.get(key)
    if (local) return { attempt: local.confirmation.entry, confirmed: local, hasKey: true }
    const saved = this.settledAttempts.has(key) ? null : await this.options.attempts.get(key)
    if (saved === null) return
    const attempt = readAttempt(saved)
    const stored = await this.options.tokens.get(attempt.id)
    const withdrawal = stored ? readWithdrawalKey(stored) : undefined
    if (withdrawal?.confirmation) {
      const { fingerprint, entry } = withdrawal.confirmation
      if (fingerprint === key && entry.id === attempt.id && entry.signature === attempt.signature) {
        return { attempt, confirmed: { ...withdrawal, confirmation: withdrawal.confirmation }, hasKey: true }
      }
    }
    return { attempt, hasKey: stored !== null }
  }

  private async reconcile(receipt: ConfirmedFiling): Promise<FileOutcome> {
    const { fingerprint: key, entry } = receipt.confirmation
    const outcome = { status: entry.existing ? 'existing' as const : 'filed' as const, number: entry.number, url: reportIssueUrl(entry.number) }
    try {
      if (this.confirmations.has(key)) {
        const saved = JSON.stringify(receipt)
        await this.options.tokens.set(entry.id, saved)
        if (await this.options.tokens.get(entry.id) !== saved) throw new Error('Couldn’t verify the report receipt')
        this.confirmations.delete(key)
      }
      await this.update(async (list) => {
        if (list.some((item) => item.id === entry.id)) return list
        const saved = await this.options.attempts.get(key)
        // A removal may have detached this receipt while waiting for the list lock.
        if (!saved || readAttempt(saved).id !== entry.id) return list
        const raw = await this.options.tokens.get(entry.id)
        if (raw === null) throw new Error('Couldn’t read the report receipt')
        const withdrawal = readWithdrawalKey(raw)
        return withdrawal?.confirmation ? [...list, entry] : list
      })
    } catch {
      return { ...outcome, listingPending: entry.id }
    }
    await this.clearAttempt(key)
    return outcome
  }

  private async fileOnce(draft: ReportDraft, key: string, { retryUnconfirmed, approved }: FileOptions): Promise<FileOutcome> {
    const previous = await this.previousAttempt(key)
    if (previous?.confirmed) return this.reconcile(previous.confirmed)
    // A read failure before dispatch means we cannot safely deduplicate or save the filing.
    const list = await this.read()
    // An error's signature finds the same problem: it goes once a day from here. A report the person wrote has a
    // signature of its own.
    if (isSignature(draft.signature)) {
      const now = this.now()
      const same = list.reverse().find((entry) => entry.signature === draft.signature && now - Date.parse(entry.filedAt) < SAME_PROBLEM_MS)
      if (same) return { status: same.existing ? 'existing' : 'filed', number: same.number, url: reportIssueUrl(same.number) }
    }
    const unresolved = previous?.attempt
    if (unresolved) {
      const recorded = list.find((entry) => entry.id === unresolved.id)
      if (recorded) {
        await this.clearAttempt(key)
        return { status: recorded.existing ? 'existing' : 'filed', number: recorded.number, url: reportIssueUrl(recorded.number) }
      }
    }
    if (previous?.hasKey) {
      return { status: 'not_sent', message: 'This phone already has a withdrawal key for this report. It can’t recover the earlier result here.' }
    }
    if (unresolved && !retryUnconfirmed) return { status: 'unconfirmed' }
    if (approved && !approved()) return { status: 'review_required' }
    if (!(this.options.online?.() ?? globalThis.navigator?.onLine ?? true)) {
      const url = unresolved ? undefined : prefilledIssueUrl(draft)
      const message = unresolved ? `The earlier attempt is still unconfirmed. ${OFFLINE_TEXT}` : OFFLINE_TEXT
      return url ? { status: 'browser', url } : { status: 'not_sent', message }
    }
    const origin = reportOrigin(this.options.plusUrl())
    if (!origin) return { status: 'not_sent', message: 'Check the Mousse Plus address in Settings and try again.' }
    const attempt = unresolved ?? { id: filingId(), signature: draft.signature }
    if (unresolved) {
      // Reuse the wire signature. Plus can recognize the issue by signature even if it cannot recover the first key.
      const marker = `<!-- ${draft.signature} -->`
      const body = draft.body.endsWith(marker) ? `${draft.body.slice(0, -marker.length)}<!-- ${attempt.signature} -->` : draft.body
      draft = { ...draft, signature: attempt.signature, body }
    } else {
      try {
        // Save before crossing the network boundary, so closing the app can't discard an uncertain delivery.
        await this.options.attempts.set(key, JSON.stringify(attempt))
        this.settledAttempts.delete(key)
      } catch (error) {
        await this.clearAttempt(key)
        throw error
      }
    }
    let readyToSend = false
    try {
      readyToSend = approved?.() ?? true
    } finally {
      if (!readyToSend && !unresolved) await this.clearAttempt(key)
    }
    if (!readyToSend) return { status: 'review_required' }
    const answer = await fileReport(this.options.http, origin, draft, { appVersion: this.options.appVersion, platform: this.options.platform })
    switch (answer.status) {
      case 'filed':
      case 'existing': {
        const entry: FiledReport = {
          id: attempt.id,
          number: answer.number,
          title: draft.title,
          signature: draft.signature,
          filedAt: new Date(this.now()).toISOString(),
          ...(answer.status === 'existing' ? { existing: true } : {}),
        }
        const receipt: ConfirmedFiling = { origin, token: answer.revokeToken, confirmation: { fingerprint: key, entry } }
        this.confirmations.set(key, receipt)
        return this.reconcile(receipt)
      }
      case 'limited':
        if (!unresolved) await this.clearAttempt(key)
        return {
          status: 'limited',
          message: answer.message ?? LIMITED_TEXT,
          ...(answer.retryAfter !== undefined ? { retryAt: this.now() + answer.retryAfter * 1000 } : {}),
        }
      case 'unconfirmed':
        return { status: 'unconfirmed' }
    }
  }

  /**
   * Takes back the filing `id` (its issue, or its +1). It leaves the list only when Plus took it back; when there is
   * nothing left to revoke from here, the outcome says the person may `remove` it instead.
   */
  async revoke(id: string): Promise<RevokeOutcome> {
    const list = await this.read().catch(() => undefined)
    if (!list) return { status: 'failed', message: 'This phone couldn’t read Your reports just now. Try again.' }
    const entry = list.find((other) => other.id === id)
    if (!entry) return { status: 'failed', message: 'This report isn’t on this phone’s list any more.' }
    const { number } = entry
    // A key that couldn't be read may still be there: try again, and never offer to forget it.
    const read = await this.options.tokens.get(id).then((saved) => ({ saved }), () => undefined)
    if (!read) return { status: 'failed', message: `This phone couldn’t read its key for #${number} just now. Try again.` }
    if (!read.saved) {
      return { status: 'failed', removable: true, message: `This phone has no key for #${number} any more, so it can’t revoke it. You can ask on the issue instead.` }
    }
    const key = readWithdrawalKey(read.saved)
    if (!key) {
      return { status: 'failed', message: 'This phone doesn’t know which Mousse Plus service filed this report. Its key is still saved. You can ask on the issue instead.' }
    }
    const answer = await revokeReport(this.options.http, key.origin, number, key.token)
    switch (answer.status) {
      case 'revoked':
        return this.remove(id).then(() => ({ status: 'revoked' }), () => ({ status: 'revoked', stillListed: true }))
      case 'forbidden': {
        const times = (this.refused.get(id) ?? 0) + 1
        this.refused.set(id, times)
        const message = `Mousse didn’t accept this phone’s key for #${number}, so the report stays as it is.`
        return times > 1 ? { status: 'failed', removable: true, message } : { status: 'failed', message }
      }
      case 'not_found':
        return { status: 'failed', removable: true, message: `Mousse doesn’t know #${number} any more, so there is nothing to revoke from here.` }
      case 'limited':
        return {
          status: 'failed',
          message: answer.message ?? REVOKE_LIMITED_TEXT,
          ...(answer.retryAfter !== undefined ? { retryAt: this.now() + answer.retryAfter * 1000 } : {}),
        }
      case 'unavailable':
        return { status: 'failed', message: answer.message ?? 'Mousse can’t revoke reports right now. Try again later.' }
      case 'unreachable':
        return { status: 'failed', message: UNREACHABLE_TEXT }
    }
  }

  /** Takes the filing `id` off this phone's list, with its token. Nothing is sent: the issue stays as it is. */
  async remove(id: string): Promise<void> {
    await this.update((list) => list.filter((entry) => entry.id !== id))
    this.refused.delete(id)
  }

  /** Calls `listener` when the list changed. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private async read(): Promise<FiledReport[]> {
    const parsed: unknown = JSON.parse((await this.options.list.read()) ?? '[]')
    if (!Array.isArray(parsed) || !parsed.every(validFiled)) throw new Error('Couldn’t read Your reports')
    return parsed
  }

  private update(change: (list: FiledReport[]) => FiledReport[] | Promise<FiledReport[]>): Promise<void> {
    const next = this.chain.then(async () => {
      const before = await this.read()
      const list = (await change(before)).slice(-KEEP)
      const text = JSON.stringify(list)
      if (text === JSON.stringify(before)) return
      const kept = new Set(list.map(({ id }) => id))
      const removed = before.filter(({ id }) => !kept.has(id))
      for (const { id } of removed) {
        const raw = await this.options.tokens.get(id)
        const withdrawal = raw ? readWithdrawalKey(raw) : undefined
        if (!withdrawal?.confirmation) continue
        // Keep the credential through the list write while preventing a leftover journal entry from restoring it.
        const { origin, token } = withdrawal
        await this.options.tokens.set(id, JSON.stringify({ origin, token }))
      }
      let stored: FiledReport[] | undefined
      try {
        await this.options.list.write(text)
      } catch (error) {
        stored = await this.read().catch(() => undefined)
        if (!stored || JSON.stringify(stored) !== text) throw error
      }
      if (!removed.length) return
      stored ??= await this.read().catch(() => undefined)
      if (!stored) return
      const present = new Set(stored.map(({ id }) => id))
      for (const { id } of removed) {
        if (!present.has(id)) await this.options.tokens.remove(id).catch(() => undefined)
      }
    })
    this.chain = next.catch(() => undefined)
    void next.then(() => { for (const listener of [...this.listeners]) listener() }).catch(() => undefined)
    return next
  }
}
