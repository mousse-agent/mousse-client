// A very long chat message folded to a short preview, with Show more / Show less in place: a pasted log, a bot's
// long reply. An agent's replies in a thread always show in full, as on the computer.
// The whole message stays drawn under the fold (Find in chat, Select text, screen readers and Copy still reach all of
// it); only its height is cut. A short line at its end, such as the question under a pasted log, still shows under the
// fold. A message is folded only when it runs well past the preview, measured in its own lines, so large text folds
// at the same number of lines and a short message is never cut.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { ChevronDown, ChevronUp } from './icons'

/** How a kind of message folds: the preview's height in lines, and how much taller than it a message must be to fold. */
export interface FoldShape {
  lines: number
  /** A message folds once it is at least this many times the preview's height. */
  over: number
}

/** Your own messages (a pasted log): a short preview, as the thread's long prompts always had. */
export const PERSON_FOLD: FoldShape = { lines: 8, over: 2 }
/** A bot's replies: a longer preview, and only a reply of several screens folds. */
export const REPLY_FOLD: FoldShape = { lines: 14, over: 2.5 }

/** The event a fold sends up from its Show more: a view that follows the end lets go, so the message is read from where it was. */
export const FOLD_OPEN_EVENT = 'mousse-fold-open'
/** The event words in a message send up when they must show (a quote of them was tapped): the fold around them opens. */
export const FOLD_REVEAL_EVENT = 'mousse-fold-reveal'

/**
 * A picture in Markdown or HTML. A last part with one is not shown again under the fold: a long reply draws its last
 * blocks only once it is opened, and the copy must not load a picture before then.
 */
const PICTURE = /!\[|<img\b/i

/** A line of indented code. */
const INDENTED = /^(?: {4}|\t)/

/** The most characters of a message's last part kept under the fold. */
const TAIL_MAX = 280

/**
 * The short last part of a long message that stays in view under the fold: its last paragraph, or a question on its
 * last line (a question typed under a pasted log), when it is short and outside code. Undefined when there is none.
 */
export function foldTail(text: string): string | undefined {
  const trimmed = text.replace(/\r\n?/g, '\n').trimEnd()
  if (trimmed.length < 2 * TAIL_MAX) return undefined
  const tail = lastPart(trimmed)
  return tail && !PICTURE.test(tail) ? tail : undefined
}

/** The last paragraph or question line of `trimmed`, when it is short and outside code. */
function lastPart(trimmed: string): string | undefined {
  const fences = (part: string) => (part.match(/^ {0,3}(?:```|~~~)/gm) ?? []).length
  // The last blank line, found in one pass however many the text has.
  let paragraphBreak: RegExpExecArray | undefined
  for (const found of trimmed.matchAll(/\n[ \t]*\n/g)) paragraphBreak = found
  if (paragraphBreak?.index !== undefined) {
    const head = trimmed.slice(0, paragraphBreak.index)
    const raw = trimmed.slice(paragraphBreak.index + paragraphBreak[0].length)
    const last = raw.trim()
    if (last && last.length <= TAIL_MAX && last.split('\n').length <= 3 && fences(head) % 2 === 0 && fences(last) === 0 && !INDENTED.test(raw)) return last
  }
  const lineBreak = trimmed.lastIndexOf('\n')
  const raw = trimmed.slice(lineBreak + 1)
  const line = raw.trim()
  if (lineBreak > 0 && line.length <= TAIL_MAX && /[?？]$/u.test(line) && !INDENTED.test(raw) && fences(trimmed.slice(0, lineBreak)) % 2 === 0) return line
  return undefined
}

/** The nearest box that scrolls up and down around `element`. */
function scrollerOf(element: Element): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY
    if (overflow === 'auto' || overflow === 'scroll') return node
  }
  return null
}

/** The height of one line of `element`'s text, in px. */
function lineHeight(element: Element): number {
  const style = getComputedStyle(element)
  const line = Number.parseFloat(style.lineHeight)
  if (Number.isFinite(line) && line > 0) return line
  const size = Number.parseFloat(style.fontSize)
  return (Number.isFinite(size) && size > 0 ? size : 16) * 1.5
}

export interface FoldedTextProps {
  /** The message's words: its last part may stay in view under the fold. */
  text: string
  shape: FoldShape
  children: ReactNode
  /** Draws the last part kept under the fold, as the message draws its words. */
  renderTail?(text: string): ReactNode
  /** Open it, and keep it open: a Find match in it, or its words being picked. */
  reveal?: boolean
  /** The newest reply: never folded, and it stays open once a newer one comes. */
  newest?: boolean
  /** Classes of the button, which sits under the words. */
  toggleClassName?: string
}

export function FoldedText({ text, shape, children, renderTail, reveal, newest, toggleClassName = '' }: FoldedTextProps) {
  const id = useId()
  const outer = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  // The newest reply is left open: folding it once a newer one comes would pull it away under the reader.
  const [open, setOpen] = useState(Boolean(newest || reveal))
  if ((newest || reveal) && !open) setOpen(true)
  const [preview, setPreview] = useState<number>()
  // Where the button was on screen when Show less was tapped: it is kept there as the words above it fold.
  const keep = useRef<number>()

  useLayoutEffect(() => {
    const content = inner.current
    if (!content || newest) return undefined
    const measure = () => {
      const line = lineHeight(content.firstElementChild ?? content)
      const height = Math.round(line * shape.lines)
      setPreview(content.scrollHeight >= height * shape.over ? height : undefined)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(content)
    return () => observer.disconnect()
  }, [text, newest, shape])

  const folded = preview !== undefined && !open && !newest
  useLayoutEffect(() => {
    const at = keep.current
    keep.current = undefined
    const button = toggle.current
    if (at === undefined || !button) return
    const scroller = scrollerOf(button)
    if (!scroller) return
    const moved = button.getBoundingClientRect().top - at
    if (Math.abs(moved) >= 1) scroller.scrollTop += moved
  }, [folded])

  const onToggle = useCallback(() => {
    const button = toggle.current
    if (open) {
      if (button) keep.current = button.getBoundingClientRect().top
      setOpen(false)
    } else {
      button?.dispatchEvent(new CustomEvent(FOLD_OPEN_EVENT, { bubbles: true }))
      setOpen(true)
    }
  }, [open])

  useEffect(() => {
    const element = outer.current
    // Open by the time the event returns, so what sent it can go to the words.
    const show = () => flushSync(() => setOpen(true))
    element?.addEventListener(FOLD_REVEAL_EVENT, show)
    return () => element?.removeEventListener(FOLD_REVEAL_EVENT, show)
  }, [])

  // Tab can reach a link or button under the fold, which the clip hides: the fold opens so the focus is never out of
  // sight. A tap on a link in the preview, which shows, leaves it folded.
  const onFocus = useCallback((event: FocusEvent<HTMLDivElement>) => {
    if (!folded || !(event.target instanceof Element)) return
    const fold = event.currentTarget.getBoundingClientRect()
    if (event.target.getBoundingClientRect().bottom <= fold.bottom) return
    // As Show more does: a view that follows the end lets go, so the focus stays in sight.
    event.currentTarget.dispatchEvent(new CustomEvent(FOLD_OPEN_EVENT, { bubbles: true }))
    setOpen(true)
  }, [folded])

  const tail = folded && renderTail ? foldTail(text) : undefined
  const markTail = useCallback((element: HTMLDivElement | null) => {
    // A copy of words the fold already holds: not read twice, and not reached by Tab.
    if (element) element.inert = true
  }, [])
  return (
    <>
      <div
        ref={outer}
        id={id}
        className={`m-fold${folded ? ' m-fold--folded' : ''}`}
        style={folded ? { maxHeight: preview } : undefined}
        data-folded={folded || undefined}
        onFocus={onFocus}
      >
        <div ref={inner} className="m-fold__inner">{children}</div>
      </div>
      {tail && (
        <div ref={markTail} className="m-fold__tail" aria-hidden="true" data-testid="fold-tail">
          {renderTail!(tail)}
        </div>
      )}
      {preview !== undefined && !newest && (
        <button
          ref={toggle}
          type="button"
          className={`m-fold__toggle ${toggleClassName}`.trim()}
          aria-expanded={!folded}
          aria-controls={id}
          onClick={onToggle}
        >
          {folded ? <ChevronDown size={14} aria-hidden /> : <ChevronUp size={14} aria-hidden />}
          {folded ? 'Show more' : 'Show less'}
        </button>
      )}
    </>
  )
}
