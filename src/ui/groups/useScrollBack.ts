// When a chat of a Group asks for its older messages. Only the person's own scroll up near the top asks: never a timer,
// nor a move the chat made itself (a page that came in moves the view down, a new message to the end). Each drawing takes
// where the view is anew, so a move made while drawing counts as none. At the top, or in a chat too short to scroll, a
// wheel or a drag downwards asks too. A page that failed is asked again only with Retry, never by scrolling.
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

export function useScrollBack(timeline: RefObject<HTMLElement>, ask: () => void, failed: boolean) {
  const askNow = useRef(ask)
  askNow.current = ask
  const failedNow = useRef(failed)
  failedNow.current = failed
  const scrollSeen = useRef(0)
  useLayoutEffect(() => { if (timeline.current) scrollSeen.current = timeline.current.scrollTop })
  useEffect(() => {
    const box = timeline.current
    if (!box) return
    let touchY: number | undefined
    const near = () => box.scrollTop <= Math.max(80, box.clientHeight)
    const asks = () => { if (!failedNow.current) askNow.current() }
    const scrolled = () => {
      const up = box.scrollTop < scrollSeen.current
      scrollSeen.current = box.scrollTop
      if (up && near()) asks()
    }
    const wheeled = (event: WheelEvent) => { if (event.deltaY < 0 && box.scrollTop <= 0) asks() }
    const touched = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY
      if (y !== undefined && touchY !== undefined && y > touchY && box.scrollTop <= 0) asks()
      touchY = event.type === 'touchend' ? undefined : y
    }
    box.addEventListener('scroll', scrolled, { passive: true })
    box.addEventListener('wheel', wheeled, { passive: true })
    for (const type of ['touchstart', 'touchmove', 'touchend'] as const) box.addEventListener(type, touched, { passive: true })
    return () => {
      box.removeEventListener('scroll', scrolled)
      box.removeEventListener('wheel', wheeled)
      for (const type of ['touchstart', 'touchmove', 'touchend'] as const) box.removeEventListener(type, touched)
    }
  }, [timeline])
}
