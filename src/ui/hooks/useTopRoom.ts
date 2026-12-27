// Room for what floats over the top of a conversation: the title bar, and the offline notice that comes and goes under
// it. The transcript starts below them (its top padding). When their height changes, the view scrolls by the same
// amount in the same frame, so what the reader looks at stays where it is on screen and the notice covers what was at
// the top. The browser does not do this itself: it stops keeping things in place when that padding changes.
import { useEffect, type RefObject } from 'react'

/**
 * Writes to the thread around `bar`: `--m-thread-top`, the bar's height, `--m-thread-room`, the room the transcript
 * leaves for it, and `--m-thread-over`, how much of that came with the notice since the view opened. A conversation that
 * fits the view has nothing to scroll by, so it gets that much to scroll (app.css), and its start is a pull away.
 */
export function useTopRoom(bar: RefObject<HTMLElement>, scroller: RefObject<HTMLElement>): void {
  useEffect(() => {
    const element = bar.current
    const view = scroller.current
    const thread = element?.parentElement
    if (!element || !view || !thread) return undefined
    const noticeHeight = () => element.querySelector<HTMLElement>('.m-thread-notice')?.offsetHeight ?? 0
    let room = 0
    let opened = noticeHeight()
    const set = (name: string, px: number) => thread.style.setProperty(name, `${px}px`)
    const write = (next: number) => {
      room = next
      set('--m-thread-room', room)
      const over = room - (element.offsetHeight - noticeHeight()) - opened
      set('--m-thread-over', Math.max(0, over))
      thread.toggleAttribute('data-notice-over', over > 0)
    }
    const update = () => {
      const height = element.offsetHeight
      set('--m-thread-top', height)
      const change = height - room
      // The notice went while the reader is at the very start: there is nothing to scroll back by. The room stays until
      // they have scrolled past it.
      if (!change || view.scrollTop < -change) return
      opened = Math.min(opened, noticeHeight())
      const top = view.scrollTop
      write(height)
      view.scrollTop = top + change
    }
    set('--m-thread-top', element.offsetHeight)
    write(element.offsetHeight)
    view.addEventListener('scroll', update, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update)
    observer?.observe(element)
    return () => {
      view.removeEventListener('scroll', update)
      observer?.disconnect()
      thread.removeAttribute('data-notice-over')
      for (const name of ['--m-thread-top', '--m-thread-room', '--m-thread-over']) thread.style.removeProperty(name)
    }
  }, [bar, scroller])
}
