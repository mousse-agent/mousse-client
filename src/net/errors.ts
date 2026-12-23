/** What a person reads for a code that came with no message of its own. The desktop shows the same sentences. */
const WORDS: Readonly<Record<string, string>> = {
  bad_request: 'That didn’t work. Update Mousse on both devices, then try again.',
  bad_signature: 'The other device’s identity couldn’t be checked. Pair it again.',
  cancelled: 'That was cancelled.',
  conflict: 'Something changed in the meantime. Try again.',
  deadline_exceeded: 'That took too long. Try again.',
  forbidden: 'That isn’t allowed from this device.',
  outcome_uncertain: 'That may have gone through. Check before trying again.',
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
 * A protocol failure with a desktop-compatible error code (see shared/net/errors.ts). Its message can reach a person, so
 * it is never the code: a failure that says nothing itself gets the code's sentence, and `unsaid` is set.
 */
export class NetError extends Error {
  readonly code: string
  /** The computer gave no message of its own, only the code. */
  readonly unsaid: boolean
  readonly retryable: boolean
  /** Why a `forbidden` refusal happened (`setting_off`, `capability`, ...), or a `conflict`'s code, when the computer says. */
  readonly reason?: string
  /** What the refusal names, when the computer says (a refused file's name as `file`). */
  readonly details?: Readonly<Record<string, unknown>>
  constructor(code: string, message?: string, options?: { retryable?: boolean; cause?: unknown; reason?: string; details?: Record<string, unknown> }) {
    const unsaid = !message || message === code
    super(unsaid ? (WORDS[code] ?? 'Something went wrong. Try again.') : message, options?.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'NetError'
    this.unsaid = unsaid
    this.code = code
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

const KNOWN_CODES = new Set(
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
  return new NetError(error.code, error.message || error.code, { retryable: error.retryable, ...(reason && /^[a-z_]{1,32}$/.test(reason) ? { reason } : {}) })
}
