// Message selection, as the mobile app's (ChatMessageActions MessageSelection and MessageSelectionBar): a long press
// selects a message and taps add or remove more. In a thread and a bot's chat the bar in the message box's place then
// offers Reply and Select text (one message), Copy and Share (the selected messages, oldest first): MessageDock.tsx. In a
// Group a pill over the message comes first (HeldMessageActions), and the bar is over the top. A tap on the words of the one selected message opens them for
// picking too, from the word tapped; Back leaves either step. A swipe to the left replies to a message (as Telegram's); a
// swipe right is left to the screen (a bot's chat opens its page with it). Select text opens
// one message's words for picking with the phone's own handles, and the bar beside the selection (SelectionActions)
// replies with them, reads them aloud or copies them.
import { createContext, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref, type RefCallback, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Copy, Lock, MoreHorizontal, Reply, SelectMessage, Share, Smile, TextSelect, Users, X, type IconComponent } from './icons'
import { EmojiChoices } from './EmojiPanel'
import { QuickReactions } from './QuickReactions'
import { Sheet } from './Sheet'
import { COMPOSER_QUOTE_EVENT } from '../lib/composerQuotes'
import { joinMessages, shareText } from '../lib/messageShare'
import { showToast } from '../toast/toastStore'
import { copyText } from '../timeline/actions'
import { ReadAloudButton } from '../speech/readAloud'
import { picksText } from '../lib/textPicking'
import { keepTouch, ownsSidewaysDrag } from '../lib/touches'
import '../theme/quotes.css'
import '../theme/selection.css'
import { preselectWithHandles, wordAt, type Point } from '../lib/preselect'
import { useBackLayer } from '../state/backLayers'

/** How long (ms) a finger rests on a message before it is selected. */
export const LONG_PRESS_MS = 450
/** How far (px) a finger may move before a press is a scroll instead. */
const PRESS_SLOP = 10
/** How far (px) to the left a message is pulled before letting go replies to it. */
export const SWIPE_REPLY_DISTANCE = 64
const SWIPE_MAX = 96
/** A drag that starts this close (px) to either edge belongs to the system's back gesture, not to a reply. */
export const EDGE_ZONE = 24
/** Marks a part of a message row that keeps its own taps and presses while messages are selected (a reaction strip). */
export const OWN_TAPS_ATTRIBUTE = 'data-own-taps'
const ownsTaps = (target: EventTarget | null) => !!(target as Element | null)?.closest?.(`[${OWN_TAPS_ATTRIBUTE}]`)
/** Marks a control that keeps only its tap: held, or pulled to the left, it is the message it belongs to. */
export const PART_OF_MESSAGE_ATTRIBUTE = 'data-part-of-message'
/** On a control that is no such part: a hold selects nothing and a pull to the left replies to nothing. */
const ownsPress = (target: EventTarget | null) => {
  const control = (target as Element | null)?.closest?.('button, a, input, textarea, select')
  return !!control && !control.hasAttribute(PART_OF_MESSAGE_ATTRIBUTE)
}

export interface MessageSelection {
  /** Selected message ids. */
  ids: ReadonlySet<string>
  /** True while any message is selected: taps then select. */
  selecting: boolean
  /** The message whose words are open for picking (Select text). */
  textOf?: string
  /** Where its words were tapped: picking starts from the word there. */
  textAt?: Point
  toggle(id: string): void
  /** Selects this message and no other. */
  only(id: string): void
  clear(): void
  pickText(id: string, at?: Point): void
  endText(): void
}

/**
 * Some browsers send a click as the finger that held a message lifts. The bar that came meanwhile moved what is under
 * the finger, so that click could be on another message or on a button: it does nothing. The next touch counts again.
 */
function ignoreLiftedClick(): void {
  const end = () => {
    document.removeEventListener('mousedown', ignore, true)
    document.removeEventListener('click', ignore, true)
    document.removeEventListener('pointerdown', end, true)
    document.removeEventListener('touchstart', end, true)
  }
  const ignore = (event: MouseEvent) => {
    if (event.type === 'click') end()
    // A keyboard's or a screen reader's click (detail 0) is no finger's.
    if (event.type === 'click' && event.detail === 0) return
    event.preventDefault()
    event.stopPropagation()
  }
  document.addEventListener('mousedown', ignore, true)
  document.addEventListener('click', ignore, true)
  // No pointer goes down for the lifted finger's own click, so one that does is a new touch, or a mouse.
  document.addEventListener('pointerdown', end, { capture: true, passive: true })
  document.addEventListener('touchstart', end, { capture: true, passive: true })
}

/** Marks the page with the input last used, so text is held back from selection only while a finger drives the rows. */
function useInputModality(): void {
  useEffect(() => {
    const root = document.documentElement
    // A phone is driven by a finger from the start: marked only at its first touch, that touch styled every message again.
    if (!root.dataset.input && window.matchMedia?.('(pointer: coarse)').matches) root.dataset.input = 'touch'
    const onPointer = (event: PointerEvent) => { root.dataset.input = event.pointerType === 'touch' ? 'touch' : 'pointer' }
    const onTouch = () => { root.dataset.input = 'touch' }
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('touchstart', onTouch, { capture: true, passive: true })
    return () => {
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('touchstart', onTouch, true)
    }
  }, [])
}

/**
 * The selection of one conversation, over the messages in `eligible` (the rows that can be selected now). It starts over
 * when `resetKey` changes (another thread or bot), and drops any message that leaves `eligible` (removed, or turned
 * into a line that cannot be selected).
 */
export function useMessageSelection(resetKey: string | undefined, eligible: ReadonlySet<string>): MessageSelection {
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set())
  const [textOf, setTextOf] = useState<string>()
  const [textAt, setTextAt] = useState<Point>()
  useInputModality()
  useEffect(() => {
    setIds(new Set())
    setTextOf(undefined)
  }, [resetKey])
  useEffect(() => {
    setIds((current) => ([...current].every((id) => eligible.has(id)) ? current : new Set([...current].filter((id) => eligible.has(id)))))
    setTextOf((current) => (current && eligible.has(current) ? current : undefined))
  }, [eligible])
  const toggle = useCallback((id: string) => {
    setTextOf(undefined)
    setIds((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }, [])
  const only = useCallback((id: string) => {
    setTextOf(undefined)
    setIds(new Set([id]))
  }, [])
  const clear = useCallback(() => setIds(new Set()), [])
  const pickText = useCallback((id: string, at?: Point) => {
    setIds(new Set())
    setTextOf(id)
    setTextAt(at)
  }, [])
  const endText = useCallback(() => setTextOf(undefined), [])
  const selecting = ids.size > 0
  useBackLayer(selecting || !!textOf, selecting ? clear : endText)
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
  return useMemo(() => ({ ids, selecting, textOf, textAt, toggle, only, clear, pickText, endText }), [ids, selecting, textOf, textAt, toggle, only, clear, pickText, endText])
}

interface RowContext {
  selection: MessageSelection
  /** The messages that can be selected now: one rule for the gestures, the Select buttons and the bar. */
  eligible: ReadonlySet<string>
  /** Replies to a whole message (the swipe). Missing where replying is not possible. */
  reply?: (id: string) => void
}

export const MessageSelectionContext = createContext<RowContext | null>(null)

export interface MessageRowProps {
  ref: RefCallback<HTMLElement>
  className: string
  style?: CSSProperties
  /** True while this message's words are open for picking (Select text): draw all of them. */
  picking?: boolean
}

/**
 * Makes a message row selectable: a long press selects it, a tap toggles it while messages are selected (on the words
 * of the only one selected, it opens them for picking), and a swipe to the left replies. A row outside the conversation's eligible messages is left as it was.
 */
export function useMessageRow(id: string): MessageRowProps {
  const context = useContext(MessageSelectionContext)
  const enabled = !!context?.eligible.has(id)
  const [element, setElement] = useState<HTMLElement | null>(null)
  const [offset, setOffset] = useState(0)
  const active = !!context && enabled
  const selection = context?.selection
  const selected = !!selection?.ids.has(id)
  const picking = selection?.textOf === id
  // The handlers read the latest state without being added again on every change.
  const latest = useRef({ context, id, picking })
  latest.current = { context, id, picking }

  // Select text starts with the tapped word, else a visible sentence, picked, so the handles and the selection bar show
  // at once. Leaving it lets the words go.
  const textAt = picking ? selection?.textAt : undefined
  useEffect(() => {
    if (!picking || !element) return undefined
    const frame = requestAnimationFrame(() => { void preselectWithHandles(element, textAt) })
    return () => {
      cancelAnimationFrame(frame)
      window.getSelection()?.removeAllRanges()
    }
  }, [picking, element, textAt])

  useEffect(() => {
    if (!element || !active) return undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let start: { x: number; y: number; touch: number } | undefined
    let swiping = false
    let swipeAllowed = false
    let pulled = 0
    let swallowClick = false
    const stopTimer = () => {
      if (timer) clearTimeout(timer)
      timer = undefined
    }
    const reset = () => {
      stopTimer()
      swiping = false
      start = undefined
      pulled = 0
      setOffset(0)
    }
    const onStart = (event: TouchEvent) => {
      // A second finger is a pinch or a two-finger scroll: the press and the swipe are off.
      if (event.touches.length !== 1) {
        reset()
        return
      }
      // A long press the browser sent no click after (Android often does not) must not swallow this touch's click.
      swallowClick = false
      // Words are being picked (this message's, or a selection the handles hold), or the touch is on a part that keeps
      // its own presses: not a press that selects the message or a swipe that replies to it.
      if (latest.current.picking || picksText(event.target) || ownsTaps(event.target)) {
        start = undefined
        return
      }
      const touch = event.touches[0]!
      start = { x: touch.clientX, y: touch.clientY, touch: touch.identifier }
      swiping = false
      pulled = 0
      stopTimer()
      const target = event.target
      timer = setTimeout(() => {
        timer = undefined
        start = undefined
        // Held on a control (Copy, Read aloud, a link): its own tap still works, and nothing is selected. A held web
        // link opens its own menu (links/LinkMenu.tsx).
        if (ownsPress(target)) return
        swallowClick = true
        ignoreLiftedClick()
        window.getSelection()?.removeAllRanges()
        navigator.vibrate?.(10)
        latest.current.context?.selection.toggle(latest.current.id)
      }, LONG_PRESS_MS)
      const current = latest.current.context
      swipeAllowed = !!current?.reply && !current.selection.selecting && touch.clientX > EDGE_ZONE &&
        touch.clientX < (window.innerWidth || Infinity) - EDGE_ZONE && !ownsSidewaysDrag(target, element) &&
        !ownsPress(target)
      keepTouch(element, event, (later) => (later.type === 'touchmove' ? onMove(later) : later.type === 'touchend' ? onEnd(later) : reset()))
    }
    const onMove = (event: TouchEvent) => {
      if (!start) return
      if (event.touches.length !== 1) {
        reset()
        return
      }
      const touch = [...event.touches].find((candidate) => candidate.identifier === start!.touch)
      if (!touch) {
        reset()
        return
      }
      const dx = touch.clientX - start.x
      const dy = touch.clientY - start.y
      if (Math.abs(dx) > PRESS_SLOP || Math.abs(dy) > PRESS_SLOP) stopTimer()
      if (!swiping && swipeAllowed && dx < -PRESS_SLOP && Math.abs(dx) > Math.abs(dy) * 1.5) swiping = true
      if (!swiping && Math.abs(dy) > PRESS_SLOP) {
        start = undefined
        return
      }
      if (swiping) {
        // Not from `keepTouch`, whose listeners are passive.
        if (event.cancelable && event.currentTarget === element) event.preventDefault()
        pulled = Math.max(0, Math.min(SWIPE_MAX, -dx))
        setOffset(pulled)
      }
    }
    // Only the finger that started, lifting, completes a swipe; a cancelled touch (the system took it) just springs back.
    const onEnd = (event: TouchEvent) => {
      if (start && ![...event.changedTouches].some((touch) => touch.identifier === start!.touch)) return
      const reply = swiping && pulled >= SWIPE_REPLY_DISTANCE
      reset()
      if (reply) {
        navigator.vibrate?.(10)
        latest.current.context?.reply?.(latest.current.id)
      }
    }
    // While messages are selected a tap on a message selects it instead of doing what it would. On the words of the only
    // one selected, it picks words from there.
    const onClick = (event: MouseEvent) => {
      if (swallowClick) {
        swallowClick = false
        event.preventDefault()
        event.stopPropagation()
        return
      }
      const current = latest.current.context
      if (!current?.selection.selecting || ownsTaps(event.target)) return
      // A control activated from the keyboard or a screen reader (no pointer: detail 0) keeps its own action.
      if (event.detail === 0 && (event.target as Element | null)?.closest?.('button, a, input, textarea, select, summary, [role="button"]')) return
      event.preventDefault()
      event.stopPropagation()
      const { selection } = current
      const tapped = { x: event.clientX, y: event.clientY }
      if (selection.ids.size === 1 && selection.ids.has(latest.current.id) && wordAt(element, tapped)) selection.pickText(latest.current.id, tapped)
      else selection.toggle(latest.current.id)
    }
    // The long press is the selection, not the phone's menu for a link or picture.
    const onMenu = (event: Event) => {
      if (swallowClick || latest.current.context?.selection.selecting) event.preventDefault()
    }
    element.addEventListener('touchstart', onStart, { passive: true })
    // A second finger anywhere on the screen (not only on this row) ends a pending press or swipe.
    const onAnyTouch = (event: TouchEvent) => {
      if (start && event.touches.length > 1) reset()
    }
    document.addEventListener('touchstart', onAnyTouch, { capture: true, passive: true })
    element.addEventListener('touchmove', onMove, { passive: false })
    element.addEventListener('touchend', onEnd)
    element.addEventListener('touchcancel', reset)
    element.addEventListener('click', onClick, true)
    element.addEventListener('contextmenu', onMenu)
    return () => {
      reset()
      element.removeEventListener('touchstart', onStart)
      document.removeEventListener('touchstart', onAnyTouch, true)
      element.removeEventListener('touchmove', onMove)
      element.removeEventListener('touchend', onEnd)
      element.removeEventListener('touchcancel', reset)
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
    ...(picking ? { picking } : {}),
    ...(offset ? { style: { '--swipe': `${-offset}px`, '--swipe-ready': offset >= SWIPE_REPLY_DISTANCE ? 1 : 0.4 } as CSSProperties } : {}),
  }
}

/** The named Select action beside a message's Copy, for screen readers and keyboards (and anyone without a long press). */
export function SelectMessageButton({ id, className = 'm-tl-action' }: { id: string; className?: string }) {
  const context = useContext(MessageSelectionContext)
  if (!context?.eligible.has(id)) return null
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

/** One Select for a block of messages that share one row of actions (a run of steers): selects or deselects them all. */
export function SelectMessagesButton({ ids, className = 'm-tl-action' }: { ids: readonly string[]; className?: string }) {
  const context = useContext(MessageSelectionContext)
  const eligible = ids.filter((id) => context?.eligible.has(id))
  if (!context || !eligible.length) return null
  const selected = eligible.every((id) => context.selection.ids.has(id))
  return (
    <button
      type="button"
      className={className}
      aria-label={selected ? 'Deselect messages' : 'Select messages'}
      aria-pressed={selected}
      onClick={(event) => {
        event.stopPropagation()
        for (const id of eligible) if (selected || !context.selection.ids.has(id)) context.selection.toggle(id)
      }}
    >
      <SelectMessage size={14} aria-hidden />
    </button>
  )
}

/** The swipe's reply mark, revealed at the row's right as it is pulled left. */
export function SwipeReplyMark() {
  return <span className="m-swipe-reply" aria-hidden><Reply size={16} /></span>
}

export interface SelectedMessage {
  id: string
  text: string
  /** It is files without words: `text` names them. */
  wordless?: boolean
  /** It has files, which Share gives together with the words. */
  files?: boolean
}

export interface MessageSelectionBarProps {
  selection: MessageSelection
  /** The selected messages in the conversation's order. */
  picked: readonly SelectedMessage[]
  /** Replies to one message; missing where replying is not possible. */
  onReply?: (message: SelectedMessage) => void
  /** Asks privately about one message (a Group's); missing where that is not possible. */
  onAskPrivately?: (message: SelectedMessage) => void
  /** Brings the messages picked to more people than read them now (a Group's private conversation). */
  onBring?: (ids: string[]) => void
  /** Shares the messages picked with their files; `words`: what they say. For messages that have some. */
  shareFiles?: (ids: string[], words: string) => Promise<void>
  /** Whether a message's words can be opened for picking now (its row is shown, not folded away). */
  canPickText?: (id: string) => boolean
  /** The read aloud key and words of one message that can be read aloud (a bot's reply); undefined: no Read aloud. */
  readAloud?: (message: SelectedMessage) => { speechKey: string; text: string } | undefined
}

export type MessageAction = { label: string; icon: IconComponent; run(): void; disabled?: boolean } | { speech: { speechKey: string; text: string } }
/** Something the conversation offers for one held message beside the rest. `last`: at the end, away from the others. */
export type HeldAction = { label: string; icon: IconComponent; run(): void; last?: 'plain' | 'danger' }

/** What can be done with the selected messages, in order: Reply (one), Copy, Share, Read aloud and Select text (one). */
export function messageActions({ selection, picked, onReply, onAskPrivately, onBring, canPickText, readAloud, shareFiles }: MessageSelectionBarProps): MessageAction[] {
  const one = picked.length === 1 ? picked[0] : undefined
  const words = joinMessages(picked.map((message) => message.text))
  const speech = one && readAloud?.(one)
  const then = (act: () => void) => () => { act(); selection.clear() }
  const notShared = () => showToast({ key: 'share', tone: 'error', message: 'Could not share' })
  return [
    ...(one && onReply ? [{ label: 'Reply', icon: Reply, run: then(() => onReply(one)) }] : []),
    ...(one && onAskPrivately ? [{ label: 'Ask privately', icon: Lock, run: then(() => onAskPrivately(one)) }] : []),
    ...(onBring && picked.length > 0 ? [{ label: 'Bring to the channel', icon: Users, run: then(() => onBring(picked.map(({ id }) => id))) }] : []),
    {
      label: 'Copy', icon: Copy, disabled: !words,
      run: then(() => void copyText(words).then((ok) => showToast(ok ? { key: 'copy', message: picked.length === 1 ? 'Message copied' : 'Messages copied' } : { key: 'copy', tone: 'error', message: 'Could not copy' }))),
    },
    {
      label: 'Share', icon: Share, disabled: !words,
      run: then(() => void (shareFiles && picked.some((message) => message.files)
        ? shareFiles(picked.map(({ id }) => id), joinMessages(picked.map((message) => (message.wordless ? '' : message.text)))).catch(notShared)
        : shareText(words).then((outcome) => {
          if (outcome === 'copied') showToast({ key: 'share', message: 'Sharing isn’t available here, so the text was copied' })
          else if (outcome === 'failed') notShared()
        }))),
    },
    ...(speech ? [{ speech }] : []),
    ...(one && one.text.trim() && (canPickText?.(one.id) ?? true) ? [{ label: 'Select text', icon: TextSelect, run: () => selection.pickText(one.id) }] : []),
  ]
}

/**
 * A Group's bar over the top while messages are selected: close and how many, then what can be done with them. While one
 * message's words are open for picking it reads "Select text" with Done.
 */
export function MessageSelectionBar(props: MessageSelectionBarProps) {
  const { selection } = props
  if (!selection.selecting && !selection.textOf) return null
  if (!selection.selecting) {
    return createPortal(
      <div className="m-selection-bar" role="toolbar" aria-label="Select text">
        <span className="m-selection-bar__title">Select text</span>
        <span className="m-selection-bar__hint">Drag the ends to select more</span>
        <button type="button" className="m-selection-bar__done" onClick={selection.endText}>Done</button>
      </div>,
      document.body,
    )
  }
  const count = selection.ids.size
  return createPortal(
    <div className="m-selection-bar" role="toolbar" aria-label="Selected messages">
      <button type="button" className="m-selection-bar__button" aria-label="Cancel selection" onClick={selection.clear}>
        <X size={18} aria-hidden />
      </button>
      {/* On a narrow bar only the count shows, as in a messenger, so it is never cut; the words stay for screen readers. */}
      <span className="m-selection-bar__title" aria-live="polite">
        <span className="m-selection-bar__words">{count === 1 ? '1 selected' : `${count} selected`}</span>
        <span className="m-selection-bar__count" aria-hidden="true">{count}</span>
      </span>
      {messageActions(props).map((action) => 'speech' in action ? (
        <ReadAloudButton key="speech" {...action.speech} className="m-selection-bar__button" iconSize={18} onToggle={selection.clear} />
      ) : (
        <button key={action.label} type="button" className="m-selection-bar__button" aria-label={action.label} disabled={action.disabled} onClick={action.run}>
          <action.icon size={18} aria-hidden />
        </button>
      ))}
    </div>,
    document.body,
  )
}

/** What the pill over a held message has, the first three there are: what people do most. */
const QUICK = ['Use this answer', 'Reply', 'React', 'Copy', 'Share', 'Select text']
/** The pill's size: four 48 buttons with 4 around them, and how far it keeps from the message and the edges. */
const PILL = { width: 4 * 48 + 2 * 4, height: 48 + 2 * 4, gap: 8 }
/** With the emoji: seven of them, a little closer to each other and to the edges on the narrowest screens. */
const reactPillWidth = () => Math.min(7 * 48 + 2 * 4, window.innerWidth - 2)

/** Where the pill goes: over the message, under it when there is no room, else at the top of what shows. */
export function placePill(row: Pick<DOMRect, 'top' | 'bottom' | 'left' | 'width'>, view: { top: number; bottom: number }, width = PILL.width): { left: number; top: number } {
  const left = Math.max(Math.min(PILL.gap, (window.innerWidth - width) / 2), row.left + (row.width - width) / 2)
  const over = row.top - PILL.gap - PILL.height
  const under = row.bottom + PILL.gap
  return { left, top: over >= view.top ? over : under + PILL.height <= view.bottom ? under : view.top + PILL.gap }
}

/**
 * Icons over the held message, in the conversation `within`: the common actions, and More for all of them. With
 * `reactions` they are the emoji to react with.
 */
function HeldMessagePill({ selection, actions, within, onMore, reactions }: { selection: MessageSelection; actions: readonly MessageAction[]; within: RefObject<HTMLElement>; onMore(): void; reactions?: ReactNode }) {
  const [spot, setSpot] = useState<{ left: number; top: number; width?: number }>()
  const pill = useRef<HTMLDivElement>(null)
  const { clear } = selection
  const reacting = !!reactions
  // A tap anywhere else, or a scroll, lets go of the message.
  useEffect(() => {
    // The press that held the message is still down as this opens: only one that begins here counts.
    let pressed = false
    const elsewhere = (event: Event) => !pill.current?.contains(event.target as Node)
    const onDown = () => { pressed = true }
    const onClick = (event: MouseEvent) => {
      const stale = !pressed && event.detail > 0
      if (!stale && !elsewhere(event)) return
      event.preventDefault()
      event.stopPropagation()
      if (!stale) clear()
    }
    const onMove = (event: Event) => { if (pressed && elsewhere(event)) clear() }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('click', onClick, true)
    document.addEventListener('touchmove', onMove, { capture: true, passive: true })
    document.addEventListener('wheel', clear, { capture: true, passive: true })
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('click', onClick, true)
      document.removeEventListener('touchmove', onMove, true)
      document.removeEventListener('wheel', clear, true)
    }
  }, [clear, selection.ids])
  useLayoutEffect(() => {
    const place = () => {
      const row = within.current?.querySelector('.m-msg-selectable.is-selected')
      if (!row) return
      const box = within.current!.getBoundingClientRect(), screen = window.visualViewport
      const view = { top: box.top, bottom: Math.min(box.bottom, screen ? screen.offsetTop + screen.height : window.innerHeight) }
      const width = reacting ? reactPillWidth() : PILL.width
      setSpot({ ...placePill(row.getBoundingClientRect(), view, width), width })
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    window.visualViewport?.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
      window.visualViewport?.removeEventListener('resize', place)
    }
  }, [within, selection.ids, reacting])
  // A keyboard or screen reader goes on in the pill, and back to the message after it. Someone writing keeps the keyboard.
  useLayoutEffect(() => {
    const before = document.activeElement
    if (before instanceof HTMLTextAreaElement) return undefined
    pill.current?.querySelector('button')?.focus({ preventScroll: true })
    return () => { if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true }) }
  }, [])
  // React, which had the focus, went as the emoji took its place. With a finger it would only make the first look chosen.
  useLayoutEffect(() => { if (reacting && document.documentElement.dataset.input !== 'touch' && document.activeElement === document.body) pill.current?.querySelector('button')?.focus({ preventScroll: true }) }, [reacting])
  const button = (label: string, Icon: IconComponent, run: () => void, disabled?: boolean) => (
    <button key={label} type="button" className="m-selection-actions__button" aria-label={label} disabled={disabled} onClick={run}><Icon size={22} strokeWidth={1.75} aria-hidden /></button>
  )
  return createPortal(
    <div ref={pill} className="m-selection-actions m-held-pill" role="toolbar" aria-label={reacting ? 'React' : 'Message actions'} style={spot} onPointerDown={(event) => event.preventDefault()}>
      {reactions ?? <>
        {actions.map((action) => 'label' in action && button(action.label, action.icon, action.run, action.disabled))}
        {button('More', MoreHorizontal, onMore)}
      </>}
    </div>,
    document.body,
  )
}

/** Reacting to a message, with as many emoji as a person likes: `mine` are theirs on it, and `react` puts one there or takes it away. */
export interface HeldReactions {
  mine(id: string): readonly string[]
  react(id: string, emoji: string, on: boolean): void
}

/**
 * What a held message offers: a pill of icons over it, whose More opens all of them by name in a sheet at the foot of the
 * screen, where the thumb is. React turns the pill into the most used emoji, which the sheet has on top too; their plus
 * opens all emoji in the sheet. Select more there goes on to the bar. `react`: asks for the emoji of a message at once.
 */
export function HeldMessageActions({ within, reactions, react, more, ...props }: MessageSelectionBarProps & { within: RefObject<HTMLElement>; reactions?: HeldReactions; react?: Ref<(id: string) => void>; more?(id: string): HeldAction[] }) {
  const { selection, picked } = props
  const [step, setStep] = useState<'pill' | 'react' | 'sheet' | 'emoji' | 'bar'>('pill')
  useImperativeHandle(react, () => (id: string) => {
    if (selection.selecting) return
    selection.only(id)
    setStep('react')
  }, [selection])
  useEffect(() => { if (!selection.selecting) setStep('pill') }, [selection.selecting])
  // Holding another message moves the pill there.
  const { ids, toggle } = selection
  useLayoutEffect(() => {
    if ((step !== 'pill' && step !== 'react') || ids.size < 2) return
    toggle([...ids][0]!)
    setStep('pill')
  }, [step, ids, toggle])
  const one = selection.ids.size === 1 && picked.length === 1
  const open = one && (step === 'sheet' || step === 'emoji')
  // What it shows stays while it slides away.
  const others = open || step === 'pill' ? picked.slice(0, 1).flatMap(({ id }) => more?.(id) ?? []) : []
  const held = useRef({ ...props, reactions, step, others })
  if (open) held.current = { ...props, reactions, step, others }
  const about = held.current.picked[0]
  const reactTo = (id: string) => (emoji: string) => {
    reactions?.react(id, emoji, !reactions.mine(id).includes(emoji))
    selection.clear()
  }
  const then = (run: () => void) => () => { run(); selection.clear() }
  const offered = [...others.map(({ label, icon, run }) => ({ label, icon, run: then(run) })), ...messageActions(props), ...(reactions ? [{ label: 'React', icon: Smile, run: () => setStep('react') }] : [])]
  const emoji = (id: string) => reactions && <QuickReactions mine={reactions.mine(id)} onPick={reactTo(id)} onAll={() => setStep('emoji')} />
  const option = (label: string, Icon: IconComponent, run: () => void, disabled?: boolean, danger?: boolean) => (
    <button key={label} type="button" className={danger ? 'm-option m-option--danger' : 'm-option'} disabled={disabled} onClick={run}>
      <span className="m-option__leading"><Icon size={20} aria-hidden /></span>
      <span className="m-option__body"><span className="m-option__title">{label}</span></span>
    </button>
  )
  return (
    <>
      {one && (step === 'pill' || step === 'react') && (
        <HeldMessagePill selection={selection} within={within} onMore={() => setStep('sheet')}
          reactions={step === 'react' ? emoji(picked[0]!.id) : undefined}
          actions={QUICK.flatMap((label) => offered.filter((action) => 'label' in action && action.label === label)).slice(0, 3)} />
      )}
      <Sheet open={open} title={<span className="m-held-message">{about?.text.trim().slice(0, 200)}</span>} onClose={selection.clear} swipeToClose>
        {about && held.current.step === 'emoji' ? <EmojiChoices className="m-emoji-sheet" onPick={reactTo(about.id)} /> : <>
          {about && held.current.reactions && <div className="m-held-emoji" role="toolbar" aria-label="React">{emoji(about.id)}</div>}
          <div className="m-options">
            {held.current.others.map(({ label, icon, run, last }) => !last && option(label, icon, then(run)))}
            {messageActions(held.current).map((action) => 'speech' in action
              ? <ReadAloudButton key="speech" {...action.speech} option onToggle={selection.clear} />
              : option(action.label, action.icon, action.run, action.disabled))}
            {held.current.others.map(({ label, icon, run, last }) => last === 'plain' && option(label, icon, then(run)))}
            {option('Select more', SelectMessage, () => setStep('bar'))}
            {held.current.others.map(({ label, icon, run, last }) => last === 'danger' && option(label, icon, then(run), false, true))}
          </div>
        </>}
      </Sheet>
      {(!one || step === 'bar') && <MessageSelectionBar {...props} />}
    </>
  )
}
