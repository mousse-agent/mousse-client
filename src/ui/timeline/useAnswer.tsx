// Sending the person's answer to a waiting request, and what the card says about it meanwhile: shared by an agent's
// questions (QuestionPrompt.tsx) and an approval (ApprovalDock.tsx).
import { useRef, useState } from 'react'
import type { PendingQuestions, QuestionAnswers } from '../../connection/types'
import type { AnswerStatus } from '../../connection/answerSender'
import { answerNoticeTone, describeAnswerOutcome } from '../lib/answerOutcome'

export interface RequestProps {
  pending: PendingQuestions
  onAnswer?: (requestId: string, answers: QuestionAnswers) => Promise<void>
  onDismiss?: (requestId: string) => Promise<void>
  /** The answer on its way, or why it did not go through: the request still waits then (`AnswerSender`). */
  status?: AnswerStatus
  /** The computer's name, for "Not sent yet: <computer> is offline". */
  computerName?: string
}

export function useAnswer({ pending, onAnswer, status }: RequestProps): { busy: boolean; submit(values: QuestionAnswers): Promise<void> } {
  const [tapped, setTapped] = useState(false)
  /** Set at once on a tap, before `tapped` draws, so a quick second tap sends nothing. */
  const sending = useRef(false)
  const submit = async (values: QuestionAnswers) => {
    if (!onAnswer || sending.current || status?.sending) return
    sending.current = true
    setTapped(true)
    try {
      await onAnswer(pending.requestId, values)
    } finally {
      sending.current = false
      setTapped(false)
    }
  }
  // On its way: from this card's tap, or from one before this card was drawn again (the thread was opened again).
  return { busy: tapped || !!status?.sending, submit }
}

/** Why an answer did not go through, or where to answer when this phone cannot. */
export function AnswerNotice({ busy, status, computerName, canAnswer }: { busy: boolean; status?: AnswerStatus; computerName?: string; canAnswer: boolean }) {
  const notice = !busy && status?.outcome ? describeAnswerOutcome(status.outcome, computerName) : null
  const tone = status?.outcome ? answerNoticeTone(status.outcome) : 'status'
  return (
    <>
      {notice && <p className={`m-tl-question__notice m-tl-question__notice--${tone}`} role={tone}>{notice}</p>}
      {!canAnswer && <p className="m-tl-question__note">Answer this on the computer.</p>}
    </>
  )
}
