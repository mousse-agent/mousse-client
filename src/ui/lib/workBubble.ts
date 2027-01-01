// Background work put aside (components/BoxBar.tsx): a sideways swipe on its row turns it into a small bubble on that
// side, and it stays one as work starts and ends, in every chat, until a tap brings the row back. Remembered on this
// phone, with the side it was last on.
import { useSyncExternalStore } from 'react'

export type BubbleSide = 'left' | 'right'

export interface WorkBubble {
  /** The work shows as a bubble, in place of its row. */
  aside: boolean
  /** Where it was last put. The left at first: Go to latest is on the right. */
  side: BubbleSide
}

const KEY = 'mousse.workBubble'
const listeners = new Set<() => void>()
let cached: WorkBubble | undefined

function current(): WorkBubble {
  if (cached) return cached
  let saved: Partial<WorkBubble> | null = null
  try {
    saved = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? 'null') as Partial<WorkBubble> | null
  } catch {
    // Unreadable or no storage: as it was at first.
  }
  return (cached = { aside: saved?.aside === true, side: saved?.side === 'right' ? 'right' : 'left' })
}

function set(next: WorkBubble): void {
  cached = next
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(next))
  } catch {
    // It lasts until the app closes then.
  }
  for (const listener of listeners) listener()
}

/** Puts the work aside, on `side` or where it was last. */
export function putWorkAside(side: BubbleSide = current().side): void {
  set({ aside: true, side })
}

/** Brings its row back. */
export function showWorkRow(): void {
  set({ ...current(), aside: false })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const useWorkBubble = (): WorkBubble => useSyncExternalStore(subscribe, current, current)

/** Only whether it is put aside: a change of side draws nothing again. */
export const useWorkAside = (): boolean => useSyncExternalStore(subscribe, () => current().aside, () => current().aside)

/** Forgets what was read, so the next look comes from storage (tests). */
export function resetWorkBubbleForTests(): void {
  cached = undefined
}
