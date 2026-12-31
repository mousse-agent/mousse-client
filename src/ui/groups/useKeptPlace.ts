// What a channel's chat draws of its messages, and where. At its end a chat follows new messages. Someone who scrolled up,
// or has messages selected, keeps what they look at where it is: rows that come or go above it do not move it, and a list
// without it (the newest messages alone, while a gap to them is closed or for good) waits. It is drawn once it has that
// message, once they reach the end, or once the computer no longer has the message. Two runs with a gap between them are
// never drawn as one.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { atEnd } from '../hooks/useFollowEnd'
import { keepInPlace, markScroll, type ScrollMark } from '../lib/keepInPlace'
import type { Message } from './contract'
import { standing, type Given } from './history'

/** What is on its way or not sent has a row too, but is no message of the channel. */
const LOCAL = 'local:'

type Row = { id: string; element: Element; top: number }
/** The rows from the first in view on, then those above it, nearest first. Placed by their words: a name can come or go above those. */
function rowsFrom(box: HTMLElement): { inView: Row[]; above: Row[] } {
  const all = [...box.querySelectorAll<HTMLElement>('[data-message-id]')].filter(row => !row.dataset.messageId!.startsWith(LOCAL))
  const top = box.getBoundingClientRect().top
  const first = all.findIndex(row => row.getBoundingClientRect().bottom > top)
  const at = (row: HTMLElement): Row => {
    const element = row.querySelector('.mg-msg__text') ?? row
    return { id: row.dataset.messageId!, element, top: element.getBoundingClientRect().top }
  }
  return first < 0 ? { inView: [], above: [] } : { inView: all.slice(first).map(at), above: all.slice(0, first).reverse().map(at) }
}

export function useKeptPlace(timeline: RefObject<HTMLElement>, initial: () => Message[] | undefined) {
  const [drawn, setDrawn] = useState(initial)
  // The chat's messages by all its reads, at once: a read that answers before the screen draws joins to them.
  const list = useRef(drawn)
  // Of what is drawn, the messages the computer still has.
  const still = useRef(drawn)
  // The list waits for the person to let go of what is drawn.
  const waiting = useRef(false)
  const [waits, setWaits] = useState(false)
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
  /** Back to the end if the person did not leave it, after something changed its height. */
  const land = useCallback(() => {
    if (pinned.current) toEnd()
    return pinned.current
  }, [toEnd])
  const look = useCallback((box: HTMLElement) => {
    // Only a scroll upwards leaves the end. The chat's own scroll is told of late, when a notice may have made it shorter.
    if (atEnd(box)) pin(true)
    else if (box.scrollTop < scrolledTo.current) pin(false)
    scrolledTo.current = box.scrollTop
  }, [pin])

  const draw = useCallback(() => {
    const box = timeline.current, next = list.current
    place.current = undefined
    let kept: Message[] | undefined
    if (box && next) {
      look(box)
      if (!pinned.current || selected.current.length) {
        const { inView, above } = rowsFrom(box)
        const stands = new Set(still.current?.map(m => m.messageId)), has = new Set(next.map(m => m.messageId))
        const looked = [inView.find(row => stands.has(row.id))?.id, ...selected.current.filter(id => stands.has(id))]
        if (looked.some(id => id && !has.has(id))) kept = still.current
        if (inView.length) place.current = { rows: [...inView, ...above], from: markScroll(box) }
      }
    }
    waiting.current = !!kept
    setWaits(waiting.current)
    still.current = kept ?? next
    setDrawn(still.current)
  }, [timeline, look])

  /** What is drawn is about to change its height, not its messages (reactions come or go under them): `keep` follows. */
  const hold = useCallback(() => {
    const box = timeline.current
    if (!box) return
    look(box)
    if (pinned.current && !selected.current.length) return
    const { inView, above } = rowsFrom(box)
    if (inView.length) place.current = { rows: [...inView, ...above], from: markScroll(box) }
  }, [timeline, look])

  /** The chat's messages from now on; undefined when nothing of them may show. */
  const show = useCallback((next: Message[] | undefined) => {
    list.current = next
    draw()
  }, [draw])
  /** What the computer gave says some messages are gone: they are not kept for anyone. */
  const accept = useCallback((given: Given) => {
    still.current = still.current && standing(still.current, given)
    if (waiting.current) draw()
  }, [draw])
  /** To the newest messages, as after a send of one's own. */
  const goToEnd = useCallback(() => {
    pin(true)
    if (waiting.current) draw()
    toEnd()
  }, [pin, draw, toEnd])
  /** The person selected something or let go of it. */
  const settle = useCallback(() => { if (waiting.current) draw() }, [draw])

  useEffect(() => {
    const box = timeline.current
    if (!box) return
    const moved = () => {
      look(box)
      if (waiting.current) draw()
    }
    box.addEventListener('scroll', moved, { passive: true })
    return () => box.removeEventListener('scroll', moved)
  }, [timeline, look, draw])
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
    // Selected at the end, with new messages below it now: they no longer look at the end.
    if (!atEnd(box)) pin(false)
  }, [timeline, land, toEnd, pin])
  useLayoutEffect(keep, [drawn, keep])
  /** Rows that wait, now shorter than the view or in a taller one, can be at their end with no scroll left to say so. */
  const recheck = useCallback(() => {
    const box = timeline.current
    if (box && waiting.current && !selected.current.length && atEnd(box)) draw()
  }, [timeline, draw])
  // After every drawing: a notice or an unsent message beside the rows counts too.
  useLayoutEffect(recheck)
  useEffect(() => {
    const box = timeline.current
    if (!waits || !box || typeof ResizeObserver === 'undefined') return
    const resized = new ResizeObserver(recheck)
    for (const element of [box, box.querySelector('.mg-messages')]) if (element) resized.observe(element)
    return () => resized.disconnect()
  }, [waits, drawn, timeline, recheck])

  // A taller view (the keyboard closing) or shorter rows can bring the end into sight with no scroll to say so.
  const rows = !!drawn
  useEffect(() => {
    const box = timeline.current
    if (!box || typeof ResizeObserver === 'undefined') return
    const resized = new ResizeObserver(() => { if (!pinned.current && atEnd(box)) pin(true) })
    for (const element of [box, box.querySelector('.mg-messages')]) if (element) resized.observe(element)
    return () => resized.disconnect()
  }, [rows, timeline, pin])

  return { messages: drawn, list, selected, show, accept, land, goToEnd, settle, hold, keep, away }
}
