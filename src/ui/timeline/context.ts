import { createContext, useContext } from 'react'
import type { SteerWaitRef } from '../../connection/types'

/** `last`: text added before, whose place the new text takes while it still stands there. `focus: false`: no keyboard. */
export interface AddToDraftOptions { last?: string; focus?: false }

export interface TimelineActions {
  /** Sends the plan approval, like the desktop plan card's Approve. Missing when sending is not possible. */
  approvePlan?: (markdown: string) => Promise<void>
  /** Whether a turn is running, which hides Approve. */
  busy: boolean
  /** Plan item ids already approved by a later message. */
  approvedPlans: ReadonlySet<string>
  /** Adds text to the end of the message being written. */
  addToDraft?: (text: string, options?: AddToDraftOptions) => void
  /** Send now on the steers the reply waits to take. Missing when there is no computer to ask. Resolves whether it did. */
  sendSteersNow?: (wait: SteerWaitRef) => Promise<boolean>
}

export const TimelineActionsContext = createContext<TimelineActions>({ busy: false, approvedPlans: new Set() })

export const useTimelineActions = (): TimelineActions => useContext(TimelineActionsContext)

/**
 * The name of the thread's computer while it cannot be reached (`connectionProblem`). What the thread was last known to
 * do may be over by then, so nothing shows it as still going on: no time counts up and no spinner turns.
 */
export const OfflineComputerContext = createContext<string | undefined>(undefined)

export const useOfflineComputer = (): string | undefined => useContext(OfflineComputerContext)

/** The desktop plan card's approval message. */
export function planApprovalText(markdown: string): string {
  const trimmed = markdown.trim()
  return trimmed
    ? `The implementation plan is approved. Implement it now, following the plan:\n\n${markdown}`
    : 'The implementation plan is approved. Implement it now.'
}

export const PLAN_APPROVAL_PREFIX = 'The implementation plan is approved.'

/** Failed calls the agent got past, by item id: their rows stay quiet (a dim icon and a small ×). */
export const RecoveredFailuresContext = createContext<ReadonlySet<string>>(new Set())

/** True inside the live row's open steps (turn-progress.tsx `LiveRunBodyContext`): a thought being written there shows open. */
export const LiveRunBodyContext = createContext(false)

/**
 * True inside a box of its own with an edge or a scroll (an open group, a card). A row there grows its box as it opens
 * (`Collapse`); one in the conversation itself glides open instead, which costs it one layout (`GlideFold`).
 */
export const BoxedRowsContext = createContext(false)
