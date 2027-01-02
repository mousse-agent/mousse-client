import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, Lock, UserPlus } from '../components/icons'
import { Composer } from '../components/Composer'
import { Button, IconButton, Notice } from '../components/primitives'
import { HeldMessageActions, MessageSelectionContext, useMessageSelection } from '../components/MessageSelection'
import type { BotToken } from '../lib/composerText'
import { groupKeyChat } from '../lib/keyHint'
import { AddPeopleSheet } from './AddPeopleSheet'
import { replyQuote } from './replyQuote'
import { draftBody, draftPicks, dropDraft, takeDraft, useLockedDraft } from './privateDraftSync'
import { Sheet } from '../components/Sheet'
import { useSpeechComputerOffComputer, useSpeechOffComputer } from '../hooks/connection'
import { ChannelPage } from './ChannelPage'
import { GroupMessageText } from './GroupMessageText'
import { groupLine } from './groupWords'
import { isMessage, messageText, operationId, type ChannelInfo, type GroupAudience, type GroupInfo, type Message, type PrivateConversation } from './contract'
import { Branches, GroupMessages, messageWords, senderName, UnderMessage } from './GroupMessages'
import { joinHistory } from './history'
import { draftNames, useBoxNames } from './groupMentions'
import { settled, useRead, type Features } from './permissionCalls'
import { attempt, BringSheet, isGone, NotAvailable, OtherDrafts, SendingCard } from './PrivateBox'
import { sendingOf, written, type PrivateSending } from './privateStore'
import { ReadersLine, useReaders } from './Readers'
import { RequestLine } from './RequestLine'
import { Faces } from './ReplyBranch'
import { others, othersWords } from './audience'
import { ApprovalCard, useApprovals } from './ApprovalCards'
import type { Directory } from './useGroups'
import { codeOf } from './problems'

/** Without it no way into a private conversation shows: it would lead nowhere. */
export const canOpenPrivate = (features: Features) => features.has('groups.private.open')
/** The build can, but the Group's live watch is down: nobody can say now who may read what is private there. */
export const watchDown = (directory: Directory, groupId: string) => directory.session.listsPrivate?.(groupId) === false
/** The private conversations of a channel this person can open. Of any other, nothing at all is known here. */
export function usePrivateList(directory: Directory, features: Features, groupId: string, channelId: string) {
  return useRead(directory, canOpenPrivate(features) && features.has('groups.private.list') ? JSON.stringify([groupId, channelId]) : undefined, async () => {
    const { conversations } = await directory.session.request('groups.private.list', { groupId, channelId })
    return conversations.filter(one => one.groupId === groupId && one.channelId === channelId)
  }, { keep: true, ready: settled(directory, groupId) })
}
/** Where requests stand, by the message that asked. */
export function useRequests(directory: Directory, features: Features, place: { groupId: string; channelId: string; conversationId?: string }) {
  return useRead(directory, features.has('groups.requests.list') ? JSON.stringify(place) : undefined,
    async () => (await directory.session.request('groups.requests.list', place)).requests.filter(one => one.conversationId === place.conversationId), { keep: true, ready: settled(directory, place.groupId) })
}

/** The row that opens a private conversation, by who is in it. `named`: who that is was just confirmed. */
function PrivateRow({ conversation: { last, unread, audience }, group, named, open }: { conversation: PrivateConversation; group: GroupInfo; named: boolean; open(): void }) {
  const people = named ? others(audience, group.myMemberId) : []
  return (
    <button type="button" className="mg-private-row" onClick={open}>
      {people.length ? <Faces of={people.slice(0, 3)} group={group} /> : <Lock size={14} aria-hidden />}
      <span className="mg-private-row__words">
        <span dir="auto">{othersWords(people, 4) || 'Private conversation'}</span>
        {/* The phone's own client says who wrote last, not what. */}
        {last?.text && <small dir="auto">{senderName({ ...last, messageId: '', sequence: '' }, group)}: {groupLine(last.text)}</small>}
      </span>
      {unread > 0 && <small aria-label={`${unread} unread`}>{unread}</small>}
      <ChevronRight size={14} aria-hidden />
    </button>
  )
}

export function PrivateListSheet({ conversations, group, named, open, onClose }: { conversations: PrivateConversation[]; group: GroupInfo; named: boolean; open(id: string): void; onClose(): void }) {
  return (
    <Sheet open title="Private conversations" onClose={onClose}>
      <div className="mg-sheet mg-stack">
        <p>Only the people named in each one can see it.</p>
        <div className="mg-card">{conversations.map(one => <PrivateRow key={one.conversationId} conversation={one} group={group} named={named} open={() => open(one.conversationId)} />)}</div>
      </div>
    </Sheet>
  )
}

/** A private conversation: its readers on top, its own messages and box. */
export function PrivateScreen({ directory, features, group, channel, conversation, about, listing, conversationId, writable, bring, changed, onBack }: {
  directory: Directory
  features: Features
  group: GroupInfo
  channel: ChannelInfo
  /** As last listed. Missing: it is not there for this person (any more), or not read yet (`listing`). */
  conversation?: PrivateConversation
  /** The message in the channel it is about, when that is read. */
  about?: Message
  listing: boolean
  conversationId: string
  writable: boolean
  /** Puts words in the channel's box, for everybody there. False when that box is taken. */
  bring(words: string): boolean
  /** The readers changed: the list says who they are now. */
  changed(): void
  onBack(): void
}) {
  const { groupId } = group, { channelId } = channel
  const { request } = directory.session
  const slot = `${groupId}/${channelId}/private/${conversationId}`
  const place = { groupId, channelId, conversationId }
  const ready = settled(directory, groupId)
  const read = useRead(directory, canOpenPrivate(features) ? slot : undefined, async () => {
    const page = await request('groups.private.open', { groupId, conversationId })
    if (!Array.isArray(page.messages) || !page.messages.every(isMessage)) throw { code: 'cannot_check' }
    return page
  }, { keep: true, ready })
  const [older, setOlder] = useState<Message[]>([])
  const [reading, setReading] = useState(false)
  const [oldFailed, setOldFailed] = useState(false)
  // Not before the Group said what works here: until then it is not known to be gone.
  const gone = isGone(read.failed) || (!listing && !conversation && ready && features.known)
  const unsure = gone && !canOpenPrivate(features) && watchDown(directory, groupId)
  useEffect(() => { setOlder(known => (known.length ? [] : known)) }, [gone, directory.accessHeard])
  const page = gone ? undefined : read.value
  const history = page && (joinHistory(older, page) ?? page)
  const messages = history?.messages ?? []
  const readers = useReaders(directory, features, gone ? undefined : place, group.myMemberId)
  const requests = useRequests(directory, features, place)
  const approvals = useApprovals(directory, features, groupId)
  const cards = approvals.value?.cards.filter(card => card.conversationId === conversationId && card.groupId === groupId) ?? []
  const audience = readers?.audience
  const [text, setTextState] = useState(() => written.get(slot)?.text ?? '')
  const [, repicked] = useState(0)
  const [box, setBox] = useState(0)
  const keyHint = useMemo(() => ({ chat: groupKeyChat(slot, true), shared: true }), [slot])
  const setText = (next: string) => {
    written.set(slot, { text: next, picks: written.get(slot)?.picks ?? [] })
    setTextState(next)
  }
  /** Other words in the box than it had: a new box takes them, with the bots they name. */
  const fill = (text: string, picks: BotToken[]) => {
    written.set(slot, { text, picks })
    setTextState(text)
    setBox(n => n + 1)
  }
  const [bringing, setBringing] = useState<string>()
  /** Open for these readers. */
  const [adding, setAdding] = useState<GroupAudience>()
  const [said, setSaid] = useState('')
  const timeline = useRef<HTMLDivElement>(null)
  const end = messages.at(-1)?.messageId
  useEffect(() => { if (timeline.current) timeline.current.scrollTop = timeline.current.scrollHeight }, [end])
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
    if (!await attempt(slot, next, () => request('groups.private.send', { groupId, conversationId, clientMessageId, text, mentions, audienceVersion }))) return
    void dropDraft(directory.session, { groupId, channelId }, slot, next.draftId)
    void read.again()
  }
  const again = (old: PrivateSending) => {
    if (old.state !== 'changed') return void send(old)
    if (audience) void send({ ...old, audience, input: { ...old.input, clientMessageId: old.tried ? old.input.clientMessageId : operationId(), audienceVersion: audience.version } })
  }
  const botIds = audience?.bots.map(bot => bot.botId) ?? [], here = { ...group, bots: group.bots.filter(bot => botIds.includes(bot.botId)) }
  const names = useBoxNames(group, { botIds }, 'bots', messages)
  const draft = useLockedDraft({
    directory, features, groupId, channelId, conversationId, slot, empty: !text,
    body: gone ? null : draftBody({ text, mentions: draftNames(text, written.get(slot)?.picks, group).mentions, conversationId }),
    take: body => fill(body?.text ?? '', body ? draftPicks(body.text, body.mentions, here) : []),
  })
  // A long press selects, as in the channel. Bringing words there is a choice of its own, with who will read them.
  const eligible = useMemo(() => new Set(messages.map(message => message.messageId)), [messages])
  const selection = useMessageSelection(slot, eligible)
  const context = useMemo(() => ({ selection, eligible }), [selection, eligible])
  const picked = messages.filter(message => selection.ids.has(message.messageId)).map(message => ({ id: message.messageId, text: message.text }))
  const quoteOf = (ids: readonly string[]) => messages.filter(message => ids.includes(message.messageId)).map(message => replyQuote(senderName(message, group), messageWords(message))).join('')
  const first = messages[0]?.sequence
  const since = conversation?.readsFrom
  return (
    <ChannelPage title="Private conversation" subtitle={`#${channel.name}`} onBack={onBack}
      actions={!gone && audience && features.has('groups.private.people') && <IconButton label="Add people" onClick={() => setAdding(audience)}><UserPlus size={20} /></IconButton>}>
      <MessageSelectionContext.Provider value={context}>
      <div className="mg-sheet mg-chat">
        {!gone && readers && <ReadersLine shown={readers} place={group.name} isPrivate />}
        <div className="mg-chat__timeline" ref={timeline}>
          {unsure ? <Notice tone="info">Can’t check who may read this right now.{(text || sendingOf(slot)) && ' What you wrote is saved.'}</Notice> : gone ? <NotAvailable /> : (
            <>
              {about && <blockquote className="mg-about" dir="auto"><b>{senderName(about, group)}</b><GroupMessageText text={messageWords(about)} by="bot" messageId={about.messageId} /></blockquote>}
              {read.failed && <><Notice>Could not load messages.</Notice><Button onClick={() => void read.again()}>Reload messages</Button></>}
              {since && <p className="mg-since">{since.reason === 'added' ? 'You were added here. You read what came after that.' : 'You own the Group now. Earlier private messages aren’t shown to you.'}</p>}
              {first && /^[1-9]\d*$/.test(first) && BigInt(first) > 1n && !since && features.has('groups.private.history')
                && <Button variant="ghost" busy={reading} onClick={() => void more()}>{oldFailed ? 'Try again' : 'Earlier messages'}</Button>}
              {!page && !read.failed && <p role="status">Loading messages…</p>}
              {page && (
                <Branches.Provider value={undefined}><UnderMessage.Provider value={message => {
                  const asked = requests.value?.filter(one => one.messageId === message.messageId) ?? []
                  const waiting = cards.filter(card => (card.sentAs ?? card.messageId) === message.messageId)
                  if (!asked.length && !waiting.length) return undefined
                  return (
                    <>
                      {asked.map(one => <RequestLine key={one.requestId} request={one} group={group} directory={directory} features={features} changed={() => void requests.again()} />)}
                      {waiting.map(card => <ApprovalCard key={card.approvalId} card={card} group={group} directory={directory} features={features} changed={() => { void approvals.again(); void read.again() }} />)}
                    </>
                  )
                }}>
                  <GroupMessages messages={messages} people={group} />
                </UnderMessage.Provider></Branches.Provider>
              )}
            </>
          )}
        </div>
        {!gone && (
          <div className="mg-chat__dock">
            <div className="mg-chat__notices">
              <SendingCard slot={slot} now={audience} again={again} drop={({ draftId }) => void dropDraft(directory.session, { groupId, channelId }, slot, draftId)} disabled={!writable || !audience}
                {...(text ? {} : { keep: ({ input }: PrivateSending) => fill(input.text, draftPicks(input.text, input.mentions, here)) })} />
              <OtherDrafts drafts={draft.others} empty={!text} open={draft.open} remove={one => void draft.remove(one)} />
              {said && <Notice tone="info">{said}</Notice>}
            </div>
            {features.has('groups.private.send') && <Composer key={box} active={false} sendable={writable} placeholder="Message privately" initialText={text} onTextChange={next => { setText(next); setSaid('') }}
              speech={speech} {...(speechComputer ? { dictationComputer: speechComputer } : {})}
              names={names} botPicks={{ initial: written.get(slot)?.picks, onChange: picks => { written.set(slot, { text: written.get(slot)?.text ?? '', picks }); repicked(n => n + 1) } }}
              onSend={(typed, { mentions = [] }) => {
                if (!messageText(typed)) return false
                const words = sendingOf(slot) ? 'Send or remove the message above first.' : !audience ? 'Can’t check who may read this right now. What you wrote is saved.' : ''
                if (words) { setTimeout(() => setSaid(words)); return false }
                const draftId = takeDraft(slot)
                void send({ state: 'sending', audience: audience!, ...(draftId ? { draftId } : {}), input: { clientMessageId: operationId(), text: typed, mentions, audienceVersion: audience!.version, botIds: [], memberIds: [] } })
                return true
              }}
              onStop={() => {}} keyHint={keyHint} oneRow />}
          </div>
        )}
      </div>
      <HeldMessageActions within={timeline} selection={selection} picked={picked} {...(gone ? {} : { onBring: (ids: string[]) => setBringing(quoteOf(ids)) })} />
      </MessageSelectionContext.Provider>
      {page && bringing !== undefined && <BringSheet text={bringing.trimEnd()} place={`#${channel.name}`} onClose={() => setBringing(undefined)} bring={() => {
        setBringing(undefined)
        if (!bring(bringing)) setSaid(`Your message box in #${channel.name} holds something private. Send or remove that first.`)
      }} />}
      {adding && !gone && <AddPeopleSheet directory={directory} features={features} group={group} channel={channel} conversationId={conversationId} before={adding} audience={audience} onClose={() => setAdding(undefined)} done={() => { setAdding(undefined); void read.again(); changed() }} />}
    </ChannelPage>
  )
}
