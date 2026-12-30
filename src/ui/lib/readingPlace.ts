// Where the reader is in a thread: the message at the top of the view, and where its row is on screen.
import { Component, createContext, useCallback, useLayoutEffect, useRef, type MutableRefObject, type RefObject } from 'react'
import { atEnd } from '../hooks/useFollowEnd'
import { keepInPlace, markScroll, type ScrollMark } from './keepInPlace'
import { scrollerOf } from './scrollerOf'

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

/**
 * Keeps the message the reader sees where it is when what `content` draws above it changes (`front` says what that is),
 * while `on`. Its place is read right before the change is drawn, so nothing moves in between. It is the message they
 * see, not one further up: a turn between the two that is drawn at its real height would move what they read.
 */
export class KeepReading extends Component<{ front: string; on: boolean; content: RefObject<HTMLElement>; letGo: MutableRefObject<(() => void) | undefined> }> {
  getSnapshotBeforeUpdate(before: KeepReading['props']): { scroller: HTMLElement; id: string; at: number } | null {
    const scroller = this.props.on && before.front !== this.props.front ? scrollerOf(this.props.content.current) : null
    const seen = scroller && topRow(scroller)
    return seen ? { scroller, id: seen.id, at: seen.at } : null
  }
  componentDidUpdate(_props: unknown, _state: unknown, seen: ReturnType<KeepReading['getSnapshotBeforeUpdate']>): void {
    const row = seen && rowOf(seen.scroller, seen.id)
    if (!row) return
    this.props.letGo.current?.()
    this.props.letGo.current = keepInPlace(seen.scroller, row, seen.at, this.props.content.current)
  }
  componentWillUnmount(): void { this.props.letGo.current?.() }
  render() { return null }
}

/**
 * Before `box` changes height: what puts the words below it back where they were, once it has. Undefined when the reader
 * has more of the view above it: those words stay by themselves, and the ones below move.
 */
export function wordsBelow(box: Element): (() => void) | undefined {
  const scroller = scrollerOf(box as HTMLElement)
  if (!scroller) return undefined
  const view = scroller.getBoundingClientRect()
  const { top, bottom } = box.getBoundingClientRect()
  if (top - view.top >= view.bottom - bottom) return undefined
  let last: Element | null = box
  while (last && last !== scroller && !last.nextElementSibling) last = last.parentElement
  const next = last === scroller ? undefined : last?.nextElementSibling
  if (!next) return undefined
  return staysAt(next)
}

/** Before a change around or in `box`: what puts it back where it was on screen, once the change is drawn. */
export function staysAt(box: Element): () => void {
  const scroller = scrollerOf(box as HTMLElement)
  const at = box.getBoundingClientRect().top
  return () => { if (scroller) keepInPlace(scroller, box, at, null)() }
}

/** How long a conversation being opened waits for the heights it does not know yet, at most. */
export const OPENING_MS = 250

/**
 * Asks a conversation being opened to wait for the height of `box`, when it is in the first view, at the end. Returns
 * what says the height is known; undefined when the conversation shows already, or `box` is further up.
 */
export type WaitFor = (box: Element) => (() => void) | undefined
export const OpeningContext = createContext<WaitFor>(() => undefined)

/** Opens `content` once the heights asked for are known, so its words do not move right after they show. */
export function useOpening(content: RefObject<HTMLElement>): WaitFor {
  const waits = useRef<Set<Element> | undefined>(new Set())
  const show = useCallback(() => {
    waits.current = undefined
    content.current?.style.removeProperty('opacity')
  }, [content])
  // What is drawn in it asks first: its effects run before this one.
  useLayoutEffect(() => {
    if (!waits.current?.size) return show()
    content.current?.style.setProperty('opacity', '0')
    const timer = setTimeout(show, OPENING_MS)
    return () => {
      clearTimeout(timer)
      // The rows can go while the content stays: a chat cleared as it opens.
      content.current?.style.removeProperty('opacity')
    }
  }, [content, show])
  return useCallback((box) => {
    const scroller = scrollerOf(box as HTMLElement)
    if (!waits.current || !scroller) return undefined
    const end = scroller.getBoundingClientRect().top + scroller.scrollHeight - scroller.scrollTop
    if (end - box.getBoundingClientRect().bottom > scroller.clientHeight) return undefined
    waits.current.add(box)
    return () => {
      if (waits.current?.delete(box) && !waits.current.size) show()
    }
  }, [show])
}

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
