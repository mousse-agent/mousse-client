import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Lock } from '../components/icons'
import { IconButton } from '../components/primitives'
import { readsAlong } from './audience'
import { mayPost } from './ChannelChat'
import type { ChannelInfo, GroupInfo, Message } from './contract'
import { useGroupCard } from './GroupCard'
import { Branches, UnderMessage } from './GroupMessages'
import { settled, UNKNOWN, type Features } from './permissionCalls'
import { canWritePrivately, type Privacy } from './PrivateBox'
import { ReplyBranch } from './ReplyBranch'
import { canOpenPrivate, PrivateListSheet, PrivateScreen, usePrivateList, useRequests, watchDown } from './PrivateScreen'
import { RequestLine } from './RequestLine'
import { ApprovalCard, useApprovals } from './ApprovalCards'
import type { Directory } from './useGroups'

/** What the channel's chat does for the screens over it. `bring` answers whether its box took the words. */
export type ChatDoor = { current?: { ask(messageId: string, memberIds?: string[]): void; message(memberId: string): void; bring(words: string): boolean } }

/**
 * What a channel shows of private conversations and requests: only those the Group gave this person. Of any other there
 * is no row, no count and no gap.
 */
export function useChannelPrivacy({ directory, features: offered, group, channel, writable, first, person }: {
  directory: Directory; features: Features; group?: GroupInfo; channel?: ChannelInfo; writable: boolean
  /** The private conversation to open at once, for something that waits in it. */
  first?: string
  /** Whom to write to at once. */
  person?: string
}) {
  const groupId = group?.groupId ?? '', channelId = channel?.channelId ?? ''
  // What works there can be known before the channel is: until then there is nothing to ask about.
  const features = group && channel ? offered : UNKNOWN
  const [opened, setOpened] = useState<string>()
  const [listing, setListing] = useState(false)
  // One just started or answered may not be listed yet: that is no word that it is gone.
  const [checking, setChecking] = useState(false)
  const door = useRef<ChatDoor['current']>()
  const list = usePrivateList(directory, features, groupId, channelId)
  const requests = useRequests(directory, features, { groupId, channelId })
  const conversations = list.value
  // The way to them shows only while the Group has just confirmed them for this person: not from before a change, nor
  // while they cannot be read again.
  const confirmed = settled(directory, groupId) && !list.loading && !list.failed ? conversations : undefined
  // The channel's messages as its chat has them now: a message gone from there is quoted nowhere.
  const [held, holding] = useState<readonly Message[]>()
  function branches(message: Message): ReactNode {
    // Who replied is not known: nothing is said of the replies, nor how many there are. The lock's list still leads there.
    const mine = confirmed?.filter(one => one.under === message.messageId && one.count > 0 && !!one.repliers?.length) ?? []
    if (!mine.length) return undefined
    return mine.map(one => <ReplyBranch key={one.conversationId} conversation={one} group={group!} open={() => open(one.conversationId)} />)
  }
  // Also one whose question is not among the messages read: it waits over the box, never out of sight.
  const approvals = useApprovals(directory, features, groupId)
  const cards = approvals.value?.cards.filter(card => card.groupId === groupId && card.channelId === channelId && !card.conversationId) ?? []
  const cardOf = (card: (typeof cards)[number]) => <ApprovalCard key={card.approvalId} card={card} group={group!} directory={directory} features={features} changed={() => void approvals.again()} />
  const { again } = list
  const open = useCallback((conversationId: string) => {
    setListing(false)
    setOpened(conversationId)
    setChecking(true)
    void again().finally(() => setChecking(false))
  }, [again])
  const privacy = useMemo((): Privacy => ({ directory, features, open: ({ conversationId }) => open(conversationId) }), [directory, features, open])
  const came = useRef(false)
  useEffect(() => {
    if (!first || came.current || !group || !canOpenPrivate(features)) return
    came.current = true
    open(first)
  }, [first, group, features, open])
  /** What writes to a person privately: the conversation with them alone when there is one, else the channel's box, locked for them. */
  function messageTo(memberId: string): (() => void) | undefined {
    // Not before it is known whether there is one: a second would be begun.
    if (!group || !channel || !conversations || memberId === group.myMemberId) return undefined
    const there = conversations.find(({ under, audience: { readers, bots } }) => {
      const others = readers.filter(reader => reader.memberId !== group.myMemberId)
      // Who reads along because of an office is there with anybody, also when it is the one to write to.
      return under === undefined && !bots.length && others.some(reader => reader.memberId === memberId) && others.every(reader => reader.memberId === memberId || readsAlong(reader))
    })
    if (there) return () => open(there.conversationId)
    return canWritePrivately(features) && mayPost(group, channel) ? () => { setOpened(undefined); door.current?.message(memberId) } : undefined
  }
  const profile = useGroupCard({ directory, features, group, message: messageTo })
  const asked = useRef(false), write = person && messageTo(person)
  useEffect(() => {
    if (!write || asked.current) return
    asked.current = true
    write()
  }, [write])
  const outer = useContext(UnderMessage)
  function under(message: Message): ReactNode {
    // An answer given privately is its branch, once that is confirmed. It needs no words of its own.
    const asked = requests.value?.filter(one => one.messageId === message.messageId && one.notice !== 'answered_privately') ?? []
    const more = outer?.(message)
    const waiting = cards.filter(card => (card.sentAs ?? card.messageId) === message.messageId)
    if (!asked.length && !waiting.length) return more
    return (
      <>
        {more}
        {asked.map(one => <RequestLine key={one.requestId} request={one} group={group!} directory={directory} features={features} changed={() => void requests.again()} {...(canOpenPrivate(features) ? { open } : {})}
          {...(door.current ? { ask: (memberIds: string[]) => door.current?.ask(message.messageId, memberIds) } : {})} />)}
        {waiting.map(cardOf)}
      </>
    )
  }
  const unread = conversations?.reduce((sum, one) => sum + one.unread, 0) ?? 0
  const action = !!conversations?.length && (
    <IconButton label={`Private conversations${unread ? `, ${unread} unread` : ''}`} onClick={() => setListing(true)}><Lock size={20} />{unread > 0 && <span className="mg-dot" />}</IconButton>
  )
  const current = conversations?.find(one => one.conversationId === opened)
  // One that is open stays while the Group is asked what works here, and while its live watch is down: with it gone, words
  // meant for few would go on into the channel's box.
  const stays = canOpenPrivate(features) || !features.known || watchDown(directory, groupId)
  const screens = group && channel && (
    <>
      {profile.card}
      {listing && conversations && <PrivateListSheet conversations={conversations} group={group} named={!!confirmed} open={open} onClose={() => setListing(false)} />}
      {opened && stays && <PrivateScreen key={opened} directory={directory} features={features} group={group} channel={channel} conversationId={opened} writable={writable}
        about={current?.under ? held?.find(message => message.messageId === current.under) : undefined}
        conversation={current} listing={checking || list.loading || !!list.failed} bring={words => {
          if (!door.current?.bring(words)) return false
          setOpened(undefined)
          return true
        }} changed={() => void list.again()} onBack={() => { setOpened(undefined); void list.again() }} />}
    </>
  )
  const loose = (shown: ReadonlySet<string>) => cards.filter(card => card.state === 'open' && !shown.has(card.sentAs ?? card.messageId)).map(cardOf)
  return { privacy: useMemo(() => ({ ...privacy, loose }), [privacy, approvals.value]), door, holding, action, screens, cardOf: profile.cardOf, under: (children: ReactNode) => <UnderMessage.Provider value={under}><Branches.Provider value={branches}>{children}</Branches.Provider></UnderMessage.Provider> }
}
