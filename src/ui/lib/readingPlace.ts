// Where the reader is in a thread: the message at the top of the view, and where its row is on screen.
import { useLayoutEffect, useRef, type MutableRefObject, type RefObject } from 'react'
import { atEnd } from '../hooks/useFollowEnd'
import { markScroll, type ScrollMark } from './keepInPlace'

/** The first of `rows` that reaches below `top` (the top of the view), where it is on screen, and the view's position then. */
export function firstRow(scroller: HTMLElement, rows: Iterable<Element>, top = scroller.getBoundingClientRect().top): { row: Element; at: number; from: ScrollMark } | undefined {
  for (const row of rows) {
    const box = row.getBoundingClientRect()
    if (box.bottom > top) return { row, at: box.top, from: markScroll(scroller) }
  }
  return undefined
}

/**
 * The first message the reader sees, and where its row is on screen. Its turn is found by the turns' own boxes: a turn
 * not drawn yet (content-visibility) would be laid out to answer for its rows, and they hang out of its guessed height.
 */
export function topRow(scroller: HTMLElement): { id: string; at: number; from: ScrollMark } | undefined {
  const top = scroller.getBoundingClientRect().top
  for (const turn of Array.from(scroller.querySelectorAll('.m-tl-turn'))) {
    if (turn.getBoundingClientRect().bottom <= top) continue
    const first = firstRow(scroller, Array.from(turn.querySelectorAll('[data-item-id]')), top)
    if (first) return { id: first.row.getAttribute('data-item-id')!, at: first.at, from: first.from }
  }
  return undefined
}

/** A message's row in `scroller` now: a page can move it into another turn, drawn anew. */
export const rowOf = (scroller: HTMLElement, id: string) => scroller.querySelector(`[data-item-id="${CSS.escape(id)}"]`)

/** Kept by the screen, so a view of the thread that takes another's place (the live one, the saved copy's) goes on there. */
export interface ReadingPlace {
  threadId: string
  id: string
  at: number
}

/**
 * Notes the reader's place as this view goes away, while its rows are still there; none when it follows the end. While
 * `settling` says the place before is still being put back, that one stays.
 */
export function useKeptPlace(place: MutableRefObject<ReadingPlace | undefined> | undefined, scroller: RefObject<HTMLElement>, threadId: string, following: RefObject<boolean>, settling?: () => boolean): void {
  const latest = useRef({ threadId, settling })
  latest.current = { threadId, settling }
  useLayoutEffect(() => () => {
    const element = scroller.current
    const { threadId, settling } = latest.current
    if (!place || !element || settling?.()) return
    const top = following.current || atEnd(element) ? undefined : topRow(element)
    place.current = top && { threadId, id: top.id, at: top.at }
  }, [place, scroller, following])
}
