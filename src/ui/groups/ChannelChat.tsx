import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Button, Notice } from '../components/primitives'
import { Composer, handedOverSince, type DictationMark, type SendExtras, type SendResult } from '../components/Composer'
import { COMPOSER_HANDOVER_EVENT } from '../lib/composerPrefs'
import { useSpeechComputerOffComputer, useSpeechOffComputer } from '../hooks/connection'
import { flushSync } from 'react-dom'
import { createChannelHistory } from './channelHistory'
import { isMessagesEvent, messageText, operationId, type ChannelInfo, type GroupInfo, type Message, type Request } from './contract'
import { listOf, MAIN_LIST } from './groupCopy'
import { GroupMessages, isOwn, isTransferControl, messageWords, senderName, type Outgoing } from './GroupMessages'
import { channelBots, MAX_MENTIONS, mentionChoices } from './groupMentions'
import { groupLine } from './groupWords'
import { replyQuote } from './replyQuote'
import { namedBots, type BotToken } from '../lib/composerText'
import type { ChatDoor } from './ChannelPrivacy'
import { forgetUnsettled } from './permissionCalls'
import { forgetPrivate, OtherDrafts, usePrivateBox, type Privacy } from './PrivateBox'
import { draftBody, draftPicks, forgetDraftSync, useLockedDraft } from './privateDraftSync'
import { lockOf, setLock } from './privateStore'
import { groupQuestionsOf } from './GroupQuestionCard'
import { HeldMessageActions, MessageSelectionContext, useMessageSelection, type SelectedMessage } from '../components/MessageSelection'
import { readAloud as playback, ReadAloudBar, SpeechProvider } from '../speech/readAloud'
import { SelectionActions } from '../components/SelectionReplyButton'
import { needsUpdate, whyFailed } from './problems'
import { dropFiles, filesAlone, filesOf, shareFiles } from './groupFiles'
import { createGroupOutbox, type Delivered } from './groupOutbox'
import { closeUnsent, dropUnsent, saveUnsent } from './unsentStore'
import { addFiles, boxFiles, dropUploads, letGoOfFiles, linkOf, linkUploads, mayGoOn, subscribeUploads, takeFiles } from './groupUploads'
import { BoxFiles, type RowFiles } from './MessageFiles'
import { useChannelReactions } from './MessageReactions'
import type { Directory } from './useGroups'
import { useKeptPlace } from './useKeptPlace'
import { deviceNetworkSignals } from '../../connection/networkSignals'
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
}
// Unsent text by Group and channel, so leaving for the channel's info or the list and coming back keeps it.
const drafts = new Map<string, string>()
// The bots picked in each draft, by where they stand in it. They count only while the draft still reads so.
const picks = new Map<string, BotToken[]>()
// The computers words of a draft were dictated on. Once one changes hands the draft goes, as a thread's box of that
// computer does: the words were the last person's. A draft only typed is the Groups account's, and stays.
const dictatedOn = new Map<string, DictationMark[]>()
// The marks of a draft Send could not take (one on its way, too long): back with the words it puts back in the box,
// gone with any other.
const sending = new Map<string, { text: string; marks: DictationMark[] }>()
// How many times each channel's draft went with its dictation computer's handover, for every screen showing it.
const handedOverDrafts = new Map<string, number>()
/** Drops a channel's draft, and its marks, once it holds words dictated on a computer whose phone changed hands since. */
function dropHandedOver(slot: string) {
  const marks = [...(dictatedOn.get(slot) ?? []), ...(sending.get(slot)?.marks ?? [])]
  if (!marks.some(handedOverSince)) return
  drafts.delete(slot)
  picks.delete(slot)
  letGoOfFiles(takeFiles(slot))
  setLock(slot)
  dictatedOn.delete(slot)
  sending.delete(slot)
  handedOverDrafts.set(slot, (handedOverDrafts.get(slot) ?? 0) + 1)
}
/** A channel's draft, dropped first when it holds words dictated on a computer whose phone changed hands since. */
function draftOf(slot: string): string | undefined {
  dropHandedOver(slot)
  return drafts.get(slot)
}
/**
 * Calls `dropped` when a handover drops the channel's draft, as it held words dictated on the computer that changed
 * hands: every screen that shows it (the chat, the channel screen while refused) draws it again.
 */
export function useDraftHandover(groupId: string, channelId: string, dropped: () => void) {
  const latest = useRef(dropped)
  latest.current = dropped
  useEffect(() => {
    const slot = slotOf(groupId, channelId)
    let seen = handedOverDrafts.get(slot) ?? 0
    const take = () => {
      dropHandedOver(slot)
      const now = handedOverDrafts.get(slot) ?? 0
      if (now === seen) return
      seen = now
      latest.current()
    }
    window.addEventListener(COMPOSER_HANDOVER_EVENT, take)
    return () => window.removeEventListener(COMPOSER_HANDOVER_EVENT, take)
  }, [groupId, channelId])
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
  drafts.clear()
  picks.clear()
  forgetPrivate()
  forgetDraftSync()
  forgetUnsettled()
  letGoOf()
  dictatedOn.clear()
  sending.clear()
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
  for (const key of new Set([...drafts.keys(), ...outbox.slots()])) if (key.startsWith(groupId + '/')) markLost(key)
}
/**
 * What the person wrote in a channel they may no longer read: the sends that have not gone, or their draft. `uncertain`:
 * how many of those may have gone. `draft`: words written after them, as the box empties when a message goes.
 */
export function keptText(groupId: string, channelId: string): { text: string; uncertain: number; draft?: string } | undefined {
  const slot = slotOf(groupId, channelId)
  if (!lost.has(slot)) return undefined
  const unsent = outbox.list(slot).filter(one => one.input.text)
  const draft = draftOf(slot)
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
  return !!draftOf(slot) || outbox.list(slot).some(one => one.input.text)
}
/** The person removed what they wrote in a channel they may no longer read. The channel stays refused. */
export function removeKept(groupId: string, channelId: string) {
  const slot = slotOf(groupId, channelId)
  drafts.delete(slot)
  picks.delete(slot)
  setLock(slot)
  dictatedOn.delete(slot)
  sending.delete(slot)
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

// Channel history and composer.
export function ChannelChat({ group, channel, request, takesFiles = false, hear, watched, writable, takes = writable, quiet = false, behind, privacy, door, holding, longBody, unbounded, placeholder = `Message #${channel.name}` }: {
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
}) {
  const { groupId } = group, { channelId } = channel
  const slot = slotOf(groupId, channelId)
  const timeline = useRef<HTMLDivElement>(null)
  const { selected, land, goToEnd, hold, keep, reading } = useKeptPlace(timeline)
  const latest = useRef({ request, me: group.myMemberId })
  latest.current = { request, me: group.myMemberId }
  // Sent here and taken, until the channel's own copy shows them.
  const [sent, setSent] = useState<Delivered[]>(() => takenUnseen.get(slot) ?? [])
  // Which rows are messages written here. Not one drawn already as the channel's: it stays the row it is.
  const [writtenAs] = useState(() => new Map(sent.map(({ messageId, input }) => [messageId, input.clientMessageId])))
  const [history] = useState(() => createChannelHistory({
    groupId, channelId, reading, hold,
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
  const { copy, failed, earlier, answers } = useSyncExternalStore(history.subscribe, history.state)
  useLayoutEffect(keep, [copy, keep])
  // One that was removed stays only over its replies.
  const messages = useMemo(() => copy && listOf(copy).filter(message => !message.removed || message.replies), [copy])
  useEffect(() => { holding?.(messages) }, [holding, messages])
  useEffect(() => () => holding?.(undefined), [holding])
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
    const back = () => { void history.seen() }
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [history])
  // The last read was refused: no posting until a later read shows the channel again, whatever else was read before.
  const [refusedNow, setRefusedNow] = useState(() => lost.has(slot))
  const [text, setTextState] = useState(() => draftOf(slot) ?? '')
  // Send refused the words it took out of the box, and puts them back (`composerSend` runs before the box says it is empty).
  const sendRefused = useRef(false)
  function setText(next: string) {
    const refusedSend = sendRefused.current
    sendRefused.current = false
    if (next) {
      drafts.set(slot, next)
      const away = sending.get(slot)
      sending.delete(slot)
      if (away?.text === next && !dictatedOn.has(slot)) dictatedOn.set(slot, away.marks)
    } else {
      // Emptied by a send refused, which puts the words back: their marks wait for them. Emptied by a send that went,
      // or by the person, nothing dictated is left.
      const marks = dictatedOn.get(slot)
      if (marks && refusedSend) sending.set(slot, { text: drafts.get(slot) ?? '', marks })
      drafts.delete(slot)
      dictatedOn.delete(slot)
    }
    setTextState(next)
  }
  function dictated(mark: DictationMark) {
    const marks = dictatedOn.get(slot) ?? []
    if (!marks.some(known => known.nodeId === mark.nodeId && known.at === mark.at)) dictatedOn.set(slot, [...marks, mark])
  }
  // The draft's dictation computer changed hands: the draft goes, and a new box takes its place, so nothing of the
  // last person's (words, quotes, a recording and its Retry) stays.
  const [handedOver, setHandedOver] = useState(0)
  useDraftHandover(groupId, channelId, () => {
    setTextState('')
    setHandedOver(count => count + 1)
  })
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
  const reactions = useChannelReactions({ groupId, channelId, me: group.myMemberId, request, may: writable && !refusedNow, put: history.put, hold, keep })

  const files = useMemo((): RowFiles => ({ groupId, channelId, request, answers, hold, keep }), [groupId, channelId, request, answers, hold, keep])
  // Picked for the next message: they go up meanwhile, and on once the channel can be written to again.
  const uploads = useSyncExternalStore(subscribeUploads, () => boxFiles(slot))
  const canPost = mayPost(group, channel), confirmed = writable && !refusedNow
  const place = useRef({ group, channel })
  place.current = { group, channel }
  useEffect(() => {
    if (confirmed) goOnAs(slot, request, place.current.group, place.current.channel)
    else linkUploads(slot, request, false)
  }, [slot, request, confirmed, canPost])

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
    const ask = () => { if (history.state().earlier !== 'failed') void history.earlier() }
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
  const drawn = useRef(messages)
  drawn.current = messages
  useEffect(() => onSend((where, taken) => {
    if (where !== slot) return
    if (!taken) return history.settled()
    if (!drawn.current?.some(message => message.messageId === taken.messageId)) writtenAs.set(taken.messageId, taken.input.clientMessageId)
    // At once, as `unsent` lets go of it: else its row would go for a moment, and slide in anew.
    flushSync(() => setSent(list => [...list, taken]))
    history.settled()
    if (!taken.copy && !history.live()) void history.open()
  }), [slot, history, writtenAs])
  // Until the channel's copy has come as far: then it shows in its place there, or it is gone.
  const waits = ({ messageId, sequence }: Delivered) => !copy || (!copy.messages.has(messageId) && BigInt(copy.head) < BigInt(sequence))
  useEffect(() => setSent(list => (list.every(waits) ? list : list.filter(waits))), [copy, sent])
  /** Why a message that names these bots reaches one of them no more. */
  const goneBot = (mentions: readonly string[]) => {
    const here = new Set(channelBots(group, channel).map(bot => bot.botId)), gone = mentions.find(id => !here.has(id))
    return gone && `${group.bots.find(bot => bot.botId === gone)?.name ?? 'A bot you mention'} is no longer in #${channel.name}`
  }
  const outgoing: Outgoing[] = [
    ...sent.filter(waits).map(({ input, files, since, messageId, sequence }): Outgoing => ({ id: input.clientMessageId, messageId, text: input.text, mentions: input.mentions, files, since, state: 'sent', at: sequence })),
    ...unsent.map(({ input, files, since, state, maybe, before }): Outgoing => ({
      id: input.clientMessageId, text: input.text, mentions: input.mentions, files, since, state, maybe, at: before,
      waiting: state === 'sending' && silent && !needsUpdate(failed), why: state === 'failed' ? goneBot(input.mentions) : undefined,
      ...(files && state === 'sending' ? { stop: () => outbox.stop(slot, input.clientMessageId) } : {}),
    })),
  ]
  // Said above the box after a send it could not take, while the box holds those words: it goes as the person edits them.
  const [saidFor, setSaidFor] = useState<{ text: string; words: string }>()
  const said = saidFor?.text === text.trim() ? saidFor.words : undefined
  const speech = useSpeechOffComputer()
  const speechComputer = useSpeechComputerOffComputer()
  const [prefill, setPrefill] = useState<{ text: string; key: number }>()
  const [, repicked] = useState(0)
  const wordsOf = (id: string) => {
    const message = messages?.find(m => m.messageId === id)
    return message && groupLine(messageWords(message)).slice(0, 80)
  }
  const secret = usePrivateBox(privacy, {
    group, channel, slot, text, mentions: namedBots(text, picks.get(slot) ?? []), writable,
    quote: wordsOf, putBack: words => setPrefill({ text: words, key: Date.now() }),
  })
  // A message to the channel goes past 16 KiB only where the Group takes longer ones. A private one keeps the cap: its
  // server can't see into it to spare an older reader.
  const long = () => !secret.locked && longBody?.() === true
  const tooLong = !messageText(text, long()) && /\P{White_Space}/u.test(text) && !/\p{Cs}/u.test(text)
  const drafted = useLockedDraft({
    directory: privacy?.directory, features: privacy?.features, groupId, channelId, slot, empty: !text,
    body: draftBody({ text, mentions: namedBots(text, picks.get(slot) ?? []), lock: lockOf(slot) }),
    take(body) {
      const next = body?.text ?? ''
      if (next) drafts.set(slot, next)
      else drafts.delete(slot)
      picks.set(slot, body ? draftPicks(body, channelBots(group, channel)) : [])
      dictatedOn.delete(slot)
      const here = new Set(channelBots(group, channel).map(bot => bot.botId))
      // Somebody who left is not asked any more. Who reads it is said over the box before it can go.
      setLock(slot, body ? { memberIds: body.memberIds.filter(id => group.members.some(m => m.memberId === id)), botIds: body.botIds.filter(id => here.has(id)), ...(body.under ? { under: body.under } : {}) } : undefined)
      setTextState(next)
      setHandedOver(count => count + 1)
    },
  })
  if (door) door.current = secret.offered ? {
    ask: secret.ask,
    message(memberId) {
      secret.message(memberId)
      setPrefill({ text: draftOf(slot) ?? '', key: Date.now() })
    },
    bring(words) {
      // Never into a box that is locked for somebody.
      if (secret.locked && text.trim()) return false
      setLock(slot)
      setPrefill({ text: words + (draftOf(slot) ?? ''), key: Date.now() })
      return true
    },
  } : undefined
  const taggable = useMemo(() => mentionChoices(group, channel), [group, channel])
  function composerSend(typed: string, { mentions = [] }: SendExtras): SendResult {
    const sent = sendNow(typed, mentions)
    sendRefused.current = sent !== true
    if (sent === true) sending.delete(slot)
    return sent
  }
  function sendNow(typed: string, mentions: string[]): SendResult {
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
    // A bot hears only of a message that carries its ID, and only a pick gives that: a typed `@Name` is only words.
    outbox.add(slot, { groupId, channelId, clientMessageId: operationId(), text: typed, mentions },
      { memberId: group.myMemberId, group: group.name, channel: channel.name }, uploads.length ? takeFiles(slot) : undefined)
    return true
  }

  // A long press selects messages, as in a bot's chat: Reply (where one may post), Copy, Share, Read aloud (someone
  // else's) and Select text. Only messages the channel's page has; not one on its way.
  // The questions the channel's bots asked, and what the bots said became of them.
  const questions = useMemo(() => groupQuestionsOf(messages ?? []), [messages])
  const eligible = useMemo(() => new Set((messages ?? []).filter(m => !m.removed && !isTransferControl(m.text) && !questions.told.has(m.messageId)).map(m => m.messageId)), [messages, questions])
  const selection = useMessageSelection(slot, eligible)
  const replyable = canPost && !refusedNow
  // As the desktop's Reply: the message, quoted with who wrote it, shows over the box (the Composer's quotes). It is the
  // start of the draft, so it is kept, checked and sent with what is written there.
  // `words`: part of the message, picked with Select text; else all of it.
  // The message just replied to stays in sight while the keyboard comes up and the box grows with its quote.
  const repliedTo = useRef<{ id: string; until: number }>()
  const replyWith = useCallback((message: Message, words = messageWords(message)) => {
    repliedTo.current = { id: message.messageId, until: Date.now() + 2000 }
    const current = draftOf(slot) ?? ''
    const next = replyQuote(senderName(message, group), words) + current
    setPrefill(before => ({ text: next, key: (before?.key ?? 0) + 1 }))
  }, [group, slot])
  const replyTo = useCallback((id: string) => {
    const message = messages?.find(m => m.messageId === id)
    if (message) replyWith(message)
  }, [messages, replyWith])
  // The box takes a reply once: one that opens again later (posting allowed again) starts from the draft, never from it.
  useEffect(() => { if (prefill) setPrefill(undefined) }, [prefill])
  // Words picked with Select text follow the same rules as their message: Reply where one may post, Read aloud for
  // someone else's. Android hides its own menu over the page, so Copy and Select all are here too.
  const selectionRules = (row: HTMLElement | null) => {
    const message = row?.dataset.messageId ? messages?.find(m => m.messageId === row.dataset.messageId) : undefined
    if (!message) return { read: false }
    // A reply with picked words ends Select text, as a quote taken from them does in a bot chat.
    return { read: !isOwn(message, group.myMemberId), ...(replyable ? { reply: (words: string) => { selection.endText(); replyWith(message, words) } } : {}) }
  }
  const selectionContext = useMemo(() => ({ selection, eligible, ...(replyable ? { reply: replyTo } : {}) }), [selection, eligible, replyable, replyTo])
  const picked = useMemo<SelectedMessage[]>(
    () => (selection.selecting ? (messages ?? []).filter(m => selection.ids.has(m.messageId)).map(m => {
      const names = filesAlone(m)
      return { id: m.messageId, text: names || m.text, wordless: !!names, files: filesOf(m).length > 0 }
    }) : []),
    [messages, selection],
  )
  const sharePicked = useCallback((ids: string[], words: string) => shareFiles(request, (messages ?? []).filter(m => ids.includes(m.messageId))
    .flatMap(m => filesOf(m).map(file => ({ groupId, channelId, messageId: m.messageId, file }))), words), [messages, request, groupId, channelId])
  const readAloud = useCallback((one: SelectedMessage) => {
    const message = messages?.find(m => m.messageId === one.id)
    if (!message || isOwn(message, group.myMemberId) || !message.text.trim() || filesAlone(message)) return undefined
    return { speechKey: `group:${groupId}:${channelId}:${message.messageId}`, text: message.text }
  }, [messages, group.myMemberId, groupId, channelId])
  // One's own message just written is followed to the end, wherever they were, as on the desktop.
  // So is one tried again, as it is the newest then.
  const written = unsent.at(-1)?.order ?? 0, followed = useRef(0)
  useLayoutEffect(() => {
    if (written <= followed.current) return
    followed.current = written
    goToEnd()
  }, [written, goToEnd])
  // A send that fails later shows its Retry line in sight, unless the person scrolled up to read meanwhile. So does what
  // is newest when the notice over the messages comes or goes.
  const states = outgoing.map(one => (one.waiting ? 'waiting' : one.state)).join()
  useLayoutEffect(() => { land() }, [states, failed, land])
  // What is selected keeps the chat in place until that ends.
  selected.current = selection.textOf ? [selection.textOf] : [...selection.ids]
  // The keyboard, the sheet or a notice changes the chat's height.
  useEffect(() => {
    const box = timeline.current
    if (!box || typeof ResizeObserver === 'undefined') return
    const resized = new ResizeObserver(() => {
      if (land() || !repliedTo.current || Date.now() >= repliedTo.current.until) return
      const id = repliedTo.current.id
      ;[...box.querySelectorAll<HTMLElement>('[data-message-id]')].find(row => row.dataset.messageId === id)?.scrollIntoView({ block: 'nearest' })
    })
    resized.observe(box)
    return () => resized.disconnect()
  }, [land])
  // Above the messages: where older ones load as the person scrolls up, and where they end. Its height stays while
  // older messages can be read, so the line coming or going moves nothing. Keyboards and screen readers load them with
  // a button that shows only when it has focus.
  const moreEarlier = !refusedNow && !!copy?.lists.get(MAIN_LIST)?.older
  const removed = !moreEarlier && copy?.floor !== undefined
  const earlierLine = !messages?.length || refusedNow || (!moreEarlier && !removed && earlier === 'idle') ? null : (
    <div className="mg-earlier">
      <span role="status">{earlier === 'loading' ? 'Loading earlier messages…' : earlier === 'failed' ? 'Couldn’t load earlier messages' : removed ? 'Older messages were removed.' : ''}</span>
      {earlier === 'failed' && <> · <button type="button" onClick={() => void history.earlier()}>Retry</button></>}
      {earlier === 'idle' && moreEarlier && <button type="button" className="mg-earlier__load" onClick={() => void history.earlier()}>Load earlier messages</button>}
    </div>
  )
  /** Its server, or this app, needs an update first. What was read, and what was written, stays. */
  const late = needsUpdate(failed) && !quiet
  const myReactions = (id: string) => {
    const message = messages?.find(m => m.messageId === id)
    return message ? reactions.of(message).filter(({ memberIds }) => memberIds.includes(group.myMemberId)).map(({ emoji }) => emoji) : []
  }
  // A channel no longer readable stops what is read aloud of it.
  useEffect(() => { if (refusedNow) playback.stop() }, [refusedNow])
  return (
    <SpeechProvider speech={refusedNow ? undefined : speech} scope={`group:${slot}`}>
    <MessageSelectionContext.Provider value={selectionContext}>
      {late && <p className="mg-earlier" role="status">{whyFailed(failed!)} · <button type="button" onClick={() => void history.open()}>Retry</button></p>}
      <div className="mg-chat__timeline" ref={timeline}>
        {failed && !late && !(quiet && messages) && <><Notice>Could not load messages.</Notice><Button onClick={() => void history.open()}>Reload messages</Button></>}
        {!messages && !failed && <p role="status">Loading messages…</p>}
        {earlierLine}
        {/* What was written here shows, with Retry and Remove, also while the history could not be read. */}
        {(messages || (!refusedNow && outgoing.length > 0)) && <GroupMessages messages={messages ?? []} people={group} outgoing={outgoing} writtenAs={writtenAs}
          writable={takes && canPost}
          onRetry={id => { if (takes && canPost) outbox.retry(slot, id) }}
          onRemove={id => outbox.remove(slot, id)}
          questions={questions} files={files} reactions={reactions} />}
      </div>
      {/* What is read aloud shows its bar whatever the box shows: admins only, or nothing more to post. */}
      {!refusedNow && <div className="mg-chat__playing"><ReadAloudBar /></div>}
      {/* Also where only admins post: the words of a message can be copied anywhere. */}
      {!refusedNow && <SelectionActions source={timeline} speech={speech} rules={selectionRules} />}
      {refusedNow ? <KeptText key={unsent.map(one => one.state).join()} groupId={groupId} channelId={channelId} removed={() => setTextState('')} />
        : !canPost ? <p className="mg-chat__composer">Only admins can post in this channel.</p> : (
        <div className="mg-chat__dock">
          {privacy?.loose && messages && loose(privacy.loose, messages)}
          {(secret.bar || drafted.others.length > 0) && <div className="mg-chat__notices"><OtherDrafts drafts={drafted.others} empty={!text} open={drafted.open} remove={one => void drafted.remove(one)} />{secret.bar}</div>}
          {(said || tooLong) && (
            <div className="mg-chat__notices">
              {tooLong && <Notice tone="error">Shorten your message to send it.</Notice>}
              {said && <Notice tone="info">{said}</Notice>}
            </div>
          )}
          {/* The bot chat's box: dictation is its only voice, and Groups have no voice chat. */}
          <Composer
            key={`${slot}.${handedOver}`}
            active={false}
            sendable={secret.locked ? writable : takes}
            placeholder={secret.locked ? 'Ask privately' : placeholder}
            accessory={secret.toggle}
            attach={{ count: uploads.length, tiles: <BoxFiles slot={slot} files={uploads} />, ...(takesFiles && !secret.locked ? { onPick: (picked: File[]) => addFiles({ groupId, channelId }, picked) } : {}) }}
            initialText={text}
            {...(prefill ? { prefill } : {})}
            onTextChange={setText}
            speech={speech}
            {...(speechComputer ? { dictationComputer: speechComputer } : {})}
            onDictated={dictated}
            taggableBots={taggable}
            botPicks={{ initial: picks.get(slot), onChange: tokens => {
              const before = namedBots(text, picks.get(slot) ?? []).join()
              if (tokens.length) picks.set(slot, tokens)
              else picks.delete(slot)
              // Whom a private message is for follows the bots picked in it.
              if (namedBots(text, tokens).join() !== before) repicked(n => n + 1)
            } }}
            onSend={composerSend}
            onStop={noop}
            oneRow
          />
        </div>
      )}
      <HeldMessageActions within={timeline} selection={selection} picked={picked} readAloud={readAloud} shareFiles={sharePicked}
        canPickText={id => !picked.some(one => one.id === id && one.wordless)}
        {...(reactions.react ? { reactions: { mine: myReactions, react: reactions.react } } : {})}
        {...(replyable ? { onReply: (message: SelectedMessage) => replyTo(message.id) } : {})}
        {...(replyable && secret.offered ? { onAskPrivately: (message: SelectedMessage) => secret.ask(message.id) } : {})} />
    </MessageSelectionContext.Provider>
    </SpeechProvider>
  )
}
