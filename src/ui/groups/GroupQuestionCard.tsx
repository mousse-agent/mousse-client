// A bot's question in a Group channel, only to read: personal bots do not work in Groups.
import type { Message } from './contract'
import { readGroupQuestion, readGroupSettlement, type GroupQuestion } from './groupQuestions'

/** What the channel says of its bots' questions, by the message that asks. Only the bot that asked settles its question. */
export type GroupQuestions = {
  /** What the bot says became of each: whose answer counted, or that none did. */
  settled: ReadonlyMap<string, string>
  /** The messages that say so, which their question shows instead. */
  told: ReadonlySet<string>
}
export const NO_QUESTIONS: GroupQuestions = { settled: new Map(), told: new Set() }

/** What became of the questions a channel's messages ask, in the order the channel has them. */
export function groupQuestionsOf(messages: readonly Message[]): GroupQuestions {
  const settled = new Map<string, string>()
  const told = new Set<string>()
  /** The last message in which each bot asked these words: a bot that lost what it asked may ask them again. */
  const askedIn = new Map<string, string>()
  for (const { botId, messageId, text } of messages) {
    if (typeof botId !== 'string' || !botId) continue
    const key = (question: string) => JSON.stringify([botId, question])
    const question = readGroupQuestion(text)?.question.question
    if (question) {
      const earlier = askedIn.get(key(question))
      if (earlier && !settled.has(earlier)) settled.set(earlier, 'Asked again below.')
      askedIn.set(key(question), messageId)
    }
    const settlement = readGroupSettlement(text)
    const asks = settlement && askedIn.get(key(settlement.question))
    if (!asks) continue
    told.add(messageId)
    if (!settled.has(asks)) settled.set(asks, settlement.words)
  }
  return { settled, told }
}

/** The question in the bot's own message: its words, the choices it gave, and what became of it. */
export function GroupQuestionCard({ question, botName, settlement }: {
  question: GroupQuestion
  botName: string
  /** The bot's word on whose answer counted, or that none did. */
  settlement?: string
}) {
  return (
    <section className="mg-question" aria-label={`Question from ${botName}`}>
      <p className="mg-question__words" dir="auto">{question.question}</p>
      {question.choices.length > 0 && (
        <ul aria-label="Choices">
          {question.choices.map(({ label, detail }) => (
            <li key={label} dir="auto">{label}{detail && <small>{detail}</small>}</li>
          ))}
        </ul>
      )}
      {settlement && <p className="mg-question__settled">{settlement}</p>}
    </section>
  )
}
