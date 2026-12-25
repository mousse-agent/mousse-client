import { useEffect, type ReactNode } from 'react'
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
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && onTop()) onBack()
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [onBack, onTop])
  return createPortal(
    <main className="m-screen mg-page" role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined}>
      <TopBar title={title} subtitle={subtitle} trailing={actions}
        leading={<IconButton label="Back" autoFocus onClick={onBack}><ChevronLeft size={22} /></IconButton>} />
      <div className="mg-page__body">{children}</div>
    </main>,
    document.body,
  )
}
