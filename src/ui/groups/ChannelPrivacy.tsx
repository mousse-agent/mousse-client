import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Lock } from '../components/icons'
import { IconButton } from '../components/primitives'
import type { ChannelInfo, GroupInfo, Message } from './contract'
import { UnderMessage } from './GroupMessages'
import type { Features } from './permissionCalls'
import type { Privacy } from './PrivateBox'
import { PrivateListSheet, PrivateRow, PrivateScreen, usePrivateList, useRequests } from './PrivateScreen'
import { RequestLine } from './RequestLine'
import { ApprovalCard, useApprovals } from './ApprovalCards'
import type { Directory } from './useGroups'

/** What the channel's chat does for the screens over it. `bring` answers whether its box took the words. */
export type ChatDoor = { current?: { ask(messageId: string, memberIds?: string[]): void; bring(words: string): boolean } }

/**
 * What a channel shows of private conversations and requests: only those the Group gave this person. Of any other there
 * is no row, no count and no gap.
 */
export function useChannelPrivacy({ directory, features, group, channel, writable, first }: {
  directory: Directory; features: Features; group?: GroupInfo; channel?: ChannelInfo; writable: boolean
  /** The private conversation to open at once, for something that waits in it. */
  first?: string
}) {
  const groupId = group?.groupId ?? '', channelId = channel?.channelId ?? ''
  const [opened, setOpened] = useState<string>()
  const [listing, setListing] = useState(false)
  // One just started or answered may not be listed yet: that is no word that it is gone.
  const [checking, setChecking] = useState(false)
  const door = useRef<ChatDoor['current']>()
  const list = usePrivateList(directory, features, groupId, channelId)
  const requests = useRequests(directory, features, { groupId, channelId })
  const conversations = list.value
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
    if (!first || came.current || !group || !features.has('groups.private.open')) return
    came.current = true
    open(first)
  }, [first, group, features, open])
  const outer = useContext(UnderMessage)
  function under(message: Message): ReactNode {
    const mine = conversations?.filter(one => one.under === message.messageId) ?? []
    const asked = requests.value?.filter(one => one.messageId === message.messageId) ?? []
    const more = outer?.(message)
    const waiting = cards.filter(card => (card.sentAs ?? card.messageId) === message.messageId)
    if (!mine.length && !asked.length && !waiting.length) return more
    return (
      <>
        {more}
        {asked.map(one => <RequestLine key={one.requestId} request={one} group={group!} directory={directory} features={features} changed={() => void requests.again()} open={open}
          {...(door.current ? { ask: (memberIds: string[]) => door.current?.ask(message.messageId, memberIds) } : {})} />)}
        {waiting.map(cardOf)}
        {mine.map(one => <PrivateRow key={one.conversationId} conversation={one} group={group!} open={() => open(one.conversationId)} />)}
      </>
    )
  }
  const unread = conversations?.reduce((sum, one) => sum + one.unread, 0) ?? 0
  const action = !!conversations?.length && (
    <IconButton label={`Private conversations${unread ? `, ${unread} unread` : ''}`} onClick={() => setListing(true)}><Lock size={20} />{unread > 0 && <span className="mg-dot" />}</IconButton>
  )
  const screens = group && channel && (
    <>
      {listing && conversations && <PrivateListSheet conversations={conversations} group={group} open={open} onClose={() => setListing(false)} />}
      {opened && <PrivateScreen key={opened} directory={directory} features={features} group={group} channel={channel} conversationId={opened} writable={writable}
        conversation={conversations?.find(one => one.conversationId === opened)} listing={checking || list.loading || !!list.failed} bring={words => {
          if (!door.current?.bring(words)) return false
          setOpened(undefined)
          return true
        }} changed={() => void list.again()} onBack={() => { setOpened(undefined); void list.again() }} />}
    </>
  )
  const loose = (shown: ReadonlySet<string>) => cards.filter(card => card.state === 'open' && !shown.has(card.sentAs ?? card.messageId)).map(cardOf)
  return { privacy: useMemo(() => ({ ...privacy, loose }), [privacy, approvals.value]), door, action, screens, under: (children: ReactNode) => <UnderMessage.Provider value={under}>{children}</UnderMessage.Provider> }
}
