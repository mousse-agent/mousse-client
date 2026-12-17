// A problem report: the draft an error's Report button or Settings › Report a problem builds, what is cleaned out of
// it, the signature that finds the same problem again, and GitHub's prefilled page for when Mousse can't send it.
// It follows the desktop's (mousse/src/shared/bugReports.ts), with what a phone adds: its own storage paths, and the
// names of its computers and threads, which never leave it.
//
// By default a draft holds no data of the person's: the error as Mousse words it, with secrets, paths, emails,
// addresses and names taken out. Diagnostics join it only when the person turns them on, and the draft they see is
// exactly what is sent.

/** Where the phone's reports go. */
export const REPORT_REPOSITORY = 'mousse-agent/mousse-client'
export const REPORT_ISSUES_URL = `https://github.com/${REPORT_REPOSITORY}/issues`

/** Longest title and body sent (the server takes no more). */
export const REPORT_TITLE_MAX = 200
export const REPORT_BODY_MAX = 30_000
/** A prefilled new-issue URL stays under what browsers and GitHub take. */
const PREFILLED_URL_MAX = 7_500

/** What a report starts from: an error on screen, or a person describing a problem (Settings › Report a problem). */
export interface ReportSource {
  /** `button`: a person pressed Report on an error. `person`: they opened Report a problem and describe it. */
  kind: 'button' | 'person'
  /** A short title, such as the error's heading. */
  title: string
  /** The error's message. */
  message: string
  /** The reference the error was logged under. */
  reference?: string
  /** The error's code, such as `provider_error`. */
  code?: string
  /** The stack, when there is one. */
  stack?: string
  /** Where it showed: `toast`, `thread`, `bot chat`, `screen`. */
  surface?: string
}

/** What "Include diagnostics" adds, already cleaned. */
export interface ReportDiagnostics {
  /** `Mousse for phones 0.5.0`. */
  app: string
  /** `Android 15`. */
  os: string
  /** `WebView 131`. */
  runtime?: string
  /** The Connection screen's copy text, one block per computer, cleaned. */
  connections: string[]
  /** The phone's last crash, cleaned. */
  crash?: string
}

/** A draft as shown and sent. */
export interface ReportDraft {
  title: string
  body: string
  /** Finds the same problem again (dedupe). */
  signature: string
}

/** A name that never leaves the phone, and what it reads as in a report. */
export interface CleanName {
  text: string
  /** `[computer]`, `[thread]`, `[project]`, `[bot]`. */
  as: string
}

/** What cleaning knows about this phone, so it can take its names and addresses out of the text. */
export interface CleanContext {
  /** Computer, thread, project and bot names, and the computers' ids. */
  names?: readonly CleanName[]
  /** Hosts the phone reaches its computers at (`192.168.1.20:7443`, `studio.tail.ts.net`), relays included. */
  addresses?: readonly string[]
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** A whole name: not inside a longer word, nor a placeholder already put in (`[computer]`), so cleaning twice changes nothing. */
function wholeName(text: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}_\\[])${escapeRegExp(text)}(?![\\p{L}\\p{N}_\\]])`, 'giu')
}

/** `host`, `host:port` or `[v6]:port` without its port and brackets. */
function hostOf(address: string): string {
  const text = address.trim()
  if (text.startsWith('[')) return text.slice(1, Math.max(1, text.indexOf(']')))
  const colon = text.indexOf(':')
  return colon > 0 && colon === text.lastIndexOf(':') ? text.slice(0, colon) : text
}

/**
 * Names that are the app's own words, kept: a project called `mousse` says nothing about its owner, and taking it out
 * would take "Mousse" out of every message.
 */
const APP_WORDS = new Set(['mousse', 'mousse-client', 'mousse-plus', 'mousse-net', 'mousse relay', 'computer', 'phone', 'thread', 'project', 'bot', 'relay', 'error'])

/** IPv6: eight groups, or a `::` form with at least three groups. Times (`10:42:13`) have fewer and stay. */
const IPV6 = /(?<![\w:.])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?=(?:[0-9a-f]{0,4}:){3})(?:[0-9a-f]{1,4}:){1,6}(?::[0-9a-f]{1,4}){1,6}|(?:[0-9a-f]{1,4}:){2,6}:)(?![\w:])/gi

/**
 * Takes the person out of a text: secrets and tokens, the phone's computer and thread names and the addresses it
 * reaches them at, home folders and phone storage paths, emails, IP addresses and long hex strings that may be ids.
 * What is left is the problem as Mousse words it.
 */
export function cleanReportText(text: string, context: CleanContext = {}): string {
  let out = text
    .replace(/\b(?:Bearer|Basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '[secret]')
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}\b/g, '[secret]')
    .replace(/\bgh[pousr]_[A-Za-z0-9_]{10,}\b/g, '[secret]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{10,}\b/g, '[secret]')
    .replace(/\bxox[abposr]-[A-Za-z0-9-]{8,}\b/g, '[secret]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[secret]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[secret]')
    .replace(/([?&#](?:api[_-]?key|key|token|secret|password|access_token|auth|sig|signature|code|v)=)[^&#\s]+/gi, '$1[secret]')
    .replace(/((?:api[_-]?key|token|secret|password|passwd|authorization)["']?\s*[:=]\s*["']?)[^\s"',;]{4,}/gi, '$1[secret]')
    .replace(/-----BEGIN [A-Z ]+-----[\s\S]*?-----END [A-Z ]+-----/g, '[secret]')
  // Addresses before names and IPs, so `studio.local:7443` goes whole.
  const hosts = [...new Set((context.addresses ?? []).map(hostOf).filter((host) => host.length >= 3))]
    .sort((a, b) => b.length - a.length)
  for (const host of hosts) {
    const bare = escapeRegExp(host)
    out = out.replace(new RegExp(`(?<![\\w.:-])(?:\\[${bare}\\]|${bare})\\.?(?::\\d{1,5})?(?![\\w.-])`, 'gi'), '[address]')
  }
  const names = [...(context.names ?? [])].filter((name) => name.text.trim().length >= 3 && !APP_WORDS.has(name.text.trim().toLowerCase()))
    .sort((a, b) => b.text.length - a.text.length)
  const withoutNames = (text: string) => names.reduce((next, name) => next.replace(wholeName(name.text.trim()), name.as), text)
  out = withoutNames(out)
    .replace(/content:\/\/[^\s"'`)]+/gi, '[file]')
    .replace(/(?:file:\/\/)?\/(?:storage\/emulated\/\d+|sdcard|storage\/[0-9A-F]{4}-[0-9A-F]{4})(?:\/[^\s"'`):]*)?/gi, '[file]')
    .replace(/[A-Za-z]:[\\/](?:Users|Documents and Settings)[\\/][^\\/\s"'`:]+/gi, '~')
    .replace(/\/(?:Users|home)\/[^/\s"'`:]+/g, '~')
    .replace(/\/root(?=\/|\b)/g, '~')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[ip]')
    .replace(IPV6, '[ip]')
    .replace(/\b[0-9a-f]{32,}\b/gi, '[id]')
  // Names again: a home folder shortened above (`/Users/alex/code/app` to `~/code/app`) can now read as a project's
  // path. Cleaning once is then final, so a draft sent as shown is never changed again on the way out.
  return withoutNames(out)
}

/** A stack with paths shortened to the app's own files and nothing of the person's. */
export function cleanStack(stack: string, context: CleanContext = {}): string {
  return cleanReportText(stack, context)
    .split('\n')
    .slice(0, 14)
    .map((line) => line
      // Keep the file name inside the app bundle: `https://localhost/assets/index-abc.js:12:3` → `index-abc.js:12:3`.
      .replace(/(?:file:\/\/\/?|capacitor:\/\/[^/]*\/|https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/)?(?:[^\s()@]*[\\/])?([^\\/\s()@]+\.(?:m?js|tsx?|cjs))/g, '$1')
      .trimEnd())
    .join('\n')
}

/** The template of a message: numbers, ids, quoted names and paths taken out, so one problem reads the same each time. */
export function messageTemplate(message: string): string {
  return message
    .replace(/Reference:\s*\S+/gi, '')
    .replace(/(["'`“‘]).*?(["'`”’])/g, '…')
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, '#')
    .replace(/[~/\\][^\s]*/g, '…')
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .slice(0, 160)
}

/** FNV-1a, 64 bits as hex: the desktop's, so the same input gives the same signature on both. */
export function hash64(text: string): string {
  let h = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  for (let i = 0; i < text.length; i++) {
    h ^= BigInt(text.charCodeAt(i))
    h = (h * prime) & 0xffffffffffffffffn
  }
  return h.toString(16).padStart(16, '0')
}

/** The top frames of a stack by function and file, without line numbers that move between builds. */
function stackFrames(stack: string | undefined): string[] {
  if (!stack) return []
  return stack.split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('at ') || /@/.test(line))
    .slice(0, 5)
    .map((line) => line.replace(/:\d+(?::\d+)?\)?$/, '').replace(/-[A-Za-z0-9_]{6,}\.js/, '.js').replace(/\(.*[\\/]/, '('))
}

/**
 * The problem's signature: its code, the top frames of its stack, and the template of its message. The same problem on
 * another phone or build gives the same signature; it is written into the issue so the next report finds it.
 */
export function reportSignature(source: Pick<ReportSource, 'code' | 'stack' | 'message' | 'title'>): string {
  const frames = stackFrames(source.stack)
  const basis = [source.code ?? '', ...frames, frames.length ? '' : messageTemplate(source.message || source.title)].join('|')
  return `mousse-sig-${hash64(basis).slice(0, 12)}`
}

/** Whether `text` is a signature as the phone makes them. */
export function isSignature(text: string): boolean {
  return /^mousse-sig-[0-9a-f]{12}$/.test(text)
}

/** The reference at the end of a message (`… Reference: 1ecec6b5-…`), apart. */
export function splitReference(message: string): { text: string; reference?: string } {
  const match = /\s*Reference:\s*(\S+)\s*$/.exec(message)
  if (!match) return { text: message.trim() }
  return { text: message.slice(0, match.index).trim(), reference: match[1] }
}

/** The diagnostics section, exactly as it is added to a draft. */
export function diagnosticsSection(diagnostics: ReportDiagnostics): string {
  const lines = [
    '### Diagnostics',
    '',
    `- App: ${diagnostics.app}`,
    `- OS: ${diagnostics.os}`,
    ...(diagnostics.runtime ? [`- Runtime: ${diagnostics.runtime}`] : []),
  ]
  for (const block of diagnostics.connections) {
    lines.push('', '<details><summary>Connection</summary>', '', '```', block, '```', '', '</details>')
  }
  if (diagnostics.crash) lines.push('', '<details><summary>Last crash</summary>', '', '```', diagnostics.crash, '```', '', '</details>')
  return lines.join('\n')
}

/** The diagnostics as the draft screen shows them: the section without its markup. */
export function diagnosticsPreview(diagnostics: ReportDiagnostics): string {
  return diagnosticsSection(diagnostics)
    .replace(/^### Diagnostics\n\n/, '')
    .replace(/<details><summary>(.*?)<\/summary>/g, '$1:')
    .replace(/<\/details>|```/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * The draft: a title, and a body with the error and where it showed. No data of the person's; a `person` report starts
 * empty for them to fill in.
 */
export function buildReportDraft(source: ReportSource, context: CleanContext = {}): ReportDraft {
  const clean = (text: string) => cleanReportText(text, context)
  if (source.kind === 'person') {
    return { title: clean(source.title).trim().slice(0, REPORT_TITLE_MAX), body: clean(source.message).trim(), signature: reportSignature(source) }
  }
  const { text: message, reference: inlineReference } = splitReference(source.message)
  const reference = source.reference ?? inlineReference
  const title = clean(source.title || message.split('\n')[0] || 'Error').replace(/\s+/g, ' ').trim().slice(0, REPORT_TITLE_MAX)
  const body: string[] = ['### Error', '', '```', clean(message).slice(0, 4000) || '(no message)', '```']
  const facts = [
    ...(source.code ? [`- Code: \`${source.code.slice(0, 80)}\``] : []),
    ...(reference ? [`- Reference: \`${reference.slice(0, 64)}\``] : []),
    ...(source.surface ? [`- Shown in: ${source.surface}`] : []),
    '- Reported by: the Report button on the phone',
  ]
  body.push('', ...facts)
  if (source.stack?.trim()) body.push('', '<details><summary>Stack</summary>', '', '```', cleanStack(source.stack, context), '```', '', '</details>')
  return { title, body: body.join('\n').slice(0, REPORT_BODY_MAX), signature: reportSignature(source) }
}

/**
 * The draft as sent: the title and body as the person left them, the diagnostics section when they turned it on, and
 * the hidden signature line. A report the person wrote themselves takes its signature from their title.
 */
export function finalDraft(draft: ReportDraft, edited: { title: string; body: string }, diagnostics?: ReportDiagnostics, person = false): ReportDraft {
  const title = edited.title.replace(/\s+/g, ' ').trim().slice(0, REPORT_TITLE_MAX)
  const signature = person ? reportSignature({ title, message: '' }) : draft.signature
  const marker = `<!-- ${signature} -->`
  const base = edited.body.replace(`<!-- ${draft.signature} -->`, '').trimEnd()
  const body = [base, ...(diagnostics ? [diagnosticsSection(diagnostics)] : []), marker].filter(Boolean).join('\n\n')
  return { title, body: body.slice(0, REPORT_BODY_MAX), signature }
}

/** The body without its hidden signature line, as the draft screen shows it. */
export function withoutSignature(draft: ReportDraft): string {
  return draft.body.replace(`<!-- ${draft.signature} -->`, '').trimEnd()
}

/** GitHub's prefilled new-issue page, for when Mousse can't send the report. The body is cut to fit a URL. */
export function prefilledIssueUrl(draft: Pick<ReportDraft, 'title' | 'body'>): string {
  const base = `${REPORT_ISSUES_URL}/new?title=${encodeURIComponent(draft.title)}&body=`
  let body = draft.body
  while (body.length > 0 && base.length + encodeURIComponent(body).length > PREFILLED_URL_MAX) body = body.slice(0, Math.floor(body.length * 0.8))
  return base + encodeURIComponent(body === draft.body ? body : `${body}\n\n(cut to fit)`)
}

/** A report's issue. The phone makes the link from the number itself, so it only ever opens the report repository. */
export function reportIssueUrl(number: number): string {
  return `${REPORT_ISSUES_URL}/${number}`
}
