import { useEffect, useRef, useState } from 'react'
import { ChevronRight, Lock } from '../components/icons'
import { Composer } from '../components/Composer'
import { Button, Notice } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { useSpeechComputerOffComputer, useSpeechOffComputer } from '../hooks/connection'
import { ChannelPage } from './ChannelPage'
import { isMessage, messageText, operationId, type ChannelInfo, type GroupInfo, type Message, type PrivateConversation } from './contract'
import { GroupMessages, senderName, UnderMessage } from './GroupMessages'
import { joinHistory } from './history'
import { mentionChoices } from './groupMentions'
import { settled, useRead, type Features } from './permissionCalls'
import { attempt, isGone, NotAvailable, SendingCard } from './PrivateBox'
import { sendingOf, type PrivateSending } from './privateStore'
import { ReadersLine, useReaders } from './Readers'
import { RequestLine } from './RequestLine'
import { ApprovalCard, useApprovals } from './ApprovalCards'
import type { Directory } from './useGroups'
import { codeOf } from './problems'

/** The private conversations of a channel this person can open. Of any other, nothing at all is known here. */
export function usePrivateList(directory: Directory, features: Features, groupId: string, channelId: string) {
  return useRead(directory, features.has('groups.private.list') ? JSON.stringify([groupId, channelId]) : undefined, async () => {
    const { conversations } = await directory.session.request('groups.private.list', { groupId, channelId })
    return conversations.filter(one => one.groupId === groupId && one.channelId === channelId)
  }, { keep: true, ready: settled(directory, groupId) })
}
/** Where requests stand, by the message that asked. */
export function useRequests(directory: Directory, features: Features, place: { groupId: string; channelId: string; conversationId?: string }) {
  return useRead(directory, features.has('groups.requests.list') ? JSON.stringify(place) : undefined,
    async () => (await directory.session.request('groups.requests.list', place)).requests.filter(one => one.conversationId === place.conversationId), { keep: true, ready: settled(directory, place.groupId) })
}

/** The row that opens a private conversation: under its message, or in the channel's list of them. */
export function PrivateRow({ conversation, group, open }: { conversation: PrivateConversation; group: GroupInfo; open(): void }) {
  const { last, unread, audience } = conversation
  return (
    <button type="button" className="mg-private-row" onClick={open}>
      <Lock size={14} aria-hidden />
      <span className="mg-private-row__words" dir="auto">
        <b>Private</b>{' '}{last ? `${senderName({ ...last, messageId: '', sequence: '' }, group)}: ${last.text}` : `${audience.readers.length} can read`}
      </span>
      {unread > 0 && <small aria-label={`${unread} unread`}>{unread}</small>}
      <ChevronRight size={14} aria-hidden />
    </button>
  )
}

export function PrivateListSheet({ conversations, group, open, onClose }: { conversations: PrivateConversation[]; group: GroupInfo; open(id: string): void; onClose(): void }) {
  return (
    <Sheet open title="Private conversations" onClose={onClose}>
      <div className="mg-sheet mg-stack">
        <p>Only the people named in each one can see it.</p>
        <div className="mg-card">{conversations.map(one => <PrivateRow key={one.conversationId} conversation={one} group={group} open={() => open(one.conversationId)} />)}</div>
      </div>
    </Sheet>
  )
}

/** A private conversation: its readers on top, its own messages and box. */
export function PrivateScreen({ directory, features, group, channel, conversation, listing, conversationId, writable, onBack }: {
  directory: Directory
  features: Features
  group: GroupInfo
  channel: ChannelInfo
  /** As last listed. Missing: it is not there for this person (any more), or not read yet (`listing`). */
  conversation?: PrivateConversation
  listing: boolean
  conversationId: string
  writable: boolean
  onBack(): void
}) {
  const { groupId } = group, { channelId } = channel
  const { request } = directory.session
  const slot = `${groupId}/${channelId}/private/${conversationId}`
  const place = { groupId, channelId, conversationId }
  const ready = settled(directory, groupId)
  const read = useRead(directory, features.has('groups.private.open') ? slot : undefined, async () => {
    const page = await request('groups.private.open', { groupId, conversationId })
    if (!Array.isArray(page.messages) || !page.messages.every(isMessage)) throw { code: 'cannot_check' }
    return page
  }, { keep: true, ready })
  const [older, setOlder] = useState<Message[]>([])
  const [reading, setReading] = useState(false)
  const [oldFailed, setOldFailed] = useState(false)
  const gone = isGone(read.failed) || (!listing && !conversation && ready)
  useEffect(() => { if (gone) setOlder([]) }, [gone])
  const page = gone ? undefined : read.value
  const history = page && (joinHistory(older, page) ?? page)
  const messages = history?.messages ?? []
  const readers = useReaders(directory, features, gone ? undefined : place, group.myMemberId)
  const requests = useRequests(directory, features, place)
  const approvals = useApprovals(directory, features, groupId)
  const cards = approvals.value?.cards.filter(card => card.conversationId === conversationId && card.groupId === groupId) ?? []
  const audience = readers?.audience
  const [text, setText] = useState('')
  const [prefill, setPrefill] = useState<{ text: string; key: number; asWords: true }>()
  const [said, setSaid] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const end = messages.at(-1)?.messageId
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight }, [end])
  const speech = useSpeechOffComputer()
  const speechComputer = useSpeechComputerOffComputer()

  async function more() {
    const before = messages[0]?.sequence
    if (!before || reading) return
    setReading(true)
    setOldFailed(false)
    try {
      const got = await request('groups.private.history', { groupId, conversationId, before })
      if (got.messages.every(isMessage)) setOlder(known => joinHistory(got.messages, { head: before, messages: known.length ? known : messages })?.messages ?? known)
    } catch (reason) {
      if (isGone(codeOf(reason))) void read.again()
      else setOldFailed(true)
    } finally {
      setReading(false)
    }
  }
  async function send(next: PrivateSending) {
    const { clientMessageId, text, mentions, audienceVersion } = next.input
    if (await attempt(slot, next, () => request('groups.private.send', { groupId, conversationId, clientMessageId, text, mentions, audienceVersion }))) void read.again()
  }
  const again = (old: PrivateSending) => {
    if (old.state !== 'changed') return void send(old)
    if (audience) void send({ ...old, readers: audience.readers, input: { ...old.input, clientMessageId: old.tried ? old.input.clientMessageId : operationId(), audienceVersion: audience.version } })
  }
  const first = messages[0]?.sequence
  const since = conversation?.readsFrom
  return (
    <ChannelPage title="Private conversation" subtitle={`#${channel.name}`} onBack={onBack}>
      <div className="mg-sheet mg-chat">
        {!gone && readers && <ReadersLine shown={readers} place={group.name} isPrivate />}
        <div className="mg-chat__timeline" ref={box}>
          {gone ? <NotAvailable /> : (
            <>
              {read.failed && <><Notice>Could not load messages.</Notice><Button onClick={() => void read.again()}>Reload messages</Button></>}
              {since && <p className="mg-since">{since.reason === 'added' ? 'You were added here. You read what came after that.' : 'You own the Group now. You read what came after that.'}</p>}
              {first && /^[1-9]\d*$/.test(first) && BigInt(first) > 1n && !since && features.has('groups.private.history')
                && <Button variant="ghost" busy={reading} onClick={() => void more()}>{oldFailed ? 'Try again' : 'Earlier messages'}</Button>}
              {!page && !read.failed && <p role="status">Loading messages…</p>}
              {page && (
                <UnderMessage.Provider value={message => {
                  const asked = requests.value?.filter(one => one.messageId === message.messageId) ?? []
                  const waiting = cards.filter(card => (card.sentAs ?? card.messageId) === message.messageId)
                  if (!asked.length && !waiting.length) return undefined
                  return (
                    <>
                      {asked.map(one => <RequestLine key={one.requestId} request={one} group={group} directory={directory} changed={() => void requests.again()} open={() => {}} />)}
                      {waiting.map(card => <ApprovalCard key={card.approvalId} card={card} group={group} directory={directory} features={features} changed={() => { void approvals.again(); void read.again() }} />)}
                    </>
                  )
                }}>
                  <GroupMessages messages={messages} people={group} />
                </UnderMessage.Provider>
              )}
            </>
          )}
        </div>
        {!gone && (
          <div className="mg-chat__dock">
            <div className="mg-chat__notices">
              <SendingCard slot={slot} now={audience} again={again} disabled={!writable || !audience}
                {...(text ? {} : { keep: ({ input }: PrivateSending) => setPrefill({ text: input.text, key: Date.now(), asWords: true }) })} />
              {said && <Notice tone="info">{said}</Notice>}
            </div>
            <Composer active={false} sendable={writable} placeholder="Message privately" initialText="" onTextChange={next => { setText(next); setSaid('') }}
              {...(prefill ? { prefill } : {})} speech={speech} {...(speechComputer ? { dictationComputer: speechComputer } : {})}
              taggableBots={mentionChoices(group, { botIds: audience?.bots.map(bot => bot.botId) ?? [] })} botPicks={{ onChange: () => {} }}
              onSend={(typed, { mentions = [] }) => {
                if (!messageText(typed)) return false
                const words = sendingOf(slot) ? 'Send or remove the message above first.' : !audience ? 'Can’t check who may read this right now. What you wrote is saved.' : ''
                if (words) { setTimeout(() => setSaid(words)); return false }
                void send({ state: 'sending', readers: audience!.readers, input: { clientMessageId: operationId(), text: typed, mentions, audienceVersion: audience!.version, botIds: [], memberIds: [] } })
                return true
              }}
              onStop={() => {}} oneRow />
          </div>
        )}
      </div>
    </ChannelPage>
  )
}
