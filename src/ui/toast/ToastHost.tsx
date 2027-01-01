// The one place toasts show (toastStore.ts has the API): a stack at the bottom of the screen, just above what the open
// screen keeps there (the home dock, a thread's composer, the Files bar) and so above the keyboard too, never over the
// system bars. It floats over the page and never moves it. Closed, the newest toast is in front with the edges of two
// older ones behind it; a tap opens it into a list with × on each and Clear all. A toast leaves after its time
// (toastStore.toastDuration), by a sideways swipe, × or its action; the timers wait while the stack is touched, open,
// focused from a keyboard, or the app is in the background. The look and timings are the desktop's toast.css.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { X } from '../components/icons'
import { useBackLayer } from '../state/backLayers'
import { dismissToast, MAX_TOASTS, useToasts, type ToastEntry } from './toastStore'
import './toast.css'

/** Between toasts in the open stack, and between the stack and what it sits on. */
const GAP = 8
/** How far each toast behind the front one peeks out while the stack is closed. */
const PEEK = 9
/** Toasts drawn behind the front one while the stack is closed. */
const PEEK_COUNT = 2
/** A finger moves this far sideways before the toast follows it. */
const SWIPE_START_PX = 6
/** A swipe this far dismisses the toast. */
const SWIPE_DISMISS_PX = 72
/** How much further a swiped toast travels as it fades out. */
const SWIPE_ON_PX = 48
const EXIT_MS = 220
/** "Clear all" over the open stack: its height, and its gap to the top toast. */
const HEAD_HEIGHT = 28
const HEAD_GAP = 6
/** The stack is never wider than this; it centres over a wider screen. */
const MAX_WIDTH = 520
/** A toast whose timer was held keeps at least this long once let go. */
const MIN_REMAINING_MS = 400
/** A moment after the screen changed (a screen sliding in, the dock coming back), its place is read again. */
const SETTLE_MS = 450
/** The open list stops this far under the status bar; past that it scrolls. */
const TOP_GAP = 12
/** With nothing to sit on, the stack keeps this far over the screen's bottom edge or the keyboard (toast.css). */
const BOTTOM_GAP = 12

// ------------------------------------------------------------------------------------------------ What it sits on

interface Floor {
  element: HTMLElement
  /** The home dock steps away while the keyboard is up: the stack then sits on the keyboard. */
  hideWithKeyboard: boolean
}

let floors: readonly Floor[] = []
const floorListeners = new Set<() => void>()

function setFloors(next: readonly Floor[]): void {
  floors = next
  for (const listener of floorListeners) listener()
}

function subscribeFloors(listener: () => void): () => void {
  floorListeners.add(listener)
  return () => floorListeners.delete(listener)
}

/**
 * Keeps the toasts above `ref`'s element while it is mounted: the bar at the bottom of a screen (the home dock, a
 * thread's composer). The one mounted last is the one they sit on; its side padding is the stack's inset.
 */
export function useToastFloor(ref: RefObject<HTMLElement | null>, { hideWithKeyboard = false }: { hideWithKeyboard?: boolean } = {}): void {
  const registered = useRef<Floor | null>(null)
  // Every render, since the element can come and go without the component unmounting.
  useLayoutEffect(() => {
    const element = ref.current
    const current = registered.current
    if (current?.element === element && current?.hideWithKeyboard === hideWithKeyboard) return
    const next = element ? { element, hideWithKeyboard } : null
    registered.current = next
    setFloors([...floors.filter((floor) => floor !== current), ...(next ? [next] : [])])
  })
  useLayoutEffect(() => () => {
    const current = registered.current
    registered.current = null
    if (current) setFloors(floors.filter((floor) => floor !== current))
  }, [])
}

/** Reads the toasts' place again: what they sit on changed without changing its size (BoxBar.tsx opened or closed). */
export function toastFloorMoved(): void {
  if (floors.length) setFloors([...floors])
}

interface Placement {
  /** px from the layout viewport's bottom edge. */
  bottom: number
  /** Set over a message box, or the card at the foot of Changes: they take its shape. */
  box?: boolean
  /** The height of the bar above the message box (BoxBar.tsx) that they lie over while they show. */
  over?: number
  /** Set when the stack sits on a floor: its left edge and width, in px. */
  left?: number
  width?: number
  /** How tall the stack may grow from its bottom edge before it reaches the status bar. */
  room: number
}

const samePlacement = (a: Placement, b: Placement) => a.bottom === b.bottom && a.left === b.left && a.width === b.width && a.room === b.room && a.box === b.box && a.over === b.over

const px = (value: string) => Number.parseFloat(value) || 0

let insetProbe: HTMLElement | null = null

/** The system bars' insets (--safe-top and --safe-bottom, tokens.css) in px, read from a hidden element that uses them. */
function safeInsets(): { top: number; bottom: number } {
  if (!insetProbe?.isConnected) {
    insetProbe = document.createElement('div')
    insetProbe.setAttribute('aria-hidden', 'true')
    insetProbe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;padding-top:var(--safe-top,0px);padding-bottom:var(--safe-bottom,0px)'
    document.body.appendChild(insetProbe)
  }
  const style = getComputedStyle(insetProbe)
  return { top: px(style.paddingTop), bottom: px(style.paddingBottom) }
}

/** Where the stack goes now: on the floor mounted last that shows, else at the bottom of what the keyboard leaves. */
function readPlacement(): Placement {
  const keyboard = document.documentElement.dataset.keyboard === 'open'
  const height = window.innerHeight
  const insets = safeInsets()
  for (let index = floors.length - 1; index >= 0; index -= 1) {
    const { element, hideWithKeyboard } = floors[index]!
    if (!element.isConnected || (hideWithKeyboard && keyboard)) continue
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    const style = getComputedStyle(element)
    if (style.visibility === 'hidden') continue
    const inner = rect.width - px(style.paddingLeft) - px(style.paddingRight)
    const box = element.matches('.m-thread__composer, .m-changes__foot')
    // The bar above the message box (or at the foot of Changes) makes way for a toast: it lies right over it, and nothing piles up. Open, it is a
    // list in use, which reaches up over the conversation, and the toast goes above it.
    const bar = box ? element.querySelector('.m-box-bar:not([data-open])')?.getBoundingClientRect() : undefined
    const list = box ? element.querySelector('.m-box-bar[data-open] > .m-box-bar__card')?.getBoundingClientRect() : undefined
    const over = bar?.height ? bar : undefined
    const width = over ? inner : Math.min(inner, MAX_WIDTH)
    const edge = over ? over.bottom : (list?.height ? list.top : rect.top + px(style.paddingTop)) - GAP
    return {
      ...(box ? { box } : {}),
      ...(over ? { over: Math.round(over.height) } : {}),
      bottom: Math.round(height - edge),
      left: Math.round(rect.left + px(style.paddingLeft) + (inner - width) / 2),
      width: Math.round(width),
      room: Math.round(edge - insets.top - TOP_GAP),
    }
  }
  const viewport = window.visualViewport
  const covered = viewport ? Math.max(0, Math.round(height - viewport.offsetTop - viewport.height)) : 0
  const edge = height - covered - Math.max(BOTTOM_GAP, insets.bottom + 8)
  return { bottom: covered, room: Math.round(edge - insets.top - TOP_GAP) }
}

/** The stack's place, read again whenever the floor, the screen or the keyboard changes while `active`. */
function usePlacement(active: boolean): Placement {
  const registered = useSyncExternalStore(subscribeFloors, () => floors, () => floors)
  const [placement, setPlacement] = useState<Placement>({ bottom: 0, room: Number.POSITIVE_INFINITY })
  useLayoutEffect(() => {
    if (!active) return undefined
    let frame = 0
    const read = () => {
      frame = 0
      const next = readPlacement()
      setPlacement((current) => (samePlacement(current, next) ? current : next))
    }
    const soon = () => { if (!frame) frame = requestAnimationFrame(read) }
    // Also once a moment later: a screen slides in, or the dock eases back, after the change that moved it.
    const timers = new Set<ReturnType<typeof setTimeout>>()
    const changed = () => {
      soon()
      const timer = setTimeout(() => { timers.delete(timer); soon() }, SETTLE_MS)
      timers.add(timer)
    }
    read()
    changed()
    const viewport = window.visualViewport
    window.addEventListener('resize', changed)
    viewport?.addEventListener('resize', changed)
    viewport?.addEventListener('scroll', soon)
    const keyboard = typeof MutationObserver === 'undefined' ? null : new MutationObserver(changed)
    keyboard?.observe(document.documentElement, { attributes: true, attributeFilter: ['data-keyboard'] })
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(soon)
    for (const floor of registered) sizes?.observe(floor.element)
    return () => {
      cancelAnimationFrame(frame)
      for (const timer of timers) clearTimeout(timer)
      window.removeEventListener('resize', changed)
      viewport?.removeEventListener('resize', changed)
      viewport?.removeEventListener('scroll', soon)
      keyboard?.disconnect()
      sizes?.disconnect()
    }
  }, [active, registered])
  return placement
}

// ------------------------------------------------------------------------------------------------ Timers

function subscribeVisibility(listener: () => void): () => void {
  document.addEventListener('visibilitychange', listener)
  return () => document.removeEventListener('visibilitychange', listener)
}

/** Whether the app is in the background: a toast that arrives meanwhile waits for the person. */
function usePageHidden(): boolean {
  return useSyncExternalStore(subscribeVisibility, () => document.hidden, () => false)
}

/** Runs out a toast's time, keeping what is left while `paused`. */
function useToastTimer(id: number, duration: number, paused: boolean): void {
  const remaining = useRef(duration)
  useEffect(() => {
    if (paused || !Number.isFinite(remaining.current)) return undefined
    const started = Date.now()
    const timer = setTimeout(() => dismissToast(id), remaining.current)
    return () => {
      clearTimeout(timer)
      remaining.current = Math.max(MIN_REMAINING_MS, remaining.current - (Date.now() - started))
    }
  }, [id, paused])
}

/** Focus that came from a keyboard (not a tap on a button) holds the stack. */
function keyboardFocus(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  try {
    return target.matches(':focus-visible')
  } catch {
    return true
  }
}

// ------------------------------------------------------------------------------------------------ The stack

function ToastCard({ toast, onDismiss }: { toast: ToastEntry; onDismiss(): void }) {
  const tone = toast.tone ?? 'neutral'
  const { action } = toast
  return (
    <div className={`m-toast m-toast--${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <div className="m-toast__top">
        <span className="m-toast__text">
          <span className="m-toast__message">{toast.message}</span>
          {toast.detail && <span className="m-toast__detail">{toast.detail}</span>}
        </span>
        {action && (
          <button type="button" className="m-toast__action" onClick={() => { dismissToast(toast.id); action.run() }}>
            {action.label}
          </button>
        )}
        <button type="button" className="m-toast__close" aria-label="Dismiss" onClick={onDismiss}>
          <X size={18} aria-hidden />
        </button>
      </div>
    </div>
  )
}

interface Swipe { x: number; y: number; pointer: number; moved: boolean }

function StackedToast({ toast, muted, style, paused, measure, onTap, onSwiped }: {
  toast: ToastEntry
  /** Behind the front toast in the closed stack: only its edge shows. */
  muted: boolean
  style: CSSProperties
  paused: boolean
  measure(id: number, element: HTMLElement | null): void
  /** A tap that was not a swipe, off the buttons. */
  onTap(): void
  /** Swiped away: how far it was dragged when let go. */
  onSwiped(id: number, dx: number): void
}) {
  useToastTimer(toast.id, toast.durationMs, paused)
  const [drag, setDrag] = useState(0)
  const swipe = useRef<Swipe | null>(null)
  const item = useRef<HTMLLIElement>(null)
  const ref = useCallback((element: HTMLDivElement | null) => measure(toast.id, element), [measure, toast.id])
  // React 18 has no `inert` prop: a toast behind the front one takes no taps or focus until the stack opens.
  useLayoutEffect(() => { item.current?.toggleAttribute('inert', muted) }, [muted])

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as Element).closest('button')) return
    swipe.current = { x: event.clientX, y: event.clientY, pointer: event.pointerId, moved: false }
  }
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = swipe.current
    if (!start || start.pointer !== event.pointerId) return
    const dx = event.clientX - start.x
    if (!start.moved) {
      // Up and down stays the page's scroll; only a sideways move is a swipe.
      if (Math.abs(dx) <= SWIPE_START_PX || Math.abs(dx) <= Math.abs(event.clientY - start.y)) return
      start.moved = true
      try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* capture is optional */ }
    }
    setDrag(dx)
  }
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = swipe.current
    if (!start || start.pointer !== event.pointerId) return
    swipe.current = null
    const dx = event.clientX - start.x
    if (start.moved && Math.abs(dx) > SWIPE_DISMISS_PX) {
      onSwiped(toast.id, dx)
      return
    }
    setDrag(0)
    if (!start.moved) onTap()
  }
  const onPointerCancel = () => {
    swipe.current = null
    setDrag(0)
  }
  return (
    <li ref={item} className={`m-toast-item${muted ? ' is-muted' : ''}`} style={style} data-toast-id={toast.id} aria-hidden={muted || undefined}>
      <div
        ref={ref}
        className={`m-toast-swipe${drag !== 0 ? ' is-dragging' : ''}`}
        style={drag !== 0 ? { transform: `translate3d(${drag}px, 0, 0)`, opacity: Math.max(0.3, 1 - Math.abs(drag) / 220) } : undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
      >
        <ToastCard toast={toast} onDismiss={() => dismissToast(toast.id)} />
      </div>
    </li>
  )
}

interface Ghost {
  entry: ToastEntry
  style: CSSProperties
  /** Where a swiped toast was let go, so it fades out from there. */
  dragged?: number
}

/** The app's toast stack. Mounted once, at the app's root. */
export function ToastHost() {
  const toasts = useToasts()
  const hidden = usePageHidden()
  const [open, setOpen] = useState(false)
  const [pressed, setPressed] = useState(false)
  const [focused, setFocused] = useState(false)
  const [heights, setHeights] = useState<Record<number, number>>({})
  const [ghosts, setGhosts] = useState<Ghost[]>([])
  const section = useRef<HTMLElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const expander = useRef<HTMLButtonElement>(null)
  // Where focus goes once the list opens or closes from the keyboard, so it never drops to the page.
  const refocus = useRef<'list' | 'expand' | null>(null)
  const active = toasts.length > 0 || ghosts.length > 0
  const placement = usePlacement(active)
  const expanded = open && toasts.length > 1
  const paused = expanded || pressed || focused || hidden

  // One toast left closes the list; none lets go of every hold (an emptied stack unmounts without a blur or a lift).
  useEffect(() => {
    if (toasts.length < 2) setOpen(false)
    if (toasts.length === 0) {
      setPressed(false)
      setFocused(false)
    } else if (!section.current?.contains(document.activeElement)) setFocused(false)
  }, [toasts])

  // Back, Escape or a tap anywhere else closes the open list.
  const onTop = useRef<() => boolean>(() => false)
  onTop.current = useBackLayer(expanded, () => setOpen(false))
  useEffect(() => {
    if (!expanded) return undefined
    const away = (event: PointerEvent) => { if (!section.current?.contains(event.target as Node | null)) setOpen(false) }
    // Escape closes the list; it never dismisses a toast. Focus in the list goes back to the stack's expand button.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !onTop.current()) return
      if (section.current?.contains(document.activeElement)) refocus.current = 'expand'
      setOpen(false)
    }
    document.addEventListener('pointerdown', away, true)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', away, true)
      document.removeEventListener('keydown', escape)
    }
  }, [expanded])

  // A finger on the stack holds it until it lifts, wherever it lifts.
  useEffect(() => {
    if (!pressed) return undefined
    const lift = () => setPressed(false)
    window.addEventListener('pointerup', lift)
    window.addEventListener('pointercancel', lift)
    return () => {
      window.removeEventListener('pointerup', lift)
      window.removeEventListener('pointercancel', lift)
    }
  }, [pressed])

  // Ghost removals still pending when the stack unmounts are dropped with it.
  const ghostTimers = useRef(new Set<ReturnType<typeof setTimeout>>())
  useEffect(() => () => { for (const timer of ghostTimers.current) clearTimeout(timer) }, [])

  // Each toast's measured height, so the open stack can lay them out as a list.
  const observers = useRef(new Map<number, ResizeObserver>())
  const measure = useCallback((id: number, element: HTMLElement | null) => {
    observers.current.get(id)?.disconnect()
    observers.current.delete(id)
    if (!element) return
    const read = () => {
      const height = element.getBoundingClientRect().height
      setHeights((current) => (current[id] === height ? current : { ...current, [id]: height }))
    }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(read)
    observer.observe(element)
    observers.current.set(id, observer)
  }, [])
  useEffect(() => () => { for (const observer of observers.current.values()) observer.disconnect() }, [])

  const frontHeight = toasts[0] ? heights[toasts[0].id] ?? 0 : 0
  const offsets: number[] = []
  let total = 0
  for (const [index, toast] of toasts.entries()) {
    offsets.push(total)
    total += (heights[toast.id] ?? 0) + (index < toasts.length - 1 ? GAP : 0)
  }
  const styleFor = (index: number): CSSProperties => {
    if (expanded) return { transform: `translate3d(0, ${-offsets[index]!}px, 0)`, zIndex: MAX_TOASTS - index, opacity: 1 }
    const behind = Math.min(index, PEEK_COUNT + 1)
    return {
      transform: `translate3d(0, ${-behind * PEEK}px, 0) scale(${1 - behind * 0.04})`,
      zIndex: MAX_TOASTS - index,
      // Each card further back recedes: smaller and dimmer, so the stack reads as depth, not layers.
      opacity: [1, 0.7, 0.45][index] ?? 0,
      // Toasts behind the front one take its height, so only their edges show.
      ...(index > 0 && frontHeight ? { height: frontHeight } : {}),
    }
  }

  // A toast that leaves fades out where it was (sideways, the way it was swiped); the live list has already dropped it.
  const swiped = useRef(new Map<number, number>())
  const previous = useRef<{ toasts: readonly ToastEntry[]; styles: Map<number, CSSProperties> }>({ toasts: [], styles: new Map() })
  useLayoutEffect(() => {
    const live = new Set(toasts.map((toast) => toast.id))
    const left = previous.current.toasts.filter((toast) => !live.has(toast.id))
    if (left.length === 0) return
    setGhosts((current) => [...current, ...left.map((entry) => {
      const dragged = swiped.current.get(entry.id)
      swiped.current.delete(entry.id)
      const style = previous.current.styles.get(entry.id) ?? {}
      if (dragged === undefined) return { entry, style }
      return { entry, dragged, style: { ...style, '--out-x': `${Math.sign(dragged) * SWIPE_ON_PX}px` } as CSSProperties }
    })])
    const ids = new Set(left.map((entry) => entry.id))
    const timer = setTimeout(() => {
      ghostTimers.current.delete(timer)
      setGhosts((current) => current.filter((ghost) => !ids.has(ghost.entry.id)))
    }, EXIT_MS + 40)
    ghostTimers.current.add(timer)
    setHeights((current) => {
      const next = { ...current }
      for (const id of ids) delete next[id]
      return next
    })
  }, [toasts])
  const styles = new Map<number, CSSProperties>()
  for (const [index, toast] of toasts.entries()) styles.set(toast.id, styleFor(index))
  useLayoutEffect(() => { previous.current = { toasts, styles } })

  const showHead = expanded
  const peeks = Math.min(toasts.length - 1, PEEK_COUNT) * PEEK
  // The open list fits the room it has, however little, under Clear all; past that it scrolls. Both are placed from the
  // stack's bottom edge at their final sizes, so nothing waits on the stack's height easing open.
  const listHeight = Math.max(0, Math.min(total, placement.room - HEAD_GAP - HEAD_HEIGHT))
  const scrolls = expanded && listHeight < total
  const stackHeight = toasts.length === 0 ? 0 : expanded ? listHeight + HEAD_GAP + HEAD_HEIGHT : frontHeight + peeks
  const floored = placement.left !== undefined
  // The open list starts at its newest toast, at the bottom, with motion or without; and stays there as the older toasts,
  // drawn at the front one's height while they were behind it, take their own heights.
  useLayoutEffect(() => {
    const list = scroller.current
    if (expanded && list) list.scrollTop = Math.max(0, list.scrollHeight - list.clientHeight)
  }, [expanded, total, listHeight])
  useLayoutEffect(() => {
    const where = refocus.current
    if (!where) return
    refocus.current = null
    if (where === 'expand') expander.current?.focus()
    else section.current?.querySelector<HTMLElement>(`[data-toast-id="${toasts[0]?.id}"] button`)?.focus()
  }, [expanded, toasts])
  // Pills that float over a composer (Go to latest) rise above the stack instead of hiding under it.
  useLayoutEffect(() => {
    const root = document.documentElement
    // Over the bar above the message box, only what reaches past it takes room.
    const space = Math.round(stackHeight - (placement.over ?? 0))
    if (floored && space > 0) root.style.setProperty('--m-toast-space', `${space}px`)
    else root.style.removeProperty('--m-toast-space')
  }, [floored, stackHeight, placement.over])
  useEffect(() => () => { document.documentElement.style.removeProperty('--m-toast-space') }, [])

  if (!active || typeof document === 'undefined') return null
  const position: CSSProperties = floored
    ? { bottom: placement.bottom, left: placement.left, width: placement.width, ...(placement.over ? { '--toast-over': `${placement.over}px` } : {}) } as CSSProperties
    : ({ '--m-toaster-covered': `${placement.bottom}px` } as CSSProperties)
  return createPortal(
    <section
      ref={section}
      className={`m-toaster${expanded ? ' is-open' : ''}`}
      aria-label="Notifications"
      data-floored={floored || undefined}
      data-box={placement.box || undefined}
      style={{ height: Math.max(stackHeight, 0), ...position }}
      onPointerDown={() => setPressed(true)}
      onPointerUp={() => setPressed(false)}
      onPointerCancel={() => setPressed(false)}
      onFocus={(event) => { if (keyboardFocus(event.target)) setFocused(true) }}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false) }}
    >
      {showHead && (
        <div className="m-toaster__head" style={{ bottom: listHeight + HEAD_GAP }}>
          <button type="button" className="m-toaster__clear" onClick={() => { setOpen(false); dismissToast() }}>Clear all</button>
        </div>
      )}
      {/* The edges of the older toasts behind the front one: a tap there, or this button from a keyboard, opens the list. */}
      {!expanded && toasts.length > 1 && (
        <button
          ref={expander}
          type="button"
          className="m-toaster__expand"
          aria-label={`Show ${toasts.length} notifications`}
          aria-expanded={false}
          style={{ height: Math.max(peeks, PEEK) }}
          onClick={(event) => {
            // From a keyboard (no pointer), focus moves into the list it opens.
            if (event.detail === 0) refocus.current = 'list'
            setOpen(true)
          }}
        />
      )}
      <div ref={scroller} className={`m-toaster__scroll${scrolls ? ' is-scrolling' : ''}`} style={expanded ? { height: listHeight } : undefined}>
      <ol className="m-toaster__list" style={expanded ? { height: total } : undefined}>
        {ghosts.map(({ entry, style, dragged }) => (
          <li key={`ghost-${entry.id}`} className="m-toast-item is-leaving" style={style} aria-hidden="true">
            <div className="m-toast-swipe is-dragging" style={dragged === undefined ? undefined : { transform: `translate3d(${dragged}px, 0, 0)`, opacity: Math.max(0.3, 1 - Math.abs(dragged) / 220) }}>
              <GhostCard toast={entry} />
            </div>
          </li>
        ))}
        {toasts.map((toast, index) => (
          <StackedToast
            key={toast.id}
            toast={toast}
            muted={!expanded && index > 0}
            style={styles.get(toast.id)!}
            paused={paused}
            measure={measure}
            onTap={() => { if (!expanded && toasts.length > 1) setOpen(true) }}
            onSwiped={(id, dx) => {
              swiped.current.set(id, dx)
              dismissToast(id)
            }}
          />
        ))}
      </ol>
      </div>
    </section>,
    document.body,
  )
}

/** A copy of a toast fading out: drawn, but not the live toast. */
function GhostCard({ toast }: { toast: ToastEntry }) {
  return (
    <div className={`m-toast m-toast--${toast.tone ?? 'neutral'}`}>
      <div className="m-toast__top">
        <span className="m-toast__text">
          <span className="m-toast__message">{toast.message}</span>
          {toast.detail && <span className="m-toast__detail">{toast.detail}</span>}
        </span>
        {toast.action && <span className="m-toast__action">{toast.action.label}</span>}
        <span className="m-toast__close"><X size={18} aria-hidden /></span>
      </div>
    </div>
  )
}
