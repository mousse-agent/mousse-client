// The owner's reaction on a bot's message, as desktop's BotReactions and mobile's MessageReactions: holding the message
// (or "Add reaction") brings the six quick emoji and a plus for all of them up by the thumb (components/MessageDock.tsx).
// The reaction shows as a badge under the message; pressing it removes it. One per message: another replaces it, the same
// one again removes it.
import { useContext } from 'react'
import { flushSync } from 'react-dom'
import { Smile } from '../components/icons'
import { focusDockEmoji } from '../components/MessageDock'
import { MessageSelectionContext } from '../components/MessageSelection'
import type { PendingPhase } from './reactionJournal'

/** "Add reaction" beside a bot message's Reply: selects the message and goes to its emoji. */
export function BotReactButton({ id }: { id: string }) {
  const context = useContext(MessageSelectionContext)
  if (!context?.eligible.has(id)) return null
  return (
    <button type="button" className="bot-reply-button" aria-label="Add reaction" onClick={(event) => {
      // Not the row's own tap, which would take the message out of the selection.
      event.stopPropagation()
      flushSync(() => context.selection.only(id))
      focusDockEmoji()
    }}>
      <Smile size={15} aria-hidden />
    </button>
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
