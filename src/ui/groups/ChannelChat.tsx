import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ArrowDown } from '../components/icons'
import { Button, LoadingEarlier, Notice } from '../components/primitives'
import { Composer, handedOverSince, type DictationMark, type SendExtras, type SendResult } from '../components/Composer'
import { COMPOSER_HANDOVER_EVENT } from '../lib/composerPrefs'
import { useSpeechComputerOffComputer, useSpeechOffComputer } from '../hooks/connection'
import { flushSync } from 'react-dom'
import { isMessage, messageText, operationId, type ChannelInfo, type GroupInfo, type Message, type Page, type Reply, type Request } from './contract'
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
import { codeOf, noLongerRead as refused, UNSEEN } from './problems'
import { above, GAP_MS, GAP_PAGES, GAP_SHOW_MS, givenBy, isRun, joinHistory, READ_MS, standing, type Given, type History } from './history'
import { dropFiles, filesAlone, filesOf, shareFiles } from './groupFiles'
import { createGroupOutbox, type Delivered } from './groupOutbox'
import { closeUnsent, dropUnsent, saveUnsent } from './unsentStore'
import { dropReactions, reactionsOf } from './groupReactions'
import { addFiles, boxFiles, dropUploads, letGoOfFiles, linkOf, linkUploads, mayGoOn, subscribeUploads, takeFiles } from './groupUploads'
import { BoxFiles, type RowFiles } from './MessageFiles'
import { useChannelReactions } from './MessageReactions'
import type { Directory } from './useGroups'
import { useKeptPlace } from './useKeptPlace'
import { deviceNetworkSignals } from '../../connection/networkSignals'
import { bringInView, lightUp } from '../lib/lightUp'
import { showToast } from '../toast/toastStore'
import { cachedMessages, chatKey, forgetSavedChannel, groupsScopeOf, onSavedChannelGone, savedChat, storedMessages, toldGroupAnswered, type StoredMessages } from '../../connection/groupsCache'

const counter = (value?: string) => (value && /^\d+$/.test(value) ? BigInt(value) : 0n)
/** The answer, or `timeout` once `ms` passed. */
function within<T>(answer: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject({ code: 'timeout' }), ms) })
  return Promise.race([answer, late]).finally(() => clearTimeout(timer))
}
// A gap being filled with older pages: what was shown before it (`base`), what reads gave since (`newest`), and that
// with the older pages read so far (`run`). `showing`: the newest messages are on screen instead of `base`. `floor`: the
// highest retention floor heard of. `owner`: the newest read, which saves the outcome.
type Fill = {
  base: Message[]; newest: History; run: History; pages: number; deadline: number; showing: boolean; floor: bigint
  /** Shows the newest messages after a moment (`GAP_SHOW_MS`); cleared whenever the fill ends. */
  timer?: ReturnType<typeof setTimeout>
  owner: { order: number; save(list: Message[]): void }
}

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
/**
 * Asks the Group's client, with a page, which sends of this channel with no answer yet are on it. The client compares
 * the signed message with its own record of the send: the same words, also from another device of this person, never count.
 */
function askSent(slot: string): { clientMessageIds?: string[] } {
  const ids = outbox.unsure(slot)
  return ids.length ? { clientMessageIds: ids } : {}
}
/**
 * The messages of a page the server gave for this channel. A send its client found on it is delivered: that is final, as
 * a receipt is, however the attempt still ends. One not found may still arrive. What the client said is kept nowhere.
 */
function pageMessages(slot: string, { messages }: Pick<Page, 'messages'>): Message[] {
  const named = messages.flatMap(({ clientMessageId, ...message }) => (clientMessageId === undefined ? [] : [{ clientMessageId, message }]))
  for (const { clientMessageId, message } of named)
    if (!message.botId && named.filter(other => other.clientMessageId === clientMessageId).length === 1) outbox.arrived(slot, clientMessageId, message)
  return named.length ? messages.map(({ clientMessageId: _, ...message }) => message) : messages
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
  dropReactions(gone)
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
export function ChannelChat({ group, channel, request, reacts = false, takesFiles = false, hear, recount, writable, takes = writable, quiet = false, privacy, door, holding, longBody, unbounded, placeholder = `Message #${channel.name}` }: {
  group: GroupInfo; channel: ChannelInfo; request: Request; /** This phone can read and give reactions. */ reacts?: boolean; /** The Group takes files, and this phone can send them. */ takesFiles?: boolean; hear?: Directory['hear']; recount?: Directory['recount']; placeholder?: string
  /** Its server was asked, and what is written here may go now. */
  writable: boolean
  /** What is written here is taken, and goes once it may. */
  takes?: boolean
  /** Nothing answers now, and it is said already. */
  quiet?: boolean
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
  const timeline = useRef<HTMLDivElement>(null)
  // The messages saved on this phone show at once; each read joins its page to what is shown. Not for a channel refused
  // since: only a newer read that allows it shows its history again.
  // `messages` are those drawn: the chat's (`list`), unless the person reads one that these do not have for now.
  const { messages, list: shownMessages, show: setMessages, accept: keepStanding, selected, land, goToEnd, settle: letGoOfPlace, hold, keep, away } = useKeptPlace(timeline, () =>
    lost.has(slotOf(groupId, channelId)) ? undefined : cachedMessages(groupsScopeOf(request)?.peek(chatKey(groupId, channelId))))
  useEffect(() => { holding?.(messages) }, [holding, messages])
  useEffect(() => () => holding?.(undefined), [holding])
  // After a restart the saved messages are in the phone's storage, not yet in memory. They are read once each time the
  // chat opens; null once they came, or once the person signed out before they did.
  const stored = useRef<StoredMessages | null>()
  const [loadFailed, setLoadFailed] = useState(false)
  // The last read was refused: no posting until a later read shows the channel again, whatever else was read before.
  const slot = slotOf(groupId, channelId)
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
  const live = useRef(true)
  useEffect(() => () => { live.current = false }, [])
  const me = useRef(group.myMemberId)
  me.current = group.myMemberId

  // Sent here and taken, until the channel's page shows them.
  const [sent, setSent] = useState<Delivered[]>(() => takenUnseen.get(slot) ?? [])
  // Which rows are messages written here. Not one drawn already as the page's: it stays the row it is.
  const [writtenAs] = useState(() => new Map(sent.map(({ messageId, input }) => [messageId, input.clientMessageId])))
  /** What the computer gave says some messages are gone: none of them stays, nor a send found on a page. */
  const accept = useCallback((given: Given) => {
    keepStanding(given)
    setSent(list => list.filter(({ copy }) => !copy || standing([copy], given)))
  }, [keepStanding])
  /** Refused: nothing read stays or comes back; what the person wrote does, to copy or remove. */
  const takeAway = useCallback(() => {
    endFill()
    stopEarlier()
    setMessages(undefined)
    setSent(list => list.filter(({ copy }) => !copy))
    setRefusedNow(true)
  }, [setMessages])

  // A read counts unless a later one was shown before it ended. Waiting for the newest would show nothing for as long
  // as messages keep coming.
  const ownReads = useRef(0)
  const shown = useRef(0)
  // Reads begun before the channel was lost from elsewhere: their answers show nothing.
  const cut = useRef(0)
  const [, lostTick] = useState(0)
  // How many of its reads answered: reactions are asked for after the first.
  const [answers, setAnswers] = useState(0)
  // A gap being filled with older pages. One at a time: a newer read moves its newest end instead of starting another.
  const fill = useRef<Fill>()
  // The newest messages the computer gave, as last saved: what was saved before a restart joins these when it comes after
  // them.
  const newestRun = useRef<{ head: string; messages: Message[]; owner: Fill['owner'] }>()
  const endFill = () => {
    clearTimeout(fill.current?.timer)
    fill.current = undefined
  }
  // Older messages read as the person scrolls up, a page at a time, with no cap on how many show (`readEarlier`). Never
  // while a gap is filled: one of the two reads older pages at a time. `paging`: the page on its way.
  const [earlier, setEarlier] = useState<'idle' | 'loading' | 'failed'>('idle')
  const paging = useRef<object>()
  // The highest retention floor heard of: nothing at or below it can be read.
  const retention = useRef(0n)
  // The channel starts at this message: an older page was empty.
  const startsAt = useRef<string>()
  // An older page was refused: none is asked for until a read of the channel answers.
  const held = useRef(false)
  const stopEarlier = () => {
    paging.current = undefined
    setEarlier('idle')
  }
  const heardFloor = (floor: bigint) => { if (floor > retention.current) retention.current = floor }
  useEffect(() => {
    const signedOut = () => {
      endFill()
      stopEarlier()
      stored.current = null
    }
    signOutListeners.add(signedOut)
    return () => { signOutListeners.delete(signedOut) }
  }, [])
  // Reads of the channel on their way. No older page is asked for meanwhile: native lets these go first.
  const openings = useRef(new Set<Promise<unknown>>())
  const load = useCallback(async () => {
    const read = ++ownReads.current
    const order = channelRead(groupId, channelId)
    setLoadFailed(false)
    const cache = groupsScopeOf(request), key = chatKey(groupId, channelId)
    const since = cache?.mark(key), under = cache?.begin()
    // A later read of this chat was shown, the channel was lost from elsewhere, or the person signed out meanwhile.
    const stale = () => !live.current || read < shown.current || read <= cut.current || order <= readFloor
    const save = (list: Message[]) => {
      if (cache && under !== undefined && !cache.outdated(under)) cache.write(key, savedChat(list, Date.now()), since, under)
    }
    const fail = (reason: unknown) => {
      // Refused: nothing saved of the channel stays, also when the chat closed meanwhile.
      if (refused(codeOf(reason))) forgetSavedChannel(cache, groupId, channelId, under)
      // The return to the app opens everything anew. A refusal of a read older than one shown changes nothing more.
      if (read < shown.current || codeOf(reason) === UNSEEN) return
      // Also once the chat closed: what was written stays, and posting stops.
      // The history goes on any refusal newer than what it shows; keeping the text follows every screen's reads.
      if (refused(codeOf(reason))) loseChannelAfter(groupId, channelId, order)
      if (!live.current) return
      if (refused(codeOf(reason))) {
        shown.current = read
        takeAway()
        // The answer of a newer read already on its way shows nothing now: one that begins after the refusal decides.
        if (read < ownReads.current) readSoon()
      }
      if (read === ownReads.current) setLoadFailed(true)
    }
    /** Ends a fill once its pages reach what was shown, or for good (`last`): then the newest messages show alone. */
    const settle = (f: Fill, last: boolean) => {
      const whole = joinHistory(f.base, f.run)
      if (!whole && !last) return false
      endFill()
      const list = whole?.messages ?? f.newest.messages
      setMessages(list)
      f.owner.save(list)
      return true
    }
    /** Retention that moved up: what it removed goes at once from what is shown, what was shown before and the saved copy. */
    const retain = (f: Fill, floor: bigint) => {
      if (floor <= f.floor) return
      f.floor = floor
      heardFloor(floor)
      f.base = f.base.filter(m => counter(m?.sequence) > floor)
      f.newest = above(f.newest, floor)
      f.run = above(f.run, floor)
      setMessages(f.showing ? f.newest.messages : f.base)
      f.owner.save(f.newest.messages)
    }
    /**
     * An older page was refused. That decides nothing by itself, as a read of the channel already answered after it may
     * have allowed it: the fill ends with the newest messages alone, and the channel is read anew, as when told of a
     * message. That read loses the channel with every other refusal, or shows it is still there.
     */
    const recheck = (f: Fill) => {
      if (!live.current || f.owner.order <= readFloor) return
      if (fill.current === f) {
        endFill()
        setMessages(f.newest.messages)
      }
      readSoon()
    }
    // The desktop's gap fill: older pages of the Group the read opened and the same channel, one at a time, in the
    // background so that newer reads go on meanwhile, and for a bounded time.
    const fillGap = async (f: Fill, opened: string) => {
      const current = () => live.current && fill.current === f && f.owner.order > readFloor
      while (f.pages < GAP_PAGES) {
        // A read on its way is waited for, but no longer than the fill may take.
        while (openings.current.size && f.deadline > Date.now())
          await within(Promise.allSettled([...openings.current]), f.deadline - Date.now()).catch(noop)
        if (!current()) return
        const lowest = f.run.messages[0]?.sequence
        const left = f.deadline - Date.now()
        if (!lowest || !/^\d+$/.test(lowest) || BigInt(lowest) <= counter(f.run.floor) + 1n || left <= 0) break
        f.pages++
        let older: Reply<'groups.history'>
        const asked = request('groups.history', { groupId: opened, channelId, before: String(BigInt(lowest)), includeMeta: true, ...askSent(slot) })
        // A refusal has the channel read anew, also one that comes once the fill ended (out of time or otherwise).
        asked.catch(reason => { if (refused(codeOf(reason))) recheck(f) })
        try {
          older = await within(asked, left)
        } catch (reason) {
          // Anything but a refusal ends the fill as it is.
          if (!current() || refused(codeOf(reason))) return
          break
        }
        if (!current()) return
        if (older?.groupId !== opened || older.channelId !== channelId || !Array.isArray(older.messages)) break
        if (older.messages.every(isMessage)) older = { ...older, messages: pageMessages(slot, older) }
        stored.current?.accept(older)
        // Its head may be from before a message read since.
        accept(givenBy({ ...older, head: undefined }))
        // Retention that moved up removes what it covers everywhere, also when the page has no messages.
        retain(f, counter(older.floor))
        // A newer read replaced the newest end meanwhile: go on below it.
        if (f.run.messages[0]?.sequence !== lowest) continue
        const page = older.messages
        if (!page.length || !isRun(page) || BigInt(page.at(-1)!.sequence) >= BigInt(lowest)) break
        const longer = joinHistory(page, f.run)
        if (!longer) break
        f.run = longer
        if (settle(f, false)) return
      }
      if (current()) settle(f, true)
    }
    /** Shows and saves `known` joined to the newest messages when the two connect, else reads older pages to close the gap. */
    const join = (known: Message[], page: History, owner: Fill['owner'], first: boolean) => {
      const joined = joinHistory(known, page)
      if (joined) {
        setMessages(joined.messages)
        owner.save(joined.messages)
        return
      }
      // A gap is never hidden: what the person reads stays until older pages reach it, or the newest page shows alone. A
      // chat that just opened shows the newest page at once, as the desktop.
      const f: Fill = { base: known, newest: page, run: page, pages: 0, deadline: Date.now() + GAP_MS, showing: first, floor: 0n, owner }
      fill.current = f
      stopEarlier()
      if (first) setMessages(page.messages)
      owner.save(page.messages)
      retain(f, counter(page.floor))
      // What the person reads stays only a moment: older pages go over the network, so after that the newest page shows
      // alone, as when the pages do not connect, and the fill goes on. Pages that connect within it show joined at once.
      if (!first) f.timer = setTimeout(() => {
        if (fill.current !== f || f.showing || !live.current || f.owner.order <= readFloor) return
        f.showing = true
        setMessages(f.newest.messages)
      }, GAP_SHOW_MS)
      // Whatever goes wrong ends the fill with the newest messages alone.
      void fillGap(f, groupId).catch(() => {
        if (fill.current !== f) return
        endFill()
        if (live.current) setMessages(f.newest.messages)
      })
    }
    /** The messages saved before the restart came. The live ones, when they were first, are shown and saved already. */
    const joinStored = (saved: Message[], floor: string) => {
      const known = shownMessages.current, newest = newestRun.current
      if (!newest) {
        // Nothing from the computer yet: what an earlier chat of this channel saved since may show.
        return setMessages(known?.length ? joinHistory(saved, { head: known.at(-1)!.sequence, messages: known })?.messages ?? known : saved)
      }
      if (newest.owner.order <= readFloor) return
      const f = fill.current
      if (f) {
        // A gap above the first live messages is being closed: these go under them, to show and be saved with them.
        const longer = joinHistory(saved, { head: f.base.at(-1)?.sequence ?? '0', floor, messages: f.base })
        if (!longer) return
        f.base = longer.messages
        if (!f.showing) setMessages(f.base)
        return
      }
      join(saved, { head: newest.head, floor, messages: newest.messages }, newest.owner, true)
    }
    // Asked for before the computer is, and never waited for: its answer shows and counts at once.
    if (cache && stored.current === undefined) {
      const reading = lost.has(slot) ? undefined : storedMessages(cache, key)
      stored.current = reading ?? null
      // Lost before they came, also with no chat of the channel open: they are from before the loss.
      const gone = (where: string, lostNow: boolean) => { if (where === slot && lostNow) reading?.drop() }
      if (reading) lostListeners.add(gone)
      void reading?.ready.then(() => {
        lostListeners.delete(gone)
        if (stored.current !== reading) return
        stored.current = null
        const saved = reading.standing()
        if (saved) joinStored(saved, String(reading.floor))
      })
    }
    let asked: { clientMessageIds?: string[] }
    // Sends that began after this read was asked for may be on its page with no name: messages of one's own not known yet.
    const missed = (page: Reply<'groups.open'>) => {
      const since = outbox.unsure(slot).filter(id => !asked.clientMessageIds?.includes(id))
      const unknown = since.length > 0 && Array.isArray(page?.messages) && page.messages.some(message => isMessage(message) && isOwn(message, me.current)
        && !writtenAs.has(message.messageId) && !shownMessages.current?.some(known => known.messageId === message.messageId))
      return unknown ? outbox.list(slot).filter(one => since.includes(one.input.clientMessageId)) : []
    }
    const opening = (async () => {
      for (;;) {
        asked = askSent(slot)
        const page = await request('groups.open', { groupId, channelId, includeMeta: true, ...asked })
        // Read again before it shows, or they would be there twice. Not while one is on its way, which can take long.
        const now = stale() ? [] : missed(page)
        if (!now.length || now.some(one => one.state === 'sending')) return page
      }
    })()
    const over = () => openings.current.delete(opening)
    openings.current.add(opening)
    void opening.finally(over).catch(noop)
    const take = (page: Reply<'groups.open'>) => {
      if (stale()) return
      // Checked before it counts as an answer: a page that is not one is a failed read.
      if (page.groupId !== groupId || page.channelId !== channelId
        || !Array.isArray(page.messages) || !page.messages.every(isMessage)) throw new Error()
      // The chat's first answer: nothing of the conversation is being read yet, only what was saved.
      const first = shown.current === 0
      shown.current = read
      // Also one that was given up on, and came after all.
      if (read === ownReads.current) setLoadFailed(false)
      // Allowed again: posting is back, with what was written. Unless a newer refusal came meanwhile, from any screen or
      // a send: then this answer is of a channel no longer readable, and nothing of it shows or is saved.
      if (!channelAnswered(groupId, channelId, order) && lost.has(slot)) return takeAway()
      setRefusedNow(lost.has(slot))
      setAnswers(n => n + 1)
      held.current = false
      heardFloor(counter(page.floor))
      toldGroupAnswered(groupId)
      page = { ...page, messages: pageMessages(slot, page) }
      stored.current?.accept(page)
      accept(givenBy(page))
      const owner: Fill['owner'] = {
        order,
        save(list) {
          newestRun.current = { head: page.head, messages: list, owner }
          save(list)
        },
      }
      const pending = fill.current && fill.current.owner.order > readFloor ? fill.current : undefined
      if (pending) {
        // A gap is being filled: this page moves its newest end. A message newer than what that end had shows at once,
        // with the newest messages it belongs to; what was shown before comes back when the older pages reach it.
        const newer = counter(page.messages.at(-1)?.sequence) > counter(pending.newest.messages.at(-1)?.sequence)
        pending.newest = joinHistory(pending.newest.messages, page) ?? page
        pending.run = joinHistory(pending.run.messages, page) ?? page
        pending.owner = owner
        pending.showing ||= newer
        retain(pending, counter(page.floor))
        if (settle(pending, false)) return
        if (pending.showing) setMessages(pending.newest.messages)
        owner.save(pending.newest.messages)
        return
      }
      endFill()
      join(shownMessages.current ?? [], page, owner, first)
    }
    // A read that never answers holds back neither the next one nor older pages. Should its answer or its refusal come
    // after all, it counts in its order, as any.
    const show = (page: Reply<'groups.open'>) => {
      const again = missed(page).length > 0
      take(page)
      if (again && !stale()) readSoon()
    }
    await within(opening.then(show).catch(fail), READ_MS).catch(() => {
      over()
      if (live.current && read === ownReads.current) setLoadFailed(true)
    })
  }, [request, groupId, channelId, setMessages, accept, takeAway, shownMessages, writtenAs])
  useEffect(() => { void load() }, [load])
  // Only closing the chat ends a fill on its way: another channel or sign-in opens a chat of its own (both are keys of
  // the screen), and a new `request` for the same sign-in keeps the fill going.
  useEffect(() => endFill, [])
  // Lost from anywhere (a send refused in an earlier chat, another screen, the list): the history goes now, and no read
  // already on its way brings it back.
  useEffect(() => {
    const listener = (gone: string, lostNow: boolean) => {
      if (gone !== slot || !live.current) return
      // Allowed again by a newer answer elsewhere: read the channel anew, as only a read of it shows its history.
      if (!lostNow) return void latest.current()
      cut.current = ownReads.current
      takeAway()
      lostTick(n => n + 1)
    }
    lostListeners.add(listener)
    return () => { lostListeners.delete(listener) }
  }, [slot, takeAway])
  // Saved messages on screen go once a refusal took this sign-in's saved copy away, also one heard by a screen opened
  // before this one. Messages the computer gave this chat stay its own to clear.
  useEffect(() => onSavedChannelGone((gone, channel) => {
    if (gone !== groupId || channel !== channelId || shown.current !== 0) return
    if (groupsScopeOf(request)?.peek(chatKey(groupId, channelId))) return
    setMessages(undefined)
  }), [request, groupId, channelId])
  // A message told of is read at once, without the list. What comes during that read is one more after it, unless the
  // person left the app meanwhile: reading marks as read, and the return reads everything anew.
  // Each read is followed by the counts, also one that failed, while more messages come, or when the sheet closed.
  const readNow = async () => {
    await load()
    recount?.(groupId)
  }
  const latest = useRef(readNow)
  latest.current = readNow
  // Asked again while a read is on its way: one more read follows it, however many times that was asked.
  const reading = useRef<'idle' | 'reading' | 'again'>('idle')
  function readSoon() {
    if (reading.current !== 'idle') {
      reading.current = 'again'
      return
    }
    void (async () => {
      do {
        reading.current = 'reading'
        await latest.current()
      } while (live.current && (reading.current as string) === 'again' && document.visibilityState === 'visible')
      reading.current = 'idle'
    })()
  }
  const soon = useRef(readSoon)
  soon.current = readSoon
  useEffect(() => hear?.(groupId, channelId, event => {
    if (event?.reason === 'reaction') reactionsOf(groupId, channelId).changed(event)
    else soon.current()
  }), [hear, groupId, channelId])
  const reactions = useChannelReactions({
    groupId, channelId, me: group.myMemberId, request, reacts, may: writable && !refusedNow, messages, answers, timeline, hold, keep,
  })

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

  /** Whether messages older than those shown can still be read: not past the start of the channel or retention. */
  const olderLeft = (list = shownMessages.current) => {
    const lowest = list?.[0]?.sequence
    if (!lowest || !/^\d+$/.test(lowest) || lowest === startsAt.current) return false
    return BigInt(lowest) > 1n && BigInt(lowest) > retention.current + 1n
  }
  /** Shows a longer run of the chat's messages, and saves its newest as the read that last answered would. */
  const showLonger = (list: Message[]) => {
    setMessages(list)
    const run = newestRun.current
    if (run && run.owner.order > readFloor) run.owner.save(list)
  }
  /**
   * Reads the page of messages before the oldest shown, as the person scrolls up to them, and joins it under them. One at
   * a time, and only after a read of the channel answered. An answer after a sign-out, the app leaving the screen, a fill
   * or a refusal shows nothing; one that does not join with no gap shows nothing either, and says it could not load.
   */
  function readEarlier() {
    const list = shownMessages.current, run = newestRun.current
    if (!live.current || paging.current || fill.current || held.current || lost.has(slot) || !list?.length
      || !run || run.owner.order <= readFloor || document.visibilityState !== 'visible' || !olderLeft(list)) return
    const lowest = list[0]!.sequence, { owner } = run
    const token = {}
    paging.current = token
    setEarlier('loading')
    const asked = request('groups.history', { groupId, channelId, before: lowest, includeMeta: true, ...askSent(slot) })
    // As for a gap: a refusal decides nothing by itself, as a read that answered after it may have allowed the channel.
    // The channel is read anew, which loses it with every other refusal or shows it is still there.
    asked.catch(reason => {
      if (!refused(codeOf(reason)) || !live.current || owner.order <= readFloor) return
      held.current = true
      if (paging.current === token) stopEarlier()
      soon.current()
    })
    const mine = () => {
      if (paging.current !== token) return false
      paging.current = undefined
      return live.current && owner.order > readFloor
    }
    void within(asked, READ_MS).then(older => {
      if (!mine()) return
      if (fill.current) return setEarlier('idle')
      if (older?.groupId !== groupId || older.channelId !== channelId || !Array.isArray(older.messages)) return setEarlier('failed')
      if (older.messages.every(isMessage)) older = { ...older, messages: pageMessages(slot, older) }
      stored.current?.accept(older)
      // Its head may be from before a message read since.
      accept(givenBy({ ...older, head: undefined }))
      // Retention that moved up removes what it covers at once, also when the page has no messages.
      const floor = counter(older.floor)
      let now = shownMessages.current ?? []
      const retained = floor > retention.current
      if (retained) {
        heardFloor(floor)
        now = now.filter(m => counter(m.sequence) > floor)
      }
      const done = (state: 'idle' | 'failed') => {
        if (retained) showLonger(now)
        setEarlier(state)
      }
      // What shows begins elsewhere now: the next scroll reads from there.
      if (now[0]?.sequence !== lowest) return done('idle')
      const page = older.messages
      if (!page.length) {
        startsAt.current = lowest
        return done('idle')
      }
      if (!isRun(page) || BigInt(page.at(-1)!.sequence) >= BigInt(lowest)) return done('failed')
      const longer = joinHistory(page, { head: now.at(-1)!.sequence, ...(retention.current ? { floor: String(retention.current) } : {}), messages: now })
      if (!longer) return done('failed')
      showLonger(longer.messages)
      setEarlier('idle')
    }, reason => {
      if (!mine()) return
      // Refused: the channel is read anew (above).
      setEarlier(refused(codeOf(reason)) || codeOf(reason) === UNSEEN ? 'idle' : 'failed')
    })
  }
  const earlierNow = useRef(readEarlier)
  earlierNow.current = readEarlier
  const earlierFailed = useRef(false)
  earlierFailed.current = earlier === 'failed'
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
    const ask = () => { if (earlierFailed.current === false) earlierNow.current() }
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
  // Leaving the app lets go of a page on its way: its answer shows nothing.
  useEffect(() => {
    const left = () => { if (document.visibilityState !== 'visible' && paging.current) stopEarlier() }
    document.addEventListener('visibilitychange', left)
    return () => document.removeEventListener('visibilitychange', left)
  }, [])

  const drawn = useRef(messages)
  drawn.current = messages
  useEffect(() => onSend((where, taken) => {
    if (where !== slot || !taken) return
    if (!drawn.current?.some(message => message.messageId === taken.messageId)) writtenAs.set(taken.messageId, taken.input.clientMessageId)
    // At once, as `unsent` lets go of it: else its row would go for a moment, and slide in anew.
    flushSync(() => setSent(list => [...list, taken]))
    if (!taken.copy) void load()
  }), [slot, load, writtenAs])
  // One found on a page waits only below what is older: once newer messages show, it shows in its place among them or not.
  // So does any that is older than all that shows.
  const waits = ({ messageId, sequence, copy }: Delivered) => !messages?.some(message => message.messageId === messageId)
    && !(messages?.length && counter(messages.at(copy ? -1 : 0)!.sequence) > counter(sequence))
  useEffect(() => setSent(list => (list.every(waits) ? list : list.filter(waits))), [messages, sent])
  /** Why a message that names these bots reaches one of them no more. */
  const goneBot = (mentions: readonly string[]) => {
    const here = new Set(channelBots(group, channel).map(bot => bot.botId)), gone = mentions.find(id => !here.has(id))
    return gone && `${group.bots.find(bot => bot.botId === gone)?.name ?? 'A bot you mention'} is no longer in #${channel.name}`
  }
  const outgoing: Outgoing[] = [
    ...sent.filter(waits).map(({ input, files, since, messageId, sequence }): Outgoing => ({ id: input.clientMessageId, messageId, text: input.text, mentions: input.mentions, files, since, state: 'sent', at: sequence })),
    ...unsent.map(({ input, files, since, state, maybe, before }): Outgoing => ({
      id: input.clientMessageId, text: input.text, mentions: input.mentions, files, since, state, maybe, at: before,
      waiting: state === 'sending' && silent, why: state === 'failed' ? goneBot(input.mentions) : undefined,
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
  const eligible = useMemo(() => new Set((messages ?? []).filter(m => !isTransferControl(m.text) && !questions.told.has(m.messageId)).map(m => m.messageId)), [messages, questions])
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
  const goToRead = (key: string) => {
    const id = messages?.find(one => key === `group:${groupId}:${channelId}:${one.messageId}`)?.messageId
    return id && (() => {
      const row = timeline.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`)
      if (!row) return
      bringInView(row, timeline.current)
      lightUp(row)
    }) || undefined
  }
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
  useLayoutEffect(() => { land() }, [states, loadFailed, land])
  // What is selected keeps the chat in place until that ends.
  selected.current = selection.textOf ? [selection.textOf] : [...selection.ids]
  const selecting = selection.selecting || !!selection.textOf
  useLayoutEffect(() => { if (!selecting) letGoOfPlace() }, [selecting, letGoOfPlace])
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
  const oldestShown = shownMessages.current?.[0]?.sequence
  const moreEarlier = !!messages?.length && !refusedNow && olderLeft()
  const removed = !moreEarlier && !!oldestShown && /^\d+$/.test(oldestShown) && retention.current > 0n && BigInt(oldestShown) <= retention.current + 1n
  const earlierLine = !messages?.length || refusedNow || (!moreEarlier && !removed && earlier === 'idle') ? null : (
    <div className="mg-earlier">
      <span role="status">{earlier === 'loading' ? <LoadingEarlier /> : earlier === 'failed' ? 'Couldn’t load earlier messages' : removed ? 'Older messages were removed.' : ''}</span>
      {earlier === 'failed' && <> · <button type="button" onClick={() => { setEarlier('idle'); readEarlier() }}>Retry</button></>}
      {earlier === 'idle' && moreEarlier && <button type="button" className="mg-earlier__load" onClick={readEarlier}>Load earlier messages</button>}
    </div>
  )
  // A channel no longer readable stops what is read aloud of it.
  useEffect(() => { if (refusedNow) playback.stop() }, [refusedNow])
  return (
    <SpeechProvider speech={refusedNow ? undefined : speech} scope={`group:${slot}`}>
    <MessageSelectionContext.Provider value={selectionContext}>
      <div className="mg-chat__timeline" ref={timeline}>
        {loadFailed && !(quiet && messages) && <><Notice>Could not load messages.</Notice><Button onClick={() => void readNow()}>Reload messages</Button></>}
        {!messages && !loadFailed && <p role="status">Loading messages…</p>}
        {earlierLine}
        {/* What was written here shows, with Retry and Remove, also while the history could not be read. */}
        {(messages || (!refusedNow && outgoing.length > 0)) && <GroupMessages messages={messages ?? []} people={group} outgoing={outgoing} writtenAs={writtenAs}
          writable={takes && canPost}
          onRetry={id => { if (takes && canPost) outbox.retry(slot, id) }}
          onRemove={id => outbox.remove(slot, id)}
          questions={questions} files={files} {...(reactions ? { reactions } : {})} />}
      </div>
      {/* Away from the newest messages: one tap goes back to them, as in a bot's chat. Gone once there, and while
          messages are selected: a tap outside them only lets go of them. */}
      {away && !selecting && !refusedNow && !!messages?.length && (
        <div className="mg-chat__jump">
          <button type="button" onClick={goToEnd}><ArrowDown size={14} aria-hidden />Go to latest</button>
        </div>
      )}
      {/* What is read aloud shows its bar whatever the box shows: admins only, or nothing more to post. */}
      {!refusedNow && <div className="mg-chat__playing"><ReadAloudBar goTo={goToRead} /></div>}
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
        {...(reactions?.react ? { reactions: { mine: reactions.mine, react: reactions.react } } : {})}
        {...(replyable ? { onReply: (message: SelectedMessage) => replyTo(message.id) } : {})}
        {...(replyable && secret.offered ? { onAskPrivately: (message: SelectedMessage) => secret.ask(message.id) } : {})} />
    </MessageSelectionContext.Provider>
    </SpeechProvider>
  )
}
