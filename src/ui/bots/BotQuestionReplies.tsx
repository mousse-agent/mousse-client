// A bot's questions under their message, each with its answers as quick replies and a field for the owner's own words in
// the same row, ported from mousse/src/renderer/components/bots/BotQuestionReplies.tsx.
import { useState } from 'react'
import type { BotChatQuestion, BotQuestionAnswer } from '../../connection/bots'
import { ArrowUp } from '../components/icons'
import { useFinePointer } from '../hooks/useMediaQuery'
import { settledQuestionLines } from './botChatShape'
import { botGroupTime } from './messageGroups'

/** The owner's own words under a question, not sent yet, by question: they are there again after leaving the chat. */
const unsent = new Map<string, string>()

/** Every question a message asked: a quiet line for those that are settled, and a row for each the owner may still answer. */
export function BotQuestions({ questions, onAnswer }: {
  questions: readonly BotChatQuestion[]
  onAnswer(questionId: string, answer: BotQuestionAnswer): Promise<boolean>
}) {
  // One the bot went ahead on with its default still takes an answer, once.
  const takesAnswer = ({ status, late, skipped }: BotChatQuestion) => status === 'open' || (status === 'defaulted' && !late && !skipped)
  return (
    <>
      {settledQuestionLines(questions).map((line) => <p key={line} className="bot-question-settled">{line}</p>)}
      {questions.map((question, index) => takesAnswer(question) && (
        <BotQuestionReplies
          key={question.questionId}
          question={question}
          number={questions.length > 1 ? index + 1 : undefined}
          onAnswer={(answer) => onAnswer(question.questionId, answer)}
        />
      ))}
    </>
  )
}

/** One question's row. A tap, or words sent from its field, answers this question alone. `number`: its place among several. */
export function BotQuestionReplies({ question, number, onAnswer }: {
  question: BotChatQuestion
  number?: number
  /** Sends the tap or the words; true once they went through. */
  onAnswer(answer: BotQuestionAnswer): Promise<boolean>
}) {
  const [words, setWords] = useState(() => unsent.get(question.questionId) ?? '')
  const [sending, setSending] = useState<BotQuestionAnswer | undefined>()
  if (!question.choices.length && !question.other) return null
  const send = async (answer: BotQuestionAnswer) => {
    if (sending) return
    setSending(answer)
    try {
      // One that went through leaves the row off until the question comes back answered.
      if (await onAnswer(answer)) unsent.delete(question.questionId)
      else setSending(undefined)
    } catch {
      setSending(undefined)
    }
  }
  const goesAt = question.status === 'open' && question.default && question.defaultAt ? botGroupTime(question.defaultAt) : ''
  return (
    <div className="bot-ask-replies bot-question-replies" data-status={question.status} {...(number ? { role: 'group', 'aria-label': `Question ${number}` } : {})}>
      <div className="bot-question-row">
        {number && <span className="bot-question-number" aria-hidden>{number}</span>}
        <div className="bot-ask-buttons" role="group" aria-label="Answers">
          {!words && question.choices.map((choice) => (
            <button
              key={choice.label}
              type="button"
              disabled={sending !== undefined}
              aria-pressed={(sending && 'choice' in sending && sending.choice === choice.label) || undefined}
              title={choice.detail}
              onClick={() => void send({ choice: choice.label })}
            >
              <span className="bot-question-label">{choice.label}</span>
              {choice.detail && <span className="bot-question-detail">{choice.detail}</span>}
            </button>
          ))}
          {question.other && (
            <AnswerField
              label={`Your answer${question.words ? `: ${question.words}` : ''}`}
              placeholder={question.choices.length ? 'Other…' : 'Reply…'}
              words={words}
              sending={sending !== undefined}
              onWords={(next) => {
                unsent.set(question.questionId, next)
                setWords(next)
              }}
              onSend={() => { if (words.trim()) void send({ text: words }) }}
            />
          )}
        </div>
      </div>
      {goesAt && <p className="bot-question-settled">{`Goes with ${question.default} at ${goesAt} if you don't answer`}</p>}
    </div>
  )
}

/**
 * The field for the owner's own words, as small as a button while it is empty. With words in it it takes the whole row and
 * grows with them; emptied (Escape does it), it gives the row back. Enter is the message box's own: it sends from a
 * keyboard beside a mouse, and starts a new line on a touch keyboard.
 */
function AnswerField({ label, placeholder, words, sending, onWords, onSend }: {
  label: string
  placeholder: string
  words: string
  sending: boolean
  onWords(words: string): void
  onSend(): void
}) {
  const finePointer = useFinePointer()
  return (
    <div className="bot-answer" data-words={words ? true : undefined}>
      <textarea
        rows={1}
        cols={5}
        value={words}
        readOnly={sending}
        aria-label={label}
        placeholder={placeholder}
        enterKeyHint={finePointer ? 'send' : 'enter'}
        onChange={(event) => onWords(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter' && !event.shiftKey && finePointer) {
            event.preventDefault()
            onSend()
          } else if (event.key === 'Escape' && words && !sending) {
            event.preventDefault()
            event.stopPropagation()
            onWords('')
          }
        }}
      />
      {/* The press keeps the keyboard up, so the button is still under the finger when it lifts. */}
      {words && (
        <button type="button" className="bot-answer__send" aria-label="Send" disabled={sending || !words.trim()} onPointerDown={(event) => event.preventDefault()} onClick={onSend}>
          <ArrowUp size={16} aria-hidden />
        </button>
      )}
    </div>
  )
}
