/** What a failed Groups call was, as the code native gives. Codes name no person, Group or server. */
export function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' && /^\w{1,40}$/.test(code) ? code : 'unknown'
}

/** Messages were not read, since nobody would see them. */
export const UNSEEN = 'unseen'

/**
 * This device may no longer read the Group, or it is gone. Anything else is about the connection or the server.
 * `unknown_operation` too says nothing of access: it names an operation ID the Group does not know (a command, a join).
 */
export function isRefusal(code: string): boolean {
  return code === 'access_denied' || code === 'not_found'
}

/**
 * Answers to a send that say nothing of the message itself: it may go again by itself after a restart. Any other one is a
 * refusal, and only its writer sends it again.
 */
const PASSING = new Set([
  'unknown', 'offline', 'timeout', 'cancelled', 'closed', 'signed_out', 'busy', 'rate_limited', 'unavailable', 'uncertain',
  'storage_unavailable', 'pass_required', 'pass_expired', 'pass_invalid', 'no_capacity', 'conflict', 'issuer_not_ready', 'internal',
])
export const isPassing = (code: string) => PASSING.has(code)

const SERVER = 'The server does not answer right now. Try again in a few minutes.'
const LATER = 'The server is not ready right now. Try again in a few minutes.'

const why: Record<string, string> = {
  offline: 'Mousse could not be reached. Check your internet connection, then try again.',
  timeout: 'The answer took too long. Check your internet connection, then try again.',
  signed_out: 'This phone is no longer signed in. Sign in again to see your Groups.',
  closed: 'Your sign-in changed while your Groups were loading. Try again.',
  busy: 'Mousse is still busy with your Groups. Try again in a moment.',
  storage_unavailable: 'This phone could not read its saved Groups. Restart the phone, then try again.',
  // One Group
  unavailable: SERVER,
  no_capacity: LATER,
  conflict: LATER,
  issuer_not_ready: LATER,
  internal: LATER,
  rate_limited: LATER,
  not_plus: 'It needs a Mousse Plus plan, and the owner has none right now.',
  trust_failed: 'Its server could not prove that it is the right one, so Mousse did not connect. If this stays, tell the owner.',
  pass_expired: 'The date and time on this phone look wrong. Set them to automatic, then try again.',
  access_denied: 'This device is no longer allowed in this Group.',
  update_required: 'It needs a newer version of Mousse. Update the app.',
}

/** The reason in plain words and what to do about it. A code we have no words for is shown, so a report can name it. */
export function whyFailed(code: string): string {
  return why[code] ?? `Something went wrong (${code}). Try again. If this stays, update the app.`
}

const short: Record<string, string> = {
  not_plus: 'No Plus plan',
  trust_failed: 'Not trusted',
  pass_expired: 'Check the clock',
  access_denied: 'Not allowed',
  update_required: 'Update the app',
  unavailable: 'No answer',
  timeout: 'No answer',
  no_capacity: 'Not ready',
  conflict: 'Not ready',
  issuer_not_ready: 'Not ready',
  internal: 'Not ready',
  rate_limited: 'Not ready',
}

/** The same in two or three words, for a Group's row. Opening the row gives the rest. */
export function shortly(code: string): string {
  return short[code] ?? 'Not reachable'
}
