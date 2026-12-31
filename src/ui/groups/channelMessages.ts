// The messages of a Group's channels, as its client gives them. One shape everywhere: on a page, by ID and live. It is
// always the message as it stands now, so one with a higher `clock` replaces another whole (`groupCopy.ts`).
import type { Message } from './contract'

type Channel = { groupId: string; channelId: string }

export type Reaction = { emoji: string; memberIds: string[] }

export type Replies = {
  count: number
  lastSequence: string
  lastAt: number
  /** The last people and bots who wrote, newest first. */
  writers: { memberId: string; botId?: string }[]
  /** They count as unread for this person: they wrote the message, wrote there, or were named. */
  following?: true
  unread?: number
}

/** `version`: which choice this is. `message`: the chosen reply as it stands now. */
export type Answer = {
  version: string
  state: 'chosen' | 'changed' | 'removed' | 'none'
  by?: string
  at?: number
  message?: ChannelMessage
  /** Only on this phone: the choice is not at the server yet (`withChanges`). */
  waits?: true
}

export type ChannelMessage = Message & {
  /** The channel's clock when anything about this message last changed. */
  clock: string
  /** A reply that stands in the main list too. */
  alsoInChannel?: true
  created: number
  committed: number
  /** Which words these are. Given back as it is, never computed with. */
  version: string
  people?: string[]
  /** Whom the words call: everyone in the channel, or everyone in it who is online. */
  everyone?: 'channel' | 'here'
  replies?: Replies
  answer?: Answer
  /** On a bot's answer: what it answers. `changed`: the question was edited since. */
  question?: { messageId: string; changed?: true }
  /** One of the `clientMessageIds` asked about: the client matched this message to its own record of that send. */
  clientMessageId?: string
  /** Live only: what did not fit. The message is read by its ID. */
  partial?: ('text' | 'files' | 'reactions' | 'answer')[]
}
/** A message that is no longer kept. */
export type ExpiredMessage = { messageId: string; expired: true }
export const isExpired = (message: ChannelMessage | ExpiredMessage): message is ExpiredMessage => 'expired' in message

/** A page of the main list, or with `parentId` of the replies of one message. */
export type Page = Channel & {
  parentId?: string
  parent?: ChannelMessage | ExpiredMessage
  clock: string
  /** The channel's newest number, replies included. */
  head: string
  /** Messages up to this one are no longer kept. */
  floor?: string
  /** Every message of this list with a number from `from` to `to` is in `messages`. */
  from: string
  to: string
  older?: true
  newer?: true
  messages: ChannelMessage[]
  /** On the newest page of the main list: the messages of this channel under which replies are unread, the newest reply first. */
  repliesTo?: string[]
  /** What the replies in the main list answer, where it is not in `messages`. */
  parents?: (ChannelMessage | ExpiredMessage)[]
  maxRead?: string
}

/**
 * Sends of this phone that may have arrived, at most `SENT_IDS`. The Groups client alone compares them with the messages
 * it reads, on the phone. One not found on a page may still have arrived.
 */
type AskSent = { clientMessageIds?: string[] }
export const SENT_IDS = 64
/** The messages one `groups.messages.get` may ask for. */
export const MESSAGE_IDS = 64
type List = Channel & { parentId?: string }
/** A page before or after a number, around a message, or the newest one. */
export type HistoryInput = List & AskSent & { before?: string; after?: string; around?: string }

/**
 * What a person does with a message that stands in the channel. The same `opId` again is answered with the first receipt,
 * and never done over something newer.
 */
type Change = Channel & { messageId: string; opId: string; createdAt: number }
/** `seen`: the `version` of the words that were in front of the person. The names in the new words go beside them. */
export type EditMessage = Change & { seen: string; text: string; mentions: string[]; people?: string[]; everyone?: 'channel' | 'here' }
export type RemoveMessage = Change
/** `messageId`: the question. `seen`: the `version` of its answer, `0` when there was none. `answer`: none takes the choice back. */
export type ChooseAnswer = Change & { seen: string; answer: { messageId: string; version: string } | null }
/** `changed`: somebody was faster, and nothing was written. `gone`: of this message nothing is left to change. */
export type ChangeResult = { state: 'saved' | 'changed'; message: ChannelMessage } | { state: 'gone'; messageId: string; reason: 'removed' | 'expired' }

export type ChannelMessageCalls = {
  /** The newest page. That list counts as read. */
  'groups.open': [List & AskSent, Page]
  /** Read marks do not move. */
  'groups.history': [HistoryInput, Page]
  'groups.messages.get': [Channel & { messageIds: string[] }, Channel & { clock: string; messages: ChannelMessage[]; gone: string[] }]
  'groups.messages.read': [List & { sequence: string }, List & { maxRead: string; unread: number }]
  'groups.messages.edit': [EditMessage, ChangeResult]
  'groups.messages.remove': [RemoveMessage, ChangeResult]
  'groups.messages.answer': [ChooseAnswer, ChangeResult]
  /** One emoji of this person, on or off. */
  'groups.react': [Channel & { messageId: string; emoji: string; on: boolean }, Channel & { message: ChannelMessage }]
}

/** What happened to messages of a channel the live watch keeps. Only these move how far a copy of the channel has come. */
export type MessagesEvent =
  /** New and changed messages, each whole. `more`: others are on their way, and until then a list can miss one in between. */
  | (Channel & { reason: 'messages'; place: string; clock: string; messages: ChannelMessage[]; more?: true })
  /** Messages up to `floor` are no longer kept. */
  | (Channel & { reason: 'reset'; cause: 'floor'; place: string; floor: string })
  /** This person read a list, on any device. `unread` only with the replies of a message. */
  | (Channel & { reason: 'read'; place: string; parentId?: string; maxRead: string; unread?: number })
export const isMessagesEvent = (event: { reason?: string }): event is MessagesEvent =>
  event.reason === 'messages' || event.reason === 'reset' || event.reason === 'read'

/** From where the live watch tells of a channel. `reset`: the server went back to an earlier state, so all of it is read again. */
export type Watched = { channelId: string; place: string; head: string; floor?: string; maxRead?: string; reset?: true }

const isNumber = (value: unknown) => typeof value === 'string' && /^\d+$/.test(value)
/** A message with every field the chat reads without a guard. */
export function isChannelMessage(value: unknown): value is ChannelMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const message = value as Record<string, unknown>
  return typeof message.messageId === 'string' && isNumber(message.sequence) && isNumber(message.clock)
    && typeof message.memberId === 'string' && typeof message.text === 'string'
}
/** What a read of this channel must give. Anything else is a read that failed. */
export function isPage(value: unknown, { groupId, channelId }: Channel): value is Page {
  const page = value as Partial<Page> | null
  return page?.groupId === groupId && page.channelId === channelId && [page.clock, page.head, page.from, page.to].every(isNumber)
    && (page.floor === undefined || isNumber(page.floor)) && Array.isArray(page.messages) && page.messages.every(isChannelMessage)
}
