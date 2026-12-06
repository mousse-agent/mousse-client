// The Threads tab's selection mode and swipe to archive: pin or unpin, mark read and archive several threads at
// once, each on the computer that runs it. A working thread is archived (which stops it) only after its own
// confirmation; the batch archive skips it otherwise.
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ComputerView } from '../../connection/computerStore'
import type { ThreadActions } from '../../connection/threadActions'
import type { ComputerLists, ListThread } from '../../connection/types'
import { Archive, Check, Pin, PinOff, X } from '../components/icons'
import { Button } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { useConnectionContext } from '../hooks/connection'
import { archivePlan, batchTargets, pinPlan, threadCount, unreadTargets, type BatchTarget } from './batch'
import { splitKey } from './model'
import type { RowComputer } from './Sidebar'
import type { ThreadOptionsResult } from './ThreadOptionsSheet'

type Result = ThreadOptionsResult | { error: string }

const failureText = (error: unknown) => (error instanceof Error && error.message ? error.message : 'The computer couldn’t do this.')

/** Which computers offer `threads.markSeen`, read once per open session. */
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

/** What the archive confirmation is about: the batch (idle ones archive either way) or one swiped thread. */
interface ArchiveAsk {
  idle: BatchTarget[]
  working: BatchTarget[]
}

export function useThreadBatch({ lists, views, computerOf, onResult }: {
  lists?: ComputerLists
  views: ReadonlyMap<string, ComputerView>
  computerOf(key: string): RowComputer | undefined
  onResult(result: Result): void
}) {
  const { computer } = useConnectionContext()
  const [selection, setSelection] = useState<ReadonlySet<string>>()
  const [ask, setAsk] = useState<ArchiveAsk>()
  const markSeen = useMarkSeenSupport(views)

  const start = useCallback(() => setSelection(new Set()), [])
  const stop = useCallback(() => setSelection(undefined), [])
  const toggle = useCallback((thread: ListThread) => setSelection((current) => {
    if (!current) return current
    const next = new Set(current)
    if (!next.delete(thread.id)) next.add(thread.id)
    return next
  }), [])

  const targets = useMemo(() => (selection && lists ? batchTargets(selection, lists) : []), [selection, lists])

  /** Runs one change on each target's computer, showing it on the list at once and putting a refused row back. */
  const run = useCallback(async (
    list: readonly BatchTarget[],
    patch: Partial<Omit<ListThread, 'id'>> | undefined,
    change: (menu: ThreadActions, target: BatchTarget) => Promise<void>,
  ): Promise<{ done: BatchTarget[]; error?: string; failed: number }> => {
    const outcomes = await Promise.all(list.map(async (target) => {
      const view = views.get(target.nodeId)
      const menu = view?.link === 'open' ? view.session?.threadMenu : undefined
      if (!menu) return { target, error: `${computerOf(target.key)?.name ?? 'The computer'} can’t be reached right now.` }
      const restore = patch ? computer(target.nodeId).updateThread(target.threadId, patch) : undefined
      try {
        await change(menu, target)
        return { target }
      } catch (failure) {
        restore?.()
        return { target, error: failureText(failure) }
      }
    }))
    const failures = outcomes.filter((outcome) => outcome.error)
    return {
      done: outcomes.filter((outcome) => !outcome.error).map((outcome) => outcome.target),
      failed: failures.length,
      ...(failures[0]?.error ? { error: failures[0].error } : {}),
    }
  }, [views, computerOf, computer])

  const report = useCallback((verb: string, outcome: { done: BatchTarget[]; error?: string; failed: number }, undo?: () => void) => {
    if (outcome.failed) {
      const lead = outcome.done.length ? `${verb}: ${threadCount(outcome.done.length)}; ${threadCount(outcome.failed)} didn’t change. ` : ''
      onResult({ error: `${lead}${outcome.error}` })
    } else if (outcome.done.length) onResult({ message: `${verb}: ${threadCount(outcome.done.length)}.`, ...(undo ? { undo } : {}) })
  }, [onResult])

  const archive = useCallback(async (list: BatchTarget[]) => {
    stop()
    const outcome = await run(list, { settled: true }, (menu, target) => menu.settle(target.threadId, true))
    const undo = () => void run(outcome.done, { settled: false }, (menu, target) => menu.settle(target.threadId, false)).then((back) => { if (back.failed) report('Unarchived', back) })
    report('Archived', outcome, outcome.done.length ? undo : undefined)
  }, [run, report, stop])

  const pin = useCallback(async () => {
    const plan = pinPlan(targets)
    stop()
    report(plan.pinned ? 'Pinned' : 'Unpinned', await run(plan.targets, { pinned: plan.pinned }, (menu, target) => menu.pin(target.threadId, plan.pinned)))
  }, [targets, run, report, stop])

  const markRead = useCallback(async () => {
    const list = unreadTargets(targets, (nodeId) => markSeen.has(nodeId))
    stop()
    report('Marked read', await run(list, undefined, (menu, target) => menu.markSeen(target.threadId)))
  }, [targets, markSeen, run, report, stop])

  const archiveSelected = useCallback(() => {
    const plan = archivePlan(targets)
    if (plan.working.length) setAsk(plan)
    else void archive(plan.idle)
  }, [targets, archive])

  /** A swipe archives a thread at once, or unarchives an archived one; a working thread asks first. */
  const swipe = useCallback((thread: ListThread) => {
    const split = splitKey(thread.id)
    if (!split || !lists) return
    const [target] = batchTargets(new Set([thread.id]), lists)
    if (!target) return
    if (thread.settled) {
      void run([target], { settled: false }, (menu) => menu.settle(target.threadId, false)).then((outcome) => report('Unarchived', outcome))
      return
    }
    if (target.state === 'processing') setAsk({ idle: [], working: [target] })
    else void archive([target])
  }, [lists, run, report, archive])

  const pinLabel = pinPlan(targets).pinned ? 'Pin' : 'Unpin'
  const unread = unreadTargets(targets, (nodeId) => markSeen.has(nodeId)).length
  const canArchive = archivePlan(targets)
  const anySupportsMarkSeen = markSeen.size > 0

  const bar = selection ? (
    <div className="m-dock m-select-bar" role="toolbar" aria-label={`${threadCount(targets.length)} selected`}>
      <div className="m-select-bar__panel">
        <button type="button" className="m-select-bar__done" aria-label="Done selecting" onClick={stop}><X size={18} /></button>
        <span className="m-select-bar__count" aria-live="polite">{targets.length ? `${targets.length} selected` : 'Select threads'}</span>
        <button type="button" className="m-select-bar__action" aria-label={`${pinLabel} ${threadCount(pinPlan(targets).targets.length)}`} disabled={!pinPlan(targets).targets.length} onClick={() => void pin()}>
          {pinLabel === 'Pin' ? <Pin size={18} /> : <PinOff size={18} />}
          <span>{pinLabel}</span>
        </button>
        {anySupportsMarkSeen && (
          <button type="button" className="m-select-bar__action" aria-label={`Mark ${threadCount(unread)} read`} disabled={!unread} onClick={() => void markRead()}>
            <Check size={18} />
            <span>Read</span>
          </button>
        )}
        <button type="button" className="m-select-bar__action" aria-label={`Archive ${threadCount(canArchive.idle.length + canArchive.working.length)}`} disabled={!canArchive.idle.length && !canArchive.working.length} onClick={archiveSelected}>
          <Archive size={18} />
          <span>Archive</span>
        </button>
      </div>
    </div>
  ) : null

  const working = ask?.working.length ?? 0
  const confirm = (
    <Sheet open={!!ask} title={working === 1 ? 'This thread is still working' : `${working} threads are still working`} onClose={() => setAsk(undefined)}>
      <p className="m-sheet__lead">
        {working === 1 ? `Archiving “${ask?.working[0]?.thread.title}” stops what runs in it.` : 'Archiving them stops what runs in them.'}
      </p>
      <div className="m-sheet__actions">
        <Button variant="danger" onClick={() => { const next = ask; setAsk(undefined); if (next) void archive([...next.idle, ...next.working]) }}>
          {working === 1 && !ask?.idle.length ? 'Archive and stop' : `Archive all and stop ${threadCount(working)}`}
        </Button>
        {!!ask?.idle.length && (
          <Button onClick={() => { const next = ask; setAsk(undefined); void archive(next.idle) }}>{`Archive ${threadCount(ask.idle.length)}, keep working ones`}</Button>
        )}
        <Button variant="ghost" onClick={() => setAsk(undefined)}>Cancel</Button>
      </div>
    </Sheet>
  )

  return { selection, start, stop, toggle, swipe, bar, confirm }
}
