// Run feedback for quick actions (the Actions panel, ActionsPanel.tsx), as the desktop keeps it (`actionsRunLogic.ts`):
// one run at a time on each computer, a spinner while it runs, then a check or the error for a while. It lives here,
// not in the panel, so it outlasts the panel: an action that opens a new thread or a terminal leaves the panel.
import { useSyncExternalStore } from 'react'

/** How long the done check stays, how long an error stays, and an error that leaves something to open, after a run. */
export const DONE_FEEDBACK_MS = 1600
export const ERROR_FEEDBACK_MS = 8000
export const RECOVERY_FEEDBACK_MS = 30_000

/** What a run that failed partway left open: the thread it started, or the terminal it opened in the thread it ran in. */
export type RunLeftOpen = { thread: string } | { terminal: string; threadId: string }

/** The action running on a computer now, or done a moment ago (`key` names it). */
export interface RunProgress {
  key: string
  phase: 'running' | 'done'
}

/**
 * A run's error, shown under its action for a while. Each failed run keeps its own, so what one left open (a thread or
 * a terminal) is never lost to another's.
 */
export interface RunError {
  id: number
  key: string
  message: string
  open?: RunLeftOpen
  /** Nothing of the run was done (it waited too long for its turn), so it may be run again. */
  retry?: boolean
}

/** What a computer's actions show: the run on its way or just done, and the errors of recent runs, oldest first. */
export interface RunFeedback {
  run: RunProgress | null
  errors: readonly RunError[]
}

/**
 * A run that failed in a way worth naming: after it started something (`open`, which can then be opened rather than
 * started again), or before it did anything (`retry`).
 */
export class QuickActionError extends Error {
  readonly open?: RunLeftOpen
  readonly retry: boolean

  constructor(message: string, outcome: { open?: RunLeftOpen; retry?: boolean } = {}) {
    super(message)
    this.name = 'QuickActionError'
    if (outcome.open) this.open = outcome.open
    this.retry = outcome.retry === true
  }
}

interface ComputerRuns {
  inFlight: boolean
  feedback: RunFeedback
  runTimer?: ReturnType<typeof setTimeout>
  errorTimers: Map<number, ReturnType<typeof setTimeout>>
}

const NO_FEEDBACK: RunFeedback = { run: null, errors: [] }
const computers = new Map<string, ComputerRuns>()
const listeners = new Set<() => void>()
let nextError = 1

function runsOf(nodeId: string): ComputerRuns {
  let runs = computers.get(nodeId)
  if (!runs) computers.set(nodeId, (runs = { inFlight: false, feedback: NO_FEEDBACK, errorTimers: new Map() }))
  return runs
}

function update(runs: ComputerRuns, change: Partial<RunFeedback>): void {
  runs.feedback = { ...runs.feedback, ...change }
  for (const listener of [...listeners]) listener()
}

const errorText = (error: unknown): string => (error instanceof Error && error.message ? error.message : typeof error === 'string' && error ? error : 'Action failed.')

const shownFor = (error: RunError): number => (error.open ? RECOVERY_FEEDBACK_MS : ERROR_FEEDBACK_MS)

/** Shows a run's error under its action, beside any other's, for a while. */
function addError(runs: ComputerRuns, error: Omit<RunError, 'id'>): void {
  const entry: RunError = { id: nextError++, ...error }
  update(runs, { errors: [...runs.feedback.errors, entry] })
  runs.errorTimers.set(entry.id, setTimeout(() => dropErrors(runs, (shown) => shown.id === entry.id), shownFor(entry)))
}

function dropErrors(runs: ComputerRuns, drop: (error: RunError) => boolean): void {
  const dropped = runs.feedback.errors.filter(drop)
  if (!dropped.length) return
  for (const error of dropped) {
    clearTimeout(runs.errorTimers.get(error.id))
    runs.errorTimers.delete(error.id)
  }
  update(runs, { errors: runs.feedback.errors.filter((error) => !drop(error)) })
}

/**
 * Runs an action on a computer and reports its progress. Does nothing while another of that computer's actions is still
 * running, so one cannot start twice.
 */
export async function runQuickAction(nodeId: string, key: string, execute: () => Promise<unknown>): Promise<void> {
  const runs = runsOf(nodeId)
  if (runs.inFlight) return
  runs.inFlight = true
  clearTimeout(runs.runTimer)
  // Running an action again replaces its own earlier error, unless that one offers what its run left open.
  dropErrors(runs, (error) => error.key === key && !error.open)
  update(runs, { run: { key, phase: 'running' } })
  let failed: { error: unknown } | undefined
  try {
    await execute()
  } catch (error) {
    failed = { error }
  } finally {
    runs.inFlight = false
  }
  if (failed) {
    update(runs, { run: null })
    const named = failed.error instanceof QuickActionError ? failed.error : undefined
    addError(runs, { key, message: errorText(failed.error), ...(named?.open ? { open: named.open } : {}), ...(named?.retry ? { retry: true } : {}) })
    return
  }
  update(runs, { run: { key, phase: 'done' } })
  runs.runTimer = setTimeout(() => update(runs, { run: null }), DONE_FEEDBACK_MS)
}

/**
 * A refusal of an action that already reported done (the computer refused its message after the send resolved): its
 * error shows with what the run left open, beside any other's, so the message is not taken for sent. It replaces that
 * action's done check if it still shows.
 */
export function reportLateFailure(nodeId: string, key: string, message: string, open?: RunLeftOpen): void {
  const runs = runsOf(nodeId)
  const run = runs.feedback.run
  if (run?.key === key && run.phase === 'done') {
    clearTimeout(runs.runTimer)
    update(runs, { run: null })
  }
  addError(runs, { key, message, ...(open ? { open } : {}) })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** What a computer's actions show now. */
export function useRunFeedback(nodeId: string): RunFeedback {
  return useSyncExternalStore(subscribe, () => computers.get(nodeId)?.feedback ?? NO_FEEDBACK)
}

/** Forgets every computer's runs (tests). */
export function forgetQuickActionRuns(): void {
  for (const runs of computers.values()) {
    clearTimeout(runs.runTimer)
    for (const timer of runs.errorTimers.values()) clearTimeout(timer)
  }
  computers.clear()
}
