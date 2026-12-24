import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { isWideNow } from '../hooks/useMediaQuery'
import { useBackLayer } from '../state/backLayers'
import { useToastFloor } from '../toast/ToastHost'
import { X } from './icons'
import { IconButton } from './primitives'

export interface SheetProps {
  open: boolean
  title: ReactNode
  onClose(): void
  children: ReactNode
  /** Stays under the scrolling body, like the desktop picker's footer. */
  footer?: ReactNode
  /** Prevent closing by backdrop tap or Escape, e.g. while waiting on a computer. */
  dismissible?: boolean
  /** What Back (Android's back, Escape) does instead of `onClose`, e.g. going back one step of a sheet in steps. */
  onBack?(): void
  /** Dragging the grabber or the header down past a short distance runs `onClose`, as the close button does. */
  swipeToClose?: boolean
  /** Buttons in the header, before Close (the Browser's tab grid puts New tab there). */
  actions?: ReactNode
  /** Toasts sit on top of the sheet while it is open, not over its buttons: for one that opens as a toast comes. */
  toastsAbove?: boolean
}

/** How far the sheet must be dragged down to close, or how fast a shorter flick must be (px per ms). */
export const SWIPE_CLOSE_PX = 96
const SWIPE_CLOSE_SPEED = 0.6

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** Reached by Tab: not taken out of the order, and not hidden or inert itself or through a parent. */
function tabbable(item: HTMLElement): boolean {
  if (item.tabIndex < 0 || item.closest('[hidden], [inert]')) return false
  return typeof item.checkVisibility === 'function' ? item.checkVisibility() : true
}

/** Keeps Tab and Shift+Tab inside the open sheet, wrapping at either end. */
function containTab(panel: HTMLElement, event: KeyboardEvent): void {
  const items = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(tabbable)
  if (!items.length) { event.preventDefault(); panel.focus(); return }
  const first = items[0]
  const last = items[items.length - 1]
  const active = document.activeElement
  const inside = active instanceof Node && panel.contains(active)
  if (event.shiftKey && (!inside || active === first || active === panel)) { event.preventDefault(); last.focus() }
  else if (!event.shiftKey && (!inside || active === last)) { event.preventDefault(); first.focus() }
}

/**
 * Open sheets, newest last. Only the newest keeps Tab inside it: a sheet opened over another (such as a confirm) owns
 * the focus. Kept apart from the Back layers, as an expanded notification list takes Back but does not hold the focus.
 */
const openSheets: symbol[] = []

/** How long a sheet takes to slide away; it slides in (app.css) a little slower, as it eases out. */
const CLOSE_MS = 200

function reducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Bottom sheet on phones, centred dialog on wide screens (see app.css). It slides up when it opens and back down when it
 * closes (a centred dialog fades and settles instead); with reduced motion, or where the page cannot animate, it goes
 * at once.
 */
export function Sheet({ open, title, onClose, children, footer, dismissible = true, onBack, swipeToClose = false, actions, toastsAbove = false }: SheetProps) {
  const titleId = useId()
  const panel = useRef<HTMLDivElement>(null)
  const backdrop = useRef<HTMLDivElement>(null)
  // Still drawn while it slides away after `open` turned false.
  const [shown, setShown] = useState(open)
  if (open && !shown) setShown(true)
  const closing = shown && !open
  const back = onBack ?? onClose
  const onTop = useBackLayer(open, back, dismissible)
  const floor = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => { floor.current = toastsAbove && open ? panel.current : null })
  useToastFloor(floor)

  useEffect(() => {
    // React 18 has no `inert` prop: a sheet on its way out takes no taps or focus.
    backdrop.current?.toggleAttribute('inert', closing)
    if (!closing) return undefined
    const sheet = panel.current
    const shade = backdrop.current
    if (!sheet || !shade || typeof sheet.animate !== 'function' || reducedMotion()) {
      setShown(false)
      return undefined
    }
    const wide = isWideNow()
    const timing: KeyframeAnimationOptions = { duration: CLOSE_MS, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' }
    const slide = sheet.animate(
      wide ? [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(12px) scale(0.98)' }] : [{ transform: 'none' }, { transform: 'translateY(100%)' }],
      timing,
    )
    const fade = shade.animate([{ opacity: 1 }, { opacity: 0 }], timing)
    let live = true
    void slide.finished.then(() => { if (live) setShown(false) }, () => undefined)
    return () => {
      live = false
      slide.cancel()
      fade.cancel()
    }
  }, [closing])

  // The latest close and whether it may close, read when a key is pressed: a new `onClose` on each render of the page
  // under it must not move the focus, which the sheet takes once when it opens and gives back when it closes.
  const closeRef = useRef(back)
  closeRef.current = back
  const dismissibleRef = useRef(dismissible)
  dismissibleRef.current = dismissible
  useEffect(() => {
    if (!open) return
    const previous = document.activeElement as HTMLElement | null
    panel.current?.focus()
    const me = Symbol('sheet')
    openSheets.push(me)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dismissibleRef.current && onTop()) { event.stopPropagation(); closeRef.current() }
      if (event.key === 'Tab' && panel.current && openSheets[openSheets.length - 1] === me) containTab(panel.current, event)
    }
    document.addEventListener('keydown', onKey)
    return () => {
      openSheets.splice(openSheets.indexOf(me), 1)
      document.removeEventListener('keydown', onKey)
      previous?.focus?.()
    }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!open && !shown) return null
  return createPortal(
    <div ref={backdrop} className="m-sheet" data-closing={closing || undefined} onClick={() => !closing && dismissible && onClose()}>
      <div
        ref={panel}
        className="m-sheet__panel"
        role="dialog"
        aria-modal={closing ? undefined : 'true'}
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <SwipeArea panel={panel} enabled={swipeToClose && dismissible && !closing} onSwipe={onClose}>
          <div className="m-sheet__grabber" aria-hidden="true" />
          <div className="m-sheet__header">
            <h2 id={titleId}>{title}</h2>
            {actions}
            {dismissible && <IconButton label="Close" onClick={onClose}><X /></IconButton>}
          </div>
        </SwipeArea>
        <div className="m-sheet__body" data-overscroll="">{children}</div>
        {footer && <div className="m-sheet__footer">{footer}</div>}
      </div>
    </div>,
    document.body
  )
}

/**
 * The grabber and header of a sheet that closes by dragging it down: the panel follows the finger, and a drag past
 * `SWIPE_CLOSE_PX` (or a quick flick) runs `onSwipe`; a shorter one settles back. Buttons in the header still tap.
 */
function SwipeArea({ panel, enabled, onSwipe, children }: { panel: RefObject<HTMLDivElement>; enabled: boolean; onSwipe(): void; children: ReactNode }) {
  const drag = useRef<{ id: number; y: number; at: number; dy: number } | null>(null)
  const place = (dy: number, settle: boolean) => {
    const sheet = panel.current
    if (!sheet) return
    sheet.style.transition = settle ? 'transform 160ms ease-out' : 'none'
    sheet.style.transform = dy > 0 ? `translateY(${dy}px)` : ''
  }
  // A drag still held when swiping turns off (the sheet goes busy) gets no release here: drop it and settle back.
  useEffect(() => {
    if (enabled || !drag.current) return
    drag.current = null
    place(0, true)
  }, [enabled]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!enabled) return <>{children}</>
  return (
    <div
      className="m-sheet__swipe"
      data-testid="sheet-swipe"
      onPointerDown={(event) => {
        if (!event.isPrimary || (event.target as HTMLElement).closest('button')) return
        drag.current = { id: event.pointerId, y: event.clientY, at: event.timeStamp, dy: 0 }
        event.currentTarget.setPointerCapture?.(event.pointerId)
      }}
      onPointerMove={(event) => {
        const now = drag.current
        if (!now || now.id !== event.pointerId) return
        now.dy = Math.max(0, event.clientY - now.y)
        place(now.dy, false)
      }}
      onPointerUp={(event) => {
        const now = drag.current
        if (!now || now.id !== event.pointerId) return
        drag.current = null
        const speed = now.dy / Math.max(1, event.timeStamp - now.at)
        place(0, true)
        if (now.dy >= SWIPE_CLOSE_PX || (now.dy >= 24 && speed >= SWIPE_CLOSE_SPEED)) onSwipe()
      }}
      onPointerCancel={() => { drag.current = null; place(0, true) }}
    >
      {children}
    </div>
  )
}
