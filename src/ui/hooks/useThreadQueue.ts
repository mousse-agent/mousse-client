import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { splitAppendedFiles } from '../../connection/attachedFilesMarker'
import type { ComputerSession, QueuedMessage } from '../../connection/types'
import { isSteerNotReady } from '../../connection/types'
import { plainErrorMessage } from '../lib/plainError'
import { retrySteer, stopSteer, useSteersWaiting } from '../lib/steerRetry'
import { showToast } from '../toast/toastStore'

const QUEUE_POLL_MS = 4_000

/** An open edit of a queued message: the text it started from (a save expects the message still has it) and the draft. */
export interface QueueEditDraft {
  itemId: string
  base: string
  draft: string
  saving?: boolean
}

/** What holds the queue: a compaction that runs now. Send now on the first message skips it. */
export interface QueueHold {
  historyTokens?: number
}

export interface ThreadQueue {
  /** The messages waiting, in order; one still on its way to the computer shows last, busy. */
  items: QueuedMessage[]
  busyIds: ReadonlySet<string>
  /** Messages waiting to be moved into the reply once it has started its turn: they say "Will steer when the thread starts". */
  steersWaiting?: ReadonlySet<string>
  error?: string
  clearError(): void
  hold: QueueHold | null
  editDraft?: QueueEditDraft
  refresh(): void
  /** Queues through `work`, with the text shown last in the queue until the computer lists it. */
  /** `handled` answers true for a failure the caller shows itself; it is then not the queue's error. */
  enqueue(text: string, work: () => Promise<unknown>, handled?: (cause: unknown) => boolean): Promise<boolean>
  /** Sends the message into the running reply now (or starts it when nothing runs); it leaves the list at once. */
  steer(itemId: string): void
  remove(itemId: string): void
  move(itemId: string, delta: -1 | 1): void
  startEdit(item: QueuedMessage): void
  updateEdit(patch: Partial<Omit<QueueEditDraft, 'itemId'>>): void
  closeEdit(): void
  /** Saves the edit in place; text changed elsewhere meanwhile keeps the editor open with the draft. */
  saveEdit(item: QueuedMessage, text: string): void
}

function sameQueue(a: readonly QueuedMessage[], b: readonly QueuedMessage[]): boolean {
  return a.length === b.length && JSON.stringify(a) === JSON.stringify(b)
}

export const isOptimisticQueueItem = (item: QueuedMessage): boolean => item.id.startsWith('optimistic:')

/** Whether the queue lets this item's text change: a pending message a person wrote. */
export function canEditQueued(item: QueuedMessage): boolean {
  return !isOptimisticQueueItem(item) && item.state === 'pending' && item.intent !== 'steer'
}

/** Open edits by thread, so a visit to another thread and back keeps the editor and its draft. */
const openEdits = new Map<string, QueueEditDraft>()

/**
 * The thread's message queue on the computer, as the desktop's useThreadQueue: read on open, when a
 * turn starts or ends, and every few seconds while a turn runs or messages wait.
 */
export function useThreadQueue(session: ComputerSession, threadId: string, active: boolean, hold: QueueHold | null = null): ThreadQueue {
  const editKey = `${session.nodeId}.${threadId}`
  const [listed, setListed] = useState<QueuedMessage[]>([])
  const [optimistic, setOptimistic] = useState<QueuedMessage[]>([])
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set())
  const [error, setError] = useState<string>()
  const [editDraft, setEditDraft] = useState<QueueEditDraft | undefined>(() => openEdits.get(editKey))
  const alive = useRef(true)
  const steersWaiting = useSteersWaiting(session.nodeId, threadId)
  const generation = useRef(0)

  useEffect(() => {
    alive.current = true
    setListed([])
    setOptimistic([])
    setHidden(new Set())
    setBusyIds(new Set())
    setError(undefined)
    setEditDraft(openEdits.get(editKey))
    return () => { alive.current = false; generation.current++ }
  }, [session, threadId, editKey])

  const refresh = useCallback(() => {
    const asked = generation.current
    session.listQueue(threadId).then((items) => {
      if (!alive.current || asked !== generation.current) return
      // A poll that finds the queue as it was changes nothing, so the thread does not render again every few seconds.
      setListed((current) => sameQueue(current, items) ? current : items)
      // A message sent now that the computer still lists stays hidden only while that call runs.
      setHidden((current) => current.size ? new Set([...current].filter((id) => items.some((item) => item.id === id))) : current)
    }, () => undefined)
  }, [session, threadId])

  const waiting = listed.length > 0 || optimistic.length > 0
  useEffect(() => {
    refresh()
    if (!active && !waiting) return undefined
    const timer = setInterval(refresh, QUEUE_POLL_MS)
    return () => clearInterval(timer)
  }, [active, waiting, refresh])

  const setEdit = useCallback((next: QueueEditDraft | undefined) => {
    if (next) openEdits.set(editKey, next)
    else openEdits.delete(editKey)
    setEditDraft(next)
  }, [editKey])

  // The edited message left the queue (it started, or was removed elsewhere): the editor closes.
  useEffect(() => {
    if (editDraft && !editDraft.saving && listed.length && !listed.some((item) => item.id === editDraft.itemId)) setEdit(undefined)
  }, [listed, editDraft, setEdit])

  const markBusy = (id: string, busy: boolean) => setBusyIds((current) => {
    const next = new Set(current)
    if (busy) next.add(id)
    else next.delete(id)
    return next
  })

  // Whether the thread an action started on is still the one shown: another thread's screen keeps this hook, so a late
  // outcome of the first must not touch (or refresh into) the second.
  const shown = (asked: number) => alive.current && asked === generation.current

  const run = async (work: () => Promise<unknown>, handled?: (cause: unknown) => boolean, asked = generation.current): Promise<boolean> => {
    if (shown(asked)) setError(undefined)
    try {
      await work()
      return true
    } catch (cause) {
      // The caller's handler hears of the failure even once this thread's screen is gone (a refused file keeps its mark).
      if (!handled?.(cause) && shown(asked)) setError(plainErrorMessage(cause))
      return false
    } finally {
      if (shown(asked)) refresh()
    }
  }

  const enqueue = async (text: string, work: () => Promise<unknown>, handled?: (cause: unknown) => boolean) => {
    const item: QueuedMessage = { id: `optimistic:${crypto.randomUUID()}`, content: text, imageCount: 0, enqueuedAt: Date.now(), intent: 'normal', state: 'pending' }
    setOptimistic((current) => [...current, item])
    try {
      return await run(work, handled)
    } finally {
      // Dropped once the list that has the message is read (a moment later), never before.
      const asked = generation.current
      session.listQueue(threadId).then((items) => {
        if (!alive.current || asked !== generation.current) return
        setListed(items)
        setOptimistic((current) => current.filter((entry) => entry.id !== item.id))
      }, () => { if (alive.current) setOptimistic((current) => current.filter((entry) => entry.id !== item.id)) })
    }
  }

  const steer = (itemId: string) => {
    // A second tap while the first is on its way sends nothing more, nor one (from the list or its menu) while the
    // phone already moves it in once the reply runs.
    if (busyIds.has(itemId) || steersWaiting.has(itemId)) return
    markBusy(itemId, true)
    setHidden((current) => new Set(current).add(itemId))
    // A reply that has not started its turn yet takes the message once it runs: it stays in the list, saying so, and
    // is moved in quietly then, never shown as an error.
    let notReady = false
    const asked = generation.current
    void run(() => session.steerQueued(threadId, itemId), (cause) => (notReady = isSteerNotReady(cause)), asked).then((ok) => {
      if (notReady) retrySteer(session, threadId, itemId)
      if (!shown(asked)) return
      markBusy(itemId, false)
      if (!ok) setHidden((current) => { const next = new Set(current); next.delete(itemId); return next })
    })
  }

  const remove = (itemId: string) => {
    if (busyIds.has(itemId)) return
    markBusy(itemId, true)
    setHidden((current) => new Set(current).add(itemId))
    // A message the phone was moving into the reply: no further try goes for it, and one already on its way decides
    // first. If it took the message into the reply, there is nothing left to remove. The removal still goes if the
    // person opened another thread meanwhile, but only this thread's screen hears how it went.
    const asked = generation.current
    void stopSteer(session.nodeId, threadId, itemId).then(async (wentIn) => {
      if (wentIn) {
        showToast({ key: `queue-remove:${itemId}`, message: 'It had already gone into the reply.' })
        if (shown(asked)) { markBusy(itemId, false); refresh() }
        return
      }
      const ok = await run(() => session.removeQueued(threadId, itemId), undefined, asked)
      if (!shown(asked)) return
      markBusy(itemId, false)
      if (!ok) setHidden((current) => { const next = new Set(current); next.delete(itemId); return next })
    })
  }

  const move = (itemId: string, delta: -1 | 1) => {
    const ids = listed.map((entry) => entry.id)
    const from = ids.indexOf(itemId)
    const to = from + delta
    if (from < 0 || to < 0 || to >= ids.length) return
    ids.splice(to, 0, ...ids.splice(from, 1))
    setListed(ids.map((id) => listed.find((entry) => entry.id === id)!))
    void run(() => session.reorderQueue(threadId, ids))
  }

  const saveEdit = (item: QueuedMessage, text: string) => {
    const draft = editDraft
    if (!draft || draft.itemId !== item.id) return
    if (text.trim() === item.content.trim()) { setEdit(undefined); return }
    setEdit({ ...draft, saving: true })
    setError(undefined)
    session.editQueued(threadId, item.id, text, draft.base).then((result) => {
      if (!alive.current) return
      setListed((current) => current.map((entry) => (entry.id === item.id ? result.item : entry)))
      if (result.changed) {
        // Changed elsewhere: a draft with no changes of its own follows the new text; otherwise it is kept.
        const untouched = draft.draft.trim() === draft.base.trim()
        setEdit(untouched ? { itemId: item.id, base: result.item.content, draft: result.item.content } : { ...draft, saving: false })
        return
      }
      setEdit(undefined)
      refresh()
    }, (cause) => {
      if (!alive.current) return
      setError(plainErrorMessage(cause))
      setEdit({ ...draft, saving: false })
      refresh()
    })
  }

  const items = useMemo(() => [...listed.filter((item) => !hidden.has(item.id)), ...optimistic], [listed, hidden, optimistic])
  // A message that was moved into the reply (or left the queue) leaves the list as soon as the phone knows.
  useEffect(() => { refresh() }, [steersWaiting, refresh])

  return {
    items,
    busyIds,
    steersWaiting,
    error,
    clearError: () => setError(undefined),
    hold,
    editDraft,
    refresh,
    enqueue,
    steer,
    remove,
    move,
    // The words only: the line naming a message's files stays as it is (QueuedEditor puts it back).
    startEdit: (item) => setEdit({ itemId: item.id, base: item.content, draft: splitAppendedFiles(item.content).text }),
    updateEdit: (patch) => { if (editDraft) setEdit({ ...editDraft, ...patch }) },
    closeEdit: () => setEdit(undefined),
    saveEdit,
  }
}
