import { useRef } from 'react'
import type { GroupSummary } from './contract'
import { settled, useFeatures, useRead } from './permissionCalls'
import type { Directory } from './useGroups'

/** Unread private messages by channel. A channel without any is not in it. */
export type PrivateUnread = ReadonlyMap<string, number>
const NONE: PrivateUnread = new Map()

/**
 * The unread private messages of one Group that this person can read, by channel: one read for the whole Group, again
 * with each new list. Nothing is known here of any other conversation, and nothing at all while the Group cannot confirm
 * them now: not where it does not offer them, not without its live watch, not from before a change, and not once a read
 * failed. Where this build cannot list them, the Group is not even asked what it offers.
 *
 * `covered`: a chat is open over the tree. Nobody sees the counts then, and reading there changes them, so they are asked
 * for anew once it closes.
 */
export function usePrivateUnread(directory: Directory, { groupId: listed, discovered, unreachable }: GroupSummary, covered: boolean): PrivateUnread {
  const groupId = discovered || unreachable || !directory.session.listsPrivate?.(listed) ? '' : listed
  // Coming back to the app reads the list again, which draws this anew.
  const ready = settled(directory, groupId) && document.visibilityState === 'visible'
  const features = useFeatures(directory, groupId, ready)
  const visit = useRef(0), was = useRef(covered)
  if (was.current && !covered) visit.current++
  was.current = covered
  const { value } = useRead(directory, groupId && !covered && features.has('groups.private.list') ? JSON.stringify([groupId, visit.current]) : undefined, async () => {
    const { conversations } = await directory.session.request('groups.private.list', { groupId })
    const counts = new Map<string, number>()
    // One whose readers are not confirmed says nothing yet.
    for (const one of conversations) if (one.groupId === groupId && one.unread > 0 && !one.audience.unconfirmed) counts.set(one.channelId, (counts.get(one.channelId) ?? 0) + one.unread)
    return counts
  }, { ready, of: groupId })
  return value ?? NONE
}
