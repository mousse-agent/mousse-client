import { useCallback, useSyncExternalStore } from 'react'

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback((notify: () => void) => {
    const list = typeof window !== 'undefined' ? window.matchMedia?.(query) : undefined
    if (!list) return () => undefined
    list.addEventListener?.('change', notify)
    return () => list.removeEventListener?.('change', notify)
  }, [query])
  return useSyncExternalStore(subscribe, () => typeof window !== 'undefined' && window.matchMedia?.(query).matches === true, () => false)
}

/** Wide enough for the thread list beside the open thread (tablets, unfolded phones). */
export const WIDE_QUERY = '(min-width: 768px)'
/** A screen whose shortest side is under this many CSS pixels is a phone's. */
const PHONE_SHORT_SIDE = 500

/**
 * Whether this is a phone's screen: its shortest side is under 500 CSS pixels. A phone turned sideways is about 780 px
 * wide, past the wide breakpoint, but it keeps one pane, so turning it never swaps the screen it shows (the thread's
 * browser keeps its page). Read from the screen, not the window, so the keyboard (which shortens the window) never
 * changes it. False when the screen's size is unknown.
 */
export function isPhoneScreen(): boolean {
  const screen = typeof window !== 'undefined' ? window.screen : undefined
  const shortest = Math.min(screen?.width || 0, screen?.height || 0)
  return shortest > 0 && shortest < PHONE_SHORT_SIDE
}

/** Whether the thread list shows beside the open thread now: a wide window, and not a phone's. */
export function isWideNow(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.(WIDE_QUERY).matches === true && !isPhoneScreen()
}

/** The wide query's changes, and the window's resizes: a fold or a display change can cross the phone line alone. */
function subscribeWide(notify: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined
  const list = window.matchMedia?.(WIDE_QUERY)
  list?.addEventListener?.('change', notify)
  window.addEventListener('resize', notify)
  return () => {
    list?.removeEventListener?.('change', notify)
    window.removeEventListener('resize', notify)
  }
}

export const useIsWide = () => useSyncExternalStore(subscribeWide, isWideNow, () => false)
export const useReducedMotion = () => useMediaQuery('(prefers-reduced-motion: reduce)')
export const useFinePointer = () => useMediaQuery('(pointer: fine)')
