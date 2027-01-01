// The answer to a question: under the question the reply its writer chose, in its own words and with its files, and at
// that reply that it is the answer, or why it is not. The rules and words are the desktop's.
import { useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { SendingClock } from '../components/SendingClock'
import { Check, Clock, Trash2 } from '../components/icons'
import type { Answer, ChannelMessage, GroupInfo, Message } from './contract'
import { questionOf } from './groupChanges'
import { Named } from './GroupChip'
import { filesAlone, filesOf } from './groupFiles'
import { isOwn, messageWords, senderName } from './GroupMessages'
import { GroupMessageText } from './GroupMessageText'
import { groupLine } from './groupWords'
import { MessageFiles, type RowFiles } from './MessageFiles'
import type { Missed } from './messageChanges'

type People = Pick<GroupInfo, 'myMemberId' | 'members' | 'bots'>
type State = Answer['state'] | Missed['why']
/** The answers people chose, for the rows of a list of messages. */
export type RowAnswers = {
  /** The answers stand in this list themselves, so their question only names them. */
  brief?: true
  /** The answer to this message, when it is a question that has one, or had one that was removed. */
  of(message: Message): Answer | undefined
  /** What became of this message as an answer to another one. */
  at(message: Message): { by?: string; state: State } | undefined
  /** Chooses this message as the answer. Undefined where this person did not ask, or it is the answer already. */
  choose(message: Message): (() => void) | undefined
  /** Lets go of the answer of this question, or of the one that this message is. Undefined where there is nothing to take back. */
  takeBack(message: Message): (() => void) | undefined
  /** Leads to the reply that was chosen. */
  show(reply: ChannelMessage): void
}

/** The answers of a channel. `choose`: for the question, a reply or none. */
export function useAnswers({ messages, missed, me, choose, show }: {
  messages?: ReadonlyMap<string, ChannelMessage>
  missed: ReadonlyMap<string, Missed>
  me: string
  /** Missing where nothing can be chosen now. */
  choose?(question: ChannelMessage, reply: ChannelMessage | null): void
  show(reply: ChannelMessage): void
}): RowAnswers {
  const latest = useRef({ choose, show })
  latest.current = { choose, show }
  const may = !!choose
  return useMemo(() => {
    const whole = ({ messageId }: Message) => messages?.get(messageId)
    /** The question a message answers, and what is said of the message there. */
    const answerTo = (message: Message) => {
      const one = whole(message), question = one && messages!.get(questionOf(one) ?? '')
      return { one, question, answer: question?.answer?.message?.messageId === message.messageId ? question.answer : undefined }
    }
    const mine = (question?: ChannelMessage) => (may && question && isOwn(question, me) && !question.removed ? question : undefined)
    return {
      of(message) {
        const answer = whole(message)?.answer
        return answer?.state === 'none' ? undefined : answer
      },
      at(message) {
        const { answer } = answerTo(message), why = missed.get(message.messageId)?.why
        return answer?.state === 'chosen' ? { by: answer.by, state: 'chosen' } : why ? { state: why } : answer?.state === 'changed' ? { by: answer.by, state: 'changed' } : undefined
      },
      choose(message) {
        const { one, question, answer } = answerTo(message), of = mine(question)
        return of && !one!.waits && !one!.removed && answer?.state !== 'chosen' ? () => latest.current.choose?.(of, one!) : undefined
      },
      takeBack(message) {
        const { one, question, answer } = answerTo(message), of = mine(answer ? question : one?.answer && one.answer.state !== 'none' ? one : undefined)
        return of && (() => latest.current.choose?.(of, null))
      },
      show: reply => latest.current.show(reply),
    }
  }, [messages, missed, me, may])
}

const sentence = (words: string) => (words.startsWith('you') ? 'You' + words.slice(3) : words)
const nameOf = (memberId: string | undefined, people: People) => (memberId === people.myMemberId ? 'you' : senderName({ memberId: memberId ?? '' } as Message, people))
const MOST_FILES = 6

/** Under a question: the reply that was chosen, or in the list where that stands itself one line of it. */
export function ChosenAnswer({ message, people, files, answers: { of, brief, show } }: { message: Message; people: People; files?: RowFiles; answers: RowAnswers }) {
  const answer = of(message), reply = answer?.message
  const which = answer && answer.state + (reply?.messageId ?? '')
  // One that is chosen while the question is on screen comes in. What it opened with is simply there.
  const [first] = useState(which)
  if (!answer) return null
  const by = nameOf(answer.by, people), writer = reply && (reply.botId ? senderName(reply, people) : nameOf(reply.memberId, people))
  const go = reply && (() => show(reply)), frame = { 'data-state': answer.state, 'data-comes': which === first ? undefined : '', 'data-not-words': true }
  if (answer.state === 'removed') return <div key={which} className="mg-answer" {...frame} role="group" aria-label="Answer"><Trash2 size={14} aria-hidden /><p>The answer was removed</p></div>
  // Its words lead there too. What is in them for a tap of its own keeps that.
  const onClick = go && ((event: MouseEvent<HTMLElement>) => { if (!(event.target as Element).closest('a, button, [role="button"]')) go() })
  if (answer.state === 'changed') {
    return (
      <div key={which} className="mg-answer" {...frame} role="group" aria-label="Answer changed" onClick={onClick}>
        <span className="mg-answer__mark"><Clock size={12} aria-hidden /></span>
        <div><strong>Answer changed</strong><Leads to={go}>{sentence(`${by} chose ${writer === 'you' ? 'your' : `${writer ?? 'somebody'}’s`} earlier version`)}</Leads></div>
      </div>
    )
  }
  const whose = sentence(!writer ? `Chosen by ${by}` : writer === by && !reply.botId ? writer : `${writer}, chosen by ${by}`)
  if (brief) {
    const words = reply && groupLine(messageWords(reply))
    return (
      <button key={which} type="button" className="mg-answer" data-brief="" {...frame} aria-label={`Answer: ${words ? words + ', ' : ''}${whose}`} disabled={!go} onClick={go}>
        <span className="mg-answer__mark"><Check size={11} aria-hidden /></span>
        {words && <span dir="auto">{words}</span>}
        <small>{whose}</small>
        {answer.waits && <SendingClock />}
      </button>
    )
  }
  const text = reply && !filesAlone(reply) && reply.text.trim() ? messageWords(reply) : ''
  const left = reply ? filesOf(reply).length - MOST_FILES : 0
  return (
    <div key={which} className="mg-answer" {...frame} role="group" aria-label="Answer" onClick={onClick}>
      <span className="mg-answer__mark"><Check size={13} aria-hidden /></span>
      <div>
        {text && (
          <Short of={text} files={files}>
            <Named text={text} by={reply!} people={people}><GroupMessageText text={text} by={reply!.botId ? 'bot' : isOwn(reply!, people.myMemberId) ? 'me' : 'person'} messageId={reply!.messageId} /></Named>
          </Short>
        )}
        {files && reply && <MessageFiles message={left > 0 ? { ...reply, files: reply.files!.slice(0, MOST_FILES) } : reply} files={files} />}
        <Leads to={go}>{whose}{left > 0 && ` · ${left} more ${left === 1 ? 'file' : 'files'}`}{answer.waits && <> <SendingClock /></>}</Leads>
      </div>
    </div>
  )
}

/** Whose answer it is, which leads to it. */
function Leads({ to, children }: { to?: () => void; children: ReactNode }) {
  return to ? <button type="button" className="mg-answer__by" onClick={to}>{children}</button> : <span className="mg-answer__by">{children}</span>
}

const LINES = 6
/** A few more lines than those are not worth a button. */
const SPARE = 2
/** The beginning of something long, and all of it when asked for. */
function Short({ of, files, children }: { of: string; files?: RowFiles; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const [long, setLong] = useState(false), [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    const { scrollHeight } = box.current!
    setLong(scrollHeight > parseFloat(getComputedStyle(box.current!).lineHeight) * (LINES + SPARE))
  }, [of])
  useLayoutEffect(() => files?.keep(), [long, open])
  return (
    <>
      {/* Many bold lines would be hard to read. */}
      <div ref={box} className="mg-answer__words" dir="auto" data-bold={(of.length <= 300 && of.split('\n').length <= LINES) || undefined} data-short={(long && !open) || undefined}>{children}</div>
      {long && <button type="button" className="mg-answer__more" aria-expanded={open} onClick={() => { files?.hold(); setOpen(!open) }}>{open ? 'Show less' : 'Show more'}</button>}
    </>
  )
}

const SAYS: Partial<Record<State, (by: string) => string>> = {
  chosen: by => `Chosen by ${by}`,
  changed: by => `Changed since ${by} chose it`,
  edited: () => 'Changed before you chose it',
  other: () => 'You chose another answer on another device',
}
/** At a reply: that it is the answer, or why it is not. */
export function AnswerMark({ message, people, answers }: { message: Message; people: People; answers: RowAnswers }) {
  const { state, by } = answers.at(message) ?? {}
  const [first] = useState(state)
  if (!state) return null
  const choose = state === 'chosen' ? undefined : answers.choose(message)
  return (
    <p key={state} className="mg-is-answer" data-state={state} data-comes={state === first ? undefined : ''} data-not-words>
      {state === 'chosen' ? <Check size={14} aria-hidden /> : <Clock size={13} aria-hidden />}
      <span>{SAYS[state]!(nameOf(by, people))}</span>
      {choose && <button type="button" onClick={choose}>Use this answer</button>}
    </p>
  )
}
