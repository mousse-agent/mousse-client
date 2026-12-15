import { useEffect, useState } from 'react'
import type { Availability, GroupSummary, GroupsSource, Session } from './contract'
import { bounded } from './creation'
import { nativeGroups } from './native'

export type Directory = {
  session: Session
  sessionVersion: number
  version: number
  groups: GroupSummary[]
  status: 'loading' | 'ready' | 'failed'
  current(): boolean
  canWrite(): boolean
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

export function useGroups(enabled: boolean, source: GroupsSource | undefined = enabled ? nativeGroups() : undefined) {
  const [directory, setDirectory] = useState<Directory>()
  useEffect(() => {
    setDirectory(undefined)
    if (!enabled || !source) return
    const provider = source
    let live = true
    let generation = 0
    let sessionVersion = 0
    let stop: (() => void) | undefined
    let session: Session | undefined

    function refresh() {
      void reload(false)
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
            if ('opId' in input && (!ready || !canWrite())) return Promise.reject({ code: 'offline' })
            return sourceSession.request(method, input)
          },
        }
      }
      const directory = {
        session: scopedSession(false), sessionVersion, version, groups: [], current,
        canWrite: () => false,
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
        if (current()) setDirectory({ ...directory, status: 'failed' })
      }
    }

    function reset() {
      if (!live) return
      const version = ++generation
      sessionVersion = version
      session = undefined
      setDirectory(undefined)
      void provider.session().then(next => {
        if (!live || version !== generation) return
        session = next?.creation ? { ...next, creation: { ...next.creation, pending: undefined } } : next
        refresh()
      }, () => { /* An unavailable capability leaves existing chats alone. */ })
    }

    function availability({ sessionId, writable }: Availability) {
      if (!live) return
      if (!session) return reset()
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
      if (document.visibilityState === 'visible') reset()
    }
    void source.listen(refresh, reset, availability).then(remove => {
      if (!live) return remove()
      stop = remove
      document.addEventListener('visibilitychange', foreground)
      reset()
    }, () => { /* Do not show settings without access invalidation. */ })
    return () => {
      live = false
      stop?.()
      document.removeEventListener('visibilitychange', foreground)
    }
  }, [enabled, source])
  return enabled ? directory : undefined
}
