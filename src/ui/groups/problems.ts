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

/** Nobody answered. That says nothing of access, nor of what was asked. */
const SILENCE = new Set(['offline', 'disconnected', 'timeout', 'unavailable', 'uncertain'])
export const isSilence = (code: string) => SILENCE.has(code)

/** The Group's server, or this app, is too old for the other. Nothing is wrong with what was asked: it waits for the update. */
export const needsUpdate = (code?: string) => code === 'server_update_required' || code === 'update_required'

/** It ends without the person: what this phone kept of the Group shows meanwhile, and what is written there waits. */
export const passes = (code: string) => isSilence(code) || needsUpdate(code)

/** The person may no longer read the channel, also as they are signed out. */
export const noLongerRead = (code: string) => isRefusal(code) || code === 'signed_out' || code === 'closed'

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
  // A private server's name leads elsewhere than when it was trusted, as from the internet to a home or office network.
  blocked_address: 'Its server’s address leads somewhere this phone was not told to trust, so Mousse did not connect. Try another network. If this stays, tell the owner.',
  pass_expired: 'The date and time on this phone look wrong. Set them to automatic, then try again.',
  access_denied: 'This device is no longer allowed in this Group.',
  update_required: 'This Group needs a newer version of Mousse.',
  server_update_required: 'This Group’s server needs an update.',
}

/** The reason in plain words and what to do about it. A code we have no words for is shown, so a report can name it. */
export function whyFailed(code: string): string {
  return why[code] ?? `Something went wrong (${code}). Try again. If this stays, update the app.`
}

const short: Record<string, string> = {
  not_plus: 'No Plus plan',
  trust_failed: 'Not trusted',
  blocked_address: 'Address changed',
  pass_expired: 'Check the clock',
  access_denied: 'Not allowed',
  update_required: 'Update Mousse',
  server_update_required: 'Needs an update',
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
