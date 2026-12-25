import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Notice } from '../components/primitives'
import { messageText, operationId, type ChannelInfo, type GroupInfo, type Message, type Request, type Send } from './contract'
import { mentionedBots } from './mentions'
import { codeOf, isRefusal, UNSEEN } from './problems'
import type { Directory } from './useGroups'
import { cachedMessages, chatKey, forgetSavedChannel, groupsScopeOf, onSavedChannelGone, savedChat, toldGroupAnswered } from '../../connection/groupsCache'

// The person may no longer read the channel.
const refused = (code: string) => isRefusal(code) || code === 'signed_out' || code === 'closed'

// Unconfirmed sends by Group and channel. Module scope keeps the client
// message ID across sheet remounts, so a retry can never post twice.
const unconfirmed = new Map<string, Send>()
// Unsent text by Group and channel, so leaving for the channel's info or the list and coming back keeps it.
const drafts = new Map<string, string>()
// Channels this person may no longer read. What they wrote there stays, for them to copy or remove; nothing else does.
const lost = new Set<string>()
const slotOf = (groupId: string, channelId: string) => groupId + '/' + channelId
// Reads of each channel in order, by any screen: a refusal of a read older than one that already answered changes nothing.
const reads = new Map<string, { begun: number; answered: number }>()
const orderOf = (slot: string) => reads.get(slot) ?? reads.set(slot, { begun: 0, answered: 0 }).get(slot)!
/** A read of a channel begins; its number orders it against the others. */
export function channelRead(groupId: string, channelId: string) {
  return ++orderOf(slotOf(groupId, channelId)).begun
}
/** A read of a channel answered: posting is back unless a newer read already answered otherwise. */
export function channelAnswered(groupId: string, channelId: string, read: number) {
  const order = orderOf(slotOf(groupId, channelId))
  if (read < order.answered) return
  order.answered = read
  lost.delete(slotOf(groupId, channelId))
}
/** A read of a channel was refused: the channel is lost, unless a newer read already answered. */
export function loseChannelAfter(groupId: string, channelId: string, read: number) {
  if (read < orderOf(slotOf(groupId, channelId)).answered) return false
  lost.add(slotOf(groupId, channelId))
  return true
}
/** Forget every unconfirmed send and draft, on sign-out or another person signing in, and between tests. */
export function forgetUnconfirmedSends() {
  unconfirmed.clear()
  drafts.clear()
  lost.clear()
  reads.clear()
}
/**
 * Access to a channel, or to every channel of a Group, was refused. What the person wrote there is not thrown away:
 * it stays, to copy or remove, while posting there stops until a read shows the channel again.
 */
export function loseChannel(groupId: string, channelId?: string) {
  if (channelId) return void lost.add(slotOf(groupId, channelId))
  for (const key of new Set([...drafts.keys(), ...unconfirmed.keys()])) if (key.startsWith(groupId + '/')) lost.add(key)
}
/** What the person wrote in a channel they may no longer read: their draft, or a send that may not have gone. */
export function keptText(groupId: string, channelId: string): { text: string; uncertain: boolean } | undefined {
  const slot = slotOf(groupId, channelId)
  if (!lost.has(slot)) return undefined
  const send = unconfirmed.get(slot)
  const text = send?.text ?? drafts.get(slot)
  return text ? { text, uncertain: !!send } : undefined
}
/** Whether the person wrote something in a channel that is not sent yet: a draft, or a send that may not have gone. */
export function hasText(groupId: string, channelId: string) {
  const slot = slotOf(groupId, channelId)
  return !!(drafts.get(slot) || unconfirmed.get(slot)?.text)
}
/** The person removed what they wrote in a channel they may no longer read. */
export function removeKept(groupId: string, channelId: string) {
  const slot = slotOf(groupId, channelId)
  drafts.delete(slot)
  unconfirmed.delete(slot)
  lost.delete(slot)
}

/** What the person wrote in a channel they may no longer read, with Copy and an explicit Remove. */
export function KeptText({ groupId, channelId, removed }: { groupId: string; channelId: string; removed?(): void }) {
  const [kept, setKept] = useState(() => keptText(groupId, channelId))
  const [copied, setCopied] = useState(false)
  if (!kept) return <p className="mg-chat__composer">You can’t post here any more.</p>
  return (
    <div className="mg-chat__composer mg-kept">
      <Notice>{kept.uncertain ? 'You can’t post here any more. This message may not have been sent.' : 'You can’t post here any more. What you wrote is still here.'}</Notice>
      <textarea aria-label="What you wrote" value={kept.text} readOnly rows={2} />
      <Button type="button" onClick={() => {
        void navigator.clipboard?.writeText(kept.text).then(() => setCopied(true), () => setCopied(false))
      }}>{copied ? 'Copied' : 'Copy'}</Button>
      <Button type="button" variant="ghost" onClick={() => {
        removeKept(groupId, channelId)
        setKept(undefined)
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
  // The messages saved on this phone show at once; the read below replaces them.
  const [messages, setMessages] = useState<Message[] | undefined>(() => cachedMessages(groupsScopeOf(request)?.peek(chatKey(groupId, channelId))))
  const [loadFailed, setLoadFailed] = useState(false)
  // The last read was refused: no posting until a later read shows the channel again, whatever else was read before.
  const slot = slotOf(groupId, channelId)
  const [refusedNow, setRefusedNow] = useState(() => lost.has(slot))
  const [text, setTextState] = useState(() => drafts.get(slot) ?? '')
  function setText(next: string) {
    if (next) drafts.set(slot, next)
    else drafts.delete(slot)
    setTextState(next)
  }
  const [pending, setPendingState] = useState<{ input: Send; busy: boolean } | undefined>(() => {
    const input = unconfirmed.get(slot)
    return input && { input, busy: false }
  })
  function setPending(next?: { input: Send; busy: boolean }) {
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
  const load = useCallback(async () => {
    const read = ++ownReads.current
    const order = channelRead(groupId, channelId)
    setLoadFailed(false)
    const cache = groupsScopeOf(request), key = chatKey(groupId, channelId)
    const since = cache?.mark(key), under = cache?.begin()
    try {
      const page = await request('groups.open', { groupId, channelId })
      if (!live.current || read < shown.current) return
      if (page.groupId !== groupId || page.channelId !== channelId) throw new Error()
      shown.current = read
      setMessages(page.messages)
      // Allowed again: posting is back, with what was written.
      channelAnswered(groupId, channelId, order)
      setRefusedNow(lost.has(slot))
      toldGroupAnswered(groupId)
      if (cache && under !== undefined && !cache.outdated(under)) cache.write(key, savedChat(page.messages, Date.now()), since, under)
    } catch (reason) {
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
        setMessages(undefined)
        setRefusedNow(true)
      }
      if (read === ownReads.current) setLoadFailed(true)
    }
  }, [request, groupId, channelId])
  useEffect(() => { void load() }, [load])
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
      if (saved && live.current && shown.current === 0) setMessages(held => held ?? saved)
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
  useEffect(() => {
    let state: 'idle' | 'reading' | 'again' = 'idle'
    async function read() {
      do {
        state = 'reading'
        await latest.current()
      } while (live.current && (state as string) === 'again' && document.visibilityState === 'visible')
      state = 'idle'
    }
    return hear?.(groupId, channelId, () => {
      if (state === 'idle') void read()
      else state = 'again'
    })
  }, [hear, groupId, channelId])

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
      if (!live.current) {
        unconfirmed.delete(slot)
        if (drafts.get(slot) === input.text) drafts.delete(slot)
        return
      }
      setPending(undefined)
      setText('')
      void load()
    } catch (reason) {
      if (unconfirmed.get(slot) !== input) return
      // Refused: the text stays, with a warning that it may not have been sent, and posting stops.
      const refusal = refused(codeOf(reason))
      if (refusal) loseChannel(groupId, channelId)
      if (!live.current) return
      if (refusal) {
        setMessages(undefined)
        setRefusedNow(true)
      }
      setPending({ input, busy: false })
    }
  }

  const names = new Map(group.members.map(m => [m.memberId, m.name]))
  const canPost = !channel.adminsOnly || group.role !== 'member'
  const draft = pending?.input.text ?? text
  const newest = messages?.at(-1)?.messageId
  // Pinned to the newest while the person has not scrolled up, also when the keyboard or the sheet changes its height.
  const pinned = useRef(true)
  useEffect(() => {
    const box = timeline.current
    if (!box) return
    const follow = () => { pinned.current = box.scrollHeight - box.scrollTop - box.clientHeight < 24 }
    box.addEventListener('scroll', follow, { passive: true })
    const resized = typeof ResizeObserver === 'undefined' ? undefined
      : new ResizeObserver(() => { if (pinned.current) box.scrollTop = box.scrollHeight })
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
  return (
    <>
      <div className="mg-chat__timeline" ref={timeline}>
        {loadFailed && <><Notice>Could not load messages.</Notice><Button onClick={() => void readNow()}>Reload messages</Button></>}
        {!messages && !loadFailed && <p role="status">Loading messages…</p>}
        {messages && (
          <ol className="mg-messages" aria-label="Messages">
            {messages.length === 0 && <li className="mg-messages__empty">No messages yet.</li>}
            {messages.map(m => (
              <li key={m.messageId}><strong>{names.get(m.memberId) ?? 'Someone'}</strong><p>{m.text}</p></li>
            ))}
          </ol>
        )}
      </div>
      {refusedNow ? <KeptText key={String(pending?.busy)} groupId={groupId} channelId={channelId} removed={() => {
        setTextState('')
        setPendingState(undefined)
      }} />
        : !canPost ? <p className="mg-chat__composer">Only admins can post in this channel.</p> : (
        <form className="mg-chat__composer" onSubmit={event => {
          event.preventDefault()
          if (!writable || pending || !messageText(text)) return
          void send({ groupId, channelId, clientMessageId: operationId(), text, mentions: mentionedBots(text, group, channel) })
        }}>
          <textarea aria-label="Message" placeholder={`Message #${channel.name}`} rows={1} value={draft} readOnly={!!pending} onChange={e => setText(e.target.value)} />
          {pending && !pending.busy ? (
            <>
              <Notice>Not sent yet.</Notice>
              <Button type="button" disabled={!writable} onClick={() => void send(pending.input)}>Try again</Button>
              <Button type="button" variant="ghost" onClick={() => { setPending(undefined); setText('') }}>Discard</Button>
            </>
          ) : (
            <Button type="submit" disabled={!writable || !!pending || !messageText(text)}>Send</Button>
          )}
        </form>
      )}
    </>
  )
}
