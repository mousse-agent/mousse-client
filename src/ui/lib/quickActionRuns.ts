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
  show(nodeId, next)
  const shownFor = next.phase !== 'error' ? DONE_FEEDBACK_MS : next.open ? RECOVERY_FEEDBACK_MS : ERROR_FEEDBACK_MS
  runs.timer = setTimeout(() => show(nodeId, null), shownFor)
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
