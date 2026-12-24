import { App as CapacitorApp } from '@capacitor/app'
import { useEffect, useRef, useState } from 'react'
import type { Availability, Changed, GroupSummary, GroupsSource, Session } from './contract'
import { bounded } from './creation'
import { nativeGroups } from './native'

const MANAGED = new Set<string>(['groups.pending.decide', 'groups.leave', 'groups.delete', 'groups.commands.status', 'groups.devices'])

/** A quiet reload that failed is tried again after this long, then each time twice as long, up to the last. */
const RETRY_FIRST_MS = 10_000
const RETRY_LAST_MS = 5 * 60_000

export type Directory = {
  session: Session
  sessionVersion: number
  version: number
  readVersion?: number
  groups: GroupSummary[]
  status: 'loading' | 'ready' | 'failed'
  current(): boolean
  canWrite(): boolean
  refresh(): void
  revalidate(): Promise<Directory | undefined>
}

// Collect a complete authorized list before deciding that a saved selection disappeared.
async function list(session: Session, current: () => boolean) {
  const groups = new Map<string, GroupSummary>()
  const cursors = new Set<string>()
  let cursor: string | undefined
  do {
    const page = await session.request('groups.list', cursor ? { cursor } : {})
    if (!current()) return []
    for (const group of page.groups) {
      if (!group.groupId || groups.has(group.groupId)) throw new Error()
      if (group.discovered) {
        groups.set(group.groupId, {
          ...group,
          name: group.name || `Group ${(group.spaceId ?? group.groupId).slice(0, 6)}`,
          revision: group.revision ?? '0',
          myMemberId: group.myMemberId ?? '',
          role: group.role ?? 'member',
          membersCanAddChannels: false,
          membersCanInvite: false,
          channels: [],
        })
        continue
      }
      if (!group.myMemberId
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

export function useGroups(enabled: boolean, source?: GroupsSource, linked = false) {
  return useDirectory(enabled, source, false, linked).directory
}

export function useGroupsEntry(enabled: boolean) {
  return useDirectory(enabled, undefined, true)
}

type Entry = { open(): void; close(): void }

function useDirectory(requested: boolean, supplied: GroupsSource | undefined, optIn: boolean, linked = false) {
  const [entry, setEntry] = useState<Entry>()
  const [directory, setDirectory] = useState<Directory>()
  const enabled = requested || (optIn && !!directory)
  const source = enabled ? supplied ?? nativeGroups(linked) : undefined
  const previous = useRef<{ provider: GroupsSource; session: Session }>()
  useEffect(() => {
    setDirectory(undefined)
    setEntry(undefined)
    if (!source) return
    const provider = source
    let live = true
    let generation = 0
    let readGeneration = 0
    let retry: ReturnType<typeof setTimeout> | undefined
    let retryWait = RETRY_FIRST_MS
    let sessionVersion = 0
    let stop: (() => void) | undefined
    let session: Session | undefined
    let opened = !optIn
    function offer() {
      const ownerVersion = sessionVersion
      const owner = session
      setEntry(owner?.creation ? {
        open() {
          if (!live || opened || session?.creation !== owner.creation) return
          opened = true
          refresh()
        },
        close() {
          if (!live || !opened || sessionVersion !== ownerVersion) return
          opened = false
          if (session) ++generation
          else setEntry(undefined)
          setDirectory(undefined)
        },
      } : undefined)
    }

    function refresh() {
      if (opened) void reload(false, false)
    }

    function silentRefresh(bumpRead = false) {
      if (bumpRead) ++readGeneration
      if (opened) void reload(false, true)
    }

    function onChanged(event?: Changed) {
      if (!live) return
      if (event?.reason === 'read') return silentRefresh(true)
      if (event?.reason === 'discovery') return silentRefresh(false)
      refresh()
    }

    async function reload(verify: boolean, silent = false): Promise<Directory | undefined> {
      if (!live || !session) return
      const version = ++generation
      const readVersion = readGeneration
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
            // Join requests, leave, delete, devices and their status run through manageV1, not the edit flag.
            const managed = sourceSession.manage === true && MANAGED.has(method)
            if ('opId' in input && (!ready || !current() || (!managed && !canWrite()))) return Promise.reject({ code: 'offline' })
            return sourceSession.request(method, input)
          },
        }
      }
      const directory = {
        session: scopedSession(false), sessionVersion, version, readVersion, groups: [], current,
        canWrite: () => false,
        refresh: () => { if (current()) refresh() },
        revalidate: async () => current() && !!sourceSession.creation ? reload(true, false) : undefined,
      }
      if (!silent) {
        setDirectory({ ...directory, status: 'loading' })
      }
      let expired = false
      try {
        const pages = list(sourceSession, () => !expired && current())
        const groups = await (verify ? bounded(pages) : pages)
        if (!current()) return
        const ready: Directory = { ...directory, session: scopedSession(true), canWrite, groups, status: 'ready' }
        retryWait = RETRY_FIRST_MS
        setDirectory(ready)
        return ready
      } catch {
        expired = true
        if (current() && !silent) {
          setDirectory({ ...directory, status: 'failed' })
        }
        // Nobody sees a quiet one fail, and what it was for is not told again.
        // Any newer reload replaces the retry. Coming back to the app is one.
        if (current() && silent) {
          clearTimeout(retry)
          retry = setTimeout(() => {
            if (current() && document.visibilityState === 'visible') silentRefresh()
          }, retryWait)
          retryWait = Math.min(retryWait * 2, RETRY_LAST_MS)
        }
      }
    }

    function identify(foreground = false) {
      const version = ++generation
      const prior = previous.current
      session = undefined
      if (foreground && opened) {
        setDirectory(old => old && { ...old, status: 'loading', groups: [], canWrite: () => false })
      } else {
        setDirectory(undefined)
        if (optIn) setEntry(undefined)
      }
      void provider.session().then(next => {
        if (!live || version !== generation) return
        sessionVersion = version
        const same = prior?.provider === provider && next && next.profileId === prior.session.profileId
          && next.sessionId === prior.session.sessionId && next.creation?.port.kind === prior.session.creation?.port.kind
        session = next?.creation ? {
          ...next, creation: { ...next.creation, pending: next.creation.pending ?? (same ? prior.session.creation?.pending : undefined) },
        } : next
        previous.current = session ? { provider, session } : undefined
        if (optIn) offer()
        if (!session) setDirectory(undefined)
        else refresh()
      }, () => { if (live && version === generation) { previous.current = undefined; setDirectory(undefined); setEntry(undefined) } })
    }

    function reset() {
      if (!live) return
      previous.current = undefined
      opened = !optIn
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
      setDirectory(previous => previous?.current()
        ? { ...previous, session: { ...previous.session, writable: false } }
        : previous)
    }

    function foreground() {
      if (document.visibilityState === 'visible') identify(true)
    }
    let appHandle: { remove(): Promise<void> } | undefined
    void source.listen(onChanged, reset, availability).then(remove => {
      if (!live) return remove()
      stop = remove
      document.addEventListener('visibilitychange', foreground)
      void Promise.resolve()
        .then(() => CapacitorApp.addListener('appStateChange', ({ isActive }) => {
          if (live && isActive) identify(true)
        }))
        .then(handle => {
          if (!live) void handle.remove()
          else appHandle = handle
        }, () => {})
      identify()
    }, () => { /* Do not show settings without access invalidation. */ })
    return () => {
      live = false
      clearTimeout(retry)
      if (optIn) previous.current = undefined
      stop?.()
      void appHandle?.remove()
      document.removeEventListener('visibilitychange', foreground)
    }
  }, [source, optIn])
  return { directory: enabled ? directory : undefined, entry: enabled ? entry : undefined }
}
