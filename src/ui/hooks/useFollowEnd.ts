// Following the end of a conversation. While the reader is at the end, the view stays there as the reply grows; once
// they move toward earlier messages, even a little, nothing moves them until they come back to the end or ask for the
// latest. What the reader does decides it (a finger dragging the conversation down, a wheel turned up, a paging key, a
// press on the scrollbar), never a scroll position alone: the view also moves when a turn is drawn at its real height
// for the first time, a picture loads or the browser keeps what is on screen in place, and none of those is the
// reader leaving. Like the desktop's follow mode (virtual/follow-mode.ts), without its 80px "near the end": a reader
// who scrolls up a little is left there.
//
// A new reply taller than the view is read from its top, as in other chat apps: once the reply no longer fits, the view
// stops following with its top just under the header and lets it grow below (replyTop). The reader is away from the end
// then, and Go to latest shows.
//
// While the reader selects words in the conversation nothing moves under their finger. What they missed is made up for
// once they let the words go.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { EndGlide, SENT_WAY, type Way } from '../lib/endGlide'
import { replyTop } from '../lib/replyTop'
import { keepTouch, PULLED_EVENT } from '../lib/touches'
import { FOLD_OPEN_EVENT } from '../components/FoldedText'
import { glidesIn } from '../components/GlideFold'

/** What a view scrolls beside its content, its last child. One with room to spare has no scroll height to tell it from. */
function spaceAround(view: HTMLElement, content: HTMLElement): number {
  if (view.scrollHeight > view.clientHeight) return view.scrollHeight - content.offsetHeight
  return content.getBoundingClientRect().top - view.getBoundingClientRect().top + view.scrollTop + (parseFloat(getComputedStyle(view).paddingBottom) || 0)
}

/** How close to the end (px) a view counts as at it: the rounding of a fractional scroll position, nothing more. */
export const END_SLACK = 2

/** How far a finger moves before it counts as a drag, as the overscroll stretch's. */
const SLOP = 8

const AWAY_KEYS = new Set(['PageUp', 'Home', 'ArrowUp'])

export function atEnd(element: HTMLElement): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= END_SLACK
}

/**
 * Whether a box inside `element`, under `target`, takes a move toward its start itself: a box that scrolls on its own
 * (an open group of work rows) and can still go that way, or keeps every scroll to itself.
 */
function innerTakes(target: EventTarget | null, element: HTMLElement): boolean {
  for (let node = target instanceof Element ? target : null; node && node !== element; node = node.parentElement) {
    if (!(node instanceof HTMLElement) || node.scrollHeight <= node.clientHeight + 1) continue
    const style = getComputedStyle(node)
    if (style.overflowY !== 'auto' && style.overflowY !== 'scroll') continue
    if (node.scrollTop > 0 || style.overscrollBehaviorY === 'contain' || style.overscrollBehaviorY === 'none') return true
  }
  return false
}

/**
 * Watches `element` for the reader moving it toward its start and calls `onLeave` then. `pulling()` says whether a
 * finger on it is moving that way now, so a scroll it makes is not taken for arriving at the end.
 */
export function watchLeaving(element: HTMLElement, onLeave: () => void): { pulling(): boolean; stop(): void } {
  // The finger: where it started across, and the highest it went (the conversation follows it down from there), and
  // what it touched.
  let finger: { x: number; top: number; y: number; target: EventTarget | null } | undefined
  let pulling = false
  // Content that fits has nothing to leave.
  const overflowing = () => element.scrollHeight > element.clientHeight
  const onTouchStart = (event: TouchEvent) => {
    const touch = event.touches[0]
    finger = event.touches.length === 1 && touch ? { x: touch.clientX, top: touch.clientY, y: touch.clientY, target: event.target } : undefined
    pulling = false
    if (finger) keepTouch(element, event, (later) => (later.type === 'touchmove' ? onTouchMove(later) : onTouchEnd(later)))
  }
  const onTouchMove = (event: TouchEvent) => {
    const touch = event.touches[0]
    if (!finger || !touch || event.touches.length !== 1) return
    pulling = touch.clientY > finger.y
    finger.y = touch.clientY
    finger.top = Math.min(finger.top, touch.clientY)
    // A finger moving down brings earlier messages into view; one moving sideways swipes a message or a row.
    const down = touch.clientY - finger.top
    if (down > SLOP && down > Math.abs(touch.clientX - finger.x) && overflowing() && !innerTakes(finger.target, element)) onLeave()
  }
  const onTouchEnd = (event: TouchEvent) => {
    if (event.touches.length > 0) return
    finger = undefined
    pulling = false
  }
  const onWheel = (event: WheelEvent) => {
    if (event.deltaY < 0 && !event.ctrlKey && !event.metaKey && overflowing() && !innerTakes(event.target, element)) onLeave()
  }
  // A press on the scrollbar, not on what it scrolls.
  const onPointerDown = (event: PointerEvent) => {
    if (event.target === element && event.offsetX >= element.clientWidth && overflowing()) onLeave()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || !AWAY_KEYS.has(event.key) || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    const focus = document.activeElement
    if (focus instanceof HTMLElement && (focus.isContentEditable || focus.matches('input, textarea, select'))) return
    if (focus && focus !== document.body && !element.contains(focus)) return
    if (overflowing()) onLeave()
  }
  const passive = { passive: true }
  element.addEventListener('touchstart', onTouchStart, passive)
  element.addEventListener('touchmove', onTouchMove, passive)
  element.addEventListener('touchend', onTouchEnd, passive)
  element.addEventListener('touchcancel', onTouchEnd, passive)
  element.addEventListener('wheel', onWheel, passive)
  element.addEventListener('pointerdown', onPointerDown, passive)
  document.addEventListener('keydown', onKeyDown)
  return {
    pulling: () => pulling,
    stop() {
      element.removeEventListener('touchstart', onTouchStart)
      element.removeEventListener('touchmove', onTouchMove)
      element.removeEventListener('touchend', onTouchEnd)
      element.removeEventListener('touchcancel', onTouchEnd)
      element.removeEventListener('wheel', onWheel)
      element.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    },
  }
}

export interface FollowEnd {
  /** Whether the view follows the end now. */
  following: RefObject<boolean>
  /** The reader is away from the end: Go to latest shows. */
  away: boolean
  /** Starts or stops following, as the reader asked (Go to latest, a quote opened). */
  setFollowing(on: boolean): void
  /** Follows the end and goes there at once: a smooth scroll would end short of an end that moves meanwhile. */
  toEnd(): void
  /** Puts a view that follows the end back on it, after something in it changed. */
  land(): void
  /** Follows the end of another conversation: its first rows set where new replies start, as on opening. */
  restart(): void
  /** What is drawn now takes the view to its end this way, not at once. */
  glide(way: Way): void
}

/** Words in `view` are selected. */
function selectsIn(view: HTMLElement): boolean {
  const selection = document.getSelection?.()
  return !!selection && !selection.isCollapsed && view.contains(selection.anchorNode)
}

/** The newest row of a conversation: its id, and its element when it is a reply to read from its top. */
export interface NewestRow {
  id: string
  reply?: Element | null
}

/**
 * Follows the end of `scroller`. The view lands on the end whenever `scroller` or `content` changes size while it
 * follows, and the caller lands it after each change it draws (`land`). With `newest`, a reply that comes while the view
 * follows is read from its top once it no longer fits: never the one that was there when the view opened or started
 * following again (Go to latest goes to the end). While `held` is true the reader's place is being put back: the end of
 * content still at its guessed heights can be there, and reaching it does not start following.
 */
export function useFollowEnd(scroller: RefObject<HTMLElement>, content: RefObject<HTMLElement>, newest?: () => NewestRow | undefined, held?: RefObject<boolean>): FollowEnd {
  const following = useRef(true)
  const [away, setAway] = useState(false)
  const newestRef = useRef(newest)
  newestRef.current = newest
  // The newest row when the view last started following, or the reply it last stopped on: not one to stop on again.
  // Undefined until the view first has rows (a thread whose history is on its way); null when the reader went to the end
  // of an empty conversation (a send), so every reply after is new.
  const passed = useRef<string | null>()
  // Something at the end was unfolded while the view followed it, and the reader has not chosen a place since.
  const unfolded = useRef(false)
  /** Where the end was when the view last landed on it. */
  const landed = useRef(0)
  /** `spaceAround` the content, read while no fold moves it. */
  const around = useRef<number>()
  const glider = useRef<EndGlide>()
  glider.current ??= new EndGlide()
  /** The view would have moved, but the reader was selecting words in it. */
  const missed = useRef(false)
  /** They went to the end themselves with the words still selected: those hold nothing any more. */
  const letGo = useRef(false)
  const setFollowing = useCallback((on: boolean) => {
    following.current = on
    unfolded.current = false
    if (on) passed.current = newestRef.current?.()?.id
    setAway(!on)
  }, [])
  const land = useCallback(() => {
    const element = scroller.current
    if (!element || !following.current) return
    if (!letGo.current && selectsIn(element)) return void (missed.current = true)
    missed.current = false
    const inner = content.current
    const gliding = glider.current!
    gliding.hold(false)
    const folds = glidesIn(element)
    // Only the rows glide, not what stands under them (the messages that wait).
    const rows = inner && !folds ? inner.querySelector<HTMLElement>(':scope > .m-tl') ?? inner : undefined
    const { below } = gliding
    // What glides makes the view's scroll height longer than it ends: the end is where the content's own height puts
    // it, so a reply that grows meanwhile does not throw the view there and back.
    const end = inner && around.current !== undefined && (folds || below > 0) ? Math.max(0, inner.offsetHeight + around.current - element.clientHeight) : undefined
    const from = landed.current
    const row = newestRef.current?.()
    if (row && passed.current === undefined) passed.current = row.id
    if (row?.reply && row.id !== passed.current) {
      const top = replyTop(element, row.reply, END_SLACK, end === undefined ? undefined : { end, below })
      if (top !== undefined) {
        passed.current = row.id
        element.scrollTop = top
        setFollowing(false)
        if (rows) gliding.moved(rows, element, element.scrollTop - from)
        return
      }
    }
    if (end !== undefined) element.scrollTop = end
    else {
      if (inner) around.current = spaceAround(element, inner)
      element.scrollTop = element.scrollHeight
    }
    landed.current = element.scrollTop
    if (rows) gliding.moved(rows, element, landed.current - from)
  }, [scroller, content, setFollowing])
  const glide = useCallback((way: Way) => glider.current!.ask(way), [])
  const toEnd = useCallback(() => {
    setFollowing(true)
    if (passed.current === undefined) passed.current = null
    letGo.current = true
    // At once: where the view was does not count.
    landed.current = Infinity
    land()
  }, [setFollowing, land])
  const restart = useCallback(() => {
    following.current = true
    passed.current = undefined
    setAway(false)
  }, [])

  useEffect(() => {
    const element = scroller.current
    if (!element) return undefined
    const watch = watchLeaving(element, () => { if (following.current) setFollowing(false) })
    // Back at the end, the view follows it again: only when the view moved down to it. A view made taller (the keyboard
    // closing) is pulled back to the end too, which is not the reader coming back; nor is a finger still pulling away.
    let last = element.scrollTop
    const onScroll = () => {
      const down = element.scrollTop > last
      last = element.scrollTop
      if (!following.current && down && atEnd(element) && !watch.pulling() && !held?.current) {
        setFollowing(true)
        landed.current = element.scrollTop
      }
    }
    element.addEventListener('scroll', onScroll, { passive: true })
    // A long message opened with Show more grows from where the reader is: they read on from there, not from the end.
    // Folded again, the end can be back where they are: the view follows it again.
    const onFoldOpen = () => {
      if (!following.current) return
      setFollowing(false)
      unfolded.current = true
    }
    element.addEventListener(FOLD_OPEN_EVENT, onFoldOpen)
    // A finger on an applet moves the view too, when the applet doesn't take the drag itself: only a view it moved away
    // from the end counts, not an end that grew meanwhile.
    const onPulled = () => { if (following.current && !atEnd(element) && element.scrollTop < landed.current) setFollowing(false) }
    element.addEventListener(PULLED_EVENT, onPulled)
    const onSelection = () => {
      letGo.current = false
      const held = selectsIn(element)
      glider.current!.hold(held)
      if (held || !missed.current) return
      glider.current!.ask(SENT_WAY)
      land()
    }
    document.addEventListener('selectionchange', onSelection)
    // The view shrinks (the composer grows, the keyboard opens) or the conversation grows after it is drawn (a turn
    // drawn at its real height, a picture, a card opening): a view that follows the end stays on it.
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver((changes) => {
      // Only what is in it folds: a view made taller (the keyboard closing) is not the reader coming back.
      if (unfolded.current && atEnd(element) && changes.some((change) => change.target !== element)) setFollowing(true)
      land()
    })
    observer?.observe(element)
    if (content.current) observer?.observe(content.current)
    return () => {
      watch.stop()
      element.removeEventListener('scroll', onScroll)
      element.removeEventListener(FOLD_OPEN_EVENT, onFoldOpen)
      element.removeEventListener(PULLED_EVENT, onPulled)
      document.removeEventListener('selectionchange', onSelection)
      observer?.disconnect()
    }
  }, [scroller, content, land, setFollowing, held])

  return { following, away, setFollowing, toEnd, land, restart, glide }
}
