import { createContext, Fragment, useContext, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { LazyBotFace } from '../bots/face/LazyBotFace'
import { SendingClock } from '../components/SendingClock'
import { QuoteWordsContext, ReplyChip, ShowQuotedContext } from '../components/SentQuotes'
import { SelectMessageButton, SwipeReplyMark, useMessageRow } from '../components/MessageSelection'
import { DayLine } from '../bots/DayLine'
import { BOT_COLOUR_HEX } from '../bots/look'
import { botGroupTime, placeMessages } from '../bots/messageGroups'
import { leadingReply } from '../lib/composerQuotes'
import { lightUp } from '../lib/lightUp'
import { looseWords, ownWords, type QuoteRef } from '../lib/quoteMatch'
import { prefersReducedMotion } from '../lib/transitions'
import { showToast } from '../toast/toastStore'
import type { GroupInfo, Message } from './contract'
import { parseWireBotLook } from './groupLooks'
import { GroupQuestionCard, NO_QUESTIONS, type GroupQuestions } from './GroupQuestionCard'
import { readGroupQuestion } from './groupQuestions'
import { filesAlone, filesOf } from './groupFiles'
import type { Upload } from './groupUploads'
import { GroupMessageText } from './GroupMessageText'
import { groupLine } from './groupWords'
import { MessageFiles, SendingFiles, type RowFiles } from './MessageFiles'
import { MessageReactions, ReactedSheet, type RowReactions } from './MessageReactions'
import { Portrait } from './Roster'

type People = Pick<GroupInfo, 'myMemberId' | 'members' | 'bots'>

/** What goes under a message, such as how many replies it has. Nothing does unless a screen around the chat says so. */
export const UnderMessage = createContext<((message: Message) => ReactNode) | undefined>(undefined)

/** What branches off a message, right under its words: the private conversations about it. */
export const Branches = createContext<((message: Message) => ReactNode) | undefined>(undefined)

/**
 * A message written here that the channel's page does not show yet: on its way (`sending`), taken but not read back
 * (`sent`), or not delivered (`failed`, `maybe` when it may have gone). Retry sends it again under the same client
 * message ID, so it never posts twice.
 */
export type Outgoing = {
  id: string; messageId?: string; text: string; mentions?: string[]; state: 'sending' | 'sent' | 'failed'; maybe?: boolean
  /** When it was written, by this phone's clock, and once the server took it, by the server's (Unix ms). */
  since: number
  files?: readonly Upload[]
  /** The sequence it stands at among the page's: its own, or that of one that arrived before it. Without one it is last. */
  at?: string
  /** Ends the way up of its files, before the message itself goes. */
  stop?(): void
  /** On its way, and nothing answers. */
  waiting?: boolean
  /** Why it was not sent, where trying again can't help. */
  why?: string
}

/** The bot that wrote a message, when the page carried it (`includeMeta`). A saved message from an older build has none. */
const botOf = (message: Message) => (typeof message.botId === 'string' && message.botId ? message.botId : undefined)
const mentionsOf = (message: Message) =>
  Array.isArray(message.mentions) ? message.mentions.filter((id): id is string => typeof id === 'string') : []
/** Who wrote a message: a bot by its name, a person by theirs, or that they are gone. */
export function senderName(message: Message, people: Pick<People, 'members' | 'bots'>): string {
  const botId = botOf(message)
  return botId
    ? (people.bots.find(b => b.botId === botId)?.name ?? 'Former bot')
    : (people.members.find(m => m.memberId === message.memberId)?.name ?? 'Former member')
}
/**
 * What a message says itself: a person's words without what they replied to, and all of a bot's, its question too. The
 * names of its files when it has no words.
 */
export function messageWords(message: Message): string {
  return filesAlone(message) || (!botOf(message) && ownWords(message.text).trim()) || message.text
}
/** The message a quote came from: the nearest of `earlier`, by the sender it names, else by its words alone. */
function quotedMessage(quote: string, earlier: readonly Message[], people: People): Message | undefined {
  const words = quote.trim().replace(/…$/, '')
  const newestFirst = [...earlier].reverse()
  // The words may have been quoted as they were written, or as the message shows them.
  const says = (message: Message, part: string) => !!looseWords(part)
    && [messageWords(message), groupLine(messageWords(message))].some(said => looseWords(said).includes(looseWords(part)))
  return newestFirst.find(message => {
    const by = senderName(message, people) + ': '
    return words.startsWith(by) && says(message, words.slice(by.length))
  }) ?? newestFirst.find(message => says(message, words))
    // Someone may have another name by now.
    ?? newestFirst.find(message => words.includes(': ') && says(message, words.slice(words.indexOf(': ') + 2)))
}
/** Whether a message is one's own: written by this member, not by a bot of theirs. */
export const isOwn = (message: Message, myMemberId: string) => !botOf(message) && message.memberId === myMemberId
const senderKey = (message: Message) => (botOf(message) ? 'bot:' + botOf(message) : 'member:' + message.memberId)

/** When a message was sent, if it has a time that can be read. */
function sentAt({ committed }: Message) {
  const at = new Date(typeof committed === 'number' ? committed : Number.NaN)
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString()
}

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

/** What Mousse says of a bot's message: it went with its owner's OK. The bot can write none of this. */
function MarkLine({ message, people }: { message: Message; people: People }) {
  const okBy = message.mark?.okBy
  if (!okBy || !botOf(message)) return null
  const name = okBy === people.myMemberId ? 'your' : `${people.members.find(m => m.memberId === okBy)?.name ?? 'its owner'}’s`
  return <p className="mg-mark" data-not-words>Sent with {name} OK</p>
}

/** Under a message that could not be delivered, or not yet for want of a connection. Until then only its clock says it is on its way. */
function NotSentLine({ of: { text, maybe, waiting, why }, writable, onRetry, onRemove }: { of: Outgoing; writable: boolean; onRetry(): void; onRemove(): void }) {
  const [copied, setCopied] = useState(false)
  return (
    <p className="mg-not-sent" role={waiting ? 'status' : 'alert'}>
      {waiting ? 'Waiting for a connection' : maybe ? 'May not have been sent' : 'Not sent'}{why && `: ${why}`} ·{' '}
      {!waiting && !why && <><button type="button" disabled={!writable} onClick={onRetry}>Retry</button> ·{' '}</>}
      {why && text && <><button type="button" onClick={() => { void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => setCopied(false)) }}>{copied ? 'Copied' : 'Copy'}</button> ·{' '}</>}
      <button type="button" onClick={onRemove}>Remove</button>
    </p>
  )
}

type RowProps = { message: Message; people: People; starts: boolean; under?: ReactNode; branches?: ReactNode; files?: ReactNode; reactions?: ReactNode; outgoing?: Outgoing; writable: boolean; onRetry?(): void; onRemove?(): void; questions: GroupQuestions }

function MessageRow({ message, people, starts, under, branches, files, reactions, outgoing, writable, onRetry, onRemove, questions }: RowProps) {
  // A long press selects it (Reply, Copy, Share, Read aloud, Select text), and a swipe to the left replies, as in a bot's
  // chat. Messages still on their way are not selectable.
  const row = useMessageRow(message.messageId)
  const botId = botOf(message)
  const own = isOwn(message, people.myMemberId)
  const name = senderName(message, people)
  const sender = own ? 'You' : name
  const look = botId ? parseWireBotLook(people.bots.find(b => b.botId === botId)?.look) : undefined
  const asked = botId ? readGroupQuestion(message.text) : undefined
  // What a person replied to is one line over their words; a tap goes there.
  const reply = botId ? undefined : leadingReply(message.text)
  // The line that stands in for files is for an app that shows none.
  const words = files && filesAlone(message) ? '' : asked ? asked.lead : reply ? reply.body : message.text
  const at = sentAt(message)
  const sending = outgoing?.state === 'sending' && <SendingClock />
  return (
    <li ref={row.ref} style={row.style} className={'mg-msg' + (own ? ' is-own' : '') + (starts ? ' is-group-start' : '') + (row.className ? ' ' + row.className : '')} data-message-id={message.messageId}>
      <SwipeReplyMark />
      {/* For a keyboard or screen reader, which have no long press. */}
      <SelectMessageButton id={message.messageId} className="m-sr-only" />
      <div className="mg-msg__side">
        {!starts ? sending : look ? <LazyBotFace look={look} state="idle" size={32} view="head" still /> : <Portrait name={name} />}
      </div>
      <div className="mg-msg__body">
        {starts ? (
          <div className="mg-msg__by" data-not-words>
            <strong className="mg-msg__name">{sender}</strong>
            {botId && <span className="mg-msg__bot">Bot</span>}
            {at && <time dateTime={at}>{botGroupTime(at)}</time>}
            {sending}
          </div>
        ) : <span className="m-sr-only" data-not-words>{sender}: </span>}
        {typeof message.mark?.earlierTo === 'string' && <p className="mg-mark" data-not-words>Earlier today, to “{message.mark.earlierTo}”</p>}
        {/* A bot's question: what it said first, then the question with its choices, only to read. */}
        {reply && <div className="mg-msg__reply" data-not-words><ReplyChip text={reply.quote} messageId={message.messageId} /></div>}
        {words && <div className="mg-msg__text" dir="auto"><GroupMessageText text={words} by={botId ? 'bot' : own ? 'me' : 'person'} messageId={message.messageId} /></div>}
        {asked && <GroupQuestionCard question={asked.question} botName={sender} settlement={questions.settled.get(message.messageId)} />}
        {files}
        <MentionChips ids={mentionsOf(message)} people={people} />
        <MarkLine message={message} people={people} />
        {reactions}
        {branches}
        {under}
        {outgoing && (outgoing.state === 'failed' || outgoing.waiting) && onRetry && onRemove && <NotSentLine of={outgoing} writable={writable} onRetry={onRetry} onRemove={onRemove} />}
      </div>
    </li>
  )
}

/** How a message that just came slides in. */
const ARRIVE = [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }]
const ARRIVE_MS = 200

/** Slides in what comes after the newest message shown before. Nothing when the chat opens, or older ones load above. */
function useArrivals(keys: string[]) {
  const list = useRef<HTMLOListElement>(null)
  const newest = useRef<string>()
  useLayoutEffect(() => {
    const since = newest.current === undefined ? -1 : keys.indexOf(newest.current)
    newest.current = keys[keys.length - 1]
    if (since < 0 || since === keys.length - 1 || prefersReducedMotion()) return
    const rows = list.current!.querySelectorAll('[data-message-id]')
    for (let index = since + 1; index < rows.length; index++) rows[index]!.animate?.(ARRIVE, { duration: ARRIVE_MS, easing: 'ease-out' })
  }, [keys.join()])
  return list
}

/**
 * A channel's messages as the desktop's Group chat shows them: rows across the whole screen, one's own too. The first of
 * a run has the sender's face (a bot) or initial (a person), their name and its time; the others only their words. The
 * bots a message names are under its words. They are grouped by who wrote them and when, with day lines, as in a bot's
 * chat.
 */
export function GroupMessages({ messages, people, outgoing = [], writtenAs, writable = true, onRetry, onRemove, questions = NO_QUESTIONS, files, reactions }: {
  messages: readonly Message[]
  people: People
  /** Messages written here, after the page's, until the page shows them. */
  outgoing?: readonly Outgoing[]
  /** The client message IDs of messages written here, by message ID: the page's copy stays the same row. */
  writtenAs?: ReadonlyMap<string, string>
  writable?: boolean
  onRetry?(id: string): void
  onRemove?(id: string): void
  /** The channel's bots' questions; a bot's word on one shows in its question, not as a message of its own. */
  questions?: GroupQuestions
  /** How the files of its messages are read, in a channel. */
  files?: RowFiles
  /** What people reacted with, where the channel has reactions. */
  reactions?: RowReactions
}) {
  // The message and emoji held to see who reacted.
  const [held, setHeld] = useState<{ messageId: string; emoji: string }>()
  const under = useContext(UnderMessage)
  const branches = useContext(Branches)
  const onPage = new Set(messages.map(message => message.messageId))
  const local = outgoing.filter(entry => !entry.messageId || !onPage.has(entry.messageId))
  const shown: { message: Message; outgoing?: Outgoing }[] = messages
    .filter(message => !isTransferControl(message.text) && !questions.told.has(message.messageId)).map(message => ({ message }))
  for (const entry of local) {
    const next = entry.at ? shown.findIndex(({ message }) => message.sequence && BigInt(message.sequence) >= BigInt(entry.at!)) : -1
    shown.splice(next < 0 ? shown.length : next, 0, {
      outgoing: entry,
      message: { messageId: 'local:' + entry.id, sequence: (entry.state === 'sent' && entry.at) || '', memberId: people.myMemberId, text: entry.text, committed: entry.since, mentions: entry.mentions },
    })
  }
  // Placed once it is known which rows show. A person and a bot of theirs are never one sender.
  const places = placeMessages(shown.map(({ message }) => ({ author: senderKey(message), at: sentAt(message) })))
  const keys = shown.map(({ message, outgoing: own }) => {
    const written = own?.id ?? writtenAs?.get(message.messageId)
    return written ? 'local:' + written : message.messageId
  })
  const list = useArrivals(keys)
  const showQuoted = (quote: QuoteRef) => {
    const at = messages.findIndex(message => message.messageId === quote.from)
    const id = quotedMessage(quote.text, at < 0 ? messages : messages.slice(0, at), people)?.messageId
    const row = id && [...list.current!.querySelectorAll<HTMLElement>('[data-message-id]')].find(one => one.dataset.messageId === id)
    if (!row) return void showToast({ key: 'quote-seek', message: 'Original not found' })
    row.scrollIntoView?.({ block: 'center' })
    lightUp(row)
  }
  return (
    <ShowQuotedContext.Provider value={showQuoted}>
    <QuoteWordsContext.Provider value={groupLine}>
    <ol ref={list} className="mg-messages" aria-label="Messages">
      {shown.length === 0 && <li className="mg-messages__empty">No messages yet.</li>}
      {shown.map(({ message, outgoing: own }, index) => {
        const { day, starts } = places[index]!
        return (
          <Fragment key={keys[index]}>
            {day && <li className="mg-day"><DayLine day={day} /></li>}
            <MessageRow
              message={message}
              people={people}
              starts={starts}
              under={own ? undefined : under?.(message)}
              branches={own ? undefined : branches?.(message)}
              files={own ? !!own.files?.length && <SendingFiles files={own.files} onStop={own.stop} /> : files && filesOf(message).length > 0 && <MessageFiles message={message} files={files} />}
              reactions={!own && reactions && <MessageReactions of={message.messageId} people={people} reactions={reactions} onHold={emoji => setHeld({ messageId: message.messageId, emoji })} />}
              outgoing={own}
              writable={writable}
              onRetry={own && onRetry ? () => onRetry(own.id) : undefined}
              onRemove={own && onRemove ? () => onRemove(own.id) : undefined}
              questions={questions}
            />
          </Fragment>
        )
      })}
    </ol>
    {reactions && <ReactedSheet held={held} people={people} reactions={reactions} onClose={() => setHeld(undefined)} />}
    </QuoteWordsContext.Provider>
    </ShowQuotedContext.Provider>
  )
}
