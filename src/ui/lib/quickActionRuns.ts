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

/** The action last run on a computer (`key` names it), and where its run is. */
export type RunFeedback =
  | { key: string; phase: 'running' | 'done' }
  | { key: string; phase: 'error'; message: string; open?: RunLeftOpen }

/** A run that failed after it started something: the error names it, so it can be opened rather than started again. */
export class QuickActionError extends Error {
  constructor(message: string, readonly open: RunLeftOpen) {
    super(message)
    this.name = 'QuickActionError'
  }
}

interface ComputerRuns {
  inFlight: boolean
  feedback: RunFeedback | null
  timer?: ReturnType<typeof setTimeout>
  /** A refusal that came after its run reported done, kept while another run is on its way, shown once it ends. */
  late?: RunFeedback
}

const computers = new Map<string, ComputerRuns>()
const listeners = new Set<() => void>()

function runsOf(nodeId: string): ComputerRuns {
  let runs = computers.get(nodeId)
  if (!runs) computers.set(nodeId, (runs = { inFlight: false, feedback: null }))
  return runs
}

function show(nodeId: string, feedback: RunFeedback | null): void {
  runsOf(nodeId).feedback = feedback
  for (const listener of [...listeners]) listener()
}

const errorText = (error: unknown): string => (error instanceof Error && error.message ? error.message : typeof error === 'string' && error ? error : 'Action failed.')

/**
 * Runs an action on a computer and reports its progress. Does nothing while another of that computer's actions is still
 * running, so one cannot start twice.
 */
export async function runQuickAction(nodeId: string, key: string, execute: () => Promise<unknown>): Promise<void> {
  const runs = runsOf(nodeId)
  if (runs.inFlight) return
  runs.inFlight = true
  clearTimeout(runs.timer)
  show(nodeId, { key, phase: 'running' })
  let next: RunFeedback
  try {
    await execute()
    next = { key, phase: 'done' }
  } catch (error) {
    next = { key, phase: 'error', message: errorText(error), ...(error instanceof QuickActionError ? { open: error.open } : {}) }
  } finally {
    runs.inFlight = false
  }
  settle(nodeId, next)
}

const shownFor = (feedback: RunFeedback): number =>
  feedback.phase !== 'error' ? DONE_FEEDBACK_MS : feedback.open ? RECOVERY_FEEDBACK_MS : ERROR_FEEDBACK_MS

/** Shows a run's outcome for a while; then a late refusal kept meanwhile, if there is one. */
function settle(nodeId: string, feedback: RunFeedback): void {
  const runs = runsOf(nodeId)
  clearTimeout(runs.timer)
  show(nodeId, feedback)
  runs.timer = setTimeout(() => {
    const late = runs.late
    runs.late = undefined
    if (late) settle(nodeId, late)
    else show(nodeId, null)
  }, shownFor(feedback))
}

/**
 * A refusal of an action that already reported done (the computer refused its message after the send resolved): it
 * replaces what the computer's actions show, with what the run left open, so the message is not taken for sent. While
 * another action runs it waits for that run's outcome.
 */
export function reportLateFailure(nodeId: string, key: string, message: string, open?: RunLeftOpen): void {
  const runs = runsOf(nodeId)
  const feedback: RunFeedback = { key, phase: 'error', message, ...(open ? { open } : {}) }
  if (runs.inFlight) runs.late = feedback
  else settle(nodeId, feedback)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Feedback for the action last run on a computer; null once it has cleared. */
export function useRunFeedback(nodeId: string): RunFeedback | null {
  return useSyncExternalStore(subscribe, () => computers.get(nodeId)?.feedback ?? null)
}

/** Forgets every computer's runs (tests). */
export function forgetQuickActionRuns(): void {
  for (const runs of computers.values()) clearTimeout(runs.timer)
  computers.clear()
}
