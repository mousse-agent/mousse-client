// The words of one reply. While they arrive they are written out at an even pace (replyWriting.ts): each step asks for
// the next piece of text once the one before is on screen, so a piece is never asked for that a newer one takes over,
// however slow the phone. A step draws this and its Markdown, never the turn around it.
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { prefersReducedMotion } from '../lib/transitions'
import { Markdown } from './Markdown'
import { ReplyWriter } from './replyWriting'
import { WORD_FADE_MS } from './wordFades'

/** What a thread's timeline knows of its replies, for the one being written. */
export interface ReplyPlace {
  /** What the thread holds now was there before the reader saw it: it opens, or caught up after it was out of touch. */
  stands: boolean
  /** What shows of the reply written last, for when it is drawn anew on the way (its saved copy takes its place). */
  written: string
}
export const ReplyPlaceContext = createContext<{ readonly current: ReplyPlace } | undefined>(undefined)

/** Tells the view that follows the end that the words drawn now go at `speed` characters a second: it rises with them. */
export const RiseContext = createContext<((speed: number) => void) | undefined>(undefined)

/** Nothing comes after `element` in the timeline: what grows there moves only what is above it. */
function isLast(element: Element): boolean {
  for (let node: Element | null = element; node && !node.classList.contains('m-tl'); node = node.parentElement) {
    for (let next = node.nextElementSibling; next; next = next.nextElementSibling) if (!next.hasAttribute('data-waits')) return false
  }
  return true
}

/** Whether a reply is written out. Without a worker each step would be read on the page's own thread. */
const paces = () => typeof Worker !== 'undefined' && !prefersReducedMotion()

export const ReplyText = memo(function ReplyText({ text, part, arriving, cut, shorten, onWriting }: {
  text: string
  /** Which of the message's texts it is. */
  part: number
  /** More of it may come. */
  arriving: boolean
  /** The reply was stopped or failed: nothing is left to write out. */
  cut: boolean
  shorten: boolean
  /** Told when the writing starts and ends: it ends a moment after the reply. */
  onWriting?(writing: boolean): void
}) {
  const place = useContext(ReplyPlaceContext)
  const rise = useContext(RiseContext)
  const box = useRef<HTMLDivElement>(null)
  // What shows of a text being written; undefined when all of it does.
  const [shown, setShown] = useState<{ writer: ReplyWriter; length: number; stood: boolean } | undefined>(() => {
    if (!arriving || !paces()) return undefined
    const { stands = false, written = '' } = place?.current ?? {}
    const seen = stands || cut || document.hidden ? text.length : written && text.startsWith(written) ? written.length : undefined
    const writer = new ReplyWriter(text, performance.now(), seen)
    return { writer, length: writer.shown, stood: writer.stood }
  })
  const source = shown ? text.slice(0, shown.length) : text
  const state = useRef({ writer: shown?.writer, source, drawn: '', arriving, timer: 0, stepped: 0, returned: false }).current
  state.source = source
  state.arriving = arriving

  const show = useCallback(() => {
    const { writer } = state
    if (writer) setShown((now) => (now?.writer === writer && now.length === writer.shown ? now : { writer, length: writer.shown, stood: writer.stood }))
  }, [state])

  /** Takes the next step in `wait` ms, unless the last one is still on its way to the screen: then once it is there. */
  const go = useCallback((wait: number) => {
    window.clearTimeout(state.timer)
    state.timer = 0
    const { writer } = state
    if (!writer || state.drawn !== state.source) return
    state.timer = window.setTimeout(() => {
      state.timer = 0
      const now = performance.now()
      const before = writer.shown
      const next = writer.step(now)
      if (writer.shown !== before) {
        state.stepped = now
        show()
      } else if (next !== undefined) go(next)
      else if (!state.arriving) {
        // All of it shows. Its last words finish fading in.
        const rest = state.stepped + WORD_FADE_MS - now
        if (rest > 0) return go(rest)
        state.writer = undefined
        setShown(undefined)
      }
    }, Math.max(0, wait))
  }, [state, show])
  const soon = useCallback(() => go(state.stepped + (state.writer?.pause ?? 0) - performance.now()), [go, state])

  useLayoutEffect(() => {
    const now = performance.now()
    if (!state.writer) {
      if (!arriving || !paces()) return
      // It goes on after all: what shows of it stands.
      state.writer = new ReplyWriter(text, now, text.length)
    }
    const stands = cut || document.hidden || state.returned || !!place?.current.stands
    state.writer.take(text, arriving, stands, now)
    state.returned = false
    show()
    soon()
  }, [text, arriving, cut, place, state, show, soon])

  // Nobody sees words being written while the app is away. What came by the time it is back stands.
  const writing = !!shown
  useEffect(() => {
    if (!writing) return
    const onVisibility = () => {
      state.returned = true
      state.writer?.stand()
      show()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [writing, state, show])
  useLayoutEffect(() => onWriting?.(writing), [onWriting, writing])
  useLayoutEffect(() => {
    if (writing && place) place.current.written = source
  }, [writing, place, source])
  useEffect(() => () => window.clearTimeout(state.timer), [state])

  const onDrawn = useCallback((drawn: string) => {
    state.drawn = drawn
    const { writer } = state
    if (!writer || drawn !== state.source) return
    if (!writer.stood && box.current && isLast(box.current)) rise?.(writer.speed)
    soon()
  }, [state, rise, soon])

  return (
    <div ref={box} className="m-tl-assistant__text" data-words={part}>
      <Markdown text={source} streaming={arriving || writing} words={writing} still={shown?.stood} shorten={shorten} onDrawn={onDrawn} />
    </div>
  )
})
