// Which problem report is open (one at a time, over every screen: ReportSheet.tsx), and what each error's report came
// to, so its Report button reads "Reported · #N" after. An error's Report and Settings › Report a problem open it.
import { useSyncExternalStore } from 'react'
import type { ReportSource } from '../../reports/draft'

/** A report filed or added to, as an error's Report button shows it after. */
export interface ReportedError {
  status: 'filed' | 'existing'
  number: number
  url: string
}

export interface OpenReport {
  /** A new value for each opening, so the sheet starts over. */
  id: number
  source: ReportSource
  /** The error's key (`errorReportKey`), for its Report button; absent for Report a problem. */
  key?: string
}

interface State {
  open: OpenReport | null
  reported: Readonly<Record<string, ReportedError>>
}

let state: State = { open: null, reported: {} }
let opened = 0
const listeners = new Set<() => void>()

function set(next: Partial<State>): void {
  state = { ...state, ...next }
  for (const listener of [...listeners]) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** One error, the same each time it shows: its title, message and where it showed. */
export function errorReportKey(source: Pick<ReportSource, 'title' | 'message' | 'surface'>): string {
  return `${source.surface ?? ''}\u0000${source.title}\u0000${source.message}`
}

/** Opens the report sheet for an error on screen. */
export function reportError(source: Omit<ReportSource, 'kind'>): void {
  set({ open: { id: ++opened, source: { ...source, kind: 'button' }, key: errorReportKey(source) } })
}

/** Opens Settings › Report a problem: a draft the person writes. */
export function reportProblem(): void {
  set({ open: { id: ++opened, source: { kind: 'person', title: '', message: '', surface: 'settings' } } })
}

export function closeReport(): void {
  if (state.open) set({ open: null })
}

export function markReported(key: string, outcome: ReportedError): void {
  set({ reported: { ...state.reported, [key]: outcome } })
}

export function useOpenReport(): OpenReport | null {
  return useSyncExternalStore(subscribe, () => state.open, () => state.open)
}

export function useReported(key: string): ReportedError | undefined {
  return useSyncExternalStore(subscribe, () => state.reported[key], () => state.reported[key])
}

/** Tests: no report open, none reported. */
export function resetReports(): void {
  state = { open: null, reported: {} }
  for (const listener of [...listeners]) listener()
}
