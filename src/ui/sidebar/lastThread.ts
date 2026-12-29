// Which thread the lists mark a little: the one the person used last, beside the one open (the desktop's
// mousse/src/renderer/lib/lastUsedThread.ts). Kept on this phone only.
import { useEffect, useMemo, useRef } from 'react'
import type { ComputerLists, ListThread } from '../../connection/types'

/**
 * A thread shown on this phone, by the key of its row (`mergedKey`): a subagent's thread counts as the row it sits
 * under. `archived`: it was archived already when it was opened.
 */
export interface UsedThread {
  id: string
  archived?: true
}

const USED_KEY = 'mousse.sidebar.usedThreads'
/** The thread on screen and the one before it: one of the two is always the last one that is not open. */
const USED_THREADS = 2

function savedUsedThreads(): UsedThread[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(USED_KEY) ?? '[]')
    return Array.isArray(saved) ? saved.filter((used) => typeof used?.id === 'string') : []
  } catch {
    return []
  }
}

function saveUsedThreads(used: readonly UsedThread[]): void {
  try {
    localStorage.setItem(USED_KEY, JSON.stringify(used))
  } catch {
    // The mark is gone at the next start.
  }
}

/** The row an open thread stands under in the lists. A thread they do not hold yet (one just sent) stands for itself. */
function rowOf(key: string, lists: ComputerLists): { id: string; thread?: ListThread } {
  const byId = new Map(lists.threads.map((thread) => [thread.id, thread]))
  let thread = byId.get(key)
  const seen = new Set<string>()
  while (thread?.parentId && byId.has(thread.parentId) && !seen.has(thread.id)) {
    seen.add(thread.id)
    thread = byId.get(thread.parentId)
  }
  return { id: thread?.id ?? key, ...(thread ? { thread } : {}) }
}

/** The threads used last, newest first, once `key` is open. A chat, a side chat and a thread not sent yet are not used. */
function withUsedThread(used: UsedThread[], key: string, archived: boolean, lists: ComputerLists): UsedThread[] {
  const { id, thread } = rowOf(key, lists)
  if (thread && (!thread.started || thread.sideChat) || lists.chats.some((chat) => chat.threadId === key)) return used
  return [{ id, ...(archived ? { archived } : {}) }, ...used.filter((entry) => entry.id !== id)].slice(0, USED_THREADS)
}

/**
 * The thread used last beside the one open (`openKey`, absent for none). What is open is kept as it opens, so the list
 * knows it after Back, and after the app was closed with the thread on screen.
 */
export function useLastThread(openKey: string | undefined, lists: ComputerLists): UsedThread | undefined {
  const used = useRef<UsedThread[]>()
  used.current ??= savedUsedThreads()
  const opened = useRef<{ key: string; archived: boolean; before: UsedThread[] }>()
  useEffect(() => {
    if (!openKey) {
      opened.current = undefined
      return
    }
    if (opened.current?.key !== openKey) opened.current = { key: openKey, archived: !!rowOf(openKey, lists).thread?.settled, before: used.current! }
    // Lists that come later may say more of the open thread (it is a chat, it sits under another): worked out again from
    // what was used before it.
    const next = withUsedThread(opened.current.before, openKey, opened.current.archived, lists)
    if (JSON.stringify(next) === JSON.stringify(used.current)) return
    used.current = next
    saveUsedThreads(next)
  }, [openKey, lists])
  // What is open is passed over, so this says the same before and after the effect above.
  const openRow = useMemo(() => openKey && rowOf(openKey, lists).id, [openKey, lists])
  return used.current.find((entry) => entry.id !== openRow)
}

/** Whether a thread's row has the mark. Archiving a thread takes it away; one opened from Archived keeps it there. */
export function isLastThread(last: UsedThread | undefined, thread: ListThread): boolean {
  return last?.id === thread.id && (!thread.settled || last.archived === true)
}
