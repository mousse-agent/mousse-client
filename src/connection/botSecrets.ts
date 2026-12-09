// `/secform` for a bot from the phone (#81): the person shares named secrets with a bot of the computer, reads the
// chips of what was shared and revokes them, with the computer's `bots.secrets.share`, `.list` and `.revoke` (as the
// desktop's personalBotsClient.ts calls them for a bot of another computer). Shapes follow mousse/src/shared/secform.ts
// and mousse/src/shared/bots/personal/methods.ts.
//
// A value is sent once, in `values` of `bots.secrets.share`, apart from the names in `fields`. Nothing keeps one after
// the call returns, logs one or puts one in an error: an error whose words would repeat a value says plainer words
// instead (`withoutValues`). Every call carries `window: 'person'` (the desktop's `BOT_PERSON_KEY`): a phone carries
// only its person, so these calls, and no others, say so. `SessionBots` makes the calls (bots.ts).
//
// One submission of the form keeps one request id (the call's idempotency key) for every time it is sent: the computer
// matches a repeat on that id and the names, never the values, and answers it with the first share, so an answer lost
// on the way never makes a second share. Without the values, a lost answer is found again in `bots.secrets.list`
// (`sharedSince`).
import { canonicalJson } from '../net/canonical'

/** How long the secrets of one form are kept. */
export type SecformExpiry = '1h' | '1d' | '7d' | 'never'

export const SECFORM_EXPIRIES: readonly SecformExpiry[] = ['1h', '1d', '7d', 'never']

export const DEFAULT_SECFORM_EXPIRY: SecformExpiry = '1d'

/** The most fields one form sends (the desktop's `SECFORM_MAX_FIELDS`). */
export const SECFORM_MAX_FIELDS = 20

/** Where shared secrets stand: kept and usable, past their time (or used up), or taken back. */
export type SecretShareState = 'saved' | 'expired' | 'revoked'

/** One form's secrets as the chat's chip shows them. Never holds a value. */
export interface SecretShareView {
  shareId: string
  /** The names they are kept under, in the form's order. */
  names: string[]
  createdAt: string
  expiresAt?: string
  singleUse?: true
  state: SecretShareState
}

/** One field as the form sends it, once. */
export interface SecformValue {
  name: string
  label?: string
  value: string
}

/** What Save securely sends. */
export interface BotSecretShare {
  fields: readonly SecformValue[]
  expiry: SecformExpiry
  singleUse: boolean
}

/** The key a call from a person at a Mousse window carries (the desktop's `BOT_PERSON_KEY`), and its value. */
export const BOT_PERSON_KEY = 'window'
export const BOT_PERSON = 'person'

/** The plain words of a refusal whose own words would have repeated a value. */
export const SECRETS_NOT_SHARED = 'That did not work. Try again.'

/**
 * The most bytes one share's params may take. A request travels in one message of 64 KiB (the engine's frame, the
 * session's header) and the computer takes params of at most 64 KiB; the rest of the request (its ids, the method, a
 * bot id) fits in what is left.
 */
export const SECRET_SHARE_MAX_PARAMS_BYTES = 64 * 1024 - 2048

/** What a form too large for one request says. */
export const SECRET_SHARE_TOO_LARGE = 'This form is too large to send at once. Share some of these secrets in another form.'

/** How far the computer's clock may be behind the phone's when a lost answer is looked for in the list. */
const CLOCK_SLACK_MS = 2 * 60_000

/** The share may have been kept: the call failed without the computer saying it refused it. */
export class SecretShareUncertainError extends Error {
  constructor() {
    super('This may not have reached the computer.')
    this.name = 'SecretShareUncertainError'
  }
}

const STATES = new Set<SecretShareState>(['saved', 'expired', 'revoked'])

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** `bots.secrets.share`'s params: the names in `fields`, their values apart in `values`, in the same order. */
export function secretShareParams(botId: string, share: BotSecretShare): Record<string, unknown> {
  return {
    botId,
    fields: share.fields.map(({ name, label }) => ({ name, ...(label ? { label } : {}) })),
    values: share.fields.map((field) => field.value),
    expiry: share.expiry,
    ...(share.singleUse ? { singleUse: true } : {}),
    [BOT_PERSON_KEY]: BOT_PERSON,
  }
}

/** Whether one share fits one request (`SECRET_SHARE_MAX_PARAMS_BYTES`), measured as the computer measures its params. */
export function secretShareFits(share: BotSecretShare, botId = ''): boolean {
  return canonicalJson(secretShareParams(botId, share)).byteLength <= SECRET_SHARE_MAX_PARAMS_BYTES
}

/**
 * The share a submission sent at `startedAt` made, found in the bot's list after its answer was lost: the newest one
 * with the same names, made since then. Undefined when there is none.
 */
export function sharedSince(shares: readonly SecretShareView[], names: readonly string[], startedAt: number): SecretShareView | undefined {
  const same = (share: SecretShareView) => share.names.length === names.length && share.names.every((name, index) => name === names[index])
  const since = (share: SecretShareView) => Date.parse(share.createdAt) >= startedAt - CLOCK_SLACK_MS
  return shares.filter((share) => same(share) && since(share)).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0]
}

export function parseSecretShare(value: unknown): SecretShareView | undefined {
  if (!isObject(value) || typeof value.shareId !== 'string' || !value.shareId || !Array.isArray(value.names)) return undefined
  if (!STATES.has(value.state as SecretShareState)) return undefined
  return {
    shareId: value.shareId,
    names: value.names.filter((name): name is string => typeof name === 'string'),
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : '',
    ...(typeof value.expiresAt === 'string' && value.expiresAt ? { expiresAt: value.expiresAt } : {}),
    ...(value.singleUse === true ? { singleUse: true as const } : {}),
    state: value.state as SecretShareState,
  }
}

/**
 * An error as the form may show it: one whose words would repeat a value that was sent says `SECRETS_NOT_SHARED`
 * instead. `error` has its plain words already (`plainBotError`).
 */
export function withoutValues(error: unknown, values: readonly string[]): unknown {
  const words = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error)
  return values.some((value) => value && words.includes(value)) ? new Error(SECRETS_NOT_SHARED) : error
}

/** The share a `bots.secrets.share` or `.revoke` reply holds. */
export function secretShareOf(method: string, reply: unknown): SecretShareView {
  const share = isObject(reply) ? parseSecretShare(reply.share) : undefined
  if (!share) throw new Error(`The computer sent an unexpected answer to ${method}.`)
  return share
}

/** The shares a `bots.secrets.list` reply holds. */
export function secretSharesOf(reply: unknown): SecretShareView[] {
  const shares = isObject(reply) && Array.isArray(reply.shares) ? reply.shares : undefined
  if (!shares) throw new Error('The computer sent an unexpected answer to bots.secrets.list.')
  return shares.flatMap((entry) => parseSecretShare(entry) ?? [])
}
