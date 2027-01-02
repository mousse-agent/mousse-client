import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { Button, LoadingEarlier, Notice } from '../components/primitives'
import { Composer, type SendExtras, type SendResult } from '../components/Composer'
import { useSpeechComputerOffComputer, useSpeechOffComputer } from '../hooks/connection'
import { flushSync } from 'react-dom'
import { boxesOf, draftOf, draftSlots, fillBox, forgetDrafts, picks, useBoxText } from './boxDrafts'
import { createChannelHistory, listState, type ChannelHistory, type ChannelState } from './channelHistory'
import { isMessagesEvent, messageText, operationId, type ChannelInfo, type ChannelMessage, type GroupInfo, type Message, type Request, type Send } from './contract'
import { ChannelPage } from './ChannelPage'
import { isInList, listOf, MAIN_LIST } from './groupCopy'
import { Branches, GroupMessages, isOwn, isTransferControl, messageWords, senderName, type Outgoing } from './GroupMessages'
import { channelBots, draftNames, MAX_MENTIONS, namesOf, useBoxNames } from './groupMentions'
import { groupLine } from './groupWords'
import { replyQuote } from './replyQuote'
import { AlsoInChannel, countReplies, firstNew, NewReplies, ParentStrip, RepliesLine, replyLabel, ReplyTo, RowLine, type RepliesAt } from './Replies'
import type { ChatDoor } from './ChannelPrivacy'
import { forgetUnsettled } from './permissionCalls'
import { forgetPrivate, OtherDrafts, usePrivateBox, type Privacy } from './PrivateBox'
import { useBotsToAdd } from './useBotsToAdd'
import { draftBody, draftPicks, forgetDraftSync, useLockedDraft } from './privateDraftSync'
import { lockOf, setLock } from './privateStore'
import { groupQuestionsOf } from './GroupQuestionCard'
import { Check, Pencil, Trash2, Undo2 } from '../components/icons'
import { JumpToLatest } from '../components/JumpToLatest'
import { HeldMessageActions, MessageSelectionContext, useMessageSelection, type HeldAction, type SelectedMessage } from '../components/MessageSelection'
import { readAloud as playback, ReadAloudBar, SpeechProvider } from '../speech/readAloud'
import { SelectionActions } from '../components/SelectionReplyButton'
import { needsUpdate, whyFailed } from './problems'
import { dropFiles, filesAlone, filesOf, shareFiles } from './groupFiles'
import { createGroupOutbox, type Delivered } from './groupOutbox'
import { closeUnsent, dropUnsent, saveUnsent } from './unsentStore'
import { addFiles, boxFiles, dropUploads, linkOf, linkUploads, mayGoOn, repliesBox, subscribeUploads, takeFiles } from './groupUploads'
import { BoxFiles, type RowFiles } from './MessageFiles'
import { useAnswers, type RowAnswers } from './ChosenAnswer'
import { withChanges, type GroupEdit } from './groupChanges'
import { LostEdit, MessageEditor, useKeyboardBack } from './MessageEditor'
import { changes, changesNow, chooseAnswer, editingIn, forgetChanges, joinChanges, lostEdits, loseChanges, removeMessage, startEdit, subscribeChanges, wasRemovedHere, writeAgain, writeNew, type Missed, type Place } from './messageChanges'
import { useChannelReactions, type RowReactions } from './MessageReactions'
import type { Directory } from './useGroups'
import { useKeptPlace } from './useKeptPlace'
import { deviceNetworkSignals } from '../../connection/networkSignals'
import { groupKeyChat } from '../lib/keyHint'
import { bringInView, lightUp } from '../lib/lightUp'
import { showToast } from '../toast/toastStore'
import { chatKey, forgetSavedChannel, groupsScopeOf, onSavedChannelGone, toldGroupAnswered } from '../../connection/groupsCache'

export { replyQuote }
const noop = () => {}
function loose(cards: NonNullable<Privacy['loose']>, messages: readonly Message[]) {
  const waiting = cards(new Set(messages.map(message => message.messageId)))
  return waiting.length > 0 && <div className="mg-loose">{waiting}</div>
}
// What was written here and is not in its channel yet. Module scope keeps it, and its client message IDs, across sheet
// remounts, so it goes on with no chat open and never arrives twice.
export const outbox = createGroupOutbox({
  link: linkOf,
  allowed: slot => !lost.has(slot),
  changed(slot, delivered) {
    if (delivered && !hasChat(slot)) takenUnseen.set(slot, [...takenUnseen.get(slot) ?? [], delivered])
    for (const listener of [...sendListeners]) listener(slot, delivered)
  },
  failed(slot, maybe) {
    if (!hasChat(slot)) showToast({ key: 'group-not-sent', message: `A Group message ${maybe ? 'may not have been' : 'was not'} sent`, detail: 'Open its channel to try again.' })
  },
  refused(slot) {
    const [groupId, channelId] = slot.split('/') as [string, string], request = linkOf(slot)?.request
    // As a read refused now: what was saved of the channel goes, and no read on its way brings the history back.
    loseChannelAfter(groupId, channelId, channelRead(groupId, channelId))
    forgetSavedChannel(request && groupsScopeOf(request), groupId, channelId)
  },
  doubted: slot => readAnew(slot),
  save: saveUnsent,
  drop: dropUnsent,
  signals: deviceNetworkSignals,
})
const openChats = new Set<{ slot: string }>()
/** Taken with no chat of the channel open: its next one shows them until the channel's page has them. */
const takenUnseen = new Map<string, Delivered[]>()
// Open chats are told of every change, also how a send ended that began in a chat closed since. `delivered`: it arrived.
const sendListeners = new Set<(slot: string, delivered?: Delivered) => void>()
export function onSend(listener: (slot: string, delivered?: Delivered) => void) {
  sendListeners.add(listener)
  return () => { sendListeners.delete(listener) }
}
/** Whether a chat of the channel is open: it says itself when the channel can be written to. */
export const hasChat = (slot: string) => [...openChats].some(chat => chat.slot === slot)
export const mayPost = (group: GroupInfo, channel: ChannelInfo) => !channel.adminsOnly || group.role !== 'member'
/**
 * Its Group's server was asked, and this is how the channel stands: what waits for that goes. Not by itself where only
 * admins write now, nor what this person wrote as another member, before they left and came back, nor for a bot that is no
 * longer there and would hear nothing.
 */
export function goOnAs(slot: string, request: Request, group: GroupInfo, channel: ChannelInfo) {
  const may = mayPost(group, channel), here = new Set(channelBots(group, channel).map(bot => bot.botId))
  outbox.hold(slot, ({ from, input }) => !may || from.memberId !== group.myMemberId || input.mentions.some(id => !here.has(id)))
  if (linkUploads(slot, request, may)) outbox.wake()
  changes.link(slot, request)
}
/** Nobody can say now whether the channel's server may be asked. */
export function waitFor(slot: string, request: Request) {
  linkUploads(slot, request, false)
  changes.unlink(slot)
}
// Channels this person may no longer read. What they wrote there stays, for them to copy or remove; nothing else does.
const lost = new Set<string>()
const slotOf = (groupId: string, channelId: string) => groupId + '/' + channelId
// Open chats are told at once when their channel is lost, or allowed again, wherever that came from.
const lostListeners = new Set<(slot: string, lostNow: boolean) => void>()
/** Nothing of these channels shows any more, nor goes up to them. */
function letGoOf(gone?: (slot: string) => boolean) {
  for (const slot of [...takenUnseen.keys()]) if (!gone || gone(slot)) takenUnseen.delete(slot)
  dropFiles(gone)
  dropUploads(gone)
}
function markLost(slot: string) {
  lost.add(slot)
  letGoOf(one => one === slot)
  outbox.refuse(slot)
  loseChanges(slot)
  for (const listener of [...lostListeners]) listener(slot, true)
}
/** Open chats of the channel read it anew, whichever chat of it heard why. */
function readAnew(slot: string) {
  for (const listener of [...lostListeners]) listener(slot, false)
}
// Reads of channels in order, by any screen, numbered across sign-ins so a late answer from before one never counts.
// Each channel keeps the newest read that answered or was refused: an older one changes nothing.
let readCount = 0
// Reads begun before the last sign-out or change of person are of no one now.
let readFloor = 0
const answered = new Map<string, number>()
/** A read of a channel begins; its number orders it against every other. */
export function channelRead(_groupId: string, _channelId: string) {
  return ++readCount
}
/** Whether a read is newer than any that answered or was refused for the channel, and of this sign-in. */
function newest(slot: string, read: number) {
  return read > readFloor && read >= (answered.get(slot) ?? 0)
}
/** A read of a channel answered: posting is back unless a newer read already answered or was refused. */
export function channelAnswered(groupId: string, channelId: string, read: number) {
  const slot = slotOf(groupId, channelId)
  if (!newest(slot, read)) return false
  answered.set(slot, read)
  if (lost.delete(slot)) readAnew(slot)
  return true
}
/**
 * A read of a channel was refused: the channel is lost, unless a newer read already answered or was refused. A newer read
 * that has only begun, or failed, proves nothing: the refusal holds until a newer answer allows the channel again.
 */
export function loseChannelAfter(groupId: string, channelId: string, read: number) {
  const slot = slotOf(groupId, channelId)
  if (!newest(slot, read)) return false
  answered.set(slot, read)
  markLost(slot)
  return true
}
// Open chats end what they were doing for the person who signed out.
const signOutListeners = new Set<() => void>()
/** Whose all of this is, by their sign-in. */
let writer: string | undefined
/** A sign-in was checked: what anybody else wrote goes from memory. That of the same one stays, also for a new Groups screen. */
export function writtenBy(signIn: string) {
  if (writer !== signIn) forgetUnconfirmedSends()
  writer = signIn
}
/**
 * Forget every unconfirmed send and draft, on sign-out or another person signing in, and between tests. What the phone
 * keeps of the sends stays, for the next check that finds the same person (`restoreUnsent`).
 */
export function forgetUnconfirmedSends() {
  writer = undefined
  for (const listener of [...signOutListeners]) listener()
  closeUnsent()
  outbox.signOut()
  forgetDrafts()
  forgetChanges()
  forgetPrivate()
  forgetDraftSync()
  forgetUnsettled()
  letGoOf()
  lost.clear()
  answered.clear()
  readFloor = readCount
}
/**
 * Access to a channel, or to every channel of a Group, was refused. What the person wrote there is not thrown away:
 * it stays, to copy or remove, while posting there stops until a read shows the channel again.
 */
export function loseChannel(groupId: string, channelId?: string) {
  if (channelId) return markLost(slotOf(groupId, channelId))
  letGoOf(slot => slot.startsWith(groupId + '/'))
  for (const slot of new Set([...draftSlots(), ...outbox.slots(), ...changes.slots()])) if (slot.startsWith(groupId + '/')) markLost(slot)
}
/**
 * What the person wrote in a channel they may no longer read: the sends that have not gone, or their draft. `uncertain`:
 * how many of those may have gone. `draft`: words written after them, as the box empties when a message goes.
 */
export function keptText(groupId: string, channelId: string): { text: string; uncertain: number; draft?: string } | undefined {
  const slot = slotOf(groupId, channelId)
  if (!lost.has(slot)) return undefined
  const unsent = outbox.list(slot).filter(one => one.input.text)
  const draft = [...lostEdits(slot).map(one => one.input.text), ...boxesOf(slot).flatMap(box => draftOf(box) ?? [])].filter(Boolean).join('\n\n')
  if (unsent.length) return { text: unsent.map(one => one.input.text).join('\n\n'), uncertain: unsent.filter(one => one.out).length, ...(draft ? { draft } : {}) }
  return draft ? { text: draft, uncertain: 0 } : undefined
}
/** Whether the channel is refused for this sign-in, until a newer read allows it again. */
export function isLost(groupId: string, channelId: string) {
  return lost.has(slotOf(groupId, channelId))
}
/** Whether the person wrote something in a channel that is not sent yet: a draft, or a send that may not have gone. */
export function hasText(groupId: string, channelId: string) {
  const slot = slotOf(groupId, channelId)
  return boxesOf(slot).some(draftOf) || outbox.list(slot).some(one => one.input.text) || lostEdits(slot).length > 0
}
/** The person removed what they wrote in a channel they may no longer read. The channel stays refused. */
export function removeKept(groupId: string, channelId: string) {
  const slot = slotOf(groupId, channelId)
  setLock(slot)
  forgetDrafts(slot)
  forgetChanges(slot)
  outbox.forget(one => one === slot)
}

/** What the person wrote in a channel they may no longer read, with Copy and an explicit Remove. */
export function KeptText({ groupId, channelId, removed }: { groupId: string; channelId: string; removed?(): void }) {
  // Read anew each time it is shown: the channel may be marked lost after this first showed.
  const [gone, setGone] = useState(false)
  const kept = gone ? undefined : keptText(groupId, channelId)
  const [copied, setCopied] = useState(false)
  if (!kept) return <p className="mg-chat__composer">You can’t post here any more.</p>
  // Both, when words were written after a send: Remove lets go of what is shown, never of something hidden.
  const all = kept.draft ? `${kept.text}\n\n${kept.draft}` : kept.text
  return (
    <div className="mg-chat__composer mg-kept">
      <Notice>You can’t post here any more.</Notice>
      <textarea aria-label="What you wrote" value={kept.text} readOnly rows={2} />
      {kept.uncertain > 0 && <p>{kept.uncertain === 1 ? 'This message' : 'These messages'} may not have been sent.</p>}
      {kept.draft && <textarea aria-label="What you were writing" value={kept.draft} readOnly rows={2} />}
      <Button type="button" onClick={() => {
        void navigator.clipboard?.writeText(all).then(() => setCopied(true), () => setCopied(false))
      }}>{copied ? 'Copied' : 'Copy'}</Button>
      <Button type="button" variant="ghost" onClick={() => {
        removeKept(groupId, channelId)
        setGone(true)
        removed?.()
      }}>Remove</Button>
    </div>
  )
}

type ChatProps = {
  group: GroupInfo; channel: ChannelInfo; request: Request; /** The Group takes files, and this phone can send them. */ takesFiles?: boolean; hear?: Directory['hear']; placeholder?: string
  /** Told once it is clear from where the live updates of the channel go on, and with nothing when the chat closes. */
  watched?(place?: () => string): void
  /** Its server was asked, and what is written here may go now. */
  writable: boolean
  /** What is written here is taken, and goes once it may. */
  takes?: boolean
  /** Nothing answers now, and it is said already. */
  quiet?: boolean
  /** What was last heard of an update that is missing (a code): the channel is asked, and says whether it still is. */
  behind?: string
  /** Whether the Group takes messages over 16 KiB now (`Limits.longBody`). Asked at each send: a watch may say otherwise since. */
  longBody?(): boolean
  /** Whether the Group takes more than 32 mentions in a message now (`Limits.unbounded`). Asked at each send too. */
  unbounded?(): boolean
  /** Writing privately from this box, where the Group has it. */
  privacy?: Privacy
  /** Set by the chat: what the private screens over it ask of its box. */
  door?: ChatDoor
  /** Told which messages the chat has, each time that changes: undefined when nothing of them may show. */
  holding?(messages: readonly Message[] | undefined): void
}
/** What the channel's own list and the replies to a message share. */
type Chat = Pick<ChatProps, 'group' | 'channel' | 'request' | 'longBody' | 'unbounded'> & Required<Pick<ChatProps, 'takesFiles' | 'writable' | 'takes' | 'quiet'>> & {
  slot: string
  /** What works in the Group. */
  from?: Pick<Privacy, 'directory' | 'features'>
  history: ChannelHistory
  state: ChannelState
  /** The last read was refused: no posting until a later read shows the channel again. */
  refused: boolean
  /** What was written here for a list and does not show in it yet. */
  outgoing(list: string): Outgoing[]
  writtenAs: ReadonlyMap<string, string>
  reactions: RowReactions
  answers: RowAnswers
  /** Opens the replies to a message, or closes them, so the box with this name is on screen. */
  toBox(box: string): void
  /** Why a message that names these bots reaches one of them no more. */
  goneBot(mentions: readonly string[]): string | undefined
  /** The replies to a message, or to the one it replies to itself, with the box ready. `words`: part of it, picked with Select text. */
  replyTo(message: Message, words?: string): void
}

/** A channel: its messages, and over them the replies to one. */
export function ChannelChat({ group, channel, request, takesFiles = false, hear, watched, writable, takes = writable, quiet = false, behind, privacy, door, holding, longBody, unbounded, placeholder = `Message #${channel.name}` }: ChatProps) {
  const { groupId } = group, { channelId } = channel
  const slot = slotOf(groupId, channelId)
  const latest = useRef({ request, me: group.myMemberId })
  latest.current = { request, me: group.myMemberId }
  // Sent here and taken, until the channel's own copy shows them.
  const [sent, setSent] = useState<Delivered[]>(() => takenUnseen.get(slot) ?? [])
  // Which rows are messages written here. Not one drawn already as the channel's: it stays the row it is.
  const [writtenAs] = useState(() => new Map(sent.map(({ messageId, input }) => [messageId, input.clientMessageId])))
  const [history] = useState(() => createChannelHistory({
    groupId, channelId,
    me: () => latest.current.me,
    request: () => latest.current.request,
    unsure: () => outbox.unsure(slot),
    arrived: (id, message) => outbox.arrived(slot, id, message),
    written: id => writtenAs.has(id),
    lost: () => lost.has(slot),
    begins: () => channelRead(groupId, channelId),
    answered(read) {
      if (!channelAnswered(groupId, channelId, read) && lost.has(slot)) return false
      toldGroupAnswered(groupId)
      return true
    },
    refused(read, under) {
      forgetSavedChannel(groupsScopeOf(latest.current.request), groupId, channelId, under)
      return loseChannelAfter(groupId, channelId, read)
    },
  }))
  const read = useSyncExternalStore(history.subscribe, history.state)
  // What this person did to its messages shows before the server has it.
  const turn = useSyncExternalStore(useCallback(changed => subscribeChanges(() => { history.hold(); changed() }), [history]), changesNow)
  const state = useMemo((): ChannelState => (read.copy ? { ...read, copy: withChanges(read.copy, changes.list(slot), group.myMemberId) } : read), [read, turn, slot, group.myMemberId])
  const { copy } = state
  useEffect(() => {
    const signedOut = () => history.close()
    signOutListeners.add(signedOut)
    history.start(() => watched?.(history.place))
    return () => {
      signOutListeners.delete(signedOut)
      history.close()
      watched?.()
    }
  }, [history])
  useEffect(() => hear?.(groupId, channelId, event => {
    if (isMessagesEvent(event)) return history.heard(event)
    const from = event.channels?.find(one => one.channelId === channelId)
    if (from) history.covered(from)
  }), [hear, history, groupId, channelId])
  // A new list of Groups, as after a return to the app: what failed is read again, and what nobody keeps up to date.
  useEffect(() => history.refresh(), [history, request])
  useEffect(() => { if (behind) void history.open() }, [history, behind])
  useEffect(() => {
    const away = () => history.away(document.visibilityState !== 'visible')
    document.addEventListener('visibilitychange', away)
    return () => document.removeEventListener('visibilitychange', away)
  }, [history])
  // The last read was refused: no posting until a later read shows the channel again, whatever else was read before.
  const [refusedNow, setRefusedNow] = useState(() => lost.has(slot))
  // Why replies are not the answer that was chosen, for as long as the chat is open.
  const [missed, setMissed] = useState<ReadonlyMap<string, Missed>>(new Map())
  useEffect(() => joinChanges({
    slot, put: history.put, reread: () => void history.open(),
    missed(replyId, why) {
      history.hold()
      setMissed(before => new Map(before).set(replyId, why))
    },
  }), [slot, history])
  // What the channel does not have yet, also what an earlier chat of it sent.
  const unsent = useSyncExternalStore(onSend, () => outbox.list(slot))
  const silent = useSyncExternalStore(onSend, () => outbox.silent(slot))
  useEffect(() => {
    const chat = { slot }
    openChats.add(chat)
    takenUnseen.delete(slot)
    return () => { openChats.delete(chat) }
  }, [slot])
  // Lost from anywhere (a send refused in an earlier chat, another screen, the list): the history goes now, and no read
  // already on its way brings it back. What the person wrote stays, to copy or remove.
  useEffect(() => {
    const listener = (gone: string, lostNow: boolean) => {
      if (gone !== slot) return
      setRefusedNow(lost.has(slot))
      // Allowed again by a newer answer elsewhere: read the channel anew, as only a read of it shows its history.
      if (!lostNow) return void history.open()
      history.lose()
      setSent(list => list.filter(one => !one.copy))
    }
    lostListeners.add(listener)
    return () => { lostListeners.delete(listener) }
  }, [slot, history])
  // Saved messages on screen go once a refusal took this sign-in's saved copy away, also one heard by a screen opened
  // before this one. Messages the computer gave this chat stay its own to clear.
  useEffect(() => onSavedChannelGone((gone, channel) => {
    if (gone !== groupId || channel !== channelId || history.state().answers || !history.state().copy) return
    if (groupsScopeOf(request)?.peek(chatKey(groupId, channelId))) return
    history.lose()
    void history.open()
  }), [request, history, groupId, channelId])
  const reactions = useChannelReactions({ groupId, channelId, me: group.myMemberId, request, may: writable && !refusedNow, put: history.put, hold: history.hold })

  const canPost = mayPost(group, channel), confirmed = writable && !refusedNow
  const place = useRef({ group, channel })
  place.current = { group, channel }
  useEffect(() => {
    if (confirmed) goOnAs(slot, request, place.current.group, place.current.channel)
    else waitFor(slot, request)
  }, [slot, request, confirmed, canPost])
  const drawn = useRef(copy)
  drawn.current = copy
  useEffect(() => onSend((where, taken) => {
    if (where !== slot) return
    if (!taken) return history.settled()
    if (!drawn.current?.messages.has(taken.messageId)) writtenAs.set(taken.messageId, taken.input.clientMessageId)
    // At once, as `unsent` lets go of it: else its row would go for a moment, and slide in anew.
    flushSync(() => setSent(list => [...list, taken]))
    history.settled()
    if (!taken.copy && !history.live()) void history.open()
  }), [slot, history, writtenAs])
  // Until the copy of its list has come as far: then it shows in its place there, or it is gone.
  const waits = ({ messageId, sequence, input }: Delivered) => !copy || (!copy.messages.has(messageId) && BigInt(copy.lists.get(input.parentId ?? MAIN_LIST)?.to ?? copy.head) < BigInt(sequence))
  useEffect(() => setSent(list => (list.every(waits) ? list : list.filter(waits))), [copy, sent])
  const goneBot = (mentions: readonly string[]) => {
    const here = new Set(channelBots(group, channel).map(bot => bot.botId)), gone = mentions.find(id => !here.has(id))
    return gone && `${group.bots.find(bot => bot.botId === gone)?.name ?? 'A bot you mention'} is no longer in #${channel.name}`
  }
  const outgoing = (list: string): Outgoing[] => [
    ...sent.filter(one => waits(one) && isInList(one.input, list)).map(({ input, files, since, messageId, sequence }): Outgoing => ({ ...rowOf(input), messageId, files, since, state: 'sent', at: sequence })),
    ...unsent.filter(one => isInList(one.input, list)).map(({ input, files, since, state: sending, maybe, before }): Outgoing => ({
      ...rowOf(input), files, since, state: sending, maybe, at: before,
      waiting: sending === 'sending' && silent && !needsUpdate(listState(state).failed), why: sending === 'failed' ? goneBot(input.mentions) : undefined,
      ...(files && sending === 'sending' ? { stop: () => outbox.stop(slot, input.clientMessageId) } : {}),
    })),
  ]

  const [at, setAt] = useState<RepliesAt>()
  const close = useCallback(() => setAt(undefined), [])
  // What came to the channel under the replies is seen once they close.
  const covered = useRef(false)
  covered.current = !!at
  useEffect(() => at && (() => { void history.seen() }), [at, history])
  useEffect(() => { if (refusedNow) close() }, [refusedNow, close])
  const replyTo = useCallback((message: Message, words?: string) => {
    const { messageId, parentId } = message, write = words === undefined ? '' : replyQuote(senderName(message, group), words)
    setAt(parentId ? { messageId: parentId, reply: messageId, write } : { messageId, write })
  }, [group])
  const about = ({ messageId, parentId }: Message) => parentId && <ReplyTo parent={copy?.messages.get(parentId)} group={group} open={() => setAt({ messageId: parentId, reply: messageId })} />
  const repliesUnder = ({ messageId, parentId }: Message) => {
    if (parentId) return undefined
    const replies = copy?.messages.get(messageId)?.replies, mine = unsent.filter(one => one.input.parentId === messageId), failed = mine.filter(one => one.state === 'failed').length
    const taken = sent.filter(one => one.input.parentId === messageId && waits(one) && BigInt(one.sequence) > BigInt(replies?.lastSequence ?? '0')).length
    const sending = taken + mine.length - failed
    return (replies?.count ?? 0) + sending + failed > 0 ? <RepliesLine replies={replies} sending={sending} failed={failed} group={group} open={() => setAt({ messageId })} /> : undefined
  }

  const toBox = (box: string) => setAt(box === slot ? undefined : { messageId: box.slice(slot.length + 1), write: '' })
  // A message of the channel itself that is asked for.
  const [lead, setLead] = useState<{ reply: string }>()
  const answers = useAnswers({
    messages: copy?.messages, missed, me: group.myMemberId,
    ...(takes && !refusedNow ? { choose: (question, reply) => {
      setMissed(before => new Map([...before].filter(([, { questionId }]) => questionId !== question.messageId)))
      chooseAnswer({ group, channel, box: slot }, question, reply)
    } } : {}),
    show({ messageId, parentId }) {
      setAt(parentId ? { messageId: parentId, reply: messageId } : undefined)
      if (!parentId) setLead({ reply: messageId })
    },
  })

  const speech = useSpeechOffComputer()
  // A channel no longer readable stops what is read aloud of it.
  useEffect(() => { if (refusedNow) playback.stop() }, [refusedNow])
  const chat: Chat = { group, channel, request, slot, history, state, takesFiles, writable, takes, quiet, longBody, unbounded, refused: refusedNow, outgoing, writtenAs, reactions, answers, toBox, goneBot, replyTo, from: privacy }
  return (
    <SpeechProvider speech={refusedNow ? undefined : speech} scope={`group:${slot}`}>
      <ChatPane chat={chat} speech={speech} placeholder={placeholder} lead={lead} onTop={() => !covered.current} about={about} replies={repliesUnder}
        privacy={privacy} door={door} toFront={close} holding={holding}
        over={timeline => <NewReplies timeline={timeline} to={copy?.repliesTo ?? []} messages={copy?.messages} open={messageId => setAt({ messageId })} />} />
      {at && !refusedNow && (
        <ChannelPage title="Replies" subtitle={`#${channel.name}`} onBack={close}>
          <div className="mg-sheet mg-chat mg-chat--replies">
            {/* The private conversations about a message are the channel's to show. */}
            <Branches.Provider value={undefined}>
              <ChatPane key={at.messageId} chat={chat} speech={speech} at={at} lead={at} placeholder={replyLabel(copy?.messages.get(at.messageId), group, channel.name)} onTop={() => true}
                about={({ alsoInChannel }) => alsoInChannel && <p className="mg-mark" data-not-words>Also in #{channel.name}</p>} />
            </Branches.Provider>
          </div>
        </ChannelPage>
      )}
    </SpeechProvider>
  )
}
const rowOf = ({ clientMessageId, text, mentions, people, everyone, parentId, alsoInChannel }: Send) => ({ id: clientMessageId, text, mentions, people, everyone, parentId, alsoInChannel })
/** Why the replies could not be read, where asking again can't help. */
const REPLIES_FAILED: Record<string, string> = { gone: 'These replies are no longer kept.', access_denied: 'You can’t open these replies any more.' }

/** One list of a channel with its box: its messages, or with `at` the replies to one of them, which stands over them. */
function ChatPane({ chat, speech, at, lead, placeholder, onTop, about, replies, over, privacy, door, toFront, holding }: {
  chat: Chat
  speech: ReturnType<typeof useSpeechOffComputer>
  at?: RepliesAt
  /** The message it is to show. */
  lead?: { reply?: string }
  placeholder: string
  /** Nothing lies over it. */
  onTop(): boolean
  about?(message: Message): ReactNode
  replies?(message: Message): ReactNode
  /** What floats over the end of the messages. */
  over?(timeline: RefObject<HTMLElement>): ReactNode
  /** Closes what lies over it, as its box is asked for. */
  toFront?(): void
} & Pick<ChatProps, 'privacy' | 'door' | 'holding'>) {
  const { group, channel, request, slot, history, state, takesFiles, writable, takes, quiet, longBody, unbounded, refused, writtenAs, reactions, goneBot, replyTo, toBox, from } = chat
  const { copy, answers } = state, { groupId } = group, { channelId } = channel
  const parentId = at?.messageId, list = parentId ?? MAIN_LIST, box = parentId === undefined ? slot : repliesBox(slot, parentId)
  const timeline = useRef<HTMLDivElement>(null)
  const { selected, land, goToEnd, goTo, startAt, hold, keep, reading, away } = useKeptPlace(timeline, parentId)
  useEffect(() => history.show(list, { reading, hold, onTop }), [history, list, reading, hold])
  useLayoutEffect(keep, [state, reactions, chat.answers, keep])
  const shown = useMemo(() => {
    const stretch = copy?.lists.get(list)
    // One that was removed stays only over its replies, and where its writer can write it again.
    return stretch && { older: !!stretch.older, messages: listOf(copy!, list).filter(message => !message.removed || wasRemovedHere(message.messageId) || (parentId === undefined && message.replies)) }
  }, [state, list, parentId])
  // While the channel starts over, the replies that were here stay.
  const last = useRef<{ parent?: ChannelMessage; shown?: typeof shown }>({})
  if (refused) last.current = {}
  else if (parentId !== undefined && shown) last.current = { parent: copy!.messages.get(parentId), shown }
  const { messages, older = false } = shown ?? last.current.shown ?? {}
  const parent = parentId === undefined ? undefined : copy?.messages.get(parentId) ?? last.current.parent
  const { earlier, ...listed } = listState(state, list)
  // The replies are read once the channel is: until then they fail with it.
  const failed = listed.failed ?? (messages ? undefined : listState(state).failed)
  useEffect(() => { holding?.(messages) }, [holding, messages])
  useEffect(() => () => holding?.(undefined), [holding])
  const outgoing = chat.outgoing(list)
  /** All that show, in their order. */
  const rows = useMemo(() => [...(parent ? [parent] : []), ...messages ?? []], [parent, messages])

  // Opened to reply, the box is ready to write in.
  const typed = useBoxText(slot, box, at?.write), { text } = typed

  const files = useMemo((): RowFiles => ({ groupId, channelId, request, answers, hold, keep }), [groupId, channelId, request, answers, hold, keep])
  // Picked for the next message: they go up meanwhile, and on once the channel can be written to again.
  const uploads = useSyncExternalStore(subscribeUploads, () => boxFiles(box))
  const canPost = mayPost(group, channel)

  // Only the person's own scroll up near the top asks for older messages: never a timer, nor a move the chat made itself
  // (a page that came in moves the view down, a new message to the end). Each drawing takes where the view is anew, so
  // a move made while drawing counts as none. At the top, or in a chat too short to scroll, a wheel or a drag downwards
  // asks too. A page that failed is asked again only with Retry.
  const scrollSeen = useRef(0)
  useLayoutEffect(() => { if (timeline.current) scrollSeen.current = timeline.current.scrollTop })
  useEffect(() => {
    const box = timeline.current
    if (!box) return
    let touchY: number | undefined
    const near = () => box.scrollTop <= Math.max(80, box.clientHeight)
    const ask = () => { if (listState(history.state(), list).earlier !== 'failed') void history.earlier(list) }
    const scrolled = () => {
      const up = box.scrollTop < scrollSeen.current
      scrollSeen.current = box.scrollTop
      if (up && near()) ask()
    }
    const wheeled = (event: WheelEvent) => { if (event.deltaY < 0 && box.scrollTop <= 0) ask() }
    const touched = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY
      if (y !== undefined && touchY !== undefined && y > touchY && box.scrollTop <= 0) ask()
      touchY = event.type === 'touchend' ? undefined : y
    }
    box.addEventListener('scroll', scrolled, { passive: true })
    box.addEventListener('wheel', wheeled, { passive: true })
    for (const type of ['touchstart', 'touchmove', 'touchend'] as const) box.addEventListener(type, touched, { passive: true })
    return () => {
      box.removeEventListener('scroll', scrolled)
      box.removeEventListener('wheel', wheeled)
      for (const type of ['touchstart', 'touchmove', 'touchend'] as const) box.removeEventListener(type, touched)
    }
  }, [])
  // Said above the box after a send it could not take, while the box holds those words: it goes as the person edits them.
  const [saidFor, setSaidFor] = useState<{ text: string; words: string }>()
  const said = saidFor?.text === text.trim() ? saidFor.words : undefined
  const speechComputer = useSpeechComputerOffComputer()
  const [also, setAlso] = useState(false)
  const [, repicked] = useState(0)
  const wordsOf = (id: string) => {
    const message = copy?.messages.get(id)
    return message && groupLine(messageWords(message)).slice(0, 80)
  }
  const { mentions } = draftNames(text, picks.get(box), group)
  const secret = usePrivateBox(privacy, {
    group, channel, slot: box, text, mentions, writable,
    quote: wordsOf, putBack: typed.put,
  })
  // A message to the channel goes past 16 KiB only where the Group takes longer ones. A private one keeps the cap: its
  // server can't see into it to spare an older reader.
  const long = () => !secret.locked && longBody?.() === true
  const keyHint = useMemo(() => ({ chat: groupKeyChat(box, secret.locked), shared: true }), [box, secret.locked])
  const tooLong = !messageText(text, long()) && /\P{White_Space}/u.test(text) && !/\p{Cs}/u.test(text)
  const drafted = useLockedDraft({
    directory: privacy?.directory, features: privacy?.features, groupId, channelId, slot: box, empty: !text,
    body: draftBody({ text, mentions, lock: lockOf(box) }),
    take(body) {
      fillBox(box, body?.text ?? '', body ? draftPicks(body.text, body.mentions, { ...group, bots: channelBots(group, channel) }) : [])
      const here = new Set(channelBots(group, channel).map(bot => bot.botId))
      // Somebody who left is not asked any more. Who reads it is said over the box before it can go.
      setLock(box, body ? { memberIds: body.memberIds.filter(id => group.members.some(m => m.memberId === id)), botIds: body.botIds.filter(id => here.has(id)), ...(body.under ? { under: body.under } : {}) } : undefined)
    },
  })
  if (door) door.current = secret.offered ? {
    ask(...about) {
      toFront?.()
      secret.ask(...about)
    },
    message(memberId) {
      toFront?.()
      secret.message(memberId)
      typed.put(draftOf(box) ?? '')
    },
    bring(words) {
      // Never into a box that is locked for somebody.
      if (secret.locked && text.trim()) return false
      setLock(box)
      typed.put(words + (draftOf(box) ?? ''))
      return true
    },
  } : undefined
  // The message whose words are in the box now, in place of a new one.
  const edit = editingIn(box), place: Place = { group, channel, request, box }, dock = useKeyboardBack(!!edit)
  const [atBox, setAtBox] = useState(false)
  const own = useBotsToAdd({ from, group, channel, wanted: atBox, on: canPost && !edit && !secret.locked })
  // Not everybody sees a reply, so only the channel's own box calls them all.
  const nameable = useBoxNames(group, channel, secret.locked ? 'bots' : at ? 'people' : 'everyone', rows, { ...own, ...(secret.locked ? { readersFollow: true } : {}) })
  const [started, setStarted] = useState<string>()
  function change(message: ChannelMessage) {
    quoted.current = { id: message.messageId, until: Date.now() + 2000, first: true }
    setStarted(message.messageId)
    startEdit(place, message)
  }
  // Edits that were not saved: those of this list, and over the channel all of them.
  const lost = refused ? [] : lostEdits(slot).filter(one => !at || one.box === box)
  const standing = (one: GroupEdit) => {
    const message = copy?.messages.get(one.input.messageId) ?? one.message
    return message?.removed || one.why === 'removed' || one.why === 'expired' ? undefined : message
  }
  // Where nothing else is written, their words are in the box at once, under the ones that stand.
  const back = lost.find(one => one.box === box && standing(one))
  useLayoutEffect(() => { if (back && !edit && !text && !uploads.length) startEdit(place, standing(back)!, back) }, [back?.input.opId])
  function sendNow(typed: string, { mentions: named = [] }: SendExtras): SendResult {
    const names = namesOf(named, group), { mentions } = names
    // Locked, it goes privately or not at all: never to the channel in its place.
    if (secret.locked && writable) {
      if (uploads.length) {
        setSaidFor({ text: typed, words: 'Files can’t be sent privately yet.' })
        return false
      }
      if (!messageText(typed)) return false
      const taken = secret.send(typed, mentions)
      setSaidFor(taken === true ? undefined : { text: typed, words: taken })
      return taken === true
    }
    if (!takes || secret.locked) {
      setSaidFor({ text: typed, words: 'Messages can’t be sent right now. What you wrote stays here.' })
      return false
    }
    if (!messageText(typed, long()) && (typed || !uploads.length)) return false
    // It says so under its tile: sent with it, the message could never go.
    if (uploads.some(one => one.step.at === 'failed' && !mayGoOn(one))) return false
    // A picked bot that left the channel hears nothing: it is said, rather than sent as if it did.
    const gone = goneBot(mentions)
    // Past 32 mentions only while the Group's watch says its server takes more (`unbounded-v1`, mousse-spaces#205), asked
    // now. Else nothing goes, and what was written and picked stays.
    if (gone || (mentions.length > MAX_MENTIONS && unbounded?.() !== true)) {
      setSaidFor({ text: typed, words: gone ? `${gone}. Nothing was sent.` : `Mention up to ${MAX_MENTIONS} bots.` })
      return false
    }
    setSaidFor(undefined)
    outbox.add(slot, { groupId, channelId, clientMessageId: operationId(), text: typed, ...names, ...(parentId === undefined ? {} : { parentId, ...(also ? { alsoInChannel: true as const } : {}) }) },
      { memberId: group.myMemberId, group: group.name, channel: channel.name }, uploads.length ? takeFiles(box) : undefined)
    // It is asked for every reply anew.
    setAlso(false)
    return true
  }

  // A long press selects messages, as in a bot's chat: Reply (where one may post), Copy, Share, Read aloud (someone
  // else's) and Select text. Only messages the channel's page has; not one on its way.
  // The questions the channel's bots asked, and what the bots said became of them.
  const questions = useMemo(() => groupQuestionsOf(rows), [rows])
  const eligible = useMemo(() => new Set(rows.filter(m => !m.removed && !isTransferControl(m.text) && !questions.told.has(m.messageId)).map(m => m.messageId)), [rows, questions])
  const selection = useMessageSelection(box, eligible), reactTo = useRef<(id: string) => void>(null)
  const replyable = canPost && !refused
  // Among the replies, words picked with Select text are quoted in the box: the start of the draft, so they are kept,
  // checked and sent with what is written there. Their message stays in sight while the keyboard comes up and the box grows.
  const quoted = useRef<{ id: string; until: number; first?: true }>()
  const quote = (message: Message, words: string) => {
    quoted.current = { id: message.messageId, until: Date.now() + 2000 }
    typed.put(replyQuote(senderName(message, group), words) + (draftOf(box) ?? ''))
  }
  // Words picked with Select text follow the same rules as their message: Reply where one may post, Read aloud for
  // someone else's. Android hides its own menu over the page, so Copy and Select all are here too.
  const selectionRules = (row: HTMLElement | null) => {
    const message = row?.dataset.messageId ? rows.find(m => m.messageId === row.dataset.messageId) : undefined
    if (!message) return { read: false }
    // A reply with picked words ends Select text, as a quote taken from them does in a bot chat.
    return { read: !isOwn(message, group.myMemberId), ...(replyable ? { reply: (words: string) => { selection.endText(); (at ? quote : replyTo)(message, words) } } : {}) }
  }
  // Whole messages are replied to in the channel: among the replies the box does nothing else.
  const reply = useMemo(() => (replyable && !at ? (id: string) => {
    const message = rows.find(m => m.messageId === id)
    if (message) replyTo(message)
  } : undefined), [replyable, at, rows, replyTo])
  const selectionContext = useMemo(() => ({ selection, eligible, reply }), [selection, eligible, reply])
  const picked = useMemo<SelectedMessage[]>(
    () => (selection.selecting ? rows.filter(m => selection.ids.has(m.messageId)).map(m => {
      const names = filesAlone(m)
      return { id: m.messageId, text: names || m.text, wordless: !!names, files: filesOf(m).length > 0 }
    }) : []),
    [rows, selection],
  )
  const sharePicked = useCallback((ids: string[], words: string) => shareFiles(request, rows.filter(m => ids.includes(m.messageId))
    .flatMap(m => filesOf(m).map(file => ({ groupId, channelId, messageId: m.messageId, file }))), words), [rows, request, groupId, channelId])
  const readAloud = useCallback((one: SelectedMessage) => {
    const message = rows.find(m => m.messageId === one.id)
    if (!message || isOwn(message, group.myMemberId) || !message.text.trim() || filesAlone(message)) return undefined
    return { speechKey: `group:${groupId}:${channelId}:${message.messageId}`, text: message.text }
  }, [rows, group.myMemberId, groupId, channelId])
  const goToRead = (key: string) => {
    const id = rows.find(one => key === `group:${groupId}:${channelId}:${one.messageId}`)?.messageId
    return id && (() => {
      const row = timeline.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`)
      if (!row) return
      bringInView(row, timeline.current)
      lightUp(row)
    }) || undefined
  }
  // One's own message just written is followed to the end, wherever they were, as on the desktop.
  // So is one tried again, as it is the newest then.
  const unsent = useSyncExternalStore(onSend, () => outbox.list(slot))
  const written = unsent.filter(one => one.input.parentId === parentId).at(-1)?.order ?? 0, followed = useRef(0)
  useLayoutEffect(() => {
    if (written <= followed.current) return
    followed.current = written
    goToEnd()
  }, [written, goToEnd])
  // A send that fails later shows its Retry line in sight, unless the person scrolled up to read meanwhile. So does what
  // is newest when the notice over the messages comes or goes.
  const states = outgoing.map(one => (one.waiting ? 'waiting' : one.state)).join()
  useLayoutEffect(() => { land() }, [states, failed, land])
  // Where what is new begins. With more of it than fits, a list opened at its end starts there.
  const fresh = messages && firstNew(messages, listed.news, group.myMemberId, { inReplies: !!at, older })
  useLayoutEffect(() => { if (fresh && !at?.reply) startAt(timeline.current?.querySelector('.mg-row-line.is-new')) }, [fresh?.at])
  // One that is asked for shows, once those after it are read.
  const wanted = messages && lead?.reply
  useEffect(() => {
    if (!wanted) return
    let here = true
    void history.find(list, wanted).then(() => {
      const row = here && [...timeline.current?.querySelectorAll<HTMLElement>('[data-message-id]') ?? []].find(one => one.dataset.messageId === wanted)
      if (!row) return
      goTo(row, 'center')
      lightUp(row)
    })
    return () => { here = false }
  }, [lead, wanted, history, list, goTo])
  // What is selected keeps the chat in place until that ends.
  selected.current = selection.textOf ? [selection.textOf] : [...selection.ids]
  // The keyboard, the sheet or a notice changes the chat's height.
  useEffect(() => {
    const box = timeline.current
    if (!box || typeof ResizeObserver === 'undefined') return
    const resized = new ResizeObserver(() => {
      const sight = quoted.current && Date.now() < quoted.current.until ? quoted.current : undefined
      // Whose words are being changed shows before the newest.
      if ((!sight?.first && land()) || !sight) return
      const row = [...box.querySelectorAll<HTMLElement>('[data-message-id]')].find(row => row.dataset.messageId === sight.id)
      if (row) goTo(row, 'nearest')
    })
    resized.observe(box)
    return () => resized.disconnect()
  }, [land, goTo])
  // Above the messages: where older ones load as the person scrolls up, and where they end. Its height stays while
  // older messages can be read, so the line coming or going moves nothing. Keyboards and screen readers load them with
  // a button that shows only when it has focus.
  const moreEarlier = !refused && older
  const removed = !at && !moreEarlier && copy?.floor !== undefined
  const earlierLine = !messages?.length || refused || (!moreEarlier && !removed && earlier === 'idle') ? null : (
    <div className="mg-earlier">
      <span role="status">{earlier === 'loading' ? <LoadingEarlier /> : earlier === 'failed' ? 'Couldn’t load earlier messages' : removed ? 'Older messages were removed.' : ''}</span>
      {earlier === 'failed' && <> · <button type="button" onClick={() => void history.earlier(list)}>Retry</button></>}
      {earlier === 'idle' && moreEarlier && <button type="button" className="mg-earlier__load" onClick={() => void history.earlier(list)}>Load earlier messages</button>}
    </div>
  )
  const more = (id: string): HeldAction[] => {
    const message = takes && !refused ? rows.find(m => m.messageId === id) : undefined
    if (!message) return []
    const mine = isOwn(message, group.myMemberId), choose = chat.answers.choose(message), takeBack = chat.answers.takeBack(message)
    return [
      ...(choose ? [{ label: 'Use this answer', icon: Check, run: choose }] : []),
      ...(takeBack ? [{ label: 'Take the answer back', icon: Undo2, run: takeBack }] : []),
      ...(mine ? [{ label: 'Edit', icon: Pencil, run: () => change(message), last: 'plain' as const }] : []),
      // A bot's is its owner's too. What replies are to is a message of the channel, and is written again there.
      ...(message.memberId === group.myMemberId || group.role !== 'member' ? [{ label: 'Delete for everyone', icon: Trash2, run: () => removeMessage(message === parent ? { ...place, box: slot } : place, message, mine), last: 'danger' as const }] : []),
    ]
  }
  /** Its server, or this app, needs an update first. What was read, and what was written, stays. */
  const late = needsUpdate(failed) && !quiet
  const again = () => void history.open(list)
  const count = Math.max(parent?.replies?.count ?? 0, messages?.length ?? 0) + outgoing.length
  const top = at && {
    message: parent,
    after: (
      <>
        {!parent && messages && <p className="mg-earlier">An older message that is no longer kept.</p>}
        {count > 0 && <RowLine>{countReplies(count)}</RowLine>}
        {!messages && (!failed ? (parent?.replies || !parent) && <p className="mg-earlier is-late" role="status">Loading replies…</p>
          : !late && <p className="mg-earlier" role="alert">{REPLIES_FAILED[failed] ?? <>Couldn’t load the replies · <button type="button" onClick={again}>Retry</button></>}</p>)}
        {earlierLine}
      </>
    ),
  }
  const myReactions = (id: string) => {
    const message = rows.find(m => m.messageId === id)
    return message ? reactions.of(message).filter(({ memberIds }) => memberIds.includes(group.myMemberId)).map(({ emoji }) => emoji) : []
  }
  return (
    <MessageSelectionContext.Provider value={selectionContext}>
      {late && <p className="mg-earlier" role="status">{whyFailed(failed!)} · <button type="button" onClick={again}>Retry</button></p>}
      {parent && <ParentStrip timeline={timeline} parent={parent} group={group} messages={messages} />}
      <div className="mg-chat__timeline" ref={timeline}>
        {!at && failed && !late && !(quiet && messages) && <><Notice>Could not load messages.</Notice><Button onClick={again}>Reload messages</Button></>}
        {!at && !messages && !failed && <p role="status">Loading messages…</p>}
        {!at && earlierLine}
        {/* What was written here shows, with Retry and Remove, also while the history could not be read. */}
        {(at || messages || (!refused && outgoing.length > 0)) && <GroupMessages messages={messages ?? []} parent={top} people={group} outgoing={outgoing} writtenAs={writtenAs}
          fresh={fresh && { at: fresh.at, line: <RowLine isNew>{fresh.count ? `${fresh.count} new` : 'New'}</RowLine> }} about={about} replies={replies}
          writable={takes && canPost}
          onRetry={id => { if (takes && canPost) outbox.retry(slot, id) }}
          onRemove={id => outbox.remove(slot, id)}
          questions={questions} files={files} reactions={reactions} onReact={id => reactTo.current?.(id)} answers={at ? { ...chat.answers, brief: true } : chat.answers}
          writeAgain={message => (wasRemovedHere(message.messageId) && takes && canPost ? () => toBox(writeAgain(message.messageId, group)) : undefined)} />}
      </div>
      {!refused && (
        <div className="mg-chat__float">
          {over?.(timeline)}
          {/* Away from the newest messages: one tap goes back to them, as in a bot's chat. Gone once there, and while
              messages are selected: a tap outside them only lets go of them. */}
          {!!messages?.length && <JumpToLatest shown={away && !selection.selecting} onClick={goToEnd} />}
        </div>
      )}
      {/* What is read aloud shows its bar whatever the box shows: admins only, or nothing more to post. */}
      {!refused && <div className="mg-chat__playing"><ReadAloudBar goTo={goToRead} /></div>}
      {/* Also where only admins post: the words of a message can be copied anywhere. */}
      {!refused && <SelectionActions source={timeline} speech={speech} rules={selectionRules} />}
      {refused ? <KeptText key={[...unsent, ...changes.list(slot)].map(one => one.state).join()} groupId={groupId} channelId={channelId} removed={() => typed.setText('')} />
        : !canPost && !edit && !lost.length ? <p className="mg-chat__composer">Only admins can post in this channel.</p> : (
        <div className="mg-chat__dock" ref={dock} onFocus={() => setAtBox(true)}>
          {lost.length > 0 && (
            <div className="mg-chat__notices">
              {lost.map(one => {
                const message = standing(one), { opId } = one.input
                return <LostEdit key={opId} edit={one} discard={() => changes.discard(slot, opId)}
                  {...(message ? { again: () => { setStarted(message.messageId); startEdit({ ...place, box: one.box }, message, one); if (one.box !== box) toBox(one.box) } } : {})}
                  writeNew={() => { writeNew(one, group); if (one.box !== box) toBox(one.box) }} />
              })}
            </div>
          )}
          {edit && <MessageEditor key={edit.message.messageId} place={place} editing={edit} message={copy?.messages.get(edit.message.messageId)} said={rows} expired={copy?.floor !== undefined && BigInt(edit.message.sequence) <= BigInt(copy.floor)}
            longBody={longBody} ready={started === edit.message.messageId || at?.write !== undefined} speech={speech} speechComputer={speechComputer} />}
          {canPost && <>
          {!edit && <>
          {privacy?.loose && messages && loose(privacy.loose, messages)}
          {(secret.bar || drafted.others.length > 0) && <div className="mg-chat__notices"><OtherDrafts drafts={drafted.others} empty={!text} open={drafted.open} remove={one => void drafted.remove(one)} />{secret.bar}</div>}
          {(said || tooLong) && (
            <div className="mg-chat__notices">
              {tooLong && <Notice tone="error">Shorten your message to send it.</Notice>}
              {said && <Notice tone="info">{said}</Notice>}
            </div>
          )}
          {at && <AlsoInChannel name={channel.name} checked={also} set={setAlso} />}
          </>}
          {/* The bot chat's box: dictation is its only voice, and Groups have no voice chat. */}
          <Composer
            key={typed.key}
            active={false}
            sendable={secret.locked ? writable : takes}
            placeholder={secret.locked ? 'Ask privately' : placeholder}
            accessory={secret.toggle}
            attach={{ count: uploads.length, tiles: <BoxFiles box={box} files={uploads} />, ...(takesFiles && !secret.locked ? { onPick: (picked: File[]) => addFiles({ groupId, channelId }, picked, box) } : {}) }}
            initialText={text}
            {...(typed.prefill ? { prefill: typed.prefill } : {})}
            onTextChange={typed.setText}
            speech={speech}
            {...(speechComputer ? { dictationComputer: speechComputer } : {})}
            onDictated={typed.dictated}
            names={nameable}
            botPicks={{ initial: picks.get(box), onChange: tokens => {
              if (tokens.length) picks.set(box, tokens)
              else picks.delete(box)
              // Whom a private message is for follows the bots picked in it.
              if (draftNames(text, tokens, group).mentions.join() !== mentions.join()) repicked(n => n + 1)
            } }}
            onSend={(words, extras) => typed.sent(sendNow(words, extras))}
            onStop={noop}
            keyHint={keyHint}
            oneRow
            away={!!edit}
          />
          {own.sheet}
          </>}
        </div>
      )}
      <HeldMessageActions within={timeline} selection={selection} picked={picked} readAloud={readAloud} shareFiles={sharePicked}
        canPickText={id => !picked.some(one => one.id === id && one.wordless)}
        react={reactTo}
        {...(reactions.react ? { reactions: { mine: myReactions, react: reactions.react } } : {})}
        more={more}
        {...(reply ? { onReply: (message: SelectedMessage) => reply(message.id) } : {})}
        {...(replyable && secret.offered ? { onAskPrivately: (message: SelectedMessage) => secret.ask(message.id) } : {})} />
    </MessageSelectionContext.Provider>
  )
}
