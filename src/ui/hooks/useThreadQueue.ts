import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { splitAppendedFiles } from '../../connection/attachedFilesMarker'
import type { ChatImage, ChatItem, ComputerSession, QueuedMessage, SentTile, SteerWaitRef } from '../../connection/types'
import { canReorderQueued, isSteerNotReady, isUncertain } from '../../connection/types'
import { plainErrorMessage } from '../lib/plainError'
import { retrySteer, stopSteer, useSteersWaiting } from '../lib/steerRetry'
import { wordsBesideImages } from '../../connection/timelineItems'
import { hasContent, landedSteerCopies, placeMessages, steerKeyOf, steerOnTheWay, steersAfterRead, STEER_SETTLE_MS, type SteerOnTheWay } from '../lib/steersOnTheWay'
import { keepSentPictures } from '../timeline/replyImageSources'
import { showToast } from '../toast/toastStore'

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

export interface EnqueueOptions {
  /** Answers true for a failure the caller shows itself; it is then not the queue's error. */
  handled?(cause: unknown): boolean
  /** The send's key (`SendOptions.clientRequestId`): the computer's item carries it and takes the shown message's place. */
  key?: string
  /** The message's pictures, shown from this phone, also once the computer lists it. */
  images?: ChatImage[]
  /** Its pictures, videos and files as they show while they go up (`QueueRow.tiles`). */
  tiles?: readonly SentTile[]
}

/** A message the queue shows. */
export interface QueueRow extends QueuedMessage {
  /** Its files are still going up from this phone: it shows as a message on its way until the computer lists it. */
  tiles?: readonly SentTile[]
  /** The same tiles once the computer lists it: they show until what this phone kept of each file is found by its path. */
  sent?: readonly SentTile[]
}

/** A message sent from here to the queue. */
interface QueuedSend {
  key: string
  /** The message as the phone shows it until the computer lists it. */
  item: QueueRow
  /** The computer has listed it: its item shows in place of this one, whatever the send still waits for. */
  listed?: boolean
  /** The send was answered, and the queue read after it. */
  settled?: boolean
}

export interface ThreadQueue {
  /**
   * The messages waiting, in order; one still on its way to the computer shows last, busy. A message moved into the
   * running reply is not among them while the thread shows it there (`placeMessages`).
   */
  items: QueueRow[]
  busyIds: ReadonlySet<string>
  /** Messages waiting to be moved into the reply once it has started its turn: they say "Will steer when the thread starts". */
  steersWaiting?: ReadonlySet<string>
  error?: string
  clearError(): void
  hold: QueueHold | null
  editDraft?: QueueEditDraft
  refresh(): void
  /** Queues through `work`, with the message shown last in the queue until the computer lists it. */
  enqueue(text: string, work: () => Promise<unknown>, options?: EnqueueOptions): Promise<boolean>
  /** Whether the queue shows, or has shown, the message sent with this key: the thread then draws no row of its own for it. */
  has(key: string): boolean
  /**
   * Sends the message into the running reply now (or starts it when nothing runs); it leaves the list at once. One whose
   * delivery is uncertain is sent again instead, as a turn of its own.
   */
  steer(itemId: string): void
  /**
   * Steers the thread does not show yet, drawn at the end of the running reply (`withSteersOnTheWay`) until the
   * computer's copy arrives: those sent from here, from the moment they are sent, and any the computer lists as unread.
   */
  steersOnTheWay: SteerOnTheWay[]
  /**
   * A steer typed in the composer is on its way, as the send `key`: drawn in the reply at once, when the reply takes
   * steers now. Returns whether it is drawn, for `endSteer`.
   */
  beginSteer(text: string, key: string): boolean
  /** The steer's send answered: `taken` keeps it drawn until its copy arrives; otherwise it goes at once. */
  endSteer(key: string, taken: boolean): void
  /** Send now on the steers the reply waits to take (`MousseSession.sendSteersNow`); a failure shows as the queue's. */
  sendSteersNow(wait: SteerWaitRef): Promise<boolean>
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

/**
 * The sends once the queue is read: one the computer lists shows as the computer's item, matched by the send's key and
 * never by its words (two messages may say the same). It is kept, for its pictures, until it has left the queue.
 */
function sendsAfterRead(sends: QueuedSend[], items: readonly QueuedMessage[]): QueuedSend[] {
  let changed = false
  const next = sends.flatMap((send) => {
    const here = items.some((item) => item.clientRequestId === send.key)
    if (here ? send.listed : !send.settled) return [send]
    changed = true
    return here ? [{ ...send, listed: true }] : []
  })
  return changed ? next : sends
}

export const isOptimisticQueueItem = (item: QueuedMessage): boolean => item.id.startsWith('optimistic:')

/**
 * The words of a queued message an edit works on: without the line naming its files, which the editor puts back
 * (QueuedEditor), and none for pictures alone.
 */
export function editableWords(item: Pick<QueuedMessage, 'content' | 'images'>): string {
  return wordsBesideImages(splitAppendedFiles(item.content).text, item.images)
}

/**
 * The queue as the computer lists it, with the pictures and files sent from here: it lists a message's pictures by name
 * only, and its files by name and path. The same list when none was.
 */
function withSentFiles(listed: QueuedMessage[], sends: readonly QueuedSend[]): QueueRow[] {
  const attached = new Map(sends.flatMap(({ key, item }) => (item.images || item.tiles ? [[key, item] as const] : [])))
  if (!attached.size) return listed
  return listed.map((item) => {
    const own = item.clientRequestId ? attached.get(item.clientRequestId) : undefined
    return own ? { ...item, ...(own.images ? { images: own.images } : {}), ...(own.tiles ? { sent: own.tiles } : {}) } : item
  })
}

/** Whether the queue lets this item's text change: a pending message a person wrote, with nothing of Mousse's around it. */
export function canEditQueued(item: QueuedMessage): boolean {
  return !isOptimisticQueueItem(item) && !item.agent && item.agentWords === undefined && item.state === 'pending' && item.intent !== 'steer'
}

/** Open edits by thread, so a visit to another thread and back keeps the editor and its draft. */
const openEdits = new Map<string, QueueEditDraft>()

/** What the queue needs of the thread: what waits, and to draw steers in its reply. */
export interface QueueThread {
  /** The thread's rows: a steer drawn in the reply goes once its copy is among them. */
  items: readonly ChatItem[]
  /** The running reply takes a steer now (`replyTakesSteer`): only then is one drawn in it. */
  takesSteer: boolean
  /** The queue as the thread's live view has it (`ThreadDisplayState.queue`). */
  queue?: QueuedMessage[]
}

const NO_THREAD: QueueThread = { items: [], takesSteer: false }
const NO_STEERS: SteerOnTheWay[] = []

/**
 * The thread's message queue on the computer, as the desktop's useThreadQueue: as the thread's live view has it, and
 * read once more after each change made here.
 */
export function useThreadQueue(session: ComputerSession, threadId: string, active: boolean, hold: QueueHold | null = null, thread: QueueThread = NO_THREAD, signal?: AbortSignal): ThreadQueue {
  const editKey = `${session.nodeId}.${threadId}`
  const [listed, setListed] = useState<QueuedMessage[]>([])
  const [sends, setSends] = useState<QueuedSend[]>([])
  const latestListed = useRef<QueuedMessage[]>([])
  // The messages an action here is taking out of the queue, each with the reads of the queue started when the computer
  // had done it (none while it is asked): the first read after that says where the message is.
  const [hidden, setHidden] = useState<ReadonlyMap<string, number | undefined>>(new Map())
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set())
  const [error, setError] = useState<string>()
  const [editDraft, setEditDraft] = useState<QueueEditDraft | undefined>(() => openEdits.get(editKey))
  const alive = useRef(true)
  const owner = useMemo(() => ({ session, threadId, signal }), [session, threadId, signal])
  const currentOwner = useRef(owner)
  const steersWaiting = useSteersWaiting(session.nodeId, threadId)
  const generation = useRef(0)
  /** Reads of the queue started, and the newest that answered: an older answer changes nothing. */
  const reads = useRef(0)
  const lastRead = useRef(0)
  // Steers sent from here on their way into the running reply, drawn there until their copy arrives or a read of the
  // queue finds them waiting there.
  const [onTheWay, setOnTheWay] = useState<SteerOnTheWay[]>([])
  const settleTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const latestThread = useRef(thread)
  latestThread.current = thread

  useLayoutEffect(() => {
    currentOwner.current = owner
    alive.current = true
    setListed([])
    latestListed.current = []
    setSends([])
    setHidden(new Map())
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

  // What the queue holds after the `started`th read of it.
  const take = useCallback((items: QueuedMessage[], started: number) => {
    lastRead.current = started
    latestListed.current = items
    setSends((current) => sendsAfterRead(current, items))
    setListed((current) => sameQueue(current, items) ? current : items)
    // What the computer took or removed before this read is where the read says it is.
    setOnTheWay((current) => steersAfterRead(current, items, started))
    setHidden((current) => {
      const next = [...current].filter(([id, done]) => (done === undefined || done >= started) && items.some((item) => item.id === id))
      return next.length === current.size ? current : new Map(next)
    })
  }, [])
  // What the thread's view says is a read that answers at once: one asked for before it and still on its way is older.
  const viewed = thread.queue
  useLayoutEffect(() => {
    if (viewed) take(viewed, ++reads.current)
  }, [viewed, take, owner])

  const read = useCallback(async (): Promise<void> => {
    const asked = generation.current
    const started = ++reads.current
    const items = await session.listQueue(threadId)
    if (signal?.aborted || !alive.current || asked !== generation.current || started < lastRead.current) return
    take(items, started)
  }, [session, threadId, signal, take])
  const refresh = useCallback(() => {
    if (signal?.aborted || !alive.current || currentOwner.current !== owner) return
    read().catch(() => undefined)
  }, [owner, read, signal])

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

  const enqueue = async (text: string, work: () => Promise<unknown>, { handled, key = crypto.randomUUID(), images, tiles }: EnqueueOptions = {}) => {
    const asked = generation.current
    const item: QueueRow = { id: `optimistic:${key}`, content: text, ...(images?.length ? { images } : {}), ...(tiles?.length ? { tiles } : {}), clientRequestId: key, enqueuedAt: Date.now(), intent: 'normal', state: 'pending' }
    setSends((current) => [...current, { key, item }])
    try {
      return await run(work, handled, asked)
    } finally {
      // Dropped once the list that has the message is read (a moment later), never before.
      const settle = () => {
        if (shown(asked)) setSends((current) => sendsAfterRead(current.map((send) => (send.key === key ? { ...send, settled: true } : send)), latestListed.current))
      }
      if (shown(asked)) void read().then(settle, settle)
    }
  }

  const dropSteer = useCallback((key: string) => {
    setOnTheWay((current) => (current.some((steer) => steer.key === key) ? current.filter((steer) => steer.key !== key) : current))
  }, [])
  /** Draws a steer in the running reply from now on, when the reply takes steers now. */
  const drawSteer = (key: string, text: string, item?: QueuedMessage): boolean => {
    const { items: rows, takesSteer } = latestThread.current
    if (!takesSteer) return false
    const drawn = steerOnTheWay(key, text, rows, { ...(item ? { itemId: item.id, images: item.images, agent: item.agent } : {}), queued: listed })
    if (!hasContent(drawn)) return false
    setOnTheWay((current) => [...current.filter((steer) => steer.key !== key), drawn])
    return true
  }
  const endSteer = useCallback((key: string, taken: boolean) => {
    if (!taken) { dropSteer(key); return }
    // Taken: from its next read on, the queue says where the message is.
    const started = reads.current
    setOnTheWay((current) => current.map((steer) => (steer.key === key ? { ...steer, taken: started } : steer)))
  }, [dropSteer])
  const hide = (id: string, done?: number) => setHidden((current) => new Map(current).set(id, done))
  const unhide = (id: string) => setHidden((current) => new Map([...current].filter(([entry]) => entry !== id)))
  // One that left the queue goes after a while when its copy never comes (a reply another process runs).
  useEffect(() => {
    const timers = settleTimers.current
    const left = new Set(onTheWay.flatMap((steer) => (steer.left ? [steer.key] : [])))
    for (const [key, timer] of timers) if (!left.has(key)) { clearTimeout(timer); timers.delete(key) }
    for (const key of left) if (!timers.has(key)) timers.set(key, setTimeout(() => dropSteer(key), STEER_SETTLE_MS))
  }, [onTheWay, dropSteer])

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
    // A copy that settled one steer never settles another: two steers with the same words each wait for their own.
    const used = [...landed.values()]
    setOnTheWay((current) => current
      .filter((steer) => !landed.has(steer.key))
      .map((steer) => ({ ...steer, known: [...steer.known, ...used.filter((id) => !steer.known.includes(id))] })))
  }, [onTheWay, rows, active, dropSteer])

  // A picture or file sent from here shows from here, in the queue and in the reply, and a picture still does once the
  // thread is left and opened again, or its copy names it only (a file is found by its path: `sentAttachments.ts`).
  const waiting = useMemo(() => withSentFiles(listed, sends), [listed, sends])
  useEffect(() => {
    if (waiting !== listed) for (const item of waiting) keepSentPictures(session.nodeId, threadId, item.id, item.images)
  }, [waiting, listed, session, threadId])

  const steer = (itemId: string) => {
    // A second tap while the first is on its way sends nothing more, nor one (from the list or its menu) while the
    // phone already moves it in once the reply runs.
    if (busyIds.has(itemId) || steersWaiting.has(itemId)) return
    markBusy(itemId, true)
    const item = waiting.find((entry) => entry.id === itemId)
    const asked = generation.current
    // The computer sends one that may have been delivered again as a turn of its own: it stays in the list, busy.
    if (item && isUncertain(item)) {
      void run(() => session.resolveUncertain(threadId, itemId, 'resend'), undefined, asked).then(() => { if (shown(asked)) markBusy(itemId, false) })
      return
    }
    hide(itemId)
    // Sent into a running reply, it shows there at once, where its copy will land, with its pictures and files. A reply
    // that has not started its turn yet takes the message once it runs: it stays in the list, saying so, and is moved
    // in quietly then, never shown as an error.
    const key = steerKeyOf(itemId)
    const drawn = !!item && drawSteer(key, item.agentWords ?? item.content, item)
    let notReady = false
    void run(async () => {
      await session.steerQueued(threadId, itemId)
      // Another thread opened meanwhile: its drawings were cleared then, and a newer try may draw under the same key.
      if (!shown(asked)) return
      hide(itemId, reads.current)
      if (drawn) endSteer(key, true)
    }, (cause) => (notReady = isSteerNotReady(cause)), asked).then((ok) => {
      if (notReady) retrySteer(session, threadId, itemId)
      if (!shown(asked)) return
      markBusy(itemId, false)
      if (ok) return
      dropSteer(key)
      unhide(itemId)
    })
  }

  const sendWaiting = useRef<(wait: SteerWaitRef) => Promise<boolean>>(async () => false)
  sendWaiting.current = async (wait) => {
    let sent = false
    await run(async () => { sent = await session.sendSteersNow(threadId, wait) })
    return sent
  }
  /** The same function always: the thread's rows take it, and only a change of theirs should draw them again. */
  const sendSteersNow = useCallback((wait: SteerWaitRef) => sendWaiting.current(wait), [])

  const beginSteer = (text: string, key: string): boolean => drawSteer(key, text)

  const remove = (itemId: string) => {
    if (busyIds.has(itemId)) return
    markBusy(itemId, true)
    hide(itemId)
    const item = listed.find((entry) => entry.id === itemId)
    // A message the phone was moving into the reply: no further try goes for it, and one already on its way decides
    // first. If it took the message into the reply, there is nothing left to remove. The removal still goes if the
    // person opened another thread meanwhile, but only this thread's screen hears how it went.
    const asked = generation.current
    void stopSteer(session.nodeId, threadId, itemId).then(async (wentIn) => {
      if (wentIn) {
        showToast({ key: `queue-remove:${itemId}`, message: 'It had already gone into the reply.' })
        if (shown(asked)) { markBusy(itemId, false); hide(itemId, reads.current); refresh() }
        return
      }
      const ok = await run(async () => {
        await (item && isUncertain(item) ? session.resolveUncertain(threadId, itemId, 'dismiss') : session.removeQueued(threadId, itemId))
        if (shown(asked)) hide(itemId, reads.current)
      }, undefined, asked)
      if (!shown(asked)) return
      markBusy(itemId, false)
      if (!ok) unhide(itemId)
    })
  }

  const takesSteer = thread.takesSteer
  const { items, steersOnTheWay } = useMemo(() => {
    // Once the reply has ended, nothing is drawn in it.
    const { queue, reply } = placeMessages({ listed: waiting, sent: active ? onTheWay : NO_STEERS, hidden, rows, takesSteer })
    return { items: [...queue, ...sends.flatMap((send) => (send.listed ? [] : [send.item]))], steersOnTheWay: reply.length ? reply : NO_STEERS }
  }, [waiting, rows, takesSteer, active, hidden, onTheWay, sends])

  // Up or down past the message shown next to it. The order sent to the computer has every message whose place can
  // change, also those the queue does not show, and no other: it refuses one with a message the reply has already.
  const move = (itemId: string, delta: -1 | 1) => {
    // Agents' messages wait apart (QueuedMessages): one of yours moves past the next of yours.
    const visible = items.filter((entry) => !isOptimisticQueueItem(entry) && !entry.agent && canReorderQueued(entry)).map((entry) => entry.id)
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
    has: (key) => sends.some((send) => send.key === key) || listed.some((item) => item.clientRequestId === key),
    steer,
    steersOnTheWay,
    beginSteer,
    endSteer,
    sendSteersNow,
    remove,
    move,
    startEdit: (item) => setEdit({ itemId: item.id, base: item.content, draft: editableWords(item) }),
    updateEdit: (patch) => { if (editDraft) setEdit({ ...editDraft, ...patch }) },
    closeEdit: () => setEdit(undefined),
    saveEdit,
  }
}
