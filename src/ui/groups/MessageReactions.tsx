// What people reacted with, under a channel's message: each emoji with how many chose it. A tap adds this person's or
// takes it away, and holding one names who reacted. One each, so another takes the place of the last.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { toggled } from '../bots/reactionJournal'
import { OWN_TAPS_ATTRIBUTE } from '../components/MessageSelection'
import { Sheet } from '../components/Sheet'
import { useLongPress } from '../hooks/useLongPress'
import type { GroupInfo, Message, Request } from './contract'
import { reactionsOf, shownReactions, type MessageReactions as Shown } from './groupReactions'
import { Portrait } from './Roster'

type People = Pick<GroupInfo, 'myMemberId' | 'members'>

/** The reactions of a chat's messages. */
export type RowReactions = {
  of(messageId: string): Shown | undefined
  /** The one this person has on a message. */
  mine(messageId: string): string | undefined
  /** Sets it, or takes it away. Missing while none can be given here. */
  react?(messageId: string, emoji: string | null): void
  /** The last one given on this screen, which pops in. */
  picked?: { messageId: string; emoji: string | null }
}

/** The first and last message in view, by their place among `ids`. Its end, where nothing is laid out. */
function inView(box: HTMLElement | null, ids: readonly string[]) {
  const { top, bottom } = box?.getBoundingClientRect() ?? { top: 0, bottom: 0 }
  const seen = [...box?.querySelectorAll<HTMLElement>('[data-message-id]') ?? []].filter(row => {
    const at = row.getBoundingClientRect()
    return at.bottom > top && at.top < bottom
  }).map(row => ids.indexOf(row.dataset.messageId!)).filter(index => index >= 0)
  return { first: seen[0] ?? ids.length - 1, last: seen.at(-1) ?? ids.length - 1 }
}

/**
 * Reads the reactions of a channel's chat and follows them. `answers` counts the answers its server gave the chat: none
 * are asked for before the first, so a channel opens as fast without them. `hold` and `keep` leave what is looked at
 * where it is as they come. Nothing where `reacts` is false.
 */
export function useChannelReactions({ groupId, channelId, me, request, reacts, may, messages, answers, timeline, hold, keep }: {
  groupId: string; channelId: string; me: string; request: Request
  reacts: boolean
  /** Whether this person can give one now. */
  may: boolean
  messages?: readonly Message[]
  answers: number
  timeline: RefObject<HTMLElement>
  hold(): void
  keep(): void
}): RowReactions | undefined {
  const channel = useMemo(() => reactionsOf(groupId, channelId), [groupId, channelId])
  // Before React hears of a change, which then draws it.
  useEffect(() => channel.subscribe(hold), [channel, hold])
  const { offered, entries } = useSyncExternalStore(channel.subscribe, channel.shown)
  useLayoutEffect(keep, [entries, keep])
  useEffect(() => { channel.open() }, [channel])
  const ids = useMemo(() => messages?.map(message => message.messageId) ?? [], [messages])
  const seen = useRef(0)
  useEffect(() => {
    if (!reacts || !answers) return
    const answered = seen.current !== answers
    seen.current = answers
    channel.look(request, ids, inView(timeline.current, ids), answered)
    // Those of older messages are read as the person comes near them.
    const box = timeline.current
    const scrolled = () => { if (channel.waits()) channel.look(request, ids, inView(box, ids)) }
    box?.addEventListener('scroll', scrolled, { passive: true })
    return () => box?.removeEventListener('scroll', scrolled)
  }, [channel, reacts, request, ids, answers, timeline])
  const [picked, setPicked] = useState<RowReactions['picked']>()
  return useMemo(() => {
    if (!reacts) return undefined
    const of = (messageId: string) => {
      const entry = entries.get(messageId)
      return entry && shownReactions(entry, me)
    }
    return {
      of, picked,
      mine: messageId => of(messageId)?.find(({ memberIds }) => memberIds.includes(me))?.emoji,
      ...(may && offered ? {
        react(messageId: string, emoji: string | null) {
          setPicked({ messageId, emoji })
          void channel.react(request, messageId, emoji)
        },
      } : {}),
    }
  }, [reacts, entries, offered, may, me, picked, channel, request])
}

const nameOf = (memberId: string, people: People) =>
  memberId === people.myMemberId ? 'You' : people.members.find(member => member.memberId === memberId)?.name ?? 'Former member'

function Reaction({ emoji, names, mine, picked, onTap, onHold }: { emoji: string; names: string[]; mine: boolean; picked: boolean; onTap?(): void; onHold(): void }) {
  const press = useLongPress(onHold)
  return (
    <button type="button" className="mg-reaction" aria-label={`${emoji} ${names.length}: ${names.join(', ')}`} data-picked={picked || undefined}
      {...(onTap ? { 'aria-pressed': mine } : { 'data-mine': mine || undefined })} {...press} onClick={onTap ?? onHold}>
      <span className="mg-reaction__chip" aria-hidden><span>{emoji}</span><span>{names.length}</span></span>
    </button>
  )
}

export function MessageReactions({ of: messageId, people, reactions, onHold }: { of: string; people: People; reactions: RowReactions; onHold(emoji: string): void }) {
  const { react, picked } = reactions, mine = reactions.mine(messageId), shown = reactions.of(messageId)
  if (!shown?.length) return null
  return (
    <div className="mg-reactions" role="group" aria-label="Reactions" data-not-words {...{ [OWN_TAPS_ATTRIBUTE]: '' }}>
      {shown.map(({ emoji, memberIds }) => (
        <Reaction key={emoji} emoji={emoji} names={memberIds.map(id => nameOf(id, people))} mine={emoji === mine}
          picked={picked?.messageId === messageId && picked.emoji === emoji}
          onTap={react && (() => react(messageId, toggled(mine, emoji)))} onHold={() => onHold(emoji)} />
      ))}
    </div>
  )
}

/** Who reacted to a message, those with the emoji held first. */
export function ReactedSheet({ held, people, reactions, onClose }: { held?: { messageId: string; emoji: string }; people: People; reactions: RowReactions; onClose(): void }) {
  const shown = held && reactions.of(held.messageId)
  const open = !!shown?.length
  // Everyone took theirs away.
  useEffect(() => { if (held && !open) onClose() }, [held, open, onClose])
  // What it shows stays while it slides away.
  const last = useRef<Shown>([]), first = held?.emoji
  if (open) last.current = [...shown].sort((a, b) => Number(b.emoji === first) - Number(a.emoji === first))
  return (
    <Sheet open={open} title="Reactions" onClose={onClose} swipeToClose>
      <ul className="mg-reacted">
        {last.current.flatMap(({ emoji, memberIds }) => memberIds.map(id => (
          <li key={id}>
            <Portrait name={people.members.find(member => member.memberId === id)?.name ?? 'Former member'} />
            <span className="mg-name">{nameOf(id, people)}</span>
            <span className="mg-reacted__emoji">{emoji}</span>
          </li>
        )))}
      </ul>
    </Sheet>
  )
}
