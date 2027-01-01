// What a held message offers in a thread and a bot's chat, in the message box's place, where the thumb is: the emoji to
// react with (a bot's message) over its actions, however long the message is and wherever it was held. Nothing covers
// the conversation, and the bar for what is read aloud stays above it. The box comes back with its draft when the
// selection ends, and as soon as someone goes on writing in it.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { toggled } from '../bots/reactionJournal'
import { ReadAloudButton } from '../speech/readAloud'
import { EmojiChoices } from './EmojiPanel'
import { X } from './icons'
import { messageActions, type MessageSelectionBarProps, type SelectedMessage } from './MessageSelection'
import { QuickReactions } from './QuickReactions'
import { Sheet } from './Sheet'

/** A message's reaction of one's own: `mine` is on it now, and `react` changes it (null takes it away). */
export interface OwnReaction {
  mine?: string
  react(emoji: string | null): void
}

export interface MessageDockProps extends MessageSelectionBarProps {
  /** Where it is drawn when that is not in place: the last thing among what is over the message box. */
  place?: RefObject<HTMLElement | null>
  /** The reaction on a message; undefined for one that takes none. */
  reactionOn?: (message: SelectedMessage) => OwnReaction | undefined
}

/** Puts the focus on the emoji of the message just selected (Add reaction, from a keyboard or a mouse). */
export function focusDockEmoji(): void {
  const emoji = document.querySelector('.m-message-dock__emoji')
  ;(emoji?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? emoji?.querySelector<HTMLElement>('button'))?.focus({ preventScroll: true })
}

/** Arrow keys move between its buttons. */
function moveFocus(event: KeyboardEvent<HTMLElement>): void {
  const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
  const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
  const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
  if (!step || at < 0) return
  event.preventDefault()
  buttons[(at + step + buttons.length) % buttons.length]?.focus()
}

/** A message just above the bar goes up by what the bar now covers of it. */
function keepInSight(area: HTMLElement, added: number): void {
  const row = document.querySelector<HTMLElement>('.m-msg-selectable.is-selected')
  const covered = row ? row.getBoundingClientRect().bottom - area.getBoundingClientRect().top : 0
  const scroller = row?.closest<HTMLElement>('.m-thread__scroll')
  if (scroller && covered > 0 && covered <= added) scroller.scrollTop += covered
}

/** The bar itself, in the message box's place (selection.css) from when it comes until it goes. */
function DockBar({ label, onLeave, children }: { label: string; onLeave(): void; children: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null)
  // Writing on in the message box, or going to it, brings it back.
  useLayoutEffect(() => {
    const area = bar.current?.closest<HTMLElement>('.m-thread__composer')
    if (!area) return undefined
    // Its height without the bar, which is drawn under the box until the box makes way for it.
    const before = area.offsetHeight && area.offsetHeight - bar.current!.offsetHeight - (parseFloat(getComputedStyle(area).rowGap) || 0)
    // A box that is being dictated into stays, with its time, Cancel and Done, and the bar is under it.
    if (!area.querySelector('.m-composer__text[data-dictating]')) area.dataset.docked = ''
    keepInSight(area, area.offsetHeight - before)
    const onBox = (event: Event) => {
      const { target } = event
      if (!(target instanceof Element) || !area.contains(target) || !target.closest('.m-composer-wrap')) return
      // All emoji, closed without a pick, only give the box back the focus it had: the bar stays.
      if (event instanceof FocusEvent && event.relatedTarget instanceof Element && event.relatedTarget.closest('[role="dialog"]')) return
      onLeave()
    }
    // On the page, after the box took what was typed: drawn again before that, it would lose it.
    document.addEventListener('focusin', onBox)
    document.addEventListener('input', onBox)
    return () => {
      delete area.dataset.docked
      document.removeEventListener('focusin', onBox)
      document.removeEventListener('input', onBox)
    }
  }, [onLeave])
  // A keyboard goes back to where it came from (Add reaction, Select message) once the bar goes.
  const from = useRef<HTMLElement>()
  useLayoutEffect(() => {
    const element = bar.current
    return () => {
      const now = document.activeElement, back = () => { if (from.current?.isConnected) from.current.focus({ preventScroll: true }) }
      if (element?.contains(now)) back()
      // Picked from all emoji: once their sheet lets go of the focus.
      else if (now?.closest('[role="dialog"]')) requestAnimationFrame(back)
    }
  }, [])
  return (
    // Its buttons leave the focus where it is, so a keyboard that is up stays up.
    <div ref={bar} className="m-message-dock" role="toolbar" aria-label={label} onPointerDown={(event) => event.preventDefault()} onKeyDown={moveFocus}
      onFocus={({ relatedTarget: before, currentTarget }) => {
        if (before instanceof HTMLElement && !currentTarget.contains(before) && !before.closest('[role="dialog"]')) from.current = before
      }}>
      {children}
    </div>
  )
}

export function MessageDock({ place, reactionOn, ...props }: MessageDockProps) {
  const { selection, picked } = props
  const { selecting, textOf, clear, endText } = selection
  const [all, setAll] = useState(false)
  useEffect(() => { if (!selecting) setAll(false) }, [selecting])
  const one = selecting && selection.ids.size === 1 ? picked[0] : undefined
  const reaction = one && reactionOn?.(one)
  const leave = useCallback(() => { clear(); endText() }, [clear, endText])

  const reactWith = (on: OwnReaction | undefined) => (emoji: string) => {
    on?.react(toggled(on.mine, emoji))
    clear()
  }
  // What the sheet shows stays while it slides away.
  const held = useRef<{ message: SelectedMessage; reaction: OwnReaction }>()
  if (all && one && reaction) held.current = { message: one, reaction }
  const count = selection.ids.size

  const bar = !selecting && !textOf ? null : (
    <DockBar label={selecting ? 'Selected messages' : 'Select text'} onLeave={leave}>
      {reaction && (
        <div className="m-message-dock__emoji" role="group" aria-label="React to this message">
          <QuickReactions mine={reaction.mine ? [reaction.mine] : []} onPick={reactWith(reaction)} onAll={() => setAll(true)} />
        </div>
      )}
      <div className="m-message-dock__row">
        <div className="m-message-dock__actions">
          {selecting ? <>
            <span className={count === 1 ? 'm-sr-only' : 'm-message-dock__count'} aria-live="polite">{count} selected</span>
            {messageActions(props).map((action) => 'speech' in action ? (
              <ReadAloudButton key="speech" {...action.speech} className="m-message-dock__action" iconSize={20} caption onToggle={clear} />
            ) : (
              <button key={action.label} type="button" className="m-message-dock__action" disabled={action.disabled} onClick={action.run}>
                <action.icon size={20} strokeWidth={1.75} aria-hidden />
                <span>{action.label}</span>
              </button>
            ))}
          </> : <>
            <span className="m-message-dock__count">Drag the ends to select more</span>
            <button type="button" className="m-message-dock__done" onClick={endText}>Done</button>
          </>}
        </div>
        {selecting && <button type="button" className="m-message-dock__close" aria-label="Cancel selection" onClick={clear}><X size={20} aria-hidden /></button>}
      </div>
    </DockBar>
  )

  return (
    <>
      {place && bar ? createPortal(bar, place.current ?? document.body) : bar}
      {reactionOn && (
        <Sheet open={all && !!reaction} title={<span className="m-held-message">{held.current?.message.text.trim().slice(0, 200)}</span>} onClose={() => setAll(false)} swipeToClose>
          <EmojiChoices className="m-emoji-sheet" onPick={reactWith(held.current?.reaction)} />
        </Sheet>
      )}
    </>
  )
}
