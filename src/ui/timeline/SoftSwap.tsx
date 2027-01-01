// One thing on one spot of a live line, such as its icon or its words: a new one fades in as the old one fades out over
// it (the desktop's step-line.tsx, without its words that slide). Only opacity plays, so a line that says something new
// every second costs a 120 Hz screen one layout for it.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { prefersReducedMotion } from '../lib/transitions'

/** How long the old one takes to fade (timeline.css), with a little to spare. */
const LEAVE_MS = 200

/** `id`: what it is. The same one drawn with other words changes in place. The first shows at once. */
export function SoftSwap({ id, className = '', children }: { id: string; className?: string; children: ReactNode }) {
  const drawn = useRef({ id, children })
  const [gone, setGone] = useState<{ id: string; children: ReactNode }>()
  const [swaps, setSwaps] = useState(false)
  useLayoutEffect(() => {
    const before = drawn.current
    drawn.current = { id, children }
    if (before.id === id || prefersReducedMotion()) return
    setSwaps(true)
    setGone(before)
  })
  useEffect(() => {
    if (!gone) return
    const timer = window.setTimeout(() => setGone(undefined), LEAVE_MS)
    return () => window.clearTimeout(timer)
  }, [gone])
  return (
    <span className={`m-tl-swap ${className}`.trim()} data-swaps={swaps || undefined}>
      {gone && gone.id !== id && <span key={`gone-${gone.id}`} data-leaves aria-hidden>{gone.children}</span>}
      <span key={id} data-comes>{children}</span>
    </span>
  )
}
