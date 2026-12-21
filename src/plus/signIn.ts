// The steps of signing in to Mousse Plus through the browser, as the sign-in screen shows them. The engine does the
// work (it waits for the browser, takes the code the app link brings back and tells how it ended); this is what the
// person sees meanwhile.
import type { PlusLinkStart, PlusLinkState, PlusPendingLink, PlusStatus } from '../net/engine/contract'
import { plusLinked } from '../net/engine/contract'

export type SignInStep =
  /** The first screen: Sign in with Mousse Plus, or pair with a code instead. */
  | { step: 'welcome' }
  /** Asking Plus for a sign-in. */
  | { step: 'starting' }
  /** The browser is open; the app waits for it to come back (or for a code typed from the page). */
  | { step: 'waiting'; link: PlusLinkStart; entering: boolean; submitting: boolean; error?: string }
  /** The sign-in timed out before it was approved. */
  | { step: 'expired' }
  /** It was declined on the page. */
  | { step: 'denied' }
  /** Plus couldn't be asked (no network, a bad address). */
  | { step: 'failed'; message: string }
  /** Approved: this phone is on the account. */
  | { step: 'linked'; email?: string }

export type SignInEvent =
  | { type: 'start' }
  | { type: 'started'; link: PlusLinkStart }
  | { type: 'startFailed'; message: string }
  /** The engine said how the sign-in went (`plusChanged` link event). */
  | { type: 'link'; state: PlusLinkState; email?: string }
  /** The waiting sign-in ran past its time. */
  | { type: 'timedOut' }
  | { type: 'enterCode'; open: boolean }
  | { type: 'codeSent' }
  | { type: 'codeFailed'; message: string }
  /** The browser's code reached the engine, or didn't. */
  | { type: 'returned'; error?: string }
  | { type: 'cancel' }

/** A pending sign-in from the engine's status, as the screen shows it. */
export function linkOf(pending: PlusPendingLink): PlusLinkStart {
  return {
    userCode: pending.userCode,
    verifyUrl: pending.verifyUrl,
    expiresAt: pending.expiresAt,
    ...(pending.browserUrl ? { browserUrl: pending.browserUrl } : {}),
  }
}

/** Where the screen starts: waiting again when a sign-in is still pending (the app restarted while the browser was open). */
export function initialSignIn(status?: PlusStatus): SignInStep {
  if (status?.link && !plusLinked(status)) return { step: 'waiting', link: linkOf(status.link), entering: false, submitting: false }
  return { step: 'welcome' }
}

const CODE_REJECTED = 'That code didn’t work. Check it and try again, or open the page again.'

export function signInReducer(state: SignInStep, event: SignInEvent): SignInStep {
  switch (event.type) {
    case 'start':
      return { step: 'starting' }
    case 'started':
      return state.step === 'starting' ? { step: 'waiting', link: event.link, entering: false, submitting: false } : state
    case 'startFailed':
      return state.step === 'starting' ? { step: 'failed', message: event.message } : state
    case 'cancel':
      return { step: 'welcome' }
    case 'link':
      // A late event for a sign-in already left (cancelled, or one that ended) changes nothing.
      if (state.step !== 'waiting' && state.step !== 'starting') return state
      switch (event.state) {
        case 'approved': return { step: 'linked', ...(event.email ? { email: event.email } : {}) }
        case 'denied': return { step: 'denied' }
        case 'expired':
        case 'gone': return { step: 'expired' }
        case 'code_rejected':
          return state.step === 'waiting' ? { ...state, submitting: false, error: CODE_REJECTED } : state
        default: return state
      }
    case 'timedOut':
      return state.step === 'waiting' ? { step: 'expired' } : state
    case 'enterCode':
      return state.step === 'waiting' ? { ...state, entering: event.open, error: undefined } : state
    case 'codeSent':
      return state.step === 'waiting' ? { ...state, submitting: true, error: undefined } : state
    case 'codeFailed':
      return state.step === 'waiting' ? { ...state, submitting: false, error: event.message } : state
    case 'returned':
      if (state.step !== 'waiting') return state
      return event.error ? { ...state, error: event.error } : { ...state, error: undefined }
  }
}

/** A code typed from the page, as Plus shows it: letters and digits, any case, with or without the hyphen. */
export function cleanCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 16)
}

/** Whether `code` is long enough to send (eight letters or digits, the hyphen aside). */
export function codeReady(code: string): boolean {
  return code.replace(/-/g, '').length >= 8
}
