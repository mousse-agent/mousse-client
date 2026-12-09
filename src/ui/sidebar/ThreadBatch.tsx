// The Threads tab's selection mode and swipe to archive: pin or unpin, mark read and archive or unarchive several
// threads at once, each on the computer that runs it. Archiving a working thread stops it, so it happens only after the
// person confirms it: for threads the list shows working, and for any thread the computer refuses as still running
// something (`thread_busy`). Only a confirmed thread is sent with `force`.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ComputerView } from '../../connection/computerStore'
import { OLDER_ARCHIVE, ThreadBusyError, type ThreadActions } from '../../connection/threadActions'
import type { ComputerLists, ListThread } from '../../connection/types'
import { Archive, ArchiveRestore, MailOpen, MoreHorizontal, Pin, PinOff, X } from '../components/icons'
import { Button } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { useConnectionContext } from '../hooks/connection'
import { useLongPress } from '../hooks/useLongPress'
import { useToastFloor } from '../toast/ToastHost'
import { currentToasts, dismissToast } from '../toast/toastStore'
import { archivePlan, batchTargets, limiter, outcomeText, pinPlan, serializer, threadCount, unarchiveTargets, unreadTargets, type BatchTarget } from './batch'
import type { RowComputer } from './Sidebar'
import type { ThreadOptionsResult } from './ThreadOptionsSheet'

type Result = ThreadOptionsResult | { error: string }

/** Changes in flight at once on one computer; its session holds at most 64 requests. */
export const BATCH_PER_COMPUTER = 8

/** How long a held bar button's name stays up. */
export const BAR_TIP_MS = 1500
/** The least room a button's name keeps from the screen's edges. */
const TIP_MARGIN_PX = 8

/**
 * One icon button of the selection bar. `name` is its short name: its tooltip, and what a held finger shows above it,
 * as Android's toolbars do, without acting. `label` is the full accessible name, with the count it acts on.
 *
 * `action` says what it does to which threads. Another device can change the picked threads while a finger is down
 * (archive the one under Archive, which then turns into Unarchive), so a lift acts only when `action` is still what it
 * was when the press began; otherwise the lift does nothing and the button waits for a new tap.
 */
function BarButton({ name, label, action, className = 'm-select-bar__action', onClick, children }: { name: string; label: string; action: string; className?: string; onClick(): void; children: ReactNode }) {
  const [tip, setTip] = useState(false)
  // The hold leaves the bar as it was, so only this button drops its lift's click: a tap on another one right after works.
  const hold = useLongPress(() => setTip(true), { ownLift: true })
  const pressedFor = useRef<string>(undefined)
  const tipRef = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!tip) return
    const timer = setTimeout(() => setTip(false), BAR_TIP_MS)
    return () => clearTimeout(timer)
  }, [tip])
  // Centred over its button, the name would cross the screen's edge at either end of the bar: it moves in, before it shows.
  useLayoutEffect(() => {
    const element = tipRef.current
    if (!tip || !element) return
    const box = element.getBoundingClientRect()
    const width = document.documentElement.clientWidth || window.innerWidth
    const shift = box.left < TIP_MARGIN_PX ? TIP_MARGIN_PX - box.left : box.right > width - TIP_MARGIN_PX ? width - TIP_MARGIN_PX - box.right : 0
    if (shift) element.style.setProperty('--tip-shift', `${Math.round(shift)}px`)
  }, [tip])
  return (
    <button
      type="button"
      className={className}
      aria-label={label}
      title={name}
      {...hold}
      onPointerDown={(event) => { pressedFor.current = action; hold.onPointerDown(event) }}
      onPointerCancel={() => { pressedFor.current = undefined; hold.onPointerCancel() }}
      onClick={() => {
        const pressed = pressedFor.current
        pressedFor.current = undefined
        if (pressed === undefined || pressed === action) onClick()
      }}
    >
      {children}
      {tip && <span ref={tipRef} className="m-select-bar__tip" aria-hidden="true">{name}</span>}
    </button>
  )
}

const failureText = (error: unknown) => (error instanceof Error && error.message ? error.message : 'The computer couldn’t do this.')

/** Which computers offer `routed.threads.markSeen`, read once per open session. */
function useMarkSeenSupport(views: ReadonlyMap<string, ComputerView>): ReadonlySet<string> {
  const [supported, setSupported] = useState<ReadonlySet<string>>(() => new Set())
  const menus = [...views.values()].flatMap((view) => (view.link === 'open' && view.session?.threadMenu ? [[view.nodeId, view.session.threadMenu] as const] : []))
  const key = menus.map(([nodeId]) => nodeId).join(',')
  useEffect(() => {
    let live = true
    void Promise.all(menus.map(([nodeId, menu]) => menu.support().then((support) => (support.markSeen ? nodeId : undefined), () => undefined))).then((ids) => {
      if (live) setSupported(new Set(ids.filter((id): id is string => !!id)))
    })
    return () => { live = false }
    // The sessions change only with the set of open computers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return supported
}

/** What the archive confirmation is about: threads that archive either way, and working ones that would stop. */
interface ArchiveAsk {
  idle: BatchTarget[]
  working: BatchTarget[]
  /** The computer's reason to ask, when it gave one (an older computer, or a turn found running now). */
  note?: string
}

interface Outcome {
  done: BatchTarget[]
  /** The reason of each refused target. */
  failures: string[]
  /** Refused as still running something: they may be archived with a Stop once confirmed. */
  busy: BatchTarget[]
  /** Why the first busy one was refused. */
  busyNote?: string
}

export function useThreadBatch({ lists, views, computerOf, onResult, onOptions }: {
  lists?: ComputerLists
  views: ReadonlyMap<string, ComputerView>
  computerOf(key: string): RowComputer | undefined
  /** Says what a change did; returns the id of the toast that says it, when there is one. */
  onResult(result: Result): number | void
  /** Opens one thread's options sheet: the bar offers it while exactly one thread is picked. */
  onOptions?(thread: ListThread): void
}) {
  const { computer } = useConnectionContext()
  const [selection, setSelection] = useState<ReadonlySet<string>>()
  const [ask, setAsk] = useState<ArchiveAsk>()
  const markSeen = useMarkSeenSupport(views)
  // Undo runs later: it reads the computers as they are then, not as they were when the change was made.
  const latest = useRef({ views, computerOf, lists })
  latest.current = { views, computerOf, lists }
  const inTurn = useRef(serializer()).current
  const limits = useRef(new Map<string, ReturnType<typeof limiter>>()).current
  const limitFor = (nodeId: string) => {
    let limit = limits.get(nodeId)
    if (!limit) limits.set(nodeId, (limit = limiter(BATCH_PER_COMPUTER)))
    return limit
  }

  const start = useCallback(() => setSelection(new Set()), [])
  const stop = useCallback(() => setSelection(undefined), [])
  const toggle = useCallback((thread: ListThread) => setSelection((current) => {
    if (!current) return current
    const next = new Set(current)
    if (!next.delete(thread.id)) next.add(thread.id)
    return next
  }), [])

  const targets = useMemo(() => (selection && lists ? batchTargets(selection, lists) : []), [selection, lists])

  /**
   * Runs one change on each target's computer, in turn after any earlier change to the same thread and a few at a
   * time per computer. The change shows on the list when its turn comes (`show` returns how to put it back), so a
   * refused change is undone before the next one on that thread is shown: two refused changes in a row end where
   * the thread started.
   */
  const run = useCallback(async (
    list: readonly BatchTarget[],
    show: ((target: BatchTarget) => () => void) | undefined,
    change: (menu: ThreadActions, target: BatchTarget) => Promise<void>,
  ): Promise<Outcome> => {
    const outcomes = await Promise.all(list.map(async (target) => {
      try {
        await inTurn(target.key, async () => {
          const restore = show?.(target)
          try {
            await limitFor(target.nodeId)(async () => {
              const view = latest.current.views.get(target.nodeId)
              const menu = view?.link === 'open' ? view.session?.threadMenu : undefined
              if (!menu) throw new Error(`${latest.current.computerOf(target.key)?.name ?? 'The computer'} can’t be reached right now.`)
              await change(menu, target)
            })
          } catch (failure) {
            restore?.()
            throw failure
          }
        })
        return { target }
      } catch (failure) {
        return { target, failure }
      }
    }))
    const firstBusy = outcomes.find((entry) => 'failure' in entry && entry.failure instanceof ThreadBusyError)
    return {
      done: outcomes.filter((entry) => !('failure' in entry)).map((entry) => entry.target),
      failures: outcomes.flatMap((entry) => ('failure' in entry && !(entry.failure instanceof ThreadBusyError) ? [failureText(entry.failure)] : [])),
      busy: outcomes.flatMap((entry) => ('failure' in entry && entry.failure instanceof ThreadBusyError ? [entry.target] : [])),
      ...(firstBusy && 'failure' in firstBusy ? { busyNote: (firstBusy.failure as Error).message } : {}),
    }
    // `limitFor` reads a ref-held map.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inTurn])

  // Each archive or unarchive from here is numbered, and each thread keeps the number of the last one that moved it. An
  // Undo puts back only the threads no later change moved, so an older toast never undoes a newer choice; a toast whose
  // threads all moved since has nothing left to undo, and goes.
  const changes = useRef(0)
  const lastChange = useRef(new Map<string, number>())
  const undoToasts = useRef(new Map<number, { keys: readonly string[]; at: number }>())

  /** Says what changed, keeping Undo for the threads that did, and groups the failures by reason. */
  const report = useCallback((verb: string, outcome: Outcome, undo?: (still: BatchTarget[]) => void) => {
    // One thread is named; a batch is counted, its failures grouped by reason.
    const single = outcome.done.length + outcome.failures.length === 1
    const text = single
      ? outcome.done[0] ? `${verb} “${outcome.done[0].thread.title}”.` : outcome.failures[0]!
      : outcomeText(verb, outcome.done.length, outcome.failures)
    if (!text) return
    if (!outcome.done.length) {
      onResult({ error: text })
      return
    }
    let undoNow: (() => void) | undefined
    if (undo) {
      const at = ++changes.current
      for (const target of outcome.done) lastChange.current.set(target.key, at)
      const shown = new Set(currentToasts().map((toast) => toast.id))
      for (const [id, entry] of undoToasts.current) {
        if (shown.has(id) && entry.keys.some((key) => lastChange.current.get(key) === entry.at)) continue
        undoToasts.current.delete(id)
        dismissToast(id)
      }
      undoNow = () => {
        const still = outcome.done.filter((target) => lastChange.current.get(target.key) === at)
        if (still.length) undo(still)
      }
    }
    const id = onResult({ message: text, ...(outcome.failures.length ? { failed: true } : {}), ...(undoNow ? { undo: undoNow } : {}) })
    if (undoNow && typeof id === 'number') undoToasts.current.set(id, { keys: outcome.done.map((target) => target.key), at: changes.current })
  }, [onResult])

  const showPatch = useCallback((patch: Partial<Omit<ListThread, 'id'>>) => (target: BatchTarget) => computer(target.nodeId).updateThread(target.threadId, patch), [computer])

  // The archive and its Undo refer to each other.
  const archiveRef = useRef<(list: BatchTarget[], force: ReadonlySet<string>) => Promise<void>>(async () => undefined)
  const unarchive = useCallback(async (list: BatchTarget[]) => {
    const outcome = await run(list, showPatch({ settled: false }), (menu, target) => menu.archive(target.threadId, false))
    report('Unarchived', outcome, (still) => void archiveRef.current(still, new Set()))
  }, [run, report, showPatch])
  const archive = useCallback(async (list: BatchTarget[], force: ReadonlySet<string>) => {
    const outcome = await run(list, showPatch({ settled: true }), (menu, target) => menu.archive(target.threadId, true, force.has(target.key)))
    report('Archived', outcome, (still) => void unarchive(still))
    // The computer found these still running something: ask before stopping them.
    if (outcome.busy.length) setAsk({ idle: [], working: outcome.busy, ...(outcome.busyNote ? { note: outcome.busyNote } : {}) })
  }, [run, report, showPatch, unarchive])
  archiveRef.current = archive

  const pin = useCallback(async () => {
    const plan = pinPlan(targets)
    stop()
    report(plan.pinned ? 'Pinned' : 'Unpinned', await run(plan.targets, showPatch({ pinned: plan.pinned }), (menu, target) => menu.pin(target.threadId, plan.pinned)))
  }, [targets, run, report, stop, showPatch])

  const markRead = useCallback(async () => {
    const list = unreadTargets(targets, (nodeId) => markSeen.has(nodeId))
    stop()
    // The Done clears at once and comes back if the computer refuses.
    report('Marked read', await run(list, (target) => computer(target.nodeId).updateStatus(target.threadId, undefined), (menu, target) => menu.markSeen(target.threadId)))
  }, [targets, markSeen, run, report, stop, computer])

  const unarchiveSelected = useCallback(() => {
    const list = unarchiveTargets(targets)
    stop()
    void unarchive(list)
  }, [targets, unarchive, stop])

  const archiveSelected = useCallback(() => {
    const plan = archivePlan(targets)
    stop()
    if (plan.working.length) setAsk(plan)
    else void archive(plan.idle, new Set())
  }, [targets, archive, stop])

  /** Archives one thread (a swipe, or Archive in its options), or unarchives an archived one; a working thread asks first. */
  const archiveThread = useCallback((thread: ListThread) => {
    if (!lists) return
    const [target] = batchTargets(new Set([thread.id]), lists)
    if (!target) return
    if (target.thread.settled) void unarchive([target])
    else if (target.state === 'processing') setAsk({ idle: [], working: [target] })
    else void archive([target], new Set())
  }, [lists, archive, unarchive])

  // Each action shows only when it has threads to act on, so the bar never holds a button that does nothing. Archived
  // threads have no Pin on the desktop; there Archive turns into Unarchive.
  const pinTargets = pinPlan(targets)
  const pinLabel = pinTargets.pinned ? 'Pin' : 'Unpin'
  const unread = unreadTargets(targets, (nodeId) => markSeen.has(nodeId))
  const toArchive = archivePlan(targets)
  const archiving = [...toArchive.idle, ...toArchive.working]
  const unarchiving = unarchiveTargets(targets)
  const single = targets.length === 1 ? targets[0] : undefined
  const keysOf = (list: readonly BatchTarget[]) => list.map((target) => target.key).join('\n')
  // Toasts ("Archived 3 threads", Undo) sit just above the bar, as they do above the dock it replaces.
  const barRef = useRef<HTMLDivElement>(null)
  useToastFloor(barRef, { hideWithKeyboard: true })

  const bar = selection ? (
    <div ref={barRef} className="m-dock m-select-bar" role="toolbar" aria-label={`${threadCount(targets.length)} selected`}>
      <div className="m-select-bar__panel">
        <BarButton name="Done selecting" label="Done selecting" action="done" className="m-select-bar__done" onClick={stop}><X size={18} /></BarButton>
        {/* Icons first: the count alone, read as "N threads selected". */}
        <span className="m-select-bar__count" aria-live="polite" aria-label={`${threadCount(targets.length)} selected`}>{targets.length}</span>
        {/* Mark read clears the Done of finished threads, as opening them does (the desktop's Mark as read and its icon).
            The actions sit at the bar's right end, and Done clears on any device, so it is the leftmost one: when it
            goes, no other button moves under a finger. */}
        {unread.length > 0 && (
          <BarButton name="Mark read" label={`Mark ${threadCount(unread.length)} read`} action={`read:${keysOf(unread)}`} onClick={() => void markRead()}>
            <MailOpen size={18} />
          </BarButton>
        )}
        {pinTargets.targets.length > 0 && (
          <BarButton name={pinLabel} label={`${pinLabel} ${threadCount(pinTargets.targets.length)}`} action={`${pinLabel}:${keysOf(pinTargets.targets)}`} onClick={() => void pin()}>
            {pinLabel === 'Pin' ? <Pin size={18} /> : <PinOff size={18} />}
          </BarButton>
        )}
        {/* One button, so a change under the finger keeps the press: Archive and Unarchive differ in `action`. */}
        {unarchiving.length > 0 ? (
          <BarButton name="Unarchive" label={`Unarchive ${threadCount(unarchiving.length)}`} action={`unarchive:${keysOf(unarchiving)}`} onClick={unarchiveSelected}>
            <ArchiveRestore size={18} />
          </BarButton>
        ) : archiving.length > 0 && (
          <BarButton name="Archive" label={`Archive ${threadCount(archiving.length)}`} action={`archive:${keysOf(archiving)}`} onClick={archiveSelected}>
            <Archive size={18} />
          </BarButton>
        )}
        {/* A held card starts selection rather than opening its options, so the one picked thread's options are here. */}
        {onOptions && single && (
          <BarButton name="Options" label={`Options for ${single.thread.title}`} action={`options:${single.key}`} className="m-select-bar__action m-select-bar__more" onClick={() => { stop(); onOptions(single.thread) }}>
            <MoreHorizontal size={20} />
          </BarButton>
        )}
      </div>
    </div>
  ) : null

  const working = ask?.working.length ?? 0
  const answer = (which: 'all' | 'idle') => {
    const next = ask
    setAsk(undefined)
    if (!next) return
    if (which === 'idle') {
      // A thread may have started working while the sheet was open: it is asked about again, never stopped unasked.
      const now = latest.current.lists ? archivePlan(batchTargets(new Set(next.idle.map((target) => target.key)), latest.current.lists)) : { idle: next.idle, working: [] }
      void archive(now.idle, new Set())
      if (now.working.length) setAsk({ idle: [], working: now.working })
    }
    // Only the threads the person just confirmed go with a Stop.
    else void archive([...next.idle, ...next.working], new Set(next.working.map((target) => target.key)))
  }
  const confirm = (
    <Sheet open={!!ask} title={ask?.note === OLDER_ARCHIVE ? 'Stop and archive?' : working === 1 ? 'This thread is still working' : `${working} threads are still working`} onClose={() => setAsk(undefined)}>
      <p className="m-sheet__lead">
        {ask?.note ?? (working === 1 ? `Archiving “${ask?.working[0]?.thread.title}” stops what runs in it.` : 'Archiving them stops what runs in them.')}
      </p>
      <div className="m-sheet__actions">
        <Button variant="danger" onClick={() => answer('all')}>
          {working === 1 && !ask?.idle.length ? 'Archive and stop' : `Archive all and stop ${threadCount(working)}`}
        </Button>
        {!!ask?.idle.length && <Button onClick={() => answer('idle')}>{`Archive ${threadCount(ask.idle.length)}, keep working ones`}</Button>}
        <Button variant="ghost" onClick={() => setAsk(undefined)}>Cancel</Button>
      </div>
    </Sheet>
  )

  return { selection, start, stop, toggle, archiveThread, bar, confirm }
}
