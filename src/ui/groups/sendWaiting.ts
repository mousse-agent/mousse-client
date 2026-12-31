// What was written before the app was closed (`unsentStore.ts`) goes out by itself once its Group is there again, with no
// chat of it open: to the same channel, as the same member, after a fresh look at both.
import { useSyncExternalStore } from 'react'
import { goOnAs, hasChat, isLost, loseChannel, onSend, outbox } from './ChannelChat'
import { details } from './GroupSheet'
import { GIVE_UP_MS } from './groupOutbox'
import { linkOf, linkUploads } from './groupUploads'
import { changes, subscribeChanges } from './messageChanges'
import { dropDraft } from './privateDraftSync'
import { allSendings, restorePrivate, sendingOf, setSending, watchPrivate } from './privateStore'
import { codeOf, isRefusal } from './problems'
import { anyUnsent, openUnsent } from './unsentStore'
import type { Session } from './contract'
import type { Directory } from './useGroups'

/** How long after a look at a Group that failed, or was not answered, it is looked at again. */
const AGAIN_MS = 10_000
let latest: Directory | undefined
let again: ReturnType<typeof setTimeout> | undefined

/** Messages, and changes of messages, that go by themselves. */
const goesOut = (slot: string) => outbox.list(slot).some(one => one.state === 'sending') || changes.waits(slot)
const slots = () => [...new Set([...outbox.slots(), ...changes.slots()])]
/** The Groups were read: what waits for one of their channels goes. */
export function sendWaiting(directory = latest) {
  latest = directory
  clearTimeout(again)
  if (!directory?.current()) return
  const { groups, session: { request } } = directory
  for (const [slot] of allSendings()) void goPrivately(directory, slot)
  for (const slot of slots()) {
    const [groupId, channelId] = slot.split('/') as [string, string], group = groups.find(one => one.groupId === groupId)
    // Out of reach for now, or not opened here yet: that says nothing of the channel.
    if (group && (group.discovered || (group.unreachable && !isRefusal(group.unreachable)))) {
      // Nothing else asks a Group again that gave no answer since the app started, also once the phone is back online.
      if (goesOut(slot)) askAgain(directory)
      continue
    }
    if (!group?.channels.some(channel => channel.channelId === channelId)) {
      if (!isLost(groupId, channelId)) loseChannel(groupId, channelId)
      outbox.keepWords(slot)
      continue
    }
    if (hasChat(slot) || !goesOut(slot)) continue
    // Looked at before: only what is asked of it is asked for this list from now on.
    if (linkOf(slot)?.ready) { linkUploads(slot, request, true); changes.link(slot, request) }
    else void details(request, group, { groupId, channelId }).then(({ group: now, channel }) => {
      if (directory.current() && !hasChat(slot)) goOnAs(slot, request, now, channel!)
    }, reason => {
      // Refused or changed: the next list says it.
      if (!directory.current() || isRefusal(codeOf(reason))) return
      clearTimeout(again)
      again = setTimeout(sendWaiting, AGAIN_MS)
    })
  }
}

/** No word on whether it may go: it is asked again, for as long as the queue of a channel would (`groupOutbox.ts`). */
const LATER = new Set(['timeout', 'unavailable', 'unknown', 'offline', 'cancelled', 'closed', 'busy', 'stale_revision', 'no_watch', 'unsupported', 'not_available', 'cannot_check'])
/** By box, the message that is tried, and since when. */
const tries = new Map<string, { id: string; since: number; busy: boolean }>()
/**
 * A private message of a box: it goes on if the app was closed while it was sent, to the same readers or to nobody. Whatever
 * its state, it is gone with the conversation, the channel or the Group it was written in.
 */
async function goPrivately(directory: Directory, slot: string) {
  const [groupId, channelId, , conversationId] = slot.split('/') as [string, string, string?, string?]
  const group = directory.groups.find(one => one.groupId === groupId), { session } = directory, { request } = session
  if (group && (group.discovered || (group.unreachable && !isRefusal(group.unreachable)))) return sendingOf(slot)?.waits && askAgain(directory)
  if (!group?.channels.some(channel => channel.channelId === channelId)) { setSending(slot); return letGo(session, groupId) }
  const one = sendingOf(slot)!, id = one.input.clientMessageId, before = tries.get(slot)
  // Nothing private goes without the Group's live watch. An open chat keeps one: with none, it is begun for this message.
  if (session.listsPrivate?.(groupId) === false) {
    if (!one.waits) return
    session.watch?.(groupId, [channelId], {}, 'waiting').catch(() => {})
    return askAgain(directory)
  }
  if (before?.busy) return
  const mine = { id, since: before?.id === id ? before.since : Date.now(), busy: true }
  tries.set(slot, mine)
  try {
    // What the Group offers is asked anew with each watch, and before that nothing private goes.
    await request('groups.features', { groupId })
    const listed = conversationId && (await request('groups.private.list', { groupId, channelId })).conversations
    if (listed && !listed.some(it => it.conversationId === conversationId)) {
      // An empty list proves nothing: the client also gives one when it could not read who owns the Group, as on a
      // connection that broke between two reads. Only a list with others in it says that this one is gone.
      if (!listed.length) throw { code: 'cannot_check' }
      if (directory.current()) setSending(slot)
      return
    }
    if (!one.waits || sendingOf(slot) !== one) return
    const { clientMessageId, text, mentions, audienceVersion, botIds, memberIds, under } = one.input
    await (conversationId ? request('groups.private.send', { groupId, conversationId, clientMessageId, text, mentions, audienceVersion })
      : request('groups.private.start', { groupId, channelId, clientMessageId, text, mentions, audienceVersion, botIds, memberIds, ...(under ? { under } : {}) }))
    if (sendingOf(slot) !== one) return
    setSending(slot)
    void dropDraft(session, { groupId, channelId }, slot, one.draftId)
  } catch (reason) {
    if (!one.waits || sendingOf(slot) !== one) return
    const code = codeOf(reason), { waits: _, ...rest } = one
    if (!LATER.has(code) || Date.now() - mine.since > GIVE_UP_MS) return setSending(slot, { ...rest, state: code === 'readers_changed' ? 'changed' : 'maybe' })
    if (!directory.current()) return
    clearTimeout(again)
    again = setTimeout(sendWaiting, AGAIN_MS)
  } finally {
    mine.busy = false
    letGo(session, groupId)
  }
}
/** Ends the watch begun for the messages of a Group, once none waits there. */
function letGo(session: Session, groupId: string) {
  if (!allSendings().some(([slot, { waits }]) => waits && slot.startsWith(groupId + '/'))) void session.unwatch?.(groupId, 'waiting').catch(() => {})
}

/** Reads the list again, behind what is on screen, until one comes: that one says what is next. */
function askAgain(directory: Directory) {
  clearTimeout(again)
  again = setTimeout(() => {
    if (!directory.current()) return
    askAgain(directory)
    if (navigator.onLine) directory.reread?.()
  }, AGAIN_MS)
}

/** The phone may keep some that nobody read yet. */
let kept = false
const watchers = new Set<() => void>()
function setKept(next: boolean) {
  if (kept === next) return
  kept = next
  for (const watcher of [...watchers]) watcher()
}
/** This sign-in is there: what the phone kept of it goes on. */
export function restoreUnsent(source: string, profileId: string) {
  openUnsent(source, profileId).then(({ messages, privately, changes: made }) => {
    outbox.restore(messages)
    changes.restore(made)
    for (const { slot, sending } of privately) restorePrivate(slot, sending)
    setKept(false)
    if (messages.length || privately.length || made.length) sendWaiting()
  }, (reason: unknown) => { console.warn(`[groups] unsent messages can not be read now: ${(reason as Error | null)?.name ?? 'unknown'}`) })
}

function watch(watcher: () => void) {
  if (!watchers.size) void anyUnsent().then(any => { if (any && !slots().length && !allSendings().length) setKept(true) }, () => {})
  watchers.add(watcher)
  const stops = [onSend(watcher), watchPrivate(watcher), subscribeChanges(watcher)]
  return () => { watchers.delete(watcher); for (const stop of stops) stop() }
}
const waits = () => kept || allSendings().some(([, one]) => one.waits) || slots().some(goesOut)
/** Whether something written in a Group waits to go: then Groups are read on every tab. */
export const useWaitsToGo = () => useSyncExternalStore(watch, waits)
