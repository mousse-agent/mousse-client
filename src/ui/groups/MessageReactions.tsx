// What people reacted with, under a channel's message: each emoji with how many chose it. A tap adds this person's or
// takes it away, holding one names who reacted, and after the last is a button for another. The message carries them
// (`ChannelMessage`).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { SmilePlus } from '../components/icons'
import { OWN_TAPS_ATTRIBUTE } from '../components/MessageSelection'
import { Sheet } from '../components/Sheet'
import { useLongPress } from '../hooks/useLongPress'
import { showToast } from '../toast/toastStore'
import type { ChannelMessage, GroupInfo, Message, Reaction, Request } from './contract'
import { codeOf } from './problems'
import { PersonFace } from './PersonFace'

type People = Pick<GroupInfo, 'myMemberId' | 'members'>

/** The reactions of a chat's messages. */
export type RowReactions = {
  /** What a message shows: what its server said, with this person's own picks where it does not have them yet. */
  of(message: Message): readonly Reaction[]
  /** Puts one of this person's emoji on a message, or takes it away. Missing while none can be given here. */
  react?(messageId: string, emoji: string, on: boolean): void
}

function withPicks(reactions: readonly Reaction[], picks: ReadonlyMap<string, boolean>, me: string): readonly Reaction[] {
  for (const [emoji, on] of picks) {
    const known = reactions.find(reaction => reaction.emoji === emoji)
    if (!!known?.memberIds.includes(me) === on) continue
    const memberIds = on ? [...known?.memberIds ?? [], me] : known!.memberIds.filter(id => id !== me)
    reactions = !known ? [...reactions, { emoji, memberIds }] : reactions.flatMap(reaction => (reaction !== known ? [reaction] : memberIds.length ? [{ emoji, memberIds }] : []))
  }
  return reactions
}
const NONE: readonly Reaction[] = [], NO_PICKS: ReadonlyMap<string, boolean> = new Map()

/**
 * The reactions under a channel's messages. One this person gives shows at once, and its server's answer, the whole
 * message, goes to `put`. When it fails, what the server has shows again, and it is said. `hold` is told before they
 * come and go.
 */
export function useChannelReactions({ groupId, channelId, me, request, may, put, hold }: {
  groupId: string; channelId: string; me: string; request: Request
  /** Whether this person can give one now. */
  may: boolean
  put(messages: readonly ChannelMessage[]): void
  hold(): void
}): RowReactions {
  /** What this person picked, by message, until the server has it. */
  const [picks, setPicks] = useState<ReadonlyMap<string, ReadonlyMap<string, boolean>>>(new Map())
  const latest = useRef({ request, picks })
  latest.current.request = request
  const react = useCallback(async (messageId: string, emoji: string, on: boolean) => {
    const pickOf = () => latest.current.picks.get(messageId)?.get(emoji)
    function pick(now?: boolean) {
      const next = new Map(latest.current.picks), of = new Map(next.get(messageId))
      if (now === undefined) of.delete(emoji)
      else of.set(emoji, now)
      if (of.size) next.set(messageId, of)
      else next.delete(messageId)
      hold()
      setPicks(latest.current.picks = next)
    }
    const sending = pickOf() !== undefined
    pick(on)
    navigator.vibrate?.(10)
    // The one on its way goes on with this.
    if (sending) return
    try {
      for (let again = false; ;) {
        const asked = pickOf()!
        try {
          const { message } = await latest.current.request('groups.react', { groupId, channelId, messageId, emoji, on: asked })
          put([message])
        } catch (reason) {
          // It is in, and the message changed since: asked once more, its server gives it as it is now.
          if (codeOf(reason) !== 'busy' || again) throw reason
          again = true
          continue
        }
        if (pickOf() === asked) return
      }
    } catch {
      // Without an answer it may have arrived all the same: then it is told live. It is never sent again by itself.
      showToast({ key: 'groups.react', tone: 'error', message: 'Your reaction could not be changed. Try again in a moment.' })
    } finally {
      pick()
    }
  }, [groupId, channelId, put, hold])
  return useMemo(() => ({
    of: message => withPicks(message.reactions ?? NONE, picks.get(message.messageId) ?? NO_PICKS, me),
    ...(may ? { react } : {}),
  }), [picks, me, may, react])
}

/** This person first, as they look for themselves. */
const meFirst = (memberIds: readonly string[], me: string) => [...memberIds].sort((a, b) => Number(b === me) - Number(a === me))
const nameOf = (memberId: string, people: People) =>
  memberId === people.myMemberId ? 'You' : people.members.find(member => member.memberId === memberId)?.name ?? 'Former member'

function Chip({ emoji, names, mine, comes, onTap, onHold }: { emoji: string; names: string[]; mine: boolean; comes: boolean; onTap?(): void; onHold(): void }) {
  const press = useLongPress(onHold), count = names.length, [came] = useState(comes)
  // What changed last: the number rolls on from the one before, and the emoji shows whether it was this person's.
  const [now, setNow] = useState<{ count: number; mine: boolean; from?: number; by?: 'me' | 'other' }>({ count, mine })
  if (now.count !== count || now.mine !== mine) setNow({ count, mine, from: now.count, by: now.mine === mine ? 'other' : 'me' })
  const { from = count, by } = now
  return (
    <button type="button" className="mg-reaction" aria-label={`${emoji} ${count}: ${names.join(', ')}`} data-comes={came || undefined}
      {...(onTap ? { 'aria-pressed': mine } : { 'data-mine': mine || undefined })} {...press} onClick={onTap ?? onHold}>
      <span className="mg-reaction__chip" aria-hidden>
        <span key={`${count} ${mine}`} className="mg-reaction__emoji" data-more={count > from ? by : undefined} data-emoji={emoji}>{emoji}</span>
        <span className="mg-reaction__count"><span key={count} data-from={from === count ? undefined : from} data-way={count > from ? 'up' : 'down'}>{count}</span></span>
      </span>
    </button>
  )
}

/** The second tap of two comes this soon after the first. */
const DOUBLE_TAP_MS = 400

/** `onAdd`: another emoji is asked for. */
export function MessageReactions({ of: message, people, reactions, onAdd, onHold }: { of: Message; people: People; reactions: RowReactions; onAdd?(): void; onHold(emoji: string): void }) {
  const { react } = reactions, { messageId } = message, me = people.myMemberId, shown = reactions.of(message)
  // One that comes while its message shows pops in. Those that were there are simply there.
  const [there, setThere] = useState(false)
  useEffect(() => setThere(true), [])
  // The last one of an emoji goes, and what is after it takes its place: the second tap of two is not for that.
  const gone = useRef(-Infinity), meant = () => Date.now() - gone.current > DOUBLE_TAP_MS
  if (!shown.length) return null
  return (
    <div className="mg-reactions" role="group" aria-label="Reactions" data-not-words {...{ [OWN_TAPS_ATTRIBUTE]: '' }}>
      {shown.map(({ emoji, memberIds }) => {
        const mine = memberIds.includes(me)
        return (
          <Chip key={emoji} emoji={emoji} names={meFirst(memberIds, me).map(id => nameOf(id, people))} mine={mine} comes={there} onHold={() => onHold(emoji)}
            onTap={react && (() => {
              if (!meant()) return
              if (mine && memberIds.length === 1) gone.current = Date.now()
              react(messageId, emoji, !mine)
            })} />
        )
      })}
      {react && onAdd && (
        <button type="button" className="mg-reaction is-add" aria-label="Add another reaction" onClick={() => { if (meant()) onAdd() }}>
          <span className="mg-reaction__chip"><SmilePlus size={18} aria-hidden /></span>
        </button>
      )}
    </div>
  )
}

/** Who reacted to a message, each person once with all of theirs: this person, then those with the emoji held, which comes first. */
export function ReactedSheet({ held, people, reactions, onClose }: { held?: { message?: Message; emoji: string }; people: People; reactions: RowReactions; onClose(): void }) {
  const shown = held?.message && reactions.of(held.message)
  const open = !!shown?.length
  // Everyone took theirs away.
  useEffect(() => { if (held && !open) onClose() }, [held, open, onClose])
  // What it shows stays while it slides away.
  const last = useRef<readonly Reaction[]>([]), first = held?.emoji
  if (open) last.current = [...shown].sort((a, b) => Number(b.emoji === first) - Number(a.emoji === first))
  const theirs = new Map<string, string[]>()
  for (const { emoji, memberIds } of last.current) for (const id of memberIds) theirs.set(id, [...theirs.get(id) ?? [], emoji])
  return (
    <Sheet open={open} title="Reactions" onClose={onClose} swipeToClose>
      <ul className="mg-reacted">
        {meFirst([...theirs.keys()], people.myMemberId).map(id => (
          <li key={id}>
            <PersonFace id={id} name={people.members.find(member => member.memberId === id)?.name ?? 'Former member'} />
            <div><span>{nameOf(id, people)}</span><span className="mg-reacted__emoji">{theirs.get(id)!.join(' ')}</span></div>
          </li>
        ))}
      </ul>
    </Sheet>
  )
}
