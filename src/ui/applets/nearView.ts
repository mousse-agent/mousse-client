import { useEffect, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { scrollerOf } from '../lib/scrollerOf'

/** What runs in a frame starts this far (a share of the screen) before it scrolls into view, so it is drawn when it arrives. */
const START_MARGIN = '100% 0px'
/** And stops once this far out of view, so a long chat does not keep every frame it passed running. */
const STOP_MARGIN = '300% 0px'

/**
 * Whether `box` is near the screen: a screen ahead of it to start, three screens away to stop, so a reader scrolling
 * back and forth a little does not restart it. Without IntersectionObserver (an old webview, tests) everything is near.
 */
export function useNearView(box: RefObject<HTMLElement>): [boolean, Dispatch<SetStateAction<boolean>>] {
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    const node = box.current
    if (!node || typeof IntersectionObserver === 'undefined') return undefined
    const root = scrollerOf(node)
    const start = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setNear(true)
    }, { root, rootMargin: START_MARGIN })
    const stop = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) setNear(false)
    }, { root, rootMargin: STOP_MARGIN })
    start.observe(node)
    stop.observe(node)
    return () => {
      start.disconnect()
      stop.disconnect()
    }
  }, [box])
  return [near, setNear]
}
