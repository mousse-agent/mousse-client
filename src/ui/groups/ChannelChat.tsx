import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Button, Notice } from '../components/primitives'
import { Composer, handedOverSince, type DictationMark, type SendResult } from '../components/Composer'
import { COMPOSER_HANDOVER_EVENT } from '../lib/composerPrefs'
import { useSpeechComputerOffComputer, useSpeechOffComputer } from '../hooks/connection'
import { isMessage, messageText, operationId, type ChannelInfo, type GroupInfo, type GroupSummary, type Message, type Page, type Reply, type Request, type Send } from './contract'
import { GroupMessages, isOwn, isTransferControl, senderName, type Outgoing } from './GroupMessages'
import { groupQuestionsOf } from './GroupQuestionCard'
import { MessageSelectionBar, MessageSelectionContext, useMessageSelection, type SelectedMessage } from '../components/MessageSelection'
import { readAloud as playback, ReadAloudBar, SpeechProvider } from '../speech/readAloud'
import { SelectionActions } from '../components/SelectionReplyButton'
import { codeOf, isPassing, isRefusal, UNSEEN } from './problems'
import { placeOf, unsentOf, type Unsent, type UnsentMessages } from './unsent'
import { above, GAP_MS, GAP_PAGES, GAP_SHOW_MS, givenBy, isRun, joinHistory, READ_MS, standing, type Given, type History } from './history'
import type { Directory } from './useGroups'
import { useKeptPlace } from './useKeptPlace'
import { cachedMessages, chatKey, forgetSavedChannel, groupsScopeOf, onSavedChannelGone, savedChat, storedMessages, toldGroupAnswered, type StoredMessages } from '../../connection/groupsCache'

// The person may no longer read the channel.
const refused = (code: string) => isRefusal(code) || code === 'signed_out' || code === 'closed'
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

/**
 * `kept`: where it is saved until it is confirmed, if anywhere. `restored`: it is from before a restart or a sign-in, and
 * goes on by itself once the Groups were listed. `found`: a page had it before this attempt ended.
 */
type Pending = Omit<Unsent, 'order'> & { busy: boolean; kept?: UnsentMessages; restored?: true; found?: true }
/** The desktop's reply quote: `> Sender: ` on the first line, `> ` on the rest, then a blank line. */
export function replyQuote(sender: string, text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  return lines.map((line, index) => (index === 0 ? `> ${sender}: ${line}` : `> ${line}`)).join('\n') + '\n\n'
}
const noop = () => {}
// Unconfirmed sends by Group and channel, on their way or not sent. Module scope keeps the client message ID across
// sheet remounts, so a retry can never post twice. Each attempt is an object of its own: one no longer here was let go
// of, and its end changes nothing.
const unconfirmed = new Map<string, Pending>()
/** `copy`: the server's, when a page says it went instead of a receipt. */
type Taken = { input: Send; messageId: string; copy?: Message }
// Open chats are told of every change, also how a send ended that began in a chat closed since. `taken`: it went.
const sendListeners = new Set<(slot: string, taken?: Taken) => void>()
function setUnconfirmed(slot: string, next?: Pending, taken?: Taken) {
  if (next) unconfirmed.set(slot, next)
  else unconfirmed.delete(slot)
  for (const listener of [...sendListeners]) listener(slot, taken)
}
function onSend(listener: (slot: string, taken?: Taken) => void) {
  sendListeners.add(listener)
  return () => { sendListeners.delete(listener) }
}
/**
 * Asks the Group's client, with a page, whether the send of this channel with no answer yet is on it. The client compares
 * the signed message with its own record of the send: the same words, also from another device of this person, never count.
 */
function askSent(slot: string): { clientMessageIds?: string[] } {
  const id = unconfirmed.get(slot)?.input.clientMessageId
  return id ? { clientMessageIds: [id] } : {}
}
/**
 * The messages of a page the server gave for this channel. The send its client found on it is delivered: that is final,
 * as a receipt is, however the attempt still ends. One not found may still arrive. What the client said is kept nowhere.
 */
function pageMessages(slot: string, { messages }: Pick<Page, 'messages'>): Message[] {
  const named = messages.flatMap(({ clientMessageId, ...message }) => (clientMessageId === undefined ? [] : [{ clientMessageId, message }]))
  const attempt = unconfirmed.get(slot), found = named[0]
  if (attempt && found && named.length === 1 && !found.message.botId && found.clientMessageId === attempt.input.clientMessageId) {
    attempt.found = true
    attempt.kept?.confirmed(attempt.input.clientMessageId)
    setUnconfirmed(slot, undefined, { input: attempt.input, messageId: found.message.messageId, copy: found.message })
  }
  return named.length ? messages.map(({ clientMessageId: _, ...message }) => message) : messages
}
// Unsent text by Group and channel, so leaving for the channel's info or the list and coming back keeps it.
const drafts = new Map<string, string>()
// The computers words of a draft were dictated on. Once one changes hands the draft goes, as a thread's box of that
// computer does: the words were the last person's. A draft only typed is the Groups account's, and stays.
const dictatedOn = new Map<string, DictationMark[]>()
// How many times each channel's draft went with its dictation computer's handover, for every screen showing it.
const handedOverDrafts = new Map<string, number>()
/** Drops a channel's draft, and its marks, once it holds words dictated on a computer whose phone changed hands since. */
function dropHandedOver(slot: string) {
  if (!dictatedOn.get(slot)?.some(handedOverSince)) return
  drafts.delete(slot)
  dictatedOn.delete(slot)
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
function markLost(slot: string) {
  lost.add(slot)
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
/**
 * Forget every unconfirmed send and draft, on sign-out or another person signing in, and between tests. A send that is
 * saved stays so, for when its account is back.
 */
// Open chats end what they were doing for the person who signed out.
const signOutListeners = new Set<() => void>()
export function forgetUnconfirmedSends() {
  for (const listener of [...signOutListeners]) listener()
  for (const slot of [...unconfirmed.keys()]) setUnconfirmed(slot)
  drafts.clear()
  dictatedOn.clear()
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
  for (const key of new Set([...drafts.keys(), ...unconfirmed.keys()])) if (key.startsWith(groupId + '/')) markLost(key)
}
/**
 * What the person wrote in a channel they may no longer read: a send that may not have gone, or their draft. `draft`: words
 * written after that send, as the box empties when a message goes.
 */
export function keptText(groupId: string, channelId: string): { text: string; uncertain: boolean; draft?: string } | undefined {
  const slot = slotOf(groupId, channelId)
  if (!lost.has(slot)) return undefined
  const send = unconfirmed.get(slot)?.input.text
  const draft = draftOf(slot)
  if (send) return draft ? { text: send, uncertain: true, draft } : { text: send, uncertain: true }
  return draft ? { text: draft, uncertain: false } : undefined
}
/** Whether the channel is refused for this sign-in, until a newer read allows it again. */
export function isLost(groupId: string, channelId: string) {
  return lost.has(slotOf(groupId, channelId))
}
/** Whether the person wrote something in a channel that is not sent yet: a draft, or a send that may not have gone. */
export function hasText(groupId: string, channelId: string) {
  const slot = slotOf(groupId, channelId)
  return !!(draftOf(slot) || unconfirmed.get(slot)?.input.text)
}
/** The person takes back a send of a channel. False when it is still saved on this phone: it stays shown, as it could go. */
function removeSend(slot: string): boolean | Promise<boolean> {
  const send = unconfirmed.get(slot)
  if (!send?.kept) {
    setUnconfirmed(slot)
    return true
  }
  return removeUnsent(send.kept, send)
}
/** The same for any that is saved, also in a channel that is not listed any more. */
export async function removeUnsent(kept: UnsentMessages, { input }: Pick<Unsent, 'input'>): Promise<boolean> {
  const slot = slotOf(input.groupId, input.channelId)
  try {
    await kept.remove(input.clientMessageId)
  } catch {
    return false
  }
  if (unconfirmed.get(slot)?.input.clientMessageId === input.clientMessageId) setUnconfirmed(slot)
  return true
}
/** The person removed what they wrote in a channel they may no longer read. The channel stays refused. */
export function removeKept(groupId: string, channelId: string): boolean | Promise<boolean> {
  const slot = slotOf(groupId, channelId)
  const draft = () => {
    drafts.delete(slot)
    dictatedOn.delete(slot)
    return true
  }
  const gone = removeSend(slot)
  return typeof gone === 'boolean' ? draft() : gone.then(ok => ok && draft())
}

/**
 * Sends a message, the first time or again, and sees to what becomes of it, whichever chat is open by then. Every attempt
 * is the same request, so it never posts twice. Whether the server took it.
 */
async function deliver(request: Request, { found: _found, restored, ...message }: Pending): Promise<boolean> {
  const { input, kept } = message, { groupId, channelId, clientMessageId } = input
  const slot = slotOf(groupId, channelId)
  const attempt: Pending = { ...message, held: undefined, busy: true }
  const began = channelRead(groupId, channelId)
  setUnconfirmed(slot, attempt)
  // Its writer asked again. Should this not get saved, a restart asks them once more.
  if (message.held) void kept?.mark(clientMessageId, false, message.maybe)
  try {
    const receipt = await request('groups.send', input)
    if (receipt.clientMessageId !== clientMessageId || receipt.groupId !== groupId || receipt.channelId !== channelId
      || typeof receipt.messageId !== 'string' || !receipt.messageId
      || typeof receipt.sequence !== 'string' || !/^\d+$/.test(receipt.sequence)) throw new Error()
    kept?.confirmed(clientMessageId)
    // Forgotten meanwhile (sign-out, discarded, removed): its end changes nothing here.
    // Sent, it is sent, also after a refusal or once the chat closed.
    // The box emptied when it went: a draft there now was written after it, also one with the same words.
    if (unconfirmed.get(slot) === attempt) setUnconfirmed(slot, undefined, { input, messageId: receipt.messageId })
    return true
  } catch (reason) {
    const code = codeOf(reason)
    // No answer may still mean it went, and a conflict says nothing of an earlier attempt.
    const maybe = message.maybe || ['timeout', 'unavailable', 'unknown', 'uncertain', 'id_conflict'].includes(code) || undefined
    const held = isPassing(code) ? undefined : true as const
    if (unconfirmed.get(slot) !== attempt) {
      if (held && !attempt.found) void kept?.mark(clientMessageId, true, maybe)
      // Delivered all the same. Whether the channel may still be read is for a read of it to say, by the chat open now.
      if (attempt.found && began > readFloor && refused(code)) readAnew(slot)
      return false
    }
    // Refused: the text stays, with a warning that it may not have been sent, and posting stops.
    if (refused(code)) {
      // As a read refused now: what was saved of the channel goes, and no read on its way brings the history back.
      loseChannelAfter(groupId, channelId, channelRead(groupId, channelId))
      forgetSavedChannel(groupsScopeOf(request), groupId, channelId)
    }
    // Before its writer hears of it: from then on nothing but their Retry sends it, also after a restart.
    if (held && kept) await kept.mark(clientMessageId, true, maybe)
    // Not one found on a page, removed or left behind with its account meanwhile.
    // One from before goes on with the next list, unless it was refused.
    if (unconfirmed.get(slot) === attempt) setUnconfirmed(slot, { ...message, busy: false, held, maybe, ...(restored && !held ? { restored } : {}) })
    return false
  }
}

/**
 * The messages saved before a restart, or before this account signed out, are back in their channels, the oldest first.
 * Not those of a membership that ended, as far as `groups` tell: they would hold back what is written under the new one.
 */
export function restoreUnsent(kept: UnsentMessages, groups: readonly Pick<GroupSummary, 'groupId' | 'myMemberId' | 'unreachable' | 'discovered'>[] = []) {
  const past = ({ input, myMemberId }: Omit<Unsent, 'order'>) => groups.some(group => group.groupId === input.groupId
    && !group.unreachable && !group.discovered && group.myMemberId !== myMemberId)
  for (const [slot, message] of [...unconfirmed]) if (message.kept && !message.busy && past(message)) setUnconfirmed(slot)
  for (const message of kept.messages) {
    if (past(message)) continue
    const slot = slotOf(message.input.groupId, message.input.channelId)
    // How far the last attempt of one that was not refused came, nobody knows.
    if (!unconfirmed.has(slot)) setUnconfirmed(slot, { ...message, kept, busy: false, restored: true, maybe: message.held ? message.maybe : true })
  }
}

/**
 * Goes on with those messages once the account's Groups were listed. Each goes only to the channel and under the
 * membership it was written for, once the channel was read anew and still lets this person post. One that was refused
 * before waits for its writer. `current`: whether this is still that sign-in.
 */
export async function resumeUnsent(request: Request, groups: readonly GroupSummary[], current: () => boolean): Promise<void> {
  const kept = unsentOf(request)
  if (!kept) return
  await kept.load()
  if (!current()) return
  restoreUnsent(kept, groups)
  const places = new Map(kept.messages.flatMap(message => {
    const group = placeOf(message, groups)
    return group ? [[slotOf(message.input.groupId, message.input.channelId), group] as const] : []
  }))
  await Promise.all([...places].map(async ([slot, group]) => {
    for (;;) {
      const message = unconfirmed.get(slot)
      if (!message?.restored || message.held || message.myMemberId !== group.myMemberId) return
      const { groupId, channelId } = message.input
      const read = channelRead(groupId, channelId), before = lost.has(slot)
      try {
        const channel = await request('groups.channels.info', { groupId, channelId })
        if (channel.groupId !== groupId || channel.channelId !== channelId || (channel.adminsOnly !== false && group.role === 'member')) return
      } catch (reason) {
        if (current() && isRefusal(codeOf(reason))) {
          loseChannelAfter(groupId, channelId, read)
          forgetSavedChannel(groupsScopeOf(request), groupId, channelId)
        }
        return
      }
      // Signed out, sent by hand, removed or refused while it was read.
      if (!current() || unconfirmed.get(slot) !== message || (lost.has(slot) && !before)) return
      if (!channelAnswered(groupId, channelId, read) && lost.has(slot)) return
      if (!await deliver(request, message) || !current()) return
      // The next one of this channel.
      restoreUnsent(kept, groups)
    }
  }))
}

export const NOT_REMOVED = 'Couldn’t remove the message from this phone. Try again.'

/** What the person wrote in a channel they may no longer read, with Copy and an explicit Remove. */
export function KeptText({ groupId, channelId, removed }: { groupId: string; channelId: string; removed?(): void }) {
  // Read anew each time it is shown: the channel may be marked lost after this first showed.
  const [gone, setGone] = useState<boolean>()
  const kept = gone ? undefined : keptText(groupId, channelId)
  const [copied, setCopied] = useState(false)
  if (!kept) return <p className="mg-chat__composer">You can’t post here any more.</p>
  // Both, when words were written after a send: Remove lets go of what is shown, never of something hidden.
  const all = kept.draft ? `${kept.text}\n\n${kept.draft}` : kept.text
  return (
    <div className="mg-chat__composer mg-kept">
      <Notice>You can’t post here any more.</Notice>
      <textarea aria-label="What you wrote" value={kept.text} readOnly rows={2} />
      {kept.uncertain && <p>This message may not have been sent.</p>}
      {kept.draft && <textarea aria-label="What you were writing" value={kept.draft} readOnly rows={2} />}
      <Button type="button" onClick={() => {
        void navigator.clipboard?.writeText(all).then(() => setCopied(true), () => setCopied(false))
      }}>{copied ? 'Copied' : 'Copy'}</Button>
      {gone === false && <Notice tone="error">{NOT_REMOVED}</Notice>}
      <Button type="button" variant="ghost" onClick={() => {
        const done = (ok: boolean) => {
          setGone(ok)
          if (ok) removed?.()
        }
        const ok = removeKept(groupId, channelId)
        if (typeof ok === 'boolean') done(ok)
        else void ok.then(done)
      }}>Remove</Button>
    </div>
  )
}

// Channel history and composer. A send keeps its client message ID until it
// succeeds or is discarded, so a retry after a timeout cannot post twice.
export function ChannelChat({ group, channel, request, hear, recount, writable, placeholder = `Message #${channel.name}` }: {
  group: GroupInfo; channel: ChannelInfo; request: Request; hear?: Directory['hear']; recount?: Directory['recount']; writable: boolean; placeholder?: string
}) {
  const { groupId } = group, { channelId } = channel
  const timeline = useRef<HTMLDivElement>(null)
  // The messages saved on this phone show at once; each read joins its page to what is shown. Not for a channel refused
  // since: only a newer read that allows it shows its history again.
  // `messages` are those drawn: the chat's (`list`), unless the person reads one that these do not have for now.
  const { messages, list: shownMessages, show: setMessages, accept: keepStanding, selected, land, goToEnd, settle: letGoOfPlace } = useKeptPlace(timeline, () =>
    lost.has(slotOf(groupId, channelId)) ? undefined : cachedMessages(groupsScopeOf(request)?.peek(chatKey(groupId, channelId))))
  // After a restart the saved messages are in the phone's storage, not yet in memory. They are read once each time the
  // chat opens; null once they came, or once the person signed out before they did.
  const stored = useRef<StoredMessages | null>()
  const [loadFailed, setLoadFailed] = useState(false)
  // The last read was refused: no posting until a later read shows the channel again, whatever else was read before.
  const slot = slotOf(groupId, channelId)
  const [refusedNow, setRefusedNow] = useState(() => lost.has(slot))
  const [text, setTextState] = useState(() => draftOf(slot) ?? '')
  function setText(next: string) {
    if (next) drafts.set(slot, next)
    else {
      // By a message that went, or by the person: nothing dictated is left.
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
  // A send not confirmed, also one an earlier chat of this channel began. Not one of another membership.
  const unsent = useSyncExternalStore(onSend, () => unconfirmed.get(slot))
  const pending = unsent?.myMemberId === group.myMemberId ? unsent : undefined
  const live = useRef(true)
  useEffect(() => () => { live.current = false }, [])
  const me = useRef(group.myMemberId)
  me.current = group.myMemberId

  // Sent here and taken, until the channel's page shows them.
  const [sent, setSent] = useState<Taken[]>([])
  /** What the computer gave says some messages are gone: none of them stays, nor a send found on a page. */
  const accept = useCallback((given: Given) => {
    keepStanding(given)
    setSent(list => list.filter(({ copy }) => !copy || standing([copy], given)))
  }, [keepStanding])
  /** Refused: nothing read stays or comes back; what the person wrote does, to copy or remove. */
  const takeAway = useCallback(() => {
    endFill()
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
  // A gap being filled with older pages. One at a time: a newer read moves its newest end instead of starting another.
  const fill = useRef<Fill>()
  // The newest messages the computer gave, as last saved: what was saved before a restart joins these when it comes after
  // them.
  const newestRun = useRef<{ head: string; messages: Message[]; owner: Fill['owner'] }>()
  const endFill = () => {
    clearTimeout(fill.current?.timer)
    fill.current = undefined
  }
  useEffect(() => {
    const signedOut = () => {
      endFill()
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
    // A send that began after this read was asked for may be on its page with no name: a message of one's own not shown yet.
    const missed = (page: Reply<'groups.open'>) => {
      const [id] = askSent(slot).clientMessageIds ?? []
      return !!id && !asked.clientMessageIds?.includes(id) && Array.isArray(page?.messages) && page.messages.some(message =>
        isMessage(message) && isOwn(message, me.current) && !shownMessages.current?.some(known => known.messageId === message.messageId))
    }
    const opening = (async () => {
      for (;;) {
        asked = askSent(slot)
        const page = await request('groups.open', { groupId, channelId, includeMeta: true, ...asked })
        // Read again before it shows, or that send would be there twice. Not while it is on its way, which can take long.
        if (stale() || unconfirmed.get(slot)?.busy || !missed(page)) return page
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
      const again = missed(page)
      take(page)
      if (again && !stale()) readSoon()
    }
    await within(opening.then(show).catch(fail), READ_MS).catch(() => {
      over()
      if (live.current && read === ownReads.current) setLoadFailed(true)
    })
  }, [request, groupId, channelId, setMessages, accept, takeAway, shownMessages])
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
  useEffect(() => hear?.(groupId, channelId, () => soon.current()), [hear, groupId, channelId])

  // Which rows are messages written here. Not one drawn already as the page's: it stays the row it is.
  const [writtenAs] = useState(() => new Map<string, string>())
  const drawn = useRef(messages)
  drawn.current = messages
  useEffect(() => onSend((where, taken) => {
    if (where !== slot || !taken) return
    if (!drawn.current?.some(message => message.messageId === taken.messageId)) writtenAs.set(taken.messageId, taken.input.clientMessageId)
    setSent(list => [...list, taken])
    if (!taken.copy) void load()
  }), [slot, load, writtenAs])
  // One found on a page waits only below what is older: once newer messages show, it shows in its place among them or not.
  const waits = ({ messageId, copy }: Taken) => !messages?.some(message => message.messageId === messageId)
    && !(copy && messages?.length && counter(messages.at(-1)!.sequence) > counter(copy.sequence))
  useEffect(() => setSent(list => (list.every(waits) ? list : list.filter(waits))), [messages, sent])
  const outgoing: Outgoing[] = [
    ...sent.filter(waits).map((entry): Outgoing => ({ id: entry.input.clientMessageId, messageId: entry.messageId, text: entry.input.text, state: 'sent' })),
    ...(pending ? [{ id: pending.input.clientMessageId, text: pending.input.text, state: pending.busy ? 'sending' as const : 'failed' as const, maybe: pending.maybe }] : []),
  ]
  // Said above the box after a send it could not take, while the box holds those words: it goes as the person edits them.
  // `about`: the earlier send that held it back, in the state it was in. The words go with that state too.
  const [saidFor, setSaidFor] = useState<{ text: string; words: string; about?: Pending }>()
  const said = saidFor && saidFor.text === text.trim() && (!saidFor.about || saidFor.about === pending) ? saidFor.words : undefined
  const speech = useSpeechOffComputer()
  const speechComputer = useSpeechComputerOffComputer()
  const tooLong = !messageText(text) && /\P{White_Space}/u.test(text) && !/\p{Cs}/u.test(text)
  const waitsFor = (earlier: Pending) =>
    (earlier.busy ? 'Your last message is still on its way.' : 'Retry or remove the message that wasn’t sent first.')
  function say(typed: string, words: string, about?: Pending) {
    setSaidFor({ text: typed, about, words })
    return false
  }
  const canPost = !channel.adminsOnly || group.role !== 'member'
  const mayPost = useRef(false)
  mayPost.current = writable && canPost
  /** The box empties once this says so: when the message is saved on this phone, where it can be. */
  function composerSend(typed: string): Promise<SendResult> | SendResult {
    if (pending) return say(typed, waitsFor(pending), pending)
    if (!writable) return say(typed, 'Messages can’t be sent right now. What you wrote stays here.')
    if (!messageText(typed)) return false
    setSaidFor(undefined)
    const message = {
      // Never names a bot, whatever is typed: a bot hears only of a message that carries its ID, so `@Name` is only words.
      input: { groupId, channelId, clientMessageId: operationId(), createdAt: Date.now(), text: typed, mentions: [] },
      myMemberId: group.myMemberId, groupName: group.name, channelName: channel.name,
    }
    const kept = unsentOf(request)
    if (kept) return keepAndSend(kept, message, typed)
    void deliver(request, { ...message, busy: true })
    return true
  }
  async function keepAndSend(kept: UnsentMessages, message: Omit<Unsent, 'order'>, typed: string): Promise<SendResult> {
    const began = channelRead(groupId, channelId), handovers = handedOverDrafts.get(slot)
    try {
      await kept.load()
      if (began > readFloor) restoreUnsent(kept, [group])
      const earlier = unconfirmed.get(slot)
      if (earlier) return say(typed, waitsFor(earlier), earlier)
      await kept.save(message)
    } catch {
      return say(typed, 'Couldn’t save this message on your phone, so it wasn’t sent. Try again.')
    }
    // Signed out meanwhile: it waits for its account.
    if (began <= readFloor) return true
    dropHandedOver(slot)
    if (handedOverDrafts.get(slot) !== handovers) {
      // Dictated by the last person who had that computer: it goes, as their draft did.
      await removeUnsent(kept, message)
      return true
    }
    // Also when this chat closed meanwhile, before the box could empty.
    if (drafts.get(slot)?.trim() === typed) {
      drafts.delete(slot)
      dictatedOn.delete(slot)
    }
    if (lost.has(slot)) {
      void kept.mark(message.input.clientMessageId, true)
      setUnconfirmed(slot, { ...message, kept, busy: false, held: true })
    } else if (!mayPost.current) setUnconfirmed(slot, { ...message, kept, busy: false, restored: true })
    else void deliver(request, { ...message, kept, busy: true })
    return true
  }

  // A long press selects messages, as in a bot's chat: Reply (where one may post), Copy, Share, Read aloud (someone
  // else's) and Select text. Only messages the channel's page has; not one on its way.
  // The questions the channel's bots asked, and what the bots said became of them.
  const questions = useMemo(() => groupQuestionsOf(messages ?? []), [messages])
  const eligible = useMemo(() => new Set((messages ?? []).filter(m => !isTransferControl(m.text) && !questions.told.has(m.messageId)).map(m => m.messageId)), [messages, questions])
  const selection = useMessageSelection(slot, eligible)
  const [prefill, setPrefill] = useState<{ text: string; key: number; asWords: true }>()
  const replyable = canPost && !refusedNow
  // As the desktop's Reply: the message, quoted with who wrote it, goes into the box before what is written there. It is
  // words of the draft, so it is kept, checked and sent with them.
  // `words`: part of the message, picked with Select text; else all of it.
  // The message just replied to stays in sight while the keyboard comes up and the box grows with its quote.
  const repliedTo = useRef<{ id: string; until: number }>()
  const replyWith = useCallback((message: Message, words = message.text) => {
    repliedTo.current = { id: message.messageId, until: Date.now() + 2000 }
    const current = draftOf(slot) ?? ''
    const next = replyQuote(senderName(message, group), words) + current
    setPrefill(before => ({ text: next, key: (before?.key ?? 0) + 1, asWords: true }))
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
    () => (selection.selecting ? (messages ?? []).filter(m => selection.ids.has(m.messageId)).map(m => ({ id: m.messageId, text: m.text })) : []),
    [messages, selection],
  )
  const readAloud = useCallback((one: SelectedMessage) => {
    const message = messages?.find(m => m.messageId === one.id)
    if (!message || isOwn(message, group.myMemberId) || !message.text.trim()) return undefined
    return { speechKey: `group:${groupId}:${channelId}:${message.messageId}`, text: message.text }
  }, [messages, group.myMemberId, groupId, channelId])
  // One's own message just written is followed to the end, wherever they were, as on the desktop.
  const written = pending?.input.clientMessageId
  useLayoutEffect(() => { if (written) goToEnd() }, [written, goToEnd])
  // A send that fails later shows its Retry line in sight, unless the person scrolled up to read meanwhile.
  const newestState = outgoing.at(-1)?.state
  useLayoutEffect(() => { land() }, [newestState, land])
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
  // A channel no longer readable stops what is read aloud of it.
  useEffect(() => { if (refusedNow) playback.stop() }, [refusedNow])
  return (
    <SpeechProvider speech={refusedNow ? undefined : speech} scope={`group:${slot}`}>
    <MessageSelectionContext.Provider value={selectionContext}>
      <div className="mg-chat__timeline" ref={timeline}>
        {loadFailed && <><Notice>Could not load messages.</Notice><Button onClick={() => void readNow()}>Reload messages</Button></>}
        {!messages && !loadFailed && <p role="status">Loading messages…</p>}
        {/* What was written here shows, with Retry and Remove, also while the history could not be read. */}
        {(messages || (!refusedNow && outgoing.length > 0)) && <GroupMessages messages={messages ?? []} people={group} outgoing={outgoing} writtenAs={writtenAs}
          writable={writable && canPost} canPost={canPost}
          onRetry={() => { if (pending && !pending.busy && writable && canPost) void deliver(request, pending) }}
          onRemove={() => removeSend(slot)}
          questions={questions} />}
      </div>
      {/* What is read aloud shows its bar whatever the box shows: admins only, or nothing more to post. */}
      {!refusedNow && <div className="mg-chat__playing"><ReadAloudBar /></div>}
      {/* Also where only admins post: the words of a message can be copied anywhere. */}
      {!refusedNow && <SelectionActions source={timeline} speech={speech} rules={selectionRules} />}
      {refusedNow ? <KeptText key={String(pending?.busy)} groupId={groupId} channelId={channelId} removed={() => setTextState('')} />
        : !canPost ? <p className="mg-chat__composer">Only admins can post in this channel.</p> : (
        <div className="mg-chat__dock">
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
            sendable={writable}
            placeholder={placeholder}
            initialText={text}
            {...(prefill ? { prefill } : {})}
            onTextChange={setText}
            speech={speech}
            {...(speechComputer ? { dictationComputer: speechComputer } : {})}
            onDictated={dictated}
            onSend={composerSend}
            keepsWords
            onStop={noop}
            oneRow
          />
        </div>
      )}
      <MessageSelectionBar selection={selection} picked={picked} readAloud={readAloud}
        {...(replyable ? { onReply: (message: SelectedMessage) => replyTo(message.id) } : {})} />
    </MessageSelectionContext.Provider>
    </SpeechProvider>
  )
}
