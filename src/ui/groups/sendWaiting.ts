// What was written before the app was closed (`unsentStore.ts`) goes out by itself once its Group is there again, with no
// chat of it open: to the same channel, as the same member, after a fresh look at both.
import { useSyncExternalStore } from 'react'
import { goOnAs, hasChat, isLost, loseChannel, onSend, outbox } from './ChannelChat'
import { details } from './GroupSheet'
import { linkOf, linkUploads } from './groupUploads'
import { codeOf, isRefusal } from './problems'
import { anyUnsent, openUnsent } from './unsentStore'
import type { Directory } from './useGroups'

/** How long after a look at a Group that failed, or was not answered, it is looked at again. */
const AGAIN_MS = 10_000
let latest: Directory | undefined
let again: ReturnType<typeof setTimeout> | undefined

/** The Groups were read: what waits for one of their channels goes. */
export function sendWaiting(directory = latest) {
  latest = directory
  clearTimeout(again)
  if (!directory?.current()) return
  const { groups, session: { request } } = directory
  for (const slot of outbox.slots()) {
    const [groupId, channelId] = slot.split('/') as [string, string], group = groups.find(one => one.groupId === groupId)
    // Out of reach for now, or not opened here yet: that says nothing of the channel.
    if (group && (group.discovered || (group.unreachable && !isRefusal(group.unreachable)))) {
      // Nothing else asks a Group again that gave no answer since the app started, also once the phone is back online.
      if (outbox.list(slot).some(one => one.state === 'sending')) askAgain(directory)
      continue
    }
    if (!group?.channels.some(channel => channel.channelId === channelId)) {
      if (!isLost(groupId, channelId)) loseChannel(groupId, channelId)
      outbox.keepWords(slot)
      continue
    }
    if (hasChat(slot) || !outbox.list(slot).some(one => one.state === 'sending')) continue
    // Looked at before: only what is asked of it is asked for this list from now on.
    if (linkOf(slot)?.ready) linkUploads(slot, request, true)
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
  openUnsent(source, profileId).then(messages => {
    outbox.restore(messages)
    setKept(false)
    if (messages.length) sendWaiting()
  }, (reason: unknown) => { console.warn(`[groups] unsent messages can not be read now: ${(reason as Error | null)?.name ?? 'unknown'}`) })
}

function watch(watcher: () => void) {
  if (!watchers.size) void anyUnsent().then(any => { if (any && !outbox.slots().length) setKept(true) }, () => {})
  watchers.add(watcher)
  const stop = onSend(watcher)
  return () => { watchers.delete(watcher); stop() }
}
const waits = () => kept || outbox.slots().some(slot => outbox.list(slot).some(one => one.state === 'sending'))
/** Whether something written in a Group waits to go: then Groups are read on every tab. */
export const useWaitsToGo = () => useSyncExternalStore(watch, waits)
