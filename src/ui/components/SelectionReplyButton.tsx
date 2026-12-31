import { useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Copy, Loader2, Reply, Stop, TextSelect, VolumeHigh } from './icons'
import { selectAllOf } from '../lib/preselect'
import { quotePlaceOf } from '../lib/quotePlace'
import type { ComputerSpeech } from '../../connection/speech'
import { readAloud, useComputerSpeech, useReadAloud } from '../speech/readAloud'
import { showToast } from '../toast/toastStore'
import { copyText } from '../timeline/actions'
import '../theme/quotes.css'
import { COMPOSER_QUOTE_EVENT, quoteTextOf, type ComposerQuoteDetail } from '../lib/composerQuotes'

/** Marks a conversation whose selected text can be replied to from its composer. */
export const QUOTE_SOURCE_ATTRIBUTE = 'data-quote-source'

export const BUTTON_WIDTH = 88
export const BUTTON_HEIGHT = 36
/** Below the selection, clear of Android's teardrop selection handles that hang under its ends. */
const HANDLE_CLEARANCE = 30
/** Above the selection, clear of Android's own selection menu, which floats over it. */
const MENU_CLEARANCE = 60
const EDGE = 8

function elementOf(node: Node): Element | null {
  return node instanceof Element ? node : node.parentElement
}

/** The shown composer nearest to `source`: the one of the same conversation. */
export function composerFor(source: Element): HTMLTextAreaElement | null {
  for (let node: Element | null = source.parentElement; node; node = node.parentElement) {
    const found = [...node.querySelectorAll<HTMLTextAreaElement>('textarea.m-composer__input')].find((input) => !input.disabled && !input.closest('[inert]'))
    if (found) return found
  }
  return null
}

interface Box { top: number; bottom: number; left: number; right: number }

/**
 * Where a bar `size` big goes for a selection whose lines are `rects`, inside `view` (the visible conversation, above
 * the composer and the keyboard): under the selection's end, past the handles, so Android's own menu (which floats
 * over the selection) never covers it; else over its start, past that menu; else at the bottom of the view. Undefined
 * when the selection is scrolled out of the view.
 */
export function placeReplyButton(rects: readonly Box[], view: Box, screenWidth: number, size = { width: BUTTON_WIDTH, height: BUTTON_HEIGHT }): { left: number; top: number } | undefined {
  // A selection in a conversation that is not shown (a closed pane) has no size: nothing to offer.
  if (!rects.length || view.bottom - view.top <= 0) return undefined
  const first = rects[0]!
  const end = rects[rects.length - 1]!
  if (end.bottom < view.top || first.top > view.bottom) return undefined
  const left = Math.max(EDGE, Math.min(end.right - size.width / 2, screenWidth - size.width - EDGE))
  const below = end.bottom + HANDLE_CLEARANCE
  if (below + size.height <= view.bottom - EDGE) return { left, top: below }
  const above = first.top - MENU_CLEARANCE - size.height
  if (above >= view.top + EDGE) return { left, top: above }
  return { left, top: Math.max(view.top + EDGE, view.bottom - size.height - EDGE) }
}

/** The bar's size: three 48 buttons in a pill with 4 around them. */
export const ACTIONS_SIZE = { width: 3 * 48 + 2 * 4, height: 48 + 2 * 4 }

export interface SelectionSpot {
  left: number
  top: number
  text: string
  sourceId?: string
  /** The conversation's composer, for Reply; null where there is none. */
  target: HTMLTextAreaElement | null
}

/** The message `element` is in, once it is sent. */
function messageAt(element: Element | null): string | undefined {
  const row = element?.closest<HTMLElement>('[data-item-id], [data-message-id]')
  const id = row?.dataset.itemId ?? row?.dataset.messageId
  return id?.startsWith('pending:') ? undefined : id
}

/** The selection inside `source` (one conversation's scroller), and where its bar goes; null when there is none. */
export function readSpot(source: Element | null): SelectionSpot | null {
  if (!source) return null
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null
  const text = quoteTextOf(selection.toString())
  if (!text) return null
  const range = selection.getRangeAt(0)
  const start = elementOf(range.startContainer)
  const end = elementOf(range.endContainer)
  if (!start || !end || !source.contains(start) || !source.contains(end)) return null
  if (elementOf(range.commonAncestorContainer)?.closest('textarea, input, [contenteditable="true"]')) return null
  if (source.closest('[inert]')) return null
  const sourceId = messageAt(start)
  const rects = [...range.getClientRects()].filter((rect) => rect.height > 0)
  const box = source.getBoundingClientRect()
  // The keyboard covers the bottom of the layout viewport when it does not resize the page.
  const screen = window.visualViewport
  const view = {
    top: Math.max(box.top, screen ? screen.offsetTop : 0),
    bottom: Math.min(box.bottom, screen ? screen.offsetTop + screen.height : window.innerHeight),
    left: box.left,
    right: box.right
  }
  const place = placeReplyButton(rects, view, window.innerWidth, ACTIONS_SIZE)
  if (!place) return null
  return { ...place, text, ...(sourceId ? { sourceId } : {}), target: composerFor(source) }
}

/** The read-aloud key of selected words: the same words keep their key, so the bar shows Stop while they play. */
export function selectionSpeechKey(text: string): string {
  let hash = 5381
  for (let i = 0; i < text.length; i++) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0
  return `selection-${(hash >>> 0).toString(36)}-${text.length}`
}

/**
 * The bar beside words selected in one conversation (the desktop's SelectionReplyButton, the native app's selection
 * menu): Reply puts them in this conversation's composer as a reply quote, Read aloud reads just them through the read
 * aloud bar (Stop while they play), and Copy copies them. A long press on a message picked with Select text selects
 * words with the phone's own handles; this bar floats under the selection, past the handles and clear of the system's
 * own menu above it, and follows the handles as they move.
 */
export function SelectionActions({ source, speech: given, rules }: {
  source: RefObject<HTMLElement | null>
  speech?: ComputerSpeech
  /**
   * What the selected words of a message may do, by the message they are in (a Group channel's rules): Reply where it
   * says `reply` (with the words, instead of a quote above the box), Read aloud where it says `read`. Copy and Select all
   * always. Without it, as everywhere else: Reply into the box beside the conversation, and Read aloud.
   */
  rules?: (message: HTMLElement | null) => { reply?: (words: string) => void; read: boolean }
}) {
  const [spot, setSpot] = useState<SelectionSpot | null>(null)
  const dragging = useRef(false)
  const fromContext = useComputerSpeech()
  const speech = given ?? fromContext
  const reading = useReadAloud()

  useEffect(() => {
    let frame = 0
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => setSpot(dragging.current ? null : readSpot(source.current)))
    }
    // With a mouse the bar waits until it lets go; a finger moves Android's handles, and the bar follows them.
    const down = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return
      if ((event.target as Element | null)?.closest?.('.m-selection-actions')) return
      dragging.current = true
      setSpot(null)
    }
    // Any tap may have moved the page (another screen, a pane closed): read the selection again.
    const up = () => {
      dragging.current = false
      update()
    }
    const screen = window.visualViewport
    document.addEventListener('selectionchange', update)
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('pointerup', up, true)
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)
    window.addEventListener('popstate', update)
    screen?.addEventListener('resize', update)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('selectionchange', update)
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('pointerup', up, true)
      window.removeEventListener('scroll', update, true)
      window.removeEventListener('resize', update)
      window.removeEventListener('popstate', update)
      screen?.removeEventListener('resize', update)
    }
  }, [source])

  if (!spot) return null
  const target = spot.target
  const anchor = window.getSelection()?.anchorNode
  const message = (anchor instanceof Element ? anchor : anchor?.parentElement)?.closest<HTMLElement>('.m-msg-selectable') ?? null
  const allowed = rules?.(message)
  const reply = allowed
    ? allowed.reply && (() => {
        allowed.reply!(spot.text)
        window.getSelection()?.removeAllRanges()
        setSpot(null)
      })
    : target
    ? () => {
        // Read now: the handles may have moved since the bar was placed. A finger on the page can make the selection read
        // as no words while its range stays, so the words are then the bar's, and the range counts only in their message.
        const { text, sourceId } = readSpot(source.current) ?? spot
        const selection = window.getSelection()
        const range = selection?.rangeCount ? selection.getRangeAt(0) : undefined
        const place = sourceId && range && messageAt(elementOf(range.startContainer)) === sourceId ? quotePlaceOf(range, text) : undefined
        const detail: ComposerQuoteDetail = { target, quote: { text, ...(sourceId ? { sourceId } : {}), ...(place ? { place } : {}) } }
        window.dispatchEvent(new CustomEvent(COMPOSER_QUOTE_EVENT, { detail }))
        window.getSelection()?.removeAllRanges()
        setSpot(null)
      }
    : undefined
  const speechKey = selectionSpeechKey(spot.text)
  const canRead = !reading.blocked && (allowed?.read ?? true)
  const status = reading.activeKey === speechKey ? reading.status : 'idle'
  const speaking = status !== 'idle'
  const copy = () => {
    void copyText(spot.text).then((ok) => showToast(ok ? { key: 'copy', message: 'Copied' } : { key: 'copy', tone: 'error', message: 'Could not copy' }))
    window.getSelection()?.removeAllRanges()
    setSpot(null)
  }
  // Android's own menu is hidden over page text (SelectionMenu.java), so Select all lives here: the whole message.
  const selectAll = message ? () => { selectAllOf(message) } : undefined
  return createPortal(
    <div
      className="m-selection-actions"
      role="toolbar"
      aria-label="Selected text"
      style={{ left: spot.left, top: spot.top }}
      // Pressing a button must not clear the selection it acts on.
      onPointerDown={(event) => event.preventDefault()}
      onMouseDown={(event) => event.preventDefault()}
    >
      {reply && (
        <button type="button" className="m-selection-actions__button" onClick={reply} aria-label="Reply to the selected text">
          <Reply size={22} strokeWidth={1.75} aria-hidden />
        </button>
      )}
      {canRead && (
        <button
          type="button"
          className="m-selection-actions__button"
          // Read aloud keeps the selection, so the bar stays and offers Stop while the words play.
          onClick={() => readAloud.toggle(speech, speechKey, spot.text)}
          aria-label={speaking ? 'Stop reading' : 'Read the selected text aloud'}
          aria-busy={status === 'loading' || undefined}
          data-read-aloud={status}
        >
          {status === 'loading' ? <Loader2 size={22} className="m-speech-spin" aria-hidden /> : speaking ? <Stop size={22} aria-hidden /> : <VolumeHigh size={22} strokeWidth={1.75} aria-hidden />}
        </button>
      )}
      <button type="button" className="m-selection-actions__button" onClick={copy} aria-label="Copy the selected text">
        <Copy size={22} strokeWidth={1.75} aria-hidden />
      </button>
      {selectAll && (
        <button type="button" className="m-selection-actions__button" onClick={selectAll} aria-label="Select all of the message">
          <TextSelect size={22} strokeWidth={1.75} aria-hidden />
        </button>
      )}
    </div>,
    document.body
  )
}
