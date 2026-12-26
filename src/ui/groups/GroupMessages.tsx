import type { CSSProperties } from 'react'
import { LazyBotFace } from '../bots/face/LazyBotFace'
import { SendingClock } from '../components/SendingClock'
import { SelectMessageButton, SwipeReplyMark, useMessageRow } from '../components/MessageSelection'
import { BOT_COLOUR_HEX, type KnownBotLook } from '../bots/look'
import { chatColor } from '../sidebar/model'
import type { GroupInfo, Message } from './contract'
import { parseWireBotLook } from './groupLooks'
import { answerKey, GroupQuestionCard, NO_QUESTIONS, type GroupQuestions } from './GroupQuestionCard'
import { readGroupQuestion, type GroupAnswer } from './groupQuestions'

/** How this person answers a bot's question here; absent while the channel is not open, when questions only show. */
export type Answering = {
  /** Why this person can't answer that bot here, or undefined when they can. */
  unanswerable(botId: string): string | undefined
  /** `askedIn`: the message that asks, so the same words asked again are another answer. */
  onAnswer(botId: string, askedIn: string, answer: GroupAnswer): Promise<string | undefined>
}

type People = Pick<GroupInfo, 'myMemberId' | 'members' | 'bots'>

/**
 * A message written here that the channel's page does not show yet: on its way (`sending`), taken but not read back
 * (`sent`), or not delivered (`failed`, `maybe` when it may have gone). Retry sends it again under the same client
 * message ID, so it never posts twice.
 */
export type Outgoing = { id: string; messageId?: string; text: string; mentions: string[]; state: 'sending' | 'sent' | 'failed'; maybe?: boolean }

/** The bot that wrote a message, when the page carried it (`includeMeta`). A saved message from an older build has none. */
const botOf = (message: Message) => (typeof message.botId === 'string' && message.botId ? message.botId : undefined)
const mentionsOf = (message: Message) =>
  Array.isArray(message.mentions) ? message.mentions.filter((id): id is string => typeof id === 'string') : []
/** Who wrote a message, as its bubble names them: a bot by its name, a person by theirs, or that they are gone. */
export function senderName(message: Message, people: Pick<People, 'members' | 'bots'>): string {
  const botId = botOf(message)
  return botId
    ? (people.bots.find(b => b.botId === botId)?.name ?? 'Former bot')
    : (people.members.find(m => m.memberId === message.memberId)?.name ?? 'Former member')
}
/** Whether a message is one's own: written by this member, not by a bot of theirs. */
export const isOwn = (message: Message, myMemberId: string) => !botOf(message) && message.memberId === myMemberId
const senderKey = (message: Message) => (botOf(message) ? 'bot:' + botOf(message) : 'member:' + message.memberId)

const TRANSFER_PREFIXES = ['[mousse:transfer:offer:v1] ', '[mousse:transfer:accept:v1] ']
const HEX16 = /^[0-9a-f]{32}$/
const keysAre = (body: Record<string, unknown>, keys: string[]) =>
  Object.keys(body).length === keys.length && keys.every(key => key in body)

/**
 * The ownership handover's own offer or acceptance, which the desktop writes into the channel and hides: only the exact
 * envelope (its field set, 16-byte hex ids, in-range numbers). Any other text shows as written. Desktop
 * `isTransferControlMessage`.
 */
export function isTransferControl(text: string): boolean {
  const offer = text.startsWith(TRANSFER_PREFIXES[0]!)
  if (!offer && !text.startsWith(TRANSFER_PREFIXES[1]!)) return false
  let body: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(text.slice(TRANSFER_PREFIXES[offer ? 0 : 1]!.length))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return false
    body = parsed as Record<string, unknown>
  } catch {
    return false
  }
  const ids = typeof body.transferId === 'string' && HEX16.test(body.transferId)
    && typeof body.revision === 'string' && /^[0-9]{1,20}$/.test(body.revision)
  if (!ids || !Number.isSafeInteger(body.expires) || (body.expires as number) < 0) return false
  return offer
    ? keysAre(body, ['transferId', 'successorId', 'revision', 'expires']) && typeof body.successorId === 'string' && HEX16.test(body.successorId)
    : keysAre(body, ['transferId', 'revision', 'expires', 'acceptance']) && typeof body.acceptance === 'string' && /^(?:[0-9a-f]{2})+$/.test(body.acceptance)
}

/** A person's initial on their colour, the size of a bot's face beside a message. */
function PersonAvatar({ name }: { name: string }) {
  const hue = { '--chat-hue': `var(--hue-${chatColor(name) + 1})` } as CSSProperties
  return <span className="mg-avatar" style={hue} aria-hidden="true">{[...name][0]?.toUpperCase() ?? '?'}</span>
}

/** The bots (and people) a message names, under its words: a bot of the Group with its face on its colour. */
function MentionChips({ ids, people }: { ids: readonly string[]; people: People }) {
  if (!ids.length) return null
  return (
    <span className="mg-mentions" data-not-words>
      {ids.map(id => {
        const bot = people.bots.find(b => b.botId === id)
        const look = parseWireBotLook(bot?.look)
        if (bot && look) {
          return (
            <span key={id} className="mg-tag" style={{ '--tag-colour': BOT_COLOUR_HEX[look.colour] } as CSSProperties}>
              <LazyBotFace look={look} state="idle" size={16} view="head" still />
              <span className="mg-tag__name">{bot.name}</span>
            </span>
          )
        }
        const name = bot?.name ?? people.members.find(m => m.memberId === id)?.name ?? 'Someone'
        return <span key={id} className="mg-tag is-gone">@{name}</span>
      })}
    </span>
  )
}

/** Under a message that could not be delivered. Until then only the clock in its bubble says it is on its way. */
function NotSentLine({ maybe, writable, onRetry, onRemove }: { maybe?: boolean; writable: boolean; onRetry(): void; onRemove(): void }) {
  return (
    <p className="mg-not-sent" role="alert">
      {maybe ? 'May not have been sent' : 'Not sent'} ·{' '}
      <button type="button" disabled={!writable} onClick={onRetry}>Retry</button> ·{' '}
      <button type="button" onClick={onRemove}>Remove</button>
    </p>
  )
}

type RowProps = { message: Message; people: People; starts: boolean; ends: boolean; outgoing?: Outgoing; writable: boolean; onRetry?(): void; onRemove?(): void; questions: GroupQuestions; answering?: Answering }

function MessageRow({ message, people, starts, ends, outgoing, writable, onRetry, onRemove, questions, answering }: RowProps) {
  const botId = botOf(message)
  const mentions = mentionsOf(message)
  // A long press selects it (Reply, Copy, Share, Read aloud, Select text), and a swipe to the left replies, as in a bot's
  // chat. Messages still on their way are not selectable.
  const row = useMessageRow(message.messageId)
  const rowClass = row.className ? ' ' + row.className : ''
  if (isOwn(message, people.myMemberId)) {
    return (
      <li ref={row.ref} style={row.style} className={'mg-msg is-own' + (starts ? ' is-group-start' : '') + rowClass} data-message-id={message.messageId}>
        <SwipeReplyMark />
        {/* For a keyboard or screen reader, which have no long press. */}
        <SelectMessageButton id={message.messageId} className="m-sr-only" />
        <div className="mg-msg__bubble">
          {/* Only its place on the right says it is one's own: a screen reader hears it. */}
          <span className="m-sr-only" data-not-words>You: </span>
          <div className="mg-msg__text" dir="auto">{message.text}</div>
          <MentionChips ids={mentions} people={people} />
          {outgoing?.state === 'sending' && <SendingClock />}
        </div>
        {outgoing?.state === 'failed' && onRetry && onRemove && <NotSentLine maybe={outgoing.maybe} writable={writable} onRetry={onRetry} onRemove={onRemove} />}
      </li>
    )
  }
  const bot = botId ? people.bots.find(b => b.botId === botId) : undefined
  const sender = senderName(message, people)
  const asked = botId ? readGroupQuestion(message.text) : undefined
  const look: KnownBotLook | undefined = botId ? parseWireBotLook(bot?.look) : undefined
  const style = look ? ({ '--from-colour': BOT_COLOUR_HEX[look.colour], ...row.style } as CSSProperties) : row.style
  return (
    <li ref={row.ref} className={'mg-msg' + (look ? ' is-from-bot' : '') + (starts ? ' is-group-start' : '') + rowClass} data-message-id={message.messageId} style={style}>
      <SwipeReplyMark />
      <SelectMessageButton id={message.messageId} className="m-sr-only" />
      {/* The sender's face or initial at the foot of their run of messages, as on the desktop. */}
      {ends
        ? look ? <LazyBotFace look={look} state="idle" size={28} view="head" still className="mg-msg__face" /> : <PersonAvatar name={sender} />
        : <span className="mg-msg__gutter" aria-hidden="true" />}
      <div className="mg-msg__bubble">
        {starts ? <strong className={'mg-msg__name' + (look ? '' : ' is-person')} data-not-words>{sender}</strong> : <span className="m-sr-only" data-not-words>{sender}: </span>}
        {/* A bot's question: what it said first, then the question with the answers a bot chat offers (desktop). */}
        {asked ? asked.lead && <div className="mg-msg__text" dir="auto">{asked.lead}</div> : <div className="mg-msg__text" dir="auto">{message.text}</div>}
        {asked && (
          <GroupQuestionCard
            question={asked.question}
            botName={sender}
            settlement={questions.settled.get(message.messageId)}
            mine={questions.answers.get(answerKey(people.myMemberId, message.messageId))}
            unavailable={answering ? answering.unanswerable(botId!) : ''}
            onAnswer={answer => (answering ? answering.onAnswer(botId!, message.messageId, answer) : Promise.resolve(undefined))}
          />
        )}
        <MentionChips ids={mentions} people={people} />
      </div>
    </li>
  )
}

/**
 * A channel's messages as the desktop's Group chat shows them: the person's own on the right in their colour, everyone
 * else's on the left with the sender's face (a bot) or initial (a person) at the foot of each run and their name at its
 * top, and the bots a message names under its words.
 */
export function GroupMessages({ messages, people, outgoing = [], writable = true, onRetry, onRemove, questions = NO_QUESTIONS, answering }: {
  messages: readonly Message[]
  people: People
  /** Messages written here, after the page's, until the page shows them. */
  outgoing?: readonly Outgoing[]
  writable?: boolean
  onRetry?(id: string): void
  onRemove?(id: string): void
  /** The channel's bots' questions; a bot's word on one shows in its question, not as a message of its own. */
  questions?: GroupQuestions
  answering?: Answering
}) {
  const onPage = new Set(messages.map(message => message.messageId))
  const local = outgoing.filter(entry => !entry.messageId || !onPage.has(entry.messageId))
  const shown: { message: Message; outgoing?: Outgoing }[] = [
    ...messages.filter(message => !isTransferControl(message.text) && !questions.told.has(message.messageId)).map(message => ({ message })),
    ...local.map(entry => ({
      outgoing: entry,
      message: { messageId: 'local:' + entry.id, sequence: '', memberId: people.myMemberId, text: entry.text, mentions: entry.mentions },
    })),
  ]
  return (
    <ol className="mg-messages" aria-label="Messages">
      {shown.length === 0 && <li className="mg-messages__empty">No messages yet.</li>}
      {shown.map(({ message, outgoing: own }, index) => (
        <MessageRow
          key={own ? 'local:' + own.id : message.messageId}
          message={message}
          people={people}
          starts={index === 0 || senderKey(shown[index - 1]!.message) !== senderKey(message)}
          ends={index === shown.length - 1 || senderKey(shown[index + 1]!.message) !== senderKey(message)}
          outgoing={own}
          writable={writable}
          onRetry={own && onRetry ? () => onRetry(own.id) : undefined}
          onRemove={own && onRemove ? () => onRemove(own.id) : undefined}
          questions={questions}
          answering={answering}
        />
      ))}
    </ol>
  )
}
