// The one expand/collapse motion: the content's row grows from 0 to its height while it fades in (a CSS grid
// 0fr → 1fr transition, app.css `.m-collapse`), and shrinks and fades back out before it unmounts. It animates the
// container as one piece, never item by item, and skips motion for very tall content, with reduced motion, or
// where the page cannot animate.
import { useEffect, useRef, useState, type ReactNode } from 'react'

/** How long the fold takes; app.css uses the same. */
export const COLLAPSE_MS = 200
/** Taller than this, the fold opens and closes at once: animating a long list's height costs too much. */
const TALL_PX = 1600

function still(element: HTMLElement | null): boolean {
  if (!element || typeof element.animate !== 'function') return true
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function Collapse({ open, children, className }: { open: boolean; children: ReactNode; className?: string }) {
  const root = useRef<HTMLDivElement>(null)
  // Drawn while open, and while it folds away.
  const [mounted, setMounted] = useState(open)
  // What the grid shows: 1fr once open; it starts at 0fr for one frame when opening, so the row can grow.
  const [expanded, setExpanded] = useState(open)
  if (open && !mounted) setMounted(true)

  useEffect(() => {
    const element = root.current
    const instant = still(element) || (element?.firstElementChild?.scrollHeight ?? 0) > TALL_PX
    if (open) {
      if (instant) { setExpanded(true); return undefined }
      const frame = requestAnimationFrame(() => requestAnimationFrame(() => setExpanded(true)))
      return () => cancelAnimationFrame(frame)
    }
    setExpanded(false)
    if (instant) { setMounted(false); return undefined }
    const timer = window.setTimeout(() => setMounted(false), COLLAPSE_MS + 40)
    return () => window.clearTimeout(timer)
  }, [open])

  if (!mounted) return null
  return (
    <div
      ref={root}
      className={`m-collapse${className ? ` ${className}` : ''}`}
      data-open={expanded || undefined}
      {...(open ? {} : { 'aria-hidden': true, inert: '' })}
    >
      <div className="m-collapse__inner">{children}</div>
    </div>
  )
}
