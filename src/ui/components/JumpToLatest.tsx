import { useEffect, useRef } from 'react'
import '../theme/box-bar.css'
import { ArrowDown } from './icons'

/**
 * Go to latest: a round arrow at the conversation's right edge, over the bar above the message box, so it covers no
 * line's middle. `live`: a dot while a reply streams there; `news`: something came since the reader moved up. Mounted
 * while the conversation has messages so it fades both ways; hidden and inert while the view follows the end.
 */
export function JumpToLatest({ live, news, shown, onClick }: { live?: boolean; news?: boolean; shown: boolean; onClick: () => void }) {
  const ref = useRef<HTMLButtonElement>(null)
  // React 18 has no `inert` prop; set the attribute so a hidden arrow takes no taps or focus.
  useEffect(() => {
    ref.current?.toggleAttribute('inert', !shown)
  }, [shown])
  return (
    <button ref={ref} type="button" className="m-to-latest" data-hidden={shown ? undefined : true} aria-hidden={!shown || undefined}
      aria-label={news ? 'New message' : 'Go to latest'} onClick={onClick}>
      <ArrowDown size={18} aria-hidden />
      {(live || news) && <span className="m-to-latest__dot" aria-hidden />}
    </button>
  )
}
