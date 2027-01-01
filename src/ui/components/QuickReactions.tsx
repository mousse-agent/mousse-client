// The emoji people react with most, in one row, and a plus for all of them: in the pill over a held message, and on top
// of its sheet.
import { QUICK_REACTIONS } from '../bots/reactionJournal'
import { Plus } from './icons'

/** Someone who chose others finds the last two of them here too, in the last places. */
function choices(mine: readonly string[]): readonly string[] {
  const others = mine.filter((emoji) => !(QUICK_REACTIONS as readonly string[]).includes(emoji)).slice(-2)
  return [...QUICK_REACTIONS.slice(0, QUICK_REACTIONS.length - others.length), ...others]
}

export function QuickReactions({ mine, onPick, onAll }: { mine: readonly string[]; onPick(emoji: string): void; onAll(): void }) {
  return (
    <>
      {choices(mine).map((emoji) => (
        <button key={emoji} type="button" className="m-quick-emoji" aria-pressed={mine.includes(emoji)}
          aria-label={mine.includes(emoji) ? `Remove your reaction ${emoji}` : `React ${emoji}`} onClick={() => onPick(emoji)}>
          <span>{emoji}</span>
        </button>
      ))}
      <button type="button" className="m-quick-emoji" aria-label="More reactions" onClick={onAll}><Plus size={20} strokeWidth={1.75} aria-hidden /></button>
    </>
  )
}
