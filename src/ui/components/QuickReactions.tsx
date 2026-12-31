// The emoji people react with most, in one row, and a plus for all of them: in the pill over a held message, and on top
// of its sheet.
import { QUICK_REACTIONS } from '../bots/reactionJournal'
import { Plus } from './icons'

/** Someone who chose another one finds it here too, in the last one's place. */
const choices = (mine: string | undefined): readonly string[] =>
  !mine || (QUICK_REACTIONS as readonly string[]).includes(mine) ? QUICK_REACTIONS : [...QUICK_REACTIONS.slice(0, -1), mine]

export function QuickReactions({ mine, onPick, onAll }: { mine?: string; onPick(emoji: string): void; onAll(): void }) {
  return (
    <>
      {choices(mine).map((emoji) => (
        <button key={emoji} type="button" className="m-quick-emoji" aria-pressed={emoji === mine}
          aria-label={emoji === mine ? `Remove your reaction ${emoji}` : `React ${emoji}`} onClick={() => onPick(emoji)}>
          <span>{emoji}</span>
        </button>
      ))}
      <button type="button" className="m-quick-emoji" aria-label="More reactions" onClick={onAll}><Plus size={20} strokeWidth={1.75} aria-hidden /></button>
    </>
  )
}
