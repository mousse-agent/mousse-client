// The replies to a message of a channel: the line under it that opens them, what a reply in the channel answers, and
// what a list with new messages says of them. The replies themselves are a `ChatPane` on a page of their own.
import { useEffect, useState, type ReactNode, type RefObject } from 'react'
import { ArrowUp, Check, ChevronRight, Reply } from '../components/icons'
import { PART_OF_MESSAGE_ATTRIBUTE } from '../components/MessageSelection'
import { prefersReducedMotion } from '../lib/transitions'
import type { ChannelMessage, GroupInfo, Message } from './contract'
import type { ListState } from './channelHistory'
import { isOwn, messageWords, senderName } from './GroupMessages'
import { groupLine } from './groupWords'
import { Faces } from './ReplyBranch'

/** The message whose replies are open. `reply`: the one of them it was opened from. `write`: somebody wants to reply, with these words in the box. */
export type RepliesAt = { messageId: string; reply?: string; write?: string }

export const countReplies = (count: number) => (count === 1 ? '1 reply' : `${count.toLocaleString()} replies`)
const nameOrYou = (message: Message, group: GroupInfo) => (isOwn(message, group.myMemberId) ? 'You' : senderName(message, group))

/** What the box under a message says before anything is written in it: whom it answers. */
export function replyLabel(parent: Message | undefined, group: GroupInfo, channelName: string): string {
  if (parent && !parent.removed) {
    if (isOwn(parent, group.myMemberId)) return 'Add a reply'
    const { botId, memberId } = parent
    if (botId ? group.bots.some(bot => bot.botId === botId) : group.members.some(member => member.memberId === memberId)) return `Reply to ${senderName(parent, group)}`
  }
  return `Reply in #${channelName}`
}

/** Only a tap opens the replies. A hold on the line is one on the message. */
const PART = { [PART_OF_MESSAGE_ATTRIBUTE]: '' }

/** Under a message: who replied, how many replies there are and how many of them are new. One's own count from the moment they are sent. */
export function RepliesLine({ replies, sending, failed, group, open }: {
  replies?: ChannelMessage['replies']
  /** One's own that the server's count does not have yet, and those that were not sent. */
  sending: number
  failed: number
  group: GroupInfo
  open(): void
}) {
  const count = (replies?.count ?? 0) + sending, before = replies?.writers ?? [], me = group.myMemberId
  const writers = sending ? [{ memberId: me }, ...before.filter(one => one.botId || one.memberId !== me)] : before
  return (
    <button type="button" className="mg-replies" aria-haspopup="dialog" onClick={open} {...PART}>
      {/* The newest is last, as the replies are. */}
      {writers.length > 0 && <Faces of={writers.slice(0, 3).reverse()} group={group} />}
      {count > 0 && <span className="mg-replies__count">{countReplies(count)}</span>}
      {!!replies?.unread && <strong>{replies.unread} new</strong>}
      {failed > 0 && <span className="mg-replies__failed">{failed} not sent</span>}
      <ChevronRight size={14} aria-hidden />
    </button>
  )
}

/** Over a reply that stands in the channel too: what it answers. It opens the replies. */
export function ReplyTo({ parent, group, open }: { parent?: Message; group: GroupInfo; open(): void }) {
  return (
    <button type="button" className="mg-reply-to" aria-haspopup="dialog" onClick={open} {...PART}>
      <Reply size={14} aria-label="In reply to" role="img" />
      {!parent ? <span>An older message that is no longer kept</span> : parent.removed ? <span>A removed message</span>
        : <><strong>{nameOrYou(parent, group)}</strong><span dir="auto">{groupLine(messageWords(parent))}</span></>}
    </button>
  )
}

/** A line across the list with words in it. */
export const RowLine = ({ children, isNew }: { children: ReactNode; isNew?: boolean }) =>
  <div className={'mg-row-line' + (isNew ? ' is-new' : '')} role="separator"><span>{children}</span></div>

/** Whether a reply goes to the channel too. The keyboard stays: a finger on it leaves the box alone. */
export function AlsoInChannel({ name, checked, set }: { name: string; checked: boolean; set(checked: boolean): void }) {
  return (
    <button type="button" className="mg-also" role="checkbox" aria-checked={checked} onPointerDown={event => event.preventDefault()} onMouseDown={event => event.preventDefault()} onClick={() => set(!checked)}>
      <span className="mg-also__tick" aria-hidden>{checked && <Check size={12} />}</span><span>Also in #{name}</span>
    </button>
  )
}

/** The first message that is new in a list, and how many of them there are, unless more of them may come before (`older`). A reply that stands in the channel too is new there. */
export function firstNew(messages: readonly ChannelMessage[], news: ListState['news'], me: string, { inReplies, older }: { inReplies: boolean; older: boolean }) {
  if (!news) return undefined
  const [after, to] = [BigInt(news.after), BigInt(news.to)]
  const fresh = messages.filter(message => !isOwn(message, me) && !message.removed && !(inReplies && message.alsoInChannel)
    && BigInt(message.sequence) > after && BigInt(message.sequence) <= to)
  return fresh[0] && { at: fresh[0].messageId, count: older && fresh[0] === messages[0] ? undefined : fresh.length }
}

/** Which of these messages somebody can see now. Undefined until that is known. */
export function useInSight(timeline: RefObject<HTMLElement>, ids: readonly string[], drawn: unknown): ReadonlySet<string> | undefined {
  const [seen, setSeen] = useState<ReadonlySet<string>>()
  const key = ids.join()
  useEffect(() => {
    const box = timeline.current
    if (!box || !key) return setSeen(undefined)
    if (typeof IntersectionObserver === 'undefined') return
    const now = new Set<string>(), rows = [...box.querySelectorAll<HTMLElement>('[data-message-id]')].filter(row => ids.includes(row.dataset.messageId!))
    if (!rows.length) return setSeen(now)
    const watch = new IntersectionObserver(changes => {
      for (const { target, isIntersecting } of changes) now[isIntersecting ? 'add' : 'delete']((target as HTMLElement).dataset.messageId!)
      setSeen(new Set(now))
    }, { root: box })
    for (const row of rows) watch.observe(row)
    return () => watch.disconnect()
  }, [timeline, key, drawn])
  return seen
}

/** Over the box of a channel: new replies to messages that are not in sight, or not even read. It opens those with the newest reply. */
export function NewReplies({ timeline, to, messages, open }: { timeline: RefObject<HTMLElement>; to: readonly string[]; messages?: ReadonlyMap<string, ChannelMessage>; open(messageId: string): void }) {
  const seen = useInSight(timeline, to, messages), hidden = seen ? to.filter(id => !seen.has(id)) : []
  if (!hidden.length) return null
  // Of a message that is not read it is only known that there are some.
  const known = hidden.map(id => messages?.get(id)?.replies?.unread), count = known.reduce<number>((sum, unread) => sum + (unread ?? 0), 0)
  return (
    <button type="button" className="mg-new-replies" onClick={() => open(hidden[0]!)}><ArrowUp size={14} aria-hidden />{known.includes(undefined) ? 'New replies' : count === 1 ? '1 new reply' : `${count.toLocaleString()} new replies`}</button>
  )
}

/** While the message itself is out of sight: who wrote what, in one line over its replies. It leads back to it. */
export function ParentStrip({ timeline, parent, group, messages }: { timeline: RefObject<HTMLElement>; parent: ChannelMessage; group: GroupInfo; messages: unknown }) {
  const seen = useInSight(timeline, [parent.messageId], messages)
  if (!seen || seen.has(parent.messageId) || parent.removed) return null
  return (
    <div className="mg-strip">
      <button type="button" aria-label="Go to the message" onClick={() => timeline.current?.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })}>
        <strong>{nameOrYou(parent, group)}</strong><span dir="auto">{groupLine(messageWords(parent))}</span>
      </button>
    </div>
  )
}
