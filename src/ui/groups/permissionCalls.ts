import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { NAME_REFUSED, operationId, type FILE_METHODS, type Input, type PICTURE_METHODS, type Request } from './contract'
import { GROUP_PERMISSION_METHODS, type GroupPermissionCalls, type GroupPermissionMethod } from './groupPermissions'
import { forgetAdds } from './ownerAdds'
import { codeOf, UNSEEN } from './problems'
import type { Counts, Directory } from './useGroups'

const METHODS = new Set<string>(GROUP_PERMISSION_METHODS)
export const isPermissionMethod = (method: string) => METHODS.has(method)

export type Read<T> = { value?: T; /** Why the last read failed (a code). Nothing read before shows then. */ failed?: string; loading: boolean }
type Held<T> = { subject?: string; stamp?: string; value?: T; failed?: string }

/** The Groups list a read belongs to: it changes with the sign-in, with each new list, and with whatever the watch told of. */
const stampOf = (directory?: Directory) => JSON.stringify([directory?.sessionVersion, directory?.signInCheck, directory?.version])

/** Whether what was read of a Group still holds: not while the list is out of date with what its watch told of. */
export const settled = (directory: Directory & { permissionsPending?: ReadonlySet<string> }, groupId: string) =>
  directory.status === 'ready' && !directory.permissionsPending?.has(groupId)

/** How often it was told of this Group, or of any. */
const heard = (counts: Counts | undefined, groupId?: string) =>
  groupId === undefined ? [...counts?.values() ?? []].reduce((sum, count) => sum + count, 0) : counts?.get(groupId) ?? 0

/**
 * What `read` answers for `subject`, read anew with every new list of Groups. Only the newest read counts, so a late
 * answer never brings back what a newer one replaced. Nothing shows of another subject or sign-in, nor once a read failed.
 * What was read under an older list is gone too, unless `keep`: what the person has open and may be changing stays while
 * it is read again, or while that has to wait (`ready` false) or the connection is away. It is read again too once a live
 * watch came up (`watchesBegun`). Not once access may have been taken away (`accessHeard`): then it is gone until it is
 * read anew. `of`: only what is heard of this Group counts. The list reads each of its Groups, and with a word from one
 * it would read them all.
 */
export function useRead<T>(directory: Directory | undefined, about: string | undefined, read: () => Promise<T>, { keep = false, ready = true, of }: { keep?: boolean; ready?: boolean; of?: string } = {}) {
  const stamp = stampOf(directory) + ready + (keep ? heard(directory?.watchesBegun, of) : '')
  const subject = about === undefined ? undefined : `${directory?.sessionVersion}:${heard(directory?.accessHeard, of)}:${about}`
  const [held, setHeld] = useState<Held<T>>({})
  // Each read and each change has a number, in the order they began: of the newest read, and of what is held now.
  const began = useRef(0)
  const newest = useRef(0)
  const landed = useRef(0)
  const latest = useRef({ subject, stamp, read, ready })
  latest.current = { subject, stamp, read, ready }
  const again = useCallback(async () => {
    const { subject, stamp, read, ready } = latest.current
    const mine = newest.current = ++began.current
    if (subject === undefined || !ready) return
    const current = () => newest.current === mine && landed.current < mine && latest.current.subject === subject && latest.current.stamp === stamp
    try {
      const value = await read()
      if (!current()) return
      landed.current = mine
      setHeld({ subject, stamp, value })
    } catch (reason) {
      const failed = codeOf(reason)
      // Nobody would have seen it. The return to the app reads it.
      if (failed === UNSEEN) return
      // Only while it cannot be asked. Refused, or an answer that is not one: nothing older counts as current.
      const stays = keep && (unanswered(failed) || failed === 'stale_revision')
      if (!current()) return
      landed.current = mine
      setHeld(before => ({ subject, stamp, failed, ...(stays && before.subject === subject ? { value: before.value } : {}) }))
    }
  }, [keep])
  const place = () => JSON.stringify([latest.current.subject, latest.current.stamp])
  /** Where things stood when a change, or a read of one's own, began. */
  const mark = useCallback(() => JSON.stringify([++began.current, place()]), [])
  /**
   * What a change answered. It is the newest there is only if nothing newer was heard of since: else it may show what
   * was taken away meanwhile, so it says no more than that the change was made, and all is read again.
   * `onlyRead`: it was read, and changed nothing. Then it is dropped once something that began later is held.
   */
  const accept = useCallback((since: string, value: T, onlyRead = false) => {
    const [mine, where] = JSON.parse(since) as [number, string]
    if (where === place() && landed.current < mine && (onlyRead || newest.current < mine)) {
      landed.current = mine
      const { subject, stamp } = latest.current
      setHeld({ subject, stamp, value })
    } else if (!onlyRead) void again()
  }, [again])
  useEffect(() => { void again() }, [subject, stamp, again])
  useEffect(() => () => { newest.current = ++began.current }, [])
  const shows = subject !== undefined && held.subject === subject && (keep || held.stamp === stamp)
  const result: Read<T> = shows ? { value: held.value, failed: held.failed, loading: ready && held.stamp !== stamp } : { loading: ready && subject !== undefined }
  return { ...result, again, mark, accept }
}

type Offers = (method: GroupPermissionMethod | typeof FILE_METHODS[number] | typeof PICTURE_METHODS[number]) => boolean
export type Features = {
  /** Not known: neither offered nor said to be missing. */
  known: boolean
  has: Offers
  /** What it said last to this sign-in. Only for what may show until it says it again, never for what may be done. */
  had: Offers
}
export const UNKNOWN: Features = { known: false, has: () => false, had: () => false }
/** What each Group said last, by sign-in. */
const saidLast = new Map<string, ReadonlySet<string>>()

/** What works in this Group now, for this person. A client that knows nothing of these has none of them. */
export function useFeatures(directory: Directory, groupId: string, ready: boolean): Features {
  const { profileId, sessionId } = directory.session, place = JSON.stringify([profileId, sessionId, groupId])
  const { value } = useRead(directory, groupId || undefined,
    () => directory.session.request('groups.features', { groupId }).then(({ methods }) => {
      const now = new Set<string>(methods)
      saidLast.set(place, now)
      return now
    }, reason => {
      if (codeOf(reason) === 'unsupported') return new Set<string>()
      throw reason
    }), { keep: true, ready: ready && settled(directory, groupId), of: groupId })
  const has: Offers = method => !!value?.has(method)
  return { known: !!value, has, had: value ? has : method => !!saidLast.get(place)?.has(method) }
}

const NOT_CONFIRMED = 'No confirmation yet. Try again to finish it.'
/** Why a change was not made, in the app's own words. The change can be tried again: it carries the same ID. */
export function permissionTrouble(reason: unknown): string {
  switch (codeOf(reason)) {
    case 'stale_revision': return 'Someone else changed this. Nothing was saved.'
    case 'readers_changed':
    case 'approval_void': return 'Something changed, so this was not sent. Check it again.'
    case 'not_confirmed': return 'You didn’t confirm it, so nothing was changed.'
    case 'invalid_name': return NAME_REFUSED
    case 'name_unavailable': return 'Choose a different name.'
    case 'id_conflict': return 'This was already done differently. Look at it again.'
    case 'expired': return 'This has ended. Nothing was sent.'
    // The Group's record of this person's requests, rights or receipts is full: nothing was stored.
    case 'limit': return 'There’s no room to save this in the Group right now. Nothing was changed.'
    // The phone's client did not send it: the Group's live watch is down.
    case 'no_watch': return 'Can’t check who may read this right now. Nothing was changed.'
    // Somebody chosen never opened the Group on a device, so nothing could be sealed for them. The answer names nobody.
    case 'readers_not_ready': return 'Somebody you chose hasn’t opened this Group on a device yet, so they can’t read it. Nothing was changed.'
    case 'access_denied':
    case 'not_found':
    case 'not_available':
    case 'unsupported': return 'This isn’t available.'
    // Also `storage_unavailable`: the client's own database (`lib.rs` STORAGE) failed, which can be after the change was
    // stored and sent. Its approvals turn a write lost after the card went into `cannot_check` (`approvals.rs`, the test
    // with `lose_sent_write`): the same press again finds it by its ID. So neither says nothing was changed.
    default: return NOT_CONFIRMED
  }
}

/** The server may have done it all the same: only the same change may be tried again. */
const unanswered = (code: string) => ['timeout', 'unavailable', 'unknown', 'offline', 'cancelled'].includes(code)
/** Of a change, also when the service cannot check what became of it, or the way to it closed under it. */
const unsettledBy = (code: string) => unanswered(code) || code === 'cannot_check' || code === 'closed'
/**
 * What a change sent again can be refused with once the server looked for its ID, and did not find it: the first try
 * never counted either. Any other refusal is about this try alone, such as a prompt that was closed or access that
 * is gone, and says nothing of the first.
 */
const neverMade = (code: string) => ['stale_revision', 'readers_changed', 'approval_void', 'expired', 'id_conflict', 'invalid_name', 'name_unavailable', 'readers_not_ready', 'limit'].includes(code)

/** Whether a change goes out now. While the list is out of date it is refused here, also with `stale_revision`. */
export const goesOut = (directory: Directory, groupId?: string) =>
  directory.current() && (groupId === undefined ? directory.status === 'ready' : settled(directory, groupId))

/** What any one change may be for; everything it says is kept until it is known what became of it. */
type Unsettled = { key: string; method: GroupPermissionMethod; input: { opId: string }; busy: boolean; /** Tried before, and nobody knows what became of it. */ lost?: true }
// By what is changed (one card, one role, one bot). Kept beside the screens: closed and opened again, one still knows
// what is not settled, and offers nothing else.
const unsettled = new Map<string, Unsettled>()
const watchers = new Set<() => void>()
const watchUnsettled = (watcher: () => void) => { watchers.add(watcher); return () => { watchers.delete(watcher) } }
function setUnsettled(scope: string, next?: Unsettled) {
  if (next) unsettled.set(scope, next)
  else unsettled.delete(scope)
  for (const watcher of [...watchers]) watcher()
}
/** On sign-out, or another person signing in. */
export function forgetUnsettled() {
  unsettled.clear()
  saidLast.clear()
  forgetAdds()
  for (const watcher of [...watchers]) watcher()
}

type Changing = Exclude<GroupPermissionMethod, 'groups.features'>
/**
 * One change at a time of one thing (`scope`). After a lost answer only that change can go again, exactly as it was, with
 * its ID and the version it was made for: until then nothing else of `scope` may be changed (`held` names it).
 * `sends`: whether a change goes out now (`goesOut`). One that does not leaves an earlier try as unknown as it was.
 */
export function useChange(request: Request, scope: string, sends: () => boolean = () => true) {
  const now = useSyncExternalStore(watchUnsettled, () => unsettled.get(scope))
  const [said, setSaid] = useState('')
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  async function go<M extends Changing>(change: Unsettled & { method: M }): Promise<GroupPermissionCalls[M][1] | undefined> {
    const mine = { ...change, busy: true }
    setUnsettled(scope, mine)
    setSaid('')
    const sent = sends()
    try {
      const answer = await request(change.method, change.input as unknown as Input<M>)
      // Another person signed in meanwhile: it is not theirs.
      if (unsettled.get(scope) !== mine) return undefined
      setUnsettled(scope)
      return answer as GroupPermissionCalls[M][1]
    } catch (reason) {
      if (unsettled.get(scope) !== mine) return undefined
      const code = codeOf(reason)
      const open = change.lost ? !sent || !neverMade(code) : unsettledBy(code)
      setUnsettled(scope, open ? { ...mine, busy: false, lost: true } : undefined)
      if (live.current) setSaid(open ? NOT_CONFIRMED : permissionTrouble(reason))
      return undefined
    }
  }
  return {
    busy: !!now?.busy,
    trouble: said || (now && !now.busy ? NOT_CONFIRMED : ''),
    held: now?.key,
    /** As `held`, once an answer was lost: also while it goes again, but not while it goes for the first time. */
    lost: now?.lost && now.key,
    /** What the change that is not settled says. */
    input: now?.input as Record<string, unknown> | undefined,
    /** What it answered; undefined when it was not made, or not known to be. `key` names it among those of `scope`. */
    async run<M extends Changing>(key: string, method: M, input: Omit<GroupPermissionCalls[M][0], 'opId'>): Promise<GroupPermissionCalls[M][1] | undefined> {
      const before = unsettled.get(scope)
      if (before?.busy || (before && before.key !== key)) return undefined
      return go((before ?? { key, method, input: { ...input, opId: operationId() }, busy: false }) as Unsettled & { method: M })
    },
    /** The change that is not settled, again. Its answer is only that it was made: what it is for is read anew. */
    async again(): Promise<boolean> {
      const before = unsettled.get(scope)
      return !!before && !before.busy && await go(before as Unsettled & { method: Changing }) !== undefined
    },
  }
}
