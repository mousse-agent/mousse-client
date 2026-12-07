import { useEffect, useId, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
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

/** Bottom sheet on phones, centred dialog on wide screens (see app.css). */
export function Sheet({ open, title, onClose, children, footer, dismissible = true }: SheetProps) {
  const titleId = useId()
  const panel = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const previous = document.activeElement as HTMLElement | null
    panel.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dismissible) onClose()
      if (event.key === 'Tab' && panel.current) containTab(panel.current, event)
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      previous?.focus?.()
    }
  }, [open, dismissible, onClose])

  if (!open) return null
  return createPortal(
    <div className="m-sheet" onClick={() => dismissible && onClose()}>
      <div
        ref={panel}
        className="m-sheet__panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="m-sheet__grabber" aria-hidden="true" />
        <div className="m-sheet__header">
          <h2 id={titleId}>{title}</h2>
          {dismissible && <IconButton label="Close" onClick={onClose}><X /></IconButton>}
        </div>
        <div className="m-sheet__body">{children}</div>
        {footer && <div className="m-sheet__footer">{footer}</div>}
      </div>
    </div>,
    document.body
  )
}
