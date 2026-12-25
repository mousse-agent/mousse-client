import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Notice } from '../components/primitives'
import { messageText, operationId, type ChannelInfo, type GroupInfo, type Message, type Request, type Send } from './contract'
import { mentionedBots } from './mentions'
import { codeOf, isRefusal, UNSEEN } from './problems'
import type { Directory } from './useGroups'
import { cachedMessages, chatKey, forgetSavedChannel, groupsScopeOf, onSavedChannelGone, savedChat } from '../../connection/groupsCache'

// The person may no longer read the channel.
const refused = (code: string) => isRefusal(code) || code === 'signed_out' || code === 'closed'

// Unconfirmed sends by Group and channel. Module scope keeps the client
// message ID across sheet remounts, so a retry can never post twice.
const unconfirmed = new Map<string, Send>()
// Unsent text by Group and channel, so leaving for the channel's info or the list and coming back keeps it.
const drafts = new Map<string, string>()
/** Forget every unconfirmed send and draft, on sign-out and between tests. */
export function forgetUnconfirmedSends() {
  unconfirmed.clear()
  drafts.clear()
  answered.clear()
}

// Every read of a channel (its details, its messages), numbered as it starts, and the newest one that answered, by
// channel: a refusal of an older read must not take away what is typed or sent under a newer one that answered.
let channelReads = 0
const answered = new Map<string, number>()
export function beginChannelRead() { return ++channelReads }
export function channelAnswered(groupId: string, channelId: string, read: number) {
  const slot = groupId + '/' + channelId
  answered.set(slot, Math.max(answered.get(slot) ?? 0, read))
}
/** Forget what was typed or unconfirmed in a channel for a refusal of read `read`, unless a newer read answered. */
export function forgetChannelAfter(groupId: string, channelId: string, read: number) {
  if ((answered.get(groupId + '/' + channelId) ?? 0) > read) return
  forgetChannel(groupId, channelId)
}
/** Forget what was typed or unconfirmed in a channel, or in every channel of a Group, once access to it is refused. */
export function forgetChannel(groupId: string, channelId?: string) {
  const slot = groupId + '/' + (channelId ?? '')
  for (const map of [drafts, unconfirmed]) {
    for (const key of [...map.keys()]) if (channelId ? key === slot : key.startsWith(slot)) map.delete(key)
  }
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
  const [refusedNow, setRefusedNow] = useState(false)
  const slot = groupId + '/' + channelId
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
  const reads = useRef(0)
  const shown = useRef(0)
  const load = useCallback(async () => {
    const read = ++reads.current, channelRead = beginChannelRead()
    setLoadFailed(false)
    const cache = groupsScopeOf(request), key = chatKey(groupId, channelId)
    const since = cache?.mark(key), under = cache?.begin()
    try {
      const page = await request('groups.open', { groupId, channelId })
      if (!live.current || read < shown.current) return
      if (page.groupId !== groupId || page.channelId !== channelId) throw new Error()
      channelAnswered(groupId, channelId, channelRead)
      shown.current = read
      setMessages(page.messages)
      setRefusedNow(false)
      if (cache && under !== undefined && !cache.outdated(under)) cache.write(key, savedChat(page.messages, Date.now()), since, under)
    } catch (reason) {
      // Refused: nothing saved of the channel stays, nor what was typed or sent there, also when the chat closed
      // meanwhile; unless a later read of it answered, whose copy survives and to which what is typed now belongs.
      if (refused(codeOf(reason))) {
        forgetSavedChannel(cache, groupId, channelId, under)
        forgetChannelAfter(groupId, channelId, channelRead)
      }
      // The return to the app opens everything anew.
      if (!live.current || read < shown.current || codeOf(reason) === UNSEEN) return
      if (refused(codeOf(reason))) {
        // Nothing read or typed before it stays or comes back, also from a send still on its way.
        shown.current = read
        setMessages(undefined)
        forgetChannel(groupId, channelId)
        setTextState('')
        setPendingState(undefined)
        setRefusedNow(true)
      }
      if (read === reads.current) setLoadFailed(true)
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
      // Forgotten meanwhile (access refused, sign-out, discarded): its end changes nothing.
      if (!live.current || unconfirmed.get(slot) !== input) return
      if (receipt.clientMessageId !== input.clientMessageId || receipt.groupId !== groupId || receipt.channelId !== channelId
        || typeof receipt.messageId !== 'string' || !receipt.messageId
        || typeof receipt.sequence !== 'string' || !/^\d+$/.test(receipt.sequence)) throw new Error()
      setPending(undefined)
      setText('')
      void load()
    } catch {
      if (live.current && unconfirmed.get(slot) === input) setPending({ input, busy: false })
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
      {refusedNow ? <p className="mg-chat__composer">You can’t post here right now.</p>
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
