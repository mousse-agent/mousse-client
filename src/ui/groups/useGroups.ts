import { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { Availability, GroupSummary, GroupsSource, Session } from './contract'
import { bounded, type CreationSession } from './creation'
import { nativeGroups } from './native'

const MANAGED = new Set<string>(['groups.pending.decide', 'groups.leave', 'groups.delete', 'groups.commands.status'])

export type Directory = {
  session: Session
  sessionVersion: number
  version: number
  groups: GroupSummary[]
  status: 'loading' | 'ready' | 'failed'
  current(): boolean
  canWrite(): boolean
  signInInterrupted?(): boolean
  refresh(): void
  revalidate(): Promise<Directory | undefined>
}

// Collect a complete authorized list before deciding that a saved selection disappeared.
async function list(session: Session, current: () => boolean, pageLimit = Infinity) {
  const groups = new Map<string, GroupSummary>()
  const cursors = new Set<string>()
  let cursor: string | undefined
  do {
    if (cursors.size >= pageLimit) throw new Error()
    const page = await session.request('groups.list', cursor ? { cursor } : {})
    if (!current()) return []
    for (const group of page.groups) {
      if (!group.groupId || !group.myMemberId || groups.has(group.groupId)
        || typeof group.revision !== 'string' || !/^\d+$/.test(group.revision)
        || !['owner', 'admin', 'member'].includes(group.role)
        || group.channels.filter(c => c.isGeneral).length !== 1
        || new Set(group.channels.map(c => c.channelId)).size !== group.channels.length
        || group.channels.some(c => !c.channelId || !Number.isSafeInteger(c.unread) || c.unread < 0)) throw new Error()
      groups.set(group.groupId, group)
    }
    cursor = page.next
    if (cursor && cursors.has(cursor)) throw new Error()
    if (cursor) cursors.add(cursor)
  } while (cursor)
  return [...groups.values()]
}

// One submission can follow a linked account into Home. Home always supplies
// its own session, command port and freshly authorized directory.
type Submission = {
  provider: GroupsSource
  profileId: string
  sessionId: string
  pending: NonNullable<CreationSession['pending']>
}

export type GroupHandoff = { submission?: Submission }
export const GroupHandoffContext = createContext<GroupHandoff | undefined>(undefined)

export function useGroups(enabled: boolean, source?: GroupsSource) {
  const handoff = useContext(GroupHandoffContext)
  return useDirectory(enabled, source, false, handoff).directory
}

// Before sign-in, discover only the capability. The first list requires an
// explicit choice and belongs to the session that offered it.
export function useGroupsEntry(enabled: boolean) {
  return useDirectory(enabled, undefined, true)
}

type Entry = { open(): void; close(target: GroupHandoff): void }

function useDirectory(requested: boolean, supplied: GroupsSource | undefined, optIn: boolean, handoff?: GroupHandoff) {
  const [entry, setEntry] = useState<Entry>()
  const [directory, setDirectory] = useState<Directory>()
  // A hosted approval can link the account while its sheet is still open.
  // Finish on the isolated screen until Back or a session change.
  const enabled = requested || (optIn && !!directory)
  // During handoff, listen for resets immediately, even while Home waits
  // for computer lists. Keep identity and directory reads on Home's schedule.
  const watch = enabled || !!handoff?.submission
  const source = watch ? supplied ?? nativeGroups() : undefined
  const openHome = useRef<() => void>()
  // Keep a submitted operation in memory while Chats is hidden. Never carry
  // it across an explicit reset, a different provider or a different login.
  const previous = useRef<{ provider: GroupsSource; session: Session; handoff?: GroupHandoff }>()
  useEffect(() => {
    setDirectory(undefined)
    setEntry(undefined)
    if (handoff?.submission && handoff.submission.provider !== source) handoff.submission = undefined
    if (previous.current?.handoff !== handoff || (watch && previous.current?.provider !== source)) {
      previous.current = undefined
    }
    if (!source) return
    const provider = source
    let live = true
    let generation = 0
    // A rapid reconnect can replace the offline view before React renders it.
    // Never carry a browser approval across a failed read or lost write access.
    let interruptedAt = 0
    let sessionVersion = 0
    let stop: (() => void) | undefined
    let session: Session | undefined
    let opened = false
    // Until Plus hands off to Home, a reset or reopening the isolated
    // screen invalidates the copy made on Back.
    let offered: GroupHandoff | undefined
    function clearOffer() {
      if (offered) offered.submission = undefined
      offered = undefined
    }
    if (!optIn) openHome.current = () => {
      if (opened) return
      opened = true
      if (stop) identify()
    }

    function offer() {
      opened = false
      setDirectory(undefined)
      const ownerVersion = sessionVersion
      const owner = session?.creation
      setEntry(owner ? {
        open() {
          if (!live || opened || session?.creation !== owner) return
          clearOffer()
          opened = true
          refresh()
        },
        close(target) {
          if (!live || !opened || sessionVersion !== ownerVersion) return
          opened = false
          // Invalidate outstanding pages immediately. A foreground identity
          // check already invalidated them and must still be allowed to finish.
          if (session) ++generation
          else setEntry(undefined)
          setDirectory(undefined)
          const original = previous.current?.session
          if (original && original.creation === owner && owner.pending?.request.target === 'hosted') {
            offered = target
            target.submission = { provider, profileId: original.profileId, sessionId: original.sessionId, pending: { ...owner.pending } }
          }
        },
      } : undefined)
    }

    function refresh() {
      if (opened) void reload(false)
    }

    async function reload(verify: boolean): Promise<Directory | undefined> {
      if (!live || !session) return
      const version = ++generation
      const current = () => live && version === generation
      const sourceSession = session
      const canWrite = () => current() && session?.writable === true
      // Bind even a captured request function to this list generation. Only a
      // completed list gets a writable session, never a loading or failed view.
      function scopedSession(ready: boolean): Session {
        return {
          ...sourceSession,
          writable: ready && canWrite(),
          request(method, input) {
            // Join requests, leave, delete and their status run through manageV1, not the edit flag.
            const managed = sourceSession.manage === true && MANAGED.has(method)
            if ('opId' in input && (!ready || !current() || (!managed && !canWrite()))) return Promise.reject({ code: 'offline' })
            return sourceSession.request(method, input)
          },
        }
      }
      const directory = {
        session: scopedSession(false), sessionVersion, version, groups: [], current,
        canWrite: () => false,
        signInInterrupted: () => !live || version <= interruptedAt,
        refresh: () => { if (current()) refresh() },
        revalidate: async () => current() && canWrite() ? reload(true) : undefined,
      }
      setDirectory({ ...directory, status: 'loading' })
      let expired = false
      try {
        const pages = list(sourceSession, () => !expired && current(), verify ? 32 : Infinity)
        const groups = await (verify ? bounded(pages) : pages)
        if (!current()) return
        const ready: Directory = { ...directory, session: scopedSession(true), canWrite, groups, status: 'ready' }
        setDirectory(ready)
        return ready
      } catch {
        expired = true
        if (current()) {
          interruptedAt = version
          setDirectory({ ...directory, status: 'failed' })
        }
      }
    }

    function identify(resume = false) {
      if (!live || (!optIn && !opened)) return
      const version = ++generation
      const prior = previous.current
      const checking = resume && opened && session?.creation
      session = undefined
      if (checking) {
        setDirectory(old => old && { ...old, groups: [], status: 'loading', canWrite: () => false })
      } else {
        setDirectory(undefined)
        if (optIn) setEntry(undefined)
      }
      void provider.session().then(next => {
        if (!live || version !== generation) return
        const same = prior?.provider === provider && prior.session.creation && next?.creation
          && next.profileId === prior.session.profileId && next.sessionId === prior.session.sessionId
          && next.creation.port.displayName === prior.session.creation.port.displayName
        if (!same) clearOffer()
        const saved = handoff?.submission
        if (handoff) handoff.submission = undefined
        const matches = saved?.provider === provider && next?.creation
          && next.profileId === saved.profileId && next.sessionId === saved.sessionId
          && next.creation.port.displayName === saved.pending.request.displayName
        const pending = same ? prior.session.creation?.pending : matches ? saved.pending : undefined
        const resumeDraft = same && checking
          && JSON.stringify([checking.agents, checking.projects]) === JSON.stringify([next.creation?.agents, next.creation?.projects])
        if (!resumeDraft) sessionVersion = version
        if (!next?.writable) interruptedAt = version
        session = next?.creation ? {
          ...next, creation: resumeDraft ? checking : { ...next.creation, pending },
        } : next
        previous.current = session?.creation ? { provider, session, handoff } : undefined
        if (optIn && (!resumeDraft || !opened)) offer()
        else if (!session) setDirectory(undefined)
        else refresh()
      }, () => {
        if (!live || version !== generation) return
        clearOffer()
        if (optIn) offer()
        else setDirectory(undefined)
      })
    }

    function reset() {
      if (!live) return
      session?.creation?.clearInput?.()
      clearOffer()
      if (handoff) handoff.submission = undefined
      previous.current = undefined
      identify()
    }

    function availability({ sessionId, writable }: Availability) {
      if (!live) return
      // Availability may arrive while a foreground identity check is in flight.
      // Re-read that identity without treating a reconnect as a sign-out.
      if (!session) return identify()
      if (sessionId !== session.sessionId || session.writable === writable) return
      session = { ...session, writable: writable === true }
      // Advance the generation in this callback, before React can render or
      // an old handler can dispatch against the restored connection.
      if (session.writable) return refresh()
      interruptedAt = generation
      session.creation?.clearInput?.()
      setDirectory(previous => previous?.current()
        ? { ...previous, session: { ...previous.session, writable: false } }
        : previous)
    }

    function foreground() {
      if (document.visibilityState === 'visible') identify(true)
    }
    void source.listen(refresh, reset, availability).then(remove => {
      if (!live) return remove()
      stop = remove
      document.addEventListener('visibilitychange', foreground)
      identify()
    }, () => { /* Do not show settings without access invalidation. */ })
    return () => {
      live = false
      openHome.current = undefined
      if (optIn) previous.current = undefined
      stop?.()
      document.removeEventListener('visibilitychange', foreground)
    }
  }, [watch, source, optIn, handoff])
  useEffect(() => {
    if (enabled) openHome.current?.()
  }, [enabled, source, handoff])
  return { directory: enabled ? directory : undefined, entry: enabled ? entry : undefined }
}
