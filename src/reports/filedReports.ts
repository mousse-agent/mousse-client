// The reports filed from this phone: sending one through Mousse Plus, the list Settings › Your reports shows, and
// Revoke. The list (number, title, when) sits in the app's preferences; each report's revoke token sits apart in
// secure storage, is read only to revoke, and never reaches the screen or a log. One entry and one token per filing,
// under a local id: two filings that land on the same issue (one opened it, a later one added a +1) each keep their own
// token, and Revoke on either takes back only what that filing did.
import { fileReport, reportOrigin, revokeReport, type ReportsHttp } from './reportsApi'
import { isSignature, prefilledIssueUrl, reportIssueUrl, type ReportDraft } from './draft'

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
  /** `unlisted`: it went, but this phone couldn't add it to Your reports, so it can't be revoked from here. */
  | { status: 'filed' | 'existing'; number: number; url: string; unlisted?: true }
  /** Too many reports for now; nothing was sent. `retryAt`: when one may go again (ms), when Plus said. */
  | { status: 'limited'; message: string; retryAt?: number }
  /** The phone was offline before attempting a request. The full draft fits in GitHub's prefilled page. */
  | { status: 'browser'; url: string }
  | { status: 'not_sent'; message: string }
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

export interface ReportsOptions {
  http: ReportsHttp
  /** The Plus this phone uses now. */
  plusUrl(): string
  list: ReportListStorage
  tokens: ReportTokenStorage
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

interface WithdrawalKey {
  origin: string
  token: string
}

function readWithdrawalKey(saved: string): WithdrawalKey | undefined {
  try {
    const key = JSON.parse(saved) as Partial<WithdrawalKey> | null
    if (typeof key?.origin === 'string' && reportOrigin(key.origin) === key.origin && typeof key.token === 'string' && key.token) {
      return { origin: key.origin, token: key.token }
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
  private readonly filing = new Map<string, Promise<FileOutcome>>()
  private readonly unconfirmed = new Set<string>()

  constructor(private readonly options: ReportsOptions) {
    this.now = options.now ?? Date.now
  }

  /** The reports filed from here, newest first. */
  async list(): Promise<FiledReport[]> {
    return [...(await this.read())].reverse()
  }

  /** One request per draft while it is in flight. An unconfirmed draft stays unconfirmed for this session. */
  file(draft: ReportDraft): Promise<FileOutcome> {
    const key = draft.signature
    const pending = this.filing.get(key)
    if (pending) return pending
    if (this.unconfirmed.has(key)) return Promise.resolve({ status: 'unconfirmed' })
    const filing = this.fileOnce(draft).finally(() => this.filing.delete(key))
    this.filing.set(key, filing)
    return filing
  }

  private async fileOnce(draft: ReportDraft): Promise<FileOutcome> {
    // A read failure before dispatch means we cannot safely deduplicate or save the filing.
    const list = await this.read()
    // An error's signature finds the same problem: it goes once a day from here. A report the person wrote has a
    // signature of its own.
    if (isSignature(draft.signature)) {
      const now = this.now()
      const same = list.reverse().find((entry) => entry.signature === draft.signature && now - Date.parse(entry.filedAt) < SAME_PROBLEM_MS)
      if (same) return { status: same.existing ? 'existing' : 'filed', number: same.number, url: reportIssueUrl(same.number) }
    }
    if (!(this.options.online?.() ?? globalThis.navigator?.onLine ?? true)) {
      const url = prefilledIssueUrl(draft)
      return url ? { status: 'browser', url } : { status: 'not_sent', message: OFFLINE_TEXT }
    }
    const origin = reportOrigin(this.options.plusUrl())
    if (!origin) return { status: 'not_sent', message: 'Check the Mousse Plus address in Settings and try again.' }
    const answer = await fileReport(this.options.http, origin, draft, { appVersion: this.options.appVersion, platform: this.options.platform })
    switch (answer.status) {
      case 'filed':
      case 'existing': {
        const entry: FiledReport = {
          id: filingId(),
          number: answer.number,
          title: draft.title,
          signature: draft.signature,
          filedAt: new Date(this.now()).toISOString(),
          ...(answer.status === 'existing' ? { existing: true } : {}),
        }
        const outcome = { status: answer.status, number: answer.number, url: reportIssueUrl(answer.number) }
        // Save the origin beside the credential before making the filing visible in the list.
        try {
          const key: WithdrawalKey = { origin, token: answer.revokeToken }
          await this.options.tokens.set(entry.id, JSON.stringify(key))
          await this.update((list) => [...list, entry])
        } catch {
          // It went all the same. A token no entry points at is never read again, so it goes too.
          await this.options.tokens.remove(entry.id).catch(() => undefined)
          return { ...outcome, unlisted: true }
        }
        return outcome
      }
      case 'limited':
        return {
          status: 'limited',
          message: answer.message ?? LIMITED_TEXT,
          ...(answer.retryAfter !== undefined ? { retryAt: this.now() + answer.retryAfter * 1000 } : {}),
        }
      case 'unconfirmed':
        this.unconfirmed.add(draft.signature)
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
    await this.options.tokens.remove(id).catch(() => undefined)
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

  private update(change: (list: FiledReport[]) => FiledReport[]): Promise<void> {
    const next = this.chain.then(async () => {
      const changed = change(await this.read())
      const list = changed.slice(-KEEP)
      await this.options.list.write(JSON.stringify(list))
      // The oldest that no longer fit take their tokens with them: nothing would ever read those again.
      for (const dropped of changed.slice(0, changed.length - list.length)) await this.options.tokens.remove(dropped.id).catch(() => undefined)
    })
    this.chain = next.catch(() => undefined)
    void next.then(() => { for (const listener of [...this.listeners]) listener() }).catch(() => undefined)
    return next
  }
}
