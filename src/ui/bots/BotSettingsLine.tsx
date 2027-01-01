// What a bot changed in Mousse's settings when its owner asked, ported from
// mousse/src/renderer/components/bots/BotSettingsLine.tsx: the computer's own line in the chat, each setting with what it
// was and what it is now, and Undo, which puts them all back.
import { useState } from 'react'
import type { BotSettingsCard } from '../../connection/bots'
import { settingsUndoneText } from './botChatShape'

/** The changes a line shows before it folds the rest behind "N more". */
const SHOWN = 4

/** `onUndo`: absent while the bot's computer can't be reached, as nothing can be undone there then. */
export function BotSettingsLine({ id, card, onUndo }: { id: string; card: BotSettingsCard; onUndo?(id: string): Promise<void> }) {
  const [open, setOpen] = useState(false)
  const [undoing, setUndoing] = useState(false)
  const { changes } = card
  const shown = open || changes.length <= SHOWN ? changes : changes.slice(0, SHOWN - 1)
  return (
    <div className="bot-system-line bot-settings-line" role="note" aria-label="Settings changed" data-message-id={id}>
      <div>
        {shown.map((change, index) => <p key={index}>{change.name}: {change.from} → {change.to}</p>)}
        {shown.length < changes.length && <button type="button" onClick={() => setOpen(true)}>{changes.length - shown.length} more</button>}
        {card.undone ? <p role="status">{settingsUndoneText(card)}</p> : card.undo && onUndo && (
          <button type="button" disabled={undoing} aria-label={changes.length === 1 ? `Undo the change of ${changes[0]!.name}` : 'Undo these changes'}
            onClick={() => { setUndoing(true); void onUndo(id).finally(() => setUndoing(false)) }}>Undo</button>
        )}
      </div>
    </div>
  )
}
