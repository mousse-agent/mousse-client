/** What a person reads for a code that came without words of its own. The desktop says the same sentences. */
const WORDS: Readonly<Record<string, string>> = {
  bad_request: 'That didn’t work. Update Mousse on both devices, then try again.',
  bad_signature: 'The other device’s identity couldn’t be checked. Pair it again.',
  cancelled: 'That was cancelled.',
  clock_skew: 'The clocks on the two devices are too far apart. Set both to the correct time, then try again.',
  conflict: 'Something changed in the meantime. Try again.',
  deadline_exceeded: 'That took too long. Try again.',
  forbidden: 'That isn’t allowed from this device.',
  incompatible_peer: 'These two devices run versions of Mousse that can’t talk to each other. Update both.',
  outcome_uncertain: 'That may have gone through. Check before trying again.',
  peer_key_mismatch: 'The device that answered isn’t the one that was paired. Pair it again.',
  peer_offline: 'The other device is offline.',
  quota_exceeded: 'There’s no room left for this.',
  rate_limited: 'That was too many tries at once. Wait a moment and try again.',
  revoked: 'This device was removed. Pair it again to use it.',
  route_unreachable: 'The other device can’t be reached right now.',
  storage_full: 'The disk is full.',
  stream_unknown: 'That is no longer open. Try again.',
  too_large: 'That’s too large to send.',
  unsupported_version: 'These two devices run versions of Mousse that can’t talk to each other. Update both.',
  upgrade_required: 'These two devices run versions of Mousse that can’t talk to each other. Update both.',
}

/**
 * What a person reads for a failure: what was said, or a sentence for its code when only the code was. A bare word
 * (`offline`), or text that starts with the code (`forbidden (setting_off)`), says no more than the code does.
 */
export function plainWords(code: string, said = ''): string {
  const onlyCode = /^\s*[^\s.]*\s*$/.test(said) || (said.startsWith(code) && !/^\w/.test(said.slice(code.length)))
  return onlyCode ? (WORDS[code] ?? 'Something went wrong. Try again.') : said
}

/**
 * A protocol failure with a desktop-compatible error code (see shared/net/errors.ts). Many screens show its message as
 * it is, so that is never a code (`plainWords`); an engine's own reason goes into `reason`.
 */
export class NetError extends Error {
  readonly code: string
  /** Only the code was given, so the message is this phone's sentence for it. */
  readonly unsaid: boolean
  readonly retryable: boolean
  /** Why: of a `forbidden` refusal (`setting_off`, `capability`, ...), a `conflict`'s code, or how the engine ended a stream. */
  readonly reason?: string
  /** What the refusal names, when the computer says (a refused file's name as `file`). */
  readonly details?: Readonly<Record<string, unknown>>
  constructor(code: string, message?: string, options?: { retryable?: boolean; cause?: unknown; reason?: string; details?: Record<string, unknown> }) {
    const words = plainWords(code, message)
    super(words, options?.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'NetError'
    this.code = code
    this.unsaid = words !== message
    this.retryable = options?.retryable ?? RETRYABLE.has(code)
    if (options?.reason) this.reason = options.reason
    if (options?.details) this.details = options.details
  }
}

/** Stop before sending more work, including on WebViews without AbortSignal.throwIfAborted. */
export function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new NetError('cancelled')
}

/** Mirrors `retryable: true` in the desktop NET_ERRORS table; the daemon schema enforces it. */
const RETRYABLE = new Set([
  'snapshot_required',
  'meta_stale',
  'rate_limited',
  'clock_skew',
  'route_unreachable',
  'peer_offline',
  'deadline_exceeded',
])

export function wireError(error: unknown): WireError {
  const code = error instanceof NetError && KNOWN_CODES.has(error.code) ? error.code : 'internal'
  return { code, message: code, retryable: RETRYABLE.has(code) }
}

export const KNOWN_CODES = new Set(
  (
    'unsupported_version incompatible_peer upgrade_required downgrade_unsupported bad_request too_large ' +
    'bad_signature bad_delegation peer_key_mismatch revoked disabled not_enrolled not_member forbidden ' +
    'invite_invalid roster_conflict conflict stream_unknown snapshot_required meta_stale space_frozen ' +
    'rate_limited quota_exceeded storage_full storage_corrupt keystore_locked keystore_missing clock_skew ' +
    'route_unreachable peer_offline deadline_exceeded cancelled budget_exhausted profile_unsupported ' +
    'repo_not_bound outcome_uncertain internal'
  ).split(' '),
)

export interface WireError {
  code: string
  message: string
  retryable: boolean
  cause?: Array<{ code?: string; message: string }>
}

/** The desktop's sync session puts a refusal's reason in the cause chain as `forbidden.<reason>`. */
const FORBIDDEN_REASON_PREFIX = 'forbidden.'
/**
 * And a `conflict`'s application code as `application.<code>`: a held action's refusal, or a bot's file access or
 * sandbox change refused as `stale`, `ask_answered` and the like (desktop `remoteError`, mms/net/sync/session.ts).
 */
const APPLICATION_REASON_PREFIX = 'application.'

export function fromWireError(error: WireError): NetError {
  const prefix = error.code === 'forbidden' ? FORBIDDEN_REASON_PREFIX : error.code === 'conflict' ? APPLICATION_REASON_PREFIX : undefined
  const reason = prefix ? error.cause?.find((entry) => entry.code?.startsWith(prefix))?.code?.slice(prefix.length) : undefined
  return new NetError(error.code, error.message, { retryable: error.retryable, ...(reason && /^[a-z_]{1,32}$/.test(reason) ? { reason } : {}) })
}
