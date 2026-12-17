// The reports filed from this phone: sending one through Mousse Plus, the list Settings › Your reports shows, and
// Revoke. The list (number, title, when) sits in the app's preferences; each report's revoke token sits apart in
// secure storage, is read only to revoke, and never reaches the screen or a log.
import { fileReport, revokeReport, type ReportsHttp } from './reportsApi'
import { isSignature, prefilledIssueUrl, reportIssueUrl, type ReportDraft } from './draft'

/** A report filed from this phone. */
export interface FiledReport {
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
  | { status: 'filed' | 'existing'; number: number; url: string }
  /** Too many reports for now; nothing was sent. `retryAt`: when one may go again (ms), when Plus said. */
  | { status: 'limited'; message: string; retryAt?: number }
  /** Mousse could not send it: the person can open GitHub's prefilled page (`url`) and send it from their account. */
  | { status: 'browser'; url: string; why: 'unavailable' | 'offline'; message?: string }

export type RevokeOutcome = { status: 'revoked' } | { status: 'failed'; message: string }

export interface ReportListStorage {
  read(): Promise<string | null>
  write(text: string): Promise<void>
}

export interface ReportTokenStorage {
  get(number: number): Promise<string | null>
  set(number: number, token: string): Promise<void>
  remove(number: number): Promise<void>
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
}

/** The same problem goes from here at most once in this long; again, the earlier report is shown. */
const SAME_PROBLEM_MS = 24 * 60 * 60_000
/** Reports kept in the list, newest last. */
const KEEP = 200

export const LIMITED_TEXT = 'Too many reports from this phone for now.'
export const UNREACHABLE_TEXT = 'Couldn’t reach Mousse. Check your internet connection and try again.'

function validFiled(value: unknown): value is FiledReport {
  const entry = value as FiledReport
  return Boolean(entry) && Number.isSafeInteger(entry.number) && entry.number > 0 && typeof entry.title === 'string' &&
    typeof entry.signature === 'string' && typeof entry.filedAt === 'string'
}

export class Reports {
  private readonly listeners = new Set<() => void>()
  /** Writes to the list one at a time. */
  private chain: Promise<unknown> = Promise.resolve()
  private readonly now: () => number

  constructor(private readonly options: ReportsOptions) {
    this.now = options.now ?? Date.now
  }

  /** The reports filed from here, newest first. */
  async list(): Promise<FiledReport[]> {
    return [...(await this.read())].reverse()
  }

  /**
   * Sends a draft the person saw and approved. On a 503 or with no answer, nothing was sent: the outcome carries
   * GitHub's prefilled page with the same draft.
   */
  async file(draft: ReportDraft): Promise<FileOutcome> {
    if (isSignature(draft.signature)) {
      const now = this.now()
      const same = (await this.read()).reverse().find((entry) => entry.signature === draft.signature && now - Date.parse(entry.filedAt) < SAME_PROBLEM_MS)
      if (same) return { status: same.existing ? 'existing' : 'filed', number: same.number, url: reportIssueUrl(same.number) }
    }
    const answer = await fileReport(this.options.http, this.options.plusUrl(), draft, { appVersion: this.options.appVersion, platform: this.options.platform })
    switch (answer.status) {
      case 'filed':
      case 'existing': {
        const entry: FiledReport = {
          number: answer.number,
          title: draft.title,
          signature: draft.signature,
          filedAt: new Date(this.now()).toISOString(),
          ...(answer.status === 'existing' ? { existing: true } : {}),
        }
        // The token first: a report listed here can be revoked. One that could not be kept is still listed.
        await this.options.tokens.set(answer.number, answer.revokeToken).catch(() => undefined)
        await this.update((list) => [...list.filter((other) => other.number !== entry.number), entry])
        return { status: answer.status, number: answer.number, url: reportIssueUrl(answer.number) }
      }
      case 'limited':
        return {
          status: 'limited',
          message: answer.message ?? LIMITED_TEXT,
          ...(answer.retryAfter !== undefined ? { retryAt: this.now() + answer.retryAfter * 1000 } : {}),
        }
      case 'unavailable':
        return { status: 'browser', url: prefilledIssueUrl(draft), why: 'unavailable', ...(answer.message ? { message: answer.message } : {}) }
      case 'unreachable':
        return { status: 'browser', url: prefilledIssueUrl(draft), why: 'offline' }
    }
  }

  /** Takes report `number` back. It leaves the list only when Plus took it back. */
  async revoke(number: number): Promise<RevokeOutcome> {
    const token = await this.options.tokens.get(number).catch(() => null)
    if (!token) return { status: 'failed', message: `This phone has no key for #${number} any more, so it can’t revoke it. You can ask on the issue instead.` }
    const answer = await revokeReport(this.options.http, this.options.plusUrl(), number, token)
    switch (answer.status) {
      case 'revoked':
        await this.update((list) => list.filter((entry) => entry.number !== number))
        await this.options.tokens.remove(number).catch(() => undefined)
        return { status: 'revoked' }
      case 'forbidden':
        return { status: 'failed', message: `Mousse didn’t accept this phone’s key for #${number}, so the report stays as it is.` }
      case 'not_found':
        return { status: 'failed', message: `Mousse doesn’t know #${number} any more, so there is nothing to revoke from here.` }
      case 'unavailable':
        return { status: 'failed', message: answer.message ?? 'Mousse can’t revoke reports right now. Try again later.' }
      case 'unreachable':
        return { status: 'failed', message: UNREACHABLE_TEXT }
    }
  }

  /** Calls `listener` when the list changed. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private async read(): Promise<FiledReport[]> {
    try {
      const parsed = JSON.parse((await this.options.list.read()) ?? '[]') as unknown
      return Array.isArray(parsed) ? parsed.filter(validFiled) : []
    } catch {
      return []
    }
  }

  private update(change: (list: FiledReport[]) => FiledReport[]): Promise<void> {
    const next = this.chain.then(async () => {
      const list = change(await this.read()).slice(-KEEP)
      await this.options.list.write(JSON.stringify(list))
    })
    this.chain = next.catch(() => undefined)
    return next.finally(() => { for (const listener of [...this.listeners]) listener() })
  }
}
