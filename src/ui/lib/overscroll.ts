// Overscroll at the ends of the app's lists. The lists scroll in boxes of their own, not the page, and an Android
// WebView draws no edge effect for those, so a list stopped dead at its ends. On Android this adds the Android 12
// stretch: pulled on past its top or bottom, a list's content stretches along the pull, pinned at that edge, with
// resistance, and settles back quickly once let go; a fling that hits an end stretches it briefly. iOS bounces those
// boxes itself (WKWebView), and the web does what its browser does, so this does nothing there; nor with reduced motion.
//
// A box opts in with `data-overscroll` (the Home list, the transcripts, Settings, a thread's panels, a bot's page, a
// sheet's body). One set of passive listeners on the document serves them all. Only a transform moves, on the
// compositor: no layout or scroll position is written while a finger pulls. It starts only once the box is at the end
// the finger pulls past, and leaves alone a touch that moves sideways first (the swipe-in pages, swipe to reply or
// archive, a row of chips or a code block scrolling across), one that picks text, a second finger, and a box inside
// the list that can still scroll that way.
import { useEffect } from 'react'
import { Capacitor } from '@capacitor/core'
import { picksText } from './textPicking'
import { keepTouch } from './touches'

/** The most a list stretches, as a share of its height (the system's stretch tops out about here). */
export const MAX_STRETCH = 0.07
/** How far a finger pulls, as a share of the box's height, to reach about two thirds of the most stretch. */
const PULL_SCALE = 0.4
/** The stretch settling back once let go: quick, no overshoot, as EdgeEffect's release. */
export const RELEASE_MS = 300
const RELEASE_EASE = 'cubic-bezier(0.2, 0, 0, 1)'
/**
 * A fling hitting an end: how long its pulse lasts, and how much stretch each px/ms of speed gives. The stretch eases
 * out to its most over the first third, then settles back, so it gives like the system's edge rather than snapping.
 */
export const PULSE_MS = 420
const PULSE_PEAK = 0.35
const PULSE_RISE_EASE = 'cubic-bezier(0.25, 0.1, 0.25, 1)'
const PULSE_PER_SPEED = 0.012
/** Below this speed (px/ms) at the lift, a list coasting to an end is not a fling. */
const FLING_MIN_SPEED = 0.6
/** A fling's speed falls off with this time constant (ms), as a scroller's does. */
const FLING_DECAY_MS = 325
/** After the lift, how long a fling may take to reach an end and still pulse. */
const FLING_WINDOW_MS = 900
/** How far a finger moves before it counts as a vertical pull rather than a tap or a sideways swipe. */
const SLOP = 8

export const OVERSCROLL_ATTRIBUTE = 'data-overscroll'
const SCROLLERS = `[${OVERSCROLL_ATTRIBUTE}]`

/**
 * How much a list stretches for a pull of `pull` px past its end in a `size` px box: 0 at the edge, growing quickly
 * at first and ever more slowly, never past `MAX_STRETCH`.
 */
export function stretchFor(pull: number, size: number): number {
  if (pull <= 0 || size <= 0) return 0
  return MAX_STRETCH * (1 - Math.exp(-pull / (size * PULL_SCALE)))
}

/** How much a fling still moving at `speed` px/ms stretches the end it hits, `elapsed` ms after the lift. */
export function pulseFor(speed: number, elapsed: number): number {
  if (Math.abs(speed) < FLING_MIN_SPEED || elapsed > FLING_WINDOW_MS) return 0
  return Math.min(MAX_STRETCH, Math.abs(speed) * Math.exp(-elapsed / FLING_DECAY_MS) * PULSE_PER_SPEED)
}

export function prefersReducedMotion(): boolean {
  return typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** Whether the stretch runs: only on Android, and not with reduced motion. */
export function stretchRuns(platform: string, reduced = prefersReducedMotion()): boolean {
  return platform === 'android' && !reduced
}

type Edge = 'top' | 'bottom'

function atEdge(box: HTMLElement, edge: Edge): boolean {
  return edge === 'top' ? box.scrollTop <= 0 : box.scrollTop + box.clientHeight >= box.scrollHeight - 1
}

/** A box between `target` and `scroller` that can still scroll toward `edge` takes the pull itself. */
function innerScrollTakes(target: EventTarget | null, scroller: HTMLElement, edge: Edge): boolean {
  for (let node = target instanceof Element ? target : null; node && node !== scroller; node = node.parentElement) {
    if (!(node instanceof HTMLElement) || node.scrollHeight <= node.clientHeight + 1) continue
    const overflow = getComputedStyle(node).overflowY
    if ((overflow === 'auto' || overflow === 'scroll') && !atEdge(node, edge)) return true
  }
  return false
}


/** The parts of a box that stretch: its children in the flow, each scaled from the box's edge in its own terms. */
interface Part { element: HTMLElement; origin: string }

function partsOf(box: HTMLElement, edge: Edge): Part[] {
  const frame = box.getBoundingClientRect()
  const line = edge === 'top' ? frame.top : frame.bottom
  const parts: Part[] = []
  for (const child of Array.from(box.children)) {
    if (!(child instanceof HTMLElement)) continue
    const position = getComputedStyle(child).position
    if (position === 'absolute' || position === 'fixed' || position === 'sticky') continue
    parts.push({ element: child, origin: `50% ${line - child.getBoundingClientRect().top}px` })
  }
  return parts
}

function setStretch(parts: readonly Part[], amount: number): void {
  for (const { element, origin } of parts) {
    element.style.transformOrigin = amount ? origin : ''
    element.style.transform = amount ? `scaleY(${1 + amount})` : ''
  }
}

const ANIMATION_ID = 'm-stretch'

function animate(parts: readonly Part[], frames: (origin: string) => Keyframe[], ms: number, easing = RELEASE_EASE): void {
  for (const { element, origin } of parts) {
    if (typeof element.animate !== 'function') continue
    element.animate(frames(origin), { duration: ms, easing }).id = ANIMATION_ID
  }
}

/** A new pull takes over from a release or a pulse still settling, which would otherwise hide it. */
function settleNow(parts: readonly Part[]): void {
  for (const { element } of parts) {
    for (const running of element.getAnimations?.() ?? []) if (running.id === ANIMATION_ID) running.cancel()
  }
}

export interface OverscrollOptions {
  /** `Capacitor.getPlatform()` by default. */
  platform?: string
  /** The clock, in ms (tests). */
  now?: () => number
  /** Runs a frame's work (tests run it at once). */
  frame?: (run: () => void) => void
}

/** Listens on `root` for pulls past the ends of its opted-in boxes. Returns what stops it. */
export function attachOverscrollStretch(root: Document | HTMLElement, options: OverscrollOptions = {}): () => void {
  const platform = options.platform ?? Capacitor.getPlatform()
  if (platform !== 'android') return () => undefined
  const now = options.now ?? (() => performance.now())
  const frame = options.frame ?? ((run: () => void) => { requestAnimationFrame(run) })

  let box: HTMLElement | undefined
  let id = -1
  let start = { x: 0, y: 0 }
  let mode: 'pending' | 'scroll' | 'stretch' | 'off' = 'off'
  let edge: Edge = 'top'
  let pullFrom = 0
  let size = 0
  let parts: Part[] = []
  let amount = 0
  let queued = false
  let recent: { y: number; at: number }[] = []
  // A fling under way after the lift: the box, its speed then (px/ms, positive downward), and when.
  let fling: { box: HTMLElement; speed: number; at: number } | undefined

  const draw = () => {
    if (queued) return
    queued = true
    frame(() => {
      queued = false
      setStretch(parts, amount)
    })
  }
  const release = () => {
    if (mode === 'stretch' && amount > 0) {
      const from = amount
      const stretched = parts
      amount = 0
      setStretch(stretched, 0)
      animate(stretched, (origin) => [
        { transformOrigin: origin, transform: `scaleY(${1 + from})` },
        { transformOrigin: origin, transform: 'scaleY(1)' },
      ], RELEASE_MS)
    } else if (parts.length) setStretch(parts, 0)
    parts = []
    amount = 0
  }

  const onStart = (event: TouchEvent) => {
    fling = undefined
    if (event.touches.length !== 1) { release(); mode = 'off'; return }
    const target = event.target instanceof Element ? event.target : null
    box = (target?.closest(SCROLLERS) as HTMLElement | null) ?? undefined
    mode = box && !prefersReducedMotion() ? 'pending' : 'off'
    const touch = event.touches[0]!
    id = touch.identifier
    start = { x: touch.clientX, y: touch.clientY }
    recent = [{ y: touch.clientY, at: now() }]
    if (mode === 'pending') keepTouch(root, event, (later) => (later.type === 'touchmove' ? onMove(later) : later.type === 'touchend' ? onEnd(later) : onCancel()))
  }

  const onMove = (event: TouchEvent) => {
    if (mode === 'off' || !box) return
    const touch = Array.from(event.touches).find((item) => item.identifier === id)
    if (!touch || event.touches.length !== 1) { release(); mode = 'off'; return }
    const at = now()
    recent = [...recent.filter((item) => at - item.at < 100), { y: touch.clientY, at }]
    const dx = touch.clientX - start.x
    const dy = touch.clientY - start.y
    if (mode === 'pending') {
      if (Math.hypot(dx, dy) < SLOP) return
      // Sideways first: a swipe, a chip row or a code block; it is not a pull for the rest of this touch.
      if (Math.abs(dx) > Math.abs(dy) || picksText()) { mode = 'off'; return }
      mode = 'scroll'
    }
    if (mode === 'scroll') {
      // Down at the top, or up at the bottom, with nothing inside still scrolling that way.
      const step = touch.clientY - (recent[recent.length - 2]?.y ?? start.y)
      const toward: Edge | undefined = step > 0 ? 'top' : step < 0 ? 'bottom' : undefined
      // A box whose content fits has nothing to stretch past, as Android's own lists.
      if (box.scrollHeight <= box.clientHeight + 1) { mode = 'off'; return }
      if (!toward || !atEdge(box, toward) || innerScrollTakes(event.target, box, toward)) return
      edge = toward
      pullFrom = touch.clientY
      size = box.clientHeight
      parts = partsOf(box, edge)
      settleNow(parts)
      mode = 'stretch'
      return
    }
    // Stretching: past the edge by this much; back to it, and the list scrolls again.
    const pull = edge === 'top' ? touch.clientY - pullFrom : pullFrom - touch.clientY
    if (pull <= 0) {
      amount = 0
      setStretch(parts, 0)
      parts = []
      mode = 'scroll'
      return
    }
    amount = stretchFor(pull, size)
    draw()
  }

  const onEnd = (event: TouchEvent) => {
    if (mode === 'off' || !box) return
    if (Array.from(event.touches).some((item) => item.identifier === id)) return
    const first = recent[0]
    const last = recent[recent.length - 1]
    const ms = first && last ? last.at - first.at : 0
    // A finger moving down scrolls the list up: the list moves opposite to the finger.
    const speed = ms > 0 && first && last ? -(last.y - first.y) / ms : 0
    const wasStretching = mode === 'stretch'
    release()
    if (!wasStretching && Math.abs(speed) >= FLING_MIN_SPEED) fling = { box, speed, at: now() }
    mode = 'off'
  }

  const onCancel = () => {
    release()
    mode = 'off'
  }

  // A fling reaching an end: a pulse as strong as the fling still is.
  const onScroll = (event: Event) => {
    const current = fling
    if (!current || event.target !== current.box) return
    const hit: Edge | undefined = current.speed < 0 && atEdge(current.box, 'top') ? 'top' : current.speed > 0 && atEdge(current.box, 'bottom') ? 'bottom' : undefined
    if (!hit) return
    fling = undefined
    if (prefersReducedMotion()) return
    const pulse = pulseFor(current.speed, now() - current.at)
    if (!pulse) return
    // Each half eases on its own; one easing over the whole pulse reached the most in its first few frames, a snap.
    animate(partsOf(current.box, hit), (origin) => [
      { transformOrigin: origin, transform: 'scaleY(1)', easing: PULSE_RISE_EASE },
      { transformOrigin: origin, transform: `scaleY(${1 + pulse})`, offset: PULSE_PEAK, easing: RELEASE_EASE },
      { transformOrigin: origin, transform: 'scaleY(1)' },
    ], PULSE_MS, 'linear')
  }

  const passive = { passive: true } as const
  const capture = { passive: true, capture: true } as const
  root.addEventListener('touchstart', onStart as EventListener, passive)
  root.addEventListener('touchmove', onMove as EventListener, passive)
  root.addEventListener('touchend', onEnd as EventListener, passive)
  root.addEventListener('touchcancel', onCancel, passive)
  root.addEventListener('scroll', onScroll, capture)
  return () => {
    release()
    root.removeEventListener('touchstart', onStart as EventListener)
    root.removeEventListener('touchmove', onMove as EventListener)
    root.removeEventListener('touchend', onEnd as EventListener)
    root.removeEventListener('touchcancel', onCancel)
    root.removeEventListener('scroll', onScroll, { capture: true })
  }
}

/** The app's overscroll: installed once, for every box marked `data-overscroll`. */
export function useOverscrollStretch(): void {
  useEffect(() => attachOverscrollStretch(document), [])
}
