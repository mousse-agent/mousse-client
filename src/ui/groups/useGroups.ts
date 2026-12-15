import { useEffect, useState } from 'react'
import type { Availability, GroupSummary, GroupsSource, Session } from './contract'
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
      if (!live || !session) return
      const version = ++generation
      const current = () => live && version === generation
      const epoch = sessionVersion
      const directory = {
        session, sessionVersion, version, groups: [], current,
        canWrite: () => current() && session?.writable === true,
        refresh: () => { if (epoch === sessionVersion) refresh() },
      }
      setDirectory({ ...directory, status: 'loading' })
      void list(session, current).then(groups => {
        if (current() && session) setDirectory({ ...directory, session, groups, status: 'ready' })
      }, () => {
        if (current()) setDirectory({ ...directory, status: 'failed' })
      })
    }

    function reset() {
      if (!live) return
      const version = ++generation
      sessionVersion = version
      session = undefined
      setDirectory(undefined)
      void provider.session().then(next => {
        if (!live || version !== generation) return
        if (!next) return
        session = {
          ...next,
          request(method, input) {
            if ('opId' in input && (!live || version !== sessionVersion || !session?.writable)) {
              return Promise.reject({ code: 'offline' })
            }
            return next.request(method, input)
          },
        }
        refresh()
      }, () => { /* An unavailable capability leaves existing chats alone. */ })
    }

    function availability({ sessionId, writable }: Availability) {
      if (!live) return
      if (!session) return reset()
      if (sessionId !== session.sessionId) return
      // Invalidate dispatch synchronously, even for callbacks held by an open confirmation.
      const next = { ...session, writable: writable === true }
      session = next
      setDirectory(previous => previous?.current() ? { ...previous, session: next } : previous)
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
