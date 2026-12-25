import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft } from '../components/icons'
import { IconButton, TopBar } from '../components/primitives'
import { useBackLayer } from '../state/backLayers'

/**
 * A channel's chat as a screen of its own, as a thread's or a bot's chat: the whole screen, a top bar with Back, and
 * no sheet under it (no handle, rounded top, dimming or drag to close). Back (the button, Android's Back or Escape)
 * leaves it. Sheets, such as the channel's info, open over it.
 */
export function ChannelPage({ title, subtitle, actions, onBack, children }: {
  title: ReactNode
  subtitle?: ReactNode
  actions?: ReactNode
  onBack(): void
  children: ReactNode
}) {
  const onTop = useBackLayer(true, onBack)
  const page = useRef<HTMLElement>(null)
  // Read while rendering: by the time effects run, Back has taken the focus.
  const [before] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null)
  // What is under the page can be neither reached nor read while it is open, and the focus goes back to where it was.
  // Sheets opened over the page come after it, so they stay reachable.
  useLayoutEffect(() => {
    const under = [...document.body.children].filter(child => child !== page.current && !child.hasAttribute('inert'))
    for (const child of under) child.setAttribute('inert', '')
    return () => {
      for (const child of under) child.removeAttribute('inert')
      if (before?.isConnected) before.focus()
    }
  }, [])
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && onTop()) onBack()
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [onBack, onTop])
  return createPortal(
    <main ref={page} className="m-screen mg-page" role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined}>
      <TopBar title={title} subtitle={subtitle} trailing={actions}
        leading={<IconButton label="Back" autoFocus onClick={onBack}><ChevronLeft size={22} /></IconButton>} />
      <div className="mg-page__body">{children}</div>
    </main>,
    document.body,
  )
}
