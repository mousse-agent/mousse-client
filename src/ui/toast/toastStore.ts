// The app's toasts: short statuses that come and go ("Archived “Fix tests”" with Undo, "Copied", "Couldn’t stop it").
// Anything shows one with `showToast`, from anywhere; the one ToastHost (ToastHost.tsx), mounted at the app's root,
// draws them. The rules follow the desktop's toast stack (mousse/src/renderer/components/ui/Toast.tsx): the newest in
// front, at most five, and a toast with the same key takes the place of the earlier one.
import { useSyncExternalStore } from 'react'

/** What a toast is about, shown by a faint wash over it: neutral (something done) has none. */
export type ToastTone = 'neutral' | 'success' | 'error'

export interface ToastAction {
  /** One or two words: Undo, Retry, Open. */
  label: string
  /** Runs once; the toast closes first. */
  run(): void
}

export interface ToastInput {
  /** The line of text. */
  message: string
  /** A second, quieter line. */
  detail?: string
  tone?: ToastTone
  /** A toast with the same key takes the place of the earlier one, so one thing never has two toasts. */
  key?: string
  /** One action, such as Undo or Retry. Running it closes the toast. */
  action?: ToastAction
  /** How long it stays, when not the usual time (toastDuration). */
  durationMs?: number
}

export interface ToastEntry extends ToastInput {
  id: number
  /** How long it stays on screen while nothing holds it. */
  durationMs: number
}

/** A toast with nothing to tap ("Copied"). */
export const PLAIN_TOAST_MS = 4_000
/** A toast with an action (Undo, Retry), and the longest a plain one stays. */
export const ACTION_TOAST_MS = 8_000
/** The most toasts kept; a newer one pushes the oldest out. */
export const MAX_TOASTS = 5
/** A plain toast's words past this many get more time, to be read (an error that explains itself). */
const READ_FREE_CHARS = 48
const MS_PER_CHAR = 50

/** How long a toast stays: 8 s with an action; 4 s without, a little more for a long message, at most 8 s. */
export function toastDuration(input: Pick<ToastInput, 'message' | 'detail' | 'action' | 'durationMs'>): number {
  if (input.durationMs !== undefined) return input.durationMs
  if (input.action) return ACTION_TOAST_MS
  const length = input.message.length + (input.detail?.length ?? 0)
  return Math.min(ACTION_TOAST_MS, PLAIN_TOAST_MS + Math.max(0, length - READ_FREE_CHARS) * MS_PER_CHAR)
}

/** Newest first. */
let toasts: readonly ToastEntry[] = []
let nextId = 0
const listeners = new Set<() => void>()

function set(next: readonly ToastEntry[]): void {
  toasts = next
  for (const listener of listeners) listener()
}

/** Shows a toast at the front of the stack and returns its id. A toast with the same `key` is replaced. */
export function showToast(input: ToastInput): number {
  const id = ++nextId
  const entry: ToastEntry = { ...input, id, durationMs: toastDuration(input) }
  set([entry, ...toasts.filter((toast) => input.key === undefined || toast.key !== input.key)].slice(0, MAX_TOASTS))
  return id
}

/** Closes the toast `id`, or every toast when no id is given. */
export function dismissToast(id?: number): void {
  if (id === undefined) {
    if (toasts.length) set([])
    return
  }
  if (toasts.some((toast) => toast.id === id)) set(toasts.filter((toast) => toast.id !== id))
}

/** Closes the toast shown with `key`, if there is one. */
export function dismissToastByKey(key: string): void {
  if (toasts.some((toast) => toast.key === key)) set(toasts.filter((toast) => toast.key !== key))
}

/** Whether a toast shown with `key` is on screen. */
export function isToastShown(key: string): boolean {
  return toasts.some((toast) => toast.key === key)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The toasts on screen, newest first. */
export function useToasts(): readonly ToastEntry[] {
  return useSyncExternalStore(subscribe, () => toasts, () => toasts)
}

/** The toasts on screen, newest first, outside React (tests). */
export function currentToasts(): readonly ToastEntry[] {
  return toasts
}

/** Tests only: closes every toast at once. */
export function resetToasts(): void {
  toasts = []
  for (const listener of listeners) listener()
}
