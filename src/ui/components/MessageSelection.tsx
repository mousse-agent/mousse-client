// Message selection, as the mobile app's (ChatMessageActions MessageSelection and MessageSelectionBar): a long press
// selects a message and taps add or remove more; a bar over the top then offers Reply and Select text (one message),
// Copy and Share (the selected messages, oldest first). A swipe to the right replies to a message. Select text opens
// one message's words for picking with the phone's own handles, and the Reply button beside the selection quotes them.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type RefCallback } from 'react'
import { createPortal } from 'react-dom'
import { Copy, Reply, SelectMessage, Share, TextSelect, X } from './icons'
import { COMPOSER_QUOTE_EVENT } from '../lib/composerQuotes'
import { announce, joinMessages, shareText } from '../lib/messageShare'
import { copyText } from '../timeline/actions'
import '../theme/selection.css'

/** How long (ms) a finger rests on a message before it is selected. */
export const LONG_PRESS_MS = 450
/** How far (px) a finger may move before a press is a scroll instead. */
const PRESS_SLOP = 10
/** How far (px) to the right a message is pulled before letting go replies to it. */
export const SWIPE_REPLY_DISTANCE = 64
const SWIPE_MAX = 96

export interface MessageSelection {
  /** Selected message ids. */
  ids: ReadonlySet<string>
  /** True while any message is selected: taps then select. */
  selecting: boolean
  /** The message whose words are open for picking (Select text). */
  textOf?: string
  toggle(id: string): void
  clear(): void
  pickText(id: string): void
  endText(): void
}

/** The selection of one conversation. It starts over when `resetKey` changes (another thread or bot). */
export function useMessageSelection(resetKey?: string): MessageSelection {
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set())
  const [textOf, setTextOf] = useState<string>()
  useEffect(() => {
    setIds(new Set())
    setTextOf(undefined)
  }, [resetKey])
  const toggle = useCallback((id: string) => {
    setTextOf(undefined)
    setIds((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }, [])
  const clear = useCallback(() => setIds(new Set()), [])
  const pickText = useCallback((id: string) => {
    setIds(new Set())
    setTextOf(id)
  }, [])
  const endText = useCallback(() => setTextOf(undefined), [])
  const selecting = ids.size > 0
  // Escape leaves the selection, then Select text; a quote taken from the picked words ends Select text.
  useEffect(() => {
    if (!selecting && !textOf) return undefined
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (selecting) clear()
      else endText()
    }
    const onQuote = () => setTextOf(undefined)
    window.addEventListener('keydown', onKey)
    window.addEventListener(COMPOSER_QUOTE_EVENT, onQuote)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener(COMPOSER_QUOTE_EVENT, onQuote)
    }
  }, [selecting, textOf, clear, endText])
  return useMemo(() => ({ ids, selecting, textOf, toggle, clear, pickText, endText }), [ids, selecting, textOf, toggle, clear, pickText, endText])
}

interface RowContext {
  selection: MessageSelection
  /** Replies to a whole message (the swipe). Missing where replying is not possible. */
  reply?: (id: string) => void
}

export const MessageSelectionContext = createContext<RowContext | null>(null)

/** True when something between `target` and `row` scrolls sideways (a code block, a table): its swipe is its own. */
function scrollsSideways(target: EventTarget | null, row: HTMLElement): boolean {
  for (let node = target instanceof Element ? target : null; node && node !== row; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth + 1) {
      const overflow = getComputedStyle(node).overflowX
      if (overflow === 'auto' || overflow === 'scroll') return true
    }
  }
  return false
}

export interface MessageRowProps {
  ref: RefCallback<HTMLElement>
  className: string
  style?: CSSProperties
  'aria-selected'?: boolean
}

/**
 * Makes a message row selectable: a long press selects it, a tap toggles it while messages are selected, and a swipe
 * to the right replies. `enabled` false (a message still streaming or sending) leaves the row as it was.
 */
export function useMessageRow(id: string, enabled: boolean): MessageRowProps {
  const context = useContext(MessageSelectionContext)
  const [element, setElement] = useState<HTMLElement | null>(null)
  const [offset, setOffset] = useState(0)
  const active = !!context && enabled
  const selection = context?.selection
  const selected = !!selection?.ids.has(id)
  const picking = selection?.textOf === id
  // The handlers read the latest state without being added again on every change.
  const latest = useRef({ context, id, picking })
  latest.current = { context, id, picking }

  useEffect(() => {
    if (!element || !active) return undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let start: { x: number; y: number } | undefined
    let swiping = false
    let swipeAllowed = false
    let pulled = 0
    let swallowClick = false
    const stopTimer = () => {
      if (timer) clearTimeout(timer)
      timer = undefined
    }
    const onStart = (event: TouchEvent) => {
      if (latest.current.picking || event.touches.length !== 1) return
      const touch = event.touches[0]!
      start = { x: touch.clientX, y: touch.clientY }
      swallowClick = false
      swiping = false
      pulled = 0
      stopTimer()
      const target = event.target
      timer = setTimeout(() => {
        timer = undefined
        start = undefined
        swallowClick = true
        window.getSelection()?.removeAllRanges()
        if ((target as Element | null)?.closest?.('button, a, input, textarea, select')) return
        navigator.vibrate?.(10)
        latest.current.context?.selection.toggle(latest.current.id)
      }, LONG_PRESS_MS)
      const current = latest.current.context
      swipeAllowed = !!current?.reply && !current.selection.selecting && !scrollsSideways(target, element)
    }
    const onMove = (event: TouchEvent) => {
      if (!start) return
      const touch = event.touches[0]!
      const dx = touch.clientX - start.x
      const dy = touch.clientY - start.y
      if (Math.abs(dx) > PRESS_SLOP || Math.abs(dy) > PRESS_SLOP) stopTimer()
      if (!swiping && swipeAllowed && dx > PRESS_SLOP && Math.abs(dx) > Math.abs(dy) * 1.5) swiping = true
      if (!swiping && Math.abs(dy) > PRESS_SLOP) {
        start = undefined
        return
      }
      if (swiping) {
        if (event.cancelable) event.preventDefault()
        pulled = Math.max(0, Math.min(SWIPE_MAX, dx))
        setOffset(pulled)
      }
    }
    const onEnd = () => {
      stopTimer()
      if (swiping) {
        if (pulled >= SWIPE_REPLY_DISTANCE) {
          navigator.vibrate?.(10)
          latest.current.context?.reply?.(latest.current.id)
        }
      }
      swiping = false
      start = undefined
      pulled = 0
      setOffset(0)
    }
    // While messages are selected a tap on a message selects it instead of doing what it would.
    const onClick = (event: MouseEvent) => {
      if (swallowClick) {
        swallowClick = false
        event.preventDefault()
        event.stopPropagation()
        return
      }
      const current = latest.current.context
      if (!current?.selection.selecting) return
      event.preventDefault()
      event.stopPropagation()
      current.selection.toggle(latest.current.id)
    }
    // The long press is the selection, not the phone's menu for a link or picture.
    const onMenu = (event: Event) => {
      if (swallowClick || latest.current.context?.selection.selecting) event.preventDefault()
    }
    element.addEventListener('touchstart', onStart, { passive: true })
    element.addEventListener('touchmove', onMove, { passive: false })
    element.addEventListener('touchend', onEnd)
    element.addEventListener('touchcancel', onEnd)
    element.addEventListener('click', onClick, true)
    element.addEventListener('contextmenu', onMenu)
    return () => {
      stopTimer()
      element.removeEventListener('touchstart', onStart)
      element.removeEventListener('touchmove', onMove)
      element.removeEventListener('touchend', onEnd)
      element.removeEventListener('touchcancel', onEnd)
      element.removeEventListener('click', onClick, true)
      element.removeEventListener('contextmenu', onMenu)
    }
  }, [element, active])

  if (!active) return { ref: setElement, className: '' }
  const classes = ['m-msg-selectable']
  if (selection?.selecting) classes.push('is-selecting')
  if (selected) classes.push('is-selected')
  if (picking) classes.push('is-picking')
  if (offset) classes.push('is-swiping')
  return {
    ref: setElement,
    className: ` ${classes.join(' ')}`,
    ...(offset ? { style: { '--swipe': `${offset}px`, '--swipe-ready': offset >= SWIPE_REPLY_DISTANCE ? 1 : 0.4 } as CSSProperties } : {}),
    ...(selection?.selecting ? { 'aria-selected': selected } : {}),
  }
}

/** The named Select action beside a message's Copy, for screen readers and keyboards (and anyone without a long press). */
export function SelectMessageButton({ id, className = 'm-tl-action' }: { id: string; className?: string }) {
  const context = useContext(MessageSelectionContext)
  if (!context) return null
  const selected = context.selection.ids.has(id)
  return (
    <button
      type="button"
      className={className}
      aria-label={selected ? 'Deselect message' : 'Select message'}
      aria-pressed={selected}
      onClick={(event) => {
        // Not the row's own tap, which would select it a second time.
        event.stopPropagation()
        context.selection.toggle(id)
      }}
    >
      <SelectMessage size={14} aria-hidden />
    </button>
  )
}

/** The swipe's reply mark, revealed at the row's left as it is pulled. */
export function SwipeReplyMark() {
  return <span className="m-swipe-reply" aria-hidden><Reply size={16} /></span>
}

export interface SelectedMessage {
  id: string
  text: string
}

export interface MessageSelectionBarProps {
  selection: MessageSelection
  /** The selected messages in the conversation's order. */
  picked: readonly SelectedMessage[]
  /** Replies to one message; missing where replying is not possible. */
  onReply?: (message: SelectedMessage) => void
}

/**
 * The bar over the top while messages are selected: close and how many, then Reply (one), Copy, Share and Select text
 * (one). While one message's words are open for picking it reads "Select text" with Done.
 */
export function MessageSelectionBar({ selection, picked, onReply }: MessageSelectionBarProps) {
  if (!selection.selecting && !selection.textOf) return null
  if (!selection.selecting) {
    return createPortal(
      <div className="m-selection-bar" role="toolbar" aria-label="Select text">
        <span className="m-selection-bar__title">Select text</span>
        <span className="m-selection-bar__hint">Press and drag over words, then Reply</span>
        <button type="button" className="m-selection-bar__done" onClick={selection.endText}>Done</button>
      </div>,
      document.body,
    )
  }
  const one = picked.length === 1 ? picked[0] : undefined
  const words = joinMessages(picked.map((message) => message.text))
  const count = selection.ids.size
  return createPortal(
    <div className="m-selection-bar" role="toolbar" aria-label="Selected messages">
      <button type="button" className="m-selection-bar__button" aria-label="Cancel selection" onClick={selection.clear}>
        <X size={18} aria-hidden />
      </button>
      <span className="m-selection-bar__title" aria-live="polite">{count === 1 ? '1 selected' : `${count} selected`}</span>
      {one && onReply && (
        <button
          type="button"
          className="m-selection-bar__button"
          aria-label="Reply"
          onClick={() => {
            onReply(one)
            selection.clear()
          }}
        >
          <Reply size={18} aria-hidden />
        </button>
      )}
      <button
        type="button"
        className="m-selection-bar__button"
        aria-label="Copy"
        disabled={!words}
        onClick={() => {
          void copyText(words).then((ok) => announce(ok ? (picked.length === 1 ? 'Message copied' : 'Messages copied') : 'Could not copy'))
          selection.clear()
        }}
      >
        <Copy size={18} aria-hidden />
      </button>
      <button
        type="button"
        className="m-selection-bar__button"
        aria-label="Share"
        disabled={!words}
        onClick={() => {
          void shareText(words).then((outcome) => {
            if (outcome === 'copied') announce('Sharing is not available here; copied instead')
            else if (outcome === 'failed') announce('Could not share')
          })
          selection.clear()
        }}
      >
        <Share size={18} aria-hidden />
      </button>
      {one && one.text.trim() && (
        <button type="button" className="m-selection-bar__button" aria-label="Select text" onClick={() => selection.pickText(one.id)}>
          <TextSelect size={18} aria-hidden />
        </button>
      )}
    </div>,
    document.body,
  )
}
