// Changes to several threads at once from the Threads tab's selection mode, across computers: what each of the
// batch actions applies to. The actions themselves go to each thread's own computer (HomeScreen).
import type { ComputerLists, ListThread, RunState } from '../../connection/types'
import { threadLink } from '../lib/mousseLinks'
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

/**
 * Unarchive: every picked thread, when all of them are archived, as the desktop's Archive turns into Unarchive on an
 * archived thread. With any open thread picked the bar archives instead (`archivePlan`), as Pin pins until all are pinned.
 */
export function unarchiveTargets(targets: readonly BatchTarget[]): BatchTarget[] {
  return targets.length && targets.every((target) => target.thread.settled) ? [...targets] : []
}

/** Mark read: the picked threads that show Done, on computers that offer `threads.markSeen`. */
export function unreadTargets(targets: readonly BatchTarget[], markSeen: (nodeId: string) => boolean): BatchTarget[] {
  return targets.filter((target) => target.state === 'completed' && markSeen(target.nodeId))
}

/**
 * The picked threads' references, one link per line, as the desktop's Copy reference writes them:
 * `mousse://thread/cmp_<computer>:<id>`, which means the same thread on every device. The id this phone pairs with a
 * computer by means nothing elsewhere, so a thread whose computer has not proved its computer id is named by its own
 * id alone, which opens in the chats of the computer that runs it.
 */
export function referenceText(targets: readonly BatchTarget[], computerId: (nodeId: string) => string | undefined): string {
  return targets.flatMap((target) => {
    const computer = computerId(target.nodeId)
    return threadLink(computer ? `${computer}:${target.threadId}` : target.threadId)?.href ?? []
  }).join('\n')
}

/** "1 thread", "3 threads". */
export const threadCount = (count: number) => `${count} ${count === 1 ? 'thread' : 'threads'}`

/** "Archived: 2 threads. 1 thread didn’t change: offline." — failures grouped by reason, with their counts. */
export function outcomeText(verb: string, done: number, failures: readonly string[]): string {
  const groups = new Map<string, number>()
  for (const reason of failures) groups.set(reason, (groups.get(reason) ?? 0) + 1)
  const failed = [...groups].map(([reason, count]) => `${threadCount(count)} didn’t change: ${reason.replace(/\.$/, '')}.`).join(' ')
  const lead = done ? `${verb}: ${threadCount(done)}.` : ''
  return [lead, failed].filter(Boolean).join(' ')
}
