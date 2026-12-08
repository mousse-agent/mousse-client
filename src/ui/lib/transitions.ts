// Short page transitions: a screen pushed or popped by the router, and a Home tab switched. Each slides the new view a
// little way in from the side it comes from while it fades in, as Android's shared-axis transition does. Only
// transform and opacity move, through the Web Animations API, so the compositor runs them and nothing remounts: the
// view is already rendered in place, and the animation only plays over it. Reduced motion switches at once.
import { useLayoutEffect, useRef, type RefObject } from 'react'

/** A screen pushed or popped: how long, and how far it slides in. */
export const NAV_MS = 210
export const NAV_SHIFT_PX = 48
/** A Home tab switched. */
export const TAB_MS = 180
export const TAB_SHIFT_PX = 24
/** Material's standard easing: a quick start that settles softly. */
const EASE = 'cubic-bezier(0.2, 0, 0, 1)'

export function prefersReducedMotion(): boolean {
  return typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Plays `element` in from `dx` px to the side (right when positive, none at 0: a crossfade) as it fades in. An entry
 * still running is cut short first, so quick taps never stack. Does nothing where motion is reduced or the browser has
 * no Web Animations.
 */
export function playIn(element: HTMLElement | null, dx: number, ms: number): void {
  if (!element || typeof element.animate !== 'function' || prefersReducedMotion()) return
  for (const running of element.getAnimations?.() ?? []) if (running.id === 'm-enter') running.cancel()
  const animation = element.animate(
    [
      { opacity: 0, transform: dx ? `translate3d(${dx}px, 0, 0)` : 'none' },
      { opacity: 1, transform: 'none' },
    ],
    { duration: ms, easing: EASE },
  )
  animation.id = 'm-enter'
}

/**
 * Plays `ref`'s element in whenever `key` changes, never on the first render (the app's launch, or the view first
 * showing). `shift` says how far and from which side, given the keys before and after; 0 crossfades and null skips
 * this change. It runs before the browser paints the change, so the new view never flashes in place first.
 */
export function useEnterOnChange<K>(ref: RefObject<HTMLElement | null>, key: K, shift: (from: K, to: K) => number | null, ms: number): void {
  const last = useRef(key)
  const latest = useRef(shift)
  latest.current = shift
  useLayoutEffect(() => {
    const from = last.current
    last.current = key
    if (Object.is(from, key)) return
    const dx = latest.current(from, key)
    if (dx !== null) playIn(ref.current, dx, ms)
  }, [key, ms, ref])
}
