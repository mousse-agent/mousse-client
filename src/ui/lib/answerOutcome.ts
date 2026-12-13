// What a card says about an answer to an approval or questions, in the desktop's words (mousse
// `src/renderer/components/ComposerQuestionModal.tsx`, `describeAnswerOutcome`).
import type { QuestionAnswerOutcome } from '../../connection/types'

/** Why an answer has not gone yet, about the computer by name: "animatrix-k is offline". */
function delayText(outcome: QuestionAnswerOutcome, computerName?: string): string {
  const name = computerName?.trim() || 'The computer'
  if (outcome.delay === 'busy') return `${name} is busy`
  if (outcome.delay === 'offline') return `${name} is offline`
  return `${name} has not taken it yet`
}

/** The first sentence of an error, without its stop: "animatrix-k is busy" of "animatrix-k is busy. Try again." */
const withoutStop = (text: string): string => (text.trim().split(/(?<=[.!?])\s+/)[0] ?? '').replace(/[.!?]+$/, '')

export const NO_LONGER_WAITING = 'This request is no longer waiting. It was answered elsewhere or has expired.'

/** What the card or a toast says of an answer that was not taken; null when it was, or when the person withdrew it. */
export function describeAnswerOutcome(outcome: QuestionAnswerOutcome | undefined, computerName?: string): string | null {
  if (!outcome || outcome.ok) return null
  if (outcome.reason === 'already_answered') {
    const decided = outcome.decision === 'allow' ? 'approved' : outcome.decision === 'reject' ? 'denied' : 'decided'
    const by = outcome.answeredBy
    const via = by?.kind === 'agent' ? 'an agent' : by?.via === 'cli' ? 'the CLI' : by?.via === 'bridge' ? 'a remote device' : by?.via === 'gui' ? 'the app' : 'another client'
    return `Already answered: ${decided} from ${via}.`
  }
  if (outcome.reason === 'cancelled') return 'This approval request was closed before it was answered.'
  if (outcome.reason === 'expired') return NO_LONGER_WAITING
  if (outcome.reason === 'not_sent') {
    // No delay: the person dismissed the request, answered it differently or wrote to the thread; nothing to say.
    if (!outcome.delay) return null
    if (outcome.retrying) return `Not sent yet: ${delayText(outcome, computerName)}. Mousse keeps trying and sends it once.`
    return `Couldn’t send your answer: ${delayText(outcome, computerName)}. Try again.`
  }
  if (outcome.reason === 'failed') {
    const why = outcome.message ? `: ${withoutStop(outcome.message)}` : ''
    return `Couldn’t send your answer${why}.${outcome.answerOnComputer ? ' Answer on the computer.' : ' Try again.'}`
  }
  return null
}

/** How a card shows an answer that did not go through: calm while it is still being sent, as an error once it failed. */
export function answerNoticeTone(outcome: QuestionAnswerOutcome): 'status' | 'alert' {
  return outcome.reason === 'not_sent' && outcome.retrying ? 'status' : 'alert'
}

/** Whether the request still waits after this outcome: the answer did not reach it, so it can be answered again. */
export function answerStillWaits(outcome: QuestionAnswerOutcome | undefined): boolean {
  return !!outcome && !outcome.ok && (outcome.reason === 'not_sent' || outcome.reason === 'failed')
}
