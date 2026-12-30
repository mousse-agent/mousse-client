// The Threads tab's selection mode and swipe to archive: pin or unpin, mark read and archive or unarchive several
// threads at once, each on the computer that runs it, or copy their references. Archiving a working thread stops it, so it happens only after the
// person confirms it: for threads the list shows working, and for any thread the computer refuses because something is
// left in it (`thread_busy`). The same question offers to hide them instead, which stops nothing. Only a confirmed
// thread is sent with `force`. Pins and archives of a computer out of reach
// wait on the phone (`threadChanges.ts`).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { appComputerPins } from '../../connection/computerProofPort'
import type { ComputerView } from '../../connection/computerStore'
import { OLDER_ARCHIVE, ThreadBusyError, type ArchiveBlocker, type ThreadActionSupport } from '../../connection/threadActions'
import { isThreadUserHidden } from '../../connection/lists'
import { limiter } from '../../connection/turns'
import type { ComputerLists, ListThread, ThreadHide } from '../../connection/types'
import { Archive, ArchiveRestore, Copy, MailOpen, MoreHorizontal, Pin, PinOff, X } from '../components/icons'
import { Button } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { useConnectionContext } from '../hooks/connection'
import { useLongPress } from '../hooks/useLongPress'
import { useBackLayer } from '../state/backLayers'
import { copyText } from '../timeline/actions'
import { useToastFloor } from '../toast/ToastHost'
import { dismissToast, showToast } from '../toast/toastStore'
import { archivePlan, batchTargets, outcomeText, pinPlan, referenceText, threadCount, unarchiveTargets, unreadTargets, type BatchTarget } from './batch'
import { withoutUnknownWork } from './model'
import type { RowComputer } from './Sidebar'
import { HideChoices, hideTail, type ThreadOptionsResult } from './ThreadOptionsSheet'

type Result = ThreadOptionsResult | { error: string }

/** Threads marked read at once on one computer; its session holds at most 64 requests. */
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

/** What each open computer's thread menu offers, read once per open session. */
function useMenuSupport(views: ReadonlyMap<string, ComputerView>): ReadonlyMap<string, ThreadActionSupport> {
  const [supported, setSupported] = useState<ReadonlyMap<string, ThreadActionSupport>>(() => new Map())
  const menus = [...views.values()].flatMap((view) => (view.link === 'open' && view.session?.threadMenu ? [[view.nodeId, view.session.threadMenu] as const] : []))
  const key = menus.map(([nodeId]) => nodeId).join(',')
  useEffect(() => {
    let live = true
    void Promise.all(menus.map(([nodeId, menu]) => menu.support().then((support) => [[nodeId, support] as const], () => []))).then((read) => {
      if (live) setSupported(new Map(read.flat()))
    })
    return () => { live = false }
    // The sessions change only with the set of open computers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return supported
}

/** A thread the computer would not archive, with what it still has when the computer said. */
type BusyTarget = BatchTarget & { blockers?: readonly ArchiveBlocker[] }

/** What the archive question is about: threads that archive either way, and those it would stop something in. */
interface ArchiveAsk {
  idle: BatchTarget[]
  working: BusyTarget[]
  /** The computer's reason to ask, when it gave one (an older computer, or a turn found running now). */
  note?: string
  /** Hide instead was picked, for these: the sheet asks for how long. */
  hiding?: BatchTarget[]
}

/** The most of what is left in a thread that the archive question names. */
const BLOCKERS_NAMED = 3

/** What archiving a thread would stop, in a few words: "Wake-up at 3:00 PM, npm run dev and 2 more". */
function blockersText(blockers: readonly ArchiveBlocker[]): string {
  const named = blockers.slice(0, BLOCKERS_NAMED).map(({ label, at }) => {
    const time = at ? new Date(at) : undefined
    if (!time || Number.isNaN(time.getTime())) return label
    const today = time.toDateString() === new Date().toDateString()
    return `${label} at ${time.toLocaleString([], { ...(today ? {} : { weekday: 'short', day: 'numeric', month: 'short' }), hour: 'numeric', minute: '2-digit' })}`
  })
  const more = blockers.length - named.length
  return `${named.join(', ')}${more ? ` and ${more} more` : ''}`
}

interface Outcome {
  done: BatchTarget[]
  /** The reason of each refused target. */
  failures: string[]
  /** Refused as something is left in them: they may be archived with a Stop once confirmed. */
  busy: BusyTarget[]
  /** Why the first busy one was refused. */
  busyNote?: string
}

export function useThreadBatch({ lists: given, inView = true, views, computerOf, onResult, onOptions }: {
  lists?: ComputerLists
  /** Whether the list is on screen; off it, Back is not selection mode's. */
  inView?: boolean
  views: ReadonlyMap<string, ComputerView>
  computerOf(key: string): RowComputer | undefined
  /** Says what a change did; returns the id of the toast that says it, when there is one. */
  onResult(result: Result): number | void
  /** Opens one thread's options sheet: the bar offers it while exactly one thread is picked. */
  onOptions?(thread: ListThread): void
}) {
  const { computer } = useConnectionContext()
  // As the rows show them: whether a thread of an offline computer still works is not known, so nothing asks about it.
  const lists = useMemo(() => given && withoutUnknownWork(given, (key) => computerOf(key)?.offline === true), [given, computerOf])
  const [selection, setSelection] = useState<ReadonlySet<string>>()
  // One question at a time: a refusal that comes while another is open waits until that one is answered.
  const [asks, setAsks] = useState<readonly ArchiveAsk[]>([])
  const ask = asks[0]
  const askAlso = useCallback((next: ArchiveAsk) => setAsks((list) => [...list, next]), [])
  const closeAsk = useCallback(() => setAsks((list) => list.slice(1)), [])
  const support = useMenuSupport(views)
  const marksSeen = useCallback((nodeId: string) => support.get(nodeId)?.markSeen === true, [support])
  // Undo runs later: it reads the computers as they are then, not as they were when the change was made.
  const latest = useRef({ views, computerOf, lists })
  latest.current = { views, computerOf, lists }
  const limits = useRef(new Map<string, ReturnType<typeof limiter>>()).current
  const limitFor = (nodeId: string) => {
    let limit = limits.get(nodeId)
    if (!limit) limits.set(nodeId, (limit = limiter(BATCH_PER_COMPUTER)))
    return limit
  }

  const start = useCallback(() => setSelection(new Set()), [])
  const stop = useCallback(() => setSelection(undefined), [])
  useBackLayer(!!selection && inView, stop)
  const toggle = useCallback((thread: ListThread) => setSelection((current) => {
    if (!current) return current
    const next = new Set(current)
    if (!next.delete(thread.id)) next.add(thread.id)
    return next
  }), [])

  const targets = useMemo(() => (selection && lists ? batchTargets(selection, lists) : []), [selection, lists])

  /** The thread actions of the target's computer now; throws while it is out of reach. */
  const menuOf = useCallback((target: BatchTarget) => {
    const view = latest.current.views.get(target.nodeId)
    const menu = view?.link === 'open' ? view.session?.threadMenu : undefined
    if (!menu) throw new Error(`${latest.current.computerOf(target.key)?.name ?? 'The computer'} can’t be reached right now.`)
    return menu
  }, [])

  /** Makes one change to each target, and says which were made and why the others were not. */
  const run = useCallback(async (list: readonly BatchTarget[], change: (target: BatchTarget) => Promise<void>): Promise<Outcome> => {
    const outcomes = await Promise.all(list.map(async (target) => {
      try {
        await change(target)
        return { target }
      } catch (failure) {
        return { target, failure }
      }
    }))
    const firstBusy = outcomes.find((entry) => 'failure' in entry && entry.failure instanceof ThreadBusyError)
    return {
      done: outcomes.filter((entry) => !('failure' in entry)).map((entry) => entry.target),
      failures: outcomes.flatMap((entry) => ('failure' in entry && !(entry.failure instanceof ThreadBusyError) ? [failureText(entry.failure)] : [])),
      busy: outcomes.flatMap((entry) => ('failure' in entry && entry.failure instanceof ThreadBusyError ? [{ ...entry.target, blockers: entry.failure.blockers }] : [])),
      ...(firstBusy && 'failure' in firstBusy ? { busyNote: (firstBusy.failure as Error).message } : {}),
    }
  }, [])

  // Only the newest archive or unarchive can be undone. Starting one takes back every Undo offered before it; its own
  // Undo shows once it has finished, and only if no newer one started meanwhile. Leaving the list (withdrawUndo) takes
  // them back too, and keeps a change still on its way from offering one.
  const latestChange = useRef(0)
  const undoToasts = useRef(new Set<number>())
  const withdrawUndo = useCallback(() => {
    latestChange.current += 1
    for (const id of undoToasts.current) dismissToast(id)
    undoToasts.current.clear()
  }, [])
  useEffect(() => withdrawUndo, [withdrawUndo])

  /** Says what changed, keeping Undo for the threads that did, and groups the failures by reason. */
  const report = useCallback((verb: string, outcome: Outcome, undo?: () => void, tail = '') => {
    // One thread is named; a batch is counted, its failures grouped by reason.
    const single = outcome.done.length + outcome.failures.length === 1
    const text = single
      ? outcome.done[0] ? `${verb} “${outcome.done[0].thread.title}”${tail}.` : outcome.failures[0]!
      : outcomeText(verb, outcome.done.length, outcome.failures)
    if (!text) return
    if (!outcome.done.length) {
      onResult({ error: text })
      return
    }
    const id = onResult({ message: text, ...(outcome.failures.length ? { failed: true } : {}), ...(undo ? { undo } : {}) })
    if (undo && typeof id === 'number') undoToasts.current.add(id)
  }, [onResult])

  /** Starts an archive or unarchive: older Undos go. Returns whether it is still the newest change once it finished. */
  const begin = useCallback(() => {
    withdrawUndo()
    const mine = latestChange.current
    return () => latestChange.current === mine
  }, [withdrawUndo])

  // The archive and its Undo refer to each other.
  const archiveRef = useRef<(list: BatchTarget[], force: ReadonlySet<string>) => Promise<void>>(async () => undefined)
  const unarchive = useCallback(async (list: BatchTarget[]) => {
    const newest = begin()
    const outcome = await run(list, (target) => computer(target.nodeId).threadChanges.change(target.threadId, 'settled', false))
    report('Unarchived', outcome, outcome.done.length && newest() ? () => void archiveRef.current(outcome.done, new Set()) : undefined)
  }, [run, report, begin, computer])
  const archive = useCallback(async (list: BatchTarget[], force: ReadonlySet<string>) => {
    const newest = begin()
    const outcome = await run(list, async (target) => {
      const forced = force.has(target.key)
      // What a Stop ends is what the person saw running: it goes now or not at all.
      if (forced) menuOf(target)
      await computer(target.nodeId).threadChanges.change(target.threadId, 'settled', true, forced)
    })
    report('Archived', outcome, outcome.done.length && newest() ? () => void unarchive(outcome.done) : undefined)
    // The computer found something left in these: ask before stopping it.
    if (outcome.busy.length) askAlso({ idle: [], working: outcome.busy, ...(outcome.busyNote ? { note: outcome.busyNote } : {}) })
  }, [run, report, unarchive, begin, computer, menuOf, askAlso])
  archiveRef.current = archive

  const pin = useCallback(async () => {
    const plan = pinPlan(targets)
    stop()
    report(plan.pinned ? 'Pinned' : 'Unpinned', await run(plan.targets, (target) => computer(target.nodeId).threadChanges.change(target.threadId, 'pinned', plan.pinned)))
  }, [targets, run, report, stop, computer])

  const markRead = useCallback(async () => {
    const list = unreadTargets(targets, marksSeen)
    stop()
    // The Done clears at once and comes back if the computer refuses.
    report('Marked read', await run(list, async (target) => {
      const restore = computer(target.nodeId).updateStatus(target.threadId, undefined)
      try {
        await limitFor(target.nodeId)(() => menuOf(target).markSeen(target.threadId))
      } catch (failure) {
        restore()
        throw failure
      }
    }))
    // `limitFor` reads a ref-held map.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targets, marksSeen, run, report, stop, computer, menuOf])

  const copyReferences = useCallback(async () => {
    const pins = appComputerPins()
    const text = referenceText(targets, (nodeId) => pins.computerOf(nodeId))
    stop()
    showToast(await copyText(text)
      ? { key: 'copy', message: targets.length > 1 ? 'References copied' : 'Reference copied' }
      : { key: 'copy', tone: 'error', message: 'Could not copy' })
  }, [targets, stop])

  /** Hides threads that stay as they are otherwise (`hide` null shows them again); each shows at once and comes back if refused. */
  const hide = useCallback(async (list: BatchTarget[], how: ThreadHide | null) => {
    const outcome = await run(list, async (target) => {
      const restore = computer(target.nodeId).updateThread(target.threadId, { hide: how ?? undefined })
      try {
        await limitFor(target.nodeId)(() => menuOf(target).setHide(target.threadId, how))
      } catch (failure) {
        restore()
        throw failure
      }
    })
    if (how) report('Hid', outcome, () => void hideRef.current(outcome.done, null), hideTail(how))
    else if (outcome.failures.length) report('Unhid', outcome)
    // `limitFor` reads a ref-held map.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run, report, computer, menuOf])
  const hideRef = useRef(hide)
  hideRef.current = hide

  const unarchiveSelected = useCallback(() => {
    const list = unarchiveTargets(targets)
    stop()
    void unarchive(list)
  }, [targets, unarchive, stop])

  const archiveSelected = useCallback(() => {
    const plan = archivePlan(targets)
    stop()
    if (plan.working.length) askAlso(plan)
    else void archive(plan.idle, new Set())
  }, [targets, archive, stop, askAlso])

  /** Archives one thread (a swipe, or Archive in its options), or unarchives an archived one; a working thread asks first. */
  const archiveThread = useCallback((thread: ListThread) => {
    if (!lists) return
    const [target] = batchTargets(new Set([thread.id]), lists)
    if (!target) return
    if (target.thread.settled) void unarchive([target])
    else if (target.state === 'processing') askAlso({ idle: [], working: [target] })
    else void archive([target], new Set())
  }, [lists, archive, unarchive, askAlso])

  // Each action shows only when it has threads to act on, so the bar never holds a button that does nothing. Archived
  // threads have no Pin on the desktop; there Archive turns into Unarchive.
  const pinTargets = pinPlan(targets)
  const pinLabel = pinTargets.pinned ? 'Pin' : 'Unpin'
  const unread = unreadTargets(targets, marksSeen)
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
        {/* Asks the computers nothing, so it is there for every picked thread: offline, working and archived ones too. */}
        {targets.length > 0 && (
          <BarButton name={targets.length > 1 ? 'Copy references' : 'Copy reference'} label={targets.length > 1 ? `Copy references to ${threadCount(targets.length)}` : 'Copy reference to 1 thread'} action={`copy:${keysOf(targets)}`} onClick={() => void copyReferences()}>
            <Copy size={18} />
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

  // The question keeps its words while its sheet slides away.
  const asked = useRef<ArchiveAsk>({ idle: [], working: [] })
  if (ask) asked.current = ask
  const { idle, working, note, hiding } = asked.current
  /** What the computer named; without any, the sheet only says that the threads still work. */
  const named = working.filter((target) => target.blockers?.length)
  const canHide = (target: BatchTarget) => support.get(target.nodeId)?.hide === true && !isThreadUserHidden(target.thread)
  const hideable = working.filter(canHide)
  /** Archives the threads nothing would stop in. One may have started working while the sheet was open: it is asked about again, never stopped unasked. */
  const archiveIdle = () => {
    const now = latest.current.lists ? archivePlan(batchTargets(new Set(idle.map((target) => target.key)), latest.current.lists)) : { idle, working: [] }
    if (now.idle.length) void archive(now.idle, new Set())
    return now.working
  }
  const answer = (which: 'all' | 'idle' | 'hide') => {
    if (!ask) return
    closeAsk()
    // Only the threads the person just confirmed go with a Stop.
    if (which === 'all') return void archive([...idle, ...working], new Set(working.map((target) => target.key)))
    const started = archiveIdle()
    if (which === 'hide') setAsks((list) => [{ idle: [], working, hiding: [...hideable, ...started.filter(canHide)] }, ...list])
    else if (started.length) askAlso({ idle: [], working: started })
  }
  const title = hiding
    ? hiding.length === 1 ? `Hide “${hiding[0]!.thread.title}”` : `Hide ${threadCount(hiding.length)}`
    : named.length ? (working.length === 1 ? 'Not archived' : `${threadCount(working.length)} not archived`)
    : note === OLDER_ARCHIVE ? 'Stop and archive?' : working.length === 1 ? 'This thread is still working' : `${working.length} threads are still working`
  const confirm = (
    <Sheet open={!!ask} title={title} onClose={closeAsk} toastsAbove>
      {hiding ? (
        <div className="m-options" role="menu" aria-label="Hide">
          <HideChoices onHide={(how) => { closeAsk(); void hide(hiding, how) }} />
        </div>
      ) : (
        <>
          <p className="m-sheet__lead">
            {named.length === 1 && working.length === 1
              ? `Archiving “${named[0]!.thread.title}” stops: ${blockersText(named[0]!.blockers!)}.`
              : named.length ? 'Archiving them stops what is left in them:'
              : note ?? (working.length === 1 ? `Archiving “${working[0]!.thread.title}” stops what runs in it.` : 'Archiving them stops what runs in them.')}
          </p>
          {named.length > 0 && working.length > 1 && (
            <ul className="m-sheet__list">
              {named.map((target) => <li key={target.key}>{`${target.thread.title}: ${blockersText(target.blockers!)}`}</li>)}
            </ul>
          )}
          <div className="m-sheet__actions">
            {hideable.length > 0 && (
              <Button variant="primary" onClick={() => answer('hide')}>
                {idle.length ? `Archive ${threadCount(idle.length)}, hide working ones` : 'Hide instead'}
              </Button>
            )}
            <Button variant="danger" onClick={() => answer('all')}>
              {working.length === 1 && !idle.length ? 'Archive and stop' : `Archive all and stop ${threadCount(working.length)}`}
            </Button>
            {idle.length > 0 && <Button onClick={() => answer('idle')}>{`Archive ${threadCount(idle.length)}, keep working ones`}</Button>}
            <Button variant="ghost" onClick={closeAsk}>Cancel</Button>
          </div>
        </>
      )}
    </Sheet>
  )

  return { selection, start, stop, toggle, archiveThread, withdrawUndo, bar, confirm }
}
