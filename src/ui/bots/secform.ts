// `/secform` in a bot's chat, ported from mousse/src/shared/secform.ts, automationKeys.ts and secretRequests.ts: what
// the composer opens for what was typed after the command (read here, never by a model), the names a secret may be
// kept under, the checks a value passes before it is sent, and the words of the chip a form leaves in the chat.
//
// - `/secform` gives one blank field, `/secform 3` three blank fields.
// - `/secform for email, password and openrouterkey` gives three named fields: Email (plain text, EMAIL), Password
//   (masked, PASSWORD) and Openrouter API key (masked, OPENROUTER_API_KEY).
//
// A field is masked unless its name is one of a few plain words (email, username, host, url...). The name is what the
// bot is told; it never sees a value.
import { SECFORM_MAX_FIELDS, type SecformExpiry, type SecretShareView } from '../../connection/botSecrets'

export interface SecformField {
  /** What the form shows above the field; empty for a blank field the person names in the form. */
  label: string
  /** The secret's name; empty for a blank field. */
  name: string
  /** Shown as dots, with show/hide. False only for plain words such as email or username. */
  masked: boolean
}

/** A key's name: an environment-variable-style word, so it reads the same in a tool's settings. */
export const KEY_NAME = /^[A-Z][A-Z0-9_]{0,63}$/
/** The most one secret's value may hold, in UTF-8 bytes. */
export const MAX_SECRET_VALUE_BYTES = 16 * 1024
/** The fewest characters a secret's value has. */
export const MIN_SECRET_VALUE_LENGTH = 4

export function isKeyName(value: unknown): value is string {
  return typeof value === 'string' && KEY_NAME.test(value)
}

/** A typed name made a key's name ("github token" → GITHUB_TOKEN), or null when it cannot be one. */
export function keyNameOf(text: string): string | null {
  const name = text.trim().toUpperCase().replace(/[\s.-]+/g, '_')
  return isKeyName(name) ? name : null
}

/** Why a value can't be kept, in words that never repeat it; undefined when it can. */
export function secretValueProblem(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0) return 'Enter the secret.'
  if (value.length < MIN_SECRET_VALUE_LENGTH) return `A secret is at least ${MIN_SECRET_VALUE_LENGTH} characters.`
  // A command's environment cannot hold a NUL, and a refusal to start one would echo the value.
  if (value.includes('\u0000')) return 'A secret cannot hold a NUL character.'
  if (new TextEncoder().encode(value).length > MAX_SECRET_VALUE_BYTES) return 'A secret holds at most 16 KB.'
  return undefined
}

/** Words whose value is shown as typed, compared without spaces, dashes or underscores. */
const PLAIN_WORDS = new Set([
  'email',
  'emailaddress',
  'mail',
  'username',
  'user',
  'userid',
  'login',
  'account',
  'accountid',
  'clientid',
  'projectid',
  'orgid',
  'host',
  'hostname',
  'server',
  'url',
  'endpoint',
  'domain',
  'port',
  'region',
])

/** Kinds of key that are not a service's API key ("ssh key" stays SSH_KEY). */
const NOT_API_KEYS = new Set(['ssh', 'private', 'public', 'gpg', 'pgp', 'license', 'licence', 'deploy', 'signing', 'encryption', 'master', 'access', 'secret'])

const COMMAND = /^\/secform(?:\s+([\s\S]*))?$/i
const SEPARATORS = /\s*(?:,|;|&|\+|\band\b)\s*/i

/** The fields `/secform` opens with, or null when the text is not that command. Parsed here, never by a model. */
export function parseSecform(text: string): SecformField[] | null {
  const match = COMMAND.exec(text.trim())
  if (!match) return null
  const rest = (match[1] ?? '').trim().replace(/[.!?]+$/, '').trim()
  if (rest === '') return blankFields(1)
  if (/^\d+$/.test(rest)) return blankFields(Math.max(1, Number(rest)))

  const counted = /^(\d+)\s+(?:fields?\s+)?([\s\S]+)$/i.exec(rest)
  const count = counted ? Number(counted[1]) : 0
  const list = (counted ? counted[2]! : rest).replace(/^(?:for|with)\s+/i, '')
  const fields: SecformField[] = []
  const used = new Set<string>()
  for (const part of list.split(SEPARATORS)) {
    const label = part.trim()
    if (!label || fields.length >= SECFORM_MAX_FIELDS) continue
    const field = secformField(label)
    field.name = uniqueName(field.name, used)
    fields.push(field)
  }
  if (fields.length === 0) return blankFields(count || 1)
  return [...fields, ...blankFields(Math.min(count, SECFORM_MAX_FIELDS) - fields.length)]
}

/** One named field from what the person typed: its label, its secret name and whether it is masked. */
export function secformField(typed: string): SecformField {
  const words = typed
    .replace(/[^A-Za-z0-9 _.-]+/g, ' ')
    .trim()
    .split(/[\s_.-]+/)
    .filter(Boolean)
  const compact = words.join('').toLowerCase()
  const masked = !PLAIN_WORDS.has(compact)
  if (isKeyName(typed.trim())) return { label: typed.trim(), name: typed.trim(), masked }

  const service = apiKeyService(words)
  if (service) {
    return { label: `${capitalise(service.join(' '))} API key`, name: `${service.join('_').toUpperCase()}_API_KEY`, masked }
  }
  const label = capitalise(words.join(' ') || typed.trim())
  return { label, name: keyNameOf(words.join(' ')) ?? 'SECRET', masked }
}

/** "openrouterkey", "openrouter key" and "openrouter api key" are OpenRouter's API key: the service's words. */
function apiKeyService(words: string[]): string[] | undefined {
  const lower = words.map((word) => word.toLowerCase())
  let service: string[]
  if (lower.length >= 3 && lower.at(-2) === 'api' && lower.at(-1) === 'key') service = words.slice(0, -2)
  else if (lower.length >= 2 && (lower.at(-1) === 'key' || lower.at(-1) === 'apikey')) service = words.slice(0, -1)
  else if (lower.length === 1 && /^[a-z0-9]+?(?:api)?key$/.test(lower[0]!) && !/^(?:api)?key$/.test(lower[0]!)) {
    service = [words[0]!.replace(/(?:api)?key$/i, '')]
  } else return undefined
  if (service.length === 0) return undefined
  if (service.length === 1 && (service[0]!.toLowerCase() === 'api' || NOT_API_KEYS.has(service[0]!.toLowerCase()))) {
    return undefined
  }
  return service.every((word) => /^[A-Za-z0-9]+$/.test(word)) && /^[A-Za-z]/.test(service[0]!) ? service : undefined
}

function blankFields(count: number): SecformField[] {
  const n = Math.max(0, Math.min(SECFORM_MAX_FIELDS, Number.isFinite(count) ? Math.floor(count) : 0))
  return Array.from({ length: n }, () => ({ label: '', name: '', masked: true }))
}

function uniqueName(name: string, used: Set<string>): string {
  let candidate = name
  for (let n = 2; used.has(candidate); n += 1) candidate = `${name}_${n}`
  used.add(candidate)
  return candidate
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** A name as typed, made a key name (`openrouter key` → `OPENROUTER_KEY`); empty while there is none. */
export function cleanSecretName(typed: string): string {
  const trimmed = typed.trim()
  if (!trimmed) return ''
  const keyed: boolean = isKeyName(trimmed)
  return keyed ? trimmed : keyNameOf(trimmed.replace(/[^A-Za-z0-9 _.-]+/g, ' ')) ?? trimmed.toUpperCase()
}

export function secformExpiryLabel(expiry: SecformExpiry): string {
  return expiry === '1h' ? '1 hour' : expiry === '1d' ? '1 day' : expiry === '7d' ? '7 days' : 'Never'
}

/** The chip's words: "Shared 2 secrets: GITHUB_TOKEN, DB_PASS". */
export function secretShareTitle(names: readonly string[]): string {
  return `Shared ${names.length} ${names.length === 1 ? 'secret' : 'secrets'}: ${names.join(', ')}`
}

/** What follows the chip's title: "expires in 1 day", "expired", "revoked". */
export function secretShareStatus(view: Pick<SecretShareView, 'state' | 'expiresAt' | 'singleUse'>, now: number): string {
  if (view.state !== 'saved') return view.state
  const time = view.expiresAt ? `expires in ${timeLeft(Date.parse(view.expiresAt) - now)}` : 'no expiry'
  return view.singleUse ? `${time} · single use` : time
}

/** Its state now: a form past its end reads expired before the computer that keeps it has swept it. */
export function secretShareStateAt(share: SecretShareView, now: number): SecretShareView['state'] {
  if (share.state === 'saved' && share.expiresAt && Date.parse(share.expiresAt) <= now) return 'expired'
  return share.state
}

/** "1 day", "3 hours", "40 minutes": rounded up, so it never reads as less time than is left. */
export function timeLeft(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000))
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
  const hours = Math.ceil(minutes / 60)
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'}`
  const days = Math.round(hours / 24)
  return `${days} ${days === 1 ? 'day' : 'days'}`
}
