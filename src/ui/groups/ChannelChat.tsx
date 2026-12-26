import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, Notice } from '../components/primitives'
import { Composer, handedOverSince, type DictationMark, type SendResult } from '../components/Composer'
import { COMPOSER_HANDOVER_EVENT } from '../lib/composerPrefs'
import { LazyBotFace } from '../bots/face/LazyBotFace'
import { useSpeechComputerOffComputer, useSpeechOffComputer } from '../hooks/connection'
import type { TaggableBot } from '../lib/composerText'
import { parseWireBotLook } from './groupLooks'
import { messageText, operationId, type ChannelInfo, type GroupInfo, type Message, type Reply, type Request, type Send } from './contract'
import { GroupMessages, isOwn, isTransferControl, senderName, type Answering, type Outgoing } from './GroupMessages'
import { groupQuestionsOf } from './GroupQuestionCard'
import { groupAnswerText, type GroupAnswer } from './groupQuestions'
import { MessageSelectionBar, MessageSelectionContext, useMessageSelection, type SelectedMessage } from '../components/MessageSelection'
import { readAloud as playback, ReadAloudBar, SpeechProvider } from '../speech/readAloud'
import { SelectionActions } from '../components/SelectionReplyButton'
import { isActiveBot, mentionedBots, mentionList, outsideBots } from './mentions'
import { codeOf, isRefusal, UNSEEN } from './problems'
import { above, GAP_MS, GAP_PAGES, GAP_SHOW_MS, isRun, joinHistory, type History } from './history'
import type { Directory } from './useGroups'
import { cachedMessages, chatKey, forgetSavedChannel, groupsScopeOf, onSavedChannelGone, savedChat, toldGroupAnswered } from '../../connection/groupsCache'

// The person may no longer read the channel.
const refused = (code: string) => isRefusal(code) || code === 'signed_out' || code === 'closed'
// The same for an older page, but for `unknown_operation`: for these calls it only ever names an unknown operation ID,
// and an older build that does not know `groups.history` says `unsupported` (native) or `invalid_request` (Plus).
// Should one ever say `unknown_operation` for the method, the channel must not be lost for it.
const refusedOlder = (code: string) => code !== 'unknown_operation' && refused(code)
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

type Pending = { input: Send; busy: boolean; maybe?: boolean }
/** The desktop's reply quote: `> Sender: ` on the first line, `> ` on the rest, then a blank line. */
export function replyQuote(sender: string, text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  return lines.map((line, index) => (index === 0 ? `> ${sender}: ${line}` : `> ${line}`)).join('\n') + '\n\n'
}
const noop = () => {}
// The client message ID of each answer not yet known to be sent, by channel, the question's message, bot and words:
// answering the same again (after no word came back) can never post it twice. Each stays until its answer is confirmed,
// or the person signs out.
const answering = new Map<string, string>()
// Answers begun before the last sign-out or change of person are of no one now: their outcome changes nothing.
let answerEpoch = 0
// An answer on its way, by attempt: the same answer given again meanwhile (the chat opened again) waits for it, so two
// requests under one ID never end differently.
const answersOnTheirWay = new Map<string, Promise<string | undefined>>()

// Unconfirmed sends by Group and channel. Module scope keeps the client
// message ID across sheet remounts, so a retry can never post twice.
const unconfirmed = new Map<string, Send>()
// Unsent text by Group and channel, so leaving for the channel's info or the list and coming back keeps it.
const drafts = new Map<string, string>()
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
function markLost(slot: string) {
  lost.add(slot)
  for (const listener of [...lostListeners]) listener(slot, true)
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
  if (lost.delete(slot)) for (const listener of [...lostListeners]) listener(slot, false)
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
/** Forget every unconfirmed send and draft, on sign-out or another person signing in, and between tests. */
// Open chats end what they were doing for the person who signed out.
const signOutListeners = new Set<() => void>()
export function forgetUnconfirmedSends() {
  for (const listener of [...signOutListeners]) listener()
  unconfirmed.clear()
  answering.clear()
  answersOnTheirWay.clear()
  answerEpoch++
  drafts.clear()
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
  for (const key of new Set([...drafts.keys(), ...unconfirmed.keys()])) if (key.startsWith(groupId + '/')) markLost(key)
}
/**
 * What the person wrote in a channel they may no longer read: a send that may not have gone, or their draft. `draft`: words
 * written after that send, as the box empties when a message goes.
 */
export function keptText(groupId: string, channelId: string): { text: string; uncertain: boolean; draft?: string } | undefined {
  const slot = slotOf(groupId, channelId)
  if (!lost.has(slot)) return undefined
  const send = unconfirmed.get(slot)?.text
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
  return !!(draftOf(slot) || unconfirmed.get(slot)?.text)
}
/** The person removed what they wrote in a channel they may no longer read. The channel stays refused. */
export function removeKept(groupId: string, channelId: string) {
  const slot = slotOf(groupId, channelId)
  drafts.delete(slot)
  dictatedOn.delete(slot)
  sending.delete(slot)
  unconfirmed.delete(slot)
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
      {kept.uncertain && <p>This message may not have been sent.</p>}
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

// Channel history and composer. A send keeps its client message ID until it
// succeeds or is discarded, so a retry after a timeout cannot post twice.
export function ChannelChat({ group, channel, request, hear, recount, writable }: {
  group: GroupInfo; channel: ChannelInfo; request: Request; hear?: Directory['hear']; recount?: Directory['recount']; writable: boolean
}) {
  const { groupId } = group, { channelId } = channel
  // The messages saved on this phone show at once; each read joins its page to what is shown. Not for a channel refused
  // since: only a newer read that allows it shows its history again.
  const [messages, setShown] = useState<Message[] | undefined>(() =>
    lost.has(slotOf(groupId, channelId)) ? undefined : cachedMessages(groupsScopeOf(request)?.peek(chatKey(groupId, channelId))))
  // What is shown, at once: a read that answers before the screen draws joins to it.
  const shownMessages = useRef(messages)
  const setMessages = useCallback((next: Message[] | undefined) => {
    shownMessages.current = next
    setShown(next)
  }, [])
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
  // A send not confirmed. Found again on opening the chat, it may have gone before the chat closed.
  const [pending, setPendingState] = useState<Pending | undefined>(() => {
    const input = unconfirmed.get(slot)
    return input && { input, busy: false, maybe: true }
  })
  function setPending(next?: Pending) {
    if (next) unconfirmed.set(slot, next.input)
    else unconfirmed.delete(slot)
    setPendingState(next)
  }
  const live = useRef(true)
  useEffect(() => () => { live.current = false }, [])
  // The newest message stays in sight, as in any chat.
  const timeline = useRef<HTMLDivElement>(null)

  // A read counts unless a later one was shown before it ended. Waiting for the newest would show nothing for as long
  // as messages keep coming.
  const ownReads = useRef(0)
  const shown = useRef(0)
  // Reads begun before the channel was lost from elsewhere: their answers show nothing.
  const cut = useRef(0)
  const [, lostTick] = useState(0)
  // A gap being filled with older pages. One at a time: a newer read moves its newest end instead of starting another.
  const fill = useRef<Fill>()
  const endFill = () => {
    clearTimeout(fill.current?.timer)
    fill.current = undefined
  }
  useEffect(() => {
    signOutListeners.add(endFill)
    return () => { signOutListeners.delete(endFill) }
  }, [])
  // Reads of the channel on their way. No older page is asked for meanwhile: native answers one call at a time.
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
        // Nothing read before it stays or comes back; what the person wrote does, to copy or remove.
        shown.current = read
        endFill()
        setMessages(undefined)
        setRefusedNow(true)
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
        const asked = request('groups.history', { groupId: opened, channelId, before: String(BigInt(lowest)), includeMeta: true })
        // A refusal has the channel read anew, also one that comes once the fill ended (out of time or otherwise).
        asked.catch(reason => { if (refusedOlder(codeOf(reason))) recheck(f) })
        try {
          older = await within(asked, left)
        } catch (reason) {
          // Anything but a refusal ends the fill as it is.
          if (!current() || refusedOlder(codeOf(reason))) return
          break
        }
        if (!current()) return
        if (older?.groupId !== opened || older.channelId !== channelId || !Array.isArray(older.messages)) break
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
    try {
      const opening = request('groups.open', { groupId, channelId, includeMeta: true })
      openings.current.add(opening)
      void opening.finally(() => openings.current.delete(opening)).catch(noop)
      const page = await opening
      if (stale()) return
      if (page.groupId !== groupId || page.channelId !== channelId) throw new Error()
      // The chat's first answer: nothing of the conversation is being read yet, only what was saved.
      const first = shown.current === 0
      shown.current = read
      // Allowed again: posting is back, with what was written. Unless a newer refusal came meanwhile, from any screen or
      // a send: then this answer is of a channel no longer readable, and nothing of it shows or is saved.
      if (!channelAnswered(groupId, channelId, order) && lost.has(slot)) {
        endFill()
        setMessages(undefined)
        setRefusedNow(true)
        return
      }
      setRefusedNow(lost.has(slot))
      toldGroupAnswered(groupId)
      const owner = { order, save }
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
        save(pending.newest.messages)
        return
      }
      endFill()
      // Joined to what is shown when the two connect.
      const known = shownMessages.current ?? []
      const joined = joinHistory(known, page)
      if (joined) {
        setMessages(joined.messages)
        save(joined.messages)
        return
      }
      // Else older pages are read to close the gap, and a gap is never hidden: what the person reads stays until they
      // reach it, or the newest page shows alone. A chat that just opened shows the newest page at once, as the desktop.
      const f: Fill = { base: known, newest: page, run: page, pages: 0, deadline: Date.now() + GAP_MS, showing: first, floor: 0n, owner }
      fill.current = f
      if (first) setMessages(page.messages)
      save(page.messages)
      retain(f, counter(page.floor))
      // What the person reads stays only a moment: older pages go over the network, so after that the newest page shows
      // alone, as when the pages do not connect, and the fill goes on. Pages that connect within it show joined at once.
      if (!first) f.timer = setTimeout(() => {
        if (fill.current !== f || f.showing || !live.current || f.owner.order <= readFloor) return
        f.showing = true
        setMessages(f.newest.messages)
      }, GAP_SHOW_MS)
      // Whatever goes wrong ends the fill with the newest messages alone.
      void fillGap(f, page.groupId).catch(() => {
        if (fill.current !== f) return
        endFill()
        if (live.current) setMessages(f.newest.messages)
      })
    } catch (reason) {
      fail(reason)
    }
  }, [request, groupId, channelId, setMessages])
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
      endFill()
      setMessages(undefined)
      setRefusedNow(true)
      lostTick(n => n + 1)
    }
    lostListeners.add(listener)
    return () => { lostListeners.delete(listener) }
  }, [slot])
  // Saved messages on screen go once a refusal took this sign-in's saved copy away, also one heard by a screen opened
  // before this one. Messages the computer gave this chat stay its own to clear.
  useEffect(() => onSavedChannelGone((gone, channel) => {
    if (gone !== groupId || channel !== channelId || shown.current !== 0) return
    if (groupsScopeOf(request)?.peek(chatKey(groupId, channelId))) return
    setMessages(undefined)
  }), [request, groupId, channelId])
  // After a restart the saved messages are on disk, not yet in memory: they show unless a read came first.
  useEffect(() => {
    const cache = groupsScopeOf(request), key = chatKey(groupId, channelId)
    if (!cache || cache.peek(key)) return
    void cache.read(key).then(entry => {
      const saved = cachedMessages(entry)
      if (saved && live.current && shown.current === 0 && !lost.has(slot) && !shownMessages.current) setMessages(saved)
    }, () => {})
  }, [request, groupId, channelId])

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

  async function send(input: Send) {
    setPending({ input, busy: true })
    try {
      const receipt = await request('groups.send', input)
      // Forgotten meanwhile (sign-out, discarded, removed): its end changes nothing.
      if (unconfirmed.get(slot) !== input) return
      if (receipt.clientMessageId !== input.clientMessageId || receipt.groupId !== groupId || receipt.channelId !== channelId
        || typeof receipt.messageId !== 'string' || !receipt.messageId
        || typeof receipt.sequence !== 'string' || !/^\d+$/.test(receipt.sequence)) throw new Error()
      // Sent, it is sent, also after a refusal or once the chat closed.
      // The box emptied when it went: a draft there now was written after it, also one with the same words.
      if (!live.current) {
        unconfirmed.delete(slot)
        return
      }
      setPending(undefined)
      // Shown as sent until the channel's page has it.
      setSent(list => [...list, { input, messageId: receipt.messageId }])
      void load()
    } catch (reason) {
      if (unconfirmed.get(slot) !== input) return
      // Refused: the text stays, with a warning that it may not have been sent, and posting stops.
      const refusal = refused(codeOf(reason))
      if (refusal) {
        // As a read refused now: what was saved of the channel goes, and no read on its way brings the history back.
        loseChannelAfter(groupId, channelId, channelRead(groupId, channelId))
        forgetSavedChannel(groupsScopeOf(request), groupId, channelId)
      }
      if (!live.current) return
      if (refusal) {
        shown.current = ++ownReads.current
        setMessages(undefined)
        setRefusedNow(true)
      }
      // No answer may still mean it went: Retry sends it under the same ID, so it never posts twice.
      const code = codeOf(reason)
      setPending({ input, busy: false, maybe: code === 'timeout' || code === 'unknown' })
    }
  }

  // Sent here and taken, until the channel's page shows them.
  const [sent, setSent] = useState<{ input: Send; messageId: string }[]>([])
  useEffect(() => {
    const onPage = new Set(messages?.map(message => message.messageId))
    setSent(list => (list.some(entry => onPage.has(entry.messageId)) ? list.filter(entry => !onPage.has(entry.messageId)) : list))
  }, [messages])
  const outgoing: Outgoing[] = [
    ...sent.map((entry): Outgoing => ({ id: entry.input.clientMessageId, messageId: entry.messageId, text: entry.input.text, mentions: entry.input.mentions, state: 'sent' })),
    ...(pending ? [{ id: pending.input.clientMessageId, text: pending.input.text, mentions: pending.input.mentions, state: pending.busy ? 'sending' as const : 'failed' as const, maybe: pending.maybe }] : []),
  ]
  // Said above the box after a send it could not take, while the box holds those words: it goes as the person edits them.
  const [saidFor, setSaidFor] = useState<{ text: string; words: string }>()
  const said = saidFor && saidFor.text === text.trim() ? saidFor.words : undefined
  const speech = useSpeechOffComputer()
  const speechComputer = useSpeechComputerOffComputer()
  // The bots of this channel the `@` list offers, as the desktop's: each with its face and whether it is online.
  const taggable = useMemo((): TaggableBot[] => group.bots
    .filter(bot => isActiveBot(bot) && channel.botIds.includes(bot.botId))
    .map(bot => {
      const look = parseWireBotLook(bot.look)
      return { id: bot.botId, name: bot.name, online: bot.online, ...(look ? { face: <LazyBotFace look={look} state="idle" size={18} view="head" still /> } : {}) }
    }), [group.bots, channel.botIds])
  const outside = outsideBots(text, group, channel)
  const tooLong = !messageText(text) && /\P{White_Space}/u.test(text) && !/\p{Cs}/u.test(text)
  function composerSend(typed: string): SendResult {
    const sent = sendNow(typed)
    sendRefused.current = sent !== true
    if (sent === true) sending.delete(slot)
    return sent
  }
  function sendNow(typed: string): SendResult {
    if (pending) {
      setSaidFor({ text: typed, words: pending.busy ? 'Your last message is still on its way.' : 'Retry or remove the message that wasn’t sent first.' })
      return false
    }
    if (!writable) {
      setSaidFor({ text: typed, words: 'Messages can’t be sent right now. What you wrote stays here.' })
      return false
    }
    if (!messageText(typed)) return false
    setSaidFor(undefined)
    void send({ groupId, channelId, clientMessageId: operationId(), text: typed, mentions: mentionedBots(typed, group, channel) })
    return true
  }

  const canPost = !channel.adminsOnly || group.role !== 'member'
  // A long press selects messages, as in a bot's chat: Reply (where one may post), Copy, Share, Read aloud (someone
  // else's) and Select text. Only messages the channel's page has; not one on its way.
  // The channel's bots' questions, their answers and what the bots said became of them.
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
  // An answer to a bot's question is a message of its own that mentions that bot, as the desktop sends it, apart from
  // what is being written in the box. Its message ID once it is known to be sent.
  async function answerBot(botId: string, askedIn: string, answer: GroupAnswer): Promise<string | undefined> {
    const text = groupAnswerText(answer)
    if (!writable || !canPost || !messageText(text)) return undefined
    const attempt = JSON.stringify([slot, askedIn, botId, text])
    const epoch = answerEpoch
    let outcome = answersOnTheirWay.get(attempt)
    if (!outcome) {
      const sent = sendAnswer(botId, text, attempt)
      answersOnTheirWay.set(attempt, sent)
      void sent.finally(() => { if (answersOnTheirWay.get(attempt) === sent) answersOnTheirWay.delete(attempt) })
      outcome = sent
    }
    // Also after no clear word, the channel says whether it arrived: this chat reads it again, also when it only waited
    // for an answer an earlier chat sent.
    void outcome.finally(() => { if (live.current && epoch === answerEpoch) void load() })
    return outcome
  }
  async function sendAnswer(botId: string, text: string, attempt: string): Promise<string | undefined> {
    const clientMessageId = answering.get(attempt) ?? operationId()
    answering.set(attempt, clientMessageId)
    const epoch = answerEpoch
    const current = () => epoch === answerEpoch
    try {
      const receipt = await request('groups.send', { groupId, channelId, clientMessageId, text, mentions: [botId] })
      if (!current()) return undefined
      if (receipt.clientMessageId !== clientMessageId || receipt.groupId !== groupId || receipt.channelId !== channelId
        || typeof receipt.messageId !== 'string' || !receipt.messageId
        || typeof receipt.sequence !== 'string' || !/^\d+$/.test(receipt.sequence)) return undefined
      answering.delete(attempt)
      return receipt.messageId
    } catch (reason) {
      // A sign-out or another person came meanwhile: nothing of this answer is theirs.
      if (!current()) return undefined
      // Refused: as a send refused now, the channel's history goes and posting stops.
      if (refused(codeOf(reason))) {
        loseChannelAfter(groupId, channelId, channelRead(groupId, channelId))
        forgetSavedChannel(groupsScopeOf(request), groupId, channelId)
        if (live.current) {
          shown.current = ++ownReads.current
          setMessages(undefined)
          setRefusedNow(true)
        }
      }
      return undefined
    }
  }
  const answeringHere: Answering = {
    unanswerable: botId => {
      if (!group.bots.some(bot => bot.botId === botId && isActiveBot(bot)) || !channel.botIds.includes(botId)) return 'This bot is no longer here.'
      if (!canPost) return 'Only admins can answer in this channel.'
      if (!writable) return 'Answers can’t be sent right now.'
      return undefined
    },
    onAnswer: answerBot,
  }
  const readAloud = useCallback((one: SelectedMessage) => {
    const message = messages?.find(m => m.messageId === one.id)
    if (!message || isOwn(message, group.myMemberId) || !message.text.trim()) return undefined
    return { speechKey: `group:${groupId}:${channelId}:${message.messageId}`, text: message.text }
  }, [messages, group.myMemberId, groupId, channelId])
  // One's own message just written is followed to the end too, as on the desktop.
  const newest = outgoing.at(-1)?.id ?? messages?.at(-1)?.messageId
  // A send that fails later shows its Retry line in sight, unless the person scrolled up to read meanwhile.
  const newestState = outgoing.at(-1)?.state
  // Pinned to the newest while the person has not scrolled up, also when the keyboard or the sheet changes its height.
  const pinned = useRef(true)
  useEffect(() => {
    const box = timeline.current
    if (!box) return
    const follow = () => { pinned.current = box.scrollHeight - box.scrollTop - box.clientHeight < 24 }
    box.addEventListener('scroll', follow, { passive: true })
    const resized = typeof ResizeObserver === 'undefined' ? undefined
      : new ResizeObserver(() => {
        if (pinned.current) box.scrollTop = box.scrollHeight
        else if (repliedTo.current && Date.now() < repliedTo.current.until) {
          const id = repliedTo.current.id
          ;[...box.querySelectorAll<HTMLElement>('[data-message-id]')].find(row => row.dataset.messageId === id)?.scrollIntoView({ block: 'nearest' })
        }
      })
    resized?.observe(box)
    return () => {
      box.removeEventListener('scroll', follow)
      resized?.disconnect()
    }
  }, [])
  useEffect(() => {
    const box = timeline.current
    if (box) box.scrollTop = box.scrollHeight
    pinned.current = true
  }, [newest])
  useEffect(() => {
    const box = timeline.current
    if (box && pinned.current) box.scrollTop = box.scrollHeight
  }, [newestState])
  // A channel no longer readable stops what is read aloud of it.
  useEffect(() => { if (refusedNow) playback.stop() }, [refusedNow])
  return (
    <SpeechProvider speech={refusedNow ? undefined : speech} scope={`group:${slot}`}>
    <MessageSelectionContext.Provider value={selectionContext}>
      <div className="mg-chat__timeline" ref={timeline}>
        {loadFailed && <><Notice>Could not load messages.</Notice><Button onClick={() => void readNow()}>Reload messages</Button></>}
        {!messages && !loadFailed && <p role="status">Loading messages…</p>}
        {/* What was written here shows, with Retry and Remove, also while the history could not be read. */}
        {(messages || (!refusedNow && outgoing.length > 0)) && <GroupMessages messages={messages ?? []} people={group} outgoing={outgoing}
          writable={writable && canPost}
          onRetry={() => { if (pending && !pending.busy && writable && canPost) void send(pending.input) }}
          onRemove={() => setPending(undefined)}
          questions={questions}
          answering={refusedNow ? undefined : answeringHere} />}
      </div>
      {/* What is read aloud shows its bar whatever the box shows: admins only, or nothing more to post. */}
      {!refusedNow && <div className="mg-chat__playing"><ReadAloudBar /></div>}
      {/* Also where only admins post: the words of a message can be copied anywhere. */}
      {!refusedNow && <SelectionActions source={timeline} speech={speech} rules={selectionRules} />}
      {refusedNow ? <KeptText key={String(pending?.busy)} groupId={groupId} channelId={channelId} removed={() => {
        setTextState('')
        setPendingState(undefined)
      }} />
        : !canPost ? <p className="mg-chat__composer">Only admins can post in this channel.</p> : (
        <div className="mg-chat__dock">
          {(said || outside.length > 0 || tooLong) && (
            <div className="mg-chat__notices">
              {outside.length > 0 && <Notice tone="info">{`${mentionList(outside)} ${outside.length === 1 ? 'isn’t' : 'aren’t'} in #${channel.name}.`}</Notice>}
              {tooLong && <Notice tone="error">Shorten your message to send it.</Notice>}
              {said && <Notice tone="info">{said}</Notice>}
            </div>
          )}
          {/* The bot chat's box: dictation is its only voice, and Groups have no voice chat. */}
          <Composer
            key={`${slot}.${handedOver}`}
            active={false}
            sendable={writable}
            placeholder={`Message #${channel.name}`}
            initialText={text}
            {...(prefill ? { prefill } : {})}
            onTextChange={setText}
            speech={speech}
            {...(speechComputer ? { dictationComputer: speechComputer } : {})}
            onDictated={dictated}
            taggableBots={taggable}
            plainTags
            onSend={composerSend}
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
