import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { splitAppendedFiles } from '../../connection/attachedFilesMarker'
import type { ChatItem, ComputerSession, QueuedMessage } from '../../connection/types'
import { canReorderQueued, isSteerNotReady } from '../../connection/types'
import { plainErrorMessage } from '../lib/plainError'
import { retrySteer, stopSteer, useSteersWaiting } from '../lib/steerRetry'
import { landedSteerCopies, listedSteer, movesIntoReply, queueItemsOnTheWay, steerOnTheWay, STEER_SETTLE_MS, unreadSteers, type SteerOnTheWay } from '../lib/steersOnTheWay'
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
  /**
   * The messages waiting, in order; one still on its way to the computer shows last, busy. A message moved into the
   * running reply (`movesIntoReply`) is not among them: the thread shows it there. It is only while no reply can draw it.
   */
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
  enqueue(text: string, work: () => Promise<unknown>, handled?: (cause: unknown) => boolean, key?: string): Promise<boolean>
  /** Sends the message into the running reply now (or starts it when nothing runs); it leaves the list at once. */
  steer(itemId: string): void
  /**
   * Steers the thread does not show yet, drawn at the end of the running reply (`withSteersOnTheWay`) until the
   * computer's copy arrives: those sent from here, from the moment they are sent, and any the computer lists as unread.
   */
  steersOnTheWay: SteerOnTheWay[]
  /**
   * A steer typed in the composer is on its way: drawn in the reply at once, when the reply takes steers now. Returns
   * its key for `endSteer`, or undefined when it is not drawn.
   */
  beginSteer(text: string): string | undefined
  /** The steer's send answered: `taken` keeps it drawn until its copy arrives; otherwise it goes at once. */
  endSteer(key: string, taken: boolean): void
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

/** What the queue needs of the thread to draw steers in its reply. */
export interface QueueThread {
  /** The thread's rows: a steer drawn in the reply goes once its copy is among them. */
  items: readonly ChatItem[]
  /** The running reply takes a steer now (`replyTakesSteer`): only then is one drawn in it. */
  takesSteer: boolean
}

const NO_THREAD: QueueThread = { items: [], takesSteer: false }

/**
 * The thread's message queue on the computer, as the desktop's useThreadQueue: read on open, when a
 * turn starts or ends, and every few seconds while a turn runs or messages wait.
 */
export function useThreadQueue(session: ComputerSession, threadId: string, active: boolean, hold: QueueHold | null = null, thread: QueueThread = NO_THREAD, signal?: AbortSignal): ThreadQueue {
  const editKey = `${session.nodeId}.${threadId}`
  const [listed, setListed] = useState<QueuedMessage[]>([])
  const [optimistic, setOptimistic] = useState<QueuedMessage[]>([])
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set())
  const [error, setError] = useState<string>()
  const [editDraft, setEditDraft] = useState<QueueEditDraft | undefined>(() => openEdits.get(editKey))
  const alive = useRef(true)
  const owner = useMemo(() => ({ session, threadId, signal }), [session, threadId, signal])
  const currentOwner = useRef(owner)
  const steersWaiting = useSteersWaiting(session.nodeId, threadId)
  const generation = useRef(0)
  // Steers sent from here on their way into the running reply, drawn there until their copy arrives.
  const [onTheWay, setOnTheWay] = useState<SteerOnTheWay[]>([])
  const drawnNow = useRef(onTheWay)
  drawnNow.current = onTheWay
  const settleTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const latestThread = useRef(thread)
  latestThread.current = thread

  useLayoutEffect(() => {
    currentOwner.current = owner
    alive.current = true
    setListed([])
    setOptimistic([])
    setHidden(new Set())
    setBusyIds(new Set())
    setError(undefined)
    setEditDraft(openEdits.get(editKey))
    const timers = settleTimers.current
    return () => {
      alive.current = false
      generation.current++
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
      setOnTheWay([])
    }
  }, [owner, editKey])

  const refresh = useCallback(() => {
    if (signal?.aborted || !alive.current || currentOwner.current !== owner) return
    const asked = generation.current
    session.listQueue(threadId).then((items) => {
      if (signal?.aborted || !alive.current || asked !== generation.current) return
      // A poll that finds the queue as it was changes nothing, so the thread does not render again every few seconds.
      setListed((current) => sameQueue(current, items) ? current : items)
      // A message sent now that the computer still lists stays hidden only while that call runs.
      setHidden((current) => current.size ? new Set([...current].filter((id) => items.some((item) => item.id === id))) : current)
    }, () => undefined)
  }, [owner, session, threadId, signal])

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
  const shown = (asked: number) => !signal?.aborted && alive.current && asked === generation.current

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

  const enqueue = async (text: string, work: () => Promise<unknown>, handled?: (cause: unknown) => boolean, key = crypto.randomUUID()) => {
    const asked = generation.current
    const item: QueuedMessage = { id: `optimistic:${key}`, content: text, imageCount: 0, enqueuedAt: Date.now(), intent: 'normal', state: 'pending' }
    setOptimistic((current) => [...current, item])
    try {
      return await run(work, handled, asked)
    } finally {
      // Dropped once the list that has the message is read (a moment later), never before.
      if (shown(asked)) void session.listQueue(threadId).then((items) => {
        if (!shown(asked)) return
        setListed(items)
        setOptimistic((current) => current.filter((entry) => entry.id !== item.id))
      }, () => { if (shown(asked)) setOptimistic((current) => current.filter((entry) => entry.id !== item.id)) })
    }
  }

  const dropSteer = useCallback((key: string) => {
    clearTimeout(settleTimers.current.get(key))
    settleTimers.current.delete(key)
    setOnTheWay((current) => (current.some((steer) => steer.key === key) ? current.filter((steer) => steer.key !== key) : current))
  }, [])
  /** Draws a steer in the running reply from now on, when the reply takes steers now. */
  const drawSteer = (key: string, text: string, itemId?: string): boolean => {
    const { items: rows, takesSteer } = latestThread.current
    if (!takesSteer || !text.trim()) return false
    const drawn = steerOnTheWay(key, text, rows, itemId ? { itemId } : { queued: listed })
    setOnTheWay((current) => [...current.filter((steer) => steer.key !== key), drawn])
    return true
  }
  const endSteer = useCallback((key: string, taken: boolean) => {
    if (!taken) { dropSteer(key); return }
    // Taken: drawn until its copy shows (it may have already). One whose copy never comes (a reply another process
    // runs) goes after a while.
    if (!drawnNow.current.some((steer) => steer.key === key)) return
    clearTimeout(settleTimers.current.get(key))
    settleTimers.current.set(key, setTimeout(() => dropSteer(key), STEER_SETTLE_MS))
  }, [dropSteer])

  // A drawn steer goes once its copy is in the thread, or once the reply it joined has ended (a copy the reply never
  // read is taken out of it, and the message waits in the queue or starts a turn of its own).
  const rows = thread.items
  useEffect(() => {
    if (!onTheWay.length) return
    if (!active) {
      for (const steer of onTheWay) dropSteer(steer.key)
      return
    }
    const landed = landedSteerCopies(onTheWay, rows)
    if (!landed.size) return
    for (const key of landed.keys()) {
      clearTimeout(settleTimers.current.get(key))
      settleTimers.current.delete(key)
    }
    // A copy that settled one steer never settles another: two steers with the same words each wait for their own.
    const used = [...landed.values()]
    setOnTheWay((current) => current
      .filter((steer) => !landed.has(steer.key))
      .map((steer) => ({ ...steer, known: [...steer.known, ...used.filter((id) => !steer.known.includes(id))] })))
  }, [onTheWay, rows, active, dropSteer])
  // A message the queue lists as waiting again after it was moved into the reply (the reply ended or was stopped before
  // it read the message): it shows there again at once.
  const seenSteering = useRef(new Set<string>())
  useEffect(() => {
    for (const item of listed) {
      if (movesIntoReply(item)) seenSteering.current.add(item.id)
      else if (item.state === 'pending' && seenSteering.current.delete(item.id)) {
        dropSteer(`item:${item.id}`)
        setHidden((current) => (current.has(item.id) ? new Set([...current].filter((id) => id !== item.id)) : current))
      }
    }
  }, [listed, dropSteer])

  const steer = (itemId: string) => {
    // A second tap while the first is on its way sends nothing more, nor one (from the list or its menu) while the
    // phone already moves it in once the reply runs.
    if (busyIds.has(itemId) || steersWaiting.has(itemId)) return
    markBusy(itemId, true)
    setHidden((current) => new Set(current).add(itemId))
    // Sent into a running reply, it shows there at once, where its copy will land. One with pictures or files shows
    // once its copy, which has them, arrives. A reply that has not started its turn yet takes the message once it
    // runs: it stays in the list, saying so, and is moved in quietly then, never shown as an error.
    const key = `item:${itemId}`
    // What an earlier try was seen doing (moved in, then put back) says nothing about this one.
    seenSteering.current.delete(itemId)
    const item = listed.find((entry) => entry.id === itemId)
    const wordsOnly = !!item && item.imageCount === 0 && !splitAppendedFiles(item.content).line
    const drawn = wordsOnly && drawSteer(key, item.content, itemId)
    let notReady = false
    const asked = generation.current
    void run(() => session.steerQueued(threadId, itemId), (cause) => (notReady = isSteerNotReady(cause)), asked).then((ok) => {
      if (notReady) retrySteer(session, threadId, itemId)
      // Another thread opened meanwhile: its drawings were cleared then, and a newer try may draw under the same key.
      if (!shown(asked)) return
      if (drawn) endSteer(key, ok)
      markBusy(itemId, false)
      if (!ok) setHidden((current) => { const next = new Set(current); next.delete(itemId); return next })
    })
  }

  const beginSteer = (text: string): string | undefined => {
    const key = `composer:${crypto.randomUUID()}`
    return drawSteer(key, text) ? key : undefined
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

  // Each message shows once: in the thread once its copy is there, at the end of the running reply while it is on its
  // way into it (as drawn when it was sent from here, else from the list), and here otherwise.
  const takesSteer = thread.takesSteer
  const { items, steersOnTheWay } = useMemo(() => {
    const drawn = queueItemsOnTheWay(onTheWay, listed)
    const unread = unreadSteers(listed, rows).filter((item) => !drawn.has(item.id))
    const inReply = new Map(takesSteer ? unread.flatMap((item) => { const steer = listedSteer(item, rows); return steer ? [[item.id, steer] as const] : [] }) : [])
    const shows = (item: QueuedMessage) => (movesIntoReply(item) ? unread.includes(item) && !inReply.has(item.id) : !hidden.has(item.id) && !drawn.has(item.id))
    return { items: [...listed.filter(shows), ...optimistic], steersOnTheWay: inReply.size ? [...inReply.values(), ...onTheWay] : onTheWay }
  }, [listed, rows, takesSteer, hidden, onTheWay, optimistic])

  // Up or down past the message shown next to it. The order sent to the computer has every message whose place can
  // change, also those the queue does not show, and no other: it refuses one with a message the reply has already.
  const move = (itemId: string, delta: -1 | 1) => {
    const visible = items.filter((entry) => !isOptimisticQueueItem(entry) && canReorderQueued(entry)).map((entry) => entry.id)
    const neighbor = visible[visible.indexOf(itemId) + delta]
    if (!visible.includes(itemId) || !neighbor) return
    const ids = listed.map((entry) => entry.id).filter((id) => id !== itemId)
    ids.splice(ids.indexOf(neighbor) + (delta > 0 ? 1 : 0), 0, itemId)
    setListed(ids.map((id) => listed.find((entry) => entry.id === id)!))
    const fixed = new Set(listed.filter((entry) => !canReorderQueued(entry)).map((entry) => entry.id))
    void run(() => session.reorderQueue(threadId, ids.filter((id) => !fixed.has(id))))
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
    steersOnTheWay,
    beginSteer,
    endSteer,
    remove,
    move,
    // The words only: the line naming a message's files stays as it is (QueuedEditor puts it back).
    startEdit: (item) => setEdit({ itemId: item.id, base: item.content, draft: splitAppendedFiles(item.content).text }),
    updateEdit: (patch) => { if (editDraft) setEdit({ ...editDraft, ...patch }) },
    closeEdit: () => setEdit(undefined),
    saveEdit,
  }
}
