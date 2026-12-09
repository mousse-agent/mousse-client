import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useBackLayer } from '../state/backLayers'
import { X } from './icons'
import { IconButton } from './primitives'

export interface SheetProps {
  open: boolean
  title: string
  onClose(): void
  children: ReactNode
  /** Stays under the scrolling body, like the desktop picker's footer. */
  footer?: ReactNode
  /** Prevent closing by backdrop tap or Escape, e.g. while waiting on a computer. */
  dismissible?: boolean
}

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

/** How long a sheet takes to slide away; it slides in (app.css) a little slower, as it eases out. */
const CLOSE_MS = 200
const WIDE = '(min-width: 768px)'

function reducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Bottom sheet on phones, centred dialog on wide screens (see app.css). It slides up when it opens and back down when it
 * closes (a centred dialog fades and settles instead); with reduced motion, or where the page cannot animate, it goes
 * at once.
 */
export function Sheet({ open, title, onClose, children, footer, dismissible = true }: SheetProps) {
  const titleId = useId()
  const panel = useRef<HTMLDivElement>(null)
  const backdrop = useRef<HTMLDivElement>(null)
  // Still drawn while it slides away after `open` turned false.
  const [shown, setShown] = useState(open)
  if (open && !shown) setShown(true)
  const closing = shown && !open
  const onTop = useBackLayer(open, onClose, dismissible)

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
    const wide = typeof window.matchMedia === 'function' && window.matchMedia(WIDE).matches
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
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const dismissibleRef = useRef(dismissible)
  dismissibleRef.current = dismissible
  useEffect(() => {
    if (!open) return
    const previous = document.activeElement as HTMLElement | null
    panel.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dismissibleRef.current && onTop()) { event.stopPropagation(); closeRef.current() }
      if (event.key === 'Tab' && panel.current) containTab(panel.current, event)
    }
    document.addEventListener('keydown', onKey)
    return () => {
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
        <div className="m-sheet__grabber" aria-hidden="true" />
        <div className="m-sheet__header">
          <h2 id={titleId}>{title}</h2>
          {dismissible && <IconButton label="Close" onClick={onClose}><X /></IconButton>}
        </div>
        <div className="m-sheet__body" data-overscroll="">{children}</div>
        {footer && <div className="m-sheet__footer">{footer}</div>}
      </div>
    </div>,
    document.body
  )
}
