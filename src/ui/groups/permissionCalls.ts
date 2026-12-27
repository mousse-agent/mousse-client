import { useCallback, useEffect, useRef, useState } from 'react'
import type { GroupPermissionMethod } from './groupPermissions'
import { codeOf, isRefusal } from './problems'
import type { Directory } from './useGroups'

export type Read<T> = { value?: T; /** Why the last read failed (a code). Nothing read before shows then. */ failed?: string; loading: boolean }
type Held<T> = { subject?: string; stamp?: string; value?: T; failed?: string }

/** The Groups list a read belongs to: it changes with the sign-in, with each new list, and with whatever the watch told of. */
const stampOf = (directory?: Directory) => JSON.stringify([directory?.sessionVersion, directory?.signInCheck, directory?.version])

/** Whether what was read of a Group still holds: not while the list is out of date with what its watch told of. */
export const settled = (directory: Directory & { permissionsPending?: ReadonlySet<string> }, groupId: string) =>
  directory.status === 'ready' && !directory.permissionsPending?.has(groupId)

/**
 * What `read` answers for `subject`, read anew with every new list of Groups. Only the newest read counts, so a late
 * answer never brings back what a newer one replaced. Nothing shows of another subject, nor once a read failed. What was
 * read under an older list is gone too, unless `keep`: words already on screen, which only their readers were given.
 * Those go once a read is refused, not when the connection fails.
 */
export function useRead<T>(directory: Directory | undefined, subject: string | undefined, read: () => Promise<T>, keep = false) {
  const stamp = stampOf(directory)
  const [held, setHeld] = useState<Held<T>>({})
  const reads = useRef(0)
  const latest = useRef({ subject, stamp, read })
  latest.current = { subject, stamp, read }
  const again = useCallback(async () => {
    const { subject, stamp, read } = latest.current
    const mine = ++reads.current
    if (subject === undefined) return
    const current = () => reads.current === mine && latest.current.subject === subject && latest.current.stamp === stamp
    try {
      const value = await read()
      if (current()) setHeld({ subject, stamp, value })
    } catch (reason) {
      const failed = codeOf(reason)
      const stays = keep && !isRefusal(failed) && failed !== 'not_available'
      if (current()) setHeld(before => ({ subject, stamp, failed, ...(stays && before.subject === subject ? { value: before.value } : {}) }))
    }
  }, [keep])
  /** What a change answered: newer than any read still on its way. */
  const put = useCallback((value: T) => {
    ++reads.current
    const { subject, stamp } = latest.current
    setHeld({ subject, stamp, value })
  }, [])
  useEffect(() => { void again() }, [subject, stamp, again])
  useEffect(() => () => { ++reads.current }, [])
  const shows = subject !== undefined && held.subject === subject && (keep || held.stamp === stamp)
  const result: Read<T> = shows ? { value: held.value, failed: held.failed, loading: held.stamp !== stamp } : { loading: subject !== undefined }
  return { ...result, again, put }
}

export type Features = { /** Not known: neither offered nor said to be missing. */ known: boolean; has(method: GroupPermissionMethod): boolean }
const UNKNOWN: Features = { known: false, has: () => false }

/** What works in this Group now, for this person. A client that knows nothing of these has none of them. */
export function useFeatures(directory: Directory, groupId: string, ready: boolean): Features {
  const { value } = useRead(directory, ready && settled(directory, groupId) ? groupId : undefined,
    () => directory.session.request('groups.features', { groupId }).then(({ methods }) => new Set<string>(methods), reason => {
      if (codeOf(reason) === 'unsupported') return new Set<string>()
      throw reason
    }))
  return value ? { known: true, has: method => value.has(method) } : UNKNOWN
}

/** Why a change was not made, in the app's own words. The change can be tried again: it carries the same ID. */
export function permissionTrouble(reason: unknown): string {
  switch (codeOf(reason)) {
    case 'stale_revision': return 'Someone else changed this. Nothing was saved.'
    case 'readers_changed':
    case 'approval_void': return 'Something changed, so this was not sent. Check it again.'
    case 'expired': return 'This has ended. Nothing was sent.'
    case 'cannot_check': return 'Can’t check who may read this right now. Nothing was changed.'
    case 'access_denied':
    case 'not_found':
    case 'not_available':
    case 'unsupported': return 'This isn’t available.'
    default: return 'No confirmation yet. Try again to finish it.'
  }
}
