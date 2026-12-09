// The owner's reaction on a bot's message, as desktop's BotReactions and mobile's MessageReactions: "Add reaction" (or a
// long press that selects the message) opens six quick emoji and "More reactions" for the full grid. The reaction shows
// as a badge under the message; pressing it removes it. One per message: another replaces it, the same one again removes it.
import { forwardRef, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Plus, Smile } from '../components/icons'
import { OWN_TAPS_ATTRIBUTE } from '../components/MessageSelection'
import { BOT_EMOJI, QUICK_REACTIONS, toggled, type PendingPhase } from './reactionJournal'

/** "Add reaction" beside a bot message's Reply. */
export const BotReactButton = forwardRef<HTMLButtonElement, { open: boolean; onToggle(): void }>(function BotReactButton({ open, onToggle }, ref) {
  return (
    <button ref={ref} type="button" className="bot-reply-button" aria-label="Add reaction" aria-expanded={open} onClick={onToggle}>
      <Smile size={15} aria-hidden />
    </button>
  )
})

/** Arrow keys move between a picker's emoji. */
function moveFocus(event: KeyboardEvent<HTMLElement>) {
  const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
  if (!step) return
  const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')]
  const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
  if (at < 0) return
  event.preventDefault()
  buttons[(at + step + buttons.length) % buttons.length]?.focus()
}

function EmojiButton({ emoji, current, onPick }: { emoji: string; current?: string; onPick(emoji: string): void }) {
  const mine = current === emoji
  return (
    <button type="button" className={`bot-react-emoji${mine ? ' is-mine' : ''}`} aria-pressed={mine}
      aria-label={mine ? `Remove your reaction ${emoji}` : `React ${emoji}`} onClick={() => onPick(emoji)}>
      {emoji}
    </button>
  )
}

/**
 * The quick reactions and, after "More reactions", every emoji. Escape closes it. Opened from "Add reaction" it takes the
 * focus; opened by selecting the message (`takeFocus` false) it leaves the focus where it was.
 */
export function BotReactionPicker({ current, onReact, onClose, takeFocus = true }: {
  current?: string
  onReact(emoji: string | null): void
  onClose(): void
  takeFocus?: boolean
}) {
  const [all, setAll] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const box = root.current
    box?.scrollIntoView?.({ block: 'nearest' })
    // "More reactions" takes its own button away, so the focus moves into the grid either way.
    if (takeFocus || all) (box?.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ?? box?.querySelector<HTMLButtonElement>('button'))?.focus()
  }, [all, takeFocus])
  const pick = (emoji: string) => {
    onReact(toggled(current, emoji))
    onClose()
  }
  return (
    <div ref={root} className={`bot-react-picker${all ? ' is-all' : ''}`} role="group" aria-label="React to this message"
      {...{ [OWN_TAPS_ATTRIBUTE]: '' }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') { event.stopPropagation(); onClose() } else moveFocus(event)
      }}>
      {(all ? BOT_EMOJI : QUICK_REACTIONS).map((emoji) => <EmojiButton key={emoji} emoji={emoji} current={current} onPick={pick} />)}
      {!all && (
        <button type="button" className="bot-react-emoji bot-react-more" aria-label="More reactions" onClick={() => setAll(true)}>
          <Plus size={15} aria-hidden />
        </button>
      )}
    </div>
  )
}

/** The owner's reaction under the message; dimmed while it waits for the computer. Pressing it removes it. */
export function BotReactionBadge({ emoji, phase, disabled, onRemove }: { emoji: string; phase?: PendingPhase; disabled?: boolean; onRemove?(): void }) {
  const waiting = phase ? ', waiting for the computer' : ''
  if (!onRemove) return <span className="bot-reaction is-mine" role="img" aria-label={`Your reaction ${emoji}${waiting}`}>{emoji}</span>
  return (
    <button type="button" className={`bot-reaction is-mine${phase ? ' is-pending' : ''}`} disabled={disabled}
      aria-label={`Your reaction ${emoji}${waiting}. Remove it`} onClick={onRemove}>
      {emoji}
    </button>
  )
}
