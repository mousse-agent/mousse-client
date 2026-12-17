// Mousse Plus's anonymous reports (`POST <Plus URL>/v1/reports`, JSON). Plus files the issue on GitHub as its own bot,
// cleans it again and keeps nothing about who sent it. Filing gives back a revoke token, the only way to take the
// report back later: it is a secret, kept in secure storage (filedReports.ts) and never shown or logged.
import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { checkPlusAddress, DEFAULT_PLUS_URL } from '../plus/plusAddress'
import { REPORT_REPOSITORY, type ReportDraft } from './draft'

/**
 * Allow time for a slow response and its withdrawal key. Plus gives a request 30 seconds, then up to 2 seconds to
 * store what GitHub did and 5 seconds to take back an issue it couldn't store.
 */
export const REPORTS_TIMEOUT_MS = 40_000

export interface ReportsHttpRequest {
  url: string
  body: Record<string, unknown>
  timeoutMs: number
}

export interface ReportsHttpResponse {
  status: number
  /** The parsed JSON body; a string or nothing when the answer was not JSON. */
  data: unknown
  headers?: Record<string, string>
}

/** One JSON POST. Rejects when nothing answered (offline, Plus unreachable, timed out). */
export type ReportsHttp = (request: ReportsHttpRequest) => Promise<ReportsHttpResponse>

/**
 * The app's: on a phone the native HTTP client (no browser CORS between the app's page and Plus), in a browser fetch.
 * Neither logs the request or the answer (capacitor.config.ts turns bridge logging off on every platform).
 */
export const nativeReportsHttp: ReportsHttp = async ({ url, body, timeoutMs }) => {
  if (Capacitor.isNativePlatform()) {
    const response = await CapacitorHttp.post({
      url,
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      data: body,
      responseType: 'json',
      disableRedirects: true,
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
    })
    return { status: response.status, data: response.data, headers: response.headers }
  }
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await response.text()
  let data: unknown = text
  try { data = text ? JSON.parse(text) : undefined } catch { /* not JSON */ }
  const headers: Record<string, string> = {}
  response.headers.forEach((value, key) => { headers[key] = value })
  return { status: response.status, data, headers }
}

/** What filing did, as Plus answered. */
export type FileAnswer =
  | { status: 'filed' | 'existing'; number: number; revokeToken: string }
  /** Too many reports from here: nothing was sent. `retryAfter` in seconds, when Plus said. */
  | { status: 'limited'; message?: string; retryAfter?: number }
  /** Plus may have filed it even when a response was missing or indicated a failure. */
  | { status: 'unconfirmed' }

export type RevokeAnswer =
  | { status: 'revoked' }
  /** Plus did not take the token (403). */
  | { status: 'forbidden' }
  /** Plus does not know the report (404). */
  | { status: 'not_found' }
  /** Too many revokes from here (429). `retryAfter` in seconds, when Plus said. */
  | { status: 'limited'; message?: string; retryAfter?: number }
  | { status: 'unavailable'; message?: string }
  | { status: 'unreachable' }

/** The reports endpoint of the Plus at `plusUrl`. */
export function reportsEndpoint(plusUrl: string): string {
  return `${plusUrl.replace(/\/+$/, '')}/v1/reports`
}

/** The HTTPS origin accepted by Advanced, including the canonical name of the hosted service. */
export function reportOrigin(address: string): string | undefined {
  const checked = checkPlusAddress(address)
  return checked.ok && address.trim() ? checked.address || DEFAULT_PLUS_URL : undefined
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}

/** Plus's own words, when it sent some, cut to a line. */
function messageOf(data: unknown): string | undefined {
  const message = record(data).message
  return typeof message === 'string' && message.trim() ? message.trim().slice(0, 300) : undefined
}

/** Seconds until the next report may go: the body's `retryAfter`, else the Retry-After header. */
function retryAfterOf(response: ReportsHttpResponse): number | undefined {
  const fromBody = record(response.data).retryAfter
  const header = Object.entries(response.headers ?? {}).find(([key]) => key.toLowerCase() === 'retry-after')?.[1]
  const value = typeof fromBody === 'number' || typeof fromBody === 'string' ? Number(fromBody) : header !== undefined ? Number(header) : NaN
  return Number.isFinite(value) && value >= 0 ? Math.ceil(value) : undefined
}

async function post(http: ReportsHttp, plusUrl: string, body: Record<string, unknown>): Promise<ReportsHttpResponse | undefined> {
  try {
    return await http({ url: reportsEndpoint(plusUrl), body, timeoutMs: REPORTS_TIMEOUT_MS })
  } catch {
    // The failure's own words can carry the address; nothing of it is kept or shown.
    return undefined
  }
}

/** Files `draft` through Plus. Never throws. */
export async function fileReport(http: ReportsHttp, plusUrl: string, draft: ReportDraft, about: { appVersion?: string; platform?: string } = {}): Promise<FileAnswer> {
  const response = await post(http, plusUrl, {
    repository: REPORT_REPOSITORY,
    action: 'file',
    title: draft.title,
    body: draft.body,
    signature: draft.signature,
    ...(about.appVersion ? { appVersion: about.appVersion } : {}),
    ...(about.platform ? { platform: about.platform } : {}),
  })
  if (!response) return { status: 'unconfirmed' }
  const data = record(response.data)
  if (response.status === 200) {
    const { status, number, revokeToken } = data
    if ((status === 'filed' || status === 'existing') && Number.isSafeInteger(number) && (number as number) > 0 && typeof revokeToken === 'string' && revokeToken.length >= 16) {
      return { status, number: number as number, revokeToken }
    }
  }
  if (response.status === 429 && data.status === 'limited') {
    const message = messageOf(data)
    const retryAfter = retryAfterOf(response)
    return { status: 'limited', ...(message ? { message } : {}), ...(retryAfter !== undefined ? { retryAfter } : {}) }
  }
  // Plus can return 503 after a GitHub write whose cleanup was best effort.
  return { status: 'unconfirmed' }
}

/** Takes report `number` back with its token. Never throws. */
export async function revokeReport(http: ReportsHttp, plusUrl: string, number: number, revokeToken: string): Promise<RevokeAnswer> {
  const response = await post(http, plusUrl, { repository: REPORT_REPOSITORY, action: 'revoke', number, revokeToken })
  if (!response) return { status: 'unreachable' }
  // Only Plus's own answers count: a captive portal or proxy can answer 200, 403 or 404 too, and taking one of those
  // for Plus's would drop a report from the list, or offer to forget a key that still works.
  const { status, message: detail } = record(response.data)
  if (response.status === 200 && status === 'revoked') return { status: 'revoked' }
  if (response.status === 403 && status === 'forbidden' && detail === 'That revoke token is not right for this report.') return { status: 'forbidden' }
  if (response.status === 404 && status === 'not_found' && detail === 'No report with that number was sent through Mousse.') return { status: 'not_found' }
  const message = typeof detail === 'string' && !detail.includes(revokeToken) ? messageOf(response.data) : undefined
  if (response.status === 429 && status === 'limited') {
    const retryAfter = retryAfterOf(response)
    return { status: 'limited', ...(message ? { message } : {}), ...(retryAfter !== undefined ? { retryAfter } : {}) }
  }
  return { status: 'unavailable', ...(response.status === 503 && message ? { message } : {}) }
}
