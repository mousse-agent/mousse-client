import type { CSSProperties } from 'react'
import { LazyBotFace } from '../bots/face/LazyBotFace'
import { BOT_COLOUR_HEX, type KnownBotLook } from '../bots/look'
import { chatColor } from '../sidebar/model'
import type { GroupInfo, Message } from './contract'
import { parseWireBotLook } from './groupLooks'

type People = Pick<GroupInfo, 'myMemberId' | 'members' | 'bots'>

/** The bot that wrote a message, when the page carried it (`includeMeta`). A saved message from an older build has none. */
const botOf = (message: Message) => (typeof message.botId === 'string' && message.botId ? message.botId : undefined)
const mentionsOf = (message: Message) =>
  Array.isArray(message.mentions) ? message.mentions.filter((id): id is string => typeof id === 'string') : []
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
    <span className="mg-mentions">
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

function MessageRow({ message, people, starts, ends }: { message: Message; people: People; starts: boolean; ends: boolean }) {
  const botId = botOf(message)
  const mentions = mentionsOf(message)
  if (!botId && message.memberId === people.myMemberId) {
    return (
      <li className={'mg-msg is-own' + (starts ? ' is-group-start' : '')} data-message-id={message.messageId}>
        <div className="mg-msg__bubble">
          {/* Only its place on the right says it is one's own: a screen reader hears it. */}
          <span className="m-sr-only">You: </span>
          <div className="mg-msg__text" dir="auto">{message.text}</div>
          <MentionChips ids={mentions} people={people} />
        </div>
      </li>
    )
  }
  const bot = botId ? people.bots.find(b => b.botId === botId) : undefined
  const sender = botId ? (bot?.name ?? 'Former bot') : (people.members.find(m => m.memberId === message.memberId)?.name ?? 'Former member')
  const look: KnownBotLook | undefined = botId ? parseWireBotLook(bot?.look) : undefined
  const style = look ? ({ '--from-colour': BOT_COLOUR_HEX[look.colour] } as CSSProperties) : undefined
  return (
    <li className={'mg-msg' + (look ? ' is-from-bot' : '') + (starts ? ' is-group-start' : '')} data-message-id={message.messageId} style={style}>
      {/* The sender's face or initial at the foot of their run of messages, as on the desktop. */}
      {ends
        ? look ? <LazyBotFace look={look} state="idle" size={28} view="head" still className="mg-msg__face" /> : <PersonAvatar name={sender} />
        : <span className="mg-msg__gutter" aria-hidden="true" />}
      <div className="mg-msg__bubble">
        {starts ? <strong className={'mg-msg__name' + (look ? '' : ' is-person')}>{sender}</strong> : <span className="m-sr-only">{sender}: </span>}
        <div className="mg-msg__text" dir="auto">{message.text}</div>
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
export function GroupMessages({ messages, people }: { messages: readonly Message[]; people: People }) {
  const shown = messages.filter(message => !isTransferControl(message.text))
  return (
    <ol className="mg-messages" aria-label="Messages">
      {shown.length === 0 && <li className="mg-messages__empty">No messages yet.</li>}
      {shown.map((message, index) => (
        <MessageRow
          key={message.messageId}
          message={message}
          people={people}
          starts={index === 0 || senderKey(shown[index - 1]!) !== senderKey(message)}
          ends={index === shown.length - 1 || senderKey(shown[index + 1]!) !== senderKey(message)}
        />
      ))}
    </ol>
  )
}
