import { useEffect, useRef } from 'react'
import { X } from './icons'

/** How long (ms) a passing error stays before it goes by itself. */
export const NOTICE_HIDE_MS = 6_000

/**
 * An error above the composer that can be put away: a close button, or a tap on it. A passing one (a queued message
 * already gone, a Stop that failed) also goes by itself after a few seconds; one that needs the person to act (a
 * message that did not send) stays until they close it or act.
 */
export function DismissibleNotice({ children, onDismiss, needsAction = false }: { children: string; onDismiss(): void; needsAction?: boolean }) {
  // The timer runs from when this error showed: a render meanwhile (a poll of the queue) does not restart it.
  const dismiss = useRef(onDismiss)
  dismiss.current = onDismiss
  useEffect(() => {
    if (needsAction) return undefined
    const timer = setTimeout(() => dismiss.current(), NOTICE_HIDE_MS)
    return () => clearTimeout(timer)
  }, [children, needsAction])
  return (
    <div className="m-notice m-notice--error m-notice--dismissible" role="alert" onClick={onDismiss}>
      <span className="m-notice__text">{children}</span>
      <button
        type="button"
        className="m-notice__close"
        aria-label="Dismiss"
        onClick={(event) => {
          event.stopPropagation()
          onDismiss()
        }}
      >
        <X size={18} aria-hidden />
      </button>
    </div>
  )
}
