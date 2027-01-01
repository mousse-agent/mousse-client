// Where a channel's chat stands. At its end a chat follows new messages. Someone who scrolled up, or has messages selected,
// keeps what they look at where it is: rows that come, go or change their height above it do not move it.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { atEnd } from '../hooks/useFollowEnd'
import { keepInPlace, markScroll, type ScrollMark } from '../lib/keepInPlace'

/** What is on its way or not sent has a row too, but is no message of the channel. */
const LOCAL = 'local:'

type Row = { id: string; element: Element; top: number }
/** The rows from the first in view on, then those above it, nearest first. Placed by their words, or what they have in place of them: a name can come or go above those. */
function rowsFrom(box: HTMLElement, parentId?: string): { inView: Row[]; above: Row[] } {
  const all = [...box.querySelectorAll<HTMLElement>('[data-message-id]')].filter(({ dataset: { messageId } }) => messageId !== parentId && !messageId!.startsWith(LOCAL))
  const top = box.getBoundingClientRect().top
  const first = all.findIndex(row => row.getBoundingClientRect().bottom > top)
  const at = (row: HTMLElement): Row => {
    const element = row.querySelector('.mg-msg__text') ?? row.querySelector('.mg-msg__body > :nth-child(2)') ?? row
    return { id: row.dataset.messageId!, element, top: element.getBoundingClientRect().top }
  }
  return first < 0 ? { inView: [], above: [] } : { inView: all.slice(first).map(at), above: all.slice(0, first).reverse().map(at) }
}

/** `parentId`: the message its rows reply to, first among them. Older replies come in between, so it holds nothing in place. */
export function useKeptPlace(timeline: RefObject<HTMLElement>, parentId?: string) {
  /** The messages selected now, set at each drawing. Someone who selects reads, also at the end. */
  const selected = useRef<readonly string[]>([])
  // At the end, or never left it. `away`: not, so Go to latest shows.
  const pinned = useRef(true)
  const [away, setAway] = useState(false)
  const pin = useCallback((at: boolean) => {
    pinned.current = at
    setAway(!at)
  }, [])
  const scrolledTo = useRef(0)
  // Where what is looked at was, for the next drawing.
  const place = useRef<{ rows: Row[]; from: ScrollMark }>()
  const letGo = useRef<() => void>()
  useEffect(() => () => letGo.current?.(), [])

  const toEnd = useCallback(() => {
    const box = timeline.current
    if (!box) return
    letGo.current?.()
    box.scrollTop = box.scrollHeight
    scrolledTo.current = box.scrollTop
  }, [timeline])
  /**
   * Back to the end if the person did not leave it, after something changed its height. A taller view (the keyboard
   * closing) can bring the end into sight with no scroll to say so: that is the end too.
   */
  const land = useCallback(() => {
    const box = timeline.current
    if (!pinned.current && box && atEnd(box)) pin(true)
    if (pinned.current) toEnd()
    return pinned.current
  }, [timeline, toEnd, pin])
  /** To the newest messages, as after a send of one's own. */
  const goToEnd = useCallback(() => {
    pin(true)
    toEnd()
  }, [toEnd, pin])
  /** Shows a row. Whoever does not see the end with it does not follow the newest from there. */
  const goTo = useCallback((row: Element, block: ScrollLogicalPosition) => {
    const box = timeline.current
    if (!box) return
    letGo.current?.()
    row.scrollIntoView({ block })
    scrolledTo.current = box.scrollTop
    pin(atEnd(box))
  }, [timeline, pin])
  /** Someone at the end reads on from this row, when it is further up than fits. */
  const startAt = useCallback((row?: Element | null) => {
    if (row && pinned.current && row.getBoundingClientRect().top < timeline.current!.getBoundingClientRect().top) goTo(row, 'start')
  }, [timeline, goTo])
  const look = useCallback((box: HTMLElement) => {
    // Only a scroll upwards leaves the end. The chat's own scroll is told of late, when a notice may have made it shorter.
    if (atEnd(box)) pin(true)
    else if (box.scrollTop < scrolledTo.current) pin(false)
    scrolledTo.current = box.scrollTop
  }, [pin])
  useEffect(() => {
    const box = timeline.current
    if (!box) return
    const moved = () => look(box)
    box.addEventListener('scroll', moved, { passive: true })
    return () => box.removeEventListener('scroll', moved)
  }, [timeline, look])

  /** What is drawn is about to change: `keep` follows. */
  const hold = useCallback(() => {
    const box = timeline.current
    place.current = undefined
    if (!box) return
    look(box)
    if (pinned.current && !selected.current.length) return
    const { inView, above } = rowsFrom(box, parentId)
    if (inView.length) place.current = { rows: [...inView, ...above], from: markScroll(box) }
  }, [timeline, look, parentId])
  /** Puts what is looked at back where it was. Before the screen is drawn, so nobody sees it move. */
  const keep = useCallback(() => {
    const box = timeline.current, was = place.current
    place.current = undefined
    if (!box) return
    if (!was) return void land()
    letGo.current?.()
    const row = was.rows.find(({ element }) => element.isConnected)
    if (!row) {
      pin(true)
      return toEnd()
    }
    letGo.current = keepInPlace(box, row.element, row.top, row.element.closest('.mg-messages'), was.from)
    scrolledTo.current = box.scrollTop
    // Selected at the end, with new messages below it now: they no longer look at the end. Rows that got shorter can
    // bring the end into sight with no scroll: that is the end then.
    pin(atEnd(box))
  }, [timeline, land, toEnd, pin])
  /** The messages looked at by someone who does not follow the newest: the first one in view, and those selected. */
  const reading = useCallback((): readonly string[] => {
    const box = timeline.current
    if (!box) return selected.current
    look(box)
    const first = pinned.current ? undefined : rowsFrom(box, parentId).inView[0]?.id
    return [...(first === undefined ? [] : [first]), ...selected.current]
  }, [timeline, look, parentId])

  return { selected, land, goToEnd, goTo, startAt, hold, keep, reading, away }
}
