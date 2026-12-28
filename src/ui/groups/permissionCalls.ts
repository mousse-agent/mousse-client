import { useCallback, useEffect, useRef, useState } from 'react'
import { operationId } from './contract'
import { GROUP_PERMISSION_METHODS, type GroupPermissionMethod } from './groupPermissions'
import { codeOf } from './problems'
import type { Directory } from './useGroups'

const METHODS = new Set<string>(GROUP_PERMISSION_METHODS)
export const isPermissionMethod = (method: string) => METHODS.has(method)

export type Read<T> = { value?: T; /** Why the last read failed (a code). Nothing read before shows then. */ failed?: string; loading: boolean }
type Held<T> = { subject?: string; stamp?: string; value?: T; failed?: string }

/** The Groups list a read belongs to: it changes with the sign-in, with each new list, and with whatever the watch told of. */
const stampOf = (directory?: Directory) => JSON.stringify([directory?.sessionVersion, directory?.signInCheck, directory?.version])

/** Whether what was read of a Group still holds: not while the list is out of date with what its watch told of. */
export const settled = (directory: Directory & { permissionsPending?: ReadonlySet<string> }, groupId: string) =>
  directory.status === 'ready' && !directory.permissionsPending?.has(groupId)

/**
 * What `read` answers for `subject`, read anew with every new list of Groups. Only the newest read counts, so a late
 * answer never brings back what a newer one replaced. Nothing shows of another subject or sign-in, nor once a read failed.
 * What was read under an older list is gone too, unless `keep`: what the person has open and may be changing stays while
 * it is read again, or while that has to wait (`ready` false) or the connection is away.
 */
export function useRead<T>(directory: Directory | undefined, about: string | undefined, read: () => Promise<T>, { keep = false, ready = true }: { keep?: boolean; ready?: boolean } = {}) {
  const stamp = stampOf(directory) + ready
  const subject = about === undefined ? undefined : `${directory?.sessionVersion}:${about}`
  const [held, setHeld] = useState<Held<T>>({})
  const reads = useRef(0)
  const latest = useRef({ subject, stamp, read, ready })
  latest.current = { subject, stamp, read, ready }
  const again = useCallback(async () => {
    const { subject, stamp, read, ready } = latest.current
    const mine = ++reads.current
    if (subject === undefined || !ready) return
    const current = () => reads.current === mine && latest.current.subject === subject && latest.current.stamp === stamp
    try {
      const value = await read()
      if (current()) setHeld({ subject, stamp, value })
    } catch (reason) {
      const failed = codeOf(reason)
      // Only while it cannot be asked. Refused, or an answer that is not one: nothing older counts as current.
      const stays = keep && (unanswered(failed) || failed === 'stale_revision')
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
  const result: Read<T> = shows ? { value: held.value, failed: held.failed, loading: ready && held.stamp !== stamp } : { loading: ready && subject !== undefined }
  return { ...result, again, put }
}

export type Features = { /** Not known: neither offered nor said to be missing. */ known: boolean; has(method: GroupPermissionMethod): boolean }
const UNKNOWN: Features = { known: false, has: () => false }

/** What works in this Group now, for this person. A client that knows nothing of these has none of them. */
export function useFeatures(directory: Directory, groupId: string, ready: boolean): Features {
  const { value } = useRead(directory, groupId || undefined,
    () => directory.session.request('groups.features', { groupId }).then(({ methods }) => new Set<string>(methods), reason => {
      if (codeOf(reason) === 'unsupported') return new Set<string>()
      throw reason
    }), { keep: true, ready: ready && settled(directory, groupId) })
  return value ? { known: true, has: method => value.has(method) } : UNKNOWN
}

/** Why a change was not made, in the app's own words. The change can be tried again: it carries the same ID. */
export function permissionTrouble(reason: unknown): string {
  switch (codeOf(reason)) {
    case 'stale_revision': return 'Someone else changed this. Nothing was saved.'
    case 'readers_changed':
    case 'approval_void': return 'Something changed, so this was not sent. Check it again.'
    case 'not_confirmed': return 'You didn’t confirm it, so nothing was changed.'
    case 'id_conflict': return 'This was already done differently. Look at it again.'
    case 'expired': return 'This has ended. Nothing was sent.'
    case 'cannot_check': return 'Can’t check who may read this right now. Nothing was changed.'
    case 'access_denied':
    case 'not_found':
    case 'not_available':
    case 'unsupported': return 'This isn’t available.'
    default: return 'No confirmation yet. Try again to finish it.'
  }
}

/** The server may have done it all the same: only the same change may be tried again. */
const unanswered = (code: string) => ['timeout', 'unavailable', 'unknown', 'offline', 'cancelled'].includes(code)

/**
 * One change at a time. `key` names exactly what is changed: tried again after a lost answer it goes under the same ID,
 * and until then nothing else may be changed (`held`).
 */
export function useChange() {
  const [busy, setBusy] = useState(false)
  const [trouble, setTrouble] = useState('')
  const [held, setHeld] = useState<{ key: string; opId: string }>()
  const running = useRef(false)
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  /** What it answered; undefined when it was not made, or not known to be. */
  async function run<T>(key: string, send: (opId: string) => Promise<T>): Promise<T | undefined> {
    if (running.current || (held && held.key !== key)) return undefined
    const opId = held?.opId ?? operationId()
    running.current = true
    setBusy(true)
    setTrouble('')
    try {
      const answer = await send(opId)
      if (live.current) setHeld(undefined)
      return answer
    } catch (reason) {
      if (live.current) {
        setHeld(unanswered(codeOf(reason)) ? { key, opId } : undefined)
        setTrouble(permissionTrouble(reason))
      }
      return undefined
    } finally {
      running.current = false
      if (live.current) setBusy(false)
    }
  }
  return { busy, trouble, held: held?.key, run }
}
