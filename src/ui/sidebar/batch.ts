// Changes to several threads at once from the Threads tab's selection mode, across computers: what each of the
// batch actions applies to. The actions themselves go to each thread's own computer (HomeScreen).
import type { ComputerLists, ListThread, RunState } from '../../connection/types'
import { splitKey } from './model'

/** A picked thread, with the computer that runs it and its id there. */
export interface BatchTarget {
  /** Its merged key in the home list. */
  key: string
  nodeId: string
  threadId: string
  thread: ListThread
  state?: RunState
}

/** The picked threads still in the merged lists, in list order; keys that left the lists are dropped. */
export function batchTargets(keys: ReadonlySet<string>, lists: ComputerLists): BatchTarget[] {
  return lists.threads.flatMap((thread) => {
    const split = keys.has(thread.id) ? splitKey(thread.id) : undefined
    return split ? [{ key: thread.id, nodeId: split.nodeId, threadId: split.id, thread, ...(lists.status[thread.id] ? { state: lists.status[thread.id]!.state } : {}) }] : []
  })
}

/**
 * Pin or unpin: unpins when every picked thread is pinned, else pins the ones that are not. Archived threads have no
 * pin on the desktop and are left out.
 */
export function pinPlan(targets: readonly BatchTarget[]): { pinned: boolean; targets: BatchTarget[] } {
  const open = targets.filter((target) => !target.thread.settled)
  const pinned = open.length > 0 && open.every((target) => target.thread.pinned)
  return { pinned: !pinned, targets: open.filter((target) => target.thread.pinned === pinned) }
}

/**
 * Archive: the picked threads not archived yet. A working thread would be stopped, so those are held apart and
 * archived only after their own confirmation.
 */
export function archivePlan(targets: readonly BatchTarget[]): { idle: BatchTarget[]; working: BatchTarget[] } {
  const open = targets.filter((target) => !target.thread.settled)
  return { idle: open.filter((target) => target.state !== 'processing'), working: open.filter((target) => target.state === 'processing') }
}

/** Mark read: the picked threads that show Done, on computers that offer `threads.markSeen`. */
export function unreadTargets(targets: readonly BatchTarget[], markSeen: (nodeId: string) => boolean): BatchTarget[] {
  return targets.filter((target) => target.state === 'completed' && markSeen(target.nodeId))
}

/** "1 thread", "3 threads". */
export const threadCount = (count: number) => `${count} ${count === 1 ? 'thread' : 'threads'}`
