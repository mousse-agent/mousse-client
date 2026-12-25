import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Notice } from '../components/primitives'
import { messageText, operationId, type ChannelInfo, type GroupInfo, type Message, type Request, type Send } from './contract'
import { mentionedBots } from './mentions'
import { codeOf, isRefusal, UNSEEN } from './problems'
import type { Directory } from './useGroups'
import { cachedMessages, chatKey, groupsScopeOf, savedChat } from '../../connection/groupsCache'

// The person may no longer read the channel.
const refused = (code: string) => isRefusal(code) || code === 'signed_out' || code === 'closed'

// Unconfirmed sends by Group and channel. Module scope keeps the client
// message ID across sheet remounts, so a retry can never post twice.
const unconfirmed = new Map<string, Send>()
/** Forget every unconfirmed send, on sign-out and between tests. */
export function forgetUnconfirmedSends() { unconfirmed.clear() }

// Channel history and composer. A send keeps its client message ID until it
// succeeds or is discarded, so a retry after a timeout cannot post twice.
export function ChannelChat({ group, channel, request, hear, recount, writable }: {
  group: GroupInfo; channel: ChannelInfo; request: Request; hear?: Directory['hear']; recount?: Directory['recount']; writable: boolean
}) {
  const { groupId } = group, { channelId } = channel
  // The messages saved on this phone show at once; the read below replaces them.
  const [messages, setMessages] = useState<Message[] | undefined>(() => cachedMessages(groupsScopeOf(request)?.peek(chatKey(groupId, channelId))))
  const [loadFailed, setLoadFailed] = useState(false)
  const [text, setText] = useState('')
  const slot = groupId + '/' + channelId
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

  // A read counts unless a later one was shown before it ended. Waiting for the newest would show nothing for as long
  // as messages keep coming.
  const reads = useRef(0)
  const shown = useRef(0)
  const load = useCallback(async () => {
    const read = ++reads.current
    setLoadFailed(false)
    const cache = groupsScopeOf(request), key = chatKey(groupId, channelId)
    const since = cache?.mark(key), under = cache?.begin()
    try {
      const page = await request('groups.open', { groupId, channelId })
      if (!live.current || read < shown.current) return
      if (page.groupId !== groupId || page.channelId !== channelId) throw new Error()
      shown.current = read
      setMessages(page.messages)
      if (cache && under !== undefined && !cache.outdated(under)) cache.write(key, savedChat(page.messages, Date.now()), since, under)
    } catch (reason) {
      // The return to the app opens everything anew.
      if (!live.current || read < shown.current || codeOf(reason) === UNSEEN) return
      if (refused(codeOf(reason))) {
        // Nothing read before it stays or comes back.
        shown.current = read
        setMessages(undefined)
        cache?.remove(key)
      }
      if (read === reads.current) setLoadFailed(true)
    }
  }, [request, groupId, channelId])
  useEffect(() => { void load() }, [load])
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
      if (!live.current) return
      if (receipt.clientMessageId !== input.clientMessageId || receipt.groupId !== groupId || receipt.channelId !== channelId
        || typeof receipt.messageId !== 'string' || !receipt.messageId
        || typeof receipt.sequence !== 'string' || !/^\d+$/.test(receipt.sequence)) throw new Error()
      setPending(undefined)
      setText('')
      void load()
    } catch {
      if (live.current) setPending({ input, busy: false })
    }
  }

  const names = new Map(group.members.map(m => [m.memberId, m.name]))
  const canPost = !channel.adminsOnly || group.role !== 'member'
  const draft = pending?.input.text ?? text
  return (
    <div className="mg-stack">
      {loadFailed && <><Notice>Could not load messages.</Notice><Button onClick={() => void readNow()}>Reload messages</Button></>}
      {!messages && !loadFailed && <p role="status">Loading messages…</p>}
      {messages && (
        <ol className="mg-card mg-messages" aria-label="Messages">
          {messages.length === 0 && <li>No messages yet.</li>}
          {messages.map(m => (
            <li key={m.messageId}><strong>{names.get(m.memberId) ?? 'Someone'}</strong><p>{m.text}</p></li>
          ))}
        </ol>
      )}
      {!canPost ? <p>Only admins can post in this channel.</p> : (
        <form className="mg-stack" onSubmit={event => {
          event.preventDefault()
          if (!writable || pending || !messageText(text)) return
          void send({ groupId, channelId, clientMessageId: operationId(), text, mentions: mentionedBots(text, group, channel) })
        }}>
          <textarea aria-label="Message" value={draft} readOnly={!!pending} onChange={e => setText(e.target.value)} />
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
    </div>
  )
}
